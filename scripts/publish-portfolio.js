// Add (or refresh) a project on the portfolio site by hand: node scripts/publish-portfolio.js <slug>
// DaAgent does this automatically when it ships a project; use this for older projects or after a failed push.
// Uses data/registry.json for the project and one Sonnet call (your Claude subscription, no API key).
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const store = require('../src/store');
const portfolio = require('../src/portfolio');
const { runClaude } = require('../src/claude');

(async () => {
  const slug = process.argv[2];
  const reg = store.load('registry', []);
  if (!slug) { console.log('usage: node scripts/publish-portfolio.js <slug>\nprojects: ' + reg.map(r => r.slug).join(', ')); process.exit(2); }
  const r = reg.find(x => x.slug === slug);
  if (!r) { console.error(`no project "${slug}" in registry`); process.exit(2); }
  if (!r.dir || !fs.existsSync(r.dir)) { console.error(`project folder missing: ${r.dir}`); process.exit(2); }
  const ctx = path.join(config.DATA, 'contexts', slug + '.md');
  const p = { id: r.id, slug: r.slug, name: r.name, dir: r.dir, repoUrl: r.repoUrl, idea: { tagline: r.tagline, pitch: r.pitch, category: r.category, tags: r.tags,
    stack: '' }, plan: { run_command: r.run, test_command: fs.existsSync(path.join(r.dir, 'package.json')) ? 'npm test' : '' }, ctx };
  const res = await portfolio.publishProject(p, (o) => runClaude(o), (m) => console.log(m));
  if (res.ok) { console.log('Portfolio updated: ' + res.url); process.exit(0); }
  console.error('Not updated: ' + (res.err || 'skipped')); process.exit(1);
})();
