// tests/integration/als_forensic_builder_institutional_dashboard.test.cjs
// Forensic Data-Lineage, Reconciliation & Security Negative Tests
// Verifies Builder & Institutional DB -> API -> Dashboard contracts

const assert = require('assert');
const http = require('http');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { return this; }
  };
  return res;
}

async function run() {
  let passed = 0;
  let failed = 0;
  async function test(name, fn) {
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`❌ [FAIL] ${name}: ${err.message}`);
      failed++;
    }
  }

  const portalDb = require('../../src/models/portalDatabase.cjs');
  const { isSchool, isCollege } = require('../../src/utils/educationCategoryHelper.cjs');
  const { PortalAuthStore, ROLES } = await import('../../src/lib/portalAuth.js');
  const { createBuildersPortalHandler } = await import('../../api/portal/builders.js');
  const { createInstitutionalPortalHandler } = await import('../../api/portal/institutional.js');

  const authStore = new PortalAuthStore();
  authStore.createUser({ username: 'owner_test', password: 'OwnerTest#2026!Strong', role: 'OWNER_ADMIN' });
  authStore.createUser({ username: 'b_viewer', password: 'BuilderView#2026!Str', role: 'BUILDERS_VIEWER' });
  authStore.createUser({ username: 'i_viewer', password: 'InstView#2026!Strong', role: 'INSTITUTIONAL_MANAGER' });

  const ownerLogin = await authStore.login('owner_test', 'OwnerTest#2026!Strong', '127.0.0.1');
  const bViewerLogin = await authStore.login('b_viewer', 'BuilderView#2026!Str', '127.0.0.1');
  const iViewerLogin = await authStore.login('i_viewer', 'InstView#2026!Strong', '127.0.0.1');

  const ownerCookie = `avani_portal_sid=${ownerLogin.sessionId}`;
  const bViewerCookie = `avani_portal_sid=${bViewerLogin.sessionId}`;
  const iViewerCookie = `avani_portal_sid=${iViewerLogin.sessionId}`;

  const buildersHandler = createBuildersPortalHandler(authStore);
  const instHandler = createInstitutionalPortalHandler(authStore);

  // Independent read-only DB counts
  const rawBuilders = portalDb.getAll('builder_companies');
  const rawInsts = portalDb.getAll('education_institutions');
  const expectedSchools = rawInsts.filter(isSchool).length;
  const expectedColleges = rawInsts.filter(isCollege).length;

  await test('01: Unauthenticated GET /api/portal/builders returns 401', async () => {
    const res = createMockRes();
    await buildersHandler({ method: 'GET', headers: {}, query: {} }, res);
    assert.strictEqual(res.statusCode, 401);
  });

  await test('02: Institutional Viewer blocked from Builders API (403)', async () => {
    const res = createMockRes();
    await buildersHandler({ method: 'GET', headers: { cookie: iViewerCookie }, query: {} }, res);
    assert.strictEqual(res.statusCode, 403);
  });

  await test('03: Builders API returns live DB records and exact reconciled metrics', async () => {
    const res = createMockRes();
    await buildersHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { page: '1', limit: '20' } }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.metrics.totalBuilders, rawBuilders.length);
    assert.strictEqual(res.body.metrics.activeBuilders + res.body.metrics.inactiveBuilders, rawBuilders.length);
    assert.strictEqual(res.body.records.length, Math.min(20, rawBuilders.length));
    assert.ok(res.body.lastRefreshedAt);
    assert.strictEqual(res.body.atlasConnected, Boolean(portalDb.isMongoConnected));
    assert.strictEqual(res.body.storageEngine, portalDb.isMongoConnected ? 'mongodb_atlas' : 'local_json_fallback');
    assert.strictEqual(res.body.dataSource, portalDb.isMongoConnected ? 'portal_builder_companies' : 'local_json:builder_companies');
  });

  await test('04: Builders API rejects malicious sortBy with 400 INVALID_SORT_FIELD', async () => {
    const res = createMockRes();
    await buildersHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { sortBy: '__proto__; DROP TABLE' } }, res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.error, 'INVALID_SORT_FIELD');
  });

  await test('05: Builders API returns 404 RECORD_NOT_FOUND for missing id', async () => {
    const res = createMockRes();
    await buildersHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { id: 'BLD-DOES-NOT-EXIST' } }, res);
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(res.body.error, 'RECORD_NOT_FOUND');
  });

  await test('06: Builders API returns 503 DATABASE_UNAVAILABLE when DB fails', async () => {
    const failingHandler = createBuildersPortalHandler(authStore, { getDb: () => { throw new Error('DB_DOWN'); } });
    const res = createMockRes();
    await failingHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: {} }, res);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.error, 'DATABASE_UNAVAILABLE');
  });

  await test('07: Unauthenticated GET /api/portal/institutional returns 401', async () => {
    const res = createMockRes();
    await instHandler({ method: 'GET', headers: {}, query: {} }, res);
    assert.strictEqual(res.statusCode, 401);
  });

  await test('08: Builders Viewer blocked from Institutional API (403)', async () => {
    const res = createMockRes();
    await instHandler({ method: 'GET', headers: { cookie: bViewerCookie }, query: {} }, res);
    assert.strictEqual(res.statusCode, 403);
  });

  await test('09: Institutional API returns live DB records and reconciled Schools + Colleges metrics', async () => {
    const res = createMockRes();
    await instHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { page: '1', limit: '20' } }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.metrics.totalInstitutions, rawInsts.length);
    assert.strictEqual(res.body.metrics.totalSchools, expectedSchools);
    assert.strictEqual(res.body.metrics.totalColleges, expectedColleges);
    assert.strictEqual(res.body.metrics.totalSchools + res.body.metrics.totalColleges, res.body.metrics.totalInstitutions);
    assert.strictEqual(res.body.records.length, Math.min(20, rawInsts.length));
    assert.strictEqual(res.body.atlasConnected, Boolean(portalDb.isMongoConnected));
    assert.strictEqual(res.body.storageEngine, portalDb.isMongoConnected ? 'mongodb_atlas' : 'local_json_fallback');
    assert.strictEqual(res.body.dataSource, portalDb.isMongoConnected ? 'portal_education_institutions' : 'local_json:education_institutions');
  });

  await test('10: Institutional API type=school and type=college filters reconcile with metrics', async () => {
    const sRes = createMockRes();
    await instHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { type: 'school', limit: '100' } }, sRes);
    assert.strictEqual(sRes.statusCode, 200);
    assert.strictEqual(sRes.body.pagination.total, expectedSchools);
    assert.ok(sRes.body.records.every((r) => r.institution_type === 'School'));

    const cRes = createMockRes();
    await instHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { type: 'college', limit: '100' } }, cRes);
    assert.strictEqual(cRes.statusCode, 200);
    assert.strictEqual(cRes.body.pagination.total, expectedColleges);
    assert.ok(cRes.body.records.every((r) => r.institution_type === 'College'));
  });

  await test('11: Institutional API rejects invalid sortBy (400) and missing id (404)', async () => {
    const sRes = createMockRes();
    await instHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { sortBy: 'constructor' } }, sRes);
    assert.strictEqual(sRes.statusCode, 400);

    const nRes = createMockRes();
    await instHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: { id: 'EDU-MISSING-999' } }, nRes);
    assert.strictEqual(nRes.statusCode, 404);
  });

  await test('12: Institutional API returns 503 DATABASE_UNAVAILABLE when DB fails', async () => {
    const failingHandler = createInstitutionalPortalHandler(authStore, { getDb: () => { throw new Error('DB_DOWN'); } });
    const res = createMockRes();
    await failingHandler({ method: 'GET', headers: { cookie: ownerCookie }, query: {} }, res);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.body.error, 'DATABASE_UNAVAILABLE');
  });

  await test('13: Unknown API route returns 404 JSON (not SPA HTML)', async () => {
    const app = require('../../src/server.cjs');
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address();
      const { status, contentType, body } = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/api/nonexistent-forensic-check`, (r) => {
          let data = '';
          r.on('data', (c) => { data += c; });
          r.on('end', () => resolve({ status: r.statusCode, contentType: r.headers['content-type'] || '', body: data }));
        }).on('error', reject);
      });
      assert.strictEqual(status, 404);
      assert.ok(contentType.includes('application/json'));
      const parsed = JSON.parse(body);
      assert.strictEqual(parsed.success, false);
    } finally {
      await app.stopServer(server);
    }
  });

  console.log(`\nFORENSIC DASHBOARD SUITE: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
