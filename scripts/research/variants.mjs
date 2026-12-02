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

// The coalition forms unless one is already fighting the hegemon (was: unless the hegemon is at
// war with anyone). Shared by coalitionFix and coalitionUntilSafe.
const EXTRAS_COALITION_FORM = {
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
};

// Decadence moves one step a politics pulse toward a target set by how far the realm is past a
// starting line, reaching 255 at the whole island; rot drains legitimacy (decadence / 32 a pulse)
// while a healthy realm recovers 2. Replaces the base rule the same way decadenceDominance does.
function decadencePatch(from) {
  const line = from === 'hegemon'
    ? '      const rotFrom = ((REGION_COUNT * anti.hegemon_region_share_pct + 99) / 100) | 0;'
    : '      const rotFrom = (REGION_COUNT / (activeFactions > 0 ? activeFactions : 1)) | 0;';
  return {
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
      line,
      '      const domTarget = numReg > rotFrom ? clampInt((((numReg - rotFrom) * 255) / (REGION_COUNT - rotFrom)) | 0, 0, 255) : 0;',
      '      const dec0 = state.getFactionDecadence(f);',
      '      if (dec0 < domTarget) state.setFactionDecadence(f, dec0 + 1);',
      '      else if (dec0 > domTarget) state.setFactionDecadence(f, dec0 - 1);',
      '      const legitDelta = 2 - (state.getFactionDecadence(f) >> 5) - (overExt > 0 ? clampInt(overExt, 1, 6) : 0);',
      '      state.setFactionLegitimacy(f, clampInt(state.getFactionLegitimacy(f) + legitDelta, 0, 255));',
    ].join('\n'),
  };
}

