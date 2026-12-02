import type { AssetCategory, EncryptedEnvelope } from '../types/collaboration.ts';

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is unavailable in this environment.');
  }
  return subtle;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(base64url: string): Uint8Array {
  const padded =
    base64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((base64url.length + 3) % 4);
  return base64ToBytes(padded);
}

export function extractInviteKeyFromInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const hashIdx = trimmed.indexOf('#key=');
  if (hashIdx !== -1) {
    const after = trimmed.slice(hashIdx + '#key='.length);
    return decodeURIComponent(after.split('&')[0] || '').trim();
  }
  if (trimmed.startsWith('key=')) {
    return decodeURIComponent(trimmed.slice(4).split('&')[0] || '').trim();
  }
  return trimmed;
}

export async function generateRoomKeyBase64Url(): Promise<string> {
  const raw = new Uint8Array(32);
  globalThis.crypto.getRandomValues(raw);
  return bytesToBase64Url(raw);
}

export async function importRoomKeyFromBase64Url(keyBase64Url: string): Promise<CryptoKey> {
  const cleaned = extractInviteKeyFromInput(keyBase64Url);
  const raw = base64UrlToBytes(cleaned);
  if (raw.byteLength !== 32) {
    throw new Error('Room encryption key must be exactly 256 bits (32 bytes).');
  }
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  return getSubtle().importKey('raw', buffer, { name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
}

export async function deriveRoomKeyFromPassphrase(
  passphrase: string,
  saltHex: string,
): Promise<CryptoKey> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error('Passphrase must be at least 4 characters.');
  }
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const keyMaterial = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const saltBytes = enc.encode(`relayroom:${saltHex}`);
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 120_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

export async function computeKeyFingerprint(key: CryptoKey): Promise<string> {
  const subtle = getSubtle();
  const raw = await subtle.exportKey('raw', key);
  const digest = await subtle.digest('SHA-256', raw);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

export async function computeSha256Hex(data: Uint8Array): Promise<string> {
  const buffer = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  ) as ArrayBuffer;
  const digest = await getSubtle().digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
): Promise<{ ivBase64: string; ciphertext: Uint8Array }> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plainBuf = plaintext.buffer.slice(
    plaintext.byteOffset,
    plaintext.byteOffset + plaintext.byteLength,
  ) as ArrayBuffer;
  const encrypted = await getSubtle().encrypt({ name: 'AES-GCM', iv }, key, plainBuf);
  return {
    ivBase64: bytesToBase64(iv),
    ciphertext: new Uint8Array(encrypted),
  };
}

export async function decryptBytes(
  key: CryptoKey,
  ivBase64: string,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const iv = base64ToBytes(ivBase64);
  const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer;
  const cipherBuf = ciphertext.buffer.slice(
    ciphertext.byteOffset,
    ciphertext.byteOffset + ciphertext.byteLength,
  ) as ArrayBuffer;
  const decrypted = await getSubtle().decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(ivBuf) },
    key,
    cipherBuf,
  );
  return new Uint8Array(decrypted);
}

export async function encryptJson<T>(key: CryptoKey, value: T): Promise<EncryptedEnvelope> {
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  const { ivBase64, ciphertext } = await encryptBytes(key, encoded);
  return {
    iv: ivBase64,
    ciphertext: bytesToBase64(ciphertext),
  };
}

export async function decryptJson<T>(key: CryptoKey, envelope: EncryptedEnvelope): Promise<T> {
  const cipherBytes = base64ToBytes(envelope.ciphertext);
  const plainBytes = await decryptBytes(key, envelope.iv, cipherBytes);
  const text = new TextDecoder().decode(plainBytes);
  return JSON.parse(text) as T;
}

const EXTENSION_MIME_MAP: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt: 'application/vnd.oasis.opendocument.text',
  odp: 'application/vnd.oasis.opendocument.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  rtf: 'application/rtf',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  xml: 'application/xml',
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
};

export function resolveMimeType(browserMimeType: string, fileName: string): string {
  const trimmed = browserMimeType.trim();
  if (trimmed && trimmed !== 'application/octet-stream') {
    return trimmed;
  }
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  return EXTENSION_MIME_MAP[ext] || 'application/octet-stream';
}

export function categorizeMimeType(mimeType: string, fileName: string): AssetCategory {
  const resolved = resolveMimeType(mimeType, fileName).toLowerCase();
  const lowerName = fileName.toLowerCase();

  if (resolved.startsWith('video/') || /\.(mp4|m4v|webm|mov|mkv|avi)$/.test(lowerName)) {
    return 'video';
  }
  if (resolved.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac)$/.test(lowerName)) {
    return 'audio';
  }
  if (resolved.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|bmp)$/.test(lowerName)) {
    return 'image';
  }
  if (
    resolved.includes('pdf') ||
    resolved.includes('word') ||
    resolved.includes('powerpoint') ||
    resolved.includes('presentation') ||
    resolved.includes('excel') ||
    resolved.includes('spreadsheet') ||
    resolved.includes('opendocument') ||
    resolved.includes('rtf') ||
    resolved.startsWith('text/') ||
    resolved.includes('json') ||
    resolved.includes('xml') ||
    /\.(pdf|docx?|pptx?|xlsx?|odt|odp|ods|rtf|txt|md|csv|json|xml)$/.test(lowerName)
  ) {
    return 'document';
  }
  if (/\.(fig|sketch|xd|ai|psd)$/.test(lowerName)) {
    return 'design';
  }
  if (
    resolved.includes('zip') ||
    resolved.includes('tar') ||
    resolved.includes('compressed') ||
    resolved.includes('rar') ||
    /\.(zip|tar|gz|7z|rar)$/.test(lowerName)
  ) {
    return 'archive';
  }
  return 'other';
}

export function describeFileFormat(mimeType: string, fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const labels: Record<string, string> = {
    pdf: 'PDF Document',
    doc: 'Microsoft Word (.doc)',
    docx: 'Microsoft Word (.docx)',
    ppt: 'PowerPoint Presentation (.ppt)',
    pptx: 'PowerPoint Presentation (.pptx)',
    xls: 'Microsoft Excel (.xls)',
    xlsx: 'Microsoft Excel (.xlsx)',
    csv: 'CSV Spreadsheet',
    md: 'Markdown Document',
    txt: 'Plain Text Document',
    json: 'JSON Data',
    mp4: 'MP4 Video',
    webm: 'WebM Video',
    mov: 'QuickTime Video',
    mp3: 'MP3 Audio',
    wav: 'WAV Audio',
    ogg: 'OGG Audio',
    m4a: 'M4A Audio',
    jpg: 'JPEG Image',
    jpeg: 'JPEG Image',
    png: 'PNG Image',
    webp: 'WebP Image',
    svg: 'SVG Vector Image',
    zip: 'ZIP Archive',
  };
  return labels[ext] || mimeType || 'Encrypted File';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
