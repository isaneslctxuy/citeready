import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { validateAuditUrl } from '../src/engine/ssrf.js';
import { evaluateAllAiCrawlers } from '../src/engine/robotsParser.js';
import { runGeoAudit } from '../src/engine/auditor.js';
import { buildFixKitFiles } from '../src/engine/fixGenerator.js';
import { buildZip } from '../src/engine/zipBuilder.js';
import { issueLicenseKey, verifyLicenseKey, verifyAnyLicense } from '../src/payments/license.js';
import { processMorWebhook } from '../src/payments/webhooks.js';
import { createCiteReadyServer } from '../src/server.js';

function mockResponse(body, { status = 200, contentType = 'text/html; charset=utf-8', headers = {}, url = '' } = {}) {
  const hdrs = new Map([['content-type', contentType], ...Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])]);
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (k) => hdrs.get(k.toLowerCase()) || null },
    text: async () => body,
  };
}

const GOOD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>AcmeCloud — Fast Edge Database for Solo Developers</title>
  <meta name="description" content="AcmeCloud gives indie developers instant serverless SQLite databases with global edge replication, zero cold starts, and transparent pricing." />
  <link rel="canonical" href="https://acmecloud.example/" />
  <meta property="og:title" content="AcmeCloud" />
  <meta property="og:description" content="Serverless SQLite at the edge." />
  <meta property="og:image" content="https://acmecloud.example/og.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="author" content="AcmeCloud Team" />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "name": "AcmeCloud",
        "url": "https://acmecloud.example",
        "sameAs": ["https://github.com/acmecloud", "https://x.com/acmecloud"]
      },
      {
        "@type": "SoftwareApplication",
        "name": "AcmeCloud",
        "dateModified": "2026-12-10",
        "author": { "@type": "Organization", "name": "AcmeCloud" }
      },
      {
        "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "name": "How much does AcmeCloud cost?", "acceptedAnswer": { "@type": "Answer", "text": "Free tier available; Pro starts at $19." } }
        ]
      }
    ]
  }
  </script>
</head>
<body>
  <main>
    <article>
      <h1>Serverless Edge SQLite Built for Indie Developers</h1>
      <p>AcmeCloud deploys global read replicas in under 50 milliseconds with zero configuration. Thousands of solo builders use AcmeCloud to power fast micro-SaaS products with predictable billing and strong durability.</p>
      <h2>How does AcmeCloud handle replication?</h2>
      <p>Every write streams asynchronously to 35 global points of presence with automatic failover and point-in-time recovery.</p>
      <h2>What is included in the free tier?</h2>
      <ul><li>5 GB storage</li><li>100M row reads</li><li>Automatic daily backups</li></ul>
      <table><tr><th>Plan</th><th>Price</th></tr><tr><td>Free</td><td>$0</td></tr><tr><td>Pro</td><td>$19</td></tr></table>
      <time datetime="2026-12-10">Dec 10, 2026</time>
      <a href="/pricing">Pricing</a>
      <a href="/docs">Documentation</a>
    </article>
  </main>
</body>
</html>`;

const GOOD_ROBOTS = `User-agent: *
Allow: /
User-agent: OAI-SearchBot
Allow: /
User-agent: PerplexityBot
Allow: /
User-agent: Claude-SearchBot
Allow: /
User-agent: Google-Extended
Allow: /
Sitemap: https://acmecloud.example/sitemap.xml
`;

const GOOD_LLMS = `# AcmeCloud

> Fast serverless edge SQLite database for indie developers.

