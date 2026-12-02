import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashPassword } from './auth.ts';
import {
  computeKeyFingerprint,
  computeSha256Hex,
  deriveRoomKeyFromPassphrase,
  encryptBytes,
  encryptJson,
} from '../src/utils/crypto.ts';
import type {
  ChatMessageEnvelope,
  EncryptedAssetRecord,
  RoomSummary,
  UserProfile,
  WhiteboardOpEnvelope,
} from '../src/types/collaboration.ts';

export interface StoredUser extends UserProfile {
  passwordHash: string;
}

export interface StoredRoom {
  id: string;
  name: string;
  projectCode: string;
  description: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  keyMode: 'generated' | 'passphrase';
  keySalt: string;
  keyFingerprintHint: string;
}

interface PersistedDatabase {
  users: StoredUser[];
  rooms: StoredRoom[];
  assets: EncryptedAssetRecord[];
  whiteboardOps: Record<string, WhiteboardOpEnvelope[]>;
  chatMessages: Record<string, ChatMessageEnvelope[]>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const BLOBS_DIR = path.resolve(DATA_DIR, 'blobs');
const DB_FILE = path.resolve(DATA_DIR, 'relayroom.json');

let db: PersistedDatabase = {
  users: [],
  rooms: [],
  assets: [],
  whiteboardOps: {},
  chatMessages: {},
};

function ensureDirectories(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BLOBS_DIR, { recursive: true });
}

