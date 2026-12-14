---
title: Why 70% of Indie Websites Are Invisible to ChatGPT Search & Perplexity (And the 26-Point Audit I Built in Zero-Dep Node 22)
published: true
tags: webdev, seo, node, opensource
canonical_url: https://citeready.crismon.studio
---

Most indie developers still optimize exclusively for traditional Google blue links. Meanwhile, a rapidly growing share of SaaS buyers and technical decision-makers now discover tools directly through **ChatGPT Search, Perplexity, Claude, and Google AI Overviews**.

When I started auditing indie SaaS sites and small e-commerce stores for **AI Search Readiness (GEO / AEO)**, I kept hitting the same surprise: sites with solid traditional SEO were getting **zero citations** from AI search engines.

Not because their products were weak—because of four silent, completely deterministic technical bugs.

---

## The 4 Silent Technical Bugs Blocking AI Citations

### 1. Outdated `robots.txt` Blocking AI Search Crawlers
Many templates either disallow bots broadly or fail to distinguish between **AI Search / Citation bots** (`OAI-SearchBot`, `ChatGPT-User`, `PerplexityBot`, `Claude-SearchBot`) and **AI Model Training bots** (`GPTBot`, `ClaudeBot`, `Google-Extended`, `CCBot`).

If you block `OAI-SearchBot` or `PerplexityBot`, live AI search engines simply cannot fetch or cite your pages.

```txt
# Explicit AI Search access (recommended: Allow)
User-agent: OAI-SearchBot
Allow: /

User-agent: ChatGPT-User
Allow: /

User-agent: PerplexityBot
Allow: /

User-agent: Claude-SearchBot
Allow: /

# Optional: control training crawlers separately
User-agent: GPTBot
Allow: /

Sitemap: https://yourdomain.com/sitemap.xml
```

### 2. Missing `/llms.txt` (or Returning an HTML 404 / SPA Shell)
The [`llmstxt.org`](https://llmstxt.org) convention gives AI engines a clean, structured Markdown index of your site at `/llms.txt`:

```markdown
# YourProduct

> One-sentence factual summary of what you build, who it is for, and pricing.

## Core Pages
- [Pricing](https://yourdomain.com/pricing)
- [Documentation](https://yourdomain.com/docs)
- [FAQ](https://yourdomain.com/faq)
```

A surprisingly common failure on React/Next/SPA hosts: `/llms.txt` returns `HTTP 200` with `text/html` (the SPA fallback `index.html`) instead of `text/markdown`!

### 3. Missing Schema.org JSON-LD Entity Graph
Answer engines rely heavily on structured entities to verify pricing, authorship, and brand identity without hallucinating. Specifically:
- `Organization` with `sameAs` links (GitHub, X, LinkedIn) for entity disambiguation
- `SoftwareApplication` or `Product` with clear `offers` pricing
- `FAQPage` markup mirroring concise, factual buyer Q&As
- Freshness metadata (`dateModified` / `datePublished`)

### 4. Client-Side Rendering (CSR) Empty Shells
If your raw initial HTML is just `<div id="root"></div>` with under 200 characters of visible copy, most lightweight AI retrieval crawlers will not execute your JavaScript bundle—meaning they extract an empty page.

---

## So I Built a Zero-Dependency 26-Point GEO Auditor

Most commercial GEO/AEO dashboards charge **$49–$295/month** just to flag these basic technical gaps. I wanted a fast, deterministic, zero-hallucination developer tool that runs in 5 seconds with no signup.

I built **[CiteReady](https://citeready.crismon.studio)** using pure **Node.js 22 ESM with zero external npm dependencies** (and zero LLM API costs):

1. **AI Crawler Access (6 checks / 25 pts)**: RFC 9309 `robots.txt` evaluation across 12 major AI crawlers + `X-Robots-Tag` / `<meta name="robots">` (`noindex`/`noai`) inspection.
2. **`llms.txt` & Discovery (5 checks / 25 pts)**: `/llms.txt` existence, `llmstxt.org` Markdown structure check, MIME header check, `/llms-full.txt`, and `sitemap.xml`.
3. **Structured Data & Entity Graph (6 checks / 25 pts)**: JSON-LD validity, `Organization`, `Product`/`SoftwareApplication`, `FAQPage`, `sameAs`, and freshness signals.
4. **Content Extractability & Tech SEO (9 checks / 25 pts)**: SSR vs. CSR shell detection, heading hierarchy, question-based headings, semantic tables/lists, canonical, OpenGraph, HTTPS/TTFB, and `lang`/charset.

It also enforces strict SSRF protection (blocking private IPv4/IPv6 ranges, loopback, cloud metadata IPs, and non-standard ports) and generates a free embeddable SVG score badge.

---

## Try It Free (or Inspect the Code)

- **Live Free 26-Point Auditor (no signup)**: [https://citeready.crismon.studio](https://citeready.crismon.studio)
- **Open-Source Repo**: [https://github.com/isaneslctxuy/citeready](https://github.com/isaneslctxuy/citeready)

If you want to skip writing the boilerplate yourself, there's an optional one-time Fix Kit that auto-generates tailored `llms.txt`, `robots.txt`, `schema.jsonld`, a Cursor-ready `GEO_FIX_PLAN.md`, and a printable HTML/PDF report from your scan.

**Drop your site's score or any edge cases you hit in the comments—I'd love to refine the 26-point heuristics based on real-world sites!**
