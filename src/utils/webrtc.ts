export interface StreamDescriptor {
  id: string;
  hasLiveVideo: boolean;
  hasLiveAudio: boolean;
}

export interface SelectedPeerStreams<T extends StreamDescriptor> {
  cameraStream: T | null;
  screenStream: T | null;
}

/**
 * Separates a peer's WebRTC MediaStreams into primary camera/audio stream and
 * active screen-share stream using the signaled screenStreamId when available.
 */
export function selectPeerStreams<T extends StreamDescriptor>(
  streams: readonly T[] | undefined,
  screenSharing: boolean,
  screenStreamId?: string | null
): SelectedPeerStreams<T> {
  if (!streams || streams.length === 0) {
    return { cameraStream: null, screenStream: null };
  }

  if (screenSharing) {
    let screenStream: T | null = null;
    if (screenStreamId) {
      screenStream =
        streams.find((s) => s.id === screenStreamId && s.hasLiveVideo) || null;
    }
    if (!screenStream) {
      const videoStreams = streams.filter((s) => s.hasLiveVideo);
      screenStream = videoStreams[videoStreams.length - 1] || null;
    }

    const cameraStream =
      streams.find(
        (s) => s.id !== screenStream?.id && (s.hasLiveVideo || s.hasLiveAudio)
      ) ||
      streams.find((s) => s.id !== screenStream?.id) ||
      null;

    return { cameraStream, screenStream };
  }

  const cameraStream =
    streams.find((s) => s.hasLiveVideo || s.hasLiveAudio) || streams[0] || null;

  return { cameraStream, screenStream: null };
}

export function describeMediaStream(stream: MediaStream): StreamDescriptor {
  return {
    id: stream.id,
    hasLiveVideo: stream.getVideoTracks().some((t) => t.readyState === 'live'),
    hasLiveAudio: stream.getAudioTracks().some((t) => t.readyState === 'live'),
  };
}

export function classifyDisplayMediaError(err: unknown): string {
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name: unknown }).name)
      : '';

  if (name === 'AbortError') {
    return 'Screen selection was cancelled.';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Screen sharing permission was denied or blocked by browser display-capture policy.';
  }
  if (name === 'NotFoundError') {
    return 'No screen, window, or browser tab source was found to share.';
  }
  if (name === 'NotReadableError') {
    return 'Unable to capture the selected screen or window. Check OS screen-recording permissions.';
  }
  return 'Screen sharing could not be started in this browser environment.';
}