## Core Pages
- [Pricing](https://acmecloud.example/pricing)
- [Documentation](https://acmecloud.example/docs)
`;

const BAD_HTML = `<!DOCTYPE html><html><head><meta name="robots" content="noindex, noai"></head><body><div id="root"></div><noscript>JavaScript is required</noscript></body></html>`;
const BAD_ROBOTS = `User-agent: *\nDisallow: /\n`;

function createMockFetch(mode) {
  return async (url) => {
    const u = String(url);
    if (mode === 'good') {
      if (u.endsWith('/robots.txt')) return mockResponse(GOOD_ROBOTS, { contentType: 'text/plain', url: u });
      if (u.endsWith('/llms.txt')) return mockResponse(GOOD_LLMS, { contentType: 'text/markdown; charset=utf-8', url: u });
      if (u.endsWith('/llms-full.txt')) return mockResponse('# AcmeCloud Full Docs\n' + 'Details '.repeat(40), { contentType: 'text/markdown', url: u });
      if (u.endsWith('/sitemap.xml')) return mockResponse('<urlset><url><loc>https://acmecloud.example/</loc></url></urlset>', { contentType: 'application/xml', url: u });
      return mockResponse(GOOD_HTML, { url: u });
    }
    if (u.endsWith('/robots.txt')) return mockResponse(BAD_ROBOTS, { contentType: 'text/plain', url: u });
    if (u.endsWith('/llms.txt') || u.endsWith('/llms-full.txt') || u.endsWith('/sitemap.xml')) {
      return mockResponse('Not Found', { status: 404, url: u });
    }
    return mockResponse(BAD_HTML, { url: u });
  };
}

test('SSRF validator blocks private/local URLs and allows public domains', () => {
  const blocked = [
    'http://localhost:3000',
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'file:///etc/passwd',
    'https://user:pass@example.com',
    'https://example.com:8080/internal',
  ];
  for (const url of blocked) {
    assert.equal(validateAuditUrl(url).ok, false, `Expected blocked: ${url}`);
  }

  const allowed = validateAuditUrl('example.com/docs');
  assert.equal(allowed.ok, true);
  assert.equal(allowed.url.toString(), 'https://example.com/docs');
});

test('robots.txt parser respects explicit AI crawler rules and wildcards', () => {
  const res = evaluateAllAiCrawlers('User-agent: *\nDisallow: /\nUser-agent: PerplexityBot\nAllow: /\n', '/');
  const map = Object.fromEntries(res.bots.map((b) => [b.id, b]));
  assert.equal(map['PerplexityBot'].allowed, true);
  assert.equal(map['OAI-SearchBot'].allowed, false);
});

test('26-point GEO auditor distinguishes optimized vs blocked CSR sites', async () => {
  const good = await runGeoAudit('https://acmecloud.example', { fetchImpl: createMockFetch('good') });
  assert.equal(good.checks.length, 26);
  assert.ok(good.score >= 95, `Expected >=95, got ${good.score}`);
  assert.equal(good.grade, 'A+');

  const bad = await runGeoAudit('http://badsite.example', { fetchImpl: createMockFetch('bad') });
  assert.equal(bad.checks.length, 26);
  assert.ok(bad.score <= 15, `Expected <=15, got ${bad.score}`);
  assert.equal(bad.grade, 'F');
});

test('Fix Kit generator and ZIP builder produce valid files and ZIP archive', async () => {
  const audit = await runGeoAudit('https://acmecloud.example', { fetchImpl: createMockFetch('good') });
  const files = buildFixKitFiles(audit, { lang: 'zh' });
  assert.equal(files.length, 6);

  const schemaFile = files.find((f) => f.name === 'schema.jsonld.html');
  const jsonText = schemaFile.content.replace(/<\/?script[^>]*>/g, '').trim();
  const parsedSchema = JSON.parse(jsonText);
  assert.equal(parsedSchema['@context'], 'https://schema.org');

  const zipBytes = buildZip(files);
  // PK\x03\x04 local file header signature
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
  assert.ok(zipBytes.length > 1000);
});

test('Stateless HMAC license keys verify cleanly and reject tampering', async () => {
  const secret = 'test-production-secret-at-least-32-chars';
  const key = await issueLicenseKey({ email: 'buyer@example.com', tier: 'pro', orderId: 'ORD-1' }, secret);
  assert.match(key, /^CITEREADY-PRO-/);

  const valid = await verifyLicenseKey(key, secret);
  assert.equal(valid.valid, true);
  assert.equal(valid.tier, 'pro');
  assert.equal(valid.email, 'buyer@example.com');

  const tampered = key.slice(0, -1) + (key.endsWith('0') ? '1' : '0');
  const invalid = await verifyLicenseKey(tampered, secret);
  assert.equal(invalid.valid, false);
});

test('Creem native License Key activates, validates, and rejects revoked keys', async () => {
  const mockCreemFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.headers['x-api-key'], 'creem_live_demo');
    if (String(url).endsWith('/v1/licenses/activate') && body.key === 'CREEM-ABC-123') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'active', instance: [{ id: 'inst_001', status: 'active' }] }),
      };
    }
    if (String(url).endsWith('/v1/licenses/validate') && body.key === 'CREEM-ABC-123' && body.instance_id === 'inst_001') {
      return { ok: true, status: 200, json: async () => ({ status: 'active' }) };
    }
    if (body.key === 'CREEM-REVOKED') {
      return { ok: false, status: 410, json: async () => ({ status: 'disabled' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const act = await verifyAnyLicense('CREEM-ABC-123', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(act.valid, true);
  assert.equal(act.provider, 'creem');
  assert.equal(act.instanceId, 'inst_001');

  const val = await verifyAnyLicense('CREEM-ABC-123', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    instanceId: 'inst_001',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(val.valid, true);

  const revoked = await verifyAnyLicense('CREEM-REVOKED', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    instanceId: 'inst_999',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(revoked.valid, false);
});

test('Creem product binding blocks cross-product key reuse and recognizes Agency tier', async () => {
  const mockCreemFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.key === 'KEY-LOCALKIT') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'active',
          product_id: 'prod_NtHaFNQ7f5syxuMaxmRLM',
          instance: [{ id: 'inst_lk', status: 'active' }],
        }),
      };
    }
    if (body.key === 'KEY-CITEREADY-AGENCY') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'active',
          product_id: 'prod_1DqJV2JZ8DaiCRBbFVxPT8',
          instance: [{ id: 'inst_ag', status: 'active' }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  // $9 LocalKit key MUST unlock LocalKit
  const okOwn = await verifyAnyLicense('KEY-LOCALKIT', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    product: 'localkit',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(okOwn.valid, true);
  assert.equal(okOwn.productId, 'prod_NtHaFNQ7f5syxuMaxmRLM');

  // $9 LocalKit key MUST NOT unlock $29 ArchForge or CiteReady
  const blockedArch = await verifyAnyLicense('KEY-LOCALKIT', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    product: 'archforge',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(blockedArch.valid, false);
  assert.match(blockedArch.reason, /different product/i);

  const blockedUnknown = await verifyAnyLicense('KEY-LOCALKIT', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    product: 'unknown-app',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(blockedUnknown.valid, false);

  // CiteReady Agency key unlocks CiteReady with tier === 'agency'
  const okAgency = await verifyAnyLicense('KEY-CITEREADY-AGENCY', {
    secret: 'test-secret-32-characters-minimum',
    creemApiKey: 'creem_live_demo',
    product: 'citeready',
    fetchImpl: mockCreemFetch,
  });
  assert.equal(okAgency.valid, true);
  assert.equal(okAgency.tier, 'agency');
});

test('MoR webhook adapter validates signatures and issues license keys', async () => {
  const webhookSecret = 'whsec_test_1234567890';
  const licenseSecret = 'test-production-secret-at-least-32-chars';
  const payload = JSON.stringify({
    eventType: 'checkout.completed',
    object: {
      customer: { email: 'agency@client.io' },
      order: { id: 'creem_999', amount: 4900 },
      product: { name: 'CiteReady Agency Pack' },
    },
  });
  const sig = crypto.createHmac('sha256', webhookSecret).update(payload).digest('hex');

  const okRes = await processMorWebhook('creem', payload, { 'creem-signature': sig }, { webhookSecret, licenseSecret });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.tier, 'agency');
  assert.match(okRes.licenseKey, /^CITEREADY-AGENCY-/);

  const badRes = await processMorWebhook('creem', payload, { 'creem-signature': 'deadbeef' }, { webhookSecret, licenseSecret });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.status, 401);
});

test('End-to-end HTTP server serves pages, audit API, SVG badge, and license-gated ZIP', async () => {
  const secret = 'test-production-secret-at-least-32-chars';
  const server = createCiteReadyServer({
    licenseSecret: secret,
    localOperatorMode: false,
    fetchImpl: createMockFetch('good'),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Legal & home pages
    for (const route of ['/', '/privacy', '/terms', '/refund']) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 200, `Route ${route} should return 200`);
    }

    // SVG Badge
    const badge = await fetch(`${base}/api/badge?score=96&grade=A%2B`);
    assert.equal(badge.status, 200);
    assert.match(await badge.text(), /96\/100 \(A\+\)/);

    // Audit API
    const auditRes = await fetch(`${base}/api/audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://acmecloud.example', lang: 'en' }),
    });
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    assert.equal(auditJson.audit.grade, 'A+');

    // Fix Kit blocked without license (402)
    const unauth = await fetch(`${base}/api/fix-kit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://acmecloud.example' }),
    });
    assert.equal(unauth.status, 402);

    // Fix Kit succeeds with valid signed license key
    const validKey = await issueLicenseKey({ email: 'pro@user.com', tier: 'pro' }, secret);
    const zipRes = await fetch(`${base}/api/fix-kit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-License-Key': validKey },
      body: JSON.stringify({ url: 'https://acmecloud.example', lang: 'zh' }),
    });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const buf = new Uint8Array(await zipRes.arrayBuffer());
    assert.equal(buf[0], 0x50);
    assert.equal(buf[1], 0x4b);
  } finally {
    server.close();
  }
});
