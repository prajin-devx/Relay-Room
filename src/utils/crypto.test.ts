import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateRoomKeyBase64Url,
  importRoomKeyFromBase64Url,
  deriveRoomKeyFromPassphrase,
  computeKeyFingerprint,
  encryptBytes,
  decryptBytes,
  encryptJson,
  decryptJson,
  categorizeMimeType,
  resolveMimeType,
  describeFileFormat,
  extractInviteKeyFromInput,
  formatBytes,
} from './crypto';

test('generated 256-bit room key encrypts and decrypts binary payloads', async () => {
  const keyStr = await generateRoomKeyBase64Url();
  const key = await importRoomKeyFromBase64Url(keyStr);
  const plaintext = new TextEncoder().encode('Confidential architecture diagram payload');

  const { ivBase64, ciphertext } = await encryptBytes(key, plaintext);
  assert.notEqual(
    Buffer.from(ciphertext).toString('utf8'),
    'Confidential architecture diagram payload',
  );

  const decrypted = await decryptBytes(key, ivBase64, ciphertext);
  assert.deepEqual(decrypted, plaintext);
});

test('importRoomKeyFromBase64Url accepts full invite URLs with #key= fragment', async () => {
  const keyStr = await generateRoomKeyBase64Url();
  const inviteUrl = `https://relayroom.example/?room=room-123#key=${encodeURIComponent(keyStr)}`;
  assert.equal(extractInviteKeyFromInput(inviteUrl), keyStr);

  const k1 = await importRoomKeyFromBase64Url(keyStr);
  const k2 = await importRoomKeyFromBase64Url(inviteUrl);
  assert.equal(await computeKeyFingerprint(k1), await computeKeyFingerprint(k2));
});

test('passphrase-derived PBKDF2 key reproduces identical fingerprint and decrypts JSON', async () => {
  const keyA = await deriveRoomKeyFromPassphrase('relay-demo-key', 'salt-123');
  const keyB = await deriveRoomKeyFromPassphrase('relay-demo-key', 'salt-123');
  const wrongKey = await deriveRoomKeyFromPassphrase('wrong-passphrase', 'salt-123');

  const fpA = await computeKeyFingerprint(keyA);
  const fpB = await computeKeyFingerprint(keyB);
  const fpWrong = await computeKeyFingerprint(wrongKey);

  assert.equal(fpA, fpB);
  assert.notEqual(fpA, fpWrong);

  const envelope = await encryptJson(keyA, { message: 'Hello E2EE', seq: 42 });
  const decoded = await decryptJson<{ message: string; seq: number }>(keyB, envelope);
  assert.deepEqual(decoded, { message: 'Hello E2EE', seq: 42 });

  await assert.rejects(() => decryptJson(wrongKey, envelope));
});

test('importRoomKeyFromBase64Url rejects malformed key lengths', async () => {
  await assert.rejects(() => importRoomKeyFromBase64Url('c2hvcnQ'), /256 bits/);
});

test('categorizeMimeType, resolveMimeType, and describeFileFormat support MP4, MP3, images, and Office docs', () => {
  assert.equal(categorizeMimeType('', 'demo_recording.mp4'), 'video');
  assert.equal(resolveMimeType('', 'demo_recording.mp4'), 'video/mp4');
  assert.equal(categorizeMimeType('', 'standup_notes.mp3'), 'audio');
  assert.equal(resolveMimeType('application/octet-stream', 'standup_notes.mp3'), 'audio/mpeg');
  assert.equal(categorizeMimeType('', 'photo.jpg'), 'image');
  assert.equal(categorizeMimeType('image/png', 'wireframe.png'), 'image');
  assert.equal(categorizeMimeType('', 'proposal.docx'), 'document');
  assert.equal(
    resolveMimeType('', 'proposal.docx'),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  );
  assert.equal(categorizeMimeType('', 'pitch_deck.pptx'), 'document');
  assert.equal(categorizeMimeType('', 'budget.xlsx'), 'document');
  assert.equal(categorizeMimeType('application/pdf', 'spec.pdf'), 'document');
  assert.equal(categorizeMimeType('application/octet-stream', 'system.fig'), 'design');
  assert.equal(categorizeMimeType('application/zip', 'bundle.zip'), 'archive');
  assert.equal(describeFileFormat('', 'deck.pptx'), 'PowerPoint Presentation (.pptx)');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
});
