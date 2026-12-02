import {
  bytesToBase64Url,
  computeKeyFingerprint,
  importRoomKeyFromBase64Url,
} from '../utils/crypto';

const ROOM_KEY_PREFIX = 'relayroom.room-key.';

interface StoredRoomKey {
  keyBase64Url: string;
  fingerprint: string;
  rawKey?: string;
}

export interface RestoredRoomKey {
  key: CryptoKey;
  fingerprint: string;
  rawKey?: string;
}

function getSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function storageKey(roomId: string): string {
  return `${ROOM_KEY_PREFIX}${roomId}`;
}

/**
 * Keeps an unlocked room key for the lifetime of the browser tab. The raw AES
 * key is exported rather than the passphrase so a refresh can restore an
 * unlocked room without persisting the user's passphrase anywhere.
 */
export async function persistRoomKey(
  roomId: string,
  key: CryptoKey,
  fingerprint: string,
  rawKey?: string,
): Promise<void> {
  const storage = getSessionStorage();
  if (!storage) return;

  try {
    const exported = await globalThis.crypto.subtle.exportKey('raw', key);
    const record: StoredRoomKey = {
      keyBase64Url: bytesToBase64Url(new Uint8Array(exported)),
      fingerprint,
    };
    if (rawKey) record.rawKey = rawKey;
    storage.setItem(storageKey(roomId), JSON.stringify(record));
  } catch {
    // Non-extractable keys or disabled storage: keep the in-memory key only.
  }
}

function readRoomKeyRecord(roomId: string): StoredRoomKey | null {
  const storage = getSessionStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(storageKey(roomId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRoomKey>;
    if (
      typeof parsed.keyBase64Url !== 'string' ||
      parsed.keyBase64Url.length < 20 ||
      typeof parsed.fingerprint !== 'string' ||
      parsed.fingerprint.length < 8
    ) {
      return null;
    }
    return {
      keyBase64Url: parsed.keyBase64Url,
      fingerprint: parsed.fingerprint,
      rawKey: typeof parsed.rawKey === 'string' ? parsed.rawKey : undefined,
    };
  } catch {
    return null;
  }
}

export function removeRoomKey(roomId: string): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKey(roomId));
  } catch {
    // ignore
  }
}

export function clearStoredRoomKeys(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(ROOM_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // ignore
  }
}

export async function restoreRoomKeyEntry(
  roomId: string,
  expectedFingerprint: string,
): Promise<RestoredRoomKey | null> {
  const stored = readRoomKeyRecord(roomId);
  if (!stored) return null;

  try {
    const key = await importRoomKeyFromBase64Url(stored.keyBase64Url);
    const fingerprint = await computeKeyFingerprint(key);
    if (fingerprint !== stored.fingerprint || fingerprint !== expectedFingerprint) {
      removeRoomKey(roomId);
      return null;
    }
    return { key, fingerprint, rawKey: stored.rawKey };
  } catch {
    removeRoomKey(roomId);
    return null;
  }
}
