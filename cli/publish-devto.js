#!/usr/bin/env node
/**
 * Official Dev.to REST API One-Command Publisher (zero dependencies).
 * Get your free API key in 10 seconds at: https://dev.to/settings/extensions
 *
 * Usage (Draft first - safest):
 *   DEVTO_API_KEY="your_key" node cli/publish-devto.js --file docs/devto_article_en.md
 *
 * Usage (Publish live immediately):
 *   DEVTO_API_KEY="your_key" node cli/publish-devto.js --file docs/devto_article_en.md --publish
 */

import fs from 'node:fs/promises';
import path from 'node:path';

function parseFrontmatter(md) {
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: md };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    meta[k] = v;
  }
  return { meta, body: match[2].trim() };
}

async function main() {
  const args = process.argv.slice(2);
  let fileArg = 'docs/devto_article_en.md';
  let publish = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file' && args[i + 1]) fileArg = args[++i];
    if (args[i] === '--publish') publish = true;
  }

  const apiKey = process.env.DEVTO_API_KEY || '';
  if (!apiKey) {
    console.error('Missing DEVTO_API_KEY. Create one at https://dev.to/settings/extensions and run:');
    console.error('  DEVTO_API_KEY="your_key" node cli/publish-devto.js --file docs/devto_article_en.md --publish');
    process.exit(1);
  }

  const raw = await fs.readFile(path.resolve(fileArg), 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const tags = (meta.tags || 'webdev,seo,node,opensource')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .slice(0, 4);

  const payload = {
    article: {
      title: meta.title || 'Why 70% of Indie Websites Are Invisible to ChatGPT Search & Perplexity',
      published: publish,
      body_markdown: body,
      tags,
      canonical_url: meta.canonical_url || 'https://citeready.crismon.studio',
    },
  };

  console.log(`[Dev.to Publisher] Sending article (${publish ? 'LIVE' : 'DRAFT'})...`);
  const res = await fetch('https://dev.to/api/articles', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': apiKey,
      'User-Agent': 'CiteReadyPublisher/1.0',
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`[Dev.to Publisher] Failed (HTTP ${res.status}):`, data);
    process.exit(1);
  }

  console.log('✅ Published successfully!');
  console.log('   URL:', data.url);
  console.log('   ID: ', data.id);
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
