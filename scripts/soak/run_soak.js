import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import {
  REGION_COUNT,
  FACTION_COUNT,
  EventType,
  FactionAliveFlags,
  DiplomacyTruceFlags,
  loadBalanceConfig,
  SimEngine,
} from '../../src/sim/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GOLDEN_REPLAY_SEEDS = [1001, 2026, 4242, 7777, 9001];
const GOLDEN_REPLAY_TICKS = 10000;

function parseArgs(argv, config) {
  let seeds = config.soak_invariants.seeds;
  let ticks = config.soak_invariants.ticks_per_seed;
  let baseSeed = 1000;
  let writeGolden = false;
  let goldenOnly = false;

  for (const arg of argv) {
    if (arg.startsWith('--seeds=')) {
      seeds = Number.parseInt(arg.slice('--seeds='.length), 10);
    } else if (arg.startsWith('--ticks=')) {
      ticks = Number.parseInt(arg.slice('--ticks='.length), 10);
    } else if (arg.startsWith('--base-seed=')) {
      baseSeed = Number.parseInt(arg.slice('--base-seed='.length), 10);
    } else if (arg === '--write-golden') {
      writeGolden = true;
    } else if (arg === '--golden-only') {
      writeGolden = true;
      goldenOnly = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!Number.isInteger(seeds) || seeds < 1) {
    throw new Error(`--seeds must be a positive integer, got ${seeds}`);
  }
  if (!Number.isInteger(ticks) || ticks < 1) {
    throw new Error(`--ticks must be a positive integer, got ${ticks}`);
  }
  if (!Number.isInteger(baseSeed) || baseSeed < 0) {
    throw new Error(`--base-seed must be a non-negative integer, got ${baseSeed}`);
  }

  return { seeds, ticks, baseSeed, writeGolden, goldenOnly };
}

function buildEventTypeNames() {
  const names = new Map();
  for (const [name, id] of Object.entries(EventType)) {
    names.set(id, name);
  }
  return names;
}

function computeStats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const min = sorted[0];
  const max = sorted[n - 1];
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Idx = Math.min(n - 1, Math.floor(0.95 * (n - 1)));
  const p95 = sorted[p95Idx];
  return { min, median, p95, max };
}

function fmtNum(v, decimals = 2) {
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(decimals);
}

