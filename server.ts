import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Server as SocketIOServer } from 'socket.io';
import {
  hashPassword,
  requireAuth,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
  type AuthenticatedRequest,
  type TokenPayload,
} from './server/auth.ts';
import {
  appendChatMessage,
  appendWhiteboardOp,
  createRoom,
  createUser,
  deleteAssetById,
  deleteRoomById,
  findUserByEmail,
  findUserById,
  getAssetById,
  getChatMessages,
  getRoomById,
  getWhiteboardOps,
  initializeStore,
  listAssets,
  listRooms,
  resolveSafeBlobPath,
  sanitizeUser,
  saveEncryptedAsset,
} from './server/store.ts';
import {
  createSlidingWindowRateLimiter,
  getBufferByteLength,
  isValidEncryptedEnvelope,
  isValidWhiteboardOpInput,
} from './server/security.ts';
import { categorizeMimeType, resolveMimeType } from './src/utils/crypto.ts';
import type {
  ChatMessageEnvelope,
  RoomParticipant,
  WhiteboardOpEnvelope,
} from './src/types/collaboration.ts';

const PORT = Number(process.env.PORT) || 3000;
const MAX_ENCRYPTED_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB per encrypted file
const MAX_SCREEN_FRAME_BYTES = 1.5 * 1024 * 1024; // 1.5 MB max encrypted relay frame

// Sliding-window auth rate limiter (30 requests per 5 minutes per client IP)
const authRateLimiter = createSlidingWindowRateLimiter({
  windowMs: 5 * 60 * 1000,
  maxAttempts: 30,
});

// Authoritative real-time room participant map: roomId -> Map<socketId, RoomParticipant>
const roomRosters = new Map<string, Map<string, RoomParticipant>>();

function getActiveRoomCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [roomId, roster] of roomRosters.entries()) {
    if (roster.size > 0) {
      counts.set(roomId, roster.size);
    }
  }
  return counts;
}

