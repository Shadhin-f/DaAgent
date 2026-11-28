// Pure scheduling policy: given the current window + limits + history, decide whether to work now.
const MIN = 60_000;

/**
 * @returns {{action:'run'|'wait', reason:string, nextAt?:number, deadline?:number, mode?:string}}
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

  if (!block) {
    if (!s.startWhenIdle) return { action: 'wait', reason: 'No active Claude window (idle start disabled)' };
    return { action: 'run', mode: 'idle', reason: 'No active 5h window — opening one and building now', deadline: now + work };
  }

  const ranHere = (runs || []).some(r => r.start >= block.start - MIN && r.start < block.end);
  if (ranHere) return { action: 'wait', reason: 'Already worked this window — next window after reset', nextAt: block.end };

  const lastHourStart = block.end - s.lastHourMinutes * MIN;
  if (now < lastHourStart)
    return { action: 'wait', reason: 'Your window is open — DaAgent works in its last hour', nextAt: lastHourStart };

  if (block.end - now < 4 * MIN) return { action: 'wait', reason: 'Window about to reset', nextAt: block.end };

  if (limits && limits.fiveHour != null && limits.fiveHour >= s.fiveHourCapToStart && limits.fiveHourResetsAt > now)
    return { action: 'wait', reason: `This window is ${(limits.fiveHour * 100) | 0}% used — leaving it to you`, nextAt: block.end };

  if (s.deferWhileUserActive && lastUserTs && now - lastUserTs < s.userActiveMinutes * MIN)
    return { action: 'wait', reason: 'You are using Claude right now — waiting until you pause', nextAt: lastUserTs + s.userActiveMinutes * MIN };

  return { action: 'run', mode: 'last-hour', reason: 'Last hour of the window — using leftover capacity', deadline: Math.min(now + work, block.end - 2 * MIN) };
}

module.exports = { decide };
