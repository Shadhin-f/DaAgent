// Prompts + JSON schemas for the DaAgent marketing extension.
// Principle: genuine maker-to-community promotion. Every post and reply is approved by the owner before it goes out.

const PLATFORMS = ['reddit', 'x', 'hackernews', 'devto', 'hashnode', 'producthunt', 'github', 'linkedin', 'mastodon', 'bluesky', 'indiehackers', 'lobsters', 'forum', 'other'];

const MK_SYSTEM = `You are the marketing lead for an independent open-source maker (the owner). You help their projects reach the people who would genuinely benefit.
Rules you never break:
- Write in the owner's first-person voice as the maker ("I built…", "I made…"). Warm, specific, concise, human — no hype words, no buzzword soup, no emoji spam, no hashtags walls.
- Lead with the problem it solves and who it is for; show a concrete example; invite feedback.
- Never invent users, testimonials, download numbers, stars, revenue, a company, or a backstory. Only claim what the README/plan supports.
- Never invent experiences or discoveries: no "a file I found in the wild", "I keep finding this in real repos", "I caught myself…". Present illustrative examples as examples ("here's the kind of file that slips through"), and motivation as the problem itself.
- You don't need to mention which tools were used to build it; but never claim it is hand-made, never deny AI involvement if asked, never pretend to be a different person or an unaffiliated fan.
- Respect every community's rules: only target places where self-promotion by the maker is allowed (or explicitly welcomed in a thread/format), one post per community, its native format.
- Never spam: no unsolicited replies in other people's threads, no DMs, no mass tagging, no vote requests.
End your final message with one line: "SUMMARY: <what you did>" (max 25 words).`;

const S = {
  research: {
    type: 'object', required: ['positioning', 'channels'],
    properties: {
      positioning: { type: 'object', required: ['one_liner', 'audience', 'pain'], properties: {
        one_liner: { type: 'string' }, audience: { type: 'string' }, pain: { type: 'string' },
        differentiators: { type: 'array', items: { type: 'string' } }, competitors: { type: 'array', items: { type: 'string' } } } },
      keywords: { type: 'array', items: { type: 'string' } },
      channels: { type: 'array', items: { type: 'object', required: ['platform', 'target', 'self_promo', 'fit'], properties: {
        platform: { type: 'string', enum: PLATFORMS }, target: { type: 'string' }, url: { type: 'string' }, why: { type: 'string' },
        rules: { type: 'string' }, self_promo: { type: 'string', enum: ['allowed', 'limited', 'not_allowed'] }, format: { type: 'string' }, fit: { type: 'integer' } } } }
    }
  },
  kit: {
    type: 'object', required: ['posts'],
    properties: { posts: { type: 'array', items: { type: 'object', required: ['platform', 'target', 'body'], properties: {
      platform: { type: 'string', enum: PLATFORMS }, target: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' },
      link: { type: 'string' }, needs_image: { type: 'boolean' }, why: { type: 'string' } } } } }
  },
  post: {
    type: 'object', required: ['status'],
    properties: { status: { type: 'string', enum: ['posted', 'failed', 'blocked'] },
      reason: { type: 'string', enum: ['ok', 'login_required', 'site_blocked', 'rules_forbid', 'browser_unavailable', 'error'] }, url: { type: 'string' }, note: { type: 'string' } }
  },
  replies: {
    type: 'object', required: ['replies'],
    properties: { replies: { type: 'array', items: { type: 'object', required: ['comment_url', 'comment', 'reply'], properties: {
      comment_url: { type: 'string' }, author: { type: 'string' }, comment: { type: 'string' }, reply: { type: 'string' } } } } }
  }
};

const proj = (p) => `PROJECT: ${p.name} — ${p.tagline || ''}
Repo: ${p.repoUrl}
${p.pitch ? 'Pitch: ' + p.pitch + '\n' : ''}${p.run ? 'Run: ' + p.run + '\n' : ''}README (excerpt):
"""
${(p.readme || '').slice(0, 3000)}
"""`;

function research(p, cfg, hint = '') {
  return `${proj(p)}

Do market research for promoting this project (use web search; be efficient, ~8 searches max):
1. Positioning: one-liner, who exactly it is for, the pain it removes, 2–4 differentiators, closest competitors/alternatives.
2. Find 8–14 concrete places where its audience hangs out AND where a maker may share their own project: specific subreddits (check each sub's self-promotion rules/sidebar), X/Twitter (topics/hashtags people actually use), Show HN, dev.to / Hashnode tags, Product Hunt, relevant awesome-lists on GitHub (accepting PRs), Mastodon/Bluesky, Indie Hackers, Lobsters, niche forums.
   For each: platform, target (e.g. "r/selfhosted", "Show HN", "awesome-cli-apps", "#buildinpublic"), url, why it fits, rules summary, self_promo (allowed/limited/not_allowed), best format, fit 1–10.
Allowed platforms for the owner: ${cfg.marketing.platforms.join(', ')}. Mark anything else 'not_allowed'.${hint}`;
}

