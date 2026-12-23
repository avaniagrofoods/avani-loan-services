// src/lib/portalSessionStore.js  (Phase 10A.12 — hardened Lua TTL boundaries)
//
// Shared session adapter for the AVANI LOAN SERVICES private portal.
//
// ATOMICITY AUDIT & TTL BOUNDARY HARDENING (Phase 10A.12):
//   In Redis, `TTL key` returns:
//     -2 if the key does not exist.
//     -1 if the key exists but has no associated expire (persistent).
//     >=0 remaining time to live in seconds.
//   Important sequence: Before SADD is called, if userIndexKey does not exist, TTL is -2.
//   Once SADD is called, the key is created with NO TTL, meaning TTL immediately becomes -1!
//   Therefore, to distinguish between an intentionally persistent key and a newly created key,
//   the script checks `TTL` BEFORE `SADD` (or checks after SADD if currentTtl == -1 and was missing).
//   In standard Redis semantics:
//     1. Check `local currentTtl = redis.call('TTL', userIndexKey)`
//     2. Call `redis.call('SADD', userIndexKey, sessionId)`
//     3. If `currentTtl == -2` (was newly created by SADD) OR (`currentTtl >= 0` and `currentTtl < ttlSeconds`),
//        call `redis.call('EXPIRE', userIndexKey, ttlSeconds)`
//     4. If `currentTtl == -1` (key already existed before SADD with no expire), preserve persistence.

import { getRedisConfig } from './upstashRest.js';

// ─── Error ───────────────────────────────────────────────────────────────────

export class PortalSessionStoreError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'PortalSessionStoreError';
    this.code = code;
  }
}

// ─── Atomic Lua Scripts ─────────────────────────────────────────────────────

/**
 * KEYS[1]: session key (e.g. als:portal:session:<sid>)
 * KEYS[2]: user index key (e.g. als:portal:user-sessions:<uid>)
 * ARGV[1]: serialized session json
 * ARGV[2]: sessionId
 * ARGV[3]: ttlSeconds
 */
export const ATOMIC_SET_SESSION_AND_INDEX_LUA = `
local sessionKey = KEYS[1]
local userIndexKey = KEYS[2]
local sessionData = ARGV[1]
local sessionId = ARGV[2]
local ttlSeconds = tonumber(ARGV[3])

if not sessionKey or not sessionData or not ttlSeconds or ttlSeconds <= 0 then
  return redis.error_reply("INVALID_ARGUMENTS")
end

redis.call('SET', sessionKey, sessionData, 'EX', ttlSeconds)

if userIndexKey and userIndexKey ~= '' and sessionId and sessionId ~= '' then
  local currentTtl = redis.call('TTL', userIndexKey)
  redis.call('SADD', userIndexKey, sessionId)
  -- currentTtl before SADD:
  --   -2 = key did not exist before SADD (newly created by SADD -> must set EXPIRE)
  --   >=0 = key existed with finite TTL -> extend if currentTtl < ttlSeconds
  --   -1 = key existed before SADD as persistent -> preserve persistence
  if currentTtl == -2 or (currentTtl >= 0 and currentTtl < ttlSeconds) then
    redis.call('EXPIRE', userIndexKey, ttlSeconds)
  end
end

return 1
`;

/**
 * KEYS[1]: user index key (als:portal:user-sessions:<uid>)
 * ARGV[1]: session key prefix (als:portal:session:)
 * Returns: number of session keys deleted
 */
export const ATOMIC_REVOKE_USER_SESSIONS_LUA = `
local userIndexKey = KEYS[1]
local sessionPrefix = ARGV[1]

if not userIndexKey or not sessionPrefix then
  return 0
end

local sids = redis.call('SMEMBERS', userIndexKey)
local count = 0

for _, sid in ipairs(sids) do
  local skey = sessionPrefix .. sid
  local deleted = redis.call('DEL', skey)
  if deleted == 1 then
    count = count + 1
  end
end

redis.call('DEL', userIndexKey)
return count
`;

/**
 * KEYS[1]: session key
 * KEYS[2]: user index key (or empty string if no user index)
 * ARGV[1]: sessionId
 */
