import React, { useMemo, useRef, useState } from 'react';
import {
  FolderLock,
  Video,
  KeyRound,
  Plus,
  Search,
  Upload,
  Eye,
  Download,
  Trash2,
  ShieldCheck,
  Lock,
  LogOut,
  Users,
  FileText,
  Image as ImageIcon,
  Film,
  Music,
  Layers,
  Archive,
  Loader2,
} from 'lucide-react';
import {
  deleteAsset,
  deleteRoom,
  downloadEncryptedBlob,
  uploadEncryptedAsset,
} from '../services/api';
import {
  computeSha256Hex,
  decryptBytes,
  describeFileFormat,
  encryptBytes,
  formatBytes,
  resolveMimeType,
} from '../utils/crypto';
import type { EncryptedAssetRecord, RoomSummary, UserProfile } from '../types/collaboration';

interface AssetDashboardProps {
  user: UserProfile;
  rooms: RoomSummary[];
  assets: EncryptedAssetRecord[];
  loading: boolean;
  error: string | null;
  unlockedKeys: Record<string, { key: CryptoKey; fingerprint: string; rawKey?: string }>;
  onRefresh: () => void;
  onOpenCreateRoom: () => void;
  onJoinRoom: (room: RoomSummary) => void;
  onOpenKeyVault: (room: RoomSummary) => void;
  onPreviewAsset: (asset: EncryptedAssetRecord) => void;
  onAssetCreated: (asset: EncryptedAssetRecord) => void;
  onAssetDeleted: (assetId: string) => void;
  onRoomDeleted: (roomId: string) => void;
  onSignOut: () => void;
}

type NavSection = 'overview' | 'assets' | 'security';
type CategoryFilter = 'all' | 'document' | 'media' | 'image' | 'archive';

