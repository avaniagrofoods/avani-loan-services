// src/lib/portalAuth.js  (Phase 10A.8 — shared session adapter injection)
//
// All security invariants from Phase 10A.4 are preserved unchanged:
//   • scrypt + 16-byte random salt; min 12-char password
//   • HttpOnly; SameSite=Strict; Secure (production); Path=/; Max-Age=28800
//   • 30-min idle / 8-hr absolute session expiry
//   • CSRF enforcement on mutations
//   • 5-failure rate limit → 429
//   • Session revocation on logout and password change
//   • Audit logging
//
// CHANGE IN 10A.8
//   PortalAuthStore now accepts an optional `sessionStore` adapter via constructor.
//   The adapter must implement: set(id, data, ttlSeconds), get(id), del(id), delAllForUser(userId).
//   When no adapter is supplied, createSessionAdapter() from portalSessionStore.js is used.
//   This makes the class testable with a MapSessionAdapter and deployable with UpstashSessionAdapter
//   without any code change.
//
//   All session operations that previously used `this.sessions` (a Map) now call the async adapter.
//   PUBLIC METHOD SIGNATURES ARE PRESERVED — login/validateSession/logout/changePassword/createUser
//   all now return Promises (they were synchronous before; callers in api/portal/*.js already use
//   top-level await so this is non-breaking; test files updated accordingly).

import crypto from 'crypto';
import { createSessionAdapter } from './portalSessionStore.js';

export const PERMISSIONS = {
  BUILDERS_READ: 'BUILDERS_READ',
  BUILDERS_CREATE: 'BUILDERS_CREATE',
  BUILDERS_UPDATE: 'BUILDERS_UPDATE',
  BUILDERS_DELETE: 'BUILDERS_DELETE',
  BUILDERS_EXPORT: 'BUILDERS_EXPORT',
  INSTITUTIONAL_READ: 'INSTITUTIONAL_READ',
  INSTITUTIONAL_CREATE: 'INSTITUTIONAL_CREATE',
  INSTITUTIONAL_UPDATE: 'INSTITUTIONAL_UPDATE',
  INSTITUTIONAL_DELETE: 'INSTITUTIONAL_DELETE',
  INSTITUTIONAL_EXPORT: 'INSTITUTIONAL_EXPORT',
  PORTAL_USER_ADMIN: 'PORTAL_USER_ADMIN'
};

export const ROLES = {
  OWNER_ADMIN: Object.values(PERMISSIONS),
  BUILDERS_MANAGER: [
    PERMISSIONS.BUILDERS_READ,
    PERMISSIONS.BUILDERS_CREATE,
    PERMISSIONS.BUILDERS_UPDATE,
    PERMISSIONS.BUILDERS_DELETE,
    PERMISSIONS.BUILDERS_EXPORT
  ],
  INSTITUTIONAL_MANAGER: [
    PERMISSIONS.INSTITUTIONAL_READ,
    PERMISSIONS.INSTITUTIONAL_CREATE,
    PERMISSIONS.INSTITUTIONAL_UPDATE,
    PERMISSIONS.INSTITUTIONAL_DELETE,
    PERMISSIONS.INSTITUTIONAL_EXPORT
  ],
  BUILDERS_VIEWER: [PERMISSIONS.BUILDERS_READ],
  INSTITUTIONAL_VIEWER: [PERMISSIONS.INSTITUTIONAL_READ]
};

const MIN_PASSWORD_LENGTH = 12;
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;       // 30 minutes
const ABSOLUTE_LIFETIME_MS = 8 * 60 * 60 * 1000; // 8 hours
const ABSOLUTE_LIFETIME_S = ABSOLUTE_LIFETIME_MS / 1000;
const MAX_LOGIN_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

// ─── Password helpers (unchanged) ────────────────────────────────────────────

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// ─── PortalAuthStore ─────────────────────────────────────────────────────────

