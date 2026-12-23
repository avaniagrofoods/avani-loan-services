const assert = require('assert');

function mockRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}

async function runTests() {
  const { PortalAuthStore } = await import('../../src/lib/portalAuth.js');
  const { createPortalAuthHandler } = await import('../../api/portal/auth.js');
  const { createBuildersPortalHandler } = await import('../../api/portal/builders.js');
  const { createInstitutionalPortalHandler } = await import('../../api/portal/institutional.js');

  const store = new PortalAuthStore();
  store.createUser({ username: 'owner@example.com', password: 'OwnerStrongPassword!123', role: 'OWNER_ADMIN' });
  store.createUser({ username: 'builder@example.com', password: 'BuilderStrongPassword!123', role: 'BUILDERS_MANAGER' });
  store.createUser({ username: 'inst@example.com', password: 'InstStrongPassword!123', role: 'INSTITUTIONAL_MANAGER' });
  store.createUser({ username: 'bviewer@example.com', password: 'ViewerStrongPassword!123', role: 'BUILDERS_VIEWER' });
  store.createUser({ username: 'disabled@example.com', password: 'DisabledStrongPass!123', role: 'BUILDERS_VIEWER', active: false });

  const authHandler = createPortalAuthHandler(store);
  const buildersHandler = createBuildersPortalHandler(store);
  const instHandler = createInstitutionalPortalHandler(store);

  let passed = 0;
  function pass(name) {
    console.log(`✅ [PASS] ${name}`);
    passed++;
  }

  // 1. Unauthenticated direct API requests -> 401
  let r = mockRes();
  await buildersHandler({ method: 'GET', headers: {}, query: {} }, r);
  assert.strictEqual(r.statusCode, 401);
  pass('01: Unauthenticated Builders API returns 401');

  r = mockRes();
  await instHandler({ method: 'GET', headers: {}, query: {} }, r);
  assert.strictEqual(r.statusCode, 401);
  pass('02: Unauthenticated Institutional API returns 401');

  // 2. Invalid password -> 401 generic error
  r = mockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'owner@example.com', password: 'WrongPassword123!' }, headers: {} }, r);
  assert.strictEqual(r.statusCode, 401);
  assert.strictEqual(r.body.error, 'INVALID_CREDENTIALS');
  pass('03: Invalid password returns 401 generic error');

  // 3. Disabled user login -> 401
  r = mockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'disabled@example.com', password: 'DisabledStrongPass!123' }, headers: {} }, r);
  assert.strictEqual(r.statusCode, 401);
  pass('04: Disabled user login rejected with 401');

  // 4. Rate-limited login after 5 failures -> 429
  for (let i = 0; i < 4; i++) {
    await authHandler({ method: 'POST', body: { action: 'login', username: 'owner@example.com', password: 'WrongPassword123!' }, headers: {} }, mockRes());
  }
  r = mockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'owner@example.com', password: 'WrongPassword123!' }, headers: {} }, r);
  assert.strictEqual(r.statusCode, 429);
  pass('05: Rate-limited login returns 429 after 5 failures');

  // Reset attempts for owner login test
  store.loginAttempts.delete('owner@example.com');

  // 5. Login as Builders Manager + cookie attributes
  r = mockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'builder@example.com', password: 'BuilderStrongPassword!123' }, headers: {} }, r);
  assert.strictEqual(r.statusCode, 200);
  const bCookie = r.headers['Set-Cookie'];
  assert(bCookie.includes('HttpOnly') && bCookie.includes('SameSite=Strict'));
  const bCsrf = r.body.csrfToken;
  pass('06: Builders Manager login sets HttpOnly & SameSite=Strict cookie');

  // 6. Builders Manager accessing Builders -> 200; Institutional -> 403
  r = mockRes();
  await buildersHandler({ method: 'GET', headers: { cookie: bCookie }, query: {} }, r);
  assert.strictEqual(r.statusCode, 200);
  pass('07: Builders Manager can read Builders');

  r = mockRes();
  await instHandler({ method: 'GET', headers: { cookie: bCookie }, query: {} }, r);
  assert.strictEqual(r.statusCode, 403);
  pass('08: Builders Manager blocked from Institutional (403)');

  // 7. CSRF rejection on mutation without X-CSRF-Token
  r = mockRes();
  await buildersHandler({ method: 'POST', headers: { cookie: bCookie }, body: {} }, r);
  assert.strictEqual(r.statusCode, 403);
  assert.strictEqual(r.body.error, 'CSRF_INVALID');
  pass('09: Missing CSRF token rejected with 403');

  // 8. Builders Viewer blocked from mutation & export -> 403
  r = mockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'bviewer@example.com', password: 'ViewerStrongPassword!123' }, headers: {} }, r);
  const vCookie = r.headers['Set-Cookie'];
  const vCsrf = r.body.csrfToken;
  r = mockRes();
  await buildersHandler({ method: 'POST', headers: { cookie: vCookie, 'x-csrf-token': vCsrf }, body: {} }, r);
  assert.strictEqual(r.statusCode, 403);
  pass('10: Builders Viewer blocked from mutation (403)');

  r = mockRes();
  await buildersHandler({ method: 'GET', headers: { cookie: vCookie }, query: { action: 'export' } }, r);
  assert.strictEqual(r.statusCode, 403);
  pass('11: Builders Viewer blocked from export (403)');

  // 9. Owner Admin can access both modules
  r = mockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'owner@example.com', password: 'OwnerStrongPassword!123' }, headers: {} }, r);
  const oCookie = r.headers['Set-Cookie'];
  const oCsrf = r.body.csrfToken;
  r = mockRes();
  await buildersHandler({ method: 'GET', headers: { cookie: oCookie }, query: {} }, r);
  assert.strictEqual(r.statusCode, 200);
  r = mockRes();
  await instHandler({ method: 'GET', headers: { cookie: oCookie }, query: {} }, r);
  assert.strictEqual(r.statusCode, 200);
  pass('12: Owner Admin can access both Builders and Institutional');

  // 10. Password change revokes existing sessions
  r = mockRes();
  await authHandler({ method: 'POST', headers: { cookie: oCookie, 'x-csrf-token': oCsrf }, body: { action: 'change_password', newPassword: 'NewOwnerStrongPassword!456' } }, r);
  assert.strictEqual(r.statusCode, 200);
  r = mockRes();
  await buildersHandler({ method: 'GET', headers: { cookie: oCookie }, query: {} }, r);
  assert.strictEqual(r.statusCode, 401);
  pass('13: Password change revokes active sessions (401)');

  // 11. Logout revokes session
  r = mockRes();
  await authHandler({ method: 'POST', headers: { cookie: bCookie }, body: { action: 'logout' } }, r);
  assert.strictEqual(r.statusCode, 200);
  r = mockRes();
  await buildersHandler({ method: 'GET', headers: { cookie: bCookie }, query: {} }, r);
  assert.strictEqual(r.statusCode, 401);
  pass('14: Logout revokes session (401)');

  console.log(`\nALL ${passed}/${passed} PHASE 10A.4 PORTAL AUTH & RBAC TESTS PASSED`);
}

runTests().catch(err => { console.error(err); process.exit(1); });
