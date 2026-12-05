const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

const vercelConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '../../vercel.json'), 'utf8'));
const rewrites = vercelConfig.rewrites || [];
const apiRewriteIdx = rewrites.findIndex((r) => r.source === '/api/(.*)');
const spaRewriteIdx = rewrites.findIndex((r) => r.source === '/(.*)');

assert(apiRewriteIdx !== -1, 'vercel.json must define /api/(.*) rewrite');
assert(spaRewriteIdx !== -1, 'vercel.json must define /(.*) SPA rewrite');
assert(apiRewriteIdx < spaRewriteIdx, '/api/(.*) rewrite must precede /(.*) SPA rewrite');
assert.strictEqual(rewrites[apiRewriteIdx].destination, '/api/index.js', '/api/(.*) must route to /api/index.js');
assert.strictEqual(rewrites[spaRewriteIdx].destination, '/index.html', '/(.*) must route to /index.html');

const app = require('../../src/server.cjs');

async function request(baseUrl, reqPath, options = {}) {
  const res = await fetch(baseUrl + reqPath, options);
  const ct = res.headers.get('content-type') || '';
  const text = await res.text();
  let json = null;
  if (ct.includes('application/json')) {
    json = JSON.parse(text);
  }
  return { status: res.status, ct, text, json };
}

(async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const blogList = await request(baseUrl, '/api/cms/blog');
    assert.strictEqual(blogList.status, 200, 'GET /api/cms/blog should be 200');
    assert(blogList.ct.includes('application/json'), 'GET /api/cms/blog should be JSON');
    assert(blogList.json && blogList.json.success === true, 'GET /api/cms/blog should return success:true');

    const missingBlog = await request(baseUrl, '/api/cms/blog/nonexistent-phase226-' + Date.now());
    assert.strictEqual(missingBlog.status, 404, 'Missing blog post should be 404');
    assert(missingBlog.ct.includes('application/json'), 'Missing blog post should be JSON');
    assert.strictEqual(missingBlog.json.success, false);

    const missingPage = await request(baseUrl, '/api/cms/pages/nonexistent-phase226-' + Date.now());
    assert.strictEqual(missingPage.status, 404, 'Missing CMS page should be 404');
    assert(missingPage.ct.includes('application/json'), 'Missing CMS page should be JSON');
    assert.strictEqual(missingPage.json.success, false);

    const unknownApi = await request(baseUrl, '/api/nonexistent-phase226-' + Date.now());
    assert.strictEqual(unknownApi.status, 404, 'Unknown /api/* route should be 404');
    assert(unknownApi.ct.includes('application/json'), 'Unknown /api/* route should be JSON');
    assert.strictEqual(unknownApi.json.success, false);

    const authMe = await request(baseUrl, '/api/portal/auth/me');
    assert.strictEqual(authMe.status, 401, 'Unauthenticated /api/portal/auth/me should be 401');
    assert(authMe.ct.includes('application/json'), '/api/portal/auth/me should be JSON');

    const home = await request(baseUrl, '/');
    assert.strictEqual(home.status, 200, 'GET / should be 200');
    assert(home.ct.includes('text/html'), 'GET / should be text/html');

    const about = await request(baseUrl, '/about');
    assert.strictEqual(about.status, 200, 'GET /about should be 200');
    assert(about.ct.includes('text/html'), 'GET /about should be text/html');

    console.log('ALL PHASE 2.26 ROUTING & CONTRACT ASSERTIONS PASSED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
