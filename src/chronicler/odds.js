// Tiny Civilizations — odds and stakes, and Questions to Watch (tasks.md 2.7).
//
// Read straight from the world as it stands (and the probe's recent sieges): which
// provinces are under siege and how likely each is to fall, how close each war is
// to peace, whose ruler is near the end, which provinces are close to rising. Each
// edition then ends with a few open questions built from the biggest stakes.
//
// Mechanics mirrored here (engine.js): a siege assault needs atk + U[0,55) to beat
// def + U[0,55) and strips 2..10 garrison when it wins; a war past 12 h ends on 1 in 48
// politics pulses (one pulse per 6 min) or at once when a side's exhaustion hits 160;
// a ruler ages a year every 2 pulses and dies at a hidden max age, or earlier within
// 14 years of it; a province rises on 1 in 20 pulses once unrest >= 145, or once
// unrest >= 100 and unrest + separatism >= 210 (tasks.md 1.3).

import {
  FACTION_COUNT,
  REGION_COUNT,
  FactionAliveFlags,
  DiplomacyTruceFlags,
} from '../sim/constants.js';

// How far a province is past the line where it can rise (>= 0: it can), engine.js:
// unrest >= 145, or unrest >= 100 with unrest + separatism >= 210.
const overLine = (u, s) => Math.max(u - 145, Math.min(u - 100, u + s - 210));
import { getFactionName, getRegionName, getMonarchTitleAndName, getLandmarkName } from './names.js';
import { siegeWinChance } from './probe.js';

const TICKS_PER_HOUR = 120;
const TICK_HOURS = 1 / TICKS_PER_HOUR;

