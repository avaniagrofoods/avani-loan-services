'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

// Configure test-only S2S secret and small per-minute S2S rate limit for deterministic HTTP 429 verification
process.env.NODE_ENV = 'test';
process.env.ECOSYSTEM_SERVICE_SECRET = 'test-s2s-secret-key-at-least-32-chars-long';
process.env.S2S_RATE_LIMIT_PER_MIN = '3';

const app = require('../../src/server.cjs');
const {
  signServiceToken,
  computeRequestHmac,
} = require('../../src/services/serviceAuthGuard.cjs');

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeCustomJwt(header, payload, secret) {
  const h = b64u(header);
  const p = b64u(payload);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${h}.${p}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${h}.${p}.${sig}`;
}

function postJson(port, path, headers, bodyObj) {
  return new Promise((resolve, reject) => {
    const rawBody = JSON.stringify(bodyObj);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(rawBody),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: json, raw: data });
        });
      }
    );
    req.on('error', reject);
    req.write(rawBody);
    req.end();
  });
}

async function run() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const secret = process.env.ECOSYSTEM_SERVICE_SECRET;
    const bodyObj = {
      eventType: 'PHASE10A13P310_S2S_RATE_LIMIT_PROBE',
      payload: { testOnly: true },
    };
    const rawBody = JSON.stringify(bodyObj);

    const makeSignedHeaders = (issuer, overrideToken = null, overrideServiceId = null) => {
      const { token } = signServiceToken({
        issuer,
        audience: 'svc-loan-api',
        scopes: ['ecosystem:sync'],
        secret,
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = computeRequestHmac(secret, ts, rawBody);
      return {
        'X-Service-Auth': `Bearer ${overrideToken || token}`,
        'X-Service-Id': overrideServiceId || issuer,
        'X-Service-Timestamp': ts,
        'X-Service-Signature': sig,
      };
    };

    // 1. Negative JWT authentication & authorization tests (9 cases)
    const malRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', 'not.a.valid.jwt.token'), bodyObj);
    assert.equal(malRes.status, 401);
    assert.equal(malRes.body.code, 'MALFORMED_S2S_TOKEN');

    const badSigToken = makeCustomJwt(
      { alg: 'HS256', typ: 'JWT', kid: 'v1-2026-11' },
      { iss: 'svc-ai-crm', aud: 'svc-loan-api', sub: 'svc-ai-crm', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, jti: crypto.randomUUID() },
      'wrong-secret-key-at-least-32-chars'
    );
    const badSigRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', badSigToken), bodyObj);
    assert.equal(badSigRes.status, 401);
    assert.equal(badSigRes.body.code, 'INVALID_S2S_SIGNATURE');

    const expToken = makeCustomJwt(
      { alg: 'HS256', typ: 'JWT', kid: 'v1-2026-11' },
      { iss: 'svc-ai-crm', aud: 'svc-loan-api', sub: 'svc-ai-crm', iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) - 60, jti: crypto.randomUUID() },
      secret
    );
    const expRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', expToken), bodyObj);
    assert.equal(expRes.status, 401);
    assert.equal(expRes.body.code, 'EXPIRED_S2S_TOKEN');

    const badIssToken = makeCustomJwt(
      { alg: 'HS256', typ: 'JWT', kid: 'v1-2026-11' },
      { iss: 'svc-untrusted', aud: 'svc-loan-api', sub: 'svc-untrusted', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, jti: crypto.randomUUID() },
      secret
    );
    const badIssRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', badIssToken, 'svc-untrusted'), bodyObj);
    assert.equal(badIssRes.status, 403);
    assert.equal(badIssRes.body.code, 'FORBIDDEN_ISSUER');

    const badAudToken = makeCustomJwt(
      { alg: 'HS256', typ: 'JWT', kid: 'v1-2026-11' },
      { iss: 'svc-ai-crm', aud: 'svc-other-api', sub: 'svc-ai-crm', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, jti: crypto.randomUUID() },
      secret
    );
    const badAudRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', badAudToken), bodyObj);
    assert.equal(badAudRes.status, 403);
    assert.equal(badAudRes.body.code, 'INVALID_AUDIENCE');

    const mismatchRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', null, 'svc-loan-agents'), bodyObj);
    assert.equal(mismatchRes.status, 403);
    assert.equal(mismatchRes.body.code, 'SERVICE_ID_MISMATCH');

    const missingClaimsToken = makeCustomJwt(
      { alg: 'HS256', typ: 'JWT', kid: 'v1-2026-11' },
      { iss: 'svc-ai-crm', aud: 'svc-loan-api', exp: Math.floor(Date.now() / 1000) + 300 },
      secret
    );
    const missingClaimsRes = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm', missingClaimsToken), bodyObj);
    assert.equal(missingClaimsRes.status, 409);
    assert.equal(missingClaimsRes.body.code, 'REPLAY_DETECTED');

    const missingAuthRes = await postJson(port, '/api/portal/integrations/cross-project/event', {}, bodyObj);
    assert.equal(missingAuthRes.status, 401);

    // 2. Mandatory Interleaved Isolation Test (threshold = 3)
    // Service A (svc-ai-crm): 1, 2, 3 -> 200
    const a1 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm'), bodyObj);
    const a2 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm'), bodyObj);
    const a3 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm'), bodyObj);
    assert.deepEqual([a1.status, a2.status, a3.status], [200, 200, 200]);

    // Service B (svc-loan-agents): 1, 2, 3 -> 200
    const b1 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-loan-agents'), bodyObj);
    const b2 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-loan-agents'), bodyObj);
    const b3 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-loan-agents'), bodyObj);
    assert.deepEqual([b1.status, b2.status, b3.status], [200, 200, 200]);

    // Service A: 4 -> 429 S2S_RATE_LIMIT
    const a4 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-ai-crm'), bodyObj);
    assert.equal(a4.status, 429);
    assert.equal(a4.body.code, 'S2S_RATE_LIMIT');

    // Service B: 4 -> 429 S2S_RATE_LIMIT (since threshold is 3)
    const b4 = await postJson(port, '/api/portal/integrations/cross-project/event', makeSignedHeaders('svc-loan-agents'), bodyObj);
    assert.equal(b4.status, 429);
    assert.equal(b4.body.code, 'S2S_RATE_LIMIT');

    console.log('PHASE10A13P310_S2S_HTTP_429_PASS:', {
      negativeJwtChecks: 8,
      interleavedA: [a1.status, a2.status, a3.status, a4.status],
      interleavedB: [b1.status, b2.status, b3.status, b4.status],
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => {
  console.error('PHASE10A13P310_S2S_HTTP_429_FAIL:', err);
  process.exitCode = 1;
});
