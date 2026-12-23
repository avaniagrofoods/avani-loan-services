// src/lib/rateLimiter.js  (Phase 9.6.1 — corrected)
// Sliding-window rate limiter. Shared mode = ONE Lua EVAL against Upstash/Redis; local mode = in-memory.
//
// DATA MODEL (shared mode): sorted set per client bucket.
//   score  = request timestamp (ms)
//   member = "<timestamp>:<96-bit random hex>"   <-- UNIQUE per request (Phase 9.6 used the bare timestamp,
//            so two requests in the same millisecond collapsed into one member and were undercounted).
// ATOMICITY: prune, count, conditional insert and expiry run inside a single Lua execution.
// LIMITS: atomic execution does not by itself prove correctness — correctness additionally depends on the
//   unique-member model above and on strict validation of the reply. See tests/integration/phase9_6_1_rate_limit.test.cjs.
//   The Lua text is executed in tests via a Lua 5.3 VM against an emulated Redis; real Upstash is NOT TESTED.

import crypto from 'node:crypto';
import net from 'node:net';
import { getRedisConfig, isRedisConfigured, redisEval, RedisRestError } from './upstashRest.js';

const RUNTIME_SALT = crypto.randomBytes(16).toString('hex'); // per-instance; only used when no shared store

export const RATE_LIMIT_CONFIG = Object.freeze({
  DEFAULT_WINDOW_MS: 60000,
  DEFAULT_MAX_REQUESTS: 10,
  REMOTE_STORE_TIMEOUT_MS: 800,
  IDEMPOTENCY_WINDOW_MS: 30000,
  MAX_IDEMPOTENT_RETRIES: 3
});

const localMemoryStore = new Map();
const localIdempotencyStore = new Map(); // DEPRECATED local helper (Phase 9.5); handler uses src/lib/idempotency.js

/**
 * KEYS[1] bucket key
 * ARGV[1] now(ms)  ARGV[2] windowMs  ARGV[3] maxRequests  ARGV[4] unique member
 * Reply: {code, count, remaining, resetMs}  code: 1 allowed, 0 denied, 2 duplicate member (treated as failure), -1 bad args
 */
export const ATOMIC_SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local maxRequests = tonumber(ARGV[3])
local member = ARGV[4]
if (not now) or (not windowMs) or (not maxRequests) or (not member) or windowMs <= 0 or maxRequests <= 0 then
  return {-1, 0, 0, 0}
end
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
local current = redis.call('ZCARD', key)
if current < maxRequests then
  local added = redis.call('ZADD', key, now, member)
  if added ~= 1 then
    return {2, current, 0, windowMs}
  end
  redis.call('PEXPIRE', key, windowMs)
  return {1, current + 1, maxRequests - current - 1, windowMs}
else
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetMs = windowMs
  if oldest[2] then
    resetMs = math.max(1, math.floor(tonumber(oldest[2]) + windowMs - now))
  end
  redis.call('PEXPIRE', key, windowMs)
  return {0, current, 0, resetMs}
