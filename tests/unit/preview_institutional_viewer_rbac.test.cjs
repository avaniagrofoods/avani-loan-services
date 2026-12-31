const test = require('node:test');
const assert = require('node:assert/strict');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

function createMemorySessionStore() {
  const map = new Map();
  const userIndex = new Map();
  return {
    async set(sid, data) {
      map.set(sid, JSON.stringify(data));
      if (data?.userId) {
        if (!userIndex.has(data.userId)) userIndex.set(data.userId, new Set());
        userIndex.get(data.userId).add(sid);
      }
      return true;
    },
    async get(sid) {
      const raw = map.get(sid);
      return raw ? JSON.parse(raw) : null;
    },
    async del(sid) {
      return map.delete(sid);
    },
    async delAllForUser(userId) {
      const sids = userIndex.get(userId);
      if (!sids) return 0;
      let count = 0;
      for (const sid of sids) {
        if (map.delete(sid)) count++;
      }
      userIndex.delete(userId);
      return count;
    }
  };
}

test('Preview INSTITUTIONAL_VIEWER RBAC, env gating, and CSRF enforcement', async () => {
  const {
    PortalAuthStore,
    ROLES,
    PERMISSIONS,
    hashPassword,
    bootstrapPreviewInstitutionalViewer
  } = await import('../../src/lib/portalAuth.js');
  const { createPortalAuthHandler } = await import('../../api/portal/auth.js');
  const { createInstitutionalPortalHandler } = await import('../../api/portal/institutional.js');
  const { createBuildersPortalHandler } = await import('../../api/portal/builders.js');

  const sampleInstitutions = [
    {
      institution_id: 'INST-1',
      institution_name: 'Alpha Group',
      institution_category: 'Multi-Institution Group',
      city: 'Pune',
      state: 'Maharashtra',
      verification_status: 'Verified',
      lead_priority_tier: 'A+',
      leadership_governance: {
        primary_decision_maker_name: 'Shri Test Trustee',
        primary_decision_maker_designation: 'Managing Trustee',
        professional_mobile: '+91 00000 00000'
      }
    },
    { institution_id: 'INST-2', institution_name: 'Beta School', institution_category: 'School', city: 'Mumbai', state: 'Maharashtra', verification_status: 'Verified', lead_priority_tier: 'A' },
    { institution_id: 'INST-3', institution_name: 'Gamma College', institution_category: 'College', city: 'Nagpur', state: 'Maharashtra', verification_status: 'Unverified_Pending', lead_priority_tier: 'A' }
  ];
  const sampleBuilders = [
    { builder_id: 'BLD-1', company_name: 'Delta Builders', city: 'Pune', state: 'Maharashtra', verification_status: 'Verified', outreach_readiness: 'APPROVED FOR IMMEDIATE OUTREACH' }
  ];
  const mockDb = {
    isMongoConnected: false,
    getAll(table) {
      if (table === 'education_institutions') return sampleInstitutions;
      if (table === 'builder_companies') return sampleBuilders;
      return [];
    }
  };

  // 1. Env gating checks
  const storeProd = new PortalAuthStore({ sessionStore: createMemorySessionStore() });
  const validHash = hashPassword('SyntheticTest!2026');
  assert.equal(
    bootstrapPreviewInstitutionalViewer(storeProd, {
      VERCEL_ENV: 'production',
      ALS_PREVIEW_INSTITUTIONAL_ENABLED: 'true',
      ALS_PREVIEW_INSTITUTIONAL_EMAIL: 'inst@als-synthetic.invalid',
      ALS_PREVIEW_INSTITUTIONAL_PASSWORD_HASH: validHash
    }).reason,
    'DISABLED_IN_PRODUCTION'
  );
  assert.equal(
    bootstrapPreviewInstitutionalViewer(storeProd, { VERCEL_ENV: 'preview' }).reason,
    'PREVIEW_INSTITUTIONAL_DISABLED'
  );
  assert.equal(
    bootstrapPreviewInstitutionalViewer(storeProd, {
      VERCEL_ENV: 'preview',
      ALS_PREVIEW_INSTITUTIONAL_ENABLED: 'true',
      ALS_PREVIEW_INSTITUTIONAL_EMAIL: 'inst@als-synthetic.invalid',
      ALS_PREVIEW_INSTITUTIONAL_PASSWORD_HASH: 'bad-hash'
    }).reason,
    'INVALID_OR_MISSING_BOOTSTRAP_CONFIG'
  );

  // 2. Successful preview bootstrap & BUILDERS_VIEWER unchanged
  assert.deepEqual(ROLES.BUILDERS_VIEWER, [PERMISSIONS.BUILDERS_READ]);
  assert.deepEqual(ROLES.INSTITUTIONAL_VIEWER, [PERMISSIONS.INSTITUTIONAL_READ]);

  const store = new PortalAuthStore({ sessionStore: createMemorySessionStore() });
  const boot = bootstrapPreviewInstitutionalViewer(store, {
    VERCEL_ENV: 'preview',
    ALS_PREVIEW_INSTITUTIONAL_ENABLED: 'true',
    ALS_PREVIEW_INSTITUTIONAL_EMAIL: 'inst@als-synthetic.invalid',
    ALS_PREVIEW_INSTITUTIONAL_PASSWORD_HASH: validHash
  });
  assert.equal(boot.ok, true);
  assert.equal(boot.role, 'INSTITUTIONAL_VIEWER');

  store.createUser({ username: 'bld@als-synthetic.invalid', password: 'BuilderViewer!2026', role: 'BUILDERS_VIEWER' });

  const authHandler = createPortalAuthHandler(store);
  const instHandler = createInstitutionalPortalHandler(store, { getDb: () => mockDb });
  const bldHandler = createBuildersPortalHandler(store, { getDb: () => mockDb });

  // Login as INSTITUTIONAL_VIEWER
  const loginRes = createMockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'inst@als-synthetic.invalid', password: 'SyntheticTest!2026' } }, loginRes);
  assert.equal(loginRes.statusCode, 200);
  const sidMatch = String(loginRes.headers['set-cookie']).match(/avani_portal_sid=([a-f0-9]+)/);
  assert.ok(sidMatch);
  const instCookie = `avani_portal_sid=${sidMatch[1]}`;
  const instCsrf = loginRes.body.csrfToken;

  // Institutional GET succeeds, detail succeeds, export/POST/PUT/DELETE and Builders GET return 403
  const listRes = createMockRes();
  await instHandler({ method: 'GET', headers: { cookie: instCookie }, query: {} }, listRes);
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.body.pagination.total, 3);
  const inst1List = listRes.body.records.find((r) => r.institution_id === 'INST-1');
  assert.equal(typeof inst1List.contact_person, 'string');
  assert.equal(inst1List.contact_person, 'Shri Test Trustee (Managing Trustee)');

  const detailRes = createMockRes();
  await instHandler({ method: 'GET', headers: { cookie: instCookie }, query: { id: 'INST-1' } }, detailRes);
  assert.equal(detailRes.statusCode, 200);
  assert.equal(detailRes.body.record.institution_id, 'INST-1');
  assert.equal(typeof detailRes.body.record.contact_person, 'string');
  assert.equal(detailRes.body.record.contact_person, 'Shri Test Trustee (Managing Trustee)');

  const exportRes = createMockRes();
  await instHandler({ method: 'GET', headers: { cookie: instCookie }, query: { action: 'export' } }, exportRes);
  assert.equal(exportRes.statusCode, 403);

  for (const method of ['POST', 'PUT', 'DELETE']) {
    const mutRes = createMockRes();
    await instHandler({ method, headers: { cookie: instCookie, 'x-csrf-token': instCsrf }, body: {} }, mutRes);
    assert.equal(mutRes.statusCode, 403);
  }

  const crossBldRes = createMockRes();
  await bldHandler({ method: 'GET', headers: { cookie: instCookie }, query: {} }, crossBldRes);
  assert.equal(crossBldRes.statusCode, 403);

  // BUILDERS_VIEWER remains permitted on Builders and blocked on Institutional
  const bldLoginRes = createMockRes();
  await authHandler({ method: 'POST', body: { action: 'login', username: 'bld@als-synthetic.invalid', password: 'BuilderViewer!2026' } }, bldLoginRes);
  assert.equal(bldLoginRes.statusCode, 200);
  const bldCookie = `avani_portal_sid=${String(bldLoginRes.headers['set-cookie']).match(/avani_portal_sid=([a-f0-9]+)/)[1]}`;

  const bldOk = createMockRes();
  await bldHandler({ method: 'GET', headers: { cookie: bldCookie }, query: {} }, bldOk);
  assert.equal(bldOk.statusCode, 200);

  const bldBlockedInst = createMockRes();
  await instHandler({ method: 'GET', headers: { cookie: bldCookie }, query: {} }, bldBlockedInst);
  assert.equal(bldBlockedInst.statusCode, 403);

  // CSRF enforcement on change_password & session revocation
  const unauthPw = createMockRes();
  await authHandler({ method: 'POST', body: { action: 'change_password', newPassword: 'NewStrongPassword!2026' } }, unauthPw);
  assert.equal(unauthPw.statusCode, 401);

  const missingCsrf = createMockRes();
  await authHandler({ method: 'POST', headers: { cookie: instCookie }, body: { action: 'change_password', newPassword: 'NewStrongPassword!2026' } }, missingCsrf);
  assert.equal(missingCsrf.statusCode, 403);
  assert.equal(missingCsrf.body.error, 'CSRF_INVALID');

  const badCsrf = createMockRes();
  await authHandler({ method: 'POST', headers: { cookie: instCookie, 'x-csrf-token': 'wrong' }, body: { action: 'change_password', newPassword: 'NewStrongPassword!2026' } }, badCsrf);
  assert.equal(badCsrf.statusCode, 403);

  const goodCsrf = createMockRes();
  await authHandler({ method: 'POST', headers: { cookie: instCookie, 'x-csrf-token': instCsrf }, body: { action: 'change_password', newPassword: 'NewStrongPassword!2026' } }, goodCsrf);
  assert.equal(goodCsrf.statusCode, 200);

  const revokedAfterChange = createMockRes();
  await instHandler({ method: 'GET', headers: { cookie: instCookie }, query: {} }, revokedAfterChange);
  assert.equal(revokedAfterChange.statusCode, 401);
});
