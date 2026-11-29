// Virality scout: a short daily research session (default 15 min) that
//  1. finds NEW sources to watch for trends (a growing, ranked list),
//  2. records what is going viral among open-source / developer projects right now,
//  3. works out which platforms are actually making projects go viral, with evidence.
// The results feed back into DaAgent: trend research prefers the sources, and marketing weights channels toward the platforms.
// Everything is evidence-based: the prompts forbid invented numbers and require a URL for every claim.
const config = require('./config');
const store = require('./store');

const MIN = 60_000, DAY = 24 * 60 * MIN;
const MAX_SOURCES = 80, MAX_VIRAL = 40;
const dayStart = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

const DEFAULT = { sources: [], viral: [], platforms: [], suggested: [], sessions: [], updatedAt: 0 };

const SCHEMAS = {
  sources: {
    type: 'object', required: ['sources'],
    properties: { sources: { type: 'array', items: { type: 'object', required: ['name', 'url', 'kind', 'why', 'quality'], properties: {
      name: { type: 'string' }, url: { type: 'string' },
      kind: { type: 'string', enum: ['trending-page', 'newsletter', 'community', 'social-feed', 'video', 'directory', 'rss', 'other'] },
      signal: { type: 'string', description: 'what it measures, e.g. stars gained per day, upvotes, weekly top 10' },
      why: { type: 'string' }, quality: { type: 'integer', minimum: 1, maximum: 10 } } } } }
  },
  viral: {
    type: 'object', required: ['viral', 'platforms'],
    properties: {
      viral: { type: 'array', items: { type: 'object', required: ['title', 'url', 'platform', 'why', 'heat'], properties: {
        title: { type: 'string' }, url: { type: 'string' }, platform: { type: 'string' }, category: { type: 'string' },
        why: { type: 'string', description: 'why it spread: hook, timing, format' }, metric: { type: 'string', description: 'only a figure you actually saw on the page' },
        heat: { type: 'integer', minimum: 1, maximum: 10 } } } },
      platforms: { type: 'array', items: { type: 'object', required: ['platform', 'score', 'evidence', 'best_format', 'self_promo'], properties: {
        platform: { type: 'string' }, score: { type: 'integer', minimum: 1, maximum: 10 }, evidence: { type: 'string' },
        audience: { type: 'string' }, best_format: { type: 'string' }, self_promo: { type: 'string', enum: ['allowed', 'limited', 'not_allowed'] }, tip: { type: 'string' } } } }
    }
  }
};

const SYSTEM = `You are a research analyst for an indie open-source maker. You run autonomously: never ask questions.
Rules: use web search and page fetches; every claim needs a URL you actually opened; never invent numbers, stars, upvotes or dates; if you cannot verify something, leave it out.
Prefer primary, current pages (trending lists, front pages, launch pages, post threads) over listicles about "how to go viral".
End your final message with one line: "SUMMARY: <what you found>" (max 25 words).`;

const today = () => new Date().toISOString().slice(0, 10);

function sourcesPrompt(known) {
  return `Today is ${today()}. Find NEW places to watch for what developers and open-source projects are excited about, beyond the ones already known.
Think widely: trending or ranking pages, weekly newsletters, niche subreddits and forums, Discord or Slack directories, social feeds and lists (X, Bluesky, Mastodon, Lobsters), YouTube channels and podcasts about dev tools, launch directories, RSS feeds of new releases, GitHub topics and star-history trackers.
Use at most 8 searches or fetches. Open each candidate to confirm it is alive and updated recently. Return 6 to 10 sources, each with what it measures and a quality score from 1 to 10 for spotting projects early.

ALREADY KNOWN (do not repeat):
${known.map(s => `- ${s.name} (${s.url})`).join('\n') || '- (none yet)'}`;
}

function viralPrompt(sources, prevPlatforms) {
  return `Today is ${today()}. Research what is going viral RIGHT NOW among open-source and developer projects, and which platforms are making that happen.
Start from these sources (open the best ones, then follow up with searches):
${sources.map(s => `- ${s.name}: ${s.url}${s.signal ? ' (' + s.signal + ')' : ''}`).join('\n') || '- GitHub Trending, Hacker News front page, Product Hunt, r/programming'}
Use at most 10 searches or fetches.
1. viral: 8 to 12 specific projects, posts or launches that took off in about the last 7 days. For each: where it spread, why it spread (hook, timing, format, who shared it), and a metric only if you saw it on the page.
2. platforms: rank the platforms by how well they are making open-source projects spread right now (score 1 to 10). Give evidence from item 1, the audience, the post format that works best there, whether a maker may post their own project (self_promo), and one concrete tip.
${prevPlatforms.length ? `Last ranking, for comparison (change it only if you saw evidence): ${prevPlatforms.map(p => p.platform + ' ' + p.score).join(', ')}` : ''}`;
}

