import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAssets,
  fetchCurrentUser,
  fetchRooms,
  getAuthToken,
  loginUser,
  setAuthToken,
  setUnauthorizedHandler,
} from './services/api';
import { createRelaySocket } from './services/socket';
import {
  clearStoredRoomKeys,
  persistRoomKey,
  restoreRoomKeyEntry,
} from './services/roomKeyStore';
import {
  computeKeyFingerprint,
  deriveRoomKeyFromPassphrase,
  importRoomKeyFromBase64Url,
} from './utils/crypto';
import type { EncryptedAssetRecord, RoomSummary, UserProfile } from './types/collaboration';
import { AuthScreen } from './components/AuthScreen';
import { AssetDashboard } from './components/AssetDashboard';
import { CreateRoomModal } from './components/CreateRoomModal';
import { KeyVaultModal } from './components/KeyVaultModal';
import { AssetPreviewModal } from './components/AssetPreviewModal';
import { RoomWorkspace } from './components/RoomWorkspace';

interface UnlockedKeyEntry {
  key: CryptoKey;
  fingerprint: string;
  rawKey?: string;
}

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [restoringSession, setRestoringSession] = useState(() => Boolean(getAuthToken()));
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [assets, setAssets] = useState<EncryptedAssetRecord[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const [activeRoom, setActiveRoom] = useState<RoomSummary | null>(null);
  const [unlockedKeys, setUnlockedKeys] = useState<Record<string, UnlockedKeyEntry>>({});

  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [keyVaultRoom, setKeyVaultRoom] = useState<RoomSummary | null>(null);
  const [previewAsset, setPreviewAsset] = useState<EncryptedAssetRecord | null>(null);
  const autostartAttemptedRef = useRef(false);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingData(true);
    setDataError(null);
    try {
      const [fetchedRooms, fetchedAssets] = await Promise.all([fetchRooms(), fetchAssets()]);
      setRooms(fetchedRooms);
      setAssets(fetchedAssets);

      // Restore keys unlocked earlier in this browser tab so a refresh does not
      // relock generated-key or passphrase rooms.
      for (const room of fetchedRooms) {
        const restored = await restoreRoomKeyEntry(room.id, room.keyFingerprintHint);
        if (restored) {
          setUnlockedKeys((prev) =>
            prev[room.id] ? prev : { ...prev, [room.id]: restored }
          );
        }
      }

      const hashMatch = window.location.hash.match(/key=([^&]+)/);
      const urlParams = new URLSearchParams(window.location.search);
      const inviteRoomId = urlParams.get('room');
      const inviteKeyStr = hashMatch ? decodeURIComponent(hashMatch[1]) : null;

      if (inviteRoomId && inviteKeyStr) {
        const matched = fetchedRooms.find((r) => r.id === inviteRoomId);
        if (matched) {
          try {
            const imported = await importRoomKeyFromBase64Url(inviteKeyStr);
            const fp = await computeKeyFingerprint(imported);
            if (fp === matched.keyFingerprintHint) {
              setUnlockedKeys((prev) => ({
                ...prev,
                [matched.id]: { key: imported, fingerprint: fp, rawKey: inviteKeyStr },
              }));
              void persistRoomKey(matched.id, imported, fp, inviteKeyStr);
            }
          } catch {
            // Ignore malformed invite fragment
          }
        }
      }

      for (const r of fetchedRooms) {
        if (r.id === 'room-arch-402' || r.id === 'room-sec-108') {
          try {
            const k = await deriveRoomKeyFromPassphrase('relay-demo-key', r.keySalt);
            const fp = await computeKeyFingerprint(k);
            if (fp === r.keyFingerprintHint) {
              setUnlockedKeys((prev) =>
                prev[r.id] ? prev : { ...prev, [r.id]: { key: k, fingerprint: fp } }
              );
            }
          } catch {
            // Ignore
          }
        }
      }

      if (inviteRoomId) {
        const target = fetchedRooms.find((r) => r.id === inviteRoomId);
        if (target) {
          setActiveRoom(target);
        }
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Failed to load workspace data.');
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (!getAuthToken()) {
      setRestoringSession(false);
      return;
    }

    let cancelled = false;
    void fetchCurrentUser()
      .then((restoredUser) => {
        if (!cancelled) setUser(restoredUser);
      })
      .catch(() => {
        if (!cancelled) setAuthToken(null);
      })
      .finally(() => {
        if (!cancelled) setRestoringSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (restoringSession || user || autostartAttemptedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') !== '1') return;

    autostartAttemptedRef.current = true;
    void loginUser('alex@relayroom.io', 'DemoPass!2026')
      .then(({ user: demoUser }) => {
        setUser(demoUser);

        // Consume the autostart flag so signing out does not immediately sign
        // the demo account back in on the next reload.
        const url = new URL(window.location.href);
        url.searchParams.delete('autostart');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      })
      .catch(() => {
        // Fallback to normal AuthScreen
      });
  }, [user, restoringSession]);

  useEffect(() => {
    if (!user) return;
    void loadWorkspaceData();
  }, [user, loadWorkspaceData]);

  useEffect(() => {
    if (!user || activeRoom) return;
    const token = getAuthToken();
    if (!token) return;

    const socket = createRelaySocket(token);

    socket.on('workspace:room-created', (room: RoomSummary) => {
      setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [room, ...prev]));
    });

    socket.on('workspace:room-deleted', ({ roomId }: { roomId: string }) => {
      setRooms((prev) => prev.filter((r) => r.id !== roomId));
      setAssets((prev) => prev.filter((a) => a.roomId !== roomId));
    });

    socket.on(
      'workspace:roster-updated',
      ({ roomId, activeParticipants }: { roomId: string; activeParticipants: number }) => {
        setRooms((prev) =>
          prev.map((r) => (r.id === roomId ? { ...r, activeParticipants } : r))
        );
      }
    );

    socket.on('workspace:asset-added', (asset: EncryptedAssetRecord) => {
      setAssets((prev) => (prev.some((a) => a.id === asset.id) ? prev : [asset, ...prev]));
    });

    socket.on('workspace:asset-deleted', ({ assetId }: { assetId: string }) => {
      setAssets((prev) => prev.filter((a) => a.id !== assetId));
    });

    return () => {
      socket.disconnect();
    };
  }, [user, activeRoom]);

  const handleSignOut = useCallback(() => {
    setAuthToken(null);
    clearStoredRoomKeys();
    setUser(null);
    setActiveRoom(null);
    setRooms([]);
    setAssets([]);
    setUnlockedKeys({});
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(handleSignOut);
    return () => setUnauthorizedHandler(null);
  }, [handleSignOut]);

  function handleUnlockKey(roomId: string, key: CryptoKey, fingerprint: string, rawKey?: string) {
    setUnlockedKeys((prev) => ({
      ...prev,
      [roomId]: { key, fingerprint, rawKey },
    }));
    void persistRoomKey(roomId, key, fingerprint, rawKey);
  }

  const roomsWithCounts = useMemo(
    () =>
      rooms.map((r) => ({
        ...r,
        assetCount: assets.filter((a) => a.roomId === r.id).length,
      })),
    [rooms, assets]
  );

  if (!user) {
    if (restoringSession) {
      return (
        <div
          role="status"
          className="min-h-screen flex flex-col items-center justify-center gap-3 bg-slate-950 text-slate-300"
        >
          <div className="w-6 h-6 rounded-full border-2 border-slate-700 border-t-indigo-400 animate-spin" />
          <span className="text-sm">Restoring secure session...</span>
        </div>
      );
    }
    return <AuthScreen onAuthenticated={(authenticatedUser) => setUser(authenticatedUser)} />;
  }

  return (
    <>
      {activeRoom ? (
        <RoomWorkspace
          room={activeRoom}
          user={user}
          roomKey={unlockedKeys[activeRoom.id]?.key}
          keyFingerprint={unlockedKeys[activeRoom.id]?.fingerprint}
          onOpenKeyVault={() => setKeyVaultRoom(activeRoom)}
          onPreviewAsset={(asset) => setPreviewAsset(asset)}
          onLeaveRoom={() => {
            setActiveRoom(null);
            void loadWorkspaceData();
          }}
        />
      ) : (
        <AssetDashboard
          user={user}
          rooms={roomsWithCounts}
          assets={assets}
          loading={loadingData}
          error={dataError}
          unlockedKeys={unlockedKeys}
          onRefresh={() => void loadWorkspaceData()}
          onOpenCreateRoom={() => setShowCreateRoom(true)}
          onJoinRoom={(room) => setActiveRoom(room)}
          onOpenKeyVault={(room) => setKeyVaultRoom(room)}
          onPreviewAsset={(asset) => setPreviewAsset(asset)}
          onAssetCreated={(asset) => {
            setAssets((prev) => (prev.some((a) => a.id === asset.id) ? prev : [asset, ...prev]));
          }}
          onAssetDeleted={(assetId) => {
            setAssets((prev) => prev.filter((a) => a.id !== assetId));
          }}
          onRoomDeleted={(roomId) => {
            setRooms((prev) => prev.filter((r) => r.id !== roomId));
            setAssets((prev) => prev.filter((a) => a.roomId !== roomId));
          }}
          onSignOut={handleSignOut}
        />
      )}

      {showCreateRoom && (
        <CreateRoomModal
          onClose={() => setShowCreateRoom(false)}
          onCreated={(room, key, secretMaterial) => {
            const rawInviteKey = room.keyMode === 'generated' ? secretMaterial : undefined;
            setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [room, ...prev]));
            setUnlockedKeys((prev) => ({
              ...prev,
              [room.id]: {
                key,
                fingerprint: room.keyFingerprintHint,
                rawKey: rawInviteKey,
              },
            }));
            void persistRoomKey(room.id, key, room.keyFingerprintHint, rawInviteKey);
            setShowCreateRoom(false);
            setActiveRoom(room);
          }}
        />
      )}

      {keyVaultRoom && (
        <KeyVaultModal
          room={keyVaultRoom}
          isUnlocked={Boolean(unlockedKeys[keyVaultRoom.id])}
          activeFingerprint={unlockedKeys[keyVaultRoom.id]?.fingerprint}
          rawInviteKey={unlockedKeys[keyVaultRoom.id]?.rawKey}
          onUnlock={handleUnlockKey}
          onClose={() => setKeyVaultRoom(null)}
        />
      )}

      {previewAsset && (
        <AssetPreviewModal
          asset={previewAsset}
          roomKey={unlockedKeys[previewAsset.roomId]?.key}
          onRequestUnlock={() => {
            const room = rooms.find((r) => r.id === previewAsset.roomId);
            if (room) setKeyVaultRoom(room);
          }}
          onClose={() => setPreviewAsset(null)}
        />
      )}
    </>
  );
}
