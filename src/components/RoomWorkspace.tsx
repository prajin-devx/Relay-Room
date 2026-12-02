import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import {
  ArrowLeft,
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  MonitorOff,
  PhoneOff,
  ShieldCheck,
  Lock,
  Upload,
  Send,
  PenTool,
  FolderLock,
  MessageSquare,
  Users,
  Eye,
  Trash2,
  Loader2,
  Columns2,
  Paperclip,
  SlidersHorizontal,
  Film,
  Music,
  Image as ImageIcon,
  FileText,
  Archive,
  X,
} from 'lucide-react';
import { deleteAsset, getAuthToken, uploadEncryptedAsset } from '../services/api';
import { createRelaySocket } from '../services/socket';
import {
  computeSha256Hex,
  decryptBytes,
  decryptJson,
  describeFileFormat,
  encryptBytes,
  encryptJson,
  formatBytes,
  resolveMimeType,
} from '../utils/crypto';
import { classifyDisplayMediaError, describeMediaStream, selectPeerStreams } from '../utils/webrtc';
import type {
  AssetCategory,
  ChatAttachmentRef,
  ChatMessageEnvelope,
  DecryptedChatMessage,
  EncryptedAssetRecord,
  RemoteCursor,
  RoomParticipant,
  RoomSummary,
  UserProfile,
  WhiteboardOpEnvelope,
} from '../types/collaboration';
import { VideoTile } from './VideoTile';
import { WhiteboardPanel } from './WhiteboardPanel';

interface RoomWorkspaceProps {
  room: RoomSummary;
  user: UserProfile;
  roomKey?: CryptoKey;
  keyFingerprint?: string;
  onOpenKeyVault: () => void;
  onPreviewAsset: (asset: EncryptedAssetRecord) => void;
  onLeaveRoom: () => void;
}

