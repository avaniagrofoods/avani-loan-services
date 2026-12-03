'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.ECOSYSTEM_SERVICE_SECRET = 'test-s2s-secret-key-at-least-32-chars-long';

const app = require('../src/server.cjs');
const { signServiceToken, computeRequestHmac } = require('../src/services/serviceAuthGuard.cjs');

function requestJson(port, method, path, headers = {}, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const rawBody = bodyObj ? JSON.stringify(bodyObj) : '';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(bodyObj ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(rawBody) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch {}
          resolve({ status: res.statusCode, body: json, raw: data });
        });
      }
    );
    req.on('error', reject);
    if (rawBody) req.write(rawBody);
    req.end();
  });
}

async function run() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. Unauthenticated portal route -> 401
    const meRes = await requestJson(port, 'GET', '/api/portal/auth/me');
    assert.equal(meRes.status, 401, `Expected 401 for unauthenticated /api/portal/auth/me, got ${meRes.status}`);

    // 2. Signed S2S event -> 200
    const s2sBody = { eventType: 'LOCAL_ACCEPTANCE_PROBE', payload: { testOnly: true } };
    const rawS2s = JSON.stringify(s2sBody);
    const { token } = signServiceToken({ issuer: 'svc-ai-crm', audience: 'svc-loan-api', secret: process.env.ECOSYSTEM_SERVICE_SECRET });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = computeRequestHmac(process.env.ECOSYSTEM_SERVICE_SECRET, ts, rawS2s);
    const s2sRes = await requestJson(port, 'POST', '/api/portal/integrations/cross-project/event', {
      'X-Service-Auth': `Bearer ${token}`,
      'X-Service-Id': 'svc-ai-crm',
      'X-Service-Timestamp': ts,
      'X-Service-Signature': sig,
    }, s2sBody);
    assert.equal(s2sRes.status, 200, `Expected 200 for S2S event, got ${s2sRes.status}`);

    console.log('LOCAL_ACCEPTANCE_PASS:', {
      authGuardStatus: meRes.status,
      s2sEventStatus: s2sRes.status,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => {
  console.error('LOCAL_ACCEPTANCE_FAIL:', err);
  process.exitCode = 1;
});
