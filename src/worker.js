/**
 * Cloudflare Workers zero-cost ($0/month, 100k req/day Free Tier) entry point.
 * Uses Cloudflare Workers Assets binding (`env.ASSETS`) for static files in `public/`.
 */

import { runGeoAudit } from './engine/auditor.js';
import {
  buildFixKitFiles,
  generateExecutiveReportHtml,
  generateFixPlanMd,
  generateLlmsTxt,
  generateRobotsTxt,
  generateSchemaJsonLd,
} from './engine/fixGenerator.js';
import { buildZip } from './engine/zipBuilder.js';
import { verifyAnyLicense, verifyLicenseKey } from './payments/license.js';
import { processMorWebhook } from './payments/webhooks.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-License-Key, X-License-Instance',
  'Access-Control-Max-Age': '86400',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS },
  });
}

function badgeSvg(score, grade) {
  const s = Math.max(0, Math.min(100, Number(score) || 0));
  const g = String(grade || '').replace(/[^A-F+]/g, '').slice(0, 2) || 'N/A';
  const color = s >= 80 ? '#059669' : s >= 60 ? '#d97706' : '#dc2626';
  const text = `${s}/100 (${g})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="196" height="24"><rect width="106" height="24" rx="4" fill="#0f172a"/><rect x="102" width="94" height="24" rx="4" fill="${color}"/><rect x="102" width="6" height="24" fill="${color}"/><g fill="#fff" font-family="Verdana,sans-serif" font-size="11" font-weight="700"><text x="10" y="16">AI Search Ready</text><text x="112" y="16">${text}</text></g></svg>`;
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const licenseSecret = env.LICENSE_SECRET || 'citeready-dev-secret-change-me-in-prod-2026';

      if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (request.method === 'GET' && pathname === '/api/health') {
        return json({ ok: true, runtime: 'cloudflare-workers', version: '1.0.0' });
      }

      if (request.method === 'GET' && pathname === '/api/config') {
        return json({
          proCheckoutUrl: env.PRO_CHECKOUT_URL || '#pricing',
          agencyCheckoutUrl: env.AGENCY_CHECKOUT_URL || '#pricing',
          supportEmail: env.SUPPORT_EMAIL || 'support@citeready.dev',
          localOperatorMode: env.LOCAL_OPERATOR_MODE === 'true',
        });
      }

      if (request.method === 'GET' && pathname === '/api/badge') {
        return new Response(badgeSvg(url.searchParams.get('score'), url.searchParams.get('grade')), {
          headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' },
        });
      }

      if (request.method === 'POST' && pathname === '/api/audit') {
        const body = await request.json();
        const lang = body.lang === 'zh' ? 'zh' : 'en';
        const audit = await runGeoAudit(body.url);
        return json({
          audit,
          previews: {
            llms: generateLlmsTxt(audit),
            robots: generateRobotsTxt(audit),
            schema: generateSchemaJsonLd(audit),
            plan: generateFixPlanMd(audit, lang),
          },
        });
      }

      if (request.method === 'POST' && pathname === '/api/license/verify') {
        const body = await request.json();
        const result = await verifyAnyLicense(body.key, {
          secret: licenseSecret,
          creemApiKey: env.CREEM_API_KEY || '',
          instanceId: body.instanceId || '',
          instanceName: body.instanceName || body.product || 'crismon-app',
          product: body.product || '',
        });
        return json(result.valid ? result : { ...result, error: result.reason || 'Invalid license key' });
      }

      if (request.method === 'POST' && (pathname === '/api/fix-kit' || pathname === '/api/report')) {
        const isLocal = env.LOCAL_OPERATOR_MODE === 'true';
        const auth = isLocal
          ? { valid: true }
          : await verifyAnyLicense(request.headers.get('X-License-Key') || '', {
              secret: licenseSecret,
              creemApiKey: env.CREEM_API_KEY || '',
              instanceId: request.headers.get('X-License-Instance') || '',
              product: 'citeready',
            });
        if (!auth.valid) {
          return json({ error: 'Valid Pro or Agency license key required.' }, 402);
        }
        const body = await request.json();
        const lang = body.lang === 'zh' ? 'zh' : 'en';
        const audit = await runGeoAudit(body.url);

        if (pathname === '/api/report') {
          return new Response(generateExecutiveReportHtml(audit, { lang, brandName: body.brandName }), {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }

        const zipBytes = buildZip(buildFixKitFiles(audit, { lang, brandName: body.brandName }));
        return new Response(zipBytes, {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="citeready-fix-kit-${audit.meta.hostname}.zip"`,
          },
        });
      }

      if (request.method === 'POST' && pathname.startsWith('/api/webhook/')) {
        const provider = pathname.split('/')[3];
        const raw = await request.text();
        const headersLower = Object.fromEntries([...request.headers.entries()].map(([k, v]) => [k.toLowerCase(), v]));
        const secretMap = {
          creem: env.CREEM_WEBHOOK_SECRET || '',
          dodo: env.DODO_WEBHOOK_SECRET || '',
          waffo: env.WAFFO_WEBHOOK_SECRET || '',
        };
        const result = await processMorWebhook(provider, raw, headersLower, {
          webhookSecret: secretMap[provider],
          licenseSecret,
        });
        return json(result, result.status);
      }

      // Clean legal routes & static assets
      const rewriteMap = {
        '/privacy': '/privacy.html',
        '/terms': '/terms.html',
        '/refund': '/refund.html',
      };
      if (rewriteMap[pathname]) {
        const rewritten = new URL(rewriteMap[pathname], url.origin);
        return env.ASSETS.fetch(new Request(rewritten, request));
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      return json({ error: String(err?.message || err) }, 400);
    }
  },
};
