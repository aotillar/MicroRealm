// The rules a research run can switch off, and named combinations of them
// (scripts/research/bench.mjs).
//
// Each factor is one rule of the sim. Switching it off means balance.json overrides and/or
// source patches applied to a private copy of src/sim (under worlds/research/build), so the
// real sim, its C++ twin and the goldens are never touched. Every patch `find` must match
// exactly once, or the build fails: a stale patch can't silently test the wrong thing.
//
// `brief` marks the ten mechanics of the original research brief
// (docs/esp32_tiny_civilizations_design_playbook.html, "10 Anti-Stagnation Mechanics"),
// with the heat death it was meant to prevent.
const E = 'engine.js';
const anti = (o) => ({ anti_stagnation: o });

export const FACTORS = {
  govCap: {
    label: 'Governing cap & overextension',
    brief: 'snowball',
    config: anti({ governing_cap_base: 48 }),
  },
  coalition: {
    label: 'Hegemon "3 lives" coalition',
    brief: 'snowball',
    config: anti({ hegemon_region_share_pct: 101, hegemon_ae_threshold: 255 }),
  },
  partition: {
    label: 'Confederate partition on succession',
    brief: 'snowball',
    config: anti({ partition_min_regions: 49 }),
  },
  decadence: {
    label: 'Imperial decadence penalties',
    brief: 'snowball',
    config: anti({ decadence_max_econ_penalty_pct: 0, decadence_max_combat_penalty_pct: 0 }),
  },
  warBoredom: {
    label: 'War boredom (old wars end in white peace)',
    brief: 'frozen fronts',
    patches: [{ file: E, find: '(pairWarTicks >= anti.war_boredom_ticks && prng.nextBounded(48) === 0) ||', replace: '(false && pairWarTicks >= 0) ||' }],
  },
  peaceBoredom: {
    label: 'Peace boredom (long peace makes realms want war)',
    brief: 'hugbox',
    config: anti({ peace_boredom_ticks: 0x7fffffff }),
  },
  peaceGuard: {
    label: 'Island peace guard (forces a war after 160 ticks of peace)',
    brief: 'hugbox',
    patches: [{ file: E, find: 'if (this._globalPeaceTicks >= 160) {', replace: 'if (false) {' }],
  },
  ageCycle: {
    label: 'Dark / heroic / golden age cycle',
    brief: 'no comeback',
    patches: [{ file: E, find: '// 9. Dark -> Heroic / Golden Age Rubber-Banding\n    for (let f = 0; f < FACTION_COUNT; f++) {', replace: '// 9. Dark -> Heroic / Golden Age Rubber-Banding\n    for (let f = 0; f < 0; f++) {' }],
  },
  seasons: {
    label: 'Global seasons',
    brief: 'stale geography',
    config: anti({ season_duration_ticks: 0x7fffffff }),
  },
  cultureDrift: {
    label: 'Axelrod cultural drift & schisms',
    brief: 'stale culture',
    patches: [{ file: E, find: '// 5. 4-Byte Axelrod Cultural Diffusion & Rare Religious Schism\n    for (let r = 0; r < REGION_COUNT; r++) {', replace: '// 5. 4-Byte Axelrod Cultural Diffusion & Rare Religious Schism\n    for (let r = 0; r < 0; r++) {' }],
  },
  resourceSinks: {
    label: 'Resource depletion, booms & gold sinks',
    brief: 'saturation',
    patches: [
      { file: E, find: '          depl = satAddU8(depl, 2);', replace: '          depl = depl;' },
      { file: E, find: 'const bureauSink = treasury >> 6;', replace: 'const bureauSink = 0;' },
    ],
  },
  phoenix: {
    label: 'Phoenix tribes (keep 3+ realms)',
    brief: 'extinction',
    config: anti({ phoenix_min_factions: 0 }),
  },
  rebellion: {
    label: 'Separatist rebellions',
    patches: [{ file: E, find: '      if (prng.nextBounded(20) !== 0) continue;\n      if (this.probe !== null) {\n        this.probe.onRebellion(', replace: '      if (prng.nextBounded(20) !== 0 || true) continue;\n      if (this.probe !== null) {\n        this.probe.onRebellion(' }],
  },
  realmCap: {
    label: 'Realm-count cap (rebels found realms only below 8 alive)',
    patches: [
      { file: E, find: '(state.getFactionAliveFlags(core) & FactionAliveFlags.ALIVE) === 0 &&\n        activeFactions < 9', replace: '(state.getFactionAliveFlags(core) & FactionAliveFlags.ALIVE) === 0 &&\n        activeFactions < 16' },
      { file: E, find: '} else if (activeFactions < 8) {', replace: '} else if (activeFactions < 16) {' },
    ],
  },
  exhaustionPeace: {
    label: 'Exhaustion peace (a worn-out side gets peace)',
    patches: [{ file: E, find: '            weA >= 160 ||\n            weB >= 160\n          ) {', replace: '            false\n          ) {' }],
  },
  siegeLimit: {
    label: 'One siege per realm per tick',
    patches: [{ file: E, find: 'if (atk >= FACTION_COUNT || this._factionAtWar[atk] === 0 || this._siegeActed[atk] !== 0) {', replace: 'if (atk >= FACTION_COUNT || this._factionAtWar[atk] === 0) {' }],
  },
};
export const FACTOR_KEYS = Object.keys(FACTORS);

