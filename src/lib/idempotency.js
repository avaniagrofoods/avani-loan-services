// src/lib/idempotency.js  (Phase 9.6.3 — claim ownership, monotonic fencing & strict STALE_OWNER checks)
// Endpoint- and operation-scoped idempotency with atomic claim/complete/fail Lua state transitions.
// Shared mode: Lua EVAL on Upstash/Redis (atomic). Local mode: in-memory (INSTANCE-LOCAL — NOT cross-instance).
//
// RECORD (Redis hash)  key = als:idem:v2:<endpoint>:<operation>:<sha256(idempotencyKey)[0..40]>
//   state: PROCESSING | COMPLETED | FAILED   payloadHash  attempts  fenceVersion  claimedAt  token  leadId  row  uncertain
// Claim ownership is metadata inside the idempotency record (NOT a ninth canonical lifecycle state).

import crypto from 'node:crypto';
import { isRedisConfigured, redisEval } from './upstashRest.js';

export const IDEMPOTENCY_CONFIG = Object.freeze({
  PROCESSING_TTL_MS: 45000,   // claim lease duration before reclaim is allowed
  RECORD_TTL_MS: 900000,      // 15 min retry window
  MAX_ATTEMPTS: 4,            // 1 initial + 3 retries, then RETRY_LIMIT
  REMOTE_TIMEOUT_MS: 500,
  KEY_PATTERN: /^[A-Za-z0-9._:-]{8,64}$/
});

export const IDEMPOTENCY_OUTCOMES = Object.freeze({
  CLAIMED: 'CLAIMED', RECLAIMED: 'RECLAIMED', COMPLETED: 'COMPLETED', IN_PROGRESS: 'IN_PROGRESS',
  PAYLOAD_MISMATCH: 'PAYLOAD_MISMATCH', RETRY_LIMIT: 'RETRY_LIMIT'
});

export class IdempotencyStoreError extends Error {
  constructor(code, message) { super(message || code); this.name = 'IdempotencyStoreError'; this.code = code; }
}

export const IDEMPOTENCY_CLAIM_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local payloadHash = ARGV[2]
local processingTtl = tonumber(ARGV[3])
local recordTtl = tonumber(ARGV[4])
local maxAttempts = tonumber(ARGV[5])
local token = ARGV[6]
local state = redis.call('HGET', key, 'state')
if not state then
  redis.call('HSET', key, 'state', 'PROCESSING', 'payloadHash', payloadHash, 'attempts', '1', 'fenceVersion', '1', 'claimedAt', tostring(now), 'token', token)
  redis.call('PEXPIRE', key, recordTtl)
  return {'CLAIMED', '1', '', '', '1'}
end
local storedHash = redis.call('HGET', key, 'payloadHash')
if storedHash ~= payloadHash then
  return {'PAYLOAD_MISMATCH', '', '', '', ''}
end
local attempts = tonumber(redis.call('HGET', key, 'attempts')) or 0
local fence = tonumber(redis.call('HGET', key, 'fenceVersion')) or 1
if state == 'COMPLETED' then
  return {'COMPLETED', redis.call('HGET', key, 'leadId') or '', redis.call('HGET', key, 'row') or '', '', tostring(fence)}
end
if state == 'PROCESSING' then
  local claimedAt = tonumber(redis.call('HGET', key, 'claimedAt')) or 0
  local age = now - claimedAt
  if age < processingTtl then
    return {'IN_PROGRESS', '', '', tostring(math.max(1, math.floor(processingTtl - age))), tostring(fence)}
  end
end
if attempts >= maxAttempts then
  return {'RETRY_LIMIT', tostring(attempts), '', '', tostring(fence)}
end
attempts = attempts + 1
fence = fence + 1
redis.call('HSET', key, 'state', 'PROCESSING', 'attempts', tostring(attempts), 'fenceVersion', tostring(fence), 'claimedAt', tostring(now), 'token', token)
redis.call('PEXPIRE', key, recordTtl)
return {'RECLAIMED', tostring(attempts), '', '', tostring(fence)}
`;

export const IDEMPOTENCY_COMPLETE_LUA = `
local key = KEYS[1]
local token = ARGV[1]
local leadId = ARGV[2]
local row = ARGV[3]
local recordTtl = tonumber(ARGV[4])
local state = redis.call('HGET', key, 'state')
if not state then
  return {'EXPIRED_OR_MISSING', ''}
end
local storedToken = redis.call('HGET', key, 'token')
if storedToken ~= token then
  return {'STALE_OWNER', state}
end
if state == 'COMPLETED' then
  return {'ALREADY_COMPLETED', ''}
end
if state ~= 'PROCESSING' then
  return {'NOT_PROCESSING', state}
end
redis.call('HSET', key, 'state', 'COMPLETED', 'leadId', leadId, 'row', row)
redis.call('PEXPIRE', key, recordTtl)
return {'OK', ''}
`;

export const IDEMPOTENCY_FAIL_LUA = `
local key = KEYS[1]
local token = ARGV[1]
local uncertain = ARGV[2]
local state = redis.call('HGET', key, 'state')
if not state then
  return {'EXPIRED_OR_MISSING', ''}
