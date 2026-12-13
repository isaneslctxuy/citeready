/**
 * RFC 9309 compliant robots.txt parser tailored for AI Search & LLM crawlers.
 */

export const AI_CRAWLERS = [
  { id: 'OAI-SearchBot', label: 'OpenAI Search (ChatGPT Search)', category: 'search' },
  { id: 'ChatGPT-User', label: 'ChatGPT Live Browsing', category: 'search' },
  { id: 'PerplexityBot', label: 'Perplexity AI Search', category: 'search' },
  { id: 'Claude-SearchBot', label: 'Claude Search Bot', category: 'search' },
  { id: 'GPTBot', label: 'OpenAI Training Crawler', category: 'training' },
  { id: 'ClaudeBot', label: 'Anthropic Claude Crawler', category: 'training' },
  { id: 'Google-Extended', label: 'Google Gemini / AI Training', category: 'training' },
  { id: 'Applebot-Extended', label: 'Apple Intelligence Crawler', category: 'training' },
  { id: 'CCBot', label: 'Common Crawl (LLM Datasets)', category: 'training' },
  { id: 'Meta-ExternalAgent', label: 'Meta AI Crawler', category: 'training' },
  { id: 'Bytespider', label: 'ByteDance / Doubao Crawler', category: 'training' },
  { id: 'Amazonbot', label: 'Amazon Alexa / Rufus Crawler', category: 'search' },
];

/**
 * Parse robots.txt into user-agent rule groups and declared sitemaps.
 * @param {string} content
 */
export function parseRobotsTxt(content) {
  const groups = [];
  const sitemaps = [];
  let currentAgents = [];
  let currentRules = [];
  let seenRule = false;

  const lines = String(content || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (field === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }

    if (field === 'user-agent') {
      if (seenRule && currentAgents.length > 0) {
        groups.push({ agents: currentAgents, rules: currentRules });
        currentAgents = [];
        currentRules = [];
        seenRule = false;
      }
      if (value) currentAgents.push(value.toLowerCase());
    } else if (field === 'allow' || field === 'disallow') {
      seenRule = true;
      currentRules.push({ type: field, path: value });
    }
  }

  if (currentAgents.length > 0) {
    groups.push({ agents: currentAgents, rules: currentRules });
  }

  return { groups, sitemaps };
}

/**
 * Convert a robots.txt path pattern into a RegExp matcher.
 * @param {string} pattern
 */
function patternMatches(pattern, targetPath) {
  if (!pattern) return false;
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const anchoredEnd = pattern.endsWith('$') ? escaped.slice(0, -2) + '$' : escaped;
  const regex = new RegExp(`^${anchoredEnd}`);
  return regex.test(targetPath);
}

/**
 * Evaluate whether a specific crawler is allowed to access a given path.
 * Uses longest-match precedence per RFC 9309.
 * @param {ReturnType<typeof parseRobotsTxt>} parsed
 * @param {string} botName
 * @param {string} targetPath
 */
export function evaluateBotAccess(parsed, botName, targetPath = '/') {
  const botLower = botName.toLowerCase();

  // Prefer explicit bot group(s); fall back to wildcard '*'
  const specificGroups = parsed.groups.filter((g) => g.agents.includes(botLower));
  const applicableGroups =
    specificGroups.length > 0
      ? specificGroups
      : parsed.groups.filter((g) => g.agents.includes('*'));

  if (applicableGroups.length === 0) {
    return { allowed: true, matchedRule: null, explicit: false };
  }

  let bestRule = null;
  let bestLen = -1;

  for (const group of applicableGroups) {
    for (const rule of group.rules) {
      if (rule.type === 'disallow' && rule.path === '') {
        // Empty Disallow means allow all
        continue;
      }
      if (patternMatches(rule.path, targetPath)) {
        const len = rule.path.length;
        if (len > bestLen || (len === bestLen && rule.type === 'allow')) {
          bestLen = len;
          bestRule = rule;
        }
      }
    }
  }

  if (!bestRule) {
    return { allowed: true, matchedRule: null, explicit: specificGroups.length > 0 };
  }

  return {
    allowed: bestRule.type === 'allow',
    matchedRule: `${bestRule.type === 'allow' ? 'Allow' : 'Disallow'}: ${bestRule.path}`,
    explicit: specificGroups.length > 0,
  };
}

/**
 * Evaluate all tracked AI crawlers against a robots.txt body.
 * @param {string} robotsContent
 * @param {string} targetPath
 */
export function evaluateAllAiCrawlers(robotsContent, targetPath = '/') {
  const parsed = parseRobotsTxt(robotsContent);
  const bots = AI_CRAWLERS.map((bot) => {
    const result = evaluateBotAccess(parsed, bot.id, targetPath);
    return {
      ...bot,
      ...result,
    };
  });

  const searchBots = bots.filter((b) => b.category === 'search');
  const trainingBots = bots.filter((b) => b.category === 'training');

  return {
    bots,
    sitemaps: parsed.sitemaps,
    searchAllowedCount: searchBots.filter((b) => b.allowed).length,
    searchTotalCount: searchBots.length,
    trainingAllowedCount: trainingBots.filter((b) => b.allowed).length,
    trainingTotalCount: trainingBots.length,
    explicitAiRulesCount: bots.filter((b) => b.explicit).length,
  };
}