function runSingleSeed(engine, seed, ticks, config, eventTypeCounts) {
  const soakCfg = config.soak_invariants;
  const floorFactions = soakCfg.min_factions_95pct_floor;
  const megastateRegionLimit = Math.floor((REGION_COUNT * soakCfg.max_megastate_share_pct) / 100);
  const maxMegastateStreakLimit = soakCfg.max_megastate_consecutive_ticks;
  const maxPeaceStreakLimit = soakCfg.max_global_peace_consecutive_ticks;

  engine.init(seed);
  const state = engine.state;
  const events = engine.events;
  const rollingCap = events.rollingCapacity;

  let minActiveFactions = FACTION_COUNT;
  let extinctionTicks = 0;
  let ticksWithFloorFactions = 0;

  let maxRegionsHeldEver = 0;
  let megastateStreak = 0;
  let maxMegastateStreak = 0;

  let peaceStreak = 0;
  let maxPeaceStreak = 0;

  let maxRegionPopEver = 0;
  let minGlobalPop = Number.POSITIVE_INFINITY;
  let popSaturatedTicks = 0;
  let zeroGlobalPopTicks = 0;

  let maxFactionTreasuryEver = 0;
  let minGlobalTreasury = Number.POSITIVE_INFINITY;
  let treasurySaturatedTicks = 0;
  let zeroGlobalTreasuryTicks = 0;

  for (let t = 0; t < ticks; t++) {
    const prevWritten = events.totalWritten;
    engine.step();
    const deltaEvents = events.totalWritten - prevWritten;
    if (deltaEvents > 0) {
      const count = deltaEvents < rollingCap ? deltaEvents : rollingCap;
      const head = events.rollingHead;
      for (let k = 0; k < count; k++) {
        const slot = (head - count + k + rollingCap) % rollingCap;
        const et = events.getRollingEventType(slot);
        eventTypeCounts[et]++;
      }
    }

    // Invariant 1 & 2: Active factions and megastate region share
    const activeFactions = state.getActiveFactions();
    if (activeFactions < minActiveFactions) {
      minActiveFactions = activeFactions;
    }
    if (activeFactions <= 0) {
      extinctionTicks++;
    }
    if (activeFactions >= floorFactions) {
      ticksWithFloorFactions++;
    }

    let maxRegionsThisTick = 0;
    let globalTreasury = 0;
    let anyWar = false;

    for (let f = 0; f < FACTION_COUNT; f++) {
      const alive = (state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0;
      if (!alive) continue;

      const numReg = state.getFactionNumRegions(f);
      if (numReg > maxRegionsThisTick) {
        maxRegionsThisTick = numReg;
      }

      const treas = state.getFactionTreasury(f);
      if (treas > maxFactionTreasuryEver) {
        maxFactionTreasuryEver = treas;
      }
      if (treas === 65535) {
        treasurySaturatedTicks++;
      }
      globalTreasury += treas;

      for (let p = f + 1; p < FACTION_COUNT; p++) {
        if ((state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) === 0) continue;
        if ((state.getDiplomacyTruceFlags(f, p) & DiplomacyTruceFlags.AT_WAR) !== 0) {
          anyWar = true;
        }
      }
    }

    if (maxRegionsThisTick > maxRegionsHeldEver) {
      maxRegionsHeldEver = maxRegionsThisTick;
    }
    if (maxRegionsThisTick > megastateRegionLimit) {
      megastateStreak++;
      if (megastateStreak > maxMegastateStreak) {
        maxMegastateStreak = megastateStreak;
      }
    } else {
      megastateStreak = 0;
    }

    // Invariant 3: Global peace streak
    if (!anyWar) {
      peaceStreak++;
      if (peaceStreak > maxPeaceStreak) {
        maxPeaceStreak = peaceStreak;
      }
    } else {
      peaceStreak = 0;
    }

    // Invariant 4: Region population & global treasury
    let globalPop = 0;
    let popSatThisTick = false;
    for (let r = 0; r < REGION_COUNT; r++) {
      const pop = state.getRegionPopulation(r);
      if (pop > maxRegionPopEver) {
        maxRegionPopEver = pop;
      }
      if (pop === 65535) {
        popSatThisTick = true;
      }
      globalPop += pop;
    }
    if (popSatThisTick) popSaturatedTicks++;
    if (globalPop === 0) zeroGlobalPopTicks++;
    if (globalPop < minGlobalPop) minGlobalPop = globalPop;

    if (globalTreasury === 0) zeroGlobalTreasuryTicks++;
    if (globalTreasury < minGlobalTreasury) minGlobalTreasury = globalTreasury;
  }

  const pctTicksAtLeast3Factions = (ticksWithFloorFactions / ticks) * 100;
  const maxRegionShareEverPct = (maxRegionsHeldEver / REGION_COUNT) * 100;
  const eventsPerTick = events.totalWritten / ticks;
  const annalsCount = events.annalsCount;
  const worldAgeHr = state.getWorldAgeHr();

  const inv1 = extinctionTicks === 0 && ticksWithFloorFactions / ticks > 0.95;
  const inv2 = maxMegastateStreak <= maxMegastateStreakLimit;
  const inv3 = maxPeaceStreak <= maxPeaceStreakLimit;
  const inv4 =
    popSaturatedTicks === 0 &&
    treasurySaturatedTicks === 0 &&
    zeroGlobalPopTicks === 0 &&
    zeroGlobalTreasuryTicks === 0;
  const inv5 =
    eventsPerTick >= soakCfg.min_events_per_tick &&
    eventsPerTick <= soakCfg.max_events_per_tick;

  const failures = [];
  if (!inv1) {
    failures.push(
      `Inv1(NoExtinction): extinctionTicks=${extinctionTicks}, >=${floorFactions}factions=${pctTicksAtLeast3Factions.toFixed(2)}% (need >95%)`
    );
  }
  if (!inv2) {
    failures.push(
      `Inv2(NoMegastate): maxMegastateStreak=${maxMegastateStreak} > ${maxMegastateStreakLimit} (maxShare=${maxRegionShareEverPct.toFixed(1)}%)`
    );
  }
  if (!inv3) {
    failures.push(
      `Inv3(NoHugbox): maxPeaceStreak=${maxPeaceStreak} > ${maxPeaceStreakLimit}`
    );
  }
  if (!inv4) {
    failures.push(
      `Inv4(NoSaturation): popSatTicks=${popSaturatedTicks}, treasSatTicks=${treasurySaturatedTicks}, zeroPopTicks=${zeroGlobalPopTicks}, zeroTreasTicks=${zeroGlobalTreasuryTicks}`
    );
  }
  if (!inv5) {
    failures.push(
      `Inv5(StoryDensity): eventsPerTick=${eventsPerTick.toFixed(4)} outside [${soakCfg.min_events_per_tick}, ${soakCfg.max_events_per_tick}]`
    );
  }

  return {
    seed,
    inv1,
    inv2,
    inv3,
    inv4,
    inv5,
    passed: inv1 && inv2 && inv3 && inv4 && inv5,
    failures,
    minActiveFactions,
    pctTicksAtLeast3Factions,
    maxRegionsHeldEver,
    maxRegionShareEverPct,
    maxMegastateStreak,
    maxPeaceStreak,
    maxRegionPopEver,
    minGlobalPop,
    maxFactionTreasuryEver,
    minGlobalTreasury,
    eventsPerTick,
    totalEventsWritten: events.totalWritten,
    annalsCount,
    worldAgeHr,
  };
}

function generateGoldenSeedsFile(config) {
  const engine = new SimEngine(config);
  const records = [];
  for (const seed of GOLDEN_REPLAY_SEEDS) {
    engine.init(seed);
    const crc = engine.runTicks(GOLDEN_REPLAY_TICKS);
    records.push({
      seed,
      ticks: GOLDEN_REPLAY_TICKS,
      crc32: `0x${crc.toString(16).toUpperCase().padStart(8, '0')}`,
      crc32U32: crc >>> 0,
      totalWritten: engine.events.totalWritten,
      annalsCount: engine.events.annalsCount,
      activeFactions: engine.state.getActiveFactions(),
      eraId: engine.state.getEraId(),
      globalSeason: engine.state.getGlobalSeason(),
      worldAgeHr: engine.state.getWorldAgeHr(),
    });
  }
  const outPath = path.join(__dirname, 'golden_seeds.json');
  const payload = {
    schema_version: config.meta.schema_version,
    ticks: GOLDEN_REPLAY_TICKS,
    seeds: records,
  };
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { outPath, records };
}

async function main() {
  const config = await loadBalanceConfig();
  const { seeds: seedCount, ticks, baseSeed, writeGolden, goldenOnly } = parseArgs(
    process.argv.slice(2),
    config
  );

  if (goldenOnly) {
    const { outPath, records } = generateGoldenSeedsFile(config);
    console.log(`Wrote Golden Replay Seeds to: ${outPath}`);
    for (const r of records) {
      console.log(
        `  seed=${r.seed} ticks=${r.ticks} crc32=${r.crc32} totalWritten=${r.totalWritten} annals=${r.annalsCount} activeFactions=${r.activeFactions} eraId=${r.eraId} season=${r.globalSeason}`
      );
    }
    return;
  }

  const seedStep = 7919;
  const seedList = Array.from({ length: seedCount }, (_, i) => (baseSeed + i * seedStep) >>> 0);

  console.log('=== Tiny Civilizations — Monte Carlo Soak Harness ===');
  console.log(
    `Seeds: ${seedCount} (formula: base=${baseSeed} + i*${seedStep}, range ${seedList[0]}..${seedList[seedList.length - 1]})`
  );
  console.log(`Ticks per seed: ${ticks} (total simulated ticks: ${(seedCount * ticks).toLocaleString('en-US')})`);
  console.log(
    `Thresholds: floor>=${config.soak_invariants.min_factions_95pct_floor} (>95%), megastate<=${config.soak_invariants.max_megastate_share_pct}% (<= ${config.soak_invariants.max_megastate_consecutive_ticks} ticks), peace<=${config.soak_invariants.max_global_peace_consecutive_ticks} ticks, events/tick in [${config.soak_invariants.min_events_per_tick}, ${config.soak_invariants.max_events_per_tick}]`
  );

  const t0 = performance.now();
  const engine = new SimEngine(config);
  const eventTypeCounts = new Uint32Array(256);
  const results = [];

  for (let i = 0; i < seedList.length; i++) {
    results.push(runSingleSeed(engine, seedList[i], ticks, config, eventTypeCounts));
  }
  const elapsedMs = performance.now() - t0;

  let inv1Pass = 0;
  let inv2Pass = 0;
  let inv3Pass = 0;
  let inv4Pass = 0;
  let inv5Pass = 0;
  let allPass = 0;
  const failedSeeds = [];

  for (const r of results) {
    if (r.inv1) inv1Pass++;
    if (r.inv2) inv2Pass++;
    if (r.inv3) inv3Pass++;
    if (r.inv4) inv4Pass++;
    if (r.inv5) inv5Pass++;
    if (r.passed) {
      allPass++;
    } else {
      failedSeeds.push(r);
    }
  }

  console.log('\n--- Invariant Pass Summary ---');
  console.log(`Inv 1 (No Extinction / >=3 factions >95%): ${inv1Pass} / ${seedCount}`);
  console.log(`Inv 2 (No Permanent Megastate):             ${inv2Pass} / ${seedCount}`);
  console.log(`Inv 3 (No Eternal Hugbox):                  ${inv3Pass} / ${seedCount}`);
  console.log(`Inv 4 (No Saturation / Flatline):           ${inv4Pass} / ${seedCount}`);
  console.log(`Inv 5 (Healthy Story Density):              ${inv5Pass} / ${seedCount}`);
  console.log(`Overall Seeds Passed:                       ${allPass} / ${seedCount}`);
  console.log(`Total Elapsed Time:                         ${elapsedMs.toFixed(1)} ms`);

  const metricSpecs = [
    ['minActiveFactions', results.map((r) => r.minActiveFactions), 0],
    ['pctTicksAtLeast3Factions', results.map((r) => r.pctTicksAtLeast3Factions), 2],
    ['maxRegionShareEverPct', results.map((r) => r.maxRegionShareEverPct), 2],
    ['maxMegastateStreak', results.map((r) => r.maxMegastateStreak), 0],
    ['maxPeaceStreak', results.map((r) => r.maxPeaceStreak), 0],
    ['maxRegionPopEver', results.map((r) => r.maxRegionPopEver), 0],
    ['minGlobalPop', results.map((r) => r.minGlobalPop), 0],
    ['maxFactionTreasuryEver', results.map((r) => r.maxFactionTreasuryEver), 0],
    ['minGlobalTreasury', results.map((r) => r.minGlobalTreasury), 0],
    ['eventsPerTick', results.map((r) => r.eventsPerTick), 4],
    ['annalsCount', results.map((r) => r.annalsCount), 0],
    ['worldAgeHr', results.map((r) => r.worldAgeHr), 0],
  ];

  console.log('\n--- Cross-Seed Distributions (min / median / p95 / max) ---');
  for (const [label, vals, dec] of metricSpecs) {
    const s = computeStats(vals);
    console.log(
      `${label.padEnd(26)} min=${fmtNum(s.min, dec).padStart(8)} | med=${fmtNum(s.median, dec).padStart(8)} | p95=${fmtNum(s.p95, dec).padStart(8)} | max=${fmtNum(s.max, dec).padStart(8)}`
    );
  }

  const totalEventsAgg = eventTypeCounts.reduce((acc, v) => acc + v, 0);
  const typeNames = buildEventTypeNames();
  console.log(`\n--- Aggregate HistEvent Breakdown (total=${totalEventsAgg}) ---`);
  const rows = [];
  for (let id = 0; id < 256; id++) {
    const cnt = eventTypeCounts[id];
    if (cnt > 0) {
      rows.push({ id, name: typeNames.get(id) ?? `UNKNOWN_${id}`, cnt });
    }
  }
  rows.sort((a, b) => b.cnt - a.cnt);
  for (const row of rows) {
    const pct = totalEventsAgg > 0 ? (row.cnt / totalEventsAgg) * 100 : 0;
    console.log(
      `${String(row.id).padStart(2)} ${row.name.padEnd(26)} ${String(row.cnt).padStart(8)} (${pct.toFixed(2)}%)`
    );
  }

  if (failedSeeds.length > 0) {
    console.log(`\n--- Failing Seeds (${failedSeeds.length}) ---`);
    for (const f of failedSeeds) {
      console.log(`Seed ${f.seed}: ${f.failures.join(' | ')}`);
    }
    process.exitCode = 1;
    return;
  }

  if (writeGolden) {
    const { outPath, records } = generateGoldenSeedsFile(config);
    console.log(`\nWrote Golden Replay Seeds to: ${outPath}`);
    for (const r of records) {
      console.log(
        `  seed=${r.seed} ticks=${r.ticks} crc32=${r.crc32} totalWritten=${r.totalWritten} annals=${r.annalsCount} activeFactions=${r.activeFactions} eraId=${r.eraId} season=${r.globalSeason}`
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
