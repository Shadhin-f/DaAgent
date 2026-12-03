// Pure scheduling policy: given the current window + limits + history, decide whether to work now.
const MIN = 60_000;

/** Clean up user-chosen slots: [[fromMin, toMin], ...] inside the window, sorted, overlapping/adjacent ones merged. */
function normalizeSlots(slots, windowMinutes = 300) {
  const xs = (Array.isArray(slots) ? slots : [])
    .map(s => Array.isArray(s) ? s : [s?.from, s?.to])
    .map(([a, b]) => [Math.round(+a), Math.round(+b)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b))
    .map(([a, b]) => [Math.max(0, Math.min(windowMinutes, a)), Math.max(0, Math.min(windowMinutes, b))])
    .filter(([a, b]) => b - a >= 5)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const s of xs) { const l = out.at(-1); if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else out.push([...s]); }
  return out.slice(0, 24);
}

const hm = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const slotLabel = ([a, b]) => `+${hm(a)}–${hm(b)}`;

/**
 * @returns {{action:'run'|'wait'|'anchor', reason:string, nextAt?:number, deadline?:number, mode?:string, slot?:number[]}}
 */
function decide({ now, block, lastUserTs, runs, limits, cfg, paused }) {
  const s = cfg.schedule;
  const work = s.workMinutes * MIN;

  if (paused) return { action: 'wait', reason: 'Paused by you' };

  if (limits) {
    if (limits.status === 'rejected' && limits.fiveHourResetsAt > now)
      return { action: 'wait', reason: 'Claude usage limit reached — waiting for reset', nextAt: limits.fiveHourResetsAt };
    if (limits.sevenDay != null && limits.sevenDay >= s.weeklyCap)
      return { action: 'wait', reason: `Weekly quota at ${(limits.sevenDay * 100) | 0}% — protecting your remaining week`, nextAt: limits.sevenDayResetsAt || now + 60 * MIN };
  }

  if (s.mode === 'custom') return decideSlots({ now, block, lastUserTs, runs, limits, s });

  if (!block) {
    if (!s.startWhenIdle) return { action: 'wait', reason: 'No active Claude window (idle start disabled)' };
    return { action: 'run', mode: 'idle', reason: 'No active 5h window — opening one and building now', deadline: now + work };
  }

  const ranHere = (runs || []).some(r => !r.held && r.start >= block.start - MIN && r.start < block.end);
  if (ranHere) return { action: 'wait', reason: 'Already worked this window — next window after reset', nextAt: block.end };

  const lastHourStart = block.end - s.lastHourMinutes * MIN;
  if (now < lastHourStart)
    return { action: 'wait', reason: 'Your window is open — DaAgent works in its last hour', nextAt: lastHourStart };

  if (block.end - now < 4 * MIN) return { action: 'wait', reason: 'Window about to reset', nextAt: block.end };

  const gate = gates({ now, lastUserTs, limits, s, until: block.end });
  if (gate) return gate;

  return { action: 'run', mode: 'last-hour', reason: 'Last hour of the window — using leftover capacity', deadline: Math.min(now + work, block.end - 2 * MIN) };
}

// shared "should I hold back for the owner?" checks
function gates({ now, lastUserTs, limits, s, until }) {
  if (limits && limits.fiveHour != null && limits.fiveHour >= s.fiveHourCapToStart && limits.fiveHourResetsAt > now)
    return { action: 'wait', reason: `This window is ${(limits.fiveHour * 100) | 0}% used — leaving it to you`, nextAt: until };
  if (s.deferWhileUserActive && lastUserTs && now - lastUserTs < s.userActiveMinutes * MIN)
    return { action: 'wait', reason: 'You are using Claude right now — waiting until you pause', nextAt: lastUserTs + s.userActiveMinutes * MIN };
  return null;
}

// Custom mode: the owner picked time frames inside the 5h window (minutes from the window start).
// DaAgent works through each frame once, ending at the frame's end (or 2 min before the reset).
function decideSlots({ now, block, lastUserTs, runs, limits, s }) {
  const W = s.windowHours * 60;
  const slots = normalizeSlots(s.slots, W);
  if (!slots.length) return { action: 'wait', reason: 'Custom schedule has no time slots — pick some in Schedule' };

  if (!block) {
    if (!s.startWhenIdle) return { action: 'wait', reason: 'No active Claude window — waiting for you to open one (idle start disabled)' };
    const first = slots[0];
    if (first[0] === 0) {
      const gate = gates({ now, lastUserTs, limits, s, until: now + 5 * MIN });
      if (gate) return gate;
      return { action: 'run', mode: 'slot', slot: first, reason: `No window open — opening one; slot ${slotLabel(first)} starts now`,
        deadline: now + Math.min(first[1] * MIN, W * MIN - 2 * MIN) };
    }
    return { action: 'anchor', reason: `No window open — starting one with a tiny ping so your slots (${slots.map(slotLabel).join(', ')}) line up` };
  }

  // a slot is "used" by a run of this window that was started for that slot (identity survives window re-estimates),
  // or by any other run (manual / auto mode) that started inside it
  const inWindow = (r) => !r.held && r.start >= block.start - 10 * MIN && r.start < block.end;   // held runs did no work
  const used = (sl, a, b) => (runs || []).some(r => inWindow(r) &&
    (Array.isArray(r.slot) ? r.slot[0] === sl[0] && r.slot[1] === sl[1] : r.start >= a - MIN && r.start < b));
  for (const sl of slots) {
    const a = block.start + sl[0] * MIN, b = Math.min(block.start + sl[1] * MIN, block.end - 2 * MIN);
    if (b - now < 4 * MIN || used(sl, a, b)) continue;      // finished, too short to bother, or already worked
    if (now < a) return { action: 'wait', reason: `Next work slot ${slotLabel(sl)} of this window`, nextAt: a };
    const gate = gates({ now, lastUserTs, limits, s, until: b });
    if (gate) return { ...gate, nextAt: Math.min(gate.nextAt, b) };
    return { action: 'run', mode: 'slot', slot: sl, reason: `Your work slot ${slotLabel(sl)}`, deadline: b };
  }
  return { action: 'wait', reason: 'All your work slots in this window are done — next window after reset', nextAt: block.end };
}

module.exports = { decide, normalizeSlots, slotLabel };
