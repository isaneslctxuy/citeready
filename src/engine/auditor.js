/**
 * CiteReady 26-Point AI Search Readiness (GEO/AEO) Deterministic Audit Engine.
 * Zero paid API calls — works identically in Node 22 and Cloudflare Workers.
 */

import { validateAuditUrl } from './ssrf.js';
import { evaluateAllAiCrawlers } from './robotsParser.js';
import { analyzeHtml } from './htmlParser.js';

const USER_AGENT = 'CiteReadyBot/1.0 (+https://citeready.dev; AI Search Readiness Auditor)';
const MAX_BODY_BYTES = 1_500_000; // 1.5 MB cap for safety

async function safeFetchText(url, fetchImpl, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    const ttfbMs = Date.now() - startedAt;
    const contentType = res.headers.get('content-type') || '';
    const xRobotsTag = (res.headers.get('x-robots-tag') || '').toLowerCase();
    const rawText = await res.text();
    const text = rawText.length > MAX_BODY_BYTES ? rawText.slice(0, MAX_BODY_BYTES) : rawText;

    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url || url,
      contentType,
      xRobotsTag,
      ttfbMs,
      text,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      contentType: '',
      xRobotsTag: '',
      ttfbMs: Date.now() - startedAt,
      text: '',
      error: err?.name === 'AbortError' ? 'Request timed out' : String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function validateLlmsTxtSpec(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return { valid: false, hasH1: false, hasSummary: false, hasH2: false, linkCount: 0 };
  }
  const hasH1 = /^#\s+.+/m.test(trimmed);
  const hasSummary = /^>\s+.+/m.test(trimmed);
  const hasH2 = /^##\s+.+/m.test(trimmed);
  const linkCount = (trimmed.match(/\[[^\]]+\]\(https?:\/\/[^)]+\)/g) || []).length;
  const looksLikeHtml = /<!doctype html|<html\b/i.test(trimmed.slice(0, 300));

  return {
    valid: !looksLikeHtml && hasH1 && (hasSummary || hasH2) && linkCount >= 1,
    looksLikeHtml,
    hasH1,
    hasSummary,
    hasH2,
    linkCount,
  };
}

function countSitemapUrls(xmlText) {
  const text = String(xmlText || '');
  if (!/<(urlset|sitemapindex)\b/i.test(text)) return 0;
  return (text.match(/<loc>/gi) || []).length;
}

function computeGrade(score) {
  if (score >= 92) return 'A+';
  if (score >= 85) return 'A';
  if (score >= 76) return 'B+';
  if (score >= 68) return 'B';
  if (score >= 56) return 'C';
  if (score >= 42) return 'D';
  return 'F';
}

function makeCheck({
  id,
  pillar,
  weight,
  status, // 'pass' | 'warn' | 'fail'
  titleEn,
  titleZh,
  detailEn,
  detailZh,
  fixEn,
  fixZh,
  priority = 'P1',
}) {
  const earned = status === 'pass' ? weight : status === 'warn' ? Math.round(weight * 0.5) : 0;
  return {
    id,
    pillar,
    weight,
    earned,
    status,
    priority,
    title: { en: titleEn, zh: titleZh },
    detail: { en: detailEn, zh: detailZh },
    fix: { en: fixEn, zh: fixZh },
  };
}

