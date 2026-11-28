// Token-saving model router.
//   Opus   = architect / guide / reviewer (plans the base, writes briefs, reviews) — used sparingly
//   Sonnet = main builder & fixer
//   Haiku  = easy tasks, docs, small edits
// Failed attempts escalate one tier: haiku -> sonnet -> opus.
const LADDER = ['haiku', 'sonnet', 'opus'];

function baseTier(difficulty) {
  if (difficulty <= 2) return 0;
  if (difficulty <= 4) return 1;
  return 1; // even the hardest tasks go to Sonnet first — with an Opus brief (see needsBrief)
}

function route(difficulty = 3, attempt = 0) {
  return LADDER[Math.min(LADDER.length - 1, baseTier(difficulty) + attempt)];
}

// Opus writes a just-in-time brief for hard tasks, or after a failed attempt.
function needsBrief(difficulty = 3, attempt = 0) {
  return difficulty >= 5 || (difficulty >= 4 && attempt >= 1);
}

// Fixed model for each pipeline stage (the flow chart shows these).
const STAGE_MODEL = {
  research: 'sonnet', ideate: 'opus', architect: 'opus', scaffold: 'opus',
  build: 'router', review: 'opus', fix: 'router', polish: 'haiku', publish: 'git'
};

const EFFORT = { research: 'low', ideate: 'high', architect: 'high', scaffold: 'medium', brief: 'medium', review: 'medium', build: 'medium', fix: 'medium' };

module.exports = { route, needsBrief, STAGE_MODEL, EFFORT, LADDER };