const alive = (st, f) => (st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0;
const atWar = (st, a, b) => (st.getDiplomacyTruceFlags(a, b) & DiplomacyTruceFlags.AT_WAR) !== 0;
// A small chance that is not zero reads "<1%", never "0%" (it still happens).
const pct = (x) => (x > 0 && x < 0.005 ? '<1%' : `${Math.round(x * 100)}%`);
const hrs = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`);

function neighbors(st, r) {
  const out = [];
  let lo = st.getRegionAdjMaskLo(r) >>> 0;
  while (lo) {
    out.push(31 - Math.clz32((lo & -lo) >>> 0));
    lo = (lo & (lo - 1)) >>> 0;
  }
  let hi = st.getRegionAdjMaskHi(r) >>> 0;
  while (hi) {
    out.push(32 + 31 - Math.clz32((hi & -hi) >>> 0));
    hi = (hi & (hi - 1)) >>> 0;
  }
  return out;
}

/**
 * @returns {{ sieges, wars, rulers, unrest, questions }}
 */
export function computeOdds(stateView, config, probe = null, { worldSeed = stateView.getWorldSeed() } = {}) {
  const st = stateView;
  const anti = config.anti_stagnation;
  const pulseTicks = anti.politics_pulse_ticks;
  const tick = st.getTick();
  const name = (f) => getFactionName(st, f);
  const place = (r) => getRegionName(worldSeed, r);
  const landmarkAt = new Map();
  for (let i = 0; i < 4; i++) {
    const r = st.getLandmarkRegion(i);
    if (r < REGION_COUNT && st.getLandmarkKind(i) !== 0) landmarkAt.set(r, i);
  }

  // Sieges: every province of a realm at war that borders its enemy. Power from the
  // probe's last assault on it when there is one (exact), else the front is quiet.
  const sieges = [];
  if (probe) {
    const recentSince = Math.max(0, tick - 6 * TICKS_PER_HOUR);
    const lastOn = new Map();
    for (const s of probe.sieges) if (s.tick >= recentSince) lastOn.set(s.region, s);
    for (const [region, s] of lastOn) {
      const owner = st.getRegionOwnerId(region);
      if (owner !== s.def || !atWar(st, s.atk, s.def)) continue;
      const p = siegeWinChance(s.atkPower, s.defPower);
      const garrison = st.getRegionGarrison(region);
      const winsNeeded = Math.max(1, Math.ceil(garrison / 6)); // a won assault strips ~6 on average
      const tries = probe.sieges.filter((x) => x.region === region && x.tick >= recentSince).length;
      const triesPerHour = tries / Math.max(1, (tick - recentSince) / TICKS_PER_HOUR);
      const hoursToFall = p > 0 && triesPerHour > 0 ? winsNeeded / (p * triesPerHour) : Infinity;
      const isCapital = st.getFactionCapitalRegion(owner) === region;
      const lm = landmarkAt.get(region);
      sieges.push({
        region, place: place(region), defender: owner, attacker: s.atk, defenderName: name(owner), attackerName: name(s.atk),
        garrison, chancePerAssault: p, assaultsPerHour: triesPerHour, hoursToFall, isCapital,
        // Named the way chronicle.js names it (kind and founder seed the name).
        landmark: lm !== undefined
          ? getLandmarkName(worldSeed, region, (st.getLandmarkKind(lm) * 131 + st.getLandmarkFounder(lm) * 17) >>> 0)
          : null,
        stake: isCapital ? 'capital' : lm !== undefined ? 'landmark' : 'province',
      });
    }
    sieges.sort((a, b) => a.hoursToFall - b.hoursToFall);
  }

  // Wars: hours fought, exhaustion, and when peace becomes likely.
  const wars = [];
  for (let a = 0; a < FACTION_COUNT; a++) {
    if (!alive(st, a)) continue;
    for (let b = a + 1; b < FACTION_COUNT; b++) {
      if (!alive(st, b) || !atWar(st, a, b)) continue;
      const hours = st.getDiplomacyTruceFlags(a, b) & DiplomacyTruceFlags.TRUCE_MASK;
      const exA = st.getFactionWarExhaustion(a);
      const exB = st.getFactionWarExhaustion(b);
      const boredHours = anti.war_boredom_ticks / TICKS_PER_HOUR;
      const meanRollHours = (48 * pulseTicks) / TICKS_PER_HOUR; // expected wait once past boredom
      const toBoredom = Math.max(0, boredHours - hours);
      wars.push({
        a, b, aName: name(a), bName: name(b), hours, exhaustionA: exA, exhaustionB: exB,
        expectedHoursLeft: toBoredom + meanRollHours,
        peaceChancePerHour: hours >= boredHours ? 1 - (47 / 48) ** (TICKS_PER_HOUR / pulseTicks) : 0,
      });
    }
  }
  wars.sort((x, y) => y.hours - x.hours);

  // Rulers near the end of their span (max age is hidden in the state, not on screen).
  const rulers = [];
  for (let f = 0; f < FACTION_COUNT; f++) {
    if (!alive(st, f)) continue;
    const age = st.getFactionRulerAge(f);
    const maxAge = st.getFactionRulerMaxAge(f);
    const yearsLeft = maxAge - age;
    const hoursPerYear = (2 * pulseTicks) * TICK_HOURS;
    let pDieNextHour = 0;
    if (yearsLeft <= 14) {
      const yearsInHour = Math.round(1 / hoursPerYear);
      let survive = 1;
      for (let k = 1; k <= yearsInHour; k++) {
        const a = age + k;
        if (a >= maxAge) { survive = 0; break; }
        if (a > maxAge - 14) survive *= 1 - 1 / Math.min(20, Math.max(2, maxAge - a + 2));
      }
      pDieNextHour = 1 - survive;
    }
    rulers.push({ faction: f, realm: name(f), ruler: getMonarchTitleAndName(st, f), age, yearsLeft, hoursLeftAtMost: yearsLeft * hoursPerYear, pDieNextHour, gen: st.getFactionDynastyGen(f) });
  }
  rulers.sort((x, y) => x.hoursLeftAtMost - y.hoursLeftAtMost);

  // Provinces close to rising.
  const unrest = [];
  for (let r = 0; r < REGION_COUNT; r++) {
    const owner = st.getRegionOwnerId(r);
    if (owner >= FACTION_COUNT || st.getFactionCapitalRegion(owner) === r) continue;
    const u = st.getRegionUnrest(r);
    const s = st.getRegionSeparatism(r);
    const over = overLine(u, s);
    if (over < -25) continue;
    // What stops a rising even past the line (engine.js, separatist rebellions).
    let blocked = null;
    if (st.getFactionNumRegions(owner) < 3) blocked = 'its realm is too small to lose it';
    else if (st.getFactionRecentUprisingCd(owner) !== 0) blocked = 'its realm just put down a rising';
    else if (landmarkAt.has(r) && u < 230) blocked = 'a landmark garrison holds it';
    unrest.push({ region: r, place: place(r), owner, ownerName: name(owner), unrest: u, separatism: s, ready: over >= 0 && !blocked, blocked });
  }
  unrest.sort((x, y) => overLine(y.unrest, y.separatism) - overLine(x.unrest, x.separatism));

  // Questions to watch: the biggest stakes, one of each kind where there is one.
  const questions = [];
  const capSiege = sieges.find((s) => s.isCapital) ?? sieges[0];
  if (capSiege) {
    const what = capSiege.isCapital ? 'capital' : capSiege.landmark ? capSiege.landmark : 'province';
    const pace = capSiege.chancePerAssault <= 0
      ? '; against walls this strong no assault can win right now, so it stands until the walls crumble or the war ends'
      : `; each assault by ${capSiege.attackerName} wins ${pct(capSiege.chancePerAssault)} of the time${
        !Number.isFinite(capSiege.hoursToFall) ? ''
          // Wars last about half a day (1.14), so a siege of more than a week won't end in a capture.
          : capSiege.hoursToFall > 168 ? ', far too slow to take it before the war is likely over'
          : `, so at this pace it falls in about ${hrs(capSiege.hoursToFall)}`}`;
    questions.push(`Will ${capSiege.place} hold? ${capSiege.defenderName}'s ${what} has ${capSiege.garrison} defenders${pace}.`);
  }
  if (wars[0]) {
    const w = wars[0];
    const tired = Math.max(w.exhaustionA, w.exhaustionB) >= 80
      ? `exhaustion ${w.exhaustionA} and ${w.exhaustionB} of the 160 that forces peace`
      : `neither side is worn out (exhaustion ${w.exhaustionA} and ${w.exhaustionB} of 160), so only war-weariness ends it`;
    questions.push(`Will the war between ${w.aName} and ${w.bName} end? Hour ${w.hours}; ${tired}${w.peaceChancePerHour > 0 ? `: about a ${pct(w.peaceChancePerHour)} chance of peace each hour` : `, possible from hour 12`}.`);
  }
  const old = rulers.find((r) => r.yearsLeft <= 10);
  if (old) {
    questions.push(`Who follows ${old.ruler} of ${old.realm}? Age ${old.age}, with at most ${old.yearsLeft} years (${hrs(old.hoursLeftAtMost)}) left; ${pct(old.pDieNextHour)} chance of a succession within the hour.`);
  }
  const ready = unrest.find((u) => u.ready);
  if (ready && questions.length < 4) {
    questions.push(`Will ${ready.place} rise against ${ready.ownerName}? Unrest ${ready.unrest}, separatism ${ready.separatism}: past the line, it rises on about 1 pulse in 20 (within the hour, ${pct(1 - (19 / 20) ** 10)}).`);
  }
  return { tick, sieges, wars, rulers, unrest, questions };
}
