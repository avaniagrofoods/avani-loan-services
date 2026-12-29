const test = require('node:test');
const assert = require('node:assert/strict');

test('QA Read-Only Mode VERCEL_URL & security gates', async () => {
  const { isQaReadonlyAllowed, default: handler } = await import('../../api/portal/qa-readonly.js');
  const future = new Date(Date.now() + 3600_000).toISOString();
  const past = new Date(Date.now() - 3600_000).toISOString();
  const currentHost = 'avani-loan-service-fy-26-27-f4s3zbhio.vercel.app';
  const baseEnv = { VERCEL_ENV: 'preview', VERCEL_URL: currentHost, ALS_PREVIEW_READONLY_QA_ENABLED: 'true', ALS_PREVIEW_READONLY_QA_EXPIRES_AT: future };

  assert.equal(isQaReadonlyAllowed({ headers: { host: currentHost } }, baseEnv).ok, true);
  assert.equal(isQaReadonlyAllowed({ headers: { host: 'avani-loan-service-fy-26-27-dmjld2sc3.vercel.app' } }, baseEnv).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: 'other-preview.vercel.app' } }, baseEnv).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: currentHost } }, { ...baseEnv, VERCEL_ENV: 'production' }).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: currentHost } }, { ...baseEnv, VERCEL_URL: '' }).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: currentHost } }, { ...baseEnv, ALS_PREVIEW_READONLY_QA_ENABLED: 'false' }).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: currentHost } }, { ...baseEnv, ALS_PREVIEW_READONLY_QA_EXPIRES_AT: past }).ok, false);
  assert.equal(isQaReadonlyAllowed({ headers: { host: currentHost } }, { ...baseEnv, ALS_PREVIEW_READONLY_QA_EXPIRES_AT: 'invalid' }).ok, false);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    let statusCode = 0;
    const res = { status(c) { statusCode = c; return this; }, json() { return this; } };
    handler({ method, headers: { host: currentHost }, query: {} }, res);
    assert.equal(statusCode, 405);
  }
});