export function AssetDashboard({
  user,
  rooms,
  assets,
  loading,
  error,
  unlockedKeys,
  onRefresh,
  onOpenCreateRoom,
  onJoinRoom,
  onOpenKeyVault,
  onPreviewAsset,
  onAssetCreated,
  onAssetDeleted,
  onRoomDeleted,
  onSignOut,
}: AssetDashboardProps) {
  const [activeNav, setActiveNav] = useState<NavSection>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [uploadRoomId, setUploadRoomId] = useState<string>(rooms[0]?.id || '');
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [confirmDeleteRoomId, setConfirmDeleteRoomId] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedUploadRoomId = uploadRoomId || rooms[0]?.id || '';

  const totalVaultBytes = useMemo(
    () => assets.reduce((sum, a) => sum + a.originalSize, 0),
    [assets],
  );

  const activeCallParticipants = useMemo(
    () => rooms.reduce((sum, r) => sum + r.activeParticipants, 0),
    [rooms],
  );

  const unlockedCount = useMemo(
    () => rooms.filter((r) => Boolean(unlockedKeys[r.id])).length,
    [rooms, unlockedKeys],
  );

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((asset) => {
      if (roomFilter !== 'all' && asset.roomId !== roomFilter) return false;
      if (categoryFilter === 'document' && asset.category !== 'document') return false;
      if (categoryFilter === 'image' && asset.category !== 'image') return false;
      if (categoryFilter === 'archive' && asset.category !== 'archive') return false;
      if (categoryFilter === 'media' && asset.category !== 'video' && asset.category !== 'audio') {
        return false;
      }
      if (
        q &&
        !asset.fileName.toLowerCase().includes(q) &&
        !asset.roomName.toLowerCase().includes(q) &&
        !asset.uploadedByName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [assets, searchQuery, roomFilter, categoryFilter]);

  async function encryptAndUploadFiles(files: FileList | File[]) {
    const fileList = Array.from(files);
    if (fileList.length === 0) return;

    const targetRoom = rooms.find((r) => r.id === selectedUploadRoomId) || rooms[0];
    if (!targetRoom) {
      setActionError('Create a collaboration room first before uploading assets.');
      return;
    }

    const vaultEntry = unlockedKeys[targetRoom.id];
    if (!vaultEntry) {
      onOpenKeyVault(targetRoom);
      return;
    }

    setActionError(null);
    setUploading(true);
    try {
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        setUploadStatus(
          fileList.length > 1
            ? `Encrypting ${i + 1}/${fileList.length}: ${file.name}`
            : `Encrypting ${file.name}...`,
        );

        const plainBytes = new Uint8Array(await file.arrayBuffer());
        const sha256Hex = await computeSha256Hex(plainBytes);
        const { ivBase64, ciphertext } = await encryptBytes(vaultEntry.key, plainBytes);
        const resolvedMime = resolveMimeType(file.type, file.name);

        const saved = await uploadEncryptedAsset(targetRoom.id, {
          fileName: file.name,
          mimeType: resolvedMime,
          originalSize: file.size,
          sha256Hex,
          iv: ivBase64,
          keyFingerprint: vaultEntry.fingerprint,
          ciphertextBytes: ciphertext,
        });

        onAssetCreated(saved);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to encrypt and upload asset.');
    } finally {
      setUploading(false);
      setUploadStatus(null);
    }
  }

  async function handleDirectDownload(asset: EncryptedAssetRecord) {
    const vaultEntry = unlockedKeys[asset.roomId];
    if (!vaultEntry) {
      const targetRoom = rooms.find((r) => r.id === asset.roomId);
      if (targetRoom) onOpenKeyVault(targetRoom);
      return;
    }

    setActionError(null);
    setDownloadingId(asset.id);
    try {
      const ciphertext = await downloadEncryptedBlob(asset.id);
      const plaintext = await decryptBytes(vaultEntry.key, asset.iv, ciphertext);
      const computedSha = await computeSha256Hex(plaintext);
      if (computedSha !== asset.sha256Hex) {
        throw new Error('SHA-256 verification failed during decryption.');
      }
      const plainCopy = new Uint8Array(plaintext);
      const blob = new Blob([plainCopy.buffer], {
        type: resolveMimeType(asset.mimeType, asset.fileName),
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = asset.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to decrypt and download file.');
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleDelete(asset: EncryptedAssetRecord) {
    setActionError(null);
    try {
      await deleteAsset(asset.id);
      onAssetDeleted(asset.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete asset.');
    }
  }

  async function handleDeleteRoom(roomId: string) {
    setActionError(null);
    try {
      await deleteRoom(roomId);
      setConfirmDeleteRoomId(null);
      onRoomDeleted(roomId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete room.');
    }
  }

  function renderCategoryIcon(category: EncryptedAssetRecord['category']) {
    if (category === 'video') return <Film className="w-4 h-4 text-indigo-600 shrink-0" />;
    if (category === 'audio') return <Music className="w-4 h-4 text-emerald-600 shrink-0" />;
    if (category === 'image') return <ImageIcon className="w-4 h-4 text-sky-600 shrink-0" />;
    if (category === 'design') return <Layers className="w-4 h-4 text-violet-600 shrink-0" />;
    if (category === 'archive') return <Archive className="w-4 h-4 text-amber-600 shrink-0" />;
    return <FileText className="w-4 h-4 text-slate-500 shrink-0" />;
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Sidebar (240px on desktop) */}
      <aside className="w-full lg:w-[240px] bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col justify-between shrink-0">
        <div>
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              RelayRoom
            </span>
          </div>

          <nav
            aria-label="Workspace navigation"
            className="p-3 flex lg:flex-col gap-1 overflow-x-auto"
          >
            <button
              type="button"
              onClick={() => setActiveNav('overview')}
              className={`flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeNav === 'overview'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Video className="w-4 h-4" />
              <span>Rooms &amp; Studio</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveNav('assets')}
              className={`flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeNav === 'assets'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <FolderLock className="w-4 h-4" />
              <span>Project Assets</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveNav('security')}
              className={`flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeNav === 'security'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-4 h-4" />
              <span>Encryption Keys</span>
            </button>
          </nav>
        </div>

        <div className="hidden lg:block p-4 border-t border-slate-200">
          <div className="flex items-center gap-3 mb-3">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.name}
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-slate-900 text-white flex items-center justify-center text-xs font-semibold shrink-0">
                {user.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-900 truncate">{user.name}</div>
              <div className="text-xs text-slate-500 truncate">{user.role}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-8">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm text-slate-500 whitespace-nowrap">
              <span>Workspace</span>
              <span aria-hidden="true">/</span>
              <span className="font-medium text-slate-900">
                {activeNav === 'overview'
                  ? 'Rooms & Project Assets'
                  : activeNav === 'assets'
                    ? 'Encrypted Asset Vault'
                    : 'Encryption Key Registry'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onSignOut}
              className="lg:hidden px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg whitespace-nowrap shrink-0"
            >
              Sign Out
            </button>
            <button
              type="button"
              onClick={onOpenCreateRoom}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Room</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto space-y-8">
          {/* KPI Summary Strip */}
          <section
            aria-label="Workspace metrics"
            className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
          >
            <div className="p-5">
              <div className="text-xs text-slate-500">Collaboration Rooms</div>
              <div className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                {rooms.length}
              </div>
              <div className="mt-1 text-xs text-slate-500 tabular-nums">
                {unlockedCount} unlocked in browser
              </div>
            </div>
            <div className="p-5">
              <div className="text-xs text-slate-500">Encrypted Assets</div>
              <div className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                {assets.length}
              </div>
              <div className="mt-1 text-xs text-slate-500">AES-256-GCM verified</div>
            </div>
            <div className="p-5">
              <div className="text-xs text-slate-500">Vault Volume</div>
              <div className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                {formatBytes(totalVaultBytes)}
              </div>
              <div className="mt-1 text-xs text-slate-500">Plaintext size before seal</div>
            </div>
            <div className="p-5">
              <div className="text-xs text-slate-500">Live Participants</div>
              <div className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
                {activeCallParticipants}
              </div>
              <div className="mt-1 text-xs text-slate-500">Across active WebRTC rooms</div>
            </div>
          </section>

          {error && (
            <div
              role="alert"
              className="p-4 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between gap-4"
            >
              <span className="text-sm text-red-700">{error}</span>
              <button
                type="button"
                onClick={onRefresh}
                className="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-800"
            >
              {actionError}
            </div>
          )}

          {/* Active Collaboration Rooms */}
          {(activeNav === 'overview' || activeNav === 'security') && (
            <section aria-labelledby="rooms-heading" className="space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2
                    id="rooms-heading"
                    className="font-display text-lg font-semibold text-slate-900"
                  >
                    {activeNav === 'security'
                      ? 'Room Encryption Key Registry'
                      : 'Active Collaboration Rooms'}
                  </h2>
                  <p className="text-sm text-slate-500">
                    Join a live WebRTC video &amp; whiteboard session or verify room encryption
                    fingerprints.
                  </p>
                </div>
              </div>

              {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {[1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-40 bg-white border border-slate-200 rounded-xl animate-pulse"
                    />
                  ))}
                </div>
              ) : rooms.length === 0 ? (
                <div className="p-10 bg-white border border-slate-200 rounded-xl text-center">
                  <p className="text-sm font-medium text-slate-900">No collaboration rooms yet</p>
                  <p className="text-xs text-slate-500 mt-1 mb-4">
                    Create an encrypted room to start a multi-user call, whiteboard session, and
                    file vault.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenCreateRoom}
                    className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg cursor-pointer"
                  >
                    Create First Room
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {rooms.map((room) => {
                    const isUnlocked = Boolean(unlockedKeys[room.id]);
                    const isOwner = room.createdBy === user.id;
                    const confirmingDelete = confirmDeleteRoomId === room.id;
                    const roomAssetCount = assets.filter((a) => a.roomId === room.id).length;

                    return (
                      <article
                        key={room.id}
                        className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <h3 className="font-display text-base font-semibold text-slate-900">
                              {room.name}
                            </h3>
                            <span className="font-mono text-xs text-slate-500 shrink-0">
                              {room.projectCode}
                            </span>
                          </div>
                          <p className="text-sm text-slate-600 mt-1.5 line-clamp-2">
                            {room.description || 'End-to-end encrypted project room.'}
                          </p>
                          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Users className="w-3.5 h-3.5" />
                              {room.activeParticipants} active
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {roomAssetCount} {roomAssetCount === 1 ? 'asset' : 'assets'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{room.keyFingerprintHint.slice(0, 9)}</span>
                          </div>
                        </div>

                        <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => onOpenKeyVault(room)}
                            className={`flex items-center gap-1.5 text-xs font-medium cursor-pointer ${
                              isUnlocked
                                ? 'text-emerald-700'
                                : 'text-amber-700 hover:text-amber-800'
                            }`}
                          >
                            {isUnlocked ? (
                              <ShieldCheck className="w-4 h-4" />
                            ) : (
                              <Lock className="w-4 h-4" />
                            )}
                            <span>{isUnlocked ? 'Key Unlocked' : 'Unlock Room Key'}</span>
                          </button>

                          <div className="flex items-center gap-2">
                            {isOwner && !confirmingDelete && (
                              <button
                                type="button"
                                aria-label={`Delete room ${room.name}`}
                                onClick={() => setConfirmDeleteRoomId(room.id)}
                                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {isOwner && confirmingDelete && (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRoom(room.id)}
                                  className="px-2 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRoomId(null)}
                                  className="px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            )}

                            <button
                              type="button"
                              onClick={() => onJoinRoom(room)}
                              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Video className="w-3.5 h-3.5" />
                              <span>Join Room</span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Encrypted Project Assets Table + Dropzone */}
          {(activeNav === 'overview' || activeNav === 'assets') && (
            <section
              aria-labelledby="assets-heading"
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingOver(true);
              }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingOver(false);
                if (e.dataTransfer.files?.length) {
                  void encryptAndUploadFiles(e.dataTransfer.files);
                }
              }}
              className="space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2
                    id="assets-heading"
                    className="font-display text-lg font-semibold text-slate-900"
                  >
                    Encrypted Project Assets
                  </h2>
                  <p className="text-sm text-slate-500">
                    Upload or drop MP4, MP3, JPG, PNG, PDF, Word, PowerPoint, Excel, or archives (up
                    to 100 MB).
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <select
                    aria-label="Target room for upload"
                    value={selectedUploadRoomId}
                    onChange={(e) => setUploadRoomId(e.target.value)}
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.projectCode} · {r.name}
                      </option>
                    ))}
                  </select>

                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void encryptAndUploadFiles(e.target.files);
                      }
                      e.target.value = '';
                    }}
                    className="hidden"
                    aria-label="Upload encrypted project asset"
                  />
                  <button
                    type="button"
                    disabled={uploading || rooms.length === 0}
                    onClick={() => {
                      const target = rooms.find((r) => r.id === selectedUploadRoomId) || rooms[0];
                      if (target && !unlockedKeys[target.id]) {
                        onOpenKeyVault(target);
                        return;
                      }
                      fileInputRef.current?.click();
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {uploading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{uploading ? 'Encrypting...' : 'Upload Encrypted File'}</span>
                  </button>
                </div>
              </div>

              {uploadStatus && (
                <div className="px-4 py-2.5 bg-indigo-50 border border-indigo-200 rounded-lg text-xs font-medium text-indigo-800">
                  {uploadStatus}
                </div>
              )}

              {/* Filter Bar */}
              <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search assets by file name, room, or owner..."
                    aria-label="Search assets"
                    className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    aria-label="Filter assets by room"
                    value={roomFilter}
                    onChange={(e) => setRoomFilter(e.target.value)}
                    className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-700"
                  >
                    <option value="all">All Rooms</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'document', label: 'Docs' },
                        { id: 'media', label: 'Media' },
                        { id: 'image', label: 'Images' },
                        { id: 'archive', label: 'Archives' },
                      ] as { id: CategoryFilter; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setCategoryFilter(tab.id)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          categoryFilter === tab.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Assets Data Table */}
              <div
                className={`bg-white border rounded-xl overflow-hidden transition-colors ${
                  isDraggingOver ? 'border-indigo-500 ring-2 ring-indigo-200' : 'border-slate-200'
                }`}
              >
                {loading ? (
                  <div className="p-6 space-y-3">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
                    ))}
                  </div>
                ) : filteredAssets.length === 0 ? (
                  <div className="py-12 px-6 text-center">
                    <p className="text-sm font-medium text-slate-900">
                      {assets.length === 0
                        ? 'No encrypted assets uploaded yet'
                        : 'No assets match your filter'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {assets.length === 0
                        ? 'Drag and drop MP4, MP3, JPG, PNG, PDF, Word, PowerPoint, or Excel files here.'
                        : 'Try clearing your search query or switching room filters.'}
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                          <th className="py-3 px-4">Asset</th>
                          <th className="py-3 px-4">Room</th>
                          <th className="py-3 px-4">Uploaded By</th>
                          <th className="py-3 px-4">Key Fingerprint</th>
                          <th className="py-3 px-4 text-right">Size</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-sm">
                        {filteredAssets.map((asset) => {
                          const canDelete =
                            asset.uploadedBy === user.id ||
                            rooms.find((r) => r.id === asset.roomId)?.createdBy === user.id;
                          const isKeyReady = Boolean(unlockedKeys[asset.roomId]);

                          return (
                            <tr key={asset.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="py-2.5 px-4">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  {renderCategoryIcon(asset.category)}
                                  <div className="min-w-0">
                                    <div className="font-medium text-slate-900 truncate max-w-[240px]">
                                      {asset.fileName}
                                    </div>
                                    <div className="text-[11px] text-slate-500">
                                      {describeFileFormat(asset.mimeType, asset.fileName)}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                                {asset.roomName}
                              </td>
                              <td className="py-2.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                                {asset.uploadedByName}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                                {asset.keyFingerprint.slice(0, 9)}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                                {formatBytes(asset.originalSize)}
                              </td>
                              <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1">
                                  <button
                                    type="button"
                                    onClick={() => onPreviewAsset(asset)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50 rounded-md cursor-pointer"
                                  >
                                    {isKeyReady ? (
                                      <Eye className="w-3.5 h-3.5" />
                                    ) : (
                                      <Lock className="w-3.5 h-3.5" />
                                    )}
                                    <span>{isKeyReady ? 'Decrypt & Open' : 'Unlock'}</span>
                                  </button>
                                  {isKeyReady && (
                                    <button
                                      type="button"
                                      disabled={downloadingId === asset.id}
                                      aria-label={`Download decrypted ${asset.fileName}`}
                                      title="Decrypt and download"
                                      onClick={() => void handleDirectDownload(asset)}
                                      className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer disabled:opacity-50"
                                    >
                                      {downloadingId === asset.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Download className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  )}
                                  {canDelete && (
                                    <button
                                      type="button"
                                      aria-label={`Delete ${asset.fileName}`}
                                      onClick={() => void handleDelete(asset)}
                                      className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