function kit(p, camp, used, cfg, n, boost = () => 0) {
  const ch = camp.channels.filter(c => c.self_promo !== 'not_allowed' && c.fit >= 6 && cfg.marketing.platforms.includes(c.platform)
    && !used.has(`${c.platform}|${c.target}`.toLowerCase())).sort((a, b) => (b.fit + boost(b.platform)) - (a.fit + boost(a.platform))).slice(0, n + 3);
  return `${proj(p)}

Positioning: ${JSON.stringify(camp.positioning)}
Keywords: ${(camp.keywords || []).join(', ')}
Owner's voice: ${cfg.marketing.voice}

Channels to write for (pick the best ${n}; never one we already used):
${ch.map(c => `- ${c.platform} · ${c.target} · fit ${c.fit} · format: ${c.format || '-'} · rules: ${(c.rules || '').slice(0, 200)}`).join('\n') || '- (none left: suggest fresh, rule-abiding channels)'}

Write ${n} ready-to-publish posts, each native to its platform:
- reddit: title + body in markdown, "I made…/I built…" maker tone, what it does, why, a short example, ask for feedback; link to repo in the body. Respect the sub's rules.
- x: a single tweet ≤ 270 chars, or a short thread with tweets separated by a line containing only "---" (≤ 4 tweets). Include the repo link once.
- hackernews: title "Show HN: <name> – <plain description>" (≤ 80 chars); body = the maker's first comment (what, why, how, what feedback you want). link = repo.
- devto/hashnode: title + full markdown article (500–900 words) teaching something real, with the project as the practical solution; end with tags line "tags: a, b, c".
- github (awesome-list PR): target = owner/repo of the list; title = PR title; body = the exact one-line list entry in that list's format, then a blank line and a short PR description.
- producthunt/linkedin/mastodon/bluesky/indiehackers/lobsters/forum: native length and tone.
Set needs_image=true where a social card helps (x, reddit image-friendly subs, linkedin, mastodon, bluesky). Fill "why" with one line on why this channel. Do not repeat the same wording across posts.`;
}

function publish(post, img) {
  return `Use the Claude in Chrome browser tools. The owner has personally reviewed and APPROVED the post below and asked you to publish it from their own logged-in account.

Platform: ${post.platform}
Where: ${post.target}
${post.kind === 'edit' ? `This is an EDIT of the owner's own already-published post: open ${post.parentUrl}, use the site's own Edit function and replace the content with EXACTLY the text below (and the title, if the site allows editing it). If the site cannot edit this post (e.g. X tweets, Hacker News after the edit window), do NOT publish anything new — report failed, reason error, note "site does not allow editing".` : ''}
${post.kind === 'delete' ? `This is a DELETE of the owner's own published post: open ${post.parentUrl}, use the site's Delete/Remove function on THIS post only and confirm that one deletion. Do not touch anything else. Report status posted when it is deleted.` : ''}
${post.kind === 'reply' ? `This is a reply to a comment on the owner's own post. Open: ${post.parentUrl}\nFind the comment by ${post.inReplyTo?.author || 'the commenter'}: "${(post.inReplyTo?.comment || '').slice(0, 200)}" and reply to it.` : ''}
${post.flair ? `Flair/tag to select: ${post.flair}\n` : ''}${post.title ? `Title: ${post.title}\n` : ''}Text (publish EXACTLY this, keep line breaks; for an X thread "---" lines separate tweets):
"""
${post.body}
"""
${post.link ? `Link: ${post.link}\n` : ''}${img ? `Image to attach if the platform/format supports images: ${img}\n` : ''}
Steps: open a NEW tab, go to the right place, check you are logged in as the owner, quickly check the community's posting rules allow this post (if they clearly forbid it, do NOT post — report blocked), make sure the owner hasn't already posted the same thing there, then publish and capture the URL of the published post. For github awesome-list PRs: fork/edit the list's README in the web UI adding the entry in the right section, and open the PR with the given title/description.
Hard limits: publish ONLY this one item. Never type passwords or 2FA codes, never create accounts, never change settings, never like/upvote/follow/DM, never post anything else, never solve CAPTCHAs. If login, a CAPTCHA, an error or anything unexpected appears — stop and report failed with a note. Close the tab you opened when done.
Always set "reason": ok (published) · login_required (the site shows you are logged out / asks to log in) · site_blocked (the browser tool itself refuses to open or act on the site, e.g. "not allowed due to safety restrictions" — name the domain in the note) · rules_forbid (community rules forbid this post) · browser_unavailable (browser tools missing or the extension can't be reached at all) · error (anything else).`;
}

function checkReplies(post, cfg) {
  return `Use the Claude in Chrome browser tools (read only). Open a NEW tab at the owner's own post: ${post.url}
Read the comments/replies. Find up to 5 comments from OTHER people that ask a question, report a problem, or give feedback the owner hasn't answered yet (skip spam, trolls, and ones the owner already replied to). Ignore these already-seen comment URLs: ${(post.seen || []).slice(-30).join(' ') || 'none'}.
For each, draft a helpful, honest, human reply in the owner's voice (${cfg.marketing.voice}); short, specific, thank them when appropriate, never defensive, never invent features — say "good idea, I'll look into it" when something doesn't exist.
Do NOT post anything, do NOT like/vote — only read. Return comment_url (permalink if available, else the post url), author, comment (short quote), reply. Close the tab.`;
}

module.exports = { MK_SYSTEM, S, PLATFORMS, research, kit, publish, checkReplies };
