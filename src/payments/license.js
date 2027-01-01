/**
 * Stateless HMAC-SHA256 License Key generator & verifier using Web Crypto API.
 * Requires zero database ($0 hosting cost) and works identically on Node 22 & Cloudflare Workers.
 *
 * Key format: CITEREADY-<TIER>-<PAYLOAD_B64URL>-<SIG_HEX_16>
 * Example:    CITEREADY-PRO-eyJlIjoiYnV5ZXJAZXhhbXBsZS5jb20iLCJpYXQiOjE3OTcyMjAwMDB9-a1b2c3d4e5f60708
 */

const encoder = new TextEncoder();

function toBase64Url(str) {
  const bytes = encoder.encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Issue a signed Pro or Agency license key.
 * @param {{ email: string, tier?: 'pro' | 'agency', orderId?: string }} payload
 * @param {string} secret
 */
export async function issueLicenseKey(payload, secret) {
  if (!secret || secret.length < 16) {
    throw new Error('LICENSE_SECRET must be at least 16 characters.');
  }
  const tier = payload.tier === 'agency' ? 'AGENCY' : 'PRO';
  const body = {
    e: String(payload.email || '').trim().toLowerCase(),
    o: payload.orderId ? String(payload.orderId) : undefined,
    iat: Math.floor(Date.now() / 1000),
  };
  const encodedPayload = toBase64Url(JSON.stringify(body));
  const signingInput = `CITEREADY-${tier}-${encodedPayload}`;
  const fullHex = await hmacHex(secret, signingInput);
  const shortSig = fullHex.slice(0, 20);
  return `${signingInput}-${shortSig}`;
}

/**
 * Verify a signed license key.
 * @param {string} key
 * @param {string} secret
 */
export async function verifyLicenseKey(key, secret) {
  if (!key || !secret || typeof key !== 'string') {
    return { valid: false, reason: 'Missing key or server secret' };
  }
  const trimmed = key.trim();
  const match = trimmed.match(/^CITEREADY-(PRO|AGENCY)-([A-Za-z0-9_-]+)-([a-f0-9]{20})$/);
  if (!match) {
    return { valid: false, reason: 'Malformed license key format' };
  }

  const [, tier, encodedPayload, providedSig] = match;
  const signingInput = `CITEREADY-${tier}-${encodedPayload}`;
  const expectedSig = (await hmacHex(secret, signingInput)).slice(0, 20);

  if (!constantTimeEqual(providedSig, expectedSig)) {
    return { valid: false, reason: 'Invalid signature' };
  }

  try {
    const parsed = JSON.parse(fromBase64Url(encodedPayload));
    return {
      valid: true,
      provider: 'hmac',
      tier: tier.toLowerCase(),
      email: parsed.e || '',
      orderId: parsed.o || '',
      issuedAt: parsed.iat || 0,
    };
  } catch {
    return { valid: false, reason: 'Corrupted payload' };
  }
}

/**
 * Authoritative mapping from client `product` slug -> allowed Creem product_id(s).
 * Prevents a lower-priced product's key (e.g. $9 LocalKit) from unlocking a higher-priced product (e.g. $29 ArchForge).
 */
export const CREEM_PRODUCT_MAP = Object.freeze({
  citeready: ['prod_2B75srRI5s2X0utT69RTrs', 'prod_1DqJV2JZ8DaiCRBbFVxPT8'],
  plotpress: ['prod_4UiHzJjSA6nPug7ay5IAEQ'],
  archforge: ['prod_125RqIMTZuJx3Pyv2nIy7t'],
  aurashader: ['prod_2JkM77MZhJ52JugFOie0N6'],
  csvflash: ['prod_38iY0u6Qnt983ZrEqkXEYF'],
  localkit: ['prod_NtHaFNQ7f5syxuMaxmRLM'],
  sheetinvoice: ['prod_22JwjFH0nvcv1uw4gVZr5x'],
  promptpack: ['prod_5zEtAwjpIEyalcABVDOmKT'],
  tubescript: ['prod_2Lo5spgrseXwuDMaIyvXka'],
  tablesnap: ['prod_3s8ktMLIZXlJXCiJM8XGFe'],
  chatclean: ['prod_4dcTBLkbgNFiMnqyhEleUh'],
  inkpulse: ['prod_7mVLGMjv2BEuP2lBUdcS1G'],
  inktape: ['prod_3p92vDVMt5RP7h0wMFuADT'],
  scrollread: ['prod_1S1ychIhkXkXJ7JVIrahuX'],
});

const AGENCY_PRODUCT_IDS = new Set(['prod_1DqJV2JZ8DaiCRBbFVxPT8']);

function resolveAllowedProductIds(product) {
  const slug = String(product || '').trim().toLowerCase();
  if (!slug) return null; // Legacy/unspecified caller
  if (slug.startsWith('prod_')) return [String(product).trim()];
  return CREEM_PRODUCT_MAP[slug] || [];
}

function checkProductMatch(creemData, allowedIds) {
  if (!allowedIds) return { ok: true, productId: creemData?.product_id || creemData?.product?.id || '' };
  if (allowedIds.length === 0) {
    return { ok: false, reason: 'Unknown product identifier' };
  }
  const returnedId = String(creemData?.product_id || creemData?.product?.id || '').trim();
  if (!returnedId) {
    return { ok: false, reason: 'Unable to verify license product ownership' };
  }
  if (!allowedIds.includes(returnedId)) {
    return { ok: false, reason: 'This license key belongs to a different product' };
  }
  return { ok: true, productId: returnedId };
}

/**
 * Validate or activate a native Creem.io License Key via Creem's official API.
 * Supports both production (`creem_...`) and test (`creem_test_...`) API keys.
 */
export async function verifyCreemLicense(
  key,
  { creemApiKey, instanceId = '', instanceName = 'crismon-app', product = '', fetchImpl = globalThis.fetch } = {}
) {
  const trimmedKey = String(key || '').trim();
  if (!trimmedKey || !creemApiKey) {
    return { valid: false, reason: 'Creem license verification is not configured' };
  }

  const allowedIds = resolveAllowedProductIds(product);
  if (allowedIds && allowedIds.length === 0) {
    return { valid: false, reason: 'Unknown product identifier' };
  }

  const baseUrl = creemApiKey.startsWith('creem_test_')
    ? 'https://test-api.creem.io'
    : 'https://api.creem.io';

  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'x-api-key': creemApiKey,
  };

  try {
    // 1. If we already have an instanceId, validate against Creem
    if (instanceId) {
      const res = await fetchImpl(`${baseUrl}/v1/licenses/validate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ key: trimmedKey, instance_id: instanceId }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.status === 'active') {
          const match = checkProductMatch(data, allowedIds);
          if (!match.ok) return { valid: false, reason: match.reason };
          const tier = AGENCY_PRODUCT_IDS.has(match.productId) ? 'agency' : 'pro';
          return { valid: true, provider: 'creem', tier, productId: match.productId, instanceId };
        }
        return { valid: false, reason: `License status: ${data?.status || 'inactive'}` };
      }
      if (res.status === 410) {
        return { valid: false, reason: 'License key has been revoked or expired' };
      }
    }

    // 2. First-time activation on this browser/app
    const actRes = await fetchImpl(`${baseUrl}/v1/licenses/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: trimmedKey, instance_name: String(instanceName || 'crismon-app').slice(0, 64) }),
    });
    if (!actRes.ok) {
      return { valid: false, reason: `Creem key rejected (HTTP ${actRes.status})` };
    }
    const actData = await actRes.json();
    if (actData?.status !== 'active') {
      return { valid: false, reason: `License status: ${actData?.status || 'inactive'}` };
    }
    const match = checkProductMatch(actData, allowedIds);
    if (!match.ok) {
      return { valid: false, reason: match.reason };
    }
    const resolvedInstance = Array.isArray(actData.instance)
      ? actData.instance[actData.instance.length - 1]?.id || ''
      : actData.instance?.id || '';

    const tier = AGENCY_PRODUCT_IDS.has(match.productId) ? 'agency' : 'pro';
    return {
      valid: true,
      provider: 'creem',
      tier,
      productId: match.productId,
      instanceId: resolvedInstance || instanceId,
    };
  } catch (err) {
    return { valid: false, reason: `Creem verification error: ${err?.message || err}` };
  }
}

/**
 * Unified verifier: checks local HMAC keys (`CITEREADY-...`) first, then Creem native License Keys.
 */
export async function verifyAnyLicense(
  key,
  { secret, creemApiKey = '', instanceId = '', instanceName = 'crismon-app', product = '', fetchImpl = globalThis.fetch } = {}
) {
  const trimmed = String(key || '').trim();
  if (!trimmed) return { valid: false, reason: 'Missing license key' };

  if (trimmed.startsWith('CITEREADY-')) {
    return verifyLicenseKey(trimmed, secret);
  }
  if (creemApiKey) {
    return verifyCreemLicense(trimmed, { creemApiKey, instanceId, instanceName, product, fetchImpl });
  }
  return { valid: false, reason: 'Invalid license key' };
}

