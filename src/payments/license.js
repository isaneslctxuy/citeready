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
      tier: tier.toLowerCase(),
      email: parsed.e || '',
      orderId: parsed.o || '',
      issuedAt: parsed.iat || 0,
    };
  } catch {
    return { valid: false, reason: 'Corrupted payload' };
  }
}