export class PortalAuthStore {
  /**
   * @param {{ sessionStore?: object }} options
   *   sessionStore — adapter implementing set/get/del/delAllForUser.
   *   When omitted, createSessionAdapter() selects Upstash (production) or Map (dev/test).
   */
  constructor(options = {}) {
    this.users = new Map();         // username -> user (always in-process; small internal set)
    this.loginAttempts = new Map(); // username -> { count, lockedUntil }
    this.auditLogs = [];
    this._explicitStore = options.sessionStore || null;
    this._cachedStore = null;
  }

  _getStore() {
    if (this._explicitStore) return this._explicitStore;
    if (!this._cachedStore) {
      this._cachedStore = createSessionAdapter();
    }
    return this._cachedStore;
  }

  get _store() {
    return this._getStore();
  }

  set _store(v) {
    this._explicitStore = v;
    this._cachedStore = v;
  }

  logAudit(event) {
    this.auditLogs.push({
      eventId: `AUD-${crypto.randomUUID()}`,
      timestamp: new Date().toISOString(),
      ...event
    });
  }

  createUser({ username, password, role, active = true }) {
    const permissions = ROLES[role];
    if (!permissions) throw new Error('Invalid role');
    const userId = `USR-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const user = {
      userId,
      username: String(username).toLowerCase().trim(),
      passwordHash: hashPassword(password),
      role,
      permissions: [...permissions],
      active,
      createdAt: now,
      lastLoginAt: null,
      passwordChangedAt: now,
      sessionVersion: 1
    };
    this.users.set(user.username, user);
    this.logAudit({ userId, action: 'USER_CREATED', module: 'PORTAL_ADMIN', metadata: { role } });
    return { userId: user.userId, username: user.username, role: user.role, active: user.active };
  }

  async login(username, password, correlationId = `CORR-${Date.now()}`) {
    const key = String(username || '').toLowerCase().trim();
    const attempt = this.loginAttempts.get(key) || { count: 0, lockedUntil: 0 };
    if (Date.now() < attempt.lockedUntil) {
      this.logAudit({ userId: null, action: 'LOGIN_RATE_LIMITED', module: 'AUTH', correlationId });
      return { ok: false, status: 429, error: 'TOO_MANY_ATTEMPTS', message: 'Too many login attempts. Please try again later.' };
    }

    const user = this.users.get(key);
    if (!user || !user.active || !verifyPassword(password, user.passwordHash)) {
      attempt.count += 1;
      if (attempt.count >= MAX_LOGIN_FAILURES) {
        attempt.lockedUntil = Date.now() + LOCKOUT_MS;
      }
      this.loginAttempts.set(key, attempt);
      this.logAudit({ userId: user ? user.userId : null, action: 'LOGIN_FAILED', module: 'AUTH', correlationId });
      return { ok: false, status: 401, error: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' };
    }

    this.loginAttempts.delete(key);
    user.lastLoginAt = new Date().toISOString();

    const sessionId = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const sessionData = {
      sessionId,
      userId: user.userId,
      username: user.username,
      role: user.role,
      permissions: [...user.permissions],
      sessionVersion: user.sessionVersion,
      csrfToken,
      createdAt: now,
      lastActivityAt: now,
      expiresAt: now + ABSOLUTE_LIFETIME_MS
    };

    try {
      await this._getStore().set(sessionId, sessionData, ABSOLUTE_LIFETIME_S);
    } catch {
      return { ok: false, status: 503, error: 'SESSION_STORE_UNAVAILABLE', message: 'Session store is temporarily unavailable.' };
    }

    this.logAudit({ userId: user.userId, action: 'LOGIN_SUCCESS', module: 'AUTH', correlationId });
    return {
      ok: true,
      sessionId,
      csrfToken,
      cookie: `avani_portal_sid=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ABSOLUTE_LIFETIME_S}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
      user: { userId: user.userId, username: user.username, role: user.role, permissions: user.permissions }
    };
  }

  async validateSession(sessionId, now = Date.now()) {
    if (!sessionId) return { ok: false, status: 401, error: 'UNAUTHENTICATED' };

    let sess;
    try {
      sess = await this._store.get(sessionId);
    } catch {
      return { ok: false, status: 503, error: 'SESSION_STORE_UNAVAILABLE' };
    }

    if (!sess) return { ok: false, status: 401, error: 'INVALID_SESSION' };

    const user = this.users.get(sess.username);
    if (!user || !user.active || user.sessionVersion !== sess.sessionVersion) {
      await this._store.del(sessionId).catch(() => {});
      return { ok: false, status: 401, error: 'SESSION_REVOKED' };
    }
    if (now > sess.expiresAt || (now - sess.lastActivityAt) > IDLE_TIMEOUT_MS) {
      await this._store.del(sessionId).catch(() => {});
      return { ok: false, status: 401, error: 'SESSION_EXPIRED' };
    }

    // Update lastActivityAt in store (best-effort; use remaining TTL)
    const remainingS = Math.max(1, Math.ceil((sess.expiresAt - now) / 1000));
    sess.lastActivityAt = now;
    await this._store.set(sessionId, sess, remainingS).catch(() => {});

    return { ok: true, session: sess };
  }

  async logout(sessionId, correlationId = `CORR-${Date.now()}`) {
    let userId = null;
    try {
      const sess = await this._store.get(sessionId);
      if (sess) userId = sess.userId;
      await this._store.del(sessionId);
    } catch { /* best-effort */ }
    this.logAudit({ userId, action: 'LOGOUT', module: 'AUTH', correlationId });
    return { ok: true };
  }

  async changePassword(sessionId, newPassword, correlationId = `CORR-${Date.now()}`) {
    const check = await this.validateSession(sessionId);
    if (!check.ok) return check;
    const user = this.users.get(check.session.username);
    user.passwordHash = hashPassword(newPassword);
    user.passwordChangedAt = new Date().toISOString();
    user.sessionVersion += 1;
    // Revoke all existing sessions for this user (shared store)
    try {
      await this._store.delAllForUser(user.userId);
    } catch { /* best-effort */ }
    this.logAudit({ userId: user.userId, action: 'PASSWORD_CHANGED_AND_SESSIONS_REVOKED', module: 'AUTH', correlationId });
    return { ok: true };
  }
}

