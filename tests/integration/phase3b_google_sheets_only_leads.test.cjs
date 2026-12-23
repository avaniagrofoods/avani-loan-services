// tests/integration/phase3b_google_sheets_only_leads.test.cjs
// Phase 3B — Google Sheets-Only Lead Collection Comprehensive Test Suite
// Covers all 15 mandatory scenarios using isolated mocks (zero live writes, zero PII).

'use strict';

const assert = require('assert');
const http = require('http');
const express = require('express');
const {
  SHEET_COLUMNS,
  sanitizeSheetCell,
  parseRowFromUpdatedRange,
  createGoogleSheetsLeadStore
} = require('../../src/lib/googleSheetsLeadStore.cjs');

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(d) { this.body = d; return this; }
  };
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

  const capturedLogs = [];
  const writtenRows = [];
  const mockClient = {
    configured: true,
    async appendRow(values) {
      writtenRows.push(values);
      return { ok: true, rowNumber: writtenRows.length + 1 };
    }
  };
  const store = createGoogleSheetsLeadStore({
    getClient: () => mockClient,
    logger: (entry) => capturedLogs.push(entry)
  });

  const validLead = {
    name: 'Synthetic Test Applicant',
    phone: '9822011223',
    email: 'synthetic@example.com',
    city: 'Latur',
    state: 'Maharashtra',
    loanType: 'Home Loan',
    amount: '2500000',
    consent: true,
    idempotencyKey: 'TEST-KEY-PHASE3B-0001'
  };

  await test('01: Valid synthetic enquiry writes strictly to Google Sheets with verified rowNumber', async () => {
    const res = await store.appendLead(validLead, { category: 'HOME_LOAN' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.persisted, true);
    assert.strictEqual(res.duplicate, false);
    assert.strictEqual(res.destination, 'GOOGLE_SHEETS');
    assert.strictEqual(res.rowNumber, 2);
    assert.strictEqual(writtenRows[0].length, SHEET_COLUMNS.length);
  });

  await test('02: Logs contain ZERO PII (no name, phone, email, or amount)', async () => {
    const serialized = JSON.stringify(capturedLogs);
    assert(!serialized.includes('Synthetic Test Applicant'));
    assert(!serialized.includes('9822011223'));
    assert(!serialized.includes('synthetic@example.com'));
    assert(!serialized.includes('2500000'));
  });

  await test('03: Missing required fields returns 400 VALIDATION_FAILED', async () => {
    const res = await store.appendLead({ consent: true });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.error, 'VALIDATION_FAILED');
  });

  await test('04: Invalid phone number returns 400 VALIDATION_FAILED', async () => {
    const res = await store.appendLead({ ...validLead, phone: '12345', idempotencyKey: 'TEST-KEY-BAD-PHONE-01' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 400);
  });

  await test('05: Invalid email returns 400 VALIDATION_FAILED', async () => {
    const res = await store.appendLead({ ...validLead, email: 'not-an-email', idempotencyKey: 'TEST-KEY-BAD-EMAIL-01' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 400);
  });

  await test('06: Oversized input returns 400 VALIDATION_FAILED', async () => {
    const res = await store.appendLead({ ...validLead, notes: 'A'.repeat(600), idempotencyKey: 'TEST-KEY-OVERSIZE-01' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 400);
  });

  await test('07: Formula-injection cell sanitization neutralizes = + - @ prefixes', async () => {
    assert.strictEqual(sanitizeSheetCell('=HYPERLINK("http://evil")'), '\'=HYPERLINK("http://evil")');
    assert.strictEqual(sanitizeSheetCell('+1+1'), '\'+1+1');
    assert.strictEqual(sanitizeSheetCell('-cmd'), '\'-cmd');
    assert.strictEqual(sanitizeSheetCell('@SUM(A1)'), '\'@SUM(A1)');
    const rejected = await store.appendLead(
      { ...validLead, name: '=CMD|calc', idempotencyKey: 'TEST-KEY-FORMULA-01' },
      { rejectFormulaInjection: true }
    );
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.status, 400);
  });

  await test('08: Duplicate submission with same idempotencyKey is absorbed without second write', async () => {
    const before = writtenRows.length;
    const dup = await store.appendLead(validLead, { category: 'HOME_LOAN' });
    assert.strictEqual(dup.ok, true);
    assert.strictEqual(dup.duplicate, true);
    assert.strictEqual(dup.status, 200);
    assert.strictEqual(dup.rowNumber, 2);
    assert.strictEqual(writtenRows.length, before);
  });

  await test('09: Idempotency key reused with different payload returns 409', async () => {
    const mismatch = await store.appendLead({ ...validLead, amount: '9999999' }, { category: 'HOME_LOAN' });
    assert.strictEqual(mismatch.ok, false);
    assert.strictEqual(mismatch.status, 409);
    assert.strictEqual(mismatch.error, 'IDEMPOTENCY_PAYLOAD_MISMATCH');
  });

  await test('10: Missing DPDP consent returns 403 CONSENT_REQUIRED', async () => {
    const res = await store.appendLead({ ...validLead, consent: false, idempotencyKey: 'TEST-KEY-NOCONSENT-1' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.error, 'CONSENT_REQUIRED');
  });

  await test('11: Google Sheets authorization failure returns 503 GOOGLE_SHEETS_AUTH_FAILED', async () => {
    const authFailStore = createGoogleSheetsLeadStore({
      getClient: () => ({
        configured: true,
        async appendRow() {
          const e = new Error('invalid_grant');
          e.status = 401;
          throw e;
        }
      })
    });
    const res = await authFailStore.appendLead({ ...validLead, idempotencyKey: 'TEST-KEY-AUTHFAIL-01' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.persisted, false);
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.error, 'GOOGLE_SHEETS_AUTH_FAILED');
  });

  await test('12: Google Sheets timeout returns 503 GOOGLE_SHEETS_TIMEOUT', async () => {
    const timeoutStore = createGoogleSheetsLeadStore({
      getClient: () => ({
        configured: true,
        async appendRow() {
          const e = new Error('Request timed out');
          e.code = 'ETIMEDOUT';
          throw e;
        }
      })
    });
    const res = await timeoutStore.appendLead({ ...validLead, idempotencyKey: 'TEST-KEY-TIMEOUT-001' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.persisted, false);
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.error, 'GOOGLE_SHEETS_TIMEOUT');
  });

  await test('13: Google Sheets unavailable / unconfigured returns 503 with zero fallback', async () => {
    const unconfStore = createGoogleSheetsLeadStore({ getClient: () => null });
    const res = await unconfStore.appendLead({ ...validLead, idempotencyKey: 'TEST-KEY-UNCONF-0001' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.persisted, false);
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.error, 'GOOGLE_SHEETS_NOT_CONFIGURED');
  });

  await test('14: parseRowFromUpdatedRange parses valid ranges and rejects invalid ones', async () => {
    assert.strictEqual(parseRowFromUpdatedRange('Leads!A42:AA42'), 42);
    assert.strictEqual(parseRowFromUpdatedRange('Sheet1!A7'), 7);
    assert.strictEqual(parseRowFromUpdatedRange('invalid'), null);
  });

  await test('15: Unauthenticated GET /api/lead/all returns 401; APR-033 hold returns 503 on builder/inst/lead endpoints', async () => {
    delete process.env.LEAD_CAPTURE_HOLD;
    const { createSaveBuilderLeadHandler } = await import('../../api/save-builder-lead.js');
    const { createSaveInstitutionalLeadHandler } = await import('../../api/save-institutional-lead.js');
    const bRes = makeRes();
    await createSaveBuilderLeadHandler(store)({ method: 'POST', body: validLead, headers: {} }, bRes);
    assert.strictEqual(bRes.statusCode, 503);
    assert.strictEqual(bRes.body.error, 'LEAD_CAPTURE_HOLD');

    const iRes = makeRes();
    await createSaveInstitutionalLeadHandler(store)({ method: 'POST', body: validLead, headers: {} }, iRes);
    assert.strictEqual(iRes.statusCode, 503);
    assert.strictEqual(iRes.body.error, 'LEAD_CAPTURE_HOLD');

    const app = express();
    app.use(express.json());
    app.use('/api/lead', require('../../src/routes/formTracking.cjs'));
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    try {
      const { port } = srv.address();
      const status = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/api/lead/all`, (r) => {
          r.resume();
          r.on('end', () => resolve(r.statusCode));
        }).on('error', reject);
      });
      assert.strictEqual(status, 401);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });

  await test('16: Zero MongoDB / local JSON lead writes on Google Sheets-only store failure', async () => {
    const portalDb = require('../../src/models/portalDatabase.cjs');
    const beforeB = portalDb.getAll('builder_enquiries').length;
    const beforeE = portalDb.getAll('education_enquiries').length;
    const beforeL = portalDb.getAll('portal_leads').length;
    const beforeT = portalDb.getAll('unified_tasks').length;

    const failStore = createGoogleSheetsLeadStore({
      getClient: () => ({
        configured: true,
        async appendRow() { throw new Error('503 Service Unavailable'); }
      })
    });
    const res = await failStore.appendLead({ ...validLead, idempotencyKey: 'TEST-KEY-NOWRITE-001' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 503);

    assert.strictEqual(portalDb.getAll('builder_enquiries').length, beforeB);
    assert.strictEqual(portalDb.getAll('education_enquiries').length, beforeE);
    assert.strictEqual(portalDb.getAll('portal_leads').length, beforeL);
    assert.strictEqual(portalDb.getAll('unified_tasks').length, beforeT);
  });

  console.log(`\nPHASE 3B GOOGLE SHEETS-ONLY SUITE: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
