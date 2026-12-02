export interface RateLimiterOptions {
  windowMs: number;
  maxAttempts: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function createSlidingWindowRateLimiter(options: RateLimiterOptions) {
  const hits = new Map<string, number[]>();
  const { windowMs, maxAttempts } = options;

  function pruneAndCheck(key: string, now = Date.now()): RateLimitDecision {
    const cutoff = now - windowMs;
    const prev = hits.get(key) || [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= maxAttempts) {
      const oldest = recent[0] ?? now;
      const retryAfterMs = Math.max(1000, oldest + windowMs - now);
      hits.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    recent.push(now);
    hits.set(key, recent);

    if (hits.size > 2000) {
      for (const [k, timestamps] of hits.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          hits.delete(k);
        }
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxAttempts - recent.length),
      retryAfterSeconds: 0,
    };
  }

  return { check: pruneAndCheck };
}

export function isValidEncryptedEnvelope(
  envelope: unknown,
  maxCiphertextChars = 256_000,
): envelope is { iv: string; ciphertext: string } {
  if (!envelope || typeof envelope !== 'object') return false;
  const candidate = envelope as { iv?: unknown; ciphertext?: unknown };
  return (
    typeof candidate.iv === 'string' &&
    candidate.iv.length >= 8 &&
    candidate.iv.length <= 64 &&
    typeof candidate.ciphertext === 'string' &&
    candidate.ciphertext.length >= 8 &&
    candidate.ciphertext.length <= maxCiphertextChars
  );
}

export function isValidWhiteboardOpInput(op: unknown): op is {
  id: string;
  opType: 'add' | 'remove' | 'clear';
  targetId?: string;
  encryptedPayload?: { iv: string; ciphertext: string };
} {
  if (!op || typeof op !== 'object') return false;
  const candidate = op as {
    id?: unknown;
    opType?: unknown;
    targetId?: unknown;
    encryptedPayload?: unknown;
  };
  if (typeof candidate.id !== 'string' || candidate.id.length === 0 || candidate.id.length > 120) {
    return false;
  }
  if (candidate.opType === 'clear') {
    return true;
  }
  if (candidate.opType === 'remove') {
    return (
      typeof candidate.targetId === 'string' &&
      candidate.targetId.length > 0 &&
      candidate.targetId.length <= 120
    );
  }
  if (candidate.opType === 'add') {
    return isValidEncryptedEnvelope(candidate.encryptedPayload, 256_000);
  }
  return false;
}

export function getBufferByteLength(payload: unknown): number {
  if (Buffer.isBuffer(payload)) return payload.byteLength;
  if (payload instanceof Uint8Array) return payload.byteLength;
  if (payload instanceof ArrayBuffer) return payload.byteLength;
  return 0;
}