type SideTab = 'whiteboard' | 'files' | 'chat' | 'people';

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export function RoomWorkspace({
  room,
  user,
  roomKey,
  keyFingerprint,
  onOpenKeyVault,
  onPreviewAsset,
  onLeaveRoom,
}: RoomWorkspaceProps) {
  const [socketConnected, setSocketConnected] = useState(false);
  const [selfSocketId, setSelfSocketId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream[]>>({});
  const [remoteScreenFallback, setRemoteScreenFallback] = useState<Record<string, string>>({});
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  const [audioEnabled, setAudioEnabled] = useState(false);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [pinnedSocketId, setPinnedSocketId] = useState<string | null>(null);

  const [showDeviceModal, setShowDeviceModal] = useState(false);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [selectedVideoId, setSelectedVideoId] = useState('');

  const [stageMode, setStageMode] = useState<'split' | 'video' | 'whiteboard'>('split');
  const [sideTab, setSideTab] = useState<SideTab>('files');

  const [initialWbOps, setInitialWbOps] = useState<WhiteboardOpEnvelope[]>([]);
  const [incomingWbOp, setIncomingWbOp] = useState<WhiteboardOpEnvelope | null>(null);
  const [remoteCursors, setRemoteCursors] = useState<RemoteCursor[]>([]);

  const [assets, setAssets] = useState<EncryptedAssetRecord[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [assetError, setAssetError] = useState<string | null>(null);

  const [encryptedMessages, setEncryptedMessages] = useState<ChatMessageEnvelope[]>([]);
  const [decryptedMessages, setDecryptedMessages] = useState<DecryptedChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const cameraSendersRef = useRef<Map<string, { audio?: RTCRtpSender; video?: RTCRtpSender }>>(
    new Map(),
  );
  const screenSendersRef = useRef<Map<string, { video?: RTCRtpSender; audio?: RTCRtpSender }>>(
    new Map(),
  );
  const makingOfferRef = useRef<Map<string, boolean>>(new Map());
  const pendingNegotiationRef = useRef<Map<string, boolean>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const remoteFallbackUrlsRef = useRef<Map<string, string>>(new Map());
  const roomKeyRef = useRef<CryptoKey | undefined>(roomKey);
  roomKeyRef.current = roomKey;
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const selfSocketIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatAttachInputRef = useRef<HTMLInputElement | null>(null);

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === 'audioinput');
      const cams = devices.filter((d) => d.kind === 'videoinput');
      setAudioDevices(mics);
      setVideoDevices(cams);
      if (!selectedAudioId && mics[0]?.deviceId) setSelectedAudioId(mics[0].deviceId);
      if (!selectedVideoId && cams[0]?.deviceId) setSelectedVideoId(cams[0].deviceId);
    } catch {
      // ignore
    }
  }

  async function negotiateWithPeer(peerSocketId: string, pc: RTCPeerConnection) {
    if (!socketRef.current || pc.signalingState === 'closed') return;
    if (makingOfferRef.current.get(peerSocketId) || pc.signalingState !== 'stable') {
      pendingNegotiationRef.current.set(peerSocketId, true);
      return;
    }
    try {
      makingOfferRef.current.set(peerSocketId, true);
      pendingNegotiationRef.current.delete(peerSocketId);
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') {
        pendingNegotiationRef.current.set(peerSocketId, true);
        return;
      }
      await pc.setLocalDescription(offer);
      socketRef.current.emit('webrtc:offer', {
        targetSocketId: peerSocketId,
        sdp: pc.localDescription,
      });
    } catch {
      // Ignore negotiation race
    } finally {
      makingOfferRef.current.set(peerSocketId, false);
    }
  }

  async function attachStreamAndRenegotiate(stream: MediaStream) {
    localStreamRef.current = stream;
    setLocalStream(stream);

    for (const [peerSocketId, pc] of peerConnectionsRef.current.entries()) {
      const entry = cameraSendersRef.current.get(peerSocketId) || {};
      for (const track of stream.getTracks()) {
        if (track.kind === 'audio') {
          if (entry.audio) {
            await entry.audio.replaceTrack(track);
          } else {
            entry.audio = pc.addTrack(track, stream);
          }
        } else if (track.kind === 'video') {
          if (entry.video) {
            await entry.video.replaceTrack(track);
          } else {
            entry.video = pc.addTrack(track, stream);
          }
        }
      }
      cameraSendersRef.current.set(peerSocketId, entry);
    }
  }

  async function startLocalMedia(audioId?: string, videoId?: string) {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaNotice('Camera/microphone API unavailable — joined in collaboration mode.');
      return;
    }
    try {
      const constraints: MediaStreamConstraints = {
        audio: audioId ? { deviceId: { exact: audioId } } : true,
        video: videoId ? { deviceId: { exact: videoId } } : true,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      await attachStreamAndRenegotiate(stream);
      setAudioEnabled(true);
      setVideoEnabled(true);
      setMediaNotice(null);
      socketRef.current?.emit('media:state', { audioEnabled: true, videoEnabled: true });
      await refreshDevices();
    } catch {
      setMediaNotice(
        'Camera/mic unavailable or blocked — joined in audio-free collaboration mode.',
      );
    }
  }

  // Initialize local camera/mic gracefully on mount
  useEffect(() => {
    let active = true;

    async function initMedia() {
      if (!navigator.mediaDevices?.getUserMedia) {
        if (active)
          setMediaNotice('Camera/microphone API unavailable — joined in collaboration mode.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        await attachStreamAndRenegotiate(stream);
        setAudioEnabled(true);
        setVideoEnabled(true);
        setMediaNotice(null);
        await refreshDevices();
      } catch {
        if (active) {
          setMediaNotice(
            'Camera/mic unavailable or blocked — joined in audio-free collaboration mode.',
          );
        }
      }
    }

    void initMedia();

    return () => {
      active = false;
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Decrypt chat messages whenever encryptedMessages or roomKey changes
  useEffect(() => {
    let cancelled = false;

    async function decryptAll() {
      const results: DecryptedChatMessage[] = [];
      for (const msg of encryptedMessages) {
        if (!roomKey) {
          results.push({
            id: msg.id,
            authorId: msg.authorId,
            authorName: msg.authorName,
            authorAvatar: msg.authorAvatar,
            timestamp: msg.timestamp,
            text: '[Encrypted message — unlock room key to read]',
            decryptionFailed: true,
          });
          continue;
        }
        try {
          const decoded = await decryptJson<{ text: string; attachment?: ChatAttachmentRef }>(
            roomKey,
            msg.encryptedPayload,
          );
          results.push({
            id: msg.id,
            authorId: msg.authorId,
            authorName: msg.authorName,
            authorAvatar: msg.authorAvatar,
            timestamp: msg.timestamp,
            text: decoded.text,
            attachment: decoded.attachment,
          });
        } catch {
          results.push({
            id: msg.id,
            authorId: msg.authorId,
            authorName: msg.authorName,
            authorAvatar: msg.authorAvatar,
            timestamp: msg.timestamp,
            text: '[Unable to decrypt with current key]',
            decryptionFailed: true,
          });
        }
      }
      if (!cancelled) {
        setDecryptedMessages(results);
      }
    }

    void decryptAll();
    return () => {
      cancelled = true;
    };
  }, [encryptedMessages, roomKey]);

  // Connect Socket.io and manage WebRTC Mesh Signaling
  useEffect(() => {
    const token = getAuthToken();
    if (!token) return;

    const socket = createRelaySocket(token);
    socketRef.current = socket;

    const closePeer = (targetSocketId: string) => {
      const pc = peerConnectionsRef.current.get(targetSocketId);
      if (pc) {
        pc.close();
        peerConnectionsRef.current.delete(targetSocketId);
      }
      cameraSendersRef.current.delete(targetSocketId);
      screenSendersRef.current.delete(targetSocketId);
      makingOfferRef.current.delete(targetSocketId);
      pendingIceRef.current.delete(targetSocketId);
      setRemoteStreams((prev) => {
        if (!(targetSocketId in prev)) return prev;
        const next = { ...prev };
        delete next[targetSocketId];
        return next;
      });
    };

    const flushPendingIce = async (targetSocketId: string, pc: RTCPeerConnection) => {
      const queued = pendingIceRef.current.get(targetSocketId);
      if (!queued || queued.length === 0) return;
      pendingIceRef.current.delete(targetSocketId);
      for (const candidate of queued) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // Ignore stale candidate
        }
      }
    };

    const getOrCreatePeer = (targetSocketId: string): RTCPeerConnection => {
      const existing = peerConnectionsRef.current.get(targetSocketId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(ICE_SERVERS);
      peerConnectionsRef.current.set(targetSocketId, pc);

      if (localStreamRef.current) {
        const entry: { audio?: RTCRtpSender; video?: RTCRtpSender } = {};
        for (const track of localStreamRef.current.getTracks()) {
          const sender = pc.addTrack(track, localStreamRef.current);
          if (track.kind === 'audio') entry.audio = sender;
          if (track.kind === 'video') entry.video = sender;
        }
        cameraSendersRef.current.set(targetSocketId, entry);
      }
      if (screenStreamRef.current) {
        const screenSenders: { video?: RTCRtpSender; audio?: RTCRtpSender } = {};
        const screenVideo = screenStreamRef.current.getVideoTracks()[0];
        if (screenVideo && screenVideo.readyState === 'live') {
          screenSenders.video = pc.addTrack(screenVideo, screenStreamRef.current);
        }
        const screenAudio = screenStreamRef.current.getAudioTracks()[0];
        if (screenAudio && screenAudio.readyState === 'live') {
          screenSenders.audio = pc.addTrack(screenAudio, screenStreamRef.current);
        }
        if (screenSenders.video || screenSenders.audio) {
          screenSendersRef.current.set(targetSocketId, screenSenders);
        }
      }

      pc.onnegotiationneeded = () => {
        void negotiateWithPeer(targetSocketId, pc);
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit('webrtc:ice-candidate', {
            targetSocketId,
            candidate: event.candidate,
          });
        }
      };

      pc.ontrack = (event) => {
        const stream = event.streams[0] || new MediaStream([event.track]);
        const syncStreamList = () => {
          setRemoteStreams((prev) => ({
            ...prev,
            [targetSocketId]: (prev[targetSocketId] || []).filter((s) =>
              s.getTracks().some((t) => t.readyState === 'live'),
            ),
          }));
        };

        stream.addEventListener('removetrack', syncStreamList);
        event.track.onended = syncStreamList;

        setRemoteStreams((prev) => {
          const current = prev[targetSocketId] || [];
          const hasStream = current.some((s) => s.id === stream.id);
          const nextList = hasStream ? [...current] : [...current, stream];
          return {
            ...prev,
            [targetSocketId]: nextList,
          };
        });
      };

      return pc;
    };

    socket.on('connect', () => {
      setSocketConnected(true);
      socket.emit('room:join', {
        roomId: room.id,
        audioEnabled: Boolean(localStreamRef.current?.getAudioTracks()[0]?.enabled),
        videoEnabled: Boolean(localStreamRef.current?.getVideoTracks()[0]?.enabled),
        screenSharing: Boolean(screenStreamRef.current),
        screenStreamId: screenStreamRef.current?.id || null,
      });
    });

    socket.on('disconnect', () => {
      setSocketConnected(false);
    });

    socket.on(
      'room:state',
      (payload: {
        selfSocketId: string;
        participants: RoomParticipant[];
        existingPeers: RoomParticipant[];
        whiteboardOps: WhiteboardOpEnvelope[];
        chatMessages: ChatMessageEnvelope[];
        assets: EncryptedAssetRecord[];
      }) => {
        selfSocketIdRef.current = payload.selfSocketId;
        setSelfSocketId(payload.selfSocketId);
        setParticipants(payload.participants);
        setInitialWbOps(payload.whiteboardOps);
        setEncryptedMessages(payload.chatMessages);
        setAssets(payload.assets);

        for (const peer of payload.existingPeers) {
          getOrCreatePeer(peer.socketId);
        }
      },
    );

    socket.on('room:participant-joined', (participant: RoomParticipant) => {
      setParticipants((prev) => {
        if (prev.some((p) => p.socketId === participant.socketId)) return prev;
        return [...prev, participant];
      });
      getOrCreatePeer(participant.socketId);
    });

    socket.on('room:participant-left', ({ socketId }: { socketId: string }) => {
      setParticipants((prev) => prev.filter((p) => p.socketId !== socketId));
      setRemoteCursors((prev) => prev.filter((c) => c.socketId !== socketId));
      const oldUrl = remoteFallbackUrlsRef.current.get(socketId);
      if (oldUrl) {
        URL.revokeObjectURL(oldUrl);
        remoteFallbackUrlsRef.current.delete(socketId);
      }
      setRemoteScreenFallback((prev) => {
        if (!(socketId in prev)) return prev;
        const next = { ...prev };
        delete next[socketId];
        return next;
      });
      closePeer(socketId);
    });

    socket.on(
      'media:state',
      (state: {
        socketId: string;
        audioEnabled: boolean;
        videoEnabled: boolean;
        screenSharing: boolean;
        screenStreamId?: string | null;
      }) => {
        if (!state.screenSharing) {
          const oldUrl = remoteFallbackUrlsRef.current.get(state.socketId);
          if (oldUrl) {
            URL.revokeObjectURL(oldUrl);
            remoteFallbackUrlsRef.current.delete(state.socketId);
          }
          setRemoteScreenFallback((prev) => {
            if (!(state.socketId in prev)) return prev;
            const next = { ...prev };
            delete next[state.socketId];
            return next;
          });
        }
        setParticipants((prev) =>
          prev.map((p) =>
            p.socketId === state.socketId
              ? {
                  ...p,
                  audioEnabled: state.audioEnabled,
                  videoEnabled: state.videoEnabled,
                  screenSharing: state.screenSharing,
                  screenStreamId: state.screenStreamId ?? null,
                }
              : p,
          ),
        );
      },
    );

    socket.on(
      'screen:frame',
      async (payload: { socketId: string; iv: string; ciphertext: ArrayBuffer | Uint8Array }) => {
        const key = roomKeyRef.current;
        if (!key || !payload?.iv || !payload?.ciphertext) return;
        try {
          const cipherBytes =
            payload.ciphertext instanceof Uint8Array
              ? payload.ciphertext
              : new Uint8Array(payload.ciphertext);
          const plainBytes = await decryptBytes(key, payload.iv, cipherBytes);
          const copy = new Uint8Array(plainBytes);
          const blob = new Blob([copy.buffer], { type: 'image/jpeg' });
          const nextUrl = URL.createObjectURL(blob);
          const prevUrl = remoteFallbackUrlsRef.current.get(payload.socketId);
          if (prevUrl) {
            URL.revokeObjectURL(prevUrl);
          }
          remoteFallbackUrlsRef.current.set(payload.socketId, nextUrl);
          setRemoteScreenFallback((prev) => ({
            ...prev,
            [payload.socketId]: nextUrl,
          }));
        } catch {
          // Ignore frame if room key does not match
        }
      },
    );

    socket.on(
      'webrtc:offer',
      async ({ fromSocketId, sdp }: { fromSocketId: string; sdp: RTCSessionDescriptionInit }) => {
        const pc = getOrCreatePeer(fromSocketId);
        const polite = (selfSocketIdRef.current || '') < fromSocketId;
        const makingOffer = makingOfferRef.current.get(fromSocketId) || false;
        const offerCollision = makingOffer || pc.signalingState !== 'stable';

        if (!polite && offerCollision) {
          return;
        }

        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          await flushPendingIce(fromSocketId, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('webrtc:answer', {
            targetSocketId: fromSocketId,
            sdp: pc.localDescription,
          });
          if (pendingNegotiationRef.current.get(fromSocketId)) {
            void negotiateWithPeer(fromSocketId, pc);
          }
        } catch {
          // Ignore transient SDP error
        }
      },
    );

    socket.on(
      'webrtc:answer',
      async ({ fromSocketId, sdp }: { fromSocketId: string; sdp: RTCSessionDescriptionInit }) => {
        const pc = peerConnectionsRef.current.get(fromSocketId);
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          await flushPendingIce(fromSocketId, pc);
          if (pendingNegotiationRef.current.get(fromSocketId)) {
            void negotiateWithPeer(fromSocketId, pc);
          }
        } catch {
          // Ignore transient SDP error
        }
      },
    );

    socket.on(
      'webrtc:ice-candidate',
      async ({
        fromSocketId,
        candidate,
      }: {
        fromSocketId: string;
        candidate: RTCIceCandidateInit;
      }) => {
        const pc = getOrCreatePeer(fromSocketId);
        if (!pc.remoteDescription) {
          const queue = pendingIceRef.current.get(fromSocketId) || [];
          queue.push(candidate);
          pendingIceRef.current.set(fromSocketId, queue);
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // Ignore ICE timing error
        }
      },
    );

    socket.on('whiteboard:op', (op: WhiteboardOpEnvelope) => {
      setIncomingWbOp(op);
    });

    socket.on('cursor:move', (cursor: RemoteCursor) => {
      setRemoteCursors((prev) => {
        const filtered = prev.filter((c) => c.socketId !== cursor.socketId);
        return [...filtered, cursor];
      });
    });

    socket.on('chat:message', (msg: ChatMessageEnvelope) => {
      setEncryptedMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });
    });

    socket.on('asset:added', (asset: EncryptedAssetRecord) => {
      setAssets((prev) => {
        if (prev.some((a) => a.id === asset.id)) return prev;
        return [asset, ...prev];
      });
    });

    socket.on('asset:deleted', ({ assetId }: { assetId: string }) => {
      setAssets((prev) => prev.filter((a) => a.id !== assetId));
    });

    return () => {
      socket.emit('room:leave');
      socket.disconnect();
      for (const pc of peerConnectionsRef.current.values()) {
        pc.close();
      }
      peerConnectionsRef.current.clear();
      cameraSendersRef.current.clear();
      screenSendersRef.current.clear();
      makingOfferRef.current.clear();
      pendingIceRef.current.clear();
      for (const url of remoteFallbackUrlsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      remoteFallbackUrlsRef.current.clear();
    };
  }, [room.id]);

  // Encrypted Socket.io screen relay fallback when P2P WebRTC ICE cannot connect directly (NAT/firewall)
  useEffect(() => {
    if (!screenSharing || !screenStream || !roomKey) return;

    let cancelled = false;
    const videoEl = document.createElement('video');
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.srcObject = screenStream;
    void videoEl.play().catch(() => {});

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    const pumpFrame = async () => {
      if (cancelled || !socketRef.current) return;
      const peers = Array.from(peerConnectionsRef.current.values());
      if (peers.length === 0) return;

      const needsFallback = peers.some(
        (pc) => pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed',
      );
      if (!needsFallback) return;

      if (videoEl.readyState < 2 || videoEl.videoWidth === 0 || !ctx) return;

      const maxW = 960;
      const scale = Math.min(1, maxW / videoEl.videoWidth);
      const targetW = Math.max(1, Math.round(videoEl.videoWidth * scale));
      const targetH = Math.max(1, Math.round(videoEl.videoHeight * scale));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.drawImage(videoEl, 0, 0, targetW, targetH);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.65),
      );
      if (!blob || cancelled) return;

      const jpegBytes = new Uint8Array(await blob.arrayBuffer());
      const { ivBase64, ciphertext } = await encryptBytes(roomKey, jpegBytes);
      if (cancelled) return;

      socketRef.current?.emit('screen:frame', {
        iv: ivBase64,
        ciphertext,
        width: targetW,
        height: targetH,
      });
    };

    const initialTimer = window.setTimeout(() => {
      void pumpFrame();
    }, 650);
    const interval = window.setInterval(() => {
      void pumpFrame();
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      videoEl.srcObject = null;
    };
  }, [screenSharing, screenStream, roomKey]);

  function toggleAudio() {
    if (!localStreamRef.current) {
      void startLocalMedia(selectedAudioId || undefined, selectedVideoId || undefined);
      return;
    }
    const next = !audioEnabled;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = next;
    });
    setAudioEnabled(next);
    socketRef.current?.emit('media:state', { audioEnabled: next });
  }

  function toggleVideo() {
    if (!localStreamRef.current) {
      void startLocalMedia(selectedAudioId || undefined, selectedVideoId || undefined);
      return;
    }
    const next = !videoEnabled;
    localStreamRef.current.getVideoTracks().forEach((t) => {
      t.enabled = next;
    });
    setVideoEnabled(next);
    socketRef.current?.emit('media:state', { videoEnabled: next });
  }

  async function stopScreenShare() {
    const activeStream = screenStreamRef.current;
    screenStreamRef.current = null;
    if (activeStream) {
      activeStream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
    }
    setScreenStream(null);
    setScreenSharing(false);
    socketRef.current?.emit('media:state', {
      screenSharing: false,
      screenStreamId: null,
    });

    for (const [peerSocketId, pc] of peerConnectionsRef.current.entries()) {
      const senders = screenSendersRef.current.get(peerSocketId);
      if (senders) {
        if (senders.video) {
          try {
            pc.removeTrack(senders.video);
          } catch {
            await senders.video.replaceTrack(null);
          }
        }
        if (senders.audio) {
          try {
            pc.removeTrack(senders.audio);
          } catch {
            await senders.audio.replaceTrack(null);
          }
        }
        screenSendersRef.current.delete(peerSocketId);
      }
    }
  }

  async function toggleScreenShare() {
    if (screenSharing) {
      await stopScreenShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaNotice('Screen sharing is not supported in this browser environment.');
      return;
    }
    let displayStream: MediaStream;
    try {
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30 } },
          audio: true,
        });
      } catch (constraintErr) {
        const errName =
          typeof constraintErr === 'object' && constraintErr !== null && 'name' in constraintErr
            ? String((constraintErr as { name: unknown }).name)
            : '';
        if (
          errName === 'OverconstrainedError' ||
          errName === 'TypeError' ||
          errName === 'NotSupportedError'
        ) {
          displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
        } else {
          throw constraintErr;
        }
      }
    } catch (err) {
      setMediaNotice(classifyDisplayMediaError(err));
      return;
    }

    const screenTrack = displayStream.getVideoTracks()[0];
    if (!screenTrack) {
      displayStream.getTracks().forEach((t) => t.stop());
      setMediaNotice('Selected screen source did not provide a video track.');
      return;
    }
    const screenAudioTrack = displayStream.getAudioTracks()[0];

    screenStreamRef.current = displayStream;
    setScreenStream(displayStream);
    setScreenSharing(true);
    setMediaNotice(null);
    setStageMode((prev) => (prev === 'whiteboard' ? 'split' : prev));

    socketRef.current?.emit('media:state', {
      screenSharing: true,
      screenStreamId: displayStream.id,
    });

    screenTrack.onended = () => {
      void stopScreenShare();
    };

    for (const [peerSocketId, pc] of peerConnectionsRef.current.entries()) {
      const prevSenders = screenSendersRef.current.get(peerSocketId);
      if (prevSenders) {
        if (prevSenders.video) {
          try {
            pc.removeTrack(prevSenders.video);
          } catch {
            // ignore
          }
        }
        if (prevSenders.audio) {
          try {
            pc.removeTrack(prevSenders.audio);
          } catch {
            // ignore
          }
        }
      }
      const nextSenders: { video?: RTCRtpSender; audio?: RTCRtpSender } = {
        video: pc.addTrack(screenTrack, displayStream),
      };
      if (screenAudioTrack) {
        nextSenders.audio = pc.addTrack(screenAudioTrack, displayStream);
      }
      screenSendersRef.current.set(peerSocketId, nextSenders);
    }
  }

  async function encryptAndUploadFiles(files: FileList | File[], announceInChat: boolean) {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    if (!roomKey || !keyFingerprint) {
      onOpenKeyVault();
      return;
    }

    setAssetError(null);
    setUploading(true);
    try {
      for (let i = 0; i < fileArray.length; i++) {
        const file = fileArray[i];
        setUploadProgressText(
          fileArray.length > 1
            ? `Encrypting ${i + 1}/${fileArray.length}: ${file.name}`
            : `Encrypting ${file.name}...`,
        );

        const rawBuffer = await file.arrayBuffer();
        const plainBytes = new Uint8Array(rawBuffer);
        const sha256Hex = await computeSha256Hex(plainBytes);
        const { ivBase64, ciphertext } = await encryptBytes(roomKey, plainBytes);
        const effectiveMime = resolveMimeType(file.type, file.name);

        const saved = await uploadEncryptedAsset(room.id, {
          fileName: file.name,
          mimeType: effectiveMime,
          originalSize: file.size,
          sha256Hex,
          iv: ivBase64,
          keyFingerprint,
          ciphertextBytes: ciphertext,
        });

        setAssets((prev) => (prev.some((a) => a.id === saved.id) ? prev : [saved, ...prev]));

        if (announceInChat && socketRef.current) {
          const attachment: ChatAttachmentRef = {
            assetId: saved.id,
            fileName: saved.fileName,
            mimeType: saved.mimeType,
            originalSize: saved.originalSize,
            category: saved.category,
          };
          const encryptedPayload = await encryptJson(roomKey, {
            text: `Shared ${describeFileFormat(saved.mimeType, saved.fileName)}`,
            attachment,
          });
          socketRef.current.emit('chat:message', {
            id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            encryptedPayload,
          });
        }
      }
    } catch (err) {
      setAssetError(err instanceof Error ? err.message : 'Failed to encrypt and upload file.');
    } finally {
      setUploading(false);
      setUploadProgressText(null);
    }
  }

  async function handleSaveWhiteboardSnapshot(pngBytes: Uint8Array) {
    if (!roomKey || !keyFingerprint) {
      onOpenKeyVault();
      return;
    }
    const sha256Hex = await computeSha256Hex(pngBytes);
    const { ivBase64, ciphertext } = await encryptBytes(roomKey, pngBytes);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const saved = await uploadEncryptedAsset(room.id, {
      fileName: `whiteboard-${room.projectCode}-${stamp}.png`,
      mimeType: 'image/png',
      originalSize: pngBytes.byteLength,
      sha256Hex,
      iv: ivBase64,
      keyFingerprint,
      ciphertextBytes: ciphertext,
    });
    setAssets((prev) => (prev.some((a) => a.id === saved.id) ? prev : [saved, ...prev]));
  }

  async function handleDeleteAsset(assetId: string) {
    setAssetError(null);
    try {
      await deleteAsset(assetId);
      setAssets((prev) => prev.filter((a) => a.id !== assetId));
    } catch (err) {
      setAssetError(err instanceof Error ? err.message : 'Failed to delete asset.');
    }
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;

    if (!roomKey) {
      onOpenKeyVault();
      return;
    }

    const socket = socketRef.current;
    if (!socket?.connected) {
      setChatError('Realtime connection is offline. Wait for reconnection and try again.');
      return;
    }

    setChatError(null);
    try {
      const encryptedPayload = await encryptJson(roomKey, { text });
      if (!socket.connected) {
        throw new Error('Realtime connection dropped before the message was sent.');
      }
      socket.emit('chat:message', {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        encryptedPayload,
      });
      setChatInput('');
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to encrypt chat message.');
    }
  }

  function renderCategoryIcon(category: AssetCategory) {
    if (category === 'video') return <Film className="w-4 h-4 text-indigo-400 shrink-0" />;
    if (category === 'audio') return <Music className="w-4 h-4 text-emerald-400 shrink-0" />;
    if (category === 'image') return <ImageIcon className="w-4 h-4 text-sky-400 shrink-0" />;
    if (category === 'archive') return <Archive className="w-4 h-4 text-amber-400 shrink-0" />;
    return <FileText className="w-4 h-4 text-slate-300 shrink-0" />;
  }

  const remoteParticipants = useMemo(
    () => participants.filter((p) => p.socketId !== selfSocketId),
    [participants, selfSocketId],
  );

  const remoteStreamsByPeer = useMemo(() => {
    const map: Record<
      string,
      { cameraStream: MediaStream | null; screenStream: MediaStream | null }
    > = {};
    for (const peer of remoteParticipants) {
      const peerStreams = remoteStreams[peer.socketId] || [];
      const described = peerStreams.map((s) => ({
        ...describeMediaStream(s),
        stream: s,
      }));
      const selected = selectPeerStreams(described, peer.screenSharing, peer.screenStreamId);
      map[peer.socketId] = {
        cameraStream: selected.cameraStream?.stream || null,
        screenStream: selected.screenStream?.stream || null,
      };
    }
    return map;
  }, [remoteParticipants, remoteStreams]);

  const activeScreenSharer = useMemo(() => {
    if (screenSharing && screenStream) {
      return {
        socketId: selfSocketId || 'local',
        name: user.name,
        stream: screenStream,
        isLocal: true,
      };
    }
    const remoteSharer = remoteParticipants.find(
      (p) => p.screenSharing && remoteStreamsByPeer[p.socketId]?.screenStream,
    );
    if (remoteSharer) {
      return {
        socketId: remoteSharer.socketId,
        name: remoteSharer.name,
        stream: remoteStreamsByPeer[remoteSharer.socketId].screenStream,
        isLocal: false,
      };
    }
    const pendingRemoteSharer = remoteParticipants.find((p) => p.screenSharing);
    if (pendingRemoteSharer) {
      return {
        socketId: pendingRemoteSharer.socketId,
        name: pendingRemoteSharer.name,
        stream: null,
        isLocal: false,
      };
    }
    return null;
  }, [
    screenSharing,
    screenStream,
    selfSocketId,
    user.name,
    remoteParticipants,
    remoteStreamsByPeer,
  ]);

  const pinnedParticipant = useMemo(() => {
    if (!pinnedSocketId || pinnedSocketId === 'local') return null;
    return remoteParticipants.find((p) => p.socketId === pinnedSocketId) || null;
  }, [pinnedSocketId, remoteParticipants]);

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-slate-950 text-slate-100 lg:overflow-hidden">
      {/* Top Room Header */}
      <header className="px-3 sm:px-4 lg:px-6 py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onLeaveRoom}
            aria-label="Back to workspace dashboard"
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="font-display text-sm sm:text-base font-semibold text-white truncate">
                {room.name}
              </h1>
              <span className="hidden sm:inline text-xs font-mono text-slate-400 shrink-0">
                {room.projectCode}
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-400 whitespace-nowrap">
              <span>{socketConnected ? 'Connected' : 'Connecting...'}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{Math.max(1, participants.length)} in room</span>
              <span className="hidden sm:inline" aria-hidden="true">
                ·
              </span>
              <span className="hidden sm:inline font-mono tabular-nums">
                {keyFingerprint ? `Key ${keyFingerprint.slice(0, 9)}` : 'Key Locked'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden md:flex items-center gap-1 p-1 bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setStageMode('split')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                stageMode === 'split'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Split View
            </button>
            <button
              type="button"
              onClick={() => setStageMode('video')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                stageMode === 'video'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Video Focus
            </button>
            <button
              type="button"
              onClick={() => setStageMode('whiteboard')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                stageMode === 'whiteboard'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Whiteboard Focus
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenKeyVault}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 cursor-pointer ${
              roomKey
                ? 'border-emerald-700/60 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-950'
                : 'border-amber-600/60 bg-amber-950/60 text-amber-200 hover:bg-amber-950'
            }`}
          >
            {roomKey ? <ShieldCheck className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            <span>{roomKey ? 'E2EE Unlocked' : 'Unlock Key'}</span>
          </button>
        </div>
      </header>

      {mediaNotice && (
        <div className="px-4 py-1.5 bg-slate-900 border-b border-slate-800 text-xs text-slate-300 flex items-center justify-between gap-4 shrink-0">
          <span>{mediaNotice}</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() =>
                void startLocalMedia(selectedAudioId || undefined, selectedVideoId || undefined)
              }
              className="text-indigo-300 hover:text-indigo-200 underline cursor-pointer"
            >
              Retry Devices
            </button>
            <button
              type="button"
              onClick={() => setMediaNotice(null)}
              className="text-slate-400 hover:text-white underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {activeScreenSharer && stageMode === 'whiteboard' && (
        <div className="px-4 py-1.5 bg-indigo-950/80 border-b border-indigo-800/80 text-xs text-indigo-100 flex items-center justify-between gap-4 shrink-0">
          <span className="inline-flex items-center gap-2">
            <MonitorUp className="w-3.5 h-3.5 text-indigo-300" />
            <span>
              {activeScreenSharer.isLocal
                ? 'You are sharing your screen'
                : `${activeScreenSharer.name} is sharing their screen`}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setStageMode('split')}
            className="text-indigo-200 hover:text-white underline font-medium cursor-pointer shrink-0"
          >
            View Screen
          </button>
        </div>
      )}

      {/* Main Collaboration Stage */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 lg:overflow-hidden">
        {/* Left/Center Stage: Video Grid +/or Whiteboard */}
        <div className="lg:col-span-8 min-h-0 flex flex-col p-3 sm:p-4 gap-3 overflow-y-auto">
          {activeScreenSharer && stageMode !== 'whiteboard' && (
            <div className="shrink-0">
              <VideoTile
                name={`${activeScreenSharer.name}'s Screen`}
                stream={activeScreenSharer.stream}
                fallbackFrameUrl={
                  activeScreenSharer.isLocal
                    ? null
                    : remoteScreenFallback[activeScreenSharer.socketId] || null
                }
                isLocal={activeScreenSharer.isLocal}
                audioEnabled={true}
                videoEnabled={true}
                screenSharing={true}
                isExpanded={stageMode === 'video'}
                onToggleExpand={() => setStageMode((m) => (m === 'video' ? 'split' : 'video'))}
                onStopScreenShare={
                  activeScreenSharer.isLocal ? () => void stopScreenShare() : undefined
                }
              />
            </div>
          )}

          {pinnedParticipant && !activeScreenSharer && stageMode !== 'whiteboard' && (
            <div className="shrink-0">
              <VideoTile
                name={pinnedParticipant.name}
                avatarUrl={pinnedParticipant.avatarUrl}
                stream={remoteStreamsByPeer[pinnedParticipant.socketId]?.cameraStream || null}
                audioEnabled={pinnedParticipant.audioEnabled}
                videoEnabled={pinnedParticipant.videoEnabled}
                screenSharing={false}
                isPinned={true}
                onTogglePin={() => setPinnedSocketId(null)}
              />
            </div>
          )}

          {stageMode !== 'whiteboard' && (
            <div
              className={`grid gap-3 shrink-0 ${
                remoteParticipants.length === 0
                  ? 'grid-cols-1 sm:grid-cols-2'
                  : remoteParticipants.length === 1
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
              }`}
            >
              <VideoTile
                name={user.name}
                avatarUrl={user.avatarUrl}
                stream={localStream}
                isLocal={true}
                audioEnabled={audioEnabled}
                videoEnabled={videoEnabled}
                screenSharing={false}
                compact={stageMode === 'split'}
                isPinned={pinnedSocketId === 'local'}
                onTogglePin={() => setPinnedSocketId((p) => (p === 'local' ? null : 'local'))}
              />

              {remoteParticipants.length === 0 && (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 flex flex-col justify-between min-h-[150px]">
                  <div>
                    <div className="text-xs font-medium text-indigo-300">
                      Ready for Collaborators
                    </div>
                    <h2 className="font-display text-sm font-semibold text-white mt-1">
                      Waiting for peers to join {room.projectCode}
                    </h2>
                    <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                      Share your room invite or key fingerprint so teammates can join the WebRTC
                      mesh and draw on the encrypted whiteboard together.
                    </p>
                  </div>
                  <div className="pt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onOpenKeyVault}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      Room Key &amp; Invite
                    </button>
                  </div>
                </div>
              )}

              {remoteParticipants
                .filter((p) => p.socketId !== pinnedParticipant?.socketId)
                .map((peer) => (
                  <VideoTile
                    key={peer.socketId}
                    name={peer.name}
                    avatarUrl={peer.avatarUrl}
                    stream={remoteStreamsByPeer[peer.socketId]?.cameraStream || null}
                    audioEnabled={peer.audioEnabled}
                    videoEnabled={peer.videoEnabled}
                    screenSharing={false}
                    compact={stageMode === 'split'}
                    isPinned={pinnedSocketId === peer.socketId}
                    onTogglePin={() =>
                      setPinnedSocketId((p) => (p === peer.socketId ? null : peer.socketId))
                    }
                  />
                ))}
            </div>
          )}

          {(stageMode === 'split' || stageMode === 'whiteboard') && (
            <div className="flex-1 min-h-[340px]">
              <WhiteboardPanel
                roomId={room.id}
                userId={user.id}
                userName={user.name}
                roomKey={roomKey}
                initialOps={initialWbOps}
                incomingOp={incomingWbOp}
                remoteCursors={remoteCursors}
                onEmitOp={(op) => socketRef.current?.emit('whiteboard:op', op)}
                onEmitCursor={(pos) => socketRef.current?.emit('cursor:move', pos)}
                onSaveSnapshotToVault={handleSaveWhiteboardSnapshot}
                onRequestUnlock={onOpenKeyVault}
              />
            </div>
          )}
        </div>

        {/* Right Collaboration Drawer */}
        <aside
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFile(true);
          }}
          onDragLeave={() => setIsDraggingFile(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingFile(false);
            if (e.dataTransfer.files?.length) {
              void encryptAndUploadFiles(e.dataTransfer.files, sideTab === 'chat');
            }
          }}
          className={`lg:col-span-4 min-h-0 border-t lg:border-t-0 lg:border-l border-slate-800 bg-slate-900 flex flex-col relative ${
            isDraggingFile ? 'ring-2 ring-inset ring-indigo-500' : ''
          }`}
        >
          <div className="px-3 py-2 border-b border-slate-800 flex items-center gap-1 overflow-x-auto">
            {[
              {
                id: 'files' as SideTab,
                label: 'Files',
                icon: <FolderLock className="w-3.5 h-3.5" />,
                count: assets.length,
              },
              {
                id: 'chat' as SideTab,
                label: 'Chat',
                icon: <MessageSquare className="w-3.5 h-3.5" />,
                count: encryptedMessages.length,
              },
              {
                id: 'people' as SideTab,
                label: 'People',
                icon: <Users className="w-3.5 h-3.5" />,
                count: Math.max(1, participants.length),
              },
              {
                id: 'whiteboard' as SideTab,
                label: 'Board',
                icon: <PenTool className="w-3.5 h-3.5" />,
              },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  if (tab.id === 'whiteboard') {
                    setStageMode('whiteboard');
                  } else {
                    setSideTab(tab.id);
                  }
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  (tab.id === 'whiteboard' && stageMode === 'whiteboard') ||
                  (tab.id !== 'whiteboard' && sideTab === tab.id)
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    {tab.count}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {sideTab === 'files' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Encrypted Room Files</h2>
                    <p className="text-xs text-slate-400">
                      MP4, MP3, JPG/PNG, PDF, Word, PPT, Excel &amp; more
                    </p>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void encryptAndUploadFiles(e.target.files, false);
                      }
                      e.target.value = '';
                    }}
                    className="hidden"
                    aria-label="Upload encrypted file to room"
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => {
                      if (!roomKey) {
                        onOpenKeyVault();
                        return;
                      }
                      fileInputRef.current?.click();
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {uploading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{uploading ? 'Encrypting...' : 'Share File'}</span>
                  </button>
                </div>

                {uploadProgressText && (
                  <div className="px-3 py-2 rounded-lg bg-indigo-950/60 border border-indigo-800 text-xs text-indigo-200">
                    {uploadProgressText}
                  </div>
                )}

                {assetError && (
                  <div
                    role="alert"
                    className="p-2.5 rounded-lg bg-red-950/60 border border-red-800 text-xs text-red-200"
                  >
                    {assetError}
                  </div>
                )}

                {assets.length === 0 ? (
                  <div className="py-10 px-4 border border-dashed border-slate-700 rounded-lg text-center">
                    <p className="text-sm font-medium text-slate-200">
                      Drop any file here to share
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      Supports MP4, MP3, JPG, PNG, PDF, Word, PowerPoint, Excel, and archives up to
                      100 MB.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-800 border border-slate-800 rounded-lg bg-slate-950/50">
                    {assets.map((asset) => (
                      <li key={asset.id} className="p-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {renderCategoryIcon(asset.category)}
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white truncate">
                              {asset.fileName}
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 mt-0.5 tabular-nums">
                              <span>{formatBytes(asset.originalSize)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="truncate">{asset.uploadedByName}</span>
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onPreviewAsset(asset)}
                            aria-label={`Decrypt and open ${asset.fileName}`}
                            className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {(asset.uploadedBy === user.id || room.createdBy === user.id) && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteAsset(asset.id)}
                              aria-label={`Delete ${asset.fileName}`}
                              className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {sideTab === 'chat' && (
              <div className="flex flex-col h-full justify-between gap-3">
                <div className="space-y-3 overflow-y-auto">
                  {decryptedMessages.length === 0 ? (
                    <div className="py-10 px-4 border border-slate-800 rounded-lg text-center">
                      <p className="text-sm font-medium text-slate-200">Encrypted room chat</p>
                      <p className="text-xs text-slate-400 mt-1">
                        Send encrypted messages or attach MP4, MP3, images, PDFs, Word, or PPT
                        files.
                      </p>
                    </div>
                  ) : (
                    decryptedMessages.map((msg) => {
                      const linkedAsset = msg.attachment
                        ? assets.find((a) => a.id === msg.attachment!.assetId)
                        : undefined;
                      return (
                        <div
                          key={msg.id}
                          className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span className="font-medium text-slate-200">{msg.authorName}</span>
                            <span className="tabular-nums">
                              {new Date(msg.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <p
                            className={`text-xs leading-relaxed ${
                              msg.decryptionFailed ? 'text-amber-300 italic' : 'text-slate-100'
                            }`}
                          >
                            {msg.text}
                          </p>
                          {msg.attachment && (
                            <button
                              type="button"
                              disabled={!linkedAsset}
                              onClick={() => {
                                if (linkedAsset) {
                                  onPreviewAsset(linkedAsset);
                                }
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md border text-left transition-colors ${
                                linkedAsset
                                  ? 'bg-slate-900 border-slate-700 hover:border-indigo-500 cursor-pointer'
                                  : 'bg-slate-900/50 border-slate-800 opacity-65 cursor-not-allowed'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {renderCategoryIcon(msg.attachment.category)}
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-white truncate">
                                    {msg.attachment.fileName}
                                  </div>
                                  <div className="text-[11px] text-slate-400 tabular-nums">
                                    {formatBytes(msg.attachment.originalSize)} ·{' '}
                                    {linkedAsset ? 'Click to decrypt & open' : 'Removed from vault'}
                                  </div>
                                </div>
                              </div>
                              {linkedAsset && (
                                <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                              )}
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-800">
                  {uploadProgressText && (
                    <div className="text-[11px] text-indigo-300">{uploadProgressText}</div>
                  )}
                  <form onSubmit={handleSendChat} className="flex items-center gap-2">
                    <input
                      ref={chatAttachInputRef}
                      type="file"
                      multiple
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void encryptAndUploadFiles(e.target.files, true);
                        }
                        e.target.value = '';
                      }}
                      className="hidden"
                      aria-label="Attach encrypted file in chat"
                    />
                    <button
                      type="button"
                      disabled={uploading}
                      aria-label="Attach file to chat"
                      title="Attach MP4, MP3, image, PDF, Word, PPT, or any file"
                      onClick={() => {
                        if (!roomKey) {
                          onOpenKeyVault();
                          return;
                        }
                        chatAttachInputRef.current?.click();
                      }}
                      className="p-2 text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {uploading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Paperclip className="w-4 h-4" />
                      )}
                    </button>
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => {
                        setChatInput(e.target.value);
                        if (chatError) setChatError(null);
                      }}
                      placeholder={
                        roomKey ? 'Send encrypted message...' : 'Unlock room key to message...'
                      }
                      className="flex-1 px-3 py-2 text-xs bg-slate-950 border border-slate-700 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                    <button
                      type="submit"
                      aria-label="Send message"
                      className="p-2 text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg cursor-pointer shrink-0"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                  {chatError && (
                    <div
                      role="alert"
                      className="px-2.5 py-2 rounded-lg bg-red-950/60 border border-red-800 text-xs text-red-200"
                    >
                      {chatError}
                    </div>
                  )}
                </div>
              </div>
            )}

            {sideTab === 'people' && (
              <div className="space-y-3">
                <h2 className="text-sm font-semibold text-white">Active Participants</h2>
                <ul className="divide-y divide-slate-800 border border-slate-800 rounded-lg bg-slate-950/50">
                  {participants.map((p) => (
                    <li key={p.socketId} className="p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {p.avatarUrl ? (
                          <img
                            src={p.avatarUrl}
                            alt={p.name}
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-full object-cover shrink-0"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center text-xs font-semibold text-slate-200 shrink-0">
                            {p.name.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">
                            {p.name}
                            {p.socketId === selfSocketId ? ' (You)' : ''}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">{p.email}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 text-slate-400 shrink-0">
                        {p.screenSharing && <MonitorUp className="w-3.5 h-3.5 text-indigo-400" />}
                        {p.audioEnabled ? (
                          <Mic className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <MicOff className="w-3.5 h-3.5" />
                        )}
                        {p.videoEnabled ? (
                          <Video className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <VideoOff className="w-3.5 h-3.5" />
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Bottom Media Control Bar */}
      <footer className="sticky bottom-0 z-20 px-2 sm:px-4 py-2.5 sm:py-3 bg-slate-900 border-t border-slate-800 flex items-center justify-center gap-2 sm:gap-3 shrink-0">
        <button
          type="button"
          onClick={toggleAudio}
          aria-label={audioEnabled ? 'Mute microphone' : 'Unmute microphone'}
          className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            audioEnabled
              ? 'bg-slate-800 border-slate-700 text-white hover:bg-slate-700'
              : 'bg-red-950/60 border-red-800 text-red-200 hover:bg-red-950'
          }`}
        >
          {audioEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          <span className="hidden sm:inline">{audioEnabled ? 'Mute' : 'Unmute'}</span>
        </button>

        <button
          type="button"
          onClick={toggleVideo}
          aria-label={videoEnabled ? 'Stop video' : 'Start video'}
          className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            videoEnabled
              ? 'bg-slate-800 border-slate-700 text-white hover:bg-slate-700'
              : 'bg-red-950/60 border-red-800 text-red-200 hover:bg-red-950'
          }`}
        >
          {videoEnabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
          <span>{videoEnabled ? 'Stop Video' : 'Video'}</span>
        </button>

        <button
          type="button"
          onClick={() => void toggleScreenShare()}
          aria-label={screenSharing ? 'Stop sharing screen' : 'Share screen'}
          className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            screenSharing
              ? 'bg-indigo-600 border-indigo-500 text-white hover:bg-indigo-700'
              : 'bg-slate-800 border-slate-700 text-white hover:bg-slate-700'
          }`}
        >
          {screenSharing ? <MonitorOff className="w-4 h-4" /> : <MonitorUp className="w-4 h-4" />}
          <span>{screenSharing ? 'Stop Share' : 'Share'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            void refreshDevices();
            setShowDeviceModal(true);
          }}
          aria-label="Audio and video device settings"
          className="hidden sm:flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-white hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <SlidersHorizontal className="w-4 h-4" />
          <span>Devices</span>
        </button>

        <button
          type="button"
          onClick={() => setStageMode((m) => (m === 'whiteboard' ? 'split' : 'whiteboard'))}
          className="hidden md:flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-700 bg-slate-800 text-white hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Columns2 className="w-4 h-4" />
          <span>{stageMode === 'whiteboard' ? 'Show Video' : 'Focus Board'}</span>
        </button>

        <button
          type="button"
          onClick={onLeaveRoom}
          className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          <PhoneOff className="w-4 h-4" />
          <span>Leave</span>
        </button>
      </footer>

      {/* Device Settings Modal */}
      {showDeviceModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="device-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
        >
          <div className="w-full max-w-md bg-white text-slate-900 border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 id="device-modal-title" className="font-display text-base font-semibold">
                Audio &amp; Video Devices
              </h2>
              <button
                type="button"
                aria-label="Close device settings"
                onClick={() => setShowDeviceModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label
                  htmlFor="audio-device-select"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Microphone
                </label>
                <select
                  id="audio-device-select"
                  value={selectedAudioId}
                  onChange={(e) => setSelectedAudioId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {audioDevices.length === 0 ? (
                    <option value="">Default / No microphone detected</option>
                  ) : (
                    audioDevices.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Microphone ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label
                  htmlFor="video-device-select"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Camera
                </label>
                <select
                  id="video-device-select"
                  value={selectedVideoId}
                  onChange={(e) => setSelectedVideoId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {videoDevices.length === 0 ? (
                    <option value="">Default / No camera detected</option>
                  ) : (
                    videoDevices.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Camera ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDeviceModal(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void startLocalMedia(
                      selectedAudioId || undefined,
                      selectedVideoId || undefined,
                    );
                    setShowDeviceModal(false);
                  }}
                  className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg cursor-pointer"
                >
                  Apply &amp; Reconnect
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
