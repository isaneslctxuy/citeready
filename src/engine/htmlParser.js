/**
 * Zero-dependency HTML, Metadata, Heading, Link, and JSON-LD extractor.
 * Designed for fast deterministic GEO/AEO inspection on Node 22 and Cloudflare Workers.
 */

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getAttr(tagHtml, attrName) {
  const regex = new RegExp(
    `(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`,
    'i'
  );
  const m = tagHtml.match(regex);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

function stripTags(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
  );
}

/**
 * Extract structured signals from raw HTML.
 * @param {string} html
 * @param {string} pageUrl
 */
export function analyzeHtml(html, pageUrl) {
  const source = String(html || '');
  const urlObj = new URL(pageUrl);

  // Language attribute on <html>
  const htmlTagMatch = source.match(/<html\b[^>]*>/i);
  const lang = htmlTagMatch ? getAttr(htmlTagMatch[0], 'lang') : '';

  // Title
  const titleMatch = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]) : '';

  // Meta tags
  const metas = [];
  const metaRegex = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRegex.exec(source)) !== null) {
    const tag = m[0];
    metas.push({
      name: getAttr(tag, 'name').toLowerCase(),
      property: getAttr(tag, 'property').toLowerCase(),
      httpEquiv: getAttr(tag, 'http-equiv').toLowerCase(),
      content: getAttr(tag, 'content'),
      charset: getAttr(tag, 'charset'),
    });
  }

  const getMeta = (key) => {
    const found = metas.find((x) => x.name === key || x.property === key);
    return found ? found.content : '';
  };

  const description = getMeta('description');
  const robotsMeta = getMeta('robots').toLowerCase();
  const googlebotMeta = getMeta('googlebot').toLowerCase();
  const ogTitle = getMeta('og:title');
  const ogDescription = getMeta('og:description');
  const ogImage = getMeta('og:image');
  const twitterCard = getMeta('twitter:card');
  const authorMeta = getMeta('author');
  const articleModified = getMeta('article:modified_time') || getMeta('og:updated_time');
  const hasCharset = metas.some((x) => Boolean(x.charset) || x.httpEquiv === 'content-type');

  // Canonical link
  let canonical = '';
  const linkRegex = /<link\b[^>]*>/gi;
  while ((m = linkRegex.exec(source)) !== null) {
    const rel = getAttr(m[0], 'rel').toLowerCase();
    if (rel === 'canonical') {
      canonical = getAttr(m[0], 'href');
      break;
    }
  }

  // Headings (H1 - H3)
  const headings = { h1: [], h2: [], h3: [] };
  const headingRegex = /<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((m = headingRegex.exec(source)) !== null) {
    const level = m[1].toLowerCase();
    const text = stripTags(m[2]);
    if (text) headings[level].push(text);
  }

  // Question-style headings (great for AEO/GEO direct answers)
  const allHeadings = [...headings.h1, ...headings.h2, ...headings.h3];
  const questionPattern =
    /^(what|how|why|when|where|which|who|can|does|is|are|should|do)\b|[?？]$|^(什么|如何|怎么|为什么|哪些|是否)/i;
  const questionHeadings = allHeadings.filter((h) => questionPattern.test(h.trim()));

  // Semantic & structured content elements
  const hasMain = /<main\b/i.test(source);
  const hasArticle = /<article\b/i.test(source);
  const listCount = (source.match(/<(ul|ol)\b/gi) || []).length;
  const tableCount = (source.match(/<table\b/gi) || []).length;
  const timeTagCount = (source.match(/<time\b/gi) || []).length;

  // JSON-LD blocks
  const jsonLdScripts = [];
  const jsonLdErrors = [];
  const jsonLdRegex = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  while ((m = jsonLdRegex.exec(source)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      jsonLdScripts.push(parsed);
    } catch (err) {
      jsonLdErrors.push(err.message);
    }
  }

  // Flatten JSON-LD nodes (including @graph)
  const schemaTypes = new Set();
  const sameAsLinks = [];
  let hasDateModified = Boolean(articleModified);
  let hasDatePublished = false;
  let hasAuthorSchema = Boolean(authorMeta);

  function walkJsonLd(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walkJsonLd);
      return;
    }
    if (node['@type']) {
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      types.forEach((t) => {
        if (typeof t === 'string') schemaTypes.add(t);
      });
    }
    if (node.sameAs) {
      const links = Array.isArray(node.sameAs) ? node.sameAs : [node.sameAs];
      links.forEach((l) => {
        if (typeof l === 'string' && l.startsWith('http')) sameAsLinks.push(l);
      });
    }
    if (node.dateModified) hasDateModified = true;
    if (node.datePublished) hasDatePublished = true;
    if (node.author) hasAuthorSchema = true;

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walkJsonLd(val);
    }
  }
  jsonLdScripts.forEach(walkJsonLd);

  // Extract visible body text for SSR / extractability checks
  const bodyMatch = source.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : source;
  const visibleText = stripTags(bodyHtml);
  const wordCount = visibleText
    ? visibleText.split(/\s+/).filter(Boolean).length
    : 0;
  const charCount = visibleText.length;
  const textToHtmlRatio = source.length > 0 ? charCount / source.length : 0;

  // Detect empty SPA / CSR shell traps
  const looksLikeEmptyCsr =
    charCount < 180 &&
    (/<div\s+id=["'](root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i.test(source) ||
      /enable javascript|javascript is required/i.test(visibleText));

  // Internal navigation links (useful for generating tailored llms.txt)
  const internalLinksMap = new Map();
  const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = aRegex.exec(bodyHtml)) !== null) {
    const href = getAttr(m[1], 'href');
    const text = stripTags(m[2]);
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
      continue;
    }
    try {
      const resolved = new URL(href, urlObj.origin);
      if (resolved.origin === urlObj.origin) {
        const cleanUrl = `${resolved.origin}${resolved.pathname}`;
        if (!internalLinksMap.has(cleanUrl) && text.length >= 2 && text.length <= 80) {
          internalLinksMap.set(cleanUrl, text);
        }
      }
    } catch {
      // ignore malformed links
    }
    if (internalLinksMap.size >= 25) break;
  }

  return {
    lang,
    hasCharset,
    title,
    description,
    canonical,
    robotsMeta,
    googlebotMeta,
    og: { title: ogTitle, description: ogDescription, image: ogImage },
    twitterCard,
    headings,
    questionHeadings,
    semantic: { hasMain, hasArticle, listCount, tableCount, timeTagCount },
    jsonLd: {
      count: jsonLdScripts.length,
      errors: jsonLdErrors,
      types: Array.from(schemaTypes),
      sameAs: Array.from(new Set(sameAsLinks)),
      hasDateModified,
      hasDatePublished,
      hasAuthor: hasAuthorSchema,
    },
    content: {
      charCount,
      wordCount,
      htmlBytes: source.length,
      textToHtmlRatio: Number((textToHtmlRatio * 100).toFixed(1)),
      looksLikeEmptyCsr,
      excerpt: visibleText.slice(0, 320),
    },
    internalLinks: Array.from(internalLinksMap.entries()).map(([url, label]) => ({ url, label })),
  };
}