end
`;

export function getEffectiveSalt() {
  if (process.env.RATE_LIMIT_SALT) return process.env.RATE_LIMIT_SALT;
  // Shared store + no explicit salt: derive a salt that is IDENTICAL on every instance (a per-instance random
  // salt would give each instance different buckets and silently defeat shared limiting).
  const cfg = getRedisConfig();
  if (cfg.configured) return crypto.createHash('sha256').update('als-rl-salt|' + cfg.token).digest('hex');
  return RUNTIME_SALT;
}

export function isValidIp(ip) {
  if (!ip || typeof ip !== 'string') return false;
  return net.isIP(ip.trim()) !== 0;
}

export function extractClientIp(req) {
  if (!req) return '127.0.0.1';
  const headers = req.headers || {};

  const vercelForwarded = headers['x-vercel-forwarded-for'];
  if (vercelForwarded && typeof vercelForwarded === 'string') {
    const ip = vercelForwarded.split(',')[0].trim();
    if (isValidIp(ip)) return ip;
  }
  const realIp = headers['x-real-ip'];
  if (realIp && typeof realIp === 'string' && isValidIp(realIp.trim())) return realIp.trim();

  const forwardedFor = headers['x-forwarded-for'];
  if (forwardedFor && typeof forwardedFor === 'string') {
    if (/[<>\r\n"']/.test(forwardedFor)) return '127.0.0.1';
    for (const candidate of forwardedFor.split(',').map(s => s.trim())) {
      if (isValidIp(candidate)) return candidate;
    }
  }
  const socketIp = req.socket?.remoteAddress || req.connection?.remoteAddress || '';
  if (isValidIp(socketIp)) return socketIp.startsWith('::ffff:') && net.isIP(socketIp.slice(7)) === 4 ? socketIp.slice(7) : socketIp;
  return '127.0.0.1'; // unknown clients share ONE bucket (documented)
}

export function hashClientIp(ip, salt = getEffectiveSalt()) {
  const normalized = String(ip || '127.0.0.1').trim().toLowerCase();
  return crypto.createHash('sha256').update(normalized + salt).digest('hex').slice(0, 16);
}

export function hashPayload(payload) {
  if (!payload || typeof payload !== 'object') return 'empty';
  const norm = {
    name: String(payload.name || payload.fullName || '').trim().toLowerCase(),
    phone: String(payload.phone || payload.mobile || '').replace(/\D/g, ''),
    loanType: String(payload.loanType || '').trim().toUpperCase(),
    amount: String(payload.amount || payload.requestedAmount || '').trim()
  };
  return crypto.createHash('sha256').update(JSON.stringify(norm)).digest('hex').slice(0, 16);
}

/** DEPRECATED instance-local helper retained for Phase 9.5/9.6 tests. NOT used by the endpoint. */
export function evaluateIdempotencyBinding(idempotencyKey, payload, now = Date.now()) {
  if (!idempotencyKey || typeof idempotencyKey !== 'string') return { valid: false, isRetry: false, reason: 'NO_KEY' };
  const k = idempotencyKey.trim();
  if (!/^[A-Za-z0-9._:-]{8,64}$/.test(k)) return { valid: false, isRetry: false, reason: 'MALFORMED_KEY' };
  const payloadHash = hashPayload(payload);
  const existing = localIdempotencyStore.get(k);
  if (!existing) { localIdempotencyStore.set(k, { payloadHash, timestamp: now, count: 1 }); return { valid: true, isRetry: false }; }
  if (now - existing.timestamp > RATE_LIMIT_CONFIG.IDEMPOTENCY_WINDOW_MS) {
    localIdempotencyStore.set(k, { payloadHash, timestamp: now, count: 1 });
    return { valid: true, isRetry: false, reason: 'WINDOW_EXPIRED' };
  }
  if (existing.payloadHash !== payloadHash) return { valid: false, isRetry: false, reason: 'IDEMPOTENCY_PAYLOAD_MISMATCH', message: 'Idempotency key reused with mismatched request payload.' };
  existing.count += 1;
  if (existing.count > RATE_LIMIT_CONFIG.MAX_IDEMPOTENT_RETRIES) return { valid: true, isRetry: false, reason: 'MAX_RETRIES_EXCEEDED' };
  return { valid: true, isRetry: true, count: existing.count };
}

export function checkMemoryRateLimit(key, now = Date.now(), windowMs = RATE_LIMIT_CONFIG.DEFAULT_WINDOW_MS, maxRequests = RATE_LIMIT_CONFIG.DEFAULT_MAX_REQUESTS) {
  let timestamps = (localMemoryStore.get(key) || []).filter(t => t > now - windowMs);
  if (timestamps.length >= maxRequests) {
    const resetMs = (timestamps[0] + windowMs) - now;
    localMemoryStore.set(key, timestamps);
    return { allowed: false, current: timestamps.length, limit: maxRequests, resetMs, retryAfter: Math.ceil(Math.max(1, resetMs / 1000)), store: 'IN_MEMORY' };
  }
  timestamps.push(now);
  localMemoryStore.set(key, timestamps);
  return { allowed: true, current: timestamps.length, limit: maxRequests, resetMs: windowMs, retryAfter: 0, store: 'IN_MEMORY' };
}

export function clearMemoryRateLimitStore() {
  localMemoryStore.clear();
  localIdempotencyStore.clear();
}

/** Strict validation of the Lua reply. Throws MALFORMED_REMOTE_RESPONSE / DUPLICATE_MEMBER. */
export function parseSlidingWindowReply(reply, maxRequests, windowMs) {
  const bad = (why) => new RedisRestError('MALFORMED_REMOTE_RESPONSE', why);
  if (!Array.isArray(reply) || reply.length !== 4) throw bad('reply must be a 4-element array');
  const nums = reply.map(Number);
  if (!nums.every(Number.isInteger)) throw bad('reply elements must be integers');
  const [code, count, remaining, resetMs] = nums;
  if (code === 2) throw new RedisRestError('DUPLICATE_MEMBER', 'sorted-set member collision');
  if (code !== 0 && code !== 1) throw bad('unknown status code');
  if (count < 0 || resetMs < 0 || resetMs > windowMs) throw bad('out-of-range value');
  if (code === 1 && (count > maxRequests || remaining !== maxRequests - count)) throw bad('inconsistent allowed reply');
  if (code === 0 && (count < maxRequests || remaining !== 0)) throw bad('inconsistent denied reply');
  return { allowed: code === 1, current: count, remaining, resetMs };
}

async function checkRemoteRateLimit(key, now, windowMs, maxRequests, memberId) {
  const member = memberId || `${now}:${crypto.randomBytes(12).toString('hex')}`;
  const reply = await redisEval({
    script: ATOMIC_SLIDING_WINDOW_LUA,
    keys: [key],
    args: [now, windowMs, maxRequests, member],
    timeoutMs: RATE_LIMIT_CONFIG.REMOTE_STORE_TIMEOUT_MS
  });
  const r = parseSlidingWindowReply(reply, maxRequests, windowMs);
  return {
    allowed: r.allowed,
    current: r.current,
    remaining: r.remaining,
    limit: maxRequests,
    resetMs: r.resetMs,
    retryAfter: r.allowed ? 0 : Math.max(1, Math.ceil(r.resetMs / 1000)),
    store: 'UPSTASH_REDIS_ATOMIC_LUA'
  };
}

/**
 * Failure policy (documented): when a shared store IS configured but errors, the request is DENIED
 * (store: FAIL_CLOSED_PROTECTION) in every environment. Fallback to the instance-local limiter happens only
 * if RATE_LIMIT_FAIL_OPEN=true AND the environment is not production; it is labelled IN_MEMORY_FALLBACK and is
 * NOT distributed protection.
 */
export async function checkRateLimit(req, options = {}) {
  const windowMs = options.windowMs || RATE_LIMIT_CONFIG.DEFAULT_WINDOW_MS;
  const maxRequests = options.maxRequests || RATE_LIMIT_CONFIG.DEFAULT_MAX_REQUESTS;
  const now = options.now || Date.now();

  const clientIp = extractClientIp(req);
  const ipHash = hashClientIp(clientIp);
  const key = `als:rl:v2:${ipHash}`;

  // Caller-controlled flag (never derived from client input). The endpoint does NOT use it.
  if (options.isIdempotentRetry === true) {
    return { allowed: true, current: 1, limit: maxRequests, resetMs: windowMs, retryAfter: 0, store: 'IDEMPOTENCY_EXEMPT', isIdempotentRetry: true, clientIpHash: ipHash };
  }

  if (isRedisConfigured() && !options.forceLocal) {
    try {
      const r = await checkRemoteRateLimit(key, now, windowMs, maxRequests, options.memberId);
      r.clientIpHash = ipHash;
      return r;
    } catch (err) {
      const isProduction = [process.env.APP_ENV, process.env.NODE_ENV, process.env.VERCEL_ENV].some(v => String(v || '').toLowerCase() === 'production');
      const failOpen = String(process.env.RATE_LIMIT_FAIL_OPEN || '').toLowerCase() === 'true' && !isProduction;
      const errorCode = (err && err.code) || 'UNKNOWN';
      if (!failOpen) {
        return { allowed: false, current: maxRequests, limit: maxRequests, resetMs: 30000, retryAfter: 30, store: 'FAIL_CLOSED_PROTECTION', reason: 'REMOTE_STORE_ERROR', errorCode, clientIpHash: ipHash };
      }
      const mem = checkMemoryRateLimit(key, now, windowMs, maxRequests);
      mem.store = 'IN_MEMORY_FALLBACK';
      mem.fallbackReason = errorCode;
      mem.clientIpHash = ipHash;
      return mem;
    }
  }

  const local = checkMemoryRateLimit(key, now, windowMs, maxRequests);
  local.clientIpHash = ipHash;
  return local;
}