export function bootstrapPreviewSyntheticAdmin(authStore, env = process.env) {
  if (!authStore || !authStore.users) {
    return { ok: false, reason: 'INVALID_AUTH_STORE' };
  }
  if (env.VERCEL_ENV === 'production') {
    return { ok: false, reason: 'DISABLED_IN_PRODUCTION' };
  }
  if (env.VERCEL_ENV !== 'preview' || env.ALS_PREVIEW_ADMIN_ENABLED !== 'true') {
    return { ok: false, reason: 'PREVIEW_BOOTSTRAP_DISABLED' };
  }
  const username = String(env.ALS_PREVIEW_ADMIN_EMAIL || '').trim().toLowerCase();
  const passwordHash = String(env.ALS_PREVIEW_ADMIN_PASSWORD_HASH || '').trim();
  if (!username || !/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(passwordHash)) {
    return { ok: false, reason: 'INVALID_OR_MISSING_BOOTSTRAP_CONFIG' };
  }
  if (!authStore.users.has(username)) {
    authStore.users.set(username, {
      userId: 'U-PREVIEW-SYNTHETIC',
      username,
      passwordHash,
      role: 'BUILDERS_VIEWER',
      permissions: ROLES.BUILDERS_VIEWER,
      active: true,
      sessionVersion: 1,
      failedAttempts: 0,
      lockedUntil: 0,
      passwordChangedAt: new Date().toISOString()
    });
  }
  return { ok: true, userId: 'U-PREVIEW-SYNTHETIC', role: 'BUILDERS_VIEWER' };
}