async function startServer(): Promise<void> {
  await initializeStore();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));
  app.use(express.raw({ type: 'application/octet-stream', limit: '105mb' }));

  // Production security headers (compatible with iframe preview)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    next();
  });

  const server = http.createServer(app);

  // The frontend is hosted separately from this server in production, so the
  // Socket.IO handshake (HTTP long-polling) needs an explicit allow-list.
  // CLIENT_ORIGIN accepts a comma-separated list; without it we allow any
  // origin, which keeps local development and single-service deployments easy.
  const clientOrigins = (process.env.CLIENT_ORIGIN ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const io = new SocketIOServer(server, {
    cors: {
      origin: clientOrigins.length > 0 ? clientOrigins : true,
      methods: ['GET', 'POST'],
    },
    maxHttpBufferSize: 2 * 1024 * 1024,
  });

  const enforceAuthRateLimit = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const decision = authRateLimiter.check(clientIp);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.status(429).json({
        error: 'Too many authentication attempts. Please wait a moment and try again.',
      });
      return;
    }
    next();
  };

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      activeRooms: getActiveRoomCounts().size,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  // --- AUTH ROUTES ---
  app.post('/api/auth/register', enforceAuthRateLimit, (req, res) => {
    const { name, email, password, role } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
      res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
      return;
    }
    if (
      typeof email !== 'string' ||
      email.trim().length > 160 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }

    if (findUserByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const user = createUser({
      name,
      email,
      role: typeof role === 'string' && role.trim() ? role : 'Collaborator',
      passwordHash: hashPassword(password),
    });

    const token = signSessionToken({
      sub: user.id,
      email: user.email,
      name: user.name,
    });

    res.status(201).json({ token, user: sanitizeUser(user) });
  });

  app.post('/api/auth/login', enforceAuthRateLimit, (req, res) => {
    const { email, password } = req.body ?? {};
    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      email.length > 160 ||
      password.length > 128
    ) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signSessionToken({
      sub: user.id,
      email: user.email,
      name: user.name,
    });

    res.json({ token, user: sanitizeUser(user) });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser ? findUserById(req.authUser.sub) : undefined;
    if (!user) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }
    res.json({ user: sanitizeUser(user) });
  });

  // --- ROOM ROUTES ---
  app.get('/api/rooms', requireAuth, (_req, res) => {
    res.json({ rooms: listRooms(getActiveRoomCounts()) });
  });

  app.post('/api/rooms', requireAuth, (req: AuthenticatedRequest, res) => {
    const { name, projectCode, description, keyMode, keySalt, keyFingerprintHint } = req.body ?? {};
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
      res.status(400).json({ error: 'Room name must be between 2 and 80 characters.' });
      return;
    }
    if (typeof projectCode !== 'string' || !/^[A-Za-z0-9_-]{2,16}$/.test(projectCode.trim())) {
      res.status(400).json({ error: 'Project code must be 2-16 alphanumeric characters.' });
      return;
    }
    if (keyMode !== 'generated' && keyMode !== 'passphrase') {
      res.status(400).json({ error: 'Invalid encryption key mode.' });
      return;
    }
    if (
      typeof keySalt !== 'string' ||
      keySalt.length < 4 ||
      keySalt.length > 128 ||
      typeof keyFingerprintHint !== 'string' ||
      keyFingerprintHint.length < 8 ||
      keyFingerprintHint.length > 64
    ) {
      res.status(400).json({ error: 'Encryption key metadata is required.' });
      return;
    }
    if (typeof description === 'string' && description.trim().length > 500) {
      res.status(400).json({ error: 'Room description must be 500 characters or fewer.' });
      return;
    }

    const authUser = req.authUser!;
    const room = createRoom({
      name,
      projectCode,
      description: typeof description === 'string' ? description : '',
      createdBy: authUser.sub,
      createdByName: authUser.name,
      keyMode,
      keySalt,
      keyFingerprintHint,
    });

    const summary = {
      ...room,
      activeParticipants: 0,
      assetCount: 0,
      whiteboardOpsCount: 0,
    };

    io.emit('workspace:room-created', summary);
    res.status(201).json({ room: summary });
  });

  app.delete('/api/rooms/:roomId', requireAuth, (req: AuthenticatedRequest, res) => {
    const room = getRoomById(req.params.roomId);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    if (room.createdBy !== req.authUser!.sub) {
      res.status(403).json({ error: 'Only the room creator can delete this room.' });
      return;
    }
    deleteRoomById(room.id);
    roomRosters.delete(room.id);
    io.emit('workspace:room-deleted', { roomId: room.id });
    res.json({ deleted: true, roomId: room.id });
  });

  // --- ENCRYPTED ASSET ROUTES (Supports both Binary Stream up to 100 MB & JSON Base64) ---
  app.get('/api/assets', requireAuth, (req, res) => {
    const roomId = typeof req.query.roomId === 'string' ? req.query.roomId : undefined;
    res.json({ assets: listAssets(roomId) });
  });

  app.post('/api/rooms/:roomId/assets', requireAuth, (req: AuthenticatedRequest, res) => {
    const { roomId } = req.params;
    const room = getRoomById(roomId);
    if (!room) {
      res.status(404).json({ error: 'Collaboration room not found.' });
      return;
    }

    let meta: Record<string, unknown> = {};
    let ciphertextBytes: Buffer;

    if (Buffer.isBuffer(req.body)) {
      const headerMeta = req.headers['x-asset-meta'];
      if (typeof headerMeta !== 'string' || !headerMeta) {
        res.status(400).json({ error: 'Missing X-Asset-Meta header for binary encrypted upload.' });
        return;
      }
      try {
        meta = JSON.parse(decodeURIComponent(headerMeta)) as Record<string, unknown>;
      } catch {
        res.status(400).json({ error: 'Malformed X-Asset-Meta header.' });
        return;
      }
      ciphertextBytes = req.body;
    } else {
      meta = (req.body ?? {}) as Record<string, unknown>;
      if (typeof meta.ciphertextBase64 !== 'string') {
        res.status(400).json({ error: 'Encrypted payload is required.' });
        return;
      }
      ciphertextBytes = Buffer.from(meta.ciphertextBase64, 'base64');
    }

    const { fileName, mimeType, originalSize, sha256Hex, iv, keyFingerprint } = meta;

    if (typeof fileName !== 'string' || fileName.trim().length === 0 || fileName.length > 220) {
      res.status(400).json({ error: 'Invalid file name.' });
      return;
    }
    if (
      typeof iv !== 'string' ||
      iv.length < 8 ||
      typeof sha256Hex !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(sha256Hex)
    ) {
      res.status(400).json({ error: 'Valid IV and SHA-256 digest are required.' });
      return;
    }
    if (
      typeof originalSize !== 'number' ||
      originalSize < 0 ||
      originalSize > MAX_ENCRYPTED_UPLOAD_BYTES
    ) {
      res.status(400).json({ error: 'File exceeds maximum 100 MB limit.' });
      return;
    }

    if (
      ciphertextBytes.byteLength === 0 ||
      ciphertextBytes.byteLength > MAX_ENCRYPTED_UPLOAD_BYTES + 65536
    ) {
      res.status(400).json({ error: 'Invalid ciphertext payload size.' });
      return;
    }

    const authUser = req.authUser!;
    const safeFileName = path.basename(fileName.trim());
    const resolvedMime = resolveMimeType(
      typeof mimeType === 'string' ? mimeType : '',
      safeFileName,
    );

    const asset = saveEncryptedAsset(
      {
        roomId: room.id,
        roomName: room.name,
        fileName: safeFileName,
        mimeType: resolvedMime,
        originalSize,
        encryptedSize: ciphertextBytes.byteLength,
        sha256Hex: sha256Hex.toLowerCase(),
        iv,
        keyFingerprint:
          typeof keyFingerprint === 'string' && keyFingerprint
            ? keyFingerprint
            : room.keyFingerprintHint,
        uploadedBy: authUser.sub,
        uploadedByName: authUser.name,
        category: categorizeMimeType(resolvedMime, safeFileName),
      },
      ciphertextBytes,
    );

    io.to(room.id).emit('asset:added', asset);
    io.emit('workspace:asset-added', asset);
    res.status(201).json({ asset });
  });

  app.get('/api/assets/:assetId/blob', requireAuth, (req, res) => {
    const asset = getAssetById(req.params.assetId);
    if (!asset) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }
    try {
      const blobPath = resolveSafeBlobPath(asset.id);
      if (!fs.existsSync(blobPath)) {
        res.status(404).json({ error: 'Encrypted file blob missing on storage.' });
        return;
      }
      const data = fs.readFileSync(blobPath);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${asset.id}.enc"`);
      res.send(data);
    } catch {
      res.status(400).json({ error: 'Invalid asset reference.' });
    }
  });

  app.delete('/api/assets/:assetId', requireAuth, (req: AuthenticatedRequest, res) => {
    const asset = getAssetById(req.params.assetId);
    if (!asset) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }
    const room = getRoomById(asset.roomId);
    const requesterId = req.authUser!.sub;
    const isOwner = asset.uploadedBy === requesterId || room?.createdBy === requesterId;
    if (!isOwner) {
      res.status(403).json({ error: 'Only the uploader or room owner can delete this asset.' });
      return;
    }

    deleteAssetById(asset.id);
    io.to(asset.roomId).emit('asset:deleted', { assetId: asset.id, roomId: asset.roomId });
    io.emit('workspace:asset-deleted', { assetId: asset.id, roomId: asset.roomId });
    res.json({ deleted: true, assetId: asset.id });
  });

  // --- SOCKET.IO REAL-TIME SIGNALING & COLLABORATION ---
  io.use((socket, next) => {
    const token =
      typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : null;
    if (!token) {
      next(new Error('Unauthorized socket connection'));
      return;
    }
    const payload = verifySessionToken(token);
    if (!payload) {
      next(new Error('Invalid or expired session token'));
      return;
    }
    socket.data.user = payload;
    next();
  });

  io.on('connection', (socket) => {
    const authPayload = socket.data.user as TokenPayload;
    const userRecord = findUserById(authPayload.sub);
    let currentRoomId: string | null = null;

    const leaveCurrentRoom = () => {
      if (!currentRoomId) return;
      const roster = roomRosters.get(currentRoomId);
      if (roster) {
        roster.delete(socket.id);
        if (roster.size === 0) {
          roomRosters.delete(currentRoomId);
        }
      }
      socket.to(currentRoomId).emit('room:participant-left', {
        socketId: socket.id,
        userId: authPayload.sub,
      });
      io.emit('workspace:roster-updated', {
        roomId: currentRoomId,
        activeParticipants: roomRosters.get(currentRoomId)?.size || 0,
      });
      socket.leave(currentRoomId);
      currentRoomId = null;
    };

    socket.on(
      'room:join',
      (payload: {
        roomId?: string;
        audioEnabled?: boolean;
        videoEnabled?: boolean;
        screenSharing?: boolean;
        screenStreamId?: string | null;
      }) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId : '';
        const room = getRoomById(roomId);
        if (!room) {
          socket.emit('room:error', { error: 'Room not found.' });
          return;
        }

        if (currentRoomId && currentRoomId !== roomId) {
          leaveCurrentRoom();
        }

        currentRoomId = roomId;
        socket.join(roomId);

        if (!roomRosters.has(roomId)) {
          roomRosters.set(roomId, new Map());
        }
        const roster = roomRosters.get(roomId)!;

        const participant: RoomParticipant = {
          socketId: socket.id,
          userId: authPayload.sub,
          name: userRecord?.name || authPayload.name,
          email: authPayload.email,
          avatarUrl: userRecord?.avatarUrl || '',
          audioEnabled: Boolean(payload.audioEnabled),
          videoEnabled: Boolean(payload.videoEnabled),
          screenSharing: Boolean(payload.screenSharing),
          screenStreamId:
            typeof payload.screenStreamId === 'string' ? payload.screenStreamId : null,
          joinedAt: Date.now(),
        };

        const existingPeers = Array.from(roster.values());
        roster.set(socket.id, participant);

        socket.emit('room:state', {
          roomId,
          selfSocketId: socket.id,
          participants: Array.from(roster.values()),
          existingPeers,
          whiteboardOps: getWhiteboardOps(roomId),
          chatMessages: getChatMessages(roomId),
          assets: listAssets(roomId),
        });

        socket.to(roomId).emit('room:participant-joined', participant);
        io.emit('workspace:roster-updated', {
          roomId,
          activeParticipants: roster.size,
        });
      },
    );

    socket.on('room:leave', () => {
      leaveCurrentRoom();
    });

    socket.on(
      'media:state',
      (state: {
        audioEnabled?: boolean;
        videoEnabled?: boolean;
        screenSharing?: boolean;
        screenStreamId?: string | null;
      }) => {
        if (!currentRoomId) return;
        const roster = roomRosters.get(currentRoomId);
        const participant = roster?.get(socket.id);
        if (!participant) return;

        if (typeof state.audioEnabled === 'boolean') participant.audioEnabled = state.audioEnabled;
        if (typeof state.videoEnabled === 'boolean') participant.videoEnabled = state.videoEnabled;
        if (typeof state.screenSharing === 'boolean')
          participant.screenSharing = state.screenSharing;
        if (state.screenStreamId === null || typeof state.screenStreamId === 'string') {
          participant.screenStreamId = state.screenStreamId;
        }

        socket.to(currentRoomId).emit('media:state', {
          socketId: socket.id,
          audioEnabled: participant.audioEnabled,
          videoEnabled: participant.videoEnabled,
          screenSharing: participant.screenSharing,
          screenStreamId: participant.screenStreamId ?? null,
        });
      },
    );

    // Ephemeral E2EE Screen Relay Fallback (used only when WebRTC P2P ICE is not connected)
    socket.on(
      'screen:frame',
      (payload: {
        iv?: string;
        ciphertext?: Buffer | Uint8Array;
        width?: number;
        height?: number;
      }) => {
        if (
          !currentRoomId ||
          typeof payload?.iv !== 'string' ||
          payload.iv.length < 8 ||
          payload.iv.length > 64
        ) {
          return;
        }
        const byteLen = getBufferByteLength(payload.ciphertext);
        if (byteLen === 0 || byteLen > MAX_SCREEN_FRAME_BYTES) return;
        const roster = roomRosters.get(currentRoomId);
        const participant = roster?.get(socket.id);
        if (!participant?.screenSharing) return;
        socket.to(currentRoomId).emit('screen:frame', {
          socketId: socket.id,
          iv: payload.iv,
          ciphertext: payload.ciphertext,
          width: typeof payload.width === 'number' ? payload.width : undefined,
          height: typeof payload.height === 'number' ? payload.height : undefined,
        });
      },
    );

    // WebRTC Mesh Signaling
    socket.on('webrtc:offer', (data: { targetSocketId: string; sdp: unknown }) => {
      if (!currentRoomId || !data?.targetSocketId) return;
      const roster = roomRosters.get(currentRoomId);
      if (!roster?.has(data.targetSocketId)) return;
      io.to(data.targetSocketId).emit('webrtc:offer', {
        fromSocketId: socket.id,
        sdp: data.sdp,
      });
    });

    socket.on('webrtc:answer', (data: { targetSocketId: string; sdp: unknown }) => {
      if (!currentRoomId || !data?.targetSocketId) return;
      const roster = roomRosters.get(currentRoomId);
      if (!roster?.has(data.targetSocketId)) return;
      io.to(data.targetSocketId).emit('webrtc:answer', {
        fromSocketId: socket.id,
        sdp: data.sdp,
      });
    });

    socket.on('webrtc:ice-candidate', (data: { targetSocketId: string; candidate: unknown }) => {
      if (!currentRoomId || !data?.targetSocketId) return;
      const roster = roomRosters.get(currentRoomId);
      if (!roster?.has(data.targetSocketId)) return;
      io.to(data.targetSocketId).emit('webrtc:ice-candidate', {
        fromSocketId: socket.id,
        candidate: data.candidate,
      });
    });

    // Collaborative Encrypted Whiteboard Operations
    socket.on('whiteboard:op', (op: WhiteboardOpEnvelope) => {
      if (!currentRoomId || !isValidWhiteboardOpInput(op)) return;
      const sanitizedOp: WhiteboardOpEnvelope = {
        id: op.id,
        opType: op.opType,
        targetId: typeof op.targetId === 'string' ? op.targetId : undefined,
        authorId: authPayload.sub,
        authorName: userRecord?.name || authPayload.name,
        timestamp: Date.now(),
        encryptedPayload: op.encryptedPayload,
      };
      appendWhiteboardOp(currentRoomId, sanitizedOp);
      socket.to(currentRoomId).emit('whiteboard:op', sanitizedOp);
    });

    // Ephemeral Live Cursor Positions
    socket.on('cursor:move', (pos: { x: number; y: number; color?: string }) => {
      if (
        !currentRoomId ||
        typeof pos?.x !== 'number' ||
        typeof pos?.y !== 'number' ||
        !Number.isFinite(pos.x) ||
        !Number.isFinite(pos.y)
      ) {
        return;
      }
      socket.to(currentRoomId).emit('cursor:move', {
        socketId: socket.id,
        userId: authPayload.sub,
        name: userRecord?.name || authPayload.name,
        color:
          typeof pos.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(pos.color)
            ? pos.color
            : '#4f46e5',
        x: pos.x,
        y: pos.y,
        updatedAt: Date.now(),
      });
    });

    // Encrypted Chat Messages
    socket.on(
      'chat:message',
      (payload: { id?: string; encryptedPayload?: { iv: string; ciphertext: string } }) => {
        if (!currentRoomId || !isValidEncryptedEnvelope(payload?.encryptedPayload, 64_000)) {
          return;
        }
        const msgId =
          typeof payload.id === 'string' && payload.id.length > 0 && payload.id.length <= 120
            ? payload.id
            : `msg-${crypto.randomBytes(6).toString('hex')}`;
        const msg: ChatMessageEnvelope = {
          id: msgId,
          roomId: currentRoomId,
          authorId: authPayload.sub,
          authorName: userRecord?.name || authPayload.name,
          authorAvatar: userRecord?.avatarUrl || '',
          timestamp: Date.now(),
          encryptedPayload: payload.encryptedPayload,
        };
        appendChatMessage(currentRoomId, msg);
        io.to(currentRoomId).emit('chat:message', msg);
      },
    );

    socket.on('disconnect', () => {
      leaveCurrentRoom();
    });
  });

  // Unknown API endpoints always return structured JSON 404 before SPA fallback
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // SERVE_STATIC is kept separate from NODE_ENV so Railway can install dev
  // dependencies during the build (Tailwind/Vite) while still serving dist at
  // runtime. NODE_ENV=production remains supported for other deployments.
  const isProd = process.env.NODE_ENV === 'production' || process.env.SERVE_STATIC === '1';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use('/assets', express.static(assetsDir, { maxAge: '7d', immutable: true }));
    }
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global error handler returning structured JSON without stack traces
  app.use(
    (
      err: { status?: number; type?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (err?.type === 'entity.too.large' || err?.status === 413) {
        res.status(413).json({ error: 'Payload exceeds maximum allowed upload size.' });
        return;
      }
      if (err?.type === 'entity.parse.failed' || err?.status === 400) {
        res.status(400).json({ error: 'Malformed request body.' });
        return;
      }
      res.status(500).json({ error: 'Internal server error.' });
    },
  );

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `RelayRoom server listening on http://0.0.0.0:${PORT} (${isProd ? 'production' : 'development'})`,
    );
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down RelayRoom gracefully...`);
    io.close(() => {
      server.close(() => {
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 4000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start RelayRoom server:', err);
  process.exit(1);
});