function persistDb(): void {
  ensureDirectories();
  const tmpFile = path.resolve(DATA_DIR, `relayroom.${process.pid}.tmp.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

export function resolveSafeBlobPath(assetId: string): string {
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(assetId)) {
    throw new Error('Invalid asset identifier.');
  }
  const resolved = path.resolve(BLOBS_DIR, `${assetId}.enc`);
  if (!resolved.startsWith(BLOBS_DIR + path.sep)) {
    throw new Error('Blocked unsafe blob path resolution.');
  }
  return resolved;
}

export async function initializeStore(): Promise<void> {
  ensureDirectories();
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw) as PersistedDatabase;
      db = {
        users: parsed.users || [],
        rooms: parsed.rooms || [],
        assets: parsed.assets || [],
        whiteboardOps: parsed.whiteboardOps || {},
        chatMessages: parsed.chatMessages || {},
      };
      return;
    } catch {
      // Fall through to clean re-seed if file was corrupted
    }
  }

  const now = new Date().toISOString();
  const alex: StoredUser = {
    id: 'usr-alex',
    name: 'Alex Rivera',
    email: 'alex@relayroom.io',
    role: 'Engineering Lead',
    avatarUrl: '/src/assets/images/avatar_alex_1795758879992.jpg',
    createdAt: now,
    passwordHash: hashPassword('DemoPass!2026'),
  };

  const maya: StoredUser = {
    id: 'usr-maya',
    name: 'Maya Chen',
    email: 'maya@relayroom.io',
    role: 'Systems Architect',
    avatarUrl: '/src/assets/images/avatar_maya_1795758880536.jpg',
    createdAt: now,
    passwordHash: hashPassword('DemoPass!2026'),
  };

  const devon: StoredUser = {
    id: 'usr-devon',
    name: 'Devon Brooks',
    email: 'devon@relayroom.io',
    role: 'Security Engineer',
    avatarUrl: '/src/assets/images/avatar_devon_1795758880927.jpg',
    createdAt: now,
    passwordHash: hashPassword('DemoPass!2026'),
  };

  const room1Salt = 'arch-402-salt-2026';
  const room1Key = await deriveRoomKeyFromPassphrase('relay-demo-key', room1Salt);
  const room1Fp = await computeKeyFingerprint(room1Key);

  const room2Salt = 'sec-108-salt-2026';
  const room2Key = await deriveRoomKeyFromPassphrase('relay-demo-key', room2Salt);
  const room2Fp = await computeKeyFingerprint(room2Key);

  const room1: StoredRoom = {
    id: 'room-arch-402',
    name: 'Q4 Core Architecture Review',
    projectCode: 'ARCH-402',
    description:
      'WebRTC signaling mesh review, edge failover diagrams, and encrypted spec handoff.',
    createdBy: alex.id,
    createdByName: alex.name,
    createdAt: now,
    keyMode: 'passphrase',
    keySalt: room1Salt,
    keyFingerprintHint: room1Fp,
  };

  const room2: StoredRoom = {
    id: 'room-sec-108',
    name: 'Zero-Trust Key Audit',
    projectCode: 'SEC-108',
    description: 'Cryptographic envelope verification and client-side key rotation checklist.',
    createdBy: maya.id,
    createdByName: maya.name,
    createdAt: now,
    keyMode: 'passphrase',
    keySalt: room2Salt,
    keyFingerprintHint: room2Fp,
  };

  const sampleDoc1 = Buffer.from(
    `# Q4 Core Architecture Notes\n\n- Signaling plane: Socket.io WebSocket transport with Bearer token handshake\n- Media plane: Direct WebRTC peer-to-peer DTLS-SRTP streams\n- Storage encryption: AES-256-GCM client-side envelopes before server persistence\n- Room Key Fingerprint: ${room1Fp}\n`,
    'utf8',
  );
  const sha1 = await computeSha256Hex(sampleDoc1);
  const enc1 = await encryptBytes(room1Key, sampleDoc1);
  const asset1Id = 'ast-arch-notes-01';
  fs.writeFileSync(resolveSafeBlobPath(asset1Id), enc1.ciphertext);

  const sampleDoc2 = Buffer.from(
    JSON.stringify(
      {
        auditVersion: '2026.11',
        cipherSuite: 'AES-256-GCM',
        keyDerivation: 'PBKDF2-SHA256 (120,000 iterations)',
        verifiedBy: ['Alex Rivera', 'Maya Chen'],
        controls: [
          {
            id: 'E2E-01',
            check: 'Client-side file encryption prior to upload',
            status: 'verified',
          },
          {
            id: 'E2E-02',
            check: 'Whiteboard vector strokes encrypted in transit',
            status: 'verified',
          },
          { id: 'E2E-03', check: 'WebRTC media protected by DTLS-SRTP', status: 'verified' },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  const sha2 = await computeSha256Hex(sampleDoc2);
  const enc2 = await encryptBytes(room2Key, sampleDoc2);
  const asset2Id = 'ast-sec-audit-02';
  fs.writeFileSync(resolveSafeBlobPath(asset2Id), enc2.ciphertext);

  const asset1: EncryptedAssetRecord = {
    id: asset1Id,
    roomId: room1.id,
    roomName: room1.name,
    fileName: 'Q4_Architecture_Notes.md',
    mimeType: 'text/markdown',
    originalSize: sampleDoc1.byteLength,
    encryptedSize: enc1.ciphertext.byteLength,
    sha256Hex: sha1,
    iv: enc1.ivBase64,
    keyFingerprint: room1Fp,
    uploadedBy: alex.id,
    uploadedByName: alex.name,
    uploadedAt: now,
    category: 'document',
  };

  const asset2: EncryptedAssetRecord = {
    id: asset2Id,
    roomId: room2.id,
    roomName: room2.name,
    fileName: 'E2EE_Verification_Manifest.json',
    mimeType: 'application/json',
    originalSize: sampleDoc2.byteLength,
    encryptedSize: enc2.ciphertext.byteLength,
    sha256Hex: sha2,
    iv: enc2.ivBase64,
    keyFingerprint: room2Fp,
    uploadedBy: maya.id,
    uploadedByName: maya.name,
    uploadedAt: now,
    category: 'document',
  };

  // Seed encrypted whiteboard elements for room 1
  const seedStroke1: WhiteboardOpEnvelope = {
    id: 'wb-seed-1',
    opType: 'add',
    authorId: alex.id,
    authorName: alex.name,
    timestamp: Date.now() - 120_000,
    encryptedPayload: await encryptJson(room1Key, {
      id: 'wb-seed-1',
      tool: 'rect',
      color: '#4f46e5',
      strokeWidth: 2.5,
      opacity: 1,
      points: [
        { x: 90, y: 90 },
        { x: 270, y: 170 },
      ],
      authorId: alex.id,
      authorName: alex.name,
      createdAt: Date.now() - 120_000,
    }),
  };

  const seedStroke2: WhiteboardOpEnvelope = {
    id: 'wb-seed-2',
    opType: 'add',
    authorId: alex.id,
    authorName: alex.name,
    timestamp: Date.now() - 110_000,
    encryptedPayload: await encryptJson(room1Key, {
      id: 'wb-seed-2',
      tool: 'text',
      color: '#0f172a',
      strokeWidth: 2,
      opacity: 1,
      points: [{ x: 112, y: 136 }],
      text: 'WebRTC Media Mesh',
      authorId: alex.id,
      authorName: alex.name,
      createdAt: Date.now() - 110_000,
    }),
  };

  const seedStroke3: WhiteboardOpEnvelope = {
    id: 'wb-seed-3',
    opType: 'add',
    authorId: maya.id,
    authorName: maya.name,
    timestamp: Date.now() - 95_000,
    encryptedPayload: await encryptJson(room1Key, {
      id: 'wb-seed-3',
      tool: 'arrow',
      color: '#0f766e',
      strokeWidth: 2.5,
      opacity: 1,
      points: [
        { x: 275, y: 130 },
        { x: 380, y: 130 },
      ],
      authorId: maya.id,
      authorName: maya.name,
      createdAt: Date.now() - 95_000,
    }),
  };

  const seedStroke4: WhiteboardOpEnvelope = {
    id: 'wb-seed-4',
    opType: 'add',
    authorId: maya.id,
    authorName: maya.name,
    timestamp: Date.now() - 90_000,
    encryptedPayload: await encryptJson(room1Key, {
      id: 'wb-seed-4',
      tool: 'rect',
      color: '#0f766e',
      strokeWidth: 2.5,
      opacity: 1,
      points: [
        { x: 385, y: 90 },
        { x: 565, y: 170 },
      ],
      authorId: maya.id,
      authorName: maya.name,
      createdAt: Date.now() - 90_000,
    }),
  };

  const seedStroke5: WhiteboardOpEnvelope = {
    id: 'wb-seed-5',
    opType: 'add',
    authorId: maya.id,
    authorName: maya.name,
    timestamp: Date.now() - 85_000,
    encryptedPayload: await encryptJson(room1Key, {
      id: 'wb-seed-5',
      tool: 'text',
      color: '#0f172a',
      strokeWidth: 2,
      opacity: 1,
      points: [{ x: 405, y: 136 }],
      text: 'AES-256-GCM Vault',
      authorId: maya.id,
      authorName: maya.name,
      createdAt: Date.now() - 85_000,
    }),
  };

  const seedChat1: ChatMessageEnvelope = {
    id: 'msg-seed-1',
    roomId: room1.id,
    authorId: maya.id,
    authorName: maya.name,
    authorAvatar: maya.avatarUrl,
    timestamp: Date.now() - 80_000,
    encryptedPayload: await encryptJson(room1Key, {
      text: 'Uploaded the Q4 architecture notes and sketched the media-to-vault flow on the board.',
    }),
  };

  db = {
    users: [alex, maya, devon],
    rooms: [room1, room2],
    assets: [asset1, asset2],
    whiteboardOps: {
      [room1.id]: [seedStroke1, seedStroke2, seedStroke3, seedStroke4, seedStroke5],
      [room2.id]: [],
    },
    chatMessages: {
      [room1.id]: [seedChat1],
      [room2.id]: [],
    },
  };
  persistDb();
}

export function sanitizeUser(user: StoredUser): UserProfile {
  const { passwordHash: _ignored, ...profile } = user;
  return profile;
}

export function findUserByEmail(email: string): StoredUser | undefined {
  const normalized = email.trim().toLowerCase();
  return db.users.find((u) => u.email.toLowerCase() === normalized);
}

export function findUserById(id: string): StoredUser | undefined {
  return db.users.find((u) => u.id === id);
}

export function createUser(input: {
  name: string;
  email: string;
  role: string;
  passwordHash: string;
}): StoredUser {
  const user: StoredUser = {
    id: `usr-${crypto.randomBytes(6).toString('hex')}`,
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    role: input.role.trim() || 'Team Member',
    avatarUrl: '',
    createdAt: new Date().toISOString(),
    passwordHash: input.passwordHash,
  };
  db.users.push(user);
  persistDb();
  return user;
}

export function listRooms(activeCounts: Map<string, number>): RoomSummary[] {
  return db.rooms.map((room) => ({
    ...room,
    activeParticipants: activeCounts.get(room.id) || 0,
    assetCount: db.assets.filter((a) => a.roomId === room.id).length,
    whiteboardOpsCount: (db.whiteboardOps[room.id] || []).length,
  }));
}

export function getRoomById(roomId: string): StoredRoom | undefined {
  return db.rooms.find((r) => r.id === roomId);
}

export function createRoom(input: {
  name: string;
  projectCode: string;
  description: string;
  createdBy: string;
  createdByName: string;
  keyMode: 'generated' | 'passphrase';
  keySalt: string;
  keyFingerprintHint: string;
}): StoredRoom {
  const room: StoredRoom = {
    id: `room-${crypto.randomBytes(5).toString('hex')}`,
    name: input.name.trim(),
    projectCode: input.projectCode.trim().toUpperCase(),
    description: input.description.trim(),
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    createdAt: new Date().toISOString(),
    keyMode: input.keyMode,
    keySalt: input.keySalt,
    keyFingerprintHint: input.keyFingerprintHint,
  };
  db.rooms.unshift(room);
  db.whiteboardOps[room.id] = [];
  db.chatMessages[room.id] = [];
  persistDb();
  return room;
}

export function listAssets(roomId?: string): EncryptedAssetRecord[] {
  const list = roomId ? db.assets.filter((a) => a.roomId === roomId) : db.assets;
  return [...list].sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
}

export function getAssetById(assetId: string): EncryptedAssetRecord | undefined {
  return db.assets.find((a) => a.id === assetId);
}

export function saveEncryptedAsset(
  record: Omit<EncryptedAssetRecord, 'id' | 'uploadedAt'>,
  ciphertextBytes: Buffer,
): EncryptedAssetRecord {
  const id = `ast-${crypto.randomBytes(6).toString('hex')}`;
  const fullRecord: EncryptedAssetRecord = {
    ...record,
    id,
    uploadedAt: new Date().toISOString(),
  };
  const blobPath = resolveSafeBlobPath(id);
  fs.writeFileSync(blobPath, ciphertextBytes);
  db.assets.unshift(fullRecord);
  persistDb();
  return fullRecord;
}

export function deleteAssetById(assetId: string): boolean {
  const idx = db.assets.findIndex((a) => a.id === assetId);
  if (idx === -1) return false;
  db.assets.splice(idx, 1);
  try {
    const blobPath = resolveSafeBlobPath(assetId);
    if (fs.existsSync(blobPath)) {
      fs.unlinkSync(blobPath);
    }
  } catch {
    // ignore missing blob
  }
  persistDb();
  return true;
}

export function deleteRoomById(roomId: string): boolean {
  const idx = db.rooms.findIndex((r) => r.id === roomId);
  if (idx === -1) return false;
  db.rooms.splice(idx, 1);
  const roomAssets = db.assets.filter((a) => a.roomId === roomId);
  db.assets = db.assets.filter((a) => a.roomId !== roomId);
  for (const asset of roomAssets) {
    try {
      const blobPath = resolveSafeBlobPath(asset.id);
      if (fs.existsSync(blobPath)) {
        fs.unlinkSync(blobPath);
      }
    } catch {
      // ignore
    }
  }
  delete db.whiteboardOps[roomId];
  delete db.chatMessages[roomId];
  persistDb();
  return true;
}

export function getWhiteboardOps(roomId: string): WhiteboardOpEnvelope[] {
  return db.whiteboardOps[roomId] || [];
}

export function appendWhiteboardOp(roomId: string, op: WhiteboardOpEnvelope): void {
  if (!db.whiteboardOps[roomId]) {
    db.whiteboardOps[roomId] = [];
  }
  if (op.opType === 'clear') {
    db.whiteboardOps[roomId] = [op];
    persistDb();
    return;
  }
  if (db.whiteboardOps[roomId].some((existing) => existing.id === op.id)) {
    return;
  }
  db.whiteboardOps[roomId].push(op);
  if (db.whiteboardOps[roomId].length > 500) {
    db.whiteboardOps[roomId] = db.whiteboardOps[roomId].slice(-500);
  }
  persistDb();
}

export function getChatMessages(roomId: string): ChatMessageEnvelope[] {
  return db.chatMessages[roomId] || [];
}

export function appendChatMessage(roomId: string, msg: ChatMessageEnvelope): void {
  if (!db.chatMessages[roomId]) {
    db.chatMessages[roomId] = [];
  }
  if (db.chatMessages[roomId].some((m) => m.id === msg.id)) {
    return;
  }
  db.chatMessages[roomId].push(msg);
  if (db.chatMessages[roomId].length > 200) {
    db.chatMessages[roomId] = db.chatMessages[roomId].slice(-200);
  }
  persistDb();
}