const SECTION6 = '    // 6. Border Matrix, Grudge/AE Decay, Idle Alliance Decay & War Boredom White Peace';
function assimilatePatch(need) {
  return { file: E, find: SECTION6, replace: [
    `    // (research) A held province that shares the crown's culture on ${need}+ axes becomes its own.`,
    '    for (let r = 0; r < REGION_COUNT; r++) {',
    '      const o = state.getRegionOwnerId(r);',
    '      if (o >= FACTION_COUNT || state.getRegionCoreOwnerId(r) === o) continue;',
    '      let m = 0;',
    '      for (let axis = 0; axis < 4; axis++) {',
    '        const d = state.getRegionCulture(r, axis) - state.getFactionCulture(o, axis);',
    '        if (d >= -1 && d <= 1) m++;',
    '      }',
    `      if (m >= ${need}) state.setRegionCoreOwnerId(r, o);`,
    '    }',
    SECTION6,
  ].join('\n') };
}

// New rules a run can switch ON (appended to a variant as "|on:a+b"). Research candidates only.
export const EXTRAS = {
  // Wealth is power: attack strength from the attacker's share of both realms' manpower,
  // not from a capped absolute (equal realms fight as hard as today; 2:1 levies hit ~1/3 harder).
  muster: {
    label: 'Muster: attack from the manpower ratio',
    patches: [{
      file: E,
      find: 'let atkBase = 40 + clampInt(atkManpower >> 5, 0, 80) + (atkTech - defTech) * 3;',
      replace: [
        'const defManpower = state.getFactionManpower(targetDef);',
        '      let atkBase = 40 + clampInt(((atkManpower * 160) / (atkManpower + defManpower + 1)) | 0, 10, 150) + (atkTech - defTech) * 3;',
      ].join('\n'),
    }],
  },
  // Round 2: a gentler muster. The manpower edge moves attack by at most +/-40 (equal realms as
  // today; 10:1 levies +33), so a newborn rebel isn't crushed the day it rises.
  musterSoft: {
    label: 'Muster (soft): attack +/-40 from the manpower balance',
    patches: [{
      file: E,
      find: 'let atkBase = 40 + clampInt(atkManpower >> 5, 0, 80) + (atkTech - defTech) * 3;',
      replace: [
        'const defManpower = state.getFactionManpower(targetDef);',
        '      let atkBase = 120 + (((atkManpower - defManpower) * 40) / (atkManpower + defManpower + 1) | 0) + (atkTech - defTech) * 3;',
      ].join('\n'),
    }],
  },
  // Round 2: levies regrow 8x slower (1/256 of the gap a tick, not 1/32), so losses linger.
  slowRegen: {
    label: 'Manpower regrows 8x slower',
    patches: [{ file: E, find: 'const mpGain = clampInt((mpCap - manpower) >> 5, 6, 90);', replace: 'const mpGain = clampInt((mpCap - manpower) >> 8, 1, 90);' }],
  },
  // Round 2: each war costs twice the army's base upkeep.
  warChest2: {
    label: 'War chest (steep): upkeep x (1 + 2 per war), no sieges when broke',
    patches: [
      { file: E, find: 'const armyUpkeep = (manpower >> 7) + (atWar ? manpower >> 7 : 0);', replace: 'const armyUpkeep = (manpower >> 7) * (1 + 2 * this._factionWarCount[f]);' },
      { file: E, find: '      if (atkManpower < 80) continue;', replace: ['      if (atkManpower < 80) continue;', '      if (state.getFactionTreasury(atk) <= 20) continue;'].join('\n') },
    ],
  },
  // Round 3: a realm born from another (rising, partition, fracture) takes a quarter of its
  // parent's levies and gold (at least the old fixed 650 / 380); the parent loses them.
  inherit: {
    label: 'Inheritance: heirs take 1/4 of the parent\'s levies and gold',
    patches: [{
      file: E,
      find: ['    state.setFactionTreasury(slot, 380);', '    state.setFactionManpower(slot, 650);'].join('\n'),
      replace: [
        '    let heirGold = 380;',
        '    let heirMen = 650;',
        '    if (parentFaction < FACTION_COUNT) {',
        '      const pg = state.getFactionTreasury(parentFaction);',
        '      const pm = state.getFactionManpower(parentFaction);',
        '      state.setFactionTreasury(parentFaction, pg - (pg >> 2));',
        '      state.setFactionManpower(parentFaction, pm - (pm >> 2));',
        '      if ((pg >> 2) > heirGold) heirGold = pg >> 2;',
        '      if ((pm >> 2) > heirMen) heirMen = pm >> 2;',
        '    }',
        '    state.setFactionTreasury(slot, heirGold);',
        '    state.setFactionManpower(slot, heirMen);',
      ].join('\n'),
    }],
  },
  // Round 4: culture means belonging. The crown's culture is its capital's (copied each politics
  // pulse), so it spreads outward through the existing Axelrod drift.
  crownCulture: {
    label: "Crown culture: a realm's culture is its capital's",
    patches: [{ file: E, find: SECTION6, replace: [
      '    // (research) The crown\'s culture is its seat\'s.',
      '    for (let f = 0; f < FACTION_COUNT; f++) {',
      '      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;',
      '      const capR = state.getFactionCapitalRegion(f);',
      '      if (capR >= REGION_COUNT) continue;',
      '      for (let axis = 0; axis < 4; axis++) state.setFactionCulture(f, axis, state.getRegionCulture(capR, axis));',
      '    }',
      SECTION6,
    ].join('\n') }],
  },
  // A held province whose culture matches the crown's (within +/-1, the drift rule's own match)
  // on 3 of 4 axes, or on all 4, becomes the holder's own (core). No clock: drift sets the pace.
  assimilate3: { label: 'Assimilation: 3 of 4 culture axes match the crown', patches: [assimilatePatch(3)] },
  assimilate4: { label: 'Assimilation: all 4 culture axes match the crown', patches: [assimilatePatch(4)] },
  // Round 5: reconnect the brief's quiet rules, each driven by the world's state, not a clock.
  // Coalition: forms unless the hegemon already faces a coalition (was: unless at war with anyone),
  // and dissolves once its target is back under a fair share of the island (brief: "below 1/N").
  coalitionFix: {
    label: 'Coalition: forms unless one is already fighting; dissolves under a fair share',
    patches: [
      {
        file: E,
        find: 'if (coalitionWars === 0 && coalCd === 0) {',
        replace: [
          'let coalitionActive = 0;',
          '        for (let p = 0; p < FACTION_COUNT; p++) {',
          '          if (p !== f && (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) !== 0 &&',
          '              state.getFactionActiveCoalitionTarget(p) === f &&',
          '              (state.getDiplomacyTruceFlags(p, f) & DiplomacyTruceFlags.AT_WAR) !== 0) coalitionActive++;',
          '        }',
          '        if (coalitionActive === 0 && coalCd === 0) {',
        ].join('\n'),
      },
      {
        file: E,
        find: ['      const isHegemon =', '        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);'].join('\n'),
        replace: [
          '      if (numReg * (activeFactions > 0 ? activeFactions : 1) < REGION_COUNT) {',
          '        for (let p = 0; p < FACTION_COUNT; p++) {',
          '          if (state.getFactionActiveCoalitionTarget(p) === f) state.setFactionActiveCoalitionTarget(p, FACTION_NONE);',
          '        }',
          '      }',
          '      const isHegemon =',
          '        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);',
        ].join('\n'),
      },
    ],
  },
  // Decadence tracks dominance (brief: "prolonged dominance"): it moves one step a pulse toward a
  // level set by how far the realm is above a fair share of the island (3x fair = 255), and rot
  // drains legitimacy (decadence / 32 a pulse) while a healthy realm recovers 2.
  decadenceDominance: {
    label: 'Decadence tracks dominance and drains legitimacy',
    patches: [{
      file: E,
      find: [
        '      if (overExt > 0) {',
        '        state.setFactionDecadence(f, satAddU8(state.getFactionDecadence(f), clampInt(overExt, 1, 8)));',
        '        state.setFactionLegitimacy(f, satSubU8(state.getFactionLegitimacy(f), clampInt(overExt, 1, 6)));',
        '      } else {',
        '        state.setFactionDecadence(f, satSubU8(state.getFactionDecadence(f), 2));',
        '        state.setFactionLegitimacy(f, satAddU8(state.getFactionLegitimacy(f), 2));',
        '      }',
      ].join('\n'),
      replace: [
        '      const fair = (REGION_COUNT / (activeFactions > 0 ? activeFactions : 1)) | 0;',
        '      const domTarget = numReg > fair ? clampInt((((numReg - fair) * 255) / (2 * fair)) | 0, 0, 255) : 0;',
        '      const dec0 = state.getFactionDecadence(f);',
        '      if (dec0 < domTarget) state.setFactionDecadence(f, dec0 + 1);',
        '      else if (dec0 > domTarget) state.setFactionDecadence(f, dec0 - 1);',
        '      const legitDelta = 2 - (state.getFactionDecadence(f) >> 5) - (overExt > 0 ? clampInt(overExt, 1, 6) : 0);',
        '      state.setFactionLegitimacy(f, clampInt(state.getFactionLegitimacy(f) + legitDelta, 0, 255));',
      ].join('\n'),
    }],
  },
  // Partition follows rot, not size: drop the "18+ provinces always split" path.
  partitionByRot: {
    label: 'Partition only for a realm with low legitimacy',
    patches: [{ file: E, find: '(legit <= anti.partition_max_legitimacy || numReg >= 18) &&', replace: '(legit <= anti.partition_max_legitimacy) &&' }],
  },
  // Ages are relative: each pulse, every realm's era score is measured against its rivals'
  // average, so golden means ahead of the pack and dark means behind it (no unbounded climb).
  ageRelative: {
    label: "Age cycle relative to rivals' average",
    patches: [{
      file: E,
      find: '    // 9. Dark -> Heroic / Golden Age Rubber-Banding',
      replace: [
        '    {',
        '      let eraSum = 0;',
        '      let eraN = 0;',
        '      for (let f = 0; f < FACTION_COUNT; f++) {',
        '        if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) { eraSum += state.getFactionEraScore(f); eraN++; }',
        '      }',
        '      if (eraN > 0) {',
        '        const eraMean = (eraSum / eraN) | 0;',
        '        for (let f = 0; f < FACTION_COUNT; f++) {',
        '          if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {',
        '            state.setFactionEraScore(f, clampInt(state.getFactionEraScore(f) - eraMean, -32768, 32767));',
        '          }',
        '        }',
        '      }',
        '    }',
        '    // 9. Dark -> Heroic / Golden Age Rubber-Banding',
      ].join('\n'),
    }],
  },
  // Diagnostic: the heroic age without its +20 siege attack (its +30 war appetite stays).
  noHeroicAttack: {
    label: 'Heroic age gives no siege bonus',
    patches: [{
      file: E,
      find: ['      if ((state.getFactionAliveFlags(atk) & FactionAliveFlags.HEROIC_AGE) !== 0) {', '        atkBase += 20;', '      }'].join('\n'),
      replace: '      // (research) no heroic siege bonus',
    }],
  },
  // The heroic comeback strikes up, not down: its +20 siege attack applies only against a realm
  // larger than the attacker (the brief's "satisfying comeback", not a massacre of the weak).
  heroicVsBigger: {
    label: 'Heroic siege bonus only against a bigger realm',
    patches: [{
      file: E,
      find: '      if ((state.getFactionAliveFlags(atk) & FactionAliveFlags.HEROIC_AGE) !== 0) {',
      replace: [
        '      if ((state.getFactionAliveFlags(atk) & FactionAliveFlags.HEROIC_AGE) !== 0 &&',
        '          state.getFactionNumRegions(targetDef) > state.getFactionNumRegions(atk)) {',
      ].join('\n'),
    }],
  },
  // Diagnostic: the dark age without its -25 appetite for war (its -15% tax stays).
  noDarkWarPenalty: {
    label: 'Dark age keeps its appetite for war',
    patches: [{ file: 'ai.js', find: '    if ((aliveFlags & FactionAliveFlags.DARK_AGE) !== 0) s -= 25;', replace: '    // (research) no dark-age war penalty' }],
  },
  // War is expensive: army upkeep scales with the number of wars; a bankrupt realm can't besiege.
  warChest: {
    label: 'War chest: upkeep per war, no sieges when broke',
    patches: [
      { file: E, find: 'const armyUpkeep = (manpower >> 7) + (atWar ? manpower >> 7 : 0);', replace: 'const armyUpkeep = (manpower >> 7) * (1 + this._factionWarCount[f]);' },
      { file: E, find: '      if (atkManpower < 80) continue;', replace: ['      if (atkManpower < 80) continue;', '      if (state.getFactionTreasury(atk) <= 20) continue;'].join('\n') },
    ],
  },
  // Defence has a price: each point of garrison refilled costs the owner 8 manpower.
  levy: {
    label: 'Levy: garrisons refill from manpower',
    patches: [{
      file: E,
      find: [
        '            if (gar < garTarget) {',
        '              state.setRegionGarrison(r, satAddU8(gar, 1));',
        '            }',
      ].join('\n'),
      replace: [
        '            if (gar < garTarget) {',
        '              const levyMp = state.getFactionManpower(owner);',
        '              if (levyMp >= 40) {',
        '                state.setRegionGarrison(r, satAddU8(gar, 1));',
        '                state.setFactionManpower(owner, levyMp - 8);',
        '              }',
        '            }',
      ].join('\n'),
    }],
  },
};

