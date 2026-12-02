import React, { useState } from 'react';
import { X, ShieldCheck, Copy, Check, KeyRound, Lock } from 'lucide-react';
import {
  computeKeyFingerprint,
  deriveRoomKeyFromPassphrase,
  extractInviteKeyFromInput,
  importRoomKeyFromBase64Url,
} from '../utils/crypto';
import type { RoomSummary } from '../types/collaboration';

interface KeyVaultModalProps {
  room: RoomSummary;
  isUnlocked: boolean;
  activeFingerprint?: string;
  rawInviteKey?: string;
  onUnlock: (roomId: string, key: CryptoKey, fingerprint: string, rawKey?: string) => void;
  onClose: () => void;
}

export function KeyVaultModal({
  room,
  isUnlocked,
  activeFingerprint,
  rawInviteKey,
  onUnlock,
  onClose,
}: KeyVaultModalProps) {
  const [secretInput, setSecretInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const isSeededDemoRoom = room.id === 'room-arch-402' || room.id === 'room-sec-108';

  async function unlockWithSecret(value: string) {
    setError(null);
    setLoading(true);
    try {
      let derivedKey: CryptoKey;
      let rawKeyForLink: string | undefined;

      if (room.keyMode === 'generated') {
        const extracted = extractInviteKeyFromInput(value);
        derivedKey = await importRoomKeyFromBase64Url(extracted);
        rawKeyForLink = extracted;
      } else {
        derivedKey = await deriveRoomKeyFromPassphrase(value.trim(), room.keySalt);
      }

      const fp = await computeKeyFingerprint(derivedKey);
      if (fp !== room.keyFingerprintHint) {
        throw new Error(
          `Key fingerprint mismatch (${fp.slice(0, 9)}... vs expected ${room.keyFingerprintHint.slice(0, 9)}...).`,
        );
      }

      onUnlock(room.id, derivedKey, fp, rawKeyForLink);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unlock room key.');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void unlockWithSecret(secretInput);
  }

  async function handleCopyInvite() {
    const base = `${window.location.origin}/?room=${encodeURIComponent(room.id)}`;
    const link = rawInviteKey ? `${base}#key=${encodeURIComponent(rawInviteKey)}` : base;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Clipboard access was blocked. Please copy the invite key manually.');
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="key-vault-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-indigo-600" />
            <h2
              id="key-vault-title"
              className="font-display text-base font-semibold text-slate-900"
            >
              Room Encryption Key
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">Room</span>
              <span className="font-medium text-slate-900">{room.name}</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">Cipher Suite</span>
              <span className="font-mono text-slate-700">AES-256-GCM</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">SHA-256 Fingerprint</span>
              <span className="font-mono tabular-nums text-slate-900">
                {room.keyFingerprintHint}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">Status</span>
              <span className={`font-medium ${isUnlocked ? 'text-emerald-700' : 'text-amber-700'}`}>
                {isUnlocked
                  ? `Unlocked (${activeFingerprint?.slice(0, 9)}...)`
                  : 'Locked — Key Required'}
              </span>
            </div>
          </div>

          {isUnlocked && (
            <div className="flex items-center justify-between gap-3 p-3 bg-indigo-50/60 border border-indigo-200 rounded-lg">
              <div className="text-xs text-slate-700">
                {rawInviteKey
                  ? 'Invite collaborators with the zero-knowledge #key= link.'
                  : 'Share room link and verify the passphrase out-of-band.'}
              </div>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy Invite'}</span>
              </button>
            </div>
          )}

          {!isUnlocked && (
            <form onSubmit={handleSubmit} className="space-y-3">
              {error && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
                >
                  {error}
                </div>
              )}

              <div>
                <label
                  htmlFor="vault-secret"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {room.keyMode === 'generated'
                    ? 'Paste Invite Link or 256-bit Room Key'
                    : 'Enter Room Passphrase'}
                </label>
                <div className="relative">
                  <input
                    id="vault-secret"
                    type={room.keyMode === 'passphrase' ? 'password' : 'text'}
                    required
                    value={secretInput}
                    onChange={(e) => setSecretInput(e.target.value)}
                    placeholder={
                      room.keyMode === 'generated'
                        ? 'Paste invite URL or #key= token'
                        : 'Enter room passphrase'
                    }
                    className="w-full px-3 py-2 pl-9 text-sm font-mono text-slate-900 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  {room.keyMode === 'generated' ? (
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  ) : (
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                {isSeededDemoRoom ? (
                  <button
                    type="button"
                    onClick={() => void unlockWithSecret('relay-demo-key')}
                    className="text-xs font-medium text-indigo-600 hover:text-indigo-700 underline cursor-pointer"
                  >
                    Use Demo Room Passphrase
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {loading ? 'Verifying...' : 'Unlock Room'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
