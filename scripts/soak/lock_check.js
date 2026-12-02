// The "no forever-empire" check (tasks.md 1.18, 1.22). A world is locked when a hegemon can no
// longer fall: nobody is at war with it and no realm is free to join a coalition against it
// (every other realm is in truce with it). How long the hegemon stays on top doesn't matter;
// a hegemon may last as long as the rules let it.
//
// Truces count down one step every decision pulse and are at most TRUCE_MASK steps long, and a
// coalition forms at the next politics pulse once a realm is out of truce. So by the rules alone a
// lock can't last longer than the longest truce plus one politics pulse. The bound comes from the
// rules, not from a chosen duration; a longer lock means a rule stopped working.
import { FACTION_COUNT, FactionAliveFlags, DiplomacyTruceFlags } from '../../src/sim/index.js';

/** Ticks a hegemon may be out of reach of every coalition before something is wrong. */
export function lockBoundTicks(config) {
  return DiplomacyTruceFlags.TRUCE_MASK * config.ai.decision_pulse_ticks + config.anti_stagnation.politics_pulse_ticks;
}

/** True when some hegemon has nobody at war with it and nobody free to join a coalition. */
export function anyLockedHegemon(state) {
  const alive = (f) => (state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0;
  for (let f = 0; f < FACTION_COUNT; f++) {
    if (!alive(f) || (state.getFactionAliveFlags(f) & FactionAliveFlags.HEGEMON) === 0) continue;
    let reachable = false;
    for (let p = 0; p < FACTION_COUNT && !reachable; p++) {
      if (p === f || !alive(p)) continue;
      const tf = state.getDiplomacyTruceFlags(p, f);
      // At war with it (a siege can take its land), or out of truce (free to join a coalition).
      if ((tf & DiplomacyTruceFlags.AT_WAR) !== 0 || (tf & DiplomacyTruceFlags.TRUCE_MASK) === 0) reachable = true;
    }
    if (!reachable) return true;
  }
  return false;
}
