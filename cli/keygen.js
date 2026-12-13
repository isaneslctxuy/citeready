#!/usr/bin/env node
/**
 * CiteReady Operator License Key Generator.
 * Usage:
 *   LICENSE_SECRET="your-secret-at-least-16-chars" npm run keygen -- --email buyer@example.com --tier pro
 */

import { issueLicenseKey } from '../src/payments/license.js';

function parseArgs(argv) {
  const args = { email: '', tier: 'pro', orderId: `MANUAL-${Date.now()}` };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--email' && argv[i + 1]) args.email = argv[++i];
    else if (a === '--tier' && argv[i + 1]) args.tier = argv[++i];
    else if (a === '--order' && argv[i + 1]) args.orderId = argv[++i];
  }
  return args;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const secret = process.env.LICENSE_SECRET || 'citeready-dev-secret-change-me-in-prod-2026';
  if (!opts.email) {
    console.error('Usage: LICENSE_SECRET="..." npm run keygen -- --email buyer@example.com [--tier pro|agency] [--order ID]');
    process.exit(1);
  }
  const key = await issueLicenseKey(opts, secret);
  console.log(key);
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