end
local storedToken = redis.call('HGET', key, 'token')
if storedToken ~= token then
  return {'STALE_OWNER', state}
end
if state == 'FAILED' then
  return {'ALREADY_FAILED', ''}
end
if state ~= 'PROCESSING' then
  return {'NOT_PROCESSING', state}
end
redis.call('HSET', key, 'state', 'FAILED', 'uncertain', uncertain)
return {'OK', ''}
`;

const LOW_ENTROPY_PREFIXES = /^(01234567|12345678|abcdefgh|qwertyui)/i;

export function isValidIdempotencyKey(key) {
  if (typeof key !== 'string' || !IDEMPOTENCY_CONFIG.KEY_PATTERN.test(key)) return false;
  if (new Set(key).size < 4) return false;
  if (LOW_ENTROPY_PREFIXES.test(key)) return false;
  return true;
}

const sanitizeSegment = (s) => String(s).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);

export function buildScopedKey({ endpoint, operation, idempotencyKey }) {
  if (!isValidIdempotencyKey(idempotencyKey)) throw new IdempotencyStoreError('INVALID_KEY', 'idempotency key failed validation');
  if (!endpoint || !operation) throw new IdempotencyStoreError('INVALID_SCOPE', 'endpoint and operation scope are required');
  const digest = crypto.createHash('sha256').update(String(idempotencyKey)).digest('hex').slice(0, 40);
  return `als:idem:v2:${sanitizeSegment(endpoint)}:${sanitizeSegment(operation)}:${digest}`;
}

export function computePayloadHash(fields) {
  const norm = {
    name: String(fields.name || '').trim().toLowerCase().replace(/\s+/g, ' '),
    phone: String(fields.phone || '').replace(/\D/g, '').slice(-10),
    email: String(fields.email || '').trim().toLowerCase(),
    loanType: String(fields.loanType || '').trim().toUpperCase(),
    amount: String(fields.amount || '').trim(),
    city: String(fields.city || '').trim().toLowerCase()
  };
  return crypto.createHash('sha256').update(JSON.stringify([norm.name, norm.phone, norm.email, norm.loanType, norm.amount, norm.city])).digest('hex').slice(0, 32);
}

// ── In-memory (instance-local) backend mirroring the Lua state machine ──────────────────────────────────────────
const memory = new Map();
export function clearIdempotencyMemory() { memory.clear(); }

function memGet(key, now) {
  const e = memory.get(key);
  if (!e) return null;
  if (now >= e.expiresAt) { memory.delete(key); return null; }
  return e;
}

function memoryClaim(key, payloadHash, now, token) {
  const C = IDEMPOTENCY_CONFIG;
  const e = memGet(key, now);
  if (!e) {
    memory.set(key, { rec: { state: 'PROCESSING', payloadHash, attempts: 1, fenceVersion: 1, claimedAt: now, token }, expiresAt: now + C.RECORD_TTL_MS });
    return ['CLAIMED', '1', '', '', '1'];
  }
  const r = e.rec;
  if (r.payloadHash !== payloadHash) return ['PAYLOAD_MISMATCH', '', '', '', ''];
  if (r.state === 'COMPLETED') return ['COMPLETED', r.leadId || '', r.row || '', '', String(r.fenceVersion)];
  if (r.state === 'PROCESSING') {
    const age = now - r.claimedAt;
    if (age < C.PROCESSING_TTL_MS) return ['IN_PROGRESS', '', '', String(Math.max(1, Math.floor(C.PROCESSING_TTL_MS - age))), String(r.fenceVersion)];
  }
  if (r.attempts >= C.MAX_ATTEMPTS) return ['RETRY_LIMIT', String(r.attempts), '', '', String(r.fenceVersion)];
  r.attempts += 1; r.fenceVersion += 1; r.state = 'PROCESSING'; r.claimedAt = now; r.token = token;
  e.expiresAt = now + C.RECORD_TTL_MS;
  return ['RECLAIMED', String(r.attempts), '', '', String(r.fenceVersion)];
}

function memoryComplete(key, token, leadId, rowNumber, now) {
  const e = memGet(key, now);
  if (!e) return ['EXPIRED_OR_MISSING', ''];
  if (e.rec.token !== token) return ['STALE_OWNER', e.rec.state];
  if (e.rec.state === 'COMPLETED') return ['ALREADY_COMPLETED', ''];
  if (e.rec.state !== 'PROCESSING') return ['NOT_PROCESSING', e.rec.state];
  e.rec.state = 'COMPLETED'; e.rec.leadId = String(leadId || ''); e.rec.row = String(rowNumber ?? '');
  e.expiresAt = now + IDEMPOTENCY_CONFIG.RECORD_TTL_MS;
  return ['OK', ''];
}

function memoryFail(key, token, uncertain, now) {
  const e = memGet(key, now);
  if (!e) return ['EXPIRED_OR_MISSING', ''];
  if (e.rec.token !== token) return ['STALE_OWNER', e.rec.state];
  if (e.rec.state === 'FAILED') return ['ALREADY_FAILED', ''];
  if (e.rec.state !== 'PROCESSING') return ['NOT_PROCESSING', e.rec.state];
  e.rec.state = 'FAILED'; e.rec.uncertain = uncertain ? '1' : '0';
  return ['OK', ''];
}

const OUTCOME_SET = new Set(Object.values(IDEMPOTENCY_OUTCOMES));
const VALID_TRANSITIONS = new Set(['OK', 'STALE_OWNER', 'ALREADY_COMPLETED', 'ALREADY_FAILED', 'EXPIRED_OR_MISSING', 'NOT_PROCESSING']);

function parseClaimReply(reply) {
  if (!Array.isArray(reply) || reply.length !== 5 || !reply.every(x => typeof x === 'string')) throw new IdempotencyStoreError('MALFORMED_REMOTE_RESPONSE', 'claim reply shape');
  const [outcome, a, b, c, d] = reply;
  if (!OUTCOME_SET.has(outcome)) throw new IdempotencyStoreError('MALFORMED_REMOTE_RESPONSE', 'unknown claim outcome');
  if ((outcome === 'CLAIMED' || outcome === 'RECLAIMED' || outcome === 'RETRY_LIMIT') && !(Number.isInteger(Number(a)) && Number(a) >= 1)) throw new IdempotencyStoreError('MALFORMED_REMOTE_RESPONSE', 'attempts');
  const res = { outcome };
  if (d) res.fenceVersion = Number(d);
  if (outcome === 'CLAIMED' || outcome === 'RECLAIMED' || outcome === 'RETRY_LIMIT') res.attempts = Number(a);
  if (outcome === 'COMPLETED') { res.leadId = a || null; res.rowNumber = b ? Number(b) : null; }
  if (outcome === 'IN_PROGRESS') res.retryAfterSec = Math.max(1, Math.ceil(Number(c) / 1000)) || 1;
  return res;
}

function parseTransitionReply(reply) {
  if (!Array.isArray(reply) || reply.length !== 2 || !reply.every(x => typeof x === 'string')) throw new IdempotencyStoreError('MALFORMED_REMOTE_RESPONSE', 'transition reply shape');
  if (!VALID_TRANSITIONS.has(reply[0])) throw new IdempotencyStoreError('MALFORMED_REMOTE_RESPONSE', 'unknown transition result');
  return reply[0];
}

function wrapRemote(err) {
  if (err instanceof IdempotencyStoreError) return err;
  return new IdempotencyStoreError(err && err.code ? err.code : 'REMOTE_ERROR', err && err.message);
}

export async function claimSubmission({ scopedKey, payloadHash, now = Date.now(), token = crypto.randomBytes(12).toString('hex') }) {
  const C = IDEMPOTENCY_CONFIG;
  if (isRedisConfigured()) {
    try {
      const reply = await redisEval({ script: IDEMPOTENCY_CLAIM_LUA, keys: [scopedKey], args: [now, payloadHash, C.PROCESSING_TTL_MS, C.RECORD_TTL_MS, C.MAX_ATTEMPTS, token], timeoutMs: C.REMOTE_TIMEOUT_MS });
      return { ...parseClaimReply(reply), token, store: 'UPSTASH_REDIS_LUA' };
    } catch (err) { throw wrapRemote(err); }
  }
  const parsed = parseClaimReply(memoryClaim(scopedKey, payloadHash, now, token));
  return { ...parsed, token, store: 'IN_MEMORY_INSTANCE_LOCAL' };
}

export async function completeSubmission({ scopedKey, token, leadId, rowNumber, now = Date.now() }) {
  const C = IDEMPOTENCY_CONFIG;
  if (isRedisConfigured()) {
    try {
      return parseTransitionReply(await redisEval({ script: IDEMPOTENCY_COMPLETE_LUA, keys: [scopedKey], args: [token, leadId || '', rowNumber ?? '', C.RECORD_TTL_MS], timeoutMs: C.REMOTE_TIMEOUT_MS }));
    } catch (err) { throw wrapRemote(err); }
  }
  return parseTransitionReply(memoryComplete(scopedKey, token, leadId, rowNumber, now));
}

export async function failSubmission({ scopedKey, token, uncertain = false, now = Date.now() }) {
  const C = IDEMPOTENCY_CONFIG;
  if (isRedisConfigured()) {
    try {
      return parseTransitionReply(await redisEval({ script: IDEMPOTENCY_FAIL_LUA, keys: [scopedKey], args: [token, uncertain ? '1' : '0'], timeoutMs: C.REMOTE_TIMEOUT_MS }));
    } catch (err) { throw wrapRemote(err); }
  }
  return parseTransitionReply(memoryFail(scopedKey, token, uncertain, now));
}
