export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: string;
  avatarUrl: string;
  createdAt: string;
}

export interface RoomSummary {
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
  activeParticipants: number;
  assetCount: number;
  whiteboardOpsCount: number;
}

export interface EncryptedEnvelope {
  iv: string; // base64 12-byte IV
  ciphertext: string; // base64 AES-GCM ciphertext + auth tag
}

export type AssetCategory =
  | 'document'
  | 'image'
  | 'video'
  | 'audio'
  | 'design'
  | 'archive'
  | 'other';

export interface EncryptedAssetRecord {
  id: string;
  roomId: string;
  roomName: string;
  fileName: string;
  mimeType: string;
  originalSize: number;
  encryptedSize: number;
  sha256Hex: string;
  iv: string;
  keyFingerprint: string;
  uploadedBy: string;
  uploadedByName: string;
  uploadedAt: string;
  category: AssetCategory;
}

export type WhiteboardTool =
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'eraser';

export interface Point {
  x: number;
  y: number;
}

export interface WhiteboardElement {
  id: string;
  tool: Exclude<WhiteboardTool, 'eraser'>;
  color: string;
  strokeWidth: number;
  opacity: number;
  points: Point[];
  text?: string;
  authorId: string;
  authorName: string;
  createdAt: number;
}

export interface WhiteboardOpEnvelope {
  id: string;
  opType: 'add' | 'remove' | 'clear';
  targetId?: string;
  authorId: string;
  authorName: string;
  timestamp: number;
  encryptedPayload?: EncryptedEnvelope;
  plainElement?: WhiteboardElement;
}

export interface ChatAttachmentRef {
  assetId: string;
  fileName: string;
  mimeType: string;
  originalSize: number;
  category: AssetCategory;
}

export interface ChatMessageEnvelope {
  id: string;
  roomId: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  timestamp: number;
  encryptedPayload: EncryptedEnvelope;
}

export interface DecryptedChatMessage {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  timestamp: number;
  text: string;
  attachment?: ChatAttachmentRef;
  decryptionFailed?: boolean;
}

export interface RoomParticipant {
  socketId: string;
  userId: string;
  name: string;
  email: string;
  avatarUrl: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  screenStreamId?: string | null;
  joinedAt: number;
}

export interface RemoteCursor {
  socketId: string;
  userId: string;
  name: string;
  color: string;
  x: number;
  y: number;
  updatedAt: number;
}
