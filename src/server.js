/**
 * CiteReady Node 22 HTTP Server (zero external npm dependencies).
 * Serves static bilingual frontend + 26-point GEO audit API + Fix Kit ZIP + SVG score badge.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
import { verifyAnyLicense } from './payments/license.js';
import { processMorWebhook } from './payments/webhooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

// Lightweight sliding-window IP rate limiter (30 audits / 10 min per IP)
const rateBucket = new Map();
function isRateLimited(ip, limit = 30, windowMs = 600_000) {
  const now = Date.now();
  const entries = (rateBucket.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (entries.length >= limit) {
    rateBucket.set(ip, entries);
    return true;
  }
  entries.push(now);
  rateBucket.set(ip, entries);
  return false;
}

export function renderScoreBadgeSvg(score, grade) {
  const safeScore = Math.max(0, Math.min(100, Number(score) || 0));
  const safeGrade = String(grade || '').replace(/[^A-F+]/g, '').slice(0, 2) || 'N/A';
  const color = safeScore >= 80 ? '#059669' : safeScore >= 60 ? '#d97706' : '#dc2626';
  const valueText = `${safeScore}/100 (${safeGrade})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="196" height="24" role="img" aria-label="AI Search Ready: ${valueText}">
  <rect width="106" height="24" rx="4" fill="#0f172a"/>
  <rect x="102" width="94" height="24" rx="4" fill="${color}"/>
  <rect x="102" width="6" height="24" fill="${color}"/>
  <g fill="#fff" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" font-weight="700">
    <text x="10" y="16">AI Search Ready</text>
    <text x="112" y="16">${valueText}</text>
  </g>
</svg>`;
}

async function readBody(req, maxBytes = 64_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Request payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-License-Key, X-License-Instance',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, status, data, withCors = true) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(withCors ? CORS_HEADERS : {}),
  });
  res.end(body);
}

/**
 * Create the CiteReady HTTP server instance (exported for testing & production).
 */
