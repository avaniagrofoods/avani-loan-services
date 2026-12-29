const test = require('node:test');
const assert = require('node:assert/strict');

test('QA Read-Only Mode security gates & handler', async () => {
  const { isQaReadonlyAllowed, default: handler } = await import('../../api/portal/qa-readonly.js');
  const future = new Date(Date.now() + 3600_000).toISOString();
  const past = new Date(Date.now() - 3600_000).toISOString();
  const previewReq = { headers: { host: 'avani-loan-service-fy-26-27-dmjld2sc3.vercel.app' } };

  // 1. Approved Preview hostname accepted
  assert.equal(isQaReadonlyAllowed(previewReq, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future }).ok, true);
  // 2. Different Vercel Preview hostname rejected
  assert.equal(isQaReadonlyAllowed({ headers: { host: 'other-preview.vercel.app' } }, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future }).ok, false);
  // 3. Production environment & hostname rejected
  assert.equal(isQaReadonlyAllowed(previewReq, { VERCEL_ENV: 'production', ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future }).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: 'www.avanifinserv.com' } }, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future }).ok, false);
  // 4-7. Missing/false flag, expired, invalid expiry rejected
  assert.equal(isQaReadonlyAllowed(previewReq, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future }).ok, false);
  assert.equal(isQaReadonlyAllowed(previewReq, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_ENABLED: 'false', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future }).ok, false);
  assert.equal(isQaReadonlyAllowed(previewReq, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: past }).ok, false);
  assert.equal(isQaReadonlyAllowed(previewReq, { VERCEL_ENV: 'preview', ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: 'not-a-date' }).ok, false);

  // 8. POST/PUT/PATCH/DELETE rejected (405)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    let statusCode = 0;
    const res = { status(c) { statusCode = c; return this; }, json() { return this; } };
    handler({ method, headers: previewReq.headers, query: {} }, res);
    assert.equal(statusCode, 405);
  }
});
