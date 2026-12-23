// src/lib/upstashRest.js  (Phase 9.6.1)
// Minimal, strict Upstash/Vercel-KV REST client used ONLY for atomic Lua EVAL.
// - Never logs or returns the token. Never retries (a retried EVAL could double-count).
// - Classifies every failure with a stable error code so callers can fail closed.

export class RedisRestError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'RedisRestError';
    this.code = code;
  }
}

export function getRedisConfig() {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  return { url, token, configured: Boolean(url && token) };
}

export function isRedisConfigured() {
  return getRedisConfig().configured;
}

function validateUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new RedisRestError('REMOTE_CONFIG_INVALID', 'Redis REST URL is not a valid URL'); }
  const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new RedisRestError('REMOTE_CONFIG_INVALID', 'Redis REST URL must be https (http allowed for loopback only)');
  }
  if (u.username || u.password) throw new RedisRestError('REMOTE_CONFIG_INVALID', 'Redis REST URL must not embed credentials');
  return u.toString().replace(/\/+$/, '');
}

/**
 * Executes EVAL atomically on the remote Redis. Returns data.result (validated to exist).
 * Throws RedisRestError(code): REMOTE_NOT_CONFIGURED | REMOTE_CONFIG_INVALID | REMOTE_TIMEOUT |
 * REMOTE_NETWORK_ERROR | REMOTE_AUTH_FAILED | REMOTE_HTTP_ERROR | MALFORMED_REMOTE_RESPONSE | REMOTE_SCRIPT_ERROR
 */
export async function redisEval({ script, keys, args, timeoutMs = 500 }) {
  const cfg = getRedisConfig();
  if (!cfg.configured) throw new RedisRestError('REMOTE_NOT_CONFIGURED');
  const url = validateUrl(cfg.url);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let text;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['EVAL', script, String(keys.length), ...keys.map(String), ...args.map(String)]),
      signal: controller.signal
    });
    text = await response.text();
  } catch (err) {
    if (err && err.name === 'AbortError') throw new RedisRestError('REMOTE_TIMEOUT', `Redis REST call exceeded ${timeoutMs}ms`);
    throw new RedisRestError('REMOTE_NETWORK_ERROR', 'Redis REST network failure');
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401 || response.status === 403) throw new RedisRestError('REMOTE_AUTH_FAILED', `HTTP ${response.status}`);
  let data;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (!response.ok) {
    if (response.status === 400 && data && typeof data.error === 'string') throw new RedisRestError('REMOTE_SCRIPT_ERROR', 'Redis reported a script/command error');
    throw new RedisRestError('REMOTE_HTTP_ERROR', `HTTP ${response.status}`);
  }
  if (!data || typeof data !== 'object') throw new RedisRestError('MALFORMED_REMOTE_RESPONSE', 'Non-JSON response');
  if (typeof data.error === 'string') throw new RedisRestError('REMOTE_SCRIPT_ERROR', 'Redis reported a script/command error');
  if (!('result' in data)) throw new RedisRestError('MALFORMED_REMOTE_RESPONSE', 'Missing result');
  return data.result;
}
