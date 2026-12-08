// Tiny Civilizations — mechanics probe (tasks.md 2.5).
//
// The PC replay is exact, so it can watch the mechanics as they run. Attach a probe
// to a SimEngine (engine.probe = new MechanicsProbe()) before replaying a tape; the
// engine calls it at the moments that decide history:
//   onDecision  each faction's AI pulse: all six action scores, causes, the veto mask,
//               the softmax temperature and the action drawn (the Faction Brain, per turn);
//   onSiege     every siege attempt: both sides' power, both rolls, the garrison and
//               the bonuses that made the defense;
//   onRebellion a province that rose: its unrest and separatism against the thresholds;
//   onPeace     a war that ended: hours fought and both sides' exhaustion.
// It only watches (the engine never reads anything back), so a world replays exactly
// with or without it. The why cards (2.6) and odds (2.7) are built on these records.

import { MacroAction, FACTION_COUNT } from '../sim/constants.js';

export const SIEGE_ROLL = 55; // each side adds 0..54 (engine.js _stepWarSieges)
const MAX_RECORDS = 60000;

/** Exact chance the attacker wins one siege roll: atk + U[0,55) > def + U[0,55). */
export function siegeWinChance(atkPower, defPower) {
  let wins = 0;
  for (let i = 0; i < SIEGE_ROLL; i++) {
    for (let j = 0; j < SIEGE_ROLL; j++) if (atkPower + i > defPower + j) wins++;
  }
  return wins / (SIEGE_ROLL * SIEGE_ROLL);
}

export const ACTION_NAMES = Object.freeze({
  [MacroAction.WAR_RAID]: 'war',
  [MacroAction.FORTIFY_ISOLATE]: 'fortify',
  [MacroAction.TRADE_DIPLO]: 'trade and diplomacy',
  [MacroAction.EXPAND_SETTLE]: 'expand and settle',
  [MacroAction.SUBVERT_SPY]: 'spies',
  [MacroAction.FESTIVAL_REFORM]: 'festivals and reform',
});

export class MechanicsProbe {
  constructor() {
    this.lastDecision = new Array(FACTION_COUNT).fill(null);
    this.warDecisions = new Map(); // `${tick}:${faction}` -> decision that drew WAR_RAID
    this.sieges = [];
    this.rebellions = [];
    this.peaces = [];
    this.pairStats = new Map(); // `${atk}>${def}` -> { attempts, wins, firstTick, lastTick }
    // Every action each slot's mind drew, as tick * 8 + action, oldest first (tasks.md 0.6: the saga's
    // "what they kept choosing"). Kept whole: ~27k numbers for five days, ~200k for a month.
    this.decisions = Array.from({ length: FACTION_COUNT }, () => []);
  }

  onDecision(d) {
    this.lastDecision[d.faction] = d;
    if (d.arm >= 0 && d.faction < FACTION_COUNT) this.decisions[d.faction].push(d.tick * 8 + d.arm);
    if (d.arm === MacroAction.WAR_RAID) {
      this.warDecisions.set(`${d.tick}:${d.faction}`, d);
      if (this.warDecisions.size > MAX_RECORDS) this.warDecisions.delete(this.warDecisions.keys().next().value);
    }
  }

  onSiege(s) {
    const won = s.atkRoll > s.defRoll;
    this.sieges.push({ ...s, won });
    // A long-running world keeps the most recent records (a week of sieges is ~40k).
    if (this.sieges.length > MAX_RECORDS) this.sieges.splice(0, MAX_RECORDS >> 2);
    const k = `${s.atk}>${s.def}`;
    let st = this.pairStats.get(k);
    if (!st) {
      st = { attempts: 0, wins: 0, firstTick: s.tick, lastTick: s.tick };
      this.pairStats.set(k, st);
    }
    st.attempts++;
    if (won) st.wins++;
    st.lastTick = s.tick;
  }

  onRebellion(r) {
    this.rebellions.push(r);
    if (this.rebellions.length > MAX_RECORDS) this.rebellions.splice(0, MAX_RECORDS >> 2);
  }

  onPeace(p) {
    this.peaces.push(p);
    if (this.peaces.length > MAX_RECORDS) this.peaces.splice(0, MAX_RECORDS >> 2);
  }

  // ---- queries ---------------------------------------------------------------

  /**
   * The siege that took `region` at `tick`: the winning assault by `atk` (two realms
   * can assault one province in the same step, the second right after the first took it).
   */
  siegeAt(tick, region, atk = -1) {
    for (let i = this.sieges.length - 1; i >= 0; i--) {
      const s = this.sieges[i];
      if (s.tick < tick) break;
      if (s.tick === tick && s.region === region && s.won && (atk < 0 || s.atk === atk)) return s;
    }
    return null;
  }

  /** Every siege on one province in a window, oldest first. */
  siegesOn(region, sinceTick, untilTick) {
    return this.sieges.filter((s) => s.region === region && s.tick >= sinceTick && s.tick <= untilTick);
  }

  /** How often a slot's mind drew each action in [fromTick, toTick): six counts, by MacroAction. */
  decisionTally(faction, fromTick, toTick) {
    const out = new Array(6).fill(0);
    const log = this.decisions[faction] ?? [];
    let lo = 0, hi = log.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (Math.floor(log[m] / 8) < fromTick) lo = m + 1; else hi = m; }
    for (let i = lo; i < log.length; i++) {
      if (Math.floor(log[i] / 8) >= toTick) break;
      out[log[i] & 7]++;
    }
    return out;
  }

  decisionFor(faction, tick) {
    return this.warDecisions.get(`${tick}:${faction}`) ?? null;
  }

  rebellionAt(tick, region) {
    for (let i = this.rebellions.length - 1; i >= 0; i--) {
      const r = this.rebellions[i];
      if (r.tick < tick) break;
      if (r.tick === tick && r.region === region) return r;
    }
    return null;
  }

  peaceAt(tick, a, b) {
    for (let i = this.peaces.length - 1; i >= 0; i--) {
      const p = this.peaces[i];
      if (p.tick < tick) break;
      if (p.tick === tick && ((p.a === a && p.b === b) || (p.a === b && p.b === a))) return p;
    }
    return null;
  }

  /** Siege record of one side against another since a tick: attempts, wins, captures implied. */
  siegeRecord(atk, def, sinceTick = 0) {
    let attempts = 0;
    let wins = 0;
    for (const s of this.sieges) {
      if (s.tick < sinceTick || s.atk !== atk || s.def !== def) continue;
      attempts++;
      if (s.won) wins++;
    }
    return { attempts, wins };
  }
}