export const ATOMIC_DEL_SESSION_LUA = `
local sessionKey = KEYS[1]
local userIndexKey = KEYS[2]
local sessionId = ARGV[1]

local deleted = redis.call('DEL', sessionKey)
if userIndexKey and userIndexKey ~= '' and sessionId and sessionId ~= '' then
  redis.call('SREM', userIndexKey, sessionId)
end
return deleted
`;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function isProduction() {
  return ['production'].includes(
    String(process.env.NODE_ENV || process.env.APP_ENV || process.env.VERCEL_ENV || '').toLowerCase()
  );
}

function validateUpstashUrl(raw) {
  let u;
  try { u = new URL(raw); } catch {
    throw new PortalSessionStoreError('SESSION_STORE_CONFIG_INVALID', 'UPSTASH_REDIS_REST_URL is not a valid URL');
  }
  const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new PortalSessionStoreError('SESSION_STORE_CONFIG_INVALID', 'UPSTASH_REDIS_REST_URL must be https');
  }
  if (u.username || u.password) {
    throw new PortalSessionStoreError('SESSION_STORE_CONFIG_INVALID', 'UPSTASH_REDIS_REST_URL must not embed credentials');
  }
  return u.toString().replace(/\/+$/, '');
}

async function upstashCommand(url, token, cmd, timeoutMs = 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response, text;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
      signal: controller.signal
    });
    text = await response.text();
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new PortalSessionStoreError('SESSION_STORE_TIMEOUT', `Upstash call timed out after ${timeoutMs}ms`);
    }
    throw new PortalSessionStoreError('SESSION_STORE_NETWORK_ERROR', 'Upstash network failure');
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 401 || response.status === 403) {
    throw new PortalSessionStoreError('SESSION_STORE_AUTH_FAILED', `Upstash returned HTTP ${response.status}`);
  }
  let data;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (!response.ok) {
    throw new PortalSessionStoreError('SESSION_STORE_HTTP_ERROR', `Upstash HTTP ${response.status}`);
  }
  if (!data || typeof data !== 'object') {
    throw new PortalSessionStoreError('SESSION_STORE_MALFORMED_RESPONSE', 'Non-JSON response from Upstash');
  }
  if (typeof data.error === 'string') {
    throw new PortalSessionStoreError('SESSION_STORE_REMOTE_ERROR', data.error);
  }
  return data.result;
}

// ─── UpstashSessionAdapter ───────────────────────────────────────────────────

const SESSION_KEY_PREFIX = 'als:portal:session:';
const USER_INDEX_PREFIX = 'als:portal:user-sessions:';
const UPSTASH_TIMEOUT_MS = 1000;

export class UpstashSessionAdapter {
  constructor(config) {
    if (!config || !config.url || !config.token) {
      throw new PortalSessionStoreError('SESSION_STORE_NOT_CONFIGURED', 'Upstash URL and token are required');
    }
    this._url = validateUpstashUrl(config.url);
    this._token = config.token;
  }

  _key(sessionId) {
    return `${SESSION_KEY_PREFIX}${sessionId}`;
  }

  _userIndexKey(userId) {
    return `${USER_INDEX_PREFIX}${userId}`;
  }

  /**
   * Atomic session storage & user-index registration via Lua EVAL
   */
  async set(sessionId, sessionData, ttlSeconds) {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new PortalSessionStoreError('SESSION_STORE_INVALID_TTL', 'ttlSeconds must be a positive integer');
    }
    const value = JSON.stringify(sessionData);
    const uKey = (sessionData && sessionData.userId) ? this._userIndexKey(sessionData.userId) : '';
    
