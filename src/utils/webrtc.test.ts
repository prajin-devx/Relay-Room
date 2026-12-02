import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDisplayMediaError, selectPeerStreams } from './webrtc';

test('selectPeerStreams separates camera stream and screen stream using screenStreamId', () => {
  const cam = { id: 'cam-stream', hasLiveVideo: true, hasLiveAudio: true };
  const screen = { id: 'screen-stream', hasLiveVideo: true, hasLiveAudio: false };

  const active = selectPeerStreams([cam, screen], true, 'screen-stream');
  assert.equal(active.screenStream?.id, 'screen-stream');
  assert.equal(active.cameraStream?.id, 'cam-stream');

  const stopped = selectPeerStreams([cam, screen], false, null);
  assert.equal(stopped.screenStream, null);
  assert.equal(stopped.cameraStream?.id, 'cam-stream');
});

test('selectPeerStreams handles audio-free screen-only sharing without camera', () => {
  const screen = { id: 'screen-only', hasLiveVideo: true, hasLiveAudio: false };
  const active = selectPeerStreams([screen], true, 'screen-only');
  assert.equal(active.screenStream?.id, 'screen-only');
  assert.equal(active.cameraStream, null);
});

test('selectPeerStreams falls back to latest live video stream if screenStreamId has not synced yet', () => {
  const cam = { id: 'cam-1', hasLiveVideo: true, hasLiveAudio: true };
  const screen = { id: 'scr-2', hasLiveVideo: true, hasLiveAudio: false };
  const active = selectPeerStreams([cam, screen], true, undefined);
  assert.equal(active.screenStream?.id, 'scr-2');
  assert.equal(active.cameraStream?.id, 'cam-1');
});

test('classifyDisplayMediaError produces clear actionable guidance per DOMException', () => {
  assert.match(classifyDisplayMediaError({ name: 'NotAllowedError' }), /permission was denied/i);
  assert.match(classifyDisplayMediaError({ name: 'AbortError' }), /cancelled/i);
  assert.match(
    classifyDisplayMediaError({ name: 'NotReadableError' }),
    /screen-recording permissions/i,
  );
  assert.match(classifyDisplayMediaError({ name: 'NotFoundError' }), /No screen/i);
});