// Round v3.3: rot that builds over an empire's life, not from its size now. Both replace the base
// decadence rule; rot drains legitimacy (decadence / 32 a pulse) while a healthy realm recovers 2.
//   dominant: +1 a politics pulse while above a fair share of the island, -1 while at or below it
//             (the pace the sim's decadence already moved at).
//   conquest: fades 1 a pulse only while at or below a fair share; conquest adds it (rotByConquest).
const DECADENCE_BASE = [
  '      if (overExt > 0) {',
  '        state.setFactionDecadence(f, satAddU8(state.getFactionDecadence(f), clampInt(overExt, 1, 8)));',
  '        state.setFactionLegitimacy(f, satSubU8(state.getFactionLegitimacy(f), clampInt(overExt, 1, 6)));',
  '      } else {',
  '        state.setFactionDecadence(f, satSubU8(state.getFactionDecadence(f), 2));',
  '        state.setFactionLegitimacy(f, satAddU8(state.getFactionLegitimacy(f), 2));',
  '      }',
].join('\n');
function rotPatch(mode) {
  return {
    file: E,
    find: DECADENCE_BASE,
    replace: [
      '      const fairShare = (REGION_COUNT / (activeFactions > 0 ? activeFactions : 1)) | 0;',
      '      const dec0 = state.getFactionDecadence(f);',
      mode === 'dominant'
        ? '      state.setFactionDecadence(f, numReg > fairShare ? satAddU8(dec0, 1) : satSubU8(dec0, 1));'
        : '      if (numReg <= fairShare) state.setFactionDecadence(f, satSubU8(dec0, 1));',
      '      const legitDelta = 2 - (state.getFactionDecadence(f) >> 5) - (overExt > 0 ? clampInt(overExt, 1, 6) : 0);',
      '      state.setFactionLegitimacy(f, clampInt(state.getFactionLegitimacy(f) + legitDelta, 0, 255));',
    ].join('\n'),
  };
}
// Each province a realm takes while above a fair share adds 16 rot (the sim's own per-province
// magnitude: a lost province already costs 16 war exhaustion); each province lost takes 16 away.
const ROT_BY_CONQUEST = {
  file: E,
  find: [
    '          this._factionRegionCounts[atk]++;',
    '          if (this._factionRegionCounts[targetDef] > 0) {',
    '            this._factionRegionCounts[targetDef]--;',
    '          }',
  ].join('\n'),
  replace: [
    '          this._factionRegionCounts[atk]++;',
    '          if (this._factionRegionCounts[targetDef] > 0) {',
    '            this._factionRegionCounts[targetDef]--;',
    '          }',
    '          {',
    '            let aliveN = 0;',
    '            for (let q = 0; q < FACTION_COUNT; q++) if ((state.getFactionAliveFlags(q) & FactionAliveFlags.ALIVE) !== 0) aliveN++;',
    '            const fairN = (REGION_COUNT / (aliveN > 0 ? aliveN : 1)) | 0;',
    '            if (this._factionRegionCounts[atk] > fairN) state.setFactionDecadence(atk, satAddU8(state.getFactionDecadence(atk), LOST_PROVINCE_EXHAUSTION));',
    '            state.setFactionDecadence(targetDef, satSubU8(state.getFactionDecadence(targetDef), LOST_PROVINCE_EXHAUSTION));',
    '          }',
  ].join('\n'),
};
// A truce whose length comes from the war's toll: at peace it is set to the more exhausted side's
// exhaustion / 4 decision pulses (the time that side needs to recover at peace), counted down as
// before. Unlike truceByRecovery it can't stall while a realm fights elsewhere.
const TRUCE_BY_TOLL = ['A', 'B'].map((x) => ({
  file: E,
  find: `              (tf${x} & ~(DiplomacyTruceFlags.AT_WAR | DiplomacyTruceFlags.TRUCE_MASK)) | truceQuarter`,
  replace: `              (tf${x} & ~(DiplomacyTruceFlags.AT_WAR | DiplomacyTruceFlags.TRUCE_MASK)) | clampInt((weA > weB ? weA : weB) >> 2, 1, 63)`,
}));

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
      EXTRAS_COALITION_FORM,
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
  // Round v3 (task 1.18 realignment): no scripted split. A hegemon is no longer cut in half on
  // its third coalition or at 30 provinces; it falls by the routes the world has (wars,
  // coalitions, rebellion, succession), driven by state.
  noScriptedSplit: {
    label: 'No scripted split ("3 lives" or 30 provinces)',
    patches: [{ file: E, find: 'if (state.getFactionHegemonLives(f) === 0 || numReg >= 30) {', replace: 'if (false) { // (research) no scripted split' }],
  },
  // Round v3: the coalition forms as in coalitionFix, but stands down once its target is no
  // longer a hegemon (was: only once it is back under a fair share, about 6 provinces).
  coalitionUntilSafe: {
    label: 'Coalition: forms unless one is fighting; stands down once the target is no hegemon',
    patches: [
      EXTRAS_COALITION_FORM,
      {
        file: E,
        find: ['      const isHegemon =', '        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);'].join('\n'),
        replace: [
          '      const isHegemon =',
          '        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);',
          '      if (!isHegemon) {',
          '        for (let p = 0; p < FACTION_COUNT; p++) {',
          '          if (state.getFactionActiveCoalitionTarget(p) === f) state.setFactionActiveCoalitionTarget(p, FACTION_NONE);',
          '        }',
          '      }',
        ].join('\n'),
      },
    ],
  },
  // Round v3: no timers. War boredom (white-peace roll and the AI's war fatigue after 1,440
  // ticks), peace boredom (360), the island peace guard (160) and seasons (400) never trigger.
  // With seasons off the island stays in season 0, Plenty.
  noClocks: {
    label: 'No timers: war/peace boredom, peace guard, seasons',
    config: anti({ war_boredom_ticks: 0x7fffffff, peace_boredom_ticks: 0x7fffffff, season_duration_ticks: 0x7fffffff }),
    patches: [{ file: E, find: 'if (this._globalPeaceTicks >= 160) {', replace: 'if (false) { // (research) no peace guard' }],
  },
  // Round v3.1: reform treats symptoms. A festival restores legitimacy and calms unrest, but no
  // longer erases decadence, which follows dominance alone; the AI's urge for one comes from
  // unrest and low legitimacy (what it still fixes), not decadence.
  festivalLegitOnly: {
    label: 'Festivals restore legitimacy, not decadence',
    patches: [
      { file: 'ai.js', find: '    state.setFactionDecadence(factionId, satSubU8(decadence, 8));', replace: '    // (research) festivals no longer erase decadence' },
      { file: 'ai.js', find: '    const cDec = (decadence >> 1) + avgUnrest;', replace: '    const cDec = avgUnrest;' },
    ],
  },
  // Round v3.1: a coalition lasts as long as its war. Members stand down when they make peace
  // with the target (not at a size line); a new one forms only while the realm is a hegemon, no
  // coalition is fighting it, and from realms out of truce with it (recovered from the last war).
  coalitionByWar: {
    label: 'Coalition lasts as long as its war; members must be out of truce to join',
    patches: [
      EXTRAS_COALITION_FORM,
      {
        file: E,
        find: ['      const isHegemon =', '        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);'].join('\n'),
        replace: [
          '      for (let p = 0; p < FACTION_COUNT; p++) {',
          '        if (state.getFactionActiveCoalitionTarget(p) === f &&',
          '            (state.getDiplomacyTruceFlags(p, f) & DiplomacyTruceFlags.AT_WAR) === 0) state.setFactionActiveCoalitionTarget(p, FACTION_NONE);',
          '      }',
          '      const isHegemon =',
          '        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);',
        ].join('\n'),
      },
      { file: E, find: '            if ((tf & DiplomacyTruceFlags.AT_WAR) !== 0) continue;', replace: '            if ((tf & (DiplomacyTruceFlags.AT_WAR | DiplomacyTruceFlags.TRUCE_MASK)) !== 0) continue;' },
    ],
  },
  // Round v3.2: where rot starts. v3.1's dominance rot (fair share -> 3x fair share) caps
  // realms near 18 provinces. Two placements on lines the island already has, both reaching
  // full rot only at the whole island: from the hegemon line, or from a fair share.
  decadenceFromHegemon: { label: 'Decadence from the hegemon line up to the whole island', patches: [decadencePatch('hegemon')] },
  decadenceFromFair: { label: 'Decadence from a fair share up to the whole island', patches: [decadencePatch('fair')] },
  // Round v3.3: rot over an empire's life (see rotPatch), and a truce set by the war's toll.
  rotWhileDominant: { label: 'Rot grows while above a fair share, fades below it', patches: [rotPatch('dominant')] },
  rotByConquest: { label: 'Rot grows with each province taken above a fair share', patches: [rotPatch('conquest'), ROT_BY_CONQUEST] },
  truceByToll: { label: "Truce length from the war's toll (exhaustion / 4 pulses)", patches: TRUCE_BY_TOLL },
  // Round v3b: cooldowns become state, one at a time (task 1.18 realignment).
  // A truce lasts until both sides have recovered from the war (exhaustion back to 0), not 120 ticks.
  truceByRecovery: {
    label: 'Truce until both sides recover (exhaustion 0), not 120 ticks',
    patches: [{
      file: E,
      find: '            state.setDiplomacyTruceFlags(f, p, (tf & ~DiplomacyTruceFlags.TRUCE_MASK) | (truce - 1));',
      replace: [
        '            if (state.getFactionWarExhaustion(f) === 0 && state.getFactionWarExhaustion(p) === 0) {',
        '              state.setDiplomacyTruceFlags(f, p, tf & ~DiplomacyTruceFlags.TRUCE_MASK);',
        '            }',
      ].join('\n'),
    }],
  },
  // No 36-pulse lockout on declaring another war; exhaustion and wars in progress already weigh in.
  noWarDeclCd: {
    label: 'No cooldown after declaring a war',
    patches: [{ file: 'ai.js', find: '      state.setFactionActionCd(factionId, 7, 36);', replace: '      // (research) no war-declaration cooldown' }],
  },
  // No 240-tick lock on further risings in a realm (or in a newborn one); unrest alone decides.
  noUprisingCd: { label: 'No uprising cooldown', config: anti({ recent_uprising_cooldown_ticks: 0 }) },
  // Razed land can be resettled at once (was locked 25 ticks).
  noResettleLock: { label: 'No resettlement lockout', config: anti({ razed_resettlement_lockout_ticks: 0 }) },
  // No coalition cooldown (with coalitionByWar a realm joins only once out of truce with the target).
  noCoalitionCd: {
    label: 'No coalition cooldown',
    patches: [{ file: E, find: '            state.setFactionActionCd(f, 6, 16);', replace: '            // (research) no coalition cooldown' }],
  },
  // No repeat penalty on the AI's last action (was 4 decision pulses of -18 a pulse).
  noActionCd: { label: 'No AI repeat cooldown', config: { ai: { action_cooldown_base: 0 } } },
  // Bordering allies drift apart once their opinion has soured, not after 80 ticks of peace.
  allianceByOpinion: {
    label: 'Alliances lapse when opinion sours, not after 80 ticks of peace',
    patches: [{ file: E, find: '            state.getFactionPeaceTicks(a) > 80 &&', replace: '            state.getDiplomacyOpinion(a, b) < 0 &&' }],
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

// Named candidates ("@name" as a variant), so long rule lists get short, distinct file names.
const FULL_ON = 'crownCulture+assimilate3+decadenceDominance+partitionByRot+ageRelative+heroicVsBigger';
const V32_ON = 'crownCulture+assimilate3+partitionByRot+ageRelative+heroicVsBigger+coalitionByWar+noScriptedSplit+noClocks+festivalLegitOnly+warChest';
const V33_ON = `${V32_ON}+noWarDeclCd+noUprisingCd+noResettleLock+noCoalitionCd+noActionCd+allianceByOpinion`;
export const PRESETS = {
  today: 'off:',
  // The reconnected "full set" of the 1.18 year run.
  fullSet: `off:govCap|on:${FULL_ON}+coalitionFix`,
  // Column 3 with the age fix, so it differs from the full set only in the snowball brakes.
  col3fair: 'off:govCap+coalition+partition+decadence|on:crownCulture+assimilate3+ageRelative+heroicVsBigger',
  // v3 (realignment 2026-12-01): no scripted split, coalition until the target is safe, no timers,
  // the mild war chest as the treasury route.
  v3: `off:govCap|on:${FULL_ON}+coalitionUntilSafe+noScriptedSplit+noClocks+warChest`,
  v3noChest: `off:govCap|on:${FULL_ON}+coalitionUntilSafe+noScriptedSplit+noClocks`,
  // v3.1 (2026-12-01): festivals restore legitimacy only; a coalition lasts as long as its war.
  v31: `off:govCap|on:${FULL_ON}+coalitionByWar+noScriptedSplit+noClocks+festivalLegitOnly+warChest`,
  v31noChest: `off:govCap|on:${FULL_ON}+coalitionByWar+noScriptedSplit+noClocks+festivalLegitOnly`,
  // v3.2: v3.1 with rot starting at the hegemon line or a fair share, reaching full at the whole island.
  v32hegemon: `off:govCap|on:${V32_ON}+decadenceFromHegemon`,
  v32fair: `off:govCap|on:${V32_ON}+decadenceFromFair`,
  // v3.3: rot over an empire's life, with the six cooldown replacements that held up (not the truce).
  v33dominant: `off:govCap|on:${V33_ON}+rotWhileDominant`,
  v33conquest: `off:govCap|on:${V33_ON}+rotByConquest`,
};
// The seven cooldown replacements of round v3b, for "@preset+" + COOLDOWNS.join('+').
export const COOLDOWNS = ['truceByRecovery', 'noWarDeclCd', 'noUprisingCd', 'noResettleLock', 'noCoalitionCd', 'noActionCd', 'allianceByOpinion'];
// "@name" is a preset; "@name+a+b" adds EXTRAS rules a and b to it.
const resolvePreset = (v) => {
  if (!v.startsWith('@')) return v;
  const [name, ...more] = v.slice(1).split('+');
  const p = PRESETS[name];
  if (!p) throw new Error(`unknown preset @${name}`);
  if (!more.length) return p;
  return p.includes('|on:') ? `${p}+${more.join('+')}` : `${p}|on:${more.join('+')}`;
};

/**
 * The factors a variant switches off. A variant is a name above, or "off:" followed by
 * factor keys joined with "+" ("off:" alone is the sim as it is; "off:*" is every rule off),
 * optionally followed by "|on:" and EXTRAS keys joined with "+" (new candidate rules).
 */
export function factorsOff(variant) {
  variant = resolvePreset(variant).split('|')[0];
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
  variant = resolvePreset(variant);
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