const norm = (s) => String(s || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[/?#].*$/, '').trim();
const key = (s) => norm(s.url) + '|' + String(s.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Pure: merge new sources into the list. Dedupes by host+name, keeps firstSeen, ranks by quality, caps the list. */
function mergeSources(old, fresh, now = Date.now()) {
  const map = new Map(old.map(s => [key(s), s]));
  let added = 0;
  for (const s of fresh || []) {
    if (!s?.name || !/^https?:\/\//i.test(s.url || '')) continue;
    const k = key(s), prev = map.get(k);
    if (prev) { prev.lastSeen = now; prev.quality = Math.round((prev.quality + s.quality) / 2); continue; }
    map.set(k, { name: String(s.name).slice(0, 80), url: s.url, kind: s.kind || 'other', signal: String(s.signal || '').slice(0, 120),
      why: String(s.why || '').slice(0, 240), quality: Math.min(10, Math.max(1, +s.quality || 5)), firstSeen: now, lastSeen: now });
    added++;
  }
  const all = [...map.values()].sort((a, b) => b.quality - a.quality || b.lastSeen - a.lastSeen).slice(0, MAX_SOURCES);
  return { list: all, added };
}

/** Pure: newest batch first, de-duplicated by url, older items kept up to the cap. */
function mergeViral(old, fresh, now = Date.now()) {
  const seen = new Set(), out = [];
  for (const v of [...(fresh || []).map(x => ({ ...x, at: now })), ...old]) {
    if (!v.title) continue;
    const k = v.url ? String(v.url).split(/[?#]/)[0].toLowerCase() : String(v.title).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push(v);
  }
  return out.slice(0, MAX_VIRAL);
}

/** Pure: new ranking, smoothed against the last one so a single noisy day cannot flip the order. */
function mergePlatforms(old, fresh) {
  const prev = new Map(old.map(p => [p.platform.toLowerCase(), p]));
  const out = (fresh || []).filter(p => p?.platform).map(p => {
    const o = prev.get(p.platform.toLowerCase());
    return { ...p, platform: String(p.platform).toLowerCase().trim(), score: Math.min(10, Math.max(1, o ? Math.round(0.6 * p.score + 0.4 * o.score) : p.score)) };
  });
  return out.sort((a, b) => b.score - a.score).slice(0, 14);
}

/** Pure: should the daily scout run now? Independent of the marketing switch; needs no shipped project. */
function decideScout({ now, cfg, state, busy, paused, limits, lastUserTs }) {
  const v = cfg.viral, s = cfg.schedule;
  if (!v?.enabled) return { action: 'wait', reason: 'Virality research is off' };
  if (paused) return { action: 'wait', reason: 'Paused by you' };
  if (busy) return { action: 'wait', reason: 'A session is running' };
  if (limits && limits.status === 'rejected' && limits.fiveHourResetsAt > now) return { action: 'wait', reason: 'Claude usage limit reached', nextAt: limits.fiveHourResetsAt };
  if (limits?.sevenDay != null && limits.sevenDay >= s.weeklyCap) return { action: 'wait', reason: 'Weekly quota protection' };
  if (limits?.fiveHour != null && limits.fiveHour >= s.fiveHourCapToStart && limits.fiveHourResetsAt > now) return { action: 'wait', reason: 'This 5h window is nearly used', nextAt: limits.fiveHourResetsAt };
  if (s.deferWhileUserActive && lastUserTs && now - lastUserTs < s.userActiveMinutes * MIN) return { action: 'wait', reason: 'You are using Claude right now', nextAt: lastUserTs + s.userActiveMinutes * MIN };
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), v.startHour, v.startMinute || 0).getTime();
  const done = (state.sessions || []).some(x => x.start >= dayStart(now));
  if (!done && now >= start) return { action: 'run', kind: 'scout', reason: 'Daily virality research', deadline: now + v.minutes * MIN };
  return { action: 'wait', reason: done ? "Today's virality research is done" : 'Virality research later today', nextAt: done ? start + DAY : start };
}

class Scout {
  constructor(engine) { this.engine = engine; this.s = { ...structuredClone(DEFAULT), ...store.load('viral', {}) }; }
  save() { store.save('viral', this.s); }

  /** Rotating set of sources for trend research: the best ones, plus the least recently used good ones for variety. */
  pickSources(n = 8) {
    const byQ = [...this.s.sources].sort((a, b) => b.quality - a.quality);
    const top = byQ.slice(0, Math.ceil(n / 2));
    const rest = byQ.slice(top.length).filter(x => x.quality >= 6).sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0)).slice(0, n - top.length);
    const picked = [...top, ...rest];
    const now = Date.now(); for (const p of picked) p.lastUsed = now;
    return picked;
  }
  /** Text block for the build pipeline's trend research. Empty until the first scout session has run. */
  trendHint() {
    if (!this.s.sources.length && !this.s.viral.length) return '';
    const src = this.pickSources(8);
    const v = this.s.viral.slice(0, 8);
    return `\nSOURCES FOUND BY DAILY RESEARCH (check these first, they are ranked for spotting projects early):\n${src.map(s => `- ${s.name}: ${s.url}`).join('\n')}` +
      (v.length ? `\nGOING VIRAL RECENTLY (do not copy these; look for the gap they reveal):\n${v.map(x => `- ${x.title} (${x.platform}): ${x.why}`).join('\n')}` : '');
  }
  /** Text block for marketing channel research. */
  platformHint() {
    const p = this.s.platforms.slice(0, 8);
    if (!p.length) return '';
    return `\nPLATFORMS THAT ARE MAKING PROJECTS GO VIRAL NOW (from daily research; favour these where the audience fits):\n` +
      p.map(x => `- ${x.platform} ${x.score}/10, best format: ${x.best_format}${x.tip ? '. Tip: ' + x.tip : ''}`).join('\n');
  }
  /** 0 to 3 extra points for a platform when ordering channels. */
  boost(platform) {
    const p = this.s.platforms.find(x => x.platform === String(platform).toLowerCase());
    return p ? Math.max(0, Math.round((p.score - 5) / 5 * 3 * 10) / 10) : 0;
  }
  snapshot() {
    const s = this.s;
    return { sources: s.sources.slice(0, 30), sourceCount: s.sources.length, viral: s.viral.slice(0, 12), platforms: s.platforms.slice(0, 8), suggested: s.suggested,
      updatedAt: s.updatedAt, lastSession: s.sessions.at(-1) || null };
  }

  /** One scout session. `call(opts)` runs a model call under the session's time budget (Marketer.call). */
  async run(run, call, left) {
    const t0 = Date.now(), cfg = config.get();
    let added = 0, items = 0;
    if (left() > 5 * MIN) {
      const r = await call({ label: 'Finding new trend sources', model: 'sonnet', tools: 'web', schema: SCHEMAS.sources, effort: 'medium', system: SYSTEM,
        timeoutMs: Math.min(7 * MIN, left() - MIN), prompt: sourcesPrompt(this.s.sources.slice(0, 60)) });
      if (r.structured?.sources) {
        const m = mergeSources(this.s.sources, r.structured.sources); this.s.sources = m.list; added = m.added; this.save();
        this.engine.log(`🔭 ${added} new trend sources (${this.s.sources.length} total)`, 'result');
      }
    }
    if (left() > 4 * MIN) {
      const r = await call({ label: 'Researching what is going viral', model: 'sonnet', tools: 'web', schema: SCHEMAS.viral, effort: 'medium', system: SYSTEM,
        timeoutMs: Math.min(9 * MIN, left() - MIN), prompt: viralPrompt(this.pickSources(8), this.s.platforms) });
      if (r.structured) {
        this.s.viral = mergeViral(this.s.viral, r.structured.viral); items = (r.structured.viral || []).length;
        this.s.platforms = mergePlatforms(this.s.platforms, r.structured.platforms);
        this.s.updatedAt = Date.now(); this.save();
        const top = this.s.platforms.slice(0, 3).map(p => `${p.platform} ${p.score}/10`).join(', ');
        this.engine.log(`🔥 ${items} viral items logged · best platforms now: ${top}`, 'result');
        this.suggestMissing(cfg);
      }
    }
    this.s.sessions.push({ start: t0, end: Date.now(), added, items }); if (this.s.sessions.length > 120) this.s.sessions.shift();
    this.save(); this.engine.broadcast();
    return { added, items };
  }

  /** Platforms scoring high that DaAgent cannot post to yet: tell the owner once, never enable them silently. */
  suggestMissing(cfg) {
    const allowed = new Set(cfg.marketing.platforms.map(x => x.toLowerCase()));
    const fresh = this.s.platforms.filter(p => p.score >= 7 && p.self_promo !== 'not_allowed' && !allowed.has(p.platform) && !this.s.suggested.includes(p.platform));
    if (!fresh.length) return;
    this.s.suggested.push(...fresh.map(p => p.platform)); this.save();
    this.engine.notify('🔥 Viral platforms DaAgent cannot post to yet', fresh.map(p => `${p.platform} (${p.score}/10): ${p.best_format}`).join('\n') + '\nAdd them to marketing.platforms after logging in to promote there.');
  }
}

module.exports = { Scout, decideScout, mergeSources, mergeViral, mergePlatforms, SCHEMAS };