// ---- Rule set v2: the reconnected candidate (research round "full set", task 1.18) ----
// The same rules as v1 as switches, with three reconnected (coalition, partition, decadence,
// age cycle use their research versions when on), assimilation added, and the governing cap
// gone (it is off in the base). A v2 variant is "v2:off:" + keys joined with "+" ("v2:off:*" =
// every rule off). Each factor has what it adds when ON and what it changes when OFF.
const fromV1 = (k) => ({ label: FACTORS[k].label, brief: FACTORS[k].brief, off: { config: FACTORS[k].config, patches: FACTORS[k].patches } });
export const V2_BASE = { config: anti({ governing_cap_base: 48 }) };
export const FACTORS_V2 = {
  assimilation: {
    label: 'Assimilation: crown culture spreads; matching provinces become core',
    brief: 'new',
    on: { patches: [...EXTRAS.crownCulture.patches, ...EXTRAS.assimilate3.patches] },
  },
  coalition: { label: FACTORS.coalition.label, brief: 'snowball', on: { patches: EXTRAS.coalitionFix.patches }, off: { config: FACTORS.coalition.config } },
  partition: { label: 'Partition on succession (follows low legitimacy)', brief: 'snowball', on: { patches: EXTRAS.partitionByRot.patches }, off: { config: FACTORS.partition.config } },
  decadence: { label: 'Decadence (tracks dominance, drains legitimacy)', brief: 'snowball', on: { patches: EXTRAS.decadenceDominance.patches }, off: { config: FACTORS.decadence.config } },
  warBoredom: fromV1('warBoredom'),
  peaceBoredom: fromV1('peaceBoredom'),
  peaceGuard: fromV1('peaceGuard'),
  ageCycle: {
    label: 'Dark / heroic / golden ages (relative to rivals; heroic strikes bigger realms)',
    brief: 'no comeback',
    on: { patches: [...EXTRAS.ageRelative.patches, ...EXTRAS.heroicVsBigger.patches] },
    off: { patches: FACTORS.ageCycle.patches },
  },
  seasons: fromV1('seasons'),
  cultureDrift: fromV1('cultureDrift'),
  resourceSinks: fromV1('resourceSinks'),
  phoenix: fromV1('phoenix'),
  rebellion: fromV1('rebellion'),
  realmCap: fromV1('realmCap'),
  exhaustionPeace: fromV1('exhaustionPeace'),
  siegeLimit: fromV1('siegeLimit'),
};
export const FACTOR_KEYS_V2 = Object.keys(FACTORS_V2);