export function bootstrapProductionAdmin(authStore, env = process.env) {
  if (!authStore || !authStore.users) {
    console.warn('[ALS_PROD_BOOTSTRAP]', { ok: false, reason: 'INVALID_AUTH_STORE' });
    return { ok: false, reason: 'INVALID_AUTH_STORE' };
  }
  if (env.VERCEL_ENV !== 'production') {
    console.warn('[ALS_PROD_BOOTSTRAP]', { ok: false, reason: 'NOT_PRODUCTION_ENV', vercelEnv: env.VERCEL_ENV || null });
    return { ok: false, reason: 'NOT_PRODUCTION_ENV' };
  }
  const username = String(env.ALS_PROD_ADMIN_EMAIL || '').trim().toLowerCase();
  const passwordHash = String(env.ALS_PROD_ADMIN_PASSWORD_HASH || '').trim();
  if (!username || !/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(passwordHash)) {
    console.warn('[ALS_PROD_BOOTSTRAP]', {
      ok: false,
      reason: 'INVALID_OR_MISSING_PROD_CONFIG',
      hasEmail: Boolean(username),
      hashLen: passwordHash.length,
      validHashFormat: /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(passwordHash)
    });
    return { ok: false, reason: 'INVALID_OR_MISSING_PROD_CONFIG' };
  }
  if (!authStore.users.has(username)) {
    authStore.users.set(username, {
      userId: 'U-OWNER-ADMIN',
      username,
      passwordHash,
      role: 'OWNER_ADMIN',
      permissions: ROLES.OWNER_ADMIN,
      active: true,
      sessionVersion: 1,
      failedAttempts: 0,
      lockedUntil: 0,
      passwordChangedAt: new Date().toISOString()
    });
  }
  return { ok: true, userId: 'U-OWNER-ADMIN', role: 'OWNER_ADMIN' };
}

export function bootstrapPreviewInstitutionalViewer(authStore, env = process.env) {
  if (!authStore || !authStore.users) {
    return { ok: false, reason: 'INVALID_AUTH_STORE' };
  }
  if (env.VERCEL_ENV === 'production') {
    return { ok: false, reason: 'DISABLED_IN_PRODUCTION' };
  }
  if (env.VERCEL_ENV !== 'preview' || env.ALS_PREVIEW_INSTITUTIONAL_ENABLED !== 'true') {
    return { ok: false, reason: 'PREVIEW_INSTITUTIONAL_DISABLED' };
  }
  const username = String(env.ALS_PREVIEW_INSTITUTIONAL_EMAIL || '').trim().toLowerCase();
  const passwordHash = String(env.ALS_PREVIEW_INSTITUTIONAL_PASSWORD_HASH || '').trim();
  if (!username || !/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(passwordHash)) {
    return { ok: false, reason: 'INVALID_OR_MISSING_BOOTSTRAP_CONFIG' };
  }
  if (!authStore.users.has(username)) {
    authStore.users.set(username, {
      userId: 'U-PREVIEW-INSTITUTIONAL',
      username,
      passwordHash,
      role: 'INSTITUTIONAL_VIEWER',
      permissions: ROLES.INSTITUTIONAL_VIEWER,
      active: true,
      sessionVersion: 1,
      failedAttempts: 0,
      lockedUntil: 0,
      passwordChangedAt: new Date().toISOString()
    });
  }
  return { ok: true, userId: 'U-PREVIEW-INSTITUTIONAL', role: 'INSTITUTIONAL_VIEWER' };
}

export const defaultPortalAuth = new PortalAuthStore();
bootstrapPreviewSyntheticAdmin(defaultPortalAuth);
bootstrapPreviewInstitutionalViewer(defaultPortalAuth);
bootstrapProductionAdmin(defaultPortalAuth);

export function requirePortalPermission(authStore, permission, options = { requireCsrf: false }) {
  return async (req, res) => {
    const cookieHeader = req.headers?.cookie || '';
    const match = cookieHeader.match(/avani_portal_sid=([a-f0-9]+)/);
    const sid = match ? match[1] : null;
    const check = await authStore.validateSession(sid);
    if (!check.ok) {
      res.status(check.status || 401).json({ ok: false, error: check.error });
      return null;
    }
    if (options.requireCsrf) {
      const csrf = req.headers?.['x-csrf-token'];
      if (!csrf || csrf !== check.session.csrfToken) {
        authStore.logAudit({ userId: check.session.userId, action: 'CSRF_REJECTED', module: permission });
        res.status(403).json({ ok: false, error: 'CSRF_INVALID' });
        return null;
      }
    }
    if (!check.session.permissions.includes(permission)) {
      authStore.logAudit({ userId: check.session.userId, action: 'UNAUTHORIZED_ACCESS_ATTEMPT', module: permission });
      res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      return null;
    }
    return check.session;
  };
}
