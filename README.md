# CiteReady — Zero-Cost AI Search Readiness (GEO/AEO) Auditor & Fix Kit

A zero-dependency, bilingual (EN/中文) micro-SaaS and CLI tool that audits any public website across **26 deterministic AI Search Readiness signals** (ChatGPT Search, Perplexity, Claude, Google AI Overviews) and auto-generates ready-to-deploy `llms.txt`, `robots.txt`, `schema.jsonld`, `GEO_FIX_PLAN.md`, and a print-ready White-Label PDF report.

- **$0/month operating cost**: Zero external LLM APIs, zero database required (stateless HMAC-SHA256 license keys), runs on Cloudflare Workers Free Tier (100,000 requests/day) or Node 22.
- **MoR Payment Ready**: Includes live `/privacy`, `/terms`, `/refund`, transparent pricing, and webhook adapters for **Creem**, **Dodo Payments**, and **Waffo Pancake**.

## Quick Start (Local)

```bash
# Run automated test suite
npm test

# Start web app locally (http://localhost:3000)
LOCAL_OPERATOR_MODE=true npm start

# Generate a complete client deliverable package in 5 seconds (for ¥99/站 or agency orders)
npm run audit -- https://example.com --lang zh --out ./deliverables

# Issue a Pro or Agency license key manually
LICENSE_SECRET="your-production-secret-32chars" npm run keygen -- --email buyer@example.com --tier pro
```

## Zero-Cost Deployment to Cloudflare Workers

```bash
cd deploy
npx wrangler login
npx wrangler secret put LICENSE_SECRET
npx wrangler deploy
```

Once deployed, update `SUPPORT_EMAIL`, `PRO_CHECKOUT_URL`, and `AGENCY_CHECKOUT_URL` in `deploy/wrangler.toml` and re-deploy.
