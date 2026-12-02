import type { EncryptedAssetRecord, RoomSummary, UserProfile } from '../types/collaboration';

const AUTH_TOKEN_STORAGE_KEY = 'relayroom.session-token';

function getSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function readStoredAuthToken(): string | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  try {
    return storage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

let inMemoryAuthToken: string | null = readStoredAuthToken();
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    if (token) {
      storage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      storage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable in private/locked-down contexts.
  }
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken ?? readStoredAuthToken();
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function apiRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  const authToken = getAuthToken();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  if (!res.ok) {
    if (
      res.status === 401 &&
      authToken &&
      !url.startsWith('/api/auth/login') &&
      !url.startsWith('/api/auth/register')
    ) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) message = errBody.error;
    } catch {
      // ignore non-json error
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function loginUser(
  email: string,
  password: string,
): Promise<{ token: string; user: UserProfile }> {
  const data = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setAuthToken(data.token);
  return data;
}

export async function registerUser(input: {
  name: string;
  email: string;
  password: string;
  role: string;
}): Promise<{ token: string; user: UserProfile }> {
  const data = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  setAuthToken(data.token);
  return data;
}

export async function fetchCurrentUser(): Promise<UserProfile> {
  const data = await apiRequest<{ user: UserProfile }>('/api/auth/me');
  return data.user;
}

export async function fetchRooms(): Promise<RoomSummary[]> {
  const data = await apiRequest<{ rooms: RoomSummary[] }>('/api/rooms');
  return data.rooms;
}

export async function createRoom(input: {
  name: string;
  projectCode: string;
  description: string;
  keyMode: 'generated' | 'passphrase';
  keySalt: string;
  keyFingerprintHint: string;
}): Promise<RoomSummary> {
  const data = await apiRequest<{ room: RoomSummary }>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.room;
}

export async function deleteRoom(roomId: string): Promise<void> {
  await apiRequest<{ deleted: boolean }>(`/api/rooms/${encodeURIComponent(roomId)}`, {
    method: 'DELETE',
  });
}

export async function fetchAssets(roomId?: string): Promise<EncryptedAssetRecord[]> {
  const qs = roomId ? `?roomId=${encodeURIComponent(roomId)}` : '';
  const data = await apiRequest<{ assets: EncryptedAssetRecord[] }>(`/api/assets${qs}`);
  return data.assets;
}

export async function uploadEncryptedAsset(
  roomId: string,
  payload: {
    fileName: string;
    mimeType: string;
    originalSize: number;
    sha256Hex: string;
    iv: string;
    keyFingerprint: string;
    ciphertextBytes: Uint8Array;
  },
): Promise<EncryptedAssetRecord> {
  const metaHeader = encodeURIComponent(
    JSON.stringify({
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      originalSize: payload.originalSize,
      sha256Hex: payload.sha256Hex,
      iv: payload.iv,
      keyFingerprint: payload.keyFingerprint,
    }),
  );

  const bodySlice = payload.ciphertextBytes.buffer.slice(
    payload.ciphertextBytes.byteOffset,
    payload.ciphertextBytes.byteOffset + payload.ciphertextBytes.byteLength,
  ) as ArrayBuffer;

  const data = await apiRequest<{ asset: EncryptedAssetRecord }>(
    `/api/rooms/${encodeURIComponent(roomId)}/assets`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Asset-Meta': metaHeader,
      },
      body: bodySlice,
    },
  );
  return data.asset;
}

export async function downloadEncryptedBlob(assetId: string): Promise<Uint8Array> {
  const headers = new Headers();
  const authToken = getAuthToken();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(`/api/assets/${encodeURIComponent(assetId)}/blob`, { headers });
  if (!res.ok) {
    if (res.status === 401 && authToken) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    let message = 'Failed to fetch encrypted asset payload.';
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      // ignore non-json error
    }
    throw new Error(message);
  }
  const buffer = await res.arrayBuffer();
  return new Uint8Array(buffer);
}

export async function deleteAsset(assetId: string): Promise<void> {
  await apiRequest<{ deleted: boolean }>(`/api/assets/${encodeURIComponent(assetId)}`, {
    method: 'DELETE',
  });
}