const BRIEF_SNOWBALL = ['govCap', 'coalition', 'partition', 'decadence'];

// Named runs from rounds 1-3, kept so old result tags still mean the same thing.
export const VARIANTS = {
  base: [],
  briefOff: BRIEF_SNOWBALL,
  realmCap16: ['realmCap'],
  noRebellion: ['rebellion'],
  perFrontSiege: ['siegeLimit'],
  noBoredomPeace: ['warBoredom'],
  noPeaceGuard: ['peaceGuard'],
  govCapOff: ['govCap'],
  partitionOff: ['partition'],
  coalitionOff: ['coalition'],
  decadenceOff: ['decadence'],
  allOff: [...BRIEF_SNOWBALL, 'rebellion', 'siegeLimit', 'warBoredom', 'peaceGuard'],
};

/**
 * The factors a variant switches off. A variant is a name above, or "off:" followed by
 * factor keys joined with "+" ("off:" alone is the sim as it is; "off:*" is every rule off),
 * optionally followed by "|on:" and EXTRAS keys joined with "+" (new candidate rules).
 */
export function factorsOff(variant) {
  variant = variant.split('|')[0];
  if (variant.startsWith('v2:off:')) {
    const rest = variant.slice(7);
    if (rest === '*') return [...FACTOR_KEYS_V2];
    return rest ? rest.split('+') : [];
  }
  if (variant.startsWith('off:')) {
    const rest = variant.slice(4);
    if (rest === '*') return [...FACTOR_KEYS];
    return rest ? rest.split('+') : [];
  }
  const v = VARIANTS[variant];
  if (!v) throw new Error(`unknown variant ${variant}`);
  return v;
}

