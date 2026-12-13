#!/usr/bin/env node
/**
 * CiteReady CLI — Instant 10-second client deliverable generator.
 * Usage:
 *   npm run audit -- https://example.com --lang zh --out ./deliverables --brand "YourStudio"
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { runGeoAudit } from '../src/engine/auditor.js';
import { buildFixKitFiles } from '../src/engine/fixGenerator.js';
import { buildZip } from '../src/engine/zipBuilder.js';

function parseArgs(argv) {
  const args = { url: '', lang: 'zh', out: './deliverables', brand: 'CiteReady' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lang' && argv[i + 1]) args.lang = argv[++i];
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (a === '--brand' && argv[i + 1]) args.brand = argv[++i];
    else if (!a.startsWith('--') && !args.url) args.url = a;
  }
  return args;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.url) {
    console.error('Usage: npm run audit -- <https://target-site.com> [--lang zh|en] [--out ./deliverables] [--brand Name]');
    process.exit(1);
  }

  console.log(`[CiteReady CLI] Auditing ${opts.url} (${opts.lang})...`);
  const audit = await runGeoAudit(opts.url);
  const files = buildFixKitFiles(audit, { lang: opts.lang, brandName: opts.brand });
  const zipBytes = buildZip(files);

  const safeHost = audit.meta.hostname.replace(/[^a-z0-9.-]/gi, '_');
  const outDir = path.resolve(opts.out, `${safeHost}-${audit.meta.auditedAt.slice(0, 10)}`);
  await fs.mkdir(outDir, { recursive: true });

  for (const file of files) {
    await fs.writeFile(path.join(outDir, file.name), file.content, 'utf8');
  }
  const zipPath = path.join(outDir, `citeready-fix-kit-${safeHost}.zip`);
  await fs.writeFile(zipPath, zipBytes);

  console.log(`\nDone! Score: ${audit.score}/100 (Grade ${audit.grade})`);
  for (const p of audit.pillars) {
    console.log(`  - ${p.label[opts.lang === 'zh' ? 'zh' : 'en']}: ${p.score}/${p.maxScore} (${p.pct}%)`);
  }
  console.log(`\nClient deliverables saved to:\n  ${outDir}`);
  console.log(`  ZIP package: ${zipPath}`);
}

main().catch((err) => {
  console.error('[CiteReady CLI] Error:', err.message);
  process.exit(1);
});
