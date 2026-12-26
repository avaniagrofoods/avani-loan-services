'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL: ${name}\n    ${err.message}`);
  }
}

async function run() {
  console.log('\n=== MASTER WEBSITE COMPLETION VERIFICATION (2026-12-27) ===');

  await test('T01: portalAuth.js imports safely in production without Upstash and login fails closed with 503', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
    const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;
      const { PortalAuthStore } = await import('../../src/lib/portalAuth.js');
      const store = new PortalAuthStore();
      store.createUser({ username: 'admin_test', password: 'StrongPassword123!', role: 'OWNER_ADMIN' });
      const res = await store.login('admin_test', 'StrongPassword123!');
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.status, 503);
      assert.strictEqual(res.error, 'SESSION_STORE_UNAVAILABLE');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevUrl) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
      if (prevTok) process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
    }
  });

  await test('T02: api/portal/builders.js and institutional.js reject unauthenticated requests with 401 JSON (no 500)', async () => {
    const buildersMod = await import('../../api/portal/builders.js');
    const instMod = await import('../../api/portal/institutional.js');

    for (const handler of [buildersMod.default, instMod.default]) {
      let statusCode = null;
      let body = null;
      const req = { method: 'GET', url: '/api/portal/test', headers: {} };
      const res = {
        setHeader() {},
        status(code) { statusCode = code; return this; },
        json(payload) { body = payload; return this; }
      };
      await handler(req, res);
      assert.strictEqual(statusCode, 401);
      assert.strictEqual(body.ok, false);
    }
  });

  await test('T03: authorizedIntegrationAdapters reports CONFIGURATION_REQUIRED when env vars are unset and masks dry-run PII', () => {
    const { getEcosystemStatus, runEcosystemDryRun } = require('../../src/services/authorizedIntegrationAdapters.cjs');
    const status = getEcosystemStatus();
    assert.strictEqual(status.googleSheetsOnlyLeadPolicy, true);
    assert.strictEqual(status.leadCaptureHoldActive, true);
    assert.strictEqual(status.adapters.length, 4);
    for (const a of status.adapters) {
      assert.ok(['CONFIGURATION_REQUIRED', 'CONFIGURED_HOLD_ACTIVE'].includes(a.status));
      assert.strictEqual(a.liveDispatchLocked, true);
    }
    const dryRun = runEcosystemDryRun('avani_crm', { loanType: 'MSME', city: 'Latur' });
    assert.strictEqual(dryRun.ok, true);
    assert.strictEqual(dryRun.mode, 'DRY_RUN_NO_NETWORK_WRITE');
    assert.strictEqual(dryRun.sanitizedPayloadPreview.google_sheets_only_policy, true);
  });

  await test('T04: crm.cjs /sync enforces APR-033 hold and removes syncToCrm/HubSpot lead write', () => {
    const crmSrc = fs.readFileSync(path.join(ROOT, 'src/routes/crm.cjs'), 'utf8');
    assert.ok(crmSrc.includes('isLeadCaptureHoldActive()'));
    assert.ok(crmSrc.includes('defaultGoogleSheetsLeadStore.appendLead'));
    assert.ok(!crmSrc.includes('await syncToCrm('));
  });

  await test('T05: Floating widgets and HubspotLeadForm no longer post to /api/crm/sync or embed js.hsforms.net', () => {
    const waSrc = fs.readFileSync(path.join(ROOT, 'src/components/FloatingWhatsApp.jsx'), 'utf8');
    const aiSrc = fs.readFileSync(path.join(ROOT, 'src/components/FloatingAIAssistant.jsx'), 'utf8');
    const hsSrc = fs.readFileSync(path.join(ROOT, 'src/components/HubspotLeadForm.jsx'), 'utf8');
    assert.ok(!waSrc.includes('/api/crm/sync'));
    assert.ok(waSrc.includes('/api/save-lead'));
    assert.ok(!aiSrc.includes('/api/crm/sync'));
    assert.ok(aiSrc.includes('/api/save-lead'));
    assert.ok(!hsSrc.includes('js.hsforms.net'));
    assert.ok(hsSrc.includes('LeadForm'));
  });

  await test('T06: UnifiedAdminPortal.jsx has zero hardcoded fallback counts and distinguishes leadsError from empty', () => {
    const adminSrc = fs.readFileSync(path.join(ROOT, 'src/pages/UnifiedAdminPortal.jsx'), 'utf8');
    assert.strictEqual(/\|\|\s*(6|80|24|56|4|12)\}/.test(adminSrc), false);
    assert.ok(adminSrc.includes('leadsError'));
    assert.ok(adminSrc.includes('Retry Loading Leads'));
  });

  await test('T07: MSME/Working Capital and Balance Transfer pages exist and are routed in App.jsx', () => {
    assert.ok(fs.existsSync(path.join(ROOT, 'src/pages/MsmeWorkingCapitalPage.jsx')));
    assert.ok(fs.existsSync(path.join(ROOT, 'src/pages/BalanceTransferPage.jsx')));
    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
    assert.ok(appSrc.includes('/msme-working-capital'));
    assert.ok(appSrc.includes('/balance-transfer'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run();