/** The balance.json overrides and source patches for a variant. */
export function variantSpec(variant) {
  if (variant.startsWith('v2:')) {
    const off = factorsOff(variant);
    const config = structuredClone(V2_BASE.config);
    const patches = [];
    for (const k of off) if (!FACTORS_V2[k]) throw new Error(`unknown v2 factor ${k}`);
    for (const k of FACTOR_KEYS_V2) {
      const part = off.includes(k) ? FACTORS_V2[k].off : FACTORS_V2[k].on;
      for (const [sec, o] of Object.entries(part?.config ?? {})) config[sec] = { ...config[sec], ...o };
      patches.push(...(part?.patches ?? []));
    }
    return { off, on: [], set: 'v2', config, patches };
  }
  const off = factorsOff(variant);
  const config = {};
  const patches = [];
  for (const k of off) {
    const f = FACTORS[k];
    if (!f) throw new Error(`unknown factor ${k}`);
    for (const [sec, o] of Object.entries(f.config ?? {})) config[sec] = { ...config[sec], ...o };
    patches.push(...(f.patches ?? []));
  }
  const on = variant.includes('|on:') ? variant.split('|on:')[1].split('+').filter(Boolean) : [];
  for (const k of on) {
    const x = EXTRAS[k];
    if (!x) throw new Error(`unknown extra rule ${k}`);
    for (const [sec, o] of Object.entries(x.config ?? {})) config[sec] = { ...config[sec], ...o };
    patches.push(...(x.patches ?? []));
  }
  return { off, on, config, patches };
}
