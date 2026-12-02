import React, { useState } from 'react';
import { X, Lock, KeyRound, Loader2 } from 'lucide-react';
import {
  computeKeyFingerprint,
  deriveRoomKeyFromPassphrase,
  generateRoomKeyBase64Url,
  importRoomKeyFromBase64Url,
} from '../utils/crypto';
import { createRoom } from '../services/api';
import type { RoomSummary } from '../types/collaboration';

interface CreateRoomModalProps {
  onClose: () => void;
  onCreated: (room: RoomSummary, key: CryptoKey, rawKeyOrPassphrase: string) => void;
}

export function CreateRoomModal({ onClose, onCreated }: CreateRoomModalProps) {
  const [name, setName] = useState('');
  const [projectCode, setProjectCode] = useState('PROJ-301');
  const [description, setDescription] = useState('');
  const [keyMode, setKeyMode] = useState<'generated' | 'passphrase'>('generated');
  const [passphrase, setPassphrase] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const salt = crypto.randomUUID().slice(0, 12);
      let roomKey: CryptoKey;
      let secretMaterial: string;

      if (keyMode === 'generated') {
        secretMaterial = await generateRoomKeyBase64Url();
        roomKey = await importRoomKeyFromBase64Url(secretMaterial);
      } else {
        if (passphrase.trim().length < 6) {
          throw new Error('Passphrase must be at least 6 characters.');
        }
        secretMaterial = passphrase.trim();
        roomKey = await deriveRoomKeyFromPassphrase(secretMaterial, salt);
      }

      const fingerprint = await computeKeyFingerprint(roomKey);
      const room = await createRoom({
        name,
        projectCode,
        description,
        keyMode,
        keySalt: salt,
        keyFingerprintHint: fingerprint,
      });

      onCreated(room, roomKey, secretMaterial);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create room.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-room-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
    >
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2
            id="create-room-title"
            className="font-display text-base font-semibold text-slate-900"
          >
            Create Encrypted Room
          </h2>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label
                htmlFor="room-name"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Room Name
              </label>
              <input
                id="room-name"
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Design System Sync"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label
                htmlFor="room-code"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Project Code
              </label>
              <input
                id="room-code"
                type="text"
                required
                pattern="[A-Za-z0-9_\-]{2,16}"
                value={projectCode}
                onChange={(e) => setProjectCode(e.target.value)}
                placeholder="PROJ-301"
                className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div>
            <label htmlFor="room-desc" className="block text-xs font-medium text-slate-700 mb-1.5">
              Purpose / Agenda
            </label>
            <textarea
              id="room-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Sprint whiteboard review and encrypted design asset handoff."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-700 mb-2">
              End-to-End Encryption Key Mode
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setKeyMode('generated')}
                className={`p-3 text-left border rounded-lg transition-colors cursor-pointer ${
                  keyMode === 'generated'
                    ? 'border-indigo-600 bg-indigo-50/50'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 mb-0.5">
                  <KeyRound className="w-3.5 h-3.5 text-indigo-600" />
                  <span>256-bit Auto Key</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Random AES-GCM key shared via URL hash fragment.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setKeyMode('passphrase')}
                className={`p-3 text-left border rounded-lg transition-colors cursor-pointer ${
                  keyMode === 'passphrase'
                    ? 'border-indigo-600 bg-indigo-50/50'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 mb-0.5">
                  <Lock className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Shared Passphrase</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Derived locally via PBKDF2-SHA256 (120k rounds).
                </p>
              </button>
            </div>
          </div>

          {keyMode === 'passphrase' && (
            <div>
              <label
                htmlFor="room-passphrase"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Room Encryption Passphrase
              </label>
              <input
                id="room-passphrase"
                type="password"
                required
                minLength={6}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Enter a secret passphrase (min 6 chars)"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Create Encrypted Room</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
