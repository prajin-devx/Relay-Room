import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSlidingWindowRateLimiter,
  getBufferByteLength,
  isValidEncryptedEnvelope,
  isValidWhiteboardOpInput,
} from './security.ts';

test('sliding window rate limiter blocks after maxAttempts and resets after window expires', () => {
  const limiter = createSlidingWindowRateLimiter({ windowMs: 60_000, maxAttempts: 3 });
  assert.equal(limiter.check('10.0.0.1', 1_000).allowed, true);
  assert.equal(limiter.check('10.0.0.1', 2_000).allowed, true);
  assert.equal(limiter.check('10.0.0.1', 3_000).allowed, true);

  const blocked = limiter.check('10.0.0.1', 4_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 57);

  // Different IP remains unaffected
  assert.equal(limiter.check('10.0.0.2', 4_000).allowed, true);

  // Window expires after 60s from earliest hit
  const afterWindow = limiter.check('10.0.0.1', 62_000);
  assert.equal(afterWindow.allowed, true);
});

test('isValidEncryptedEnvelope enforces string IV and bounded ciphertext length', () => {
  assert.equal(
    isValidEncryptedEnvelope({ iv: 'abcdefgh1234', ciphertext: 'cipherpayload1234' }),
    true,
  );
  assert.equal(isValidEncryptedEnvelope({ iv: 'short', ciphertext: 'cipherpayload1234' }), false);
  assert.equal(
    isValidEncryptedEnvelope({ iv: 'abcdefgh1234', ciphertext: 'x'.repeat(500) }, 100),
    false,
  );
  assert.equal(isValidEncryptedEnvelope(null), false);
});

test('isValidWhiteboardOpInput validates opType and encrypted payload shape', () => {
  assert.equal(
    isValidWhiteboardOpInput({
      id: 'wb-1',
      opType: 'add',
      encryptedPayload: { iv: 'iv12345678', ciphertext: 'ciphertext1234' },
    }),
    true,
  );
  assert.equal(isValidWhiteboardOpInput({ id: 'rem-1', opType: 'remove', targetId: 'wb-1' }), true);
  assert.equal(isValidWhiteboardOpInput({ id: 'clr-1', opType: 'clear' }), true);
  assert.equal(isValidWhiteboardOpInput({ id: 'bad-1', opType: 'add' }), false);
  assert.equal(isValidWhiteboardOpInput({ id: 'bad-2', opType: 'remove' }), false);
  assert.equal(isValidWhiteboardOpInput({ id: 'bad-3', opType: 'drop-table' }), false);
});

test('getBufferByteLength inspects Buffer, Uint8Array, and ArrayBuffer safely', () => {
  assert.equal(getBufferByteLength(Buffer.from([1, 2, 3])), 3);
  assert.equal(getBufferByteLength(new Uint8Array(12)), 12);
  assert.equal(getBufferByteLength(new ArrayBuffer(8)), 8);
  assert.equal(getBufferByteLength('not-binary'), 0);
});