/**
 * Execute the full 26-point AI Search Readiness (GEO/AEO) audit.
 * @param {string} rawUrl
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function runGeoAudit(rawUrl, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs || 8500;

  const validated = validateAuditUrl(rawUrl);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const targetUrl = validated.url;
  const origin = targetUrl.origin;

  // Fetch main page + discovery assets concurrently
  const [pageRes, robotsRes, llmsRes, llmsFullRes, sitemapRes] = await Promise.all([
    safeFetchText(targetUrl.toString(), fetchImpl, timeoutMs),
    safeFetchText(`${origin}/robots.txt`, fetchImpl, Math.min(timeoutMs, 5000)),
    safeFetchText(`${origin}/llms.txt`, fetchImpl, Math.min(timeoutMs, 5000)),
    safeFetchText(`${origin}/llms-full.txt`, fetchImpl, Math.min(timeoutMs, 5000)),
    safeFetchText(`${origin}/sitemap.xml`, fetchImpl, Math.min(timeoutMs, 5000)),
  ]);

  if (!pageRes.ok && pageRes.status === 0) {
    throw new Error(`Could not reach ${targetUrl.toString()}: ${pageRes.error}`);
  }

  const finalUrlObj = (() => {
    try {
      return new URL(pageRes.finalUrl || targetUrl.toString());
    } catch {
      return targetUrl;
    }
  })();

  const html = analyzeHtml(pageRes.text, finalUrlObj.toString());
  const robotsOk = robotsRes.ok && !/<!doctype html|<html\b/i.test(robotsRes.text.slice(0, 200));
  const crawlerEval = evaluateAllAiCrawlers(robotsOk ? robotsRes.text : '', finalUrlObj.pathname || '/');
  const llmsSpec = llmsRes.ok ? validateLlmsTxtSpec(llmsRes.text) : { valid: false, looksLikeHtml: false, hasH1: false, hasSummary: false, hasH2: false, linkCount: 0 };
  const llmsFullValid = llmsFullRes.ok && !/<!doctype html|<html\b/i.test(llmsFullRes.text.slice(0, 200)) && llmsFullRes.text.trim().length > 100;
  const sitemapUrlCount = sitemapRes.ok ? countSitemapUrls(sitemapRes.text) : 0;

  const checks = [];

  // =========================================================================
  // PILLAR 1: AI Crawler Access & Governance (6 checks, 25 points)
  // =========================================================================
  const byId = Object.fromEntries(crawlerEval.bots.map((b) => [b.id, b]));

  checks.push(
    makeCheck({
      id: 'robots_present',
      pillar: 'crawlers',
      weight: 4,
      priority: 'P1',
      status: robotsOk ? 'pass' : 'fail',
      titleEn: 'robots.txt is reachable and valid',
      titleZh: 'robots.txt 可正常访问且格式有效',
      detailEn: robotsOk
        ? `Found valid /robots.txt (${robotsRes.text.length} bytes).`
        : `Missing or invalid /robots.txt (HTTP ${robotsRes.status}).`,
      detailZh: robotsOk
        ? `检测到有效 /robots.txt（${robotsRes.text.length} 字节）。`
        : `未找到有效 /robots.txt（HTTP ${robotsRes.status}）。`,
      fixEn: 'Publish a clean /robots.txt at your domain root explicitly defining AI search crawler policies and Sitemap location.',
      fixZh: '在网站根目录部署规范的 /robots.txt，明确声明 AI 搜索爬虫策略及 Sitemap 地址。',
    })
  );

  const oaiAllowed = byId['OAI-SearchBot'].allowed && byId['ChatGPT-User'].allowed;
  checks.push(
    makeCheck({
      id: 'openai_search_access',
      pillar: 'crawlers',
      weight: 5,
      priority: 'P0',
      status: oaiAllowed ? 'pass' : 'fail',
      titleEn: 'ChatGPT Search crawlers allowed (OAI-SearchBot & ChatGPT-User)',
      titleZh: '允许 ChatGPT 搜索爬虫抓取（OAI-SearchBot & ChatGPT-User）',
      detailEn: oaiAllowed
        ? 'Both OAI-SearchBot and ChatGPT-User are allowed to index and cite this URL.'
        : 'One or more OpenAI search bots are blocked by robots.txt — ChatGPT Search cannot cite your pages.',
      detailZh: oaiAllowed
        ? 'OAI-SearchBot 与 ChatGPT-User 均被允许访问，可被 ChatGPT 搜索引用。'
        : 'robots.txt 拦截了 OpenAI 搜索爬虫，导致 ChatGPT 搜索无法抓取与引用你的页面。',
      fixEn: 'Add explicit `User-agent: OAI-SearchBot` and `User-agent: ChatGPT-User` with `Allow: /` in robots.txt.',
      fixZh: '在 robots.txt 中显式添加 `User-agent: OAI-SearchBot` 与 `ChatGPT-User` 并设置 `Allow: /`。',
    })
  );

  const perplexityAllowed = byId['PerplexityBot'].allowed;
  checks.push(
    makeCheck({
      id: 'perplexity_access',
      pillar: 'crawlers',
      weight: 4,
      priority: 'P0',
      status: perplexityAllowed ? 'pass' : 'fail',
      titleEn: 'PerplexityBot allowed to index content',
      titleZh: '允许 PerplexityBot 抓取索引',
      detailEn: perplexityAllowed
        ? 'PerplexityBot has access to this page.'
        : `PerplexityBot is blocked (${byId['PerplexityBot'].matchedRule}).`,
      detailZh: perplexityAllowed
        ? 'PerplexityBot 可正常抓取当前页面。'
        : `PerplexityBot 被拦截（命中规则：${byId['PerplexityBot'].matchedRule}）。`,
      fixEn: 'Allow `PerplexityBot` in robots.txt so Perplexity AI can cite your brand in live answers.',
      fixZh: '在 robots.txt 中放行 `PerplexityBot`，让 Perplexity AI 能够在实时回答中引用你的站点。',
    })
  );

  const claudeAllowed = byId['ClaudeBot'].allowed && byId['Claude-SearchBot'].allowed;
  checks.push(
    makeCheck({
      id: 'claude_access',
      pillar: 'crawlers',
      weight: 4,
      priority: 'P0',
      status: claudeAllowed ? 'pass' : byId['Claude-SearchBot'].allowed ? 'warn' : 'fail',
      titleEn: 'Anthropic Claude crawlers allowed (Claude-SearchBot / ClaudeBot)',
      titleZh: '允许 Anthropic Claude 爬虫访问',
      detailEn: claudeAllowed
        ? 'Claude-SearchBot and ClaudeBot are both permitted.'
        : 'Claude crawler access is restricted in robots.txt.',
      detailZh: claudeAllowed
        ? 'Claude-SearchBot 与 ClaudeBot 均可正常抓取。'
        : 'robots.txt 限制了 Claude 系列爬虫访问。',
      fixEn: 'Add `User-agent: Claude-SearchBot` with `Allow: /` to ensure visibility in Claude web search.',
      fixZh: '在 robots.txt 中添加 `User-agent: Claude-SearchBot` 与 `Allow: /` 以确保被 Claude 搜索收录。',
    })
  );

  const googleAiAllowed = byId['Google-Extended'].allowed;
  checks.push(
    makeCheck({
      id: 'google_ai_policy',
      pillar: 'crawlers',
      weight: 4,
      priority: 'P1',
      status: googleAiAllowed ? 'pass' : 'warn',
      titleEn: 'Explicit AI crawler governance & Google-Extended clarity',
      titleZh: 'AI 爬虫分级治理清晰（Google-Extended / 训练与搜索分离）',
      detailEn:
        crawlerEval.explicitAiRulesCount > 0
          ? `Found ${crawlerEval.explicitAiRulesCount} explicit AI crawler rule(s); Google-Extended is ${googleAiAllowed ? 'allowed' : 'blocked'}.`
          : 'No explicit AI bot rules in robots.txt (falling back to wildcard `*`).',
      detailZh:
        crawlerEval.explicitAiRulesCount > 0
          ? `检测到 ${crawlerEval.explicitAiRulesCount} 条显式 AI 爬虫规则；Google-Extended 状态：${googleAiAllowed ? '允许' : '禁止'}。`
          : 'robots.txt 未显式配置 AI 爬虫规则（当前仅回退到通配符 `*`）。',
      fixEn: 'Explicitly separate AI Search bots (Allow) from optional Training bots in robots.txt for intentional governance.',
      fixZh: '建议在 robots.txt 中显式区分「AI 搜索引用爬虫（放行）」与「模型训练爬虫（按需放行或限制）」。',
    })
  );

  const blockedByDirectives =
    /\b(noindex|noai|noimageai)\b/.test(pageRes.xRobotsTag) ||
    /\b(noindex|noai|noimageai)\b/.test(html.robotsMeta) ||
    /\b(noindex|noai)\b/.test(html.googlebotMeta);

  checks.push(
    makeCheck({
      id: 'no_ai_meta_blocks',
      pillar: 'crawlers',
      weight: 4,
      priority: 'P0',
      status: blockedByDirectives ? 'fail' : 'pass',
      titleEn: 'No blocking X-Robots-Tag or meta noindex/noai directives',
      titleZh: '无拦截性 X-Robots-Tag 或 meta noindex/noai 指令',
      detailEn: blockedByDirectives
        ? `Detected restrictive indexing directive (X-Robots-Tag: "${pageRes.xRobotsTag || 'none'}", meta robots: "${html.robotsMeta || 'none'}").`
        : 'No restrictive noindex or noai directives detected in HTTP headers or HTML meta tags.',
      detailZh: blockedByDirectives
        ? `检测到限制收录的指令（X-Robots-Tag: "${pageRes.xRobotsTag || '无'}", meta robots: "${html.robotsMeta || '无'}"）。`
        : 'HTTP 响应头与 HTML meta 标签均未发现阻碍 AI 索引的 noindex/noai 指令。',
      fixEn: 'Remove `noindex` and `noai` from public marketing, docs, and product pages you want AI search engines to cite.',
      fixZh: '从希望被 AI 搜索引用的官网、文档和产品页移除 `noindex` 或 `noai` 指令。',
    })
  );

  // =========================================================================
  // PILLAR 2: llms.txt & AI Discovery Assets (5 checks, 25 points)
  // =========================================================================
  const llmsFound = llmsRes.ok && !llmsSpec.looksLikeHtml && llmsRes.text.trim().length > 20;
  checks.push(
    makeCheck({
      id: 'llms_txt_exists',
      pillar: 'llms',
      weight: 8,
      priority: 'P0',
      status: llmsFound ? 'pass' : 'fail',
      titleEn: '/llms.txt exists at domain root',
      titleZh: '根目录已部署 /llms.txt 标准文件',
      detailEn: llmsFound
        ? `Found /llms.txt (${llmsRes.text.length} chars, ${llmsSpec.linkCount} Markdown links).`
        : `No valid /llms.txt found at ${origin}/llms.txt (HTTP ${llmsRes.status}).`,
      detailZh: llmsFound
        ? `检测到 /llms.txt（${llmsRes.text.length} 字符，包含 ${llmsSpec.linkCount} 个 Markdown 链接）。`
        : `在 ${origin}/llms.txt 未发现有效文件（HTTP ${llmsRes.status}）。`,
      fixEn: 'Deploy a structured /llms.txt file (included in CiteReady Fix Kit) so AI agents immediately understand your core pages and pricing.',
      fixZh: '在网站根目录部署符合 llmstxt.org 规范的 /llms.txt（CiteReady 修复包已为你自动生成），帮助 AI 引擎秒懂你的核心页面与定价。',
    })
  );

  checks.push(
    makeCheck({
      id: 'llms_txt_spec',
      pillar: 'llms',
      weight: 6,
      priority: 'P1',
      status: llmsSpec.valid ? 'pass' : llmsFound ? 'warn' : 'fail',
      titleEn: '/llms.txt follows llmstxt.org Markdown structure',
      titleZh: '/llms.txt 符合 llmstxt.org 结构规范（H1 + 摘要 + H2 链接列表）',
      detailEn: llmsSpec.valid
        ? 'Valid H1 title, summary/sections, and structured Markdown links.'
        : llmsFound
        ? `Partial structure: H1=${llmsSpec.hasH1}, blockquote=${llmsSpec.hasSummary}, H2=${llmsSpec.hasH2}, links=${llmsSpec.linkCount}.`
        : 'Cannot verify spec because /llms.txt is missing.',
      detailZh: llmsSpec.valid
        ? '包含规范的 H1 标题、摘要/分组及结构化 Markdown 链接。'
        : llmsFound
        ? `结构不完整：H1=${llmsSpec.hasH1}，引用摘要=${llmsSpec.hasSummary}，H2 分组=${llmsSpec.hasH2}，链接数=${llmsSpec.linkCount}。`
        : '由于缺少 /llms.txt，无法通过结构规范校验。',
      fixEn: 'Structure /llms.txt with `# Brand Name`, `> One-line factual summary`, and `## Core Pages` bullet links.',
      fixZh: '按 `# 品牌名`、`> 一句话核心定位`、`## 核心页面` 列表格式完善 /llms.txt。',
    })
  );

  const llmsCleanMime = llmsFound && /text\/(plain|markdown)/i.test(llmsRes.contentType);
  checks.push(
    makeCheck({
      id: 'llms_txt_mime',
      pillar: 'llms',
      weight: 3,
      priority: 'P2',
      status: llmsCleanMime ? 'pass' : llmsFound ? 'warn' : 'fail',
      titleEn: '/llms.txt served with text/plain or text/markdown MIME type',
      titleZh: '/llms.txt 使用正确的 text/plain 或 text/markdown 响应头',
      detailEn: llmsFound
        ? `Content-Type: ${llmsRes.contentType || 'unspecified'}.`
        : 'Missing /llms.txt.',
      detailZh: llmsFound
        ? `当前 Content-Type: ${llmsRes.contentType || '未声明'}。`
        : '缺少 /llms.txt 文件。',
      fixEn: 'Serve /llms.txt with `Content-Type: text/markdown; charset=utf-8` or `text/plain; charset=utf-8`.',
      fixZh: '为 /llms.txt 配置 `Content-Type: text/markdown; charset=utf-8` 或 `text/plain; charset=utf-8`。',
    })
  );

  checks.push(
    makeCheck({
      id: 'llms_full_txt',
      pillar: 'llms',
      weight: 4,
      priority: 'P2',
      status: llmsFullValid ? 'pass' : 'fail',
      titleEn: '/llms-full.txt comprehensive context file available',
      titleZh: '提供 /llms-full.txt 深度文档上下文文件',
      detailEn: llmsFullValid
        ? `Found /llms-full.txt (${llmsFullRes.text.length} chars) for deep AI ingestion.`
        : 'No /llms-full.txt detected (optional but strongly recommended for SaaS, docs, and e-commerce catalogs).',
      detailZh: llmsFullValid
        ? `检测到 /llms-full.txt（${llmsFullRes.text.length} 字符），便于大模型一次性读取完整产品资料。`
        : '未检测到 /llms-full.txt（对 SaaS、文档站与独立站产品目录加分极高）。',
      fixEn: 'Publish /llms-full.txt concatenating key product specs, pricing FAQ, and documentation in clean Markdown.',
      fixZh: '发布 /llms-full.txt，将核心产品规格、定价 FAQ 与关键说明整合为纯净 Markdown。',
    })
  );

  const sitemapDeclared = crawlerEval.sitemaps.length > 0;
  checks.push(
    makeCheck({
      id: 'sitemap_xml',
      pillar: 'llms',
      weight: 4,
      priority: 'P1',
      status: sitemapUrlCount > 0 && sitemapDeclared ? 'pass' : sitemapUrlCount > 0 || sitemapDeclared ? 'warn' : 'fail',
      titleEn: 'XML Sitemap reachable and declared in robots.txt',
      titleZh: 'sitemap.xml 可访问且已在 robots.txt 中声明',
      detailEn:
        sitemapUrlCount > 0
          ? `Found /sitemap.xml with ${sitemapUrlCount} URLs; ${sitemapDeclared ? 'declared' : 'NOT declared'} in robots.txt.`
          : `No valid /sitemap.xml at root; robots.txt declares ${crawlerEval.sitemaps.length} sitemap(s).`,
      detailZh:
        sitemapUrlCount > 0
          ? `检测到 /sitemap.xml（包含 ${sitemapUrlCount} 条 URL）；robots.txt 中${sitemapDeclared ? '已声明' : '未声明'}。`
          : `根目录未检测到有效 /sitemap.xml；robots.txt 中声明了 ${crawlerEval.sitemaps.length} 个 sitemap。`,
      fixEn: 'Generate /sitemap.xml and add `Sitemap: https://yourdomain.com/sitemap.xml` to /robots.txt.',
      fixZh: '生成 /sitemap.xml 并在 /robots.txt 末尾添加 `Sitemap: https://你的域名/sitemap.xml`。',
    })
  );

  // =========================================================================
  // PILLAR 3: Structured Data & Entity Graph (6 checks, 25 points)
  // =========================================================================
  const hasJsonLd = html.jsonLd.count > 0;
  checks.push(
    makeCheck({
      id: 'jsonld_present',
      pillar: 'schema',
      weight: 6,
      priority: 'P0',
      status: hasJsonLd && html.jsonLd.errors.length === 0 ? 'pass' : hasJsonLd ? 'warn' : 'fail',
      titleEn: 'Valid JSON-LD structured data present',
      titleZh: '页面包含有效的 JSON-LD 结构化数据',
      detailEn: hasJsonLd
        ? `Found ${html.jsonLd.count} JSON-LD block(s) with types: ${html.jsonLd.types.join(', ') || 'untyped'}.${html.jsonLd.errors.length ? ` (${html.jsonLd.errors.length} parse error(s))` : ''}`
        : 'No `<script type="application/ld+json">` found. AI engines rely heavily on Schema.org entities to verify facts.',
      detailZh: hasJsonLd
        ? `检测到 ${html.jsonLd.count} 块 JSON-LD，实体类型：${html.jsonLd.types.join(', ') || '未声明'}。${html.jsonLd.errors.length ? `（存在 ${html.jsonLd.errors.length} 处解析错误）` : ''}`
        : '未检测到 `<script type="application/ld+json">`。AI 搜索引擎强依赖 Schema.org 实体图谱来核验品牌与产品事实。',
      fixEn: 'Embed a validated JSON-LD `@graph` block inside `<head>` (ready-to-paste code included in CiteReady Fix Kit).',
      fixZh: '在 `<head>` 中嵌入合法的 JSON-LD `@graph` 代码块（CiteReady 修复包已自动为你定制生成）。',
    })
  );

  const hasOrgOrPerson = html.jsonLd.types.some((t) => /^(Organization|Corporation|LocalBusiness|Person|Brand)$/i.test(t));
  checks.push(
    makeCheck({
      id: 'schema_org_entity',
      pillar: 'schema',
      weight: 4,
      priority: 'P1',
      status: hasOrgOrPerson ? 'pass' : 'fail',
      titleEn: 'Organization / Brand entity Schema defined',
      titleZh: '已定义 Organization / 品牌主体 Schema',
      detailEn: hasOrgOrPerson
        ? 'Organization/Person entity found in JSON-LD.'
        : 'Missing Organization or Brand entity schema.',
      detailZh: hasOrgOrPerson
        ? '已在 JSON-LD 中定义 Organization / Brand 主体。'
        : '缺少 Organization 或 Brand 品牌主体声明。',
      fixEn: 'Add an `Organization` node with `name`, `url`, `logo`, and `description` to anchor your brand entity.',
      fixZh: '添加包含 `name`、`url`、`logo`、`description` 的 `Organization` 节点，锚定品牌实体。',
    })
  );

  const hasCoreOfferSchema = html.jsonLd.types.some((t) =>
    /^(SoftwareApplication|WebApplication|Product|Service|Article|BlogPosting|TechArticle|WebSite|Course)$/i.test(t)
  );
  checks.push(
    makeCheck({
      id: 'schema_core_type',
      pillar: 'schema',
      weight: 4,
      priority: 'P1',
      status: hasCoreOfferSchema ? 'pass' : 'fail',
      titleEn: 'Core offering Schema (Product / SoftwareApplication / Article / WebSite)',
      titleZh: '已定义核心业务 Schema（Product / SoftwareApplication / Article 等）',
      detailEn: hasCoreOfferSchema
        ? `Detected business-relevant schema type(s): ${html.jsonLd.types.join(', ')}.`
        : 'No Product, SoftwareApplication, Service, Article, or WebSite schema detected.',
      detailZh: hasCoreOfferSchema
        ? `检测到业务相关 Schema：${html.jsonLd.types.join(', ')}。`
        : '未检测到 Product、SoftwareApplication、Service、Article 或 WebSite 结构化标记。',
      fixEn: 'Add `SoftwareApplication` or `Product` schema (including `offers` pricing) so AI shopping/search agents quote accurate prices.',
      fixZh: '添加 `SoftwareApplication` 或 `Product` Schema（含 `offers` 价格字段），让 AI 搜索能准确引用你的定价与卖点。',
    })
  );

  const hasFaqOrHowTo = html.jsonLd.types.some((t) => /^(FAQPage|HowTo|QAPage)$/i.test(t));
  checks.push(
    makeCheck({
      id: 'schema_faq_qa',
      pillar: 'schema',
      weight: 4,
      priority: 'P1',
      status: hasFaqOrHowTo ? 'pass' : 'fail',
      titleEn: 'FAQPage / HowTo Q&A Schema for direct AI answers',
      titleZh: '配置 FAQPage / HowTo 问答 Schema 便于 AI 直接摘录',
      detailEn: hasFaqOrHowTo
        ? 'Detected FAQPage/HowTo structured Q&A markup.'
        : 'No FAQPage or HowTo schema found. Q&A pairs are one of the highest-cited formats in ChatGPT & Perplexity.',
      detailZh: hasFaqOrHowTo
        ? '已检测到 FAQPage / HowTo 问答结构化数据。'
        : '未检测到 FAQPage 或 HowTo 标记。问答对是 ChatGPT 和 Perplexity 引用率最高的格式之一。',
      fixEn: 'Add 4–6 factual buyer questions in both visible HTML and `FAQPage` JSON-LD.',
      fixZh: '在页面与 `FAQPage` JSON-LD 中补充 4–6 个买家高频问答（定价、适用人群、核心差异等）。',
    })
  );

  const hasSameAs = html.jsonLd.sameAs.length > 0;
  checks.push(
    makeCheck({
      id: 'schema_sameas',
      pillar: 'schema',
      weight: 4,
      priority: 'P2',
      status: hasSameAs ? 'pass' : 'fail',
      titleEn: 'Entity disambiguation via sameAs authority links',
      titleZh: '通过 sameAs 关联权威外链（GitHub/LinkedIn/X/Wikidata）',
      detailEn: hasSameAs
        ? `Found ${html.jsonLd.sameAs.length} sameAs authority link(s).`
        : 'No `sameAs` links in JSON-LD to connect your brand with external profiles (GitHub, X, LinkedIn, Crunchbase).',
      detailZh: hasSameAs
        ? `检测到 ${html.jsonLd.sameAs.length} 条 sameAs 权威身份链接。`
        : 'JSON-LD 中缺少 `sameAs` 外链，AI 难以把你的官网与 GitHub、X、LinkedIn 等权威实体对齐。',
      fixEn: 'Add a `sameAs` array to your Organization schema linking official social, GitHub, and directory profiles.',
      fixZh: '在 Organization Schema 中补充 `sameAs` 数组，关联官方 GitHub、X、LinkedIn 等主页。',
    })
  );

  const hasFreshness = html.jsonLd.hasDateModified || html.jsonLd.hasDatePublished || html.semantic.timeTagCount > 0;
  checks.push(
    makeCheck({
      id: 'freshness_authorship',
      pillar: 'schema',
      weight: 3,
      priority: 'P2',
      status: hasFreshness && html.jsonLd.hasAuthor ? 'pass' : hasFreshness || html.jsonLd.hasAuthor ? 'warn' : 'fail',
      titleEn: 'Freshness & authorship signals (dateModified / author / <time>)',
      titleZh: '具备内容时效性与作者溯源信号（dateModified / author）',
      detailEn: `Freshness signal: ${hasFreshness ? 'Yes' : 'No'}; Author metadata: ${html.jsonLd.hasAuthor ? 'Yes' : 'No'}.`,
      detailZh: `更新时间信号：${hasFreshness ? '有' : '无'}；作者溯源信号：${html.jsonLd.hasAuthor ? '有' : '无'}。`,
      fixEn: 'Include `dateModified`, `datePublished`, and `author` fields in JSON-LD or `<time>` tags — AI engines strongly favor fresh sources.',
      fixZh: '在 JSON-LD 或页面 `<time>` 标签中标明 `dateModified` 更新时间与作者信息，AI 搜索明显偏好新鲜信源。',
    })
  );

  // =========================================================================
  // PILLAR 4: Answer-Engine Extractability & Technical SEO (9 checks, 25 pts)
  // =========================================================================
  const ssrPass = !html.content.looksLikeEmptyCsr && html.content.charCount >= 400;
  const ssrWarn = !html.content.looksLikeEmptyCsr && html.content.charCount >= 180;
  checks.push(
    makeCheck({
      id: 'ssr_extractable_text',
      pillar: 'content',
      weight: 5,
      priority: 'P0',
      status: ssrPass ? 'pass' : ssrWarn ? 'warn' : 'fail',
      titleEn: 'Server-rendered content extractable without JavaScript',
      titleZh: '服务端直出正文内容（无需执行 JS 即可被 AI 爬虫提取）',
      detailEn: html.content.looksLikeEmptyCsr
        ? `Empty client-side JS shell detected (only ${html.content.charCount} visible chars in raw HTML). Most AI bots do not execute heavy JS.`
        : `Extracted ${html.content.wordCount} words (${html.content.charCount} chars, ${html.content.textToHtmlRatio}% text-to-HTML ratio).`,
      detailZh: html.content.looksLikeEmptyCsr
        ? `检测到纯客户端渲染空壳（原始 HTML 仅 ${html.content.charCount} 字符）。绝大多数 AI 爬虫不会执行重型 JS。`
        : `原始 HTML 可直接提取 ${html.content.wordCount} 词（${html.content.charCount} 字符，文本占比 ${html.content.textToHtmlRatio}%）。`,
      fixEn: 'Enable SSR / SSG (Next.js, Astro, Cloudflare Pages static prerender) so core copy, pricing, and FAQs exist in initial HTML.',
      fixZh: '启用 SSR/SSG 预渲染，确保核心文案、功能卖点、价格与 FAQ 直接输出在初始 HTML 中。',
    })
  );

  const h1Ok = html.headings.h1.length === 1;
  const h2Ok = html.headings.h2.length >= 2;
  checks.push(
    makeCheck({
      id: 'heading_hierarchy',
      pillar: 'content',
      weight: 3,
      priority: 'P1',
      status: h1Ok && h2Ok ? 'pass' : h1Ok || h2Ok ? 'warn' : 'fail',
      titleEn: 'Clean heading hierarchy (single H1 + structured H2 sections)',
      titleZh: '清晰的标题层级结构（唯一 H1 + 多个 H2 章节）',
      detailEn: `Found ${html.headings.h1.length} H1, ${html.headings.h2.length} H2, ${html.headings.h3.length} H3 headings.`,
      detailZh: `检测到 ${html.headings.h1.length} 个 H1、${html.headings.h2.length} 个 H2、${html.headings.h3.length} 个 H3。`,
      fixEn: 'Use exactly one descriptive `<h1>` for the main value proposition and `<h2>` subheadings to segment topics clearly.',
      fixZh: '保持全页唯一且精准的 `<h1>`，并用 `<h2>` 清晰切分产品卖点、对比和常见问题。',
    })
  );

  const qHeadingsCount = html.questionHeadings.length;
  checks.push(
    makeCheck({
      id: 'question_headings',
      pillar: 'content',
      weight: 3,
      priority: 'P1',
      status: qHeadingsCount >= 2 ? 'pass' : qHeadingsCount === 1 ? 'warn' : 'fail',
      titleEn: 'Question-based headings for direct AEO citation',
      titleZh: '包含问题导向标题（适配 AEO 直接回答摘录）',
      detailEn:
        qHeadingsCount > 0
          ? `Found ${qHeadingsCount} question-style heading(s) (e.g., "${html.questionHeadings[0].slice(0, 60)}").`
          : 'No question-style headings (How/What/Why/FAQ) detected.',
      detailZh:
        qHeadingsCount > 0
          ? `检测到 ${qHeadingsCount} 个提问式标题（例如：“${html.questionHeadings[0].slice(0, 50)}”）。`
          : '未检测到提问式标题（如“如何/什么是/多少钱/FAQ”），不利于被答案引擎直接抽取段落。',
      fixEn: 'Turn 2–4 key subheadings into direct user questions followed by a concise 40–60 word factual answer.',
      fixZh: '将 2–4 个核心小标题改写为用户真实提问，并在标题下方紧跟 40–60 字的凝练事实型回答。',
    })
  );

  const structuredBlocks = html.semantic.listCount + html.semantic.tableCount;
  checks.push(
    makeCheck({
      id: 'scannable_lists_tables',
      pillar: 'content',
      weight: 2,
      priority: 'P2',
      status: structuredBlocks >= 2 && (html.semantic.hasMain || html.semantic.hasArticle) ? 'pass' : structuredBlocks >= 1 ? 'warn' : 'fail',
      titleEn: 'Semantic landmarks (<main>/<article>) and lists/tables',
      titleZh: '使用语义化标签（<main>/<article>）及列表/对比表格',
      detailEn: `<main>: ${html.semantic.hasMain ? 'Yes' : 'No'}, <article>: ${html.semantic.hasArticle ? 'Yes' : 'No'}, lists: ${html.semantic.listCount}, tables: ${html.semantic.tableCount}.`,
      detailZh: `<main>：${html.semantic.hasMain ? '有' : '无'}，<article>：${html.semantic.hasArticle ? '有' : '无'}，列表数：${html.semantic.listCount}，表格数：${html.semantic.tableCount}。`,
      fixEn: 'Wrap main content in `<main>`/`<article>` and add bullet lists or a comparison `<table>` — LLMs cite tabular specs heavily.',
      fixZh: '用 `<main>`/`<article>` 包裹正文，并加入参数/方案对比 `<table>` 与要点列表，大模型极易引用结构化表格。',
    })
  );

  const titleLen = html.title.length;
  const descLen = html.description.length;
  const metaGood = titleLen >= 12 && titleLen <= 75 && descLen >= 50 && descLen <= 175;
  const metaPartial = titleLen > 0 && descLen > 0;
  checks.push(
    makeCheck({
      id: 'title_meta_description',
      pillar: 'content',
      weight: 3,
      priority: 'P1',
      status: metaGood ? 'pass' : metaPartial ? 'warn' : 'fail',
      titleEn: 'Well-sized <title> and <meta description>',
      titleZh: '规范的 <title> 与 <meta description> 摘要',
      detailEn: `Title: ${titleLen} chars; Description: ${descLen} chars.`,
      detailZh: `标题长度：${titleLen} 字符；描述长度：${descLen} 字符。`,
      fixEn: 'Keep `<title>` between 25–65 chars and `<meta description>` between 80–160 chars with clear product + audience keywords.',
      fixZh: '建议 `<title>` 控制在 20–65 字符，`<meta description>` 控制在 70–160 字符并明确包含产品定位与目标受众。',
    })
  );

  checks.push(
    makeCheck({
      id: 'canonical_url',
      pillar: 'content',
      weight: 2,
      priority: 'P1',
      status: html.canonical ? 'pass' : 'fail',
      titleEn: 'Canonical URL declared to prevent duplicate citations',
      titleZh: '声明 Canonical 规范链接防止重复收录分散权重',
      detailEn: html.canonical ? `Canonical: ${html.canonical}` : 'Missing `<link rel="canonical">`.',
      detailZh: html.canonical ? `Canonical：${html.canonical}` : '缺少 `<link rel="canonical">` 标签。',
      fixEn: `Add \`<link rel="canonical" href="${finalUrlObj.origin}${finalUrlObj.pathname}">\` in \`<head>\`.`,
      fixZh: `在 \`<head>\` 中添加 \`<link rel="canonical" href="${finalUrlObj.origin}${finalUrlObj.pathname}">\`。`,
    })
  );

  const ogComplete = Boolean(html.og.title && html.og.description && html.og.image);
  const ogPartial = Boolean(html.og.title || html.og.description || html.twitterCard);
  checks.push(
    makeCheck({
      id: 'opengraph_social_meta',
      pillar: 'content',
      weight: 2,
      priority: 'P2',
      status: ogComplete ? 'pass' : ogPartial ? 'warn' : 'fail',
      titleEn: 'OpenGraph & Twitter Card metadata complete',
      titleZh: 'OpenGraph 与社交卡片元数据完整',
      detailEn: `og:title=${Boolean(html.og.title)}, og:description=${Boolean(html.og.description)}, og:image=${Boolean(html.og.image)}, twitter:card=${html.twitterCard || 'missing'}.`,
      detailZh: `og:title=${Boolean(html.og.title)}，og:description=${Boolean(html.og.description)}，og:image=${Boolean(html.og.image)}，twitter:card=${html.twitterCard || '缺失'}。`,
      fixEn: 'Add `og:title`, `og:description`, `og:image`, and `twitter:card` so AI citation cards render rich previews.',
      fixZh: '补齐 `og:title`、`og:description`、`og:image` 与 `twitter:card`，提升 AI 搜索引用卡片的点击率。',
    })
  );

  const isHttps = finalUrlObj.protocol === 'https:';
  const fastTtfb = pageRes.ttfbMs <= 1200;
  checks.push(
    makeCheck({
      id: 'https_and_speed',
      pillar: 'content',
      weight: 3,
      priority: 'P1',
      status: isHttps && fastTtfb ? 'pass' : isHttps ? 'warn' : 'fail',
      titleEn: 'HTTPS enabled with fast response latency (TTFB <= 1.2s)',
      titleZh: '启用 HTTPS 且首字节响应快速（TTFB <= 1.2s）',
      detailEn: `Protocol: ${finalUrlObj.protocol.replace(':', '').toUpperCase()}, HTTP ${pageRes.status}, TTFB: ${pageRes.ttfbMs}ms.`,
      detailZh: `协议：${finalUrlObj.protocol.replace(':', '').toUpperCase()}，状态码 HTTP ${pageRes.status}，首字节耗时：${pageRes.ttfbMs}ms。`,
      fixEn: 'Serve over HTTPS with CDN/edge caching (e.g., Cloudflare) to keep TTFB under 800ms for AI crawler timeouts.',
      fixZh: '强制开启 HTTPS 并启用边缘缓存（如 Cloudflare），将 TTFB 压到 800ms 以内，避免 AI 爬虫抓取超时。',
    })
  );

  checks.push(
    makeCheck({
      id: 'lang_and_charset',
      pillar: 'content',
      weight: 2,
      priority: 'P2',
      status: html.lang && html.hasCharset ? 'pass' : html.lang || html.hasCharset ? 'warn' : 'fail',
      titleEn: 'HTML language attribute and UTF-8 charset declared',
      titleZh: '已声明 HTML 语言属性（lang）与 UTF-8 字符集',
      detailEn: `lang="${html.lang || 'missing'}", charset declared: ${html.hasCharset ? 'Yes' : 'No'}.`,
      detailZh: `lang="${html.lang || '缺失'}"，字符集声明：${html.hasCharset ? '有' : '无'}。`,
      fixEn: 'Set `<html lang="en">` (or target locale) and `<meta charset="UTF-8">` for accurate multilingual AI indexing.',
      fixZh: '设置 `<html lang="zh-CN">` 或目标语种与 `<meta charset="UTF-8">`，避免多语种 AI 引擎误判语言。',
    })
  );

  // Aggregate pillar scores
  const pillarDefs = [
    { id: 'crawlers', label: { en: 'AI Crawler Access', zh: 'AI 爬虫准入' } },
    { id: 'llms', label: { en: 'llms.txt & Discovery', zh: 'llms.txt 与索引发现' } },
    { id: 'schema', label: { en: 'Structured Data & Entity', zh: '结构化数据与实体图谱' } },
    { id: 'content', label: { en: 'Extractability & Tech SEO', zh: '正文可提取性与技术 SEO' } },
  ];

  const pillars = pillarDefs.map((def) => {
    const items = checks.filter((c) => c.pillar === def.id);
    const maxScore = items.reduce((s, c) => s + c.weight, 0);
    const score = items.reduce((s, c) => s + c.earned, 0);
    return {
      ...def,
      score,
      maxScore,
      pct: maxScore > 0 ? Math.round((score / maxScore) * 100) : 0,
      passed: items.filter((c) => c.status === 'pass').length,
      total: items.length,
    };
  });

  const totalScore = checks.reduce((s, c) => s + c.earned, 0);
  const maxTotalScore = checks.reduce((s, c) => s + c.weight, 0);
  const normalizedScore = maxTotalScore > 0 ? Math.round((totalScore / maxTotalScore) * 100) : 0;

  const failedChecks = checks
    .filter((c) => c.status !== 'pass')
    .sort((a, b) => {
      const rank = { P0: 0, P1: 1, P2: 2 };
      return rank[a.priority] - rank[b.priority] || b.weight - a.weight;
    });

  return {
    meta: {
      auditedAt: new Date().toISOString(),
      inputUrl: rawUrl,
      finalUrl: finalUrlObj.toString(),
      hostname: finalUrlObj.hostname,
      origin,
      httpStatus: pageRes.status,
      ttfbMs: pageRes.ttfbMs,
      engineVersion: '1.0.0',
      checkCount: checks.length,
    },
    score: normalizedScore,
    grade: computeGrade(normalizedScore),
    pillars,
    checks,
    topIssues: failedChecks.slice(0, 5),
    crawlers: crawlerEval.bots,
    siteSnapshot: {
      title: html.title,
      description: html.description,
      lang: html.lang || 'en',
      h1: html.headings.h1[0] || '',
      h2s: html.headings.h2.slice(0, 8),
      internalLinks: html.internalLinks.slice(0, 15),
      schemaTypes: html.jsonLd.types,
      sameAs: html.jsonLd.sameAs,
      wordCount: html.content.wordCount,
      sitemapUrlCount,
    },
  };
}
