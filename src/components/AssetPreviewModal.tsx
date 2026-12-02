import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  ShieldCheck,
  AlertTriangle,
  FileText,
  Film,
  Music,
  Loader2,
} from 'lucide-react';
import { downloadEncryptedBlob } from '../services/api';
import {
  computeSha256Hex,
  decryptBytes,
  describeFileFormat,
  formatBytes,
  resolveMimeType,
} from '../utils/crypto';
import type { EncryptedAssetRecord } from '../types/collaboration';

interface AssetPreviewModalProps {
  asset: EncryptedAssetRecord;
  roomKey?: CryptoKey;
  onRequestUnlock: () => void;
  onClose: () => void;
}

export function AssetPreviewModal({
  asset,
  roomKey,
  onRequestUnlock,
  onClose,
}: AssetPreviewModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [mediaKind, setMediaKind] = useState<'image' | 'video' | 'audio' | 'pdf' | 'file'>('file');
  const [verifiedHash, setVerifiedHash] = useState<string | null>(null);
  const [decryptedBlobUrl, setDecryptedBlobUrl] = useState<string | null>(null);

  const effectiveMime = resolveMimeType(asset.mimeType, asset.fileName);
  const formatLabel = describeFileFormat(effectiveMime, asset.fileName);

  useEffect(() => {
    let cancelled = false;
    let objectUrlToRevoke: string | null = null;

    async function decryptAndVerify() {
      if (!roomKey) {
        setLoading(false);
        setError('Room encryption key is locked. Unlock the room key to decrypt this file.');
        return;
      }
      setLoading(true);
      setError(null);
      setTextPreview(null);
      setMediaKind('file');

      try {
        const ciphertext = await downloadEncryptedBlob(asset.id);
        const plaintext = await decryptBytes(roomKey, asset.iv, ciphertext);
        const computedSha = await computeSha256Hex(plaintext);

        if (computedSha !== asset.sha256Hex) {
          throw new Error(
            'Integrity check failed: decrypted SHA-256 digest does not match manifest.',
          );
        }

        const plainCopy = new Uint8Array(plaintext);
        const blob = new Blob([plainCopy.buffer], { type: effectiveMime });
        const url = URL.createObjectURL(blob);
        objectUrlToRevoke = url;

        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }

        setVerifiedHash(computedSha);
        setDecryptedBlobUrl(url);

        if (effectiveMime.startsWith('image/')) {
          setMediaKind('image');
        } else if (effectiveMime.startsWith('video/')) {
          setMediaKind('video');
        } else if (effectiveMime.startsWith('audio/')) {
          setMediaKind('audio');
        } else if (
          effectiveMime === 'application/pdf' ||
          asset.fileName.toLowerCase().endsWith('.pdf')
        ) {
          setMediaKind('pdf');
        } else if (
          effectiveMime.startsWith('text/') ||
          effectiveMime === 'application/json' ||
          effectiveMime === 'application/xml' ||
          /\.(md|txt|json|csv|ts|tsx|js|log|xml)$/i.test(asset.fileName)
        ) {
          const decoded = new TextDecoder().decode(plaintext);
          setTextPreview(decoded.slice(0, 32_000));
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Decryption failed with current key.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void decryptAndVerify();

    return () => {
      cancelled = true;
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [asset, effectiveMime, roomKey]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="asset-preview-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
    >
      <div className="w-full max-w-3xl bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="asset-preview-title"
              className="font-display text-base font-semibold text-slate-900 truncate"
            >
              {asset.fileName}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
              <span>{formatLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{asset.roomName}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatBytes(asset.originalSize)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{asset.keyFingerprint.slice(0, 9)}</span>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close preview"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto">
          {loading && (
            <div className="py-12 flex flex-col items-center justify-center text-slate-500 gap-3">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
              <span className="text-sm">
                Decrypting AES-256-GCM payload and verifying SHA-256...
              </span>
            </div>
          )}

          {!loading && error && (
            <div className="p-5 bg-amber-50 border border-amber-200 rounded-lg space-y-3">
              <div className="flex items-start gap-2.5 text-amber-900">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-medium">Unable to decrypt asset</p>
                  <p className="text-xs text-amber-800 mt-1">{error}</p>
                </div>
              </div>
              {!roomKey && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestUnlock();
                  }}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md cursor-pointer"
                >
                  Unlock Room Key
                </button>
              )}
            </div>
          )}

          {!loading && !error && decryptedBlobUrl && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="font-medium truncate">
                    Decrypted locally · SHA-256 verified ({verifiedHash?.slice(0, 16)}...)
                  </span>
                </div>
                <a
                  href={decryptedBlobUrl}
                  download={asset.fileName}
                  className="flex items-center gap-1.5 px-3 py-1.5 font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Plaintext</span>
                </a>
              </div>

              {mediaKind === 'image' && (
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50 flex items-center justify-center p-2">
                  <img
                    src={decryptedBlobUrl}
                    alt={asset.fileName}
                    className="max-h-[460px] object-contain rounded"
                  />
                </div>
              )}

              {mediaKind === 'video' && (
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-950 p-1">
                  <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-slate-300">
                    <Film className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Decrypted video stream ready for local playback</span>
                  </div>
                  <video
                    controls
                    playsInline
                    src={decryptedBlobUrl}
                    className="w-full max-h-[440px] rounded bg-black"
                  />
                </div>
              )}

              {mediaKind === 'audio' && (
                <div className="p-6 border border-slate-200 rounded-lg bg-slate-50 space-y-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                      <Music className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">
                        {asset.fileName}
                      </div>
                      <div className="text-xs text-slate-500">{formatLabel}</div>
                    </div>
                  </div>
                  <audio controls src={decryptedBlobUrl} className="w-full" />
                </div>
              )}

              {mediaKind === 'pdf' &&
                (typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === true ? (
                  <object
                    data={decryptedBlobUrl}
                    type="application/pdf"
                    aria-label={asset.fileName}
                    className="w-full h-[480px] border border-slate-200 rounded-lg bg-slate-50"
                  >
                    <div className="py-12 px-6 flex flex-col items-center justify-center text-center">
                      <FileText className="w-9 h-9 text-indigo-600 mb-2.5" />
                      <p className="text-sm font-semibold text-slate-900">
                        PDF Document decrypted &amp; verified
                      </p>
                      <p className="text-xs text-slate-500 mt-1 max-w-md">
                        Inline PDF preview is unavailable in this browser. Use Download Plaintext
                        above to open {asset.fileName}.
                      </p>
                    </div>
                  </object>
                ) : (
                  <div className="py-10 border border-slate-200 rounded-lg flex flex-col items-center justify-center text-center px-6 bg-slate-50">
                    <FileText className="w-9 h-9 text-indigo-600 mb-2.5" />
                    <p className="text-sm font-semibold text-slate-900">
                      PDF Document decrypted &amp; verified
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md">
                      {asset.fileName} passed AES-256-GCM decryption and SHA-256 verification. Click
                      Download Plaintext above to open it locally.
                    </p>
                    <div className="mt-4 grid grid-cols-2 gap-4 text-left text-xs border-t border-slate-200 pt-4 w-full max-w-sm">
                      <div>
                        <span className="text-slate-500 block">Original Size</span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {formatBytes(asset.originalSize)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Encrypted Size</span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {formatBytes(asset.encryptedSize)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}

              {textPreview !== null && (
                <pre className="p-4 bg-slate-900 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto leading-relaxed whitespace-pre-wrap max-h-[460px]">
                  {textPreview}
                </pre>
              )}

              {mediaKind === 'file' && textPreview === null && (
                <div className="py-10 border border-slate-200 rounded-lg flex flex-col items-center justify-center text-center px-6 bg-slate-50">
                  <FileText className="w-9 h-9 text-indigo-600 mb-2.5" />
                  <p className="text-sm font-semibold text-slate-900">
                    {formatLabel} decrypted &amp; verified
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md">
                    Office documents (Word, PowerPoint, Excel) and archive bundles are decrypted
                    cleanly in your browser. Click Download Plaintext above to open {asset.fileName}{' '}
                    locally.
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-4 text-left text-xs border-t border-slate-200 pt-4 w-full max-w-sm">
                    <div>
                      <span className="text-slate-500 block">Original Size</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {formatBytes(asset.originalSize)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Encrypted Size</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {formatBytes(asset.encryptedSize)}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
