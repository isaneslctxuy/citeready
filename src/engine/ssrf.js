/**
 * Strict URL validation and SSRF protection for public web auditing.
 * Blocks private networks, loopback, link-local, cloud metadata endpoints,
 * and non-HTTP(S) protocols. Works in both Node.js and Cloudflare Workers.
 */

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '169.254.169.254',
  '0.0.0.0',
  '[::]',
  '[::1]',
]);

/**
 * Checks whether an IPv4 string belongs to a private, loopback, or reserved range.
 * @param {string} ip
 * @returns {boolean}
 */
export function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/**
 * Checks whether an IPv6 literal is private, loopback, or link-local.
 * @param {string} host
 * @returns {boolean}
 */
export function isPrivateIPv6(host) {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean.includes(':')) return false;
  if (clean === '::' || clean === '::1') return true;
  if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
  if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice(7);
    if (isPrivateIPv4(mapped)) return true;
  }
  return false;
}

/**
 * Normalizes and validates a user-supplied URL for safe external auditing.
 * @param {string} rawInput
 * @returns {{ ok: true, url: URL } | { ok: false, error: string }}
 */
export function validateAuditUrl(rawInput) {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'URL must be a non-empty string.' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: 'Please enter a valid website URL (max 2048 characters).' };
  }

  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, error: 'Invalid URL format. Example: https://example.com' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTP and HTTPS websites can be audited.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs containing embedded credentials are not allowed.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || !hostname.includes('.') && !hostname.includes(':')) {
    return { ok: false, error: 'Please provide a public domain name (e.g. example.com).' };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    return { ok: false, error: 'Private, local, or internal hostnames cannot be audited.' };
  }

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) && isPrivateIPv4(hostname)) {
    return { ok: false, error: 'Private or reserved IPv4 addresses are blocked for security.' };
  }

  if (isPrivateIPv6(hostname)) {
    return { ok: false, error: 'Private or loopback IPv6 addresses are blocked for security.' };
  }

  // Restrict to standard web ports to prevent internal port scanning
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return { ok: false, error: 'Only standard web ports (80, 443) are supported.' };
  }

  return { ok: true, url: parsed };
}
