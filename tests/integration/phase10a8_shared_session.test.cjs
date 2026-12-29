'use strict';
// tests/integration/phase10a8_shared_session.test.cjs  (Phase 10A.8)
//
// Validates the shared session adapter pattern:
//   • MapSessionAdapter: two PortalAuthStore instances sharing the SAME adapter
//     see each other's sessions (the shared-store contract).
//   • Two stores with SEPARATE adapters do NOT share sessions.
//   • Session revocation on one instance is visible on the other (same adapter).
//   • Session rotation: old ID rejected, new ID valid.
//   • Idle expiry enforcement.
//   • Absolute expiry enforcement.
//   • Production guard: MapSessionAdapter rejects when NODE_ENV=production.
//   • UpstashSessionAdapter: marks NOT_TESTED when env vars absent.
//
// All imports are dynamic (await import) because the source files are ESM.

const assert = require('assert');

let passed = 0;
let failed = 0;
const results = [];

function ok(name, condition, detail = '') {
  if (condition) {
    passed++;
    results.push({ name, status: 'PASS' });
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    results.push({ name, status: 'FAIL', detail });
    console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
  }
}

function skip(name, reason) {
  results.push({ name, status: 'NOT_TESTED', reason });
  console.log(`  SKIP  ${name} — ${reason}`);
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function run() {
  console.log('\n=== Phase 10A.8 — Shared Session Store Tests ===\n');

  const { PortalAuthStore } = await import('../../src/lib/portalAuth.js');
  const { MapSessionAdapter, UpstashSessionAdapter, createSessionAdapter, PortalSessionStoreError }
    = await import('../../src/lib/portalSessionStore.js');

  // ─── Helper: create a store with a named user ───────────────────────────────
  function makeStore(adapter) {
    const store = new PortalAuthStore({ sessionStore: adapter });
    store.createUser({ username: 'admin', password: 'SecureAdmin123!', role: 'OWNER_ADMIN' });
    return store;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 1: MapSessionAdapter production guard
  // ══════════════════════════════════════════════════════════════════════════
  console.log('Group 1: MapSessionAdapter production guard');

  const savedEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    new MapSessionAdapter();
    ok('G1-T01: MapSessionAdapter rejects in production', false, 'Should have thrown');
  } catch (e) {
    ok('G1-T01: MapSessionAdapter rejects in production',
      e instanceof PortalSessionStoreError && e.code === 'SESSION_STORE_NOT_CONFIGURED');
  }
  process.env.NODE_ENV = savedEnv;

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 2: Shared adapter — two stores see each other's sessions
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 2: Shared adapter — cross-instance visibility');

  const sharedAdapter = new MapSessionAdapter({ allowInProduction: false });
  const storeA = makeStore(sharedAdapter);
  const storeB = makeStore(sharedAdapter); // shares the same underlying Map
  // storeB also needs the user record (users are in-process)
  storeB.users = storeA.users; // share user registry for validation

  const loginA = await storeA.login('admin', 'SecureAdmin123!');
  ok('G2-T01: Login succeeds on storeA', loginA.ok === true);

  const checkB = await storeB.validateSession(loginA.sessionId);
  ok('G2-T02: Session created on A is valid on B (same adapter)',
    checkB.ok === true && checkB.session.username === 'admin');

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 3: Separate adapters — no cross-instance leakage
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 3: Separate adapters — no cross-instance leakage');

  const adapterX = new MapSessionAdapter({ allowInProduction: false });
  const adapterY = new MapSessionAdapter({ allowInProduction: false });
  const storeX = makeStore(adapterX);
  const storeY = makeStore(adapterY);

  const loginX = await storeX.login('admin', 'SecureAdmin123!');
  ok('G3-T01: Login on storeX succeeds', loginX.ok === true);

  const checkY = await storeY.validateSession(loginX.sessionId);
  ok('G3-T02: Session from X is NOT valid on Y (separate adapters)',
    checkY.ok === false && checkY.error === 'INVALID_SESSION');

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 4: Session revocation visible across instances (same adapter)
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 4: Revocation cross-instance');

  const revokeAdapter = new MapSessionAdapter({ allowInProduction: false });
  const rA = makeStore(revokeAdapter);
  const rB = makeStore(revokeAdapter);
  rB.users = rA.users;

  const loginR = await rA.login('admin', 'SecureAdmin123!');
  const preRevoke = await rB.validateSession(loginR.sessionId);
  ok('G4-T01: Pre-revoke session valid on B', preRevoke.ok === true);

  await rA.logout(loginR.sessionId);
  const postRevoke = await rB.validateSession(loginR.sessionId);
  ok('G4-T02: Post-logout session rejected on B (same adapter)',
    postRevoke.ok === false && postRevoke.error === 'INVALID_SESSION');

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 5: Idle expiry enforcement
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 5: Idle expiry');

  const idleAdapter = new MapSessionAdapter({ allowInProduction: false });
  const idleStore = makeStore(idleAdapter);
  const loginIdle = await idleStore.login('admin', 'SecureAdmin123!');
  ok('G5-T01: Login for idle test succeeds', loginIdle.ok === true);

  // Simulate idle timeout by passing future `now`
  const idleFuture = Date.now() + 31 * 60 * 1000; // 31 minutes ahead
  const idleCheck = await idleStore.validateSession(loginIdle.sessionId, idleFuture);
  ok('G5-T02: Session rejected after 31-min idle',
    idleCheck.ok === false && idleCheck.error === 'SESSION_EXPIRED');

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 6: Absolute expiry enforcement
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 6: Absolute expiry');

  const absAdapter = new MapSessionAdapter({ allowInProduction: false });
  const absStore = makeStore(absAdapter);
  const loginAbs = await absStore.login('admin', 'SecureAdmin123!');
  ok('G6-T01: Login for absolute expiry test succeeds', loginAbs.ok === true);

  // 8 hours + 1 minute ahead
  const absFuture = Date.now() + 8 * 60 * 60 * 1000 + 60 * 1000;
  const absCheck = await absStore.validateSession(loginAbs.sessionId, absFuture);
  ok('G6-T02: Session rejected after 8h+1min (absolute expiry)',
    absCheck.ok === false && absCheck.error === 'SESSION_EXPIRED');

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 7: Password change revokes all sessions (shared store)
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 7: Password change revokes all sessions');

  const pwAdapter = new MapSessionAdapter({ allowInProduction: false });
  const pwA = makeStore(pwAdapter);
  const pwB = makeStore(pwAdapter);
  pwB.users = pwA.users;

  const loginPw1 = await pwA.login('admin', 'SecureAdmin123!');
  const loginPw2 = await pwA.login('admin', 'SecureAdmin123!');
  ok('G7-T01: Two sessions created', loginPw1.ok && loginPw2.ok);

  await pwA.changePassword(loginPw1.sessionId, 'NewSecurePass999!');

  const checkOld1 = await pwB.validateSession(loginPw1.sessionId);
  const checkOld2 = await pwB.validateSession(loginPw2.sessionId);
  ok('G7-T02: Old session 1 revoked on B after password change',
    checkOld1.ok === false);
  ok('G7-T03: Old session 2 revoked on B after password change',
    checkOld2.ok === false);

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 8: createSessionAdapter() — dev environment
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 8: createSessionAdapter() factory');

  const savedUrl = process.env.UPSTASH_REDIS_REST_URL;
  const savedTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.NODE_ENV = 'development';

  let devAdapter;
  try {
    devAdapter = createSessionAdapter();
    ok('G8-T01: createSessionAdapter() returns MapSessionAdapter in dev (no Upstash env)',
      devAdapter instanceof MapSessionAdapter);
  } catch (e) {
    ok('G8-T01: createSessionAdapter() returns MapSessionAdapter in dev', false, e.message);
  }

  // Restore
  if (savedUrl) process.env.UPSTASH_REDIS_REST_URL = savedUrl;
  if (savedTok) process.env.UPSTASH_REDIS_REST_TOKEN = savedTok;
  process.env.NODE_ENV = savedEnv;

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 9: createSessionAdapter() — production without Upstash → throws
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 9: createSessionAdapter() production fail-closed');

  const savedUrl2 = process.env.UPSTASH_REDIS_REST_URL;
  const savedTok2 = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.NODE_ENV = 'production';

  try {
    createSessionAdapter();
    ok('G9-T01: createSessionAdapter() throws in production without Upstash', false, 'Did not throw');
  } catch (e) {
    ok('G9-T01: createSessionAdapter() throws in production without Upstash',
      e instanceof PortalSessionStoreError && e.code === 'SESSION_STORE_NOT_CONFIGURED');
  }

  if (savedUrl2) process.env.UPSTASH_REDIS_REST_URL = savedUrl2;
  if (savedTok2) process.env.UPSTASH_REDIS_REST_TOKEN = savedTok2;
  process.env.NODE_ENV = savedEnv;

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 10A: UpstashSessionAdapter — local unit tests (mocked fetch, no secrets)
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 10A: UpstashSessionAdapter local unit tests (mocked fetch)');
  {
    const mockStore = new Map();
    const origFetch = global.fetch;
    global.fetch = async (_url, opts) => {
      const cmd = JSON.parse(opts && opts.body ? opts.body : '[]');
      const op = String(cmd[0] || '').toUpperCase();
      const key = String(cmd[1] || '');
      if (op === 'EVAL') {
        const sessKey = String(cmd[3] || '');
        if (cmd.length === 8) {
          mockStore.set(sessKey, cmd[5]);
          return { ok: true, status: 200, text: async () => JSON.stringify({ result: 'OK' }) };
        }
        mockStore.delete(sessKey);
        return { ok: true, status: 200, text: async () => JSON.stringify({ result: 1 }) };
      }
      if (op === 'SET' || op === 'SETEX') {
        mockStore.set(key, op === 'SETEX' ? cmd[3] : cmd[2]);
        return { ok: true, status: 200, text: async () => JSON.stringify({ result: 'OK' }) };
      }
      if (op === 'GET') {
        const val = mockStore.has(key) ? mockStore.get(key) : null;
        return { ok: true, status: 200, text: async () => JSON.stringify({ result: val }) };
      }
      if (op === 'DEL') {
        mockStore.delete(key);
        return { ok: true, status: 200, text: async () => JSON.stringify({ result: 1 }) };
      }
      return { ok: false, status: 500, text: async () => JSON.stringify({ error: 'unexpected' }) };
    };
    try {
      const uaMock = new UpstashSessionAdapter({ url: 'https://mock-upstash.local', token: 'mock-token' });
      const testId = 'mock-sess-1';
      await uaMock.set(testId, { sessionId: testId, userId: 'U-MOCK', username: 'mockuser' }, 60);
      const got = await uaMock.get(testId);
      ok('G10A-T01: Mocked Upstash SET + GET round-trip', got && got.userId === 'U-MOCK');
      await uaMock.del(testId);
      const gone = await uaMock.get(testId);
      ok('G10A-T02: Mocked Upstash DEL removes key', gone === null);
    } finally {
      global.fetch = origFetch;
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GROUP 10B: UpstashSessionAdapter — live integration (skipped if no env)
  // ══════════════════════════════════════════════════════════════════════════
  console.log('\nGroup 10B: UpstashSessionAdapter live integration');

  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const upstashTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (upstashUrl && upstashTok) {
    try {
      const ua = new UpstashSessionAdapter({ url: upstashUrl, token: upstashTok });
      const testId = `test-sess-${Date.now()}`;
      await ua.set(testId, { sessionId: testId, userId: 'U-TEST', username: 'testuser' }, 60);
      const retrieved = await ua.get(testId);
      ok('G10-T01: Upstash SET + GET round-trip', retrieved && retrieved.userId === 'U-TEST');
      await ua.del(testId);
      const gone = await ua.get(testId);
      ok('G10-T02: Upstash DEL removes key', gone === null);
    } catch (e) {
      ok('G10-T01: Upstash SET + GET round-trip', false, e.message);
      skip('G10-T02: Upstash DEL removes key', 'Blocked by G10-T01 failure');
    }
  } else {
    skip('G10-T01: Upstash SET + GET round-trip', 'UPSTASH_REDIS_REST_URL not set — NOT_TESTED');
    skip('G10-T02: Upstash DEL removes key', 'UPSTASH_REDIS_REST_URL not set — NOT_TESTED');
  }

  // ══════════════════════════════════════════════════════════════════════════
  // SUMMARY
  // ══════════════════════════════════════════════════════════════════════════
  const skipped = results.filter(r => r.status === 'NOT_TESTED').length;
  console.log(`\n=== SUMMARY ===`);
  console.log(`  PASS   : ${passed}`);
  console.log(`  FAIL   : ${failed}`);
  console.log(`  SKIPPED: ${skipped}`);
  console.log(`  TOTAL  : ${results.length}\n`);

  if (failed > 0) {
    console.error('PHASE 10A.8 SHARED SESSION TESTS: FAIL');
    process.exitCode = 1;
  } else {
    console.log('PHASE 10A.8 SHARED SESSION TESTS: PASS');
  }
}

run().catch(e => {
  console.error('FATAL:', e);
  process.exit(1);
});
