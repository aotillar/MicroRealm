// Tiny Civilizations — a richer story grammar, fed the mechanics (tasks.md 2.11).
//
// The Gazette's grammar (expandGrammar) varied its wording but only knew an event's
// type, its realms, a place and a vague cause. Here each big event first gathers its
// hard facts, from the mechanics probe (probe.js) and the world as it stood: how many
// assaults a siege took and over how many hours, how strong the walls were and the
// odds of each assault, both armies when a war began, how long the peace had lasted,
// which hour of the war it is, how many provinces each side holds now, the ruler's age,
// the season. Then sentences are chosen whose conditions those facts meet, so a line
// only appears when it is true ("outnumbered" only when they were). The choice is
// seeded by the edition, so a back issue reads the same every time it is rebuilt.

import { EventType, FACTION_COUNT, REGION_COUNT, DiplomacyTruceFlags, GlobalSeason } from '../sim/constants.js';
import { getFactionName, getRegionName, getMonarchTitleAndName, createDeterministicRng, hashCombine } from './names.js';
import { namesAt } from './lineage.js';
import { siegeWinChance } from './probe.js';

const TICKS_PER_HOUR = 120;
const hours = (ticks) => Math.max(1, Math.round(ticks / TICKS_PER_HOUR));
// A small chance that is not zero reads "<1%", never "0%" (it still happens).
const pct = (x) => (x > 0 && x < 0.005 ? '<1%' : `${Math.round(x * 100)}%`);
const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const count = (n) => (n >= 0 && n < words.length ? words[n] : String(n));

/** Hard facts about one event, from the probe and the world. Only facts that are known. */
export function gatherFacts(ev, { probe = null, stateView, ledger = null, worldSeed = stateView.getWorldSeed() } = {}) {
  if (!ev) return null;
  const st = stateView;
  const view = namesAt(ledger, st, ev.tick);
  const realm = (f) => (f < FACTION_COUNT ? getFactionName(view, f) : null);
  const f = {
    type: ev.eventType,
    actorA: realm(ev.actorA),
    actorB: ev.actorB !== ev.actorA ? realm(ev.actorB) : null,
    region: ev.regionId < REGION_COUNT ? getRegionName(worldSeed, ev.regionId) : null,
  };
  // Facts about "now" (provinces held, ruler's age, war hour) come from the world as it
  // stands, so they are only true of an older event if the same realm (and, for the age,
  // the same ruler) still holds the slot, and the war is the one that was running then.
  const nowView = namesAt(ledger, st, st.getTick());
  const sameRealm = (s) => s < FACTION_COUNT && getFactionName(view, s) === getFactionName(nowView, s);
  if (ev.actorA < FACTION_COUNT) {
    f.monarchA = getMonarchTitleAndName(view, ev.actorA);
    if (sameRealm(ev.actorA)) {
      f.provA = st.getFactionNumRegions(ev.actorA);
      if (getMonarchTitleAndName(nowView, ev.actorA) === f.monarchA) f.rulerAgeA = st.getFactionRulerAge(ev.actorA);
    }
  }
  if (ev.actorB < FACTION_COUNT && ev.actorB !== ev.actorA && sameRealm(ev.actorB)) {
    f.provB = st.getFactionNumRegions(ev.actorB);
    const tf = st.getDiplomacyTruceFlags(ev.actorA < FACTION_COUNT ? ev.actorA : ev.actorB, ev.actorB);
    const warAgeHours = tf & DiplomacyTruceFlags.TRUCE_MASK;
    const sinceHours = (st.getTick() - ev.tick) / TICKS_PER_HOUR;
    // The war clock saturates at its mask; past that we can't tell it's the same war.
    const sameWar = warAgeHours < DiplomacyTruceFlags.TRUCE_MASK && warAgeHours >= sinceHours;
    if (sameRealm(ev.actorA) && (tf & DiplomacyTruceFlags.AT_WAR) !== 0 && sameWar) f.warHour = warAgeHours;
  }
  // Only when the event happened in the season still running (seasons turn every 400 ticks).
  const inThisSeason = st.getTick() - ev.tick <= st.getSeasonTicks();
  const season = st.getGlobalSeason();
  if (inThisSeason && season === GlobalSeason.SUN_DROUGHT) f.season = 'drought';
  else if (inThisSeason && season === GlobalSeason.ICE) f.season = 'ice';

  switch (ev.eventType) {
    case EventType.PROVINCE_CAPTURED:
    case EventType.CAPITAL_SACKED: {
      const s = probe?.siegeAt(ev.tick, ev.regionId, ev.actorA) ?? null;
      if (s) {
        f.walls = s.fort;
        f.chance = siegeWinChance(s.atkPower, s.defPower);
        f.garrisonLeft = s.garrison;
        if (s.landmarkBonus) f.landmarkDefense = true;
        const history = probe.siegesOn(ev.regionId, 0, ev.tick).filter((x) => x.atk === s.atk);
        f.assaults = history.length;
        f.siegeHours = history.length > 1 ? hours(ev.tick - history[0].tick) : 0;
        f.assaultsWon = history.filter((x) => x.won).length;
      }
      if (ev.eventType === EventType.CAPITAL_SACKED) f.loot = ev.magB;
      break;
    }
    case EventType.WAR_DECLARED: {
      f.armyA = ev.magA;
      f.armyB = ev.magB;
      const d = probe?.decisionFor(ev.actorA, ev.tick) ?? null;
      if (d) f.peaceHours = d.peaceTicks > 0 ? hours(d.peaceTicks) : 0;
      break;
    }
    case EventType.PEACE_SIGNED:
      f.hoursFought = hours(ev.magA);
      break;
    case EventType.REBELLION_ERUPTED: {
      f.unrest = ev.magA;
      f.separatism = ev.magB;
      break;
    }
    case EventType.MONARCH_DEATH:
      f.ageAtDeath = ev.magA;
      f.generation = ev.magB;
      break;
    default:
      break;
  }
  return f;
}

