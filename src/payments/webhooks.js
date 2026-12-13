/**
 * Unified Merchant of Record (MoR) Webhook Adapter for China-friendly 2026 platforms:
 * - Creem (Alipay / Bank payout for CN individuals)
 * - Dodo Payments (CN personal ID + CNY/USD local bank payout)
 * - Waffo Pancake (CN bank card & Alipay CNY payout)
 */

import { issueLicenseKey } from './license.js';

const encoder = new TextEncoder();

async function computeHmacHex(secret, rawBody) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Normalize paid order webhook payloads from Creem, Dodo Payments, or Waffo Pancake.
 * @param {'creem' | 'dodo' | 'waffo'} provider
 * @param {string} rawBody
 * @param {Record<string, string>} headersLower
 * @param {{ webhookSecret?: string, licenseSecret: string }} config
 */
export async function processMorWebhook(provider, rawBody, headersLower, config) {
  const allowed = new Set(['creem', 'dodo', 'waffo']);
  if (!allowed.has(provider)) {
    return { ok: false, status: 400, error: `Unsupported provider: ${provider}` };
  }

  // Verify webhook signature when secret is configured
  if (config.webhookSecret) {
    const sigHeader =
      headersLower['creem-signature'] ||
      headersLower['webhook-signature'] ||
      headersLower['x-waffo-signature'] ||
      headersLower['x-signature'] ||
      '';
    const cleanedSig = sigHeader.replace(/^sha256=/i, '').trim().toLowerCase();
    const expected = await computeHmacHex(config.webhookSecret, rawBody);
    if (!safeEqual(cleanedSig, expected)) {
      return { ok: false, status: 401, error: 'Invalid webhook signature' };
    }
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON payload' };
  }

  const eventType = String(payload.eventType || payload.type || payload.event || '').toLowerCase();
  const isPaidEvent =
    eventType.includes('completed') ||
    eventType.includes('succeeded') ||
    eventType.includes('paid') ||
    payload.status === 'paid' ||
    payload.status === 'succeeded';

  if (!isPaidEvent) {
    return { ok: true, status: 200, ignored: true, eventType };
  }

  const obj = payload.object || payload.data || payload;
  const email =
    obj?.customer?.email ||
    obj?.customer_email ||
    obj?.buyer?.email ||
    obj?.email ||
    '';

  const orderId = String(obj?.order?.id || obj?.payment_id || obj?.id || Date.now());
  const amount = Number(obj?.order?.amount || obj?.total_amount || obj?.amount || 0);
  const productName = String(obj?.product?.name || obj?.product_name || '').toLowerCase();

  // Determine tier ($49 agency vs $19 pro)
  const tier =
    productName.includes('agency') || amount >= 4000 || (amount >= 40 && amount < 100)
      ? 'agency'
      : 'pro';

  const licenseKey = await issueLicenseKey({ email, tier, orderId }, config.licenseSecret);

  return {
    ok: true,
    status: 200,
    provider,
    eventType,
    email,
    orderId,
    tier,
    licenseKey,
  };
}
