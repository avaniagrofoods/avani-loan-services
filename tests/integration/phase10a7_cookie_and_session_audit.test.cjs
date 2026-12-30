const assert = require('assert');

async function runTests() {
  const { PortalAuthStore } = await import('../../src/lib/portalAuth.js');
  let passed = 0;
  function pass(name) {
    console.log(`✅ [PASS] ${name}`);
    passed++;
  }

  const mockStore = {
    data: new Map(),
    async set(sid, val) { this.data.set(sid, val); return true; },
    async get(sid) { return this.data.get(sid) || null; },
    async del(sid) { return this.data.delete(sid); },
    async delAllForUser() { return 0; }
  };
  const store1 = new PortalAuthStore({ sessionStore: mockStore });
  store1.createUser({ username: 'owner@example.com', password: 'OwnerStrongPassword!123', role: 'OWNER_ADMIN' });

  // 1. Production cookie includes Secure, HttpOnly, SameSite=Strict, Path=/, Max-Age=28800
  const origEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const prodLogin = await store1.login('owner@example.com', 'OwnerStrongPassword!123');
  assert(prodLogin.cookie.includes('HttpOnly'));
  assert(prodLogin.cookie.includes('SameSite=Strict'));
  assert(prodLogin.cookie.includes('Path=/'));
  assert(prodLogin.cookie.includes('Max-Age=28800'));
  assert(prodLogin.cookie.includes('Secure'));
  pass('01: Production cookie enforces HttpOnly, SameSite=Strict, Path=/, Max-Age=28800, Secure');

  // 2. Development cookie omits Secure
  process.env.NODE_ENV = 'development';
  const devLogin = await store1.login('owner@example.com', 'OwnerStrongPassword!123');
  assert(!devLogin.cookie.includes('Secure'));
  pass('02: Development cookie omits Secure for local HTTP');
  process.env.NODE_ENV = origEnv;

  // 3. Multi-instance / restart: second PortalAuthStore instance does not share process-local Map
  const store2 = new PortalAuthStore();
  const check = await store2.validateSession(prodLogin.sessionId);
  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.error, 'INVALID_SESSION');
  pass('03: Process-local Map session is not shared across instances/restarts (401 INVALID_SESSION)');

  console.log(`\nALL ${passed}/${passed} PHASE 10A.7 COOKIE & SESSION AUDIT TESTS PASSED`);
}

runTests().catch(err => { console.error(err); process.exit(1); });