// Sentence rules: `when` says if the facts make it true, `say` writes it. Several may
// be true; the edition's seed picks among them.
const RULES = [
  // Sieges and sacks
  { when: (f) => f.assaults >= 12 && f.siegeHours >= 6, say: (f) => `The walls of ${f.region} withstood ${f.assaults} assaults over ${f.siegeHours} hours before they broke.` },
  { when: (f) => f.assaults >= 3 && f.siegeHours >= 1 && f.assaults < 12, say: (f) => `It took ${count(f.assaults)} assaults in ${f.siegeHours} hour${f.siegeHours === 1 ? '' : 's'} to carry ${f.region}.` },
  { when: (f) => f.chance !== undefined && f.chance < 0.15, say: (f) => `Each assault had barely a ${pct(f.chance)} chance against those defenses; the defenders' luck ran out.` },
  { when: (f) => f.chance !== undefined && f.chance >= 0.6, say: (f) => `The defense never stood much chance: ${pct(f.chance)} of assaults were bound to win.` },
  { when: (f) => f.walls >= 200, say: (f) => `Its walls were among the strongest on the island (${f.walls} of 255).` },
  { when: (f) => f.garrisonLeft === 0 && f.assaults >= 2, say: () => 'By the end not one defender was left on the walls.' },
  { when: (f) => f.landmarkDefense, say: (f) => `Even the landmark's sworn garrison could not save ${f.region}.` },
  { when: (f) => f.loot > 0, say: (f) => `The looters carried off ${f.loot} gold from the treasury.` },
  // Wars
  { when: (f) => f.armyA && f.armyB && f.armyA >= f.armyB * 2, say: (f) => `${f.actorA} fields ${f.armyA} men to ${f.actorB}'s ${f.armyB}: more than twice their number.` },
  { when: (f) => f.armyA && f.armyB && f.armyA * 4 < f.armyB * 3, say: (f) => `Outnumbered ${f.armyB} to ${f.armyA}, ${f.monarchA ?? f.actorA} chose war anyway.` },
  { when: (f) => f.armyA && f.armyB && f.armyA * 4 >= f.armyB * 3 && f.armyA < f.armyB * 2, say: (f) => `The two hosts are close in size: ${f.armyA} against ${f.armyB}.` },
  { when: (f) => f.peaceHours >= 12, say: (f) => `It ends ${f.peaceHours} hours of peace for ${f.actorA}.` },
  // Peace
  { when: (f) => f.hoursFought >= 24, say: (f) => `They had fought for ${f.hoursFought} hours, more than a full day.` },
  { when: (f) => f.hoursFought > 0 && f.hoursFought < 24, say: (f) => `The war lasted ${f.hoursFought} hours.` },
  // Risings
  { when: (f) => f.unrest >= 200, say: (f) => `Unrest in ${f.region} had reached ${f.unrest} of 255 before it broke.` },
  { when: (f) => f.separatism >= 150, say: (f) => `Its people had long thought of themselves apart (separatism ${f.separatism}).` },
  // Rulers
  { when: (f) => f.ageAtDeath >= 75, say: (f) => `The ruler lived to ${f.ageAtDeath}, a rare age on the island.` },
  { when: (f) => f.ageAtDeath && f.ageAtDeath < 50, say: (f) => `The ruler died young, at ${f.ageAtDeath}.` },
  { when: (f) => f.generation >= 8, say: (f) => `The line had already reached its ${f.generation}th generation.` },
  { when: (f) => f.rulerAgeA >= 70 && f.type !== EventType.MONARCH_DEATH, say: (f) => `${f.monarchA} is ${f.rulerAgeA}; the court is already counting the years.` },
  // Any event between two realms
  { when: (f) => f.warHour >= 12, say: (f) => `Their war is now in its ${f.warHour}th hour.` },
  { when: (f) => f.provA !== undefined && f.provB !== undefined && f.provA >= f.provB * 2 && f.provB > 0, say: (f) => `${f.actorA} now holds ${f.provA} provinces to ${f.actorB}'s ${f.provB}.` }, // provA >= 2
  { when: (f) => f.provA !== undefined && f.provB !== undefined && f.provB >= f.provA * 2 && f.provA > 0, say: (f) => `Even now ${f.actorA} holds only ${f.provA} province${f.provA === 1 ? '' : 's'} against ${f.actorB}'s ${f.provB}.` },
  { when: (f) => f.season === 'drought', say: () => 'It happened under a drought sky.' },
  { when: (f) => f.season === 'ice', say: () => 'It happened in the deep ice.' },
];

/**
 * Up to `max` true sentences about these facts, chosen with the edition's seed (so a
 * rebuilt back issue reads the same). Different rules, never the same one twice.
 */
export function factSentences(facts, seed, max = 2) {
  if (!facts) return [];
  const true_ = RULES.filter((r) => {
    try {
      return Boolean(r.when(facts));
    } catch {
      return false;
    }
  });
  const rng = createDeterministicRng(hashCombine(seed >>> 0, facts.type * 977 + (facts.region?.length ?? 0)));
  // Pick which true rules to use at random, but say them in the order the rules are
  // written (the big fact first, the detail after).
  const picked = [];
  const pool = [...true_];
  while (picked.length < max && pool.length > 0) picked.push(pool.splice(rng.nextBounded(pool.length), 1)[0]);
  picked.sort((x, y) => RULES.indexOf(x) - RULES.indexOf(y));
  return picked.map((r) => r.say(facts));
}