export function createCiteReadyServer(overrides = {}) {
  const licenseSecret =
    overrides.licenseSecret ||
    process.env.LICENSE_SECRET ||
    'citeready-dev-secret-change-me-in-prod-2026';
  const creemApiKey = overrides.creemApiKey ?? process.env.CREEM_API_KEY ?? '';
  const localOperatorMode =
    overrides.localOperatorMode ?? process.env.LOCAL_OPERATOR_MODE === 'true';
  const proCheckoutUrl = overrides.proCheckoutUrl || process.env.PRO_CHECKOUT_URL || '#pricing';
  const agencyCheckoutUrl =
    overrides.agencyCheckoutUrl || process.env.AGENCY_CHECKOUT_URL || '#pricing';
  const supportEmail = overrides.supportEmail || process.env.SUPPORT_EMAIL || 'support@citeready.dev';
  const fetchImpl = overrides.fetchImpl || globalThis.fetch;

  async function isAuthorizedPro(req) {
    if (localOperatorMode) return { valid: true, tier: 'agency', mode: 'local_operator' };
    const key = String(req.headers['x-license-key'] || '');
    const instanceId = String(req.headers['x-license-instance'] || '');
    return verifyAnyLicense(key, { secret: licenseSecret, creemApiKey, instanceId, product: 'citeready', fetchImpl });
  }

  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;
      const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
        .split(',')[0]
        .trim();

      // CORS preflight for all cross-origin web apps, Figma iframes (Origin: null), and extensions
      if (req.method === 'OPTIONS' && pathname.startsWith('/api/')) {
        res.writeHead(204, CORS_HEADERS);
        return res.end();
      }

      // Health & public config
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, service: 'citeready', version: '1.0.0' });
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, {
          proCheckoutUrl,
          agencyCheckoutUrl,
          supportEmail,
          localOperatorMode,
        });
      }

      // Dynamic SVG score badge
      if (req.method === 'GET' && pathname === '/api/badge') {
        const svg = renderScoreBadgeSvg(reqUrl.searchParams.get('score'), reqUrl.searchParams.get('grade'));
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'public, max-age=3600',
        });
        return res.end(svg);
      }

      // Free 26-point GEO Audit endpoint
      if (req.method === 'POST' && pathname === '/api/audit') {
        if (isRateLimited(clientIp)) {
          return sendJson(res, 429, { error: 'Too many requests. Please wait a few minutes.' });
        }
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}');
        const lang = body.lang === 'zh' ? 'zh' : 'en';
        const audit = await runGeoAudit(body.url, { fetchImpl });
        const previews = {
          llms: generateLlmsTxt(audit),
          robots: generateRobotsTxt(audit),
          schema: generateSchemaJsonLd(audit),
          plan: generateFixPlanMd(audit, lang),
        };
        return sendJson(res, 200, { audit, previews });
      }

      // License key verification (local HMAC + Creem native License Keys with product binding)
      if (req.method === 'POST' && pathname === '/api/license/verify') {
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}');
        const result = await verifyAnyLicense(body.key, {
          secret: licenseSecret,
          creemApiKey,
          instanceId: body.instanceId || '',
          instanceName: body.instanceName || body.product || 'crismon-app',
          product: body.product || '',
          fetchImpl,
        });
        return sendJson(res, 200, result.valid ? result : { ...result, error: result.reason || 'Invalid license key' });
      }

      // Paid Fix Kit ZIP export
      if (req.method === 'POST' && pathname === '/api/fix-kit') {
        const auth = await isAuthorizedPro(req);
        if (!auth.valid) {
          return sendJson(res, 402, {
            error: 'Pro or Agency license key required to download the complete Fix Kit ZIP.',
          });
        }
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}');
        const lang = body.lang === 'zh' ? 'zh' : 'en';
        const audit = await runGeoAudit(body.url, { fetchImpl });
        const files = buildFixKitFiles(audit, { lang, brandName: body.brandName });
        const zipBytes = buildZip(files);

        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="citeready-fix-kit-${audit.meta.hostname}.zip"`,
          'Content-Length': String(zipBytes.length),
        });
        return res.end(Buffer.from(zipBytes));
      }

      // Paid Executive Printable HTML/PDF Report
      if (req.method === 'POST' && pathname === '/api/report') {
        const auth = await isAuthorizedPro(req);
        if (!auth.valid) {
          return sendJson(res, 402, {
            error: 'Pro or Agency license key required to generate the Executive PDF Report.',
          });
        }
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}');
        const lang = body.lang === 'zh' ? 'zh' : 'en';
        const audit = await runGeoAudit(body.url, { fetchImpl });
        const html = generateExecutiveReportHtml(audit, { lang, brandName: body.brandName });

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      // MoR Payment Webhook receiver (/api/webhook/creem | /dodo | /waffo)
      if (req.method === 'POST' && pathname.startsWith('/api/webhook/')) {
        const provider = pathname.split('/')[3];
        const raw = await readBody(req, 256_000);
        const headersLower = Object.fromEntries(
          Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), String(v || '')])
        );
        const secretMap = {
          creem: process.env.CREEM_WEBHOOK_SECRET || '',
          dodo: process.env.DODO_WEBHOOK_SECRET || '',
          waffo: process.env.WAFFO_WEBHOOK_SECRET || '',
        };
        const result = await processMorWebhook(provider, raw, headersLower, {
          webhookSecret: overrides.webhookSecret ?? secretMap[provider],
          licenseSecret,
        });
        return sendJson(res, result.status, result);
      }

      // Static routes & clean legal URLs (support HEAD for Google/uptime crawlers)
      if (req.method === 'GET' || req.method === 'HEAD') {
        const cleanMap = {
          '/': 'index.html',
          '/privacy': 'privacy.html',
          '/terms': 'terms.html',
          '/refund': 'refund.html',
          '/sheetinvoice': 'sheetinvoice.html',
        };
        const relFile = cleanMap[pathname] || pathname.replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, relFile);
        if (!resolved.startsWith(PUBLIC_DIR)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        try {
          const data = await fs.readFile(resolved);
          const ext = path.extname(resolved);
          if (ext === '.html' && supportEmail && supportEmail !== 'support@citeready.dev') {
            const htmlText = data.toString('utf8').replaceAll('support@citeready.dev', supportEmail);
            res.writeHead(200, { 'Content-Type': MIME_TYPES[ext], 'Content-Length': String(Buffer.byteLength(htmlText, 'utf8')) });
            return res.end(req.method === 'HEAD' ? undefined : htmlText);
          }
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Content-Length': String(data.length) });
          return res.end(req.method === 'HEAD' ? undefined : data);
        } catch {
          return sendJson(res, 404, { error: 'Not found' });
        }
      }

      return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      return sendJson(res, 400, { error: String(err?.message || err) });
    }
  });
}

// Direct CLI execution: `node src/server.js`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const server = createCiteReadyServer();
  server.listen(port, host, () => {
    console.log(`CiteReady running at http://${host}:${port}`);
  });
}
