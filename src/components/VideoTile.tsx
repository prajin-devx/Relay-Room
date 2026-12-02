import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  VideoOff,
  MonitorUp,
  Pin,
  PinOff,
  MonitorOff,
  Maximize2,
  Minimize2,
} from 'lucide-react';

interface VideoTileProps {
  name: string;
  avatarUrl?: string;
  stream: MediaStream | null;
  fallbackFrameUrl?: string | null;
  isLocal?: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing?: boolean;
  isPinned?: boolean;
  isExpanded?: boolean;
  onTogglePin?: () => void;
  onToggleExpand?: () => void;
  onStopScreenShare?: () => void;
  compact?: boolean;
}

export function VideoTile({
  name,
  avatarUrl,
  stream,
  fallbackFrameUrl,
  isLocal = false,
  audioEnabled,
  videoEnabled,
  screenSharing = false,
  isPinned = false,
  isExpanded = false,
  onTogglePin,
  onToggleExpand,
  onStopScreenShare,
  compact = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [, setTrackRevision] = useState(0);
  const [hasDecodedFrame, setHasDecodedFrame] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      setHasDecodedFrame(false);
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {
        // Autoplay fallback handled by muted attribute on local/screen tiles
      });
    } else {
      setHasDecodedFrame(false);
    }
  }, [stream]);

  useEffect(() => {
    if (!stream) return;
    const bump = () => setTrackRevision((n) => n + 1);

    const trackListeners = new Map<MediaStreamTrack, () => void>();
    const bindTrack = (track: MediaStreamTrack) => {
      if (trackListeners.has(track)) return;
      const handler = () => bump();
      track.addEventListener('mute', handler);
      track.addEventListener('unmute', handler);
      track.addEventListener('ended', handler);
      trackListeners.set(track, () => {
        track.removeEventListener('mute', handler);
        track.removeEventListener('unmute', handler);
        track.removeEventListener('ended', handler);
      });
    };

    stream.getTracks().forEach(bindTrack);

    const onAddTrack = (event: MediaStreamTrackEvent) => {
      bindTrack(event.track);
      bump();
      const el = videoRef.current;
      if (el) {
        void el.play().catch(() => {});
      }
    };
    const onRemoveTrack = () => bump();

    stream.addEventListener('addtrack', onAddTrack);
    stream.addEventListener('removetrack', onRemoveTrack);

    return () => {
      stream.removeEventListener('addtrack', onAddTrack);
      stream.removeEventListener('removetrack', onRemoveTrack);
      for (const cleanup of trackListeners.values()) {
        cleanup();
      }
      trackListeners.clear();
    };
  }, [stream]);

  const hasLiveVideoTrack =
    Boolean(stream) &&
    stream!.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled) &&
    (videoEnabled || screenSharing);

  const hasScreenAudioTrack = Boolean(stream && stream.getAudioTracks().length > 0);
  const showFallbackImage = Boolean(
    screenSharing && fallbackFrameUrl && (!hasLiveVideoTrack || !hasDecodedFrame),
  );
  const showVideoElement = hasLiveVideoTrack && !showFallbackImage;

  const initials = name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div
      className={`relative bg-slate-900 border border-slate-800 rounded-xl overflow-hidden flex items-center justify-center ${
        screenSharing
          ? isExpanded
            ? 'aspect-video max-h-[640px] w-full'
            : 'aspect-video max-h-[440px] w-full'
          : compact
            ? 'aspect-video min-h-[132px]'
            : 'aspect-video min-h-[200px]'
      }`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal || (screenSharing && !hasScreenAudioTrack)}
        onLoadedMetadata={(e) => {
          if (e.currentTarget.videoWidth > 0) setHasDecodedFrame(true);
          void e.currentTarget.play().catch(() => {});
        }}
        onLoadedData={(e) => {
          if (e.currentTarget.videoWidth > 0) setHasDecodedFrame(true);
        }}
        onResize={(e) => {
          if (e.currentTarget.videoWidth > 0) setHasDecodedFrame(true);
        }}
        className={`w-full h-full ${screenSharing ? 'object-contain bg-slate-950' : 'object-cover'} ${
          showVideoElement ? 'block' : 'hidden'
        }`}
      />

      {showFallbackImage && fallbackFrameUrl && (
        <img
          src={fallbackFrameUrl}
          alt={name}
          className="w-full h-full object-contain bg-slate-950 block"
        />
      )}

      {!showVideoElement && !showFallbackImage && (
        <div className="flex flex-col items-center justify-center gap-2.5 p-4 text-center">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={name}
              referrerPolicy="no-referrer"
              className="w-16 h-16 rounded-full object-cover border border-slate-700"
            />
          ) : (
            <div className="w-16 h-16 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center font-display text-lg font-semibold text-slate-200">
              {initials || 'U'}
            </div>
          )}
          <div className="flex items-center gap-1.5 text-xs text-slate-400">
            {screenSharing ? (
              <>
                <MonitorUp className="w-3.5 h-3.5 text-indigo-400" />
                <span>Connecting screen stream...</span>
              </>
            ) : (
              <>
                <VideoOff className="w-3.5 h-3.5" />
                <span>Camera off</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Measured contrast scrim at bottom */}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-3 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-medium text-white truncate">
            {name}
            {isLocal && !screenSharing ? ' (You)' : ''}
          </span>
          {screenSharing && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-300 shrink-0">
              <MonitorUp className="w-3 h-3" />
              <span>Sharing</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onStopScreenShare && (
            <button
              type="button"
              onClick={onStopScreenShare}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-white bg-red-600/90 hover:bg-red-600 rounded cursor-pointer whitespace-nowrap"
            >
              <MonitorOff className="w-3 h-3" />
              <span>Stop Sharing</span>
            </button>
          )}

          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={isExpanded ? 'Restore split screen size' : 'Expand shared screen'}
              className="p-1 rounded text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
            >
              {isExpanded ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {!screenSharing && (
            <span
              aria-label={audioEnabled ? 'Microphone active' : 'Microphone muted'}
              className={`p-1 rounded ${audioEnabled ? 'text-emerald-400' : 'text-slate-400'}`}
            >
              {audioEnabled ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            </span>
          )}

          {onTogglePin && (
            <button
              type="button"
              onClick={onTogglePin}
              aria-label={isPinned ? `Unpin ${name}` : `Pin ${name} to stage`}
              className="p-1 rounded text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors cursor-pointer"
            >
              {isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