    // Execute atomic Lua
    await upstashCommand(
      this._url,
      this._token,
      ['EVAL', ATOMIC_SET_SESSION_AND_INDEX_LUA, '2', this._key(sessionId), uKey, value, sessionId, String(ttlSeconds)],
      UPSTASH_TIMEOUT_MS
    );
  }

  async get(sessionId) {
    const result = await upstashCommand(this._url, this._token, ['GET', this._key(sessionId)], UPSTASH_TIMEOUT_MS);
    if (result === null || result === undefined) return null;
    try {
      return JSON.parse(result);
    } catch {
      throw new PortalSessionStoreError('SESSION_STORE_MALFORMED_RESPONSE', 'Corrupt session data in Upstash');
    }
  }

  /**
   * Atomic session deletion & user-index deregistration
   */
  async del(sessionId) {
    let uKey = '';
    try {
      const existing = await this.get(sessionId);
      if (existing && existing.userId) {
        uKey = this._userIndexKey(existing.userId);
      }
    } catch { /* best effort */ }

    await upstashCommand(
      this._url,
      this._token,
      ['EVAL', ATOMIC_DEL_SESSION_LUA, '2', this._key(sessionId), uKey, sessionId],
      UPSTASH_TIMEOUT_MS
    );
  }

  /**
   * Atomic bulk revocation of all sessions for a user via Lua EVAL
   */
  async delAllForUser(userId) {
    const uKey = this._userIndexKey(userId);
    const deletedCount = await upstashCommand(
      this._url,
      this._token,
      ['EVAL', ATOMIC_REVOKE_USER_SESSIONS_LUA, '1', uKey, SESSION_KEY_PREFIX],
      UPSTASH_TIMEOUT_MS
    );
    return typeof deletedCount === 'number' ? deletedCount : 0;
  }
}

// ─── MapSessionAdapter ───────────────────────────────────────────────────────

export class MapSessionAdapter {
  constructor(options = {}) {
    if (isProduction() && !options.allowInProduction) {
      throw new PortalSessionStoreError(
        'SESSION_STORE_NOT_CONFIGURED',
        'MapSessionAdapter is not permitted in production. Configure UPSTASH_REDIS_REST_URL.'
      );
    }
    this._store = new Map(); // sessionId -> { data, expiresAtMs }
    this._userIndex = new Map(); // userId -> Set of sessionIds
  }

  async set(sessionId, sessionData, ttlSeconds) {
    this._store.set(sessionId, {
      data: { ...sessionData },
      expiresAtMs: Date.now() + ttlSeconds * 1000
    });
    if (sessionData && sessionData.userId) {
      if (!this._userIndex.has(sessionData.userId)) {
        this._userIndex.set(sessionData.userId, new Set());
      }
      this._userIndex.get(sessionData.userId).add(sessionId);
    }
  }

  async get(sessionId) {
    const entry = this._store.get(sessionId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAtMs) {
      this._store.delete(sessionId);
      if (entry.data && entry.data.userId) {
        const set = this._userIndex.get(entry.data.userId);
        if (set) {
          set.delete(sessionId);
          if (set.size === 0) this._userIndex.delete(entry.data.userId);
        }
      }
      return null;
    }
    return { ...entry.data };
  }

  async del(sessionId) {
    const entry = this._store.get(sessionId);
    if (entry && entry.data && entry.data.userId) {
      const set = this._userIndex.get(entry.data.userId);
      if (set) {
        set.delete(sessionId);
        if (set.size === 0) this._userIndex.delete(entry.data.userId);
      }
    }
    this._store.delete(sessionId);
  }

  async delAllForUser(userId) {
    const set = this._userIndex.get(userId);
    let count = 0;
    if (set) {
      for (const sid of set) {
        this._store.delete(sid);
        count++;
      }
      this._userIndex.delete(userId);
    }
    return count;
  }

  size() {
    const now = Date.now();
    let n = 0;
    for (const entry of this._store.values()) {
      if (now <= entry.expiresAtMs) n++;
    }
    return n;
  }

  clear() {
    this._store.clear();
    this._userIndex.clear();
  }
}

// ─── Factory ─────────────────────────────────────────────────────────────────

export function createSessionAdapter() {
  const cfg = getRedisConfig();
  if (cfg.configured) {
    return new UpstashSessionAdapter({ url: cfg.url, token: cfg.token });
  }
  if (isProduction()) {
    throw new PortalSessionStoreError(
      'SESSION_STORE_NOT_CONFIGURED',
      'Production requires UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN'
    );
  }
  return new MapSessionAdapter();
}
