import { performance } from 'node:perf_hooks';

import {
  FACTION_COUNT,
  EventType,
  FactionAliveFlags,
  loadBalanceConfig,
  SimEngine,
  ArchipelagoNode,
} from '../../src/sim/index.js';
import { VirtualEspNowBus, VirtualEspNow } from '../../src/ui/virtual_espnow.js';

function parseArgs(argv, config) {
  let pairs = 10;
  let elderHours = 72;
  let contactTicks = config.meta.ticks_per_day; // 2880

  for (const arg of argv) {
    if (arg.startsWith('--pairs=')) {
      pairs = Number.parseInt(arg.slice('--pairs='.length), 10);
    } else if (arg.startsWith('--elder-hours=')) {
      elderHours = Number.parseInt(arg.slice('--elder-hours='.length), 10);
    } else if (arg.startsWith('--contact-ticks=')) {
      contactTicks = Number.parseInt(arg.slice('--contact-ticks='.length), 10);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!Number.isInteger(pairs) || pairs < 1) {
    throw new Error(`--pairs must be a positive integer, got ${pairs}`);
  }
  if (!Number.isInteger(elderHours) || elderHours < 1) {
    throw new Error(`--elder-hours must be a positive integer, got ${elderHours}`);
  }
  if (!Number.isInteger(contactTicks) || contactTicks < 1) {
    throw new Error(`--contact-ticks must be a positive integer, got ${contactTicks}`);
  }

  return { pairs, elderHours, contactTicks };
}

function recordDeltaEvents(eventsPool, prevWritten, counts) {
  const delta = eventsPool.totalWritten - prevWritten;
  if (delta <= 0) return;
  const cap = eventsPool.rollingCapacity;
  const count = delta < cap ? delta : cap;
  const head = eventsPool.rollingHead;
  for (let k = 0; k < count; k++) {
    const slot = (head - count + k + cap) % cap;
    const et = eventsPool.getRollingEventType(slot);
    counts[et]++;
  }
}

function getTechSummary(state) {
  let sum = 0;
  let count = 0;
  let max = 0;
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
    const t = state.getFactionTechLevel(f);
    sum += t;
    count++;
    if (t > max) max = t;
  }
  return {
    avgTech: count > 0 ? sum / count : 0,
    maxTech: max,
    aliveCount: count,
  };
}

function runPair(pairIdx, seedA, seedB, elderHours, contactTicks, config) {
  const boardIdA = (0x544300A0 + pairIdx) >>> 0;
  const boardIdB = (0x544300B0 + pairIdx) >>> 0;
  const eraPulse = config.anti_stagnation.era_pulse_ticks; // 120
  const elderTicks = elderHours * eraPulse;

  const engineA = new SimEngine(config);
  engineA.init(seedA, boardIdA);
  engineA.runTicks(elderTicks);

  const engineB = new SimEngine(config);
  engineB.init(seedB, boardIdB);

  const bus = new VirtualEspNowBus({ useVirtualClock: true });
  const transportA = new VirtualEspNow({
    bus,
    boardId: boardIdA,
    dropRate: 0.03,
    minLatencyMs: 50,
    maxLatencyMs: 300,
    rngSeed: (seedA ^ 0xA5A5) >>> 0,
  });
  const transportB = new VirtualEspNow({
    bus,
    boardId: boardIdB,
    dropRate: 0.03,
    minLatencyMs: 50,
    maxLatencyMs: 300,
    rngSeed: (seedB ^ 0x5A5A) >>> 0,
  });

  const nodeA = new ArchipelagoNode(engineA, { transport: transportA });
  const nodeB = new ArchipelagoNode(engineB, { transport: transportB });

  const unsubA = transportA.onReceive((bytes) => nodeA.receivePacket(bytes));
  const unsubB = transportB.onReceive((bytes) => nodeB.receivePacket(bytes));

  engineA.attachArchipelago(nodeA);
  engineB.attachArchipelago(nodeB);

  // Send initial beacons so discovery can occur promptly
  nodeA.sendBeacon();
  nodeB.sendBeacon();

  const eventsA = new Uint32Array(256);
  const eventsB = new Uint32Array(256);

  let minActiveFactionsB = FACTION_COUNT;
  let minActiveFactionsPostCatchUpB = FACTION_COUNT;
  let catchUpObserved = false;

  for (let t = 0; t < contactTicks; t++) {
    const prevA = engineA.events.totalWritten;
    const prevB = engineB.events.totalWritten;

    engineA.step();
    engineB.step();
    bus.advanceMs(100);

    recordDeltaEvents(engineA.events, prevA, eventsA);
    recordDeltaEvents(engineB.events, prevB, eventsB);

    const activeB = engineB.state.getActiveFactions();
    if (activeB < minActiveFactionsB) minActiveFactionsB = activeB;
    if (nodeB.stats.catchUpCount > 0) {
      catchUpObserved = true;
      if (activeB < minActiveFactionsPostCatchUpB) {
        minActiveFactionsPostCatchUpB = activeB;
      }
    }
  }

  const techA = getTechSummary(engineA.state);
  const techB = getTechSummary(engineB.state);

  // Disconnect Board A and step Board B for 4 * beaconInterval ticks to trigger SEA_LANE_STORM
  bus.unregister(transportA);
  transportA.close();

  const stormWindowTicks = 4 * nodeB.beaconInterval;
  for (let t = 0; t < stormWindowTicks; t++) {
    const prevB = engineB.events.totalWritten;
    engineB.step();
    bus.advanceMs(100);
    recordDeltaEvents(engineB.events, prevB, eventsB);
  }

  unsubA();
  unsubB();
  transportB.close();
  bus.close();

  const peersB = nodeB.getPeers();
  const peerAOnB = peersB.find((p) => p.boardId === boardIdA) ?? null;

  const statsA = nodeA.getStats();
  const statsB = nodeB.getStats();

  // Check all 5 Phase 3 invariants
  // The young island catches up all but the elder's last hour: a beacon's age is known
  // only to the hour (tasks.md 1.24).
  const catchUpWanted = elderTicks - eraPulse;
  const inv1CatchUp =
    catchUpObserved &&
    statsB.catchUpTicksApplied >= catchUpWanted &&
    engineB.state.getWorldAgeHr() >= elderHours - 1;

  const inv2Survival =
    minActiveFactionsB > 0 &&
    catchUpObserved &&
    minActiveFactionsPostCatchUpB >= 3;

  const techRevEventsB = eventsB[EventType.TECH_REVERSE_ENGINEERED];
  const inv3Tech =
    statsB.reverseEngineeredCount > 0 ||
    techRevEventsB > 0 ||
    techB.maxTech >= techA.maxTech - 2 ||
    techB.avgTech >= techA.avgTech - 2;

  const firstContactA = eventsA[EventType.FOREIGN_FIRST_CONTACT];
  const foreignExpA = eventsA[EventType.FOREIGN_EXPEDITION];
  const elderShockEventsA =
    eventsA[EventType.PLAGUE_OUTBREAK] +
    eventsA[EventType.RELIGIOUS_SCHISM] +
    eventsA[EventType.REBELLION_ERUPTED];
  const contactPacketsA =
    statsA.tradeFleetsReceived + statsA.expeditionsReceived;

  const inv4ElderShock =
    firstContactA > 0 &&
    (foreignExpA > 0 || contactPacketsA > 0) &&
    statsA.culturePlaguesReceived > 0 &&
    elderShockEventsA > 0;

  const stormEventsB = eventsB[EventType.SEA_LANE_STORM];
  const inv5Storm =
    peerAOnB !== null &&
    peerAOnB.shrouded === true &&
    statsB.stormsTriggered >= 1 &&
    stormEventsB >= 1;

  const failures = [];
  if (!inv1CatchUp) {
    failures.push(
      `Inv1(GenesisCatchUp): catchUpTicks=${statsB.catchUpTicksApplied} (need >=${catchUpWanted}), ageHrB=${engineB.state.getWorldAgeHr()}`
    );
  }
  if (!inv2Survival) {
    failures.push(
      `Inv2(BoardBSurvival): minActive=${minActiveFactionsB}, postCatchUpMin=${minActiveFactionsPostCatchUpB} (need >=3)`
    );
  }
  if (!inv3Tech) {
    failures.push(
      `Inv3(TechCatchUp): revEng=${statsB.reverseEngineeredCount}, techA(avg=${techA.avgTech.toFixed(1)},max=${techA.maxTech}), techB(avg=${techB.avgTech.toFixed(1)},max=${techB.maxTech})`
    );
  }
  if (!inv4ElderShock) {
    failures.push(
      `Inv4(ElderShockA): firstContact=${firstContactA}, foreignExp=${foreignExpA}, missionsRx=${contactPacketsA}, culturePlaguesRx=${statsA.culturePlaguesReceived}, shockEvents=${elderShockEventsA}`
    );
  }
  if (!inv5Storm) {
    failures.push(
      `Inv5(Storm): shrouded=${peerAOnB?.shrouded}, stormsTriggered=${statsB.stormsTriggered}, stormEvents=${stormEventsB}`
    );
  }

  return {
    pairIdx,
    seedA,
    seedB,
    passed: inv1CatchUp && inv2Survival && inv3Tech && inv4ElderShock && inv5Storm,
    inv1CatchUp,
    inv2Survival,
    inv3Tech,
    inv4ElderShock,
    inv5Storm,
    failures,
    catchUpTicksApplied: statsB.catchUpTicksApplied,
    ageHrB: engineB.state.getWorldAgeHr(),
    minActiveFactionsPostCatchUpB,
    techRevB: statsB.reverseEngineeredCount,
    techAvgA: techA.avgTech,
    techAvgB: techB.avgTech,
    firstContactA,
    foreignExpA,
    missionsRxA: contactPacketsA,
    culturePlaguesRxA: statsA.culturePlaguesReceived,
    plagueEventsA: eventsA[EventType.PLAGUE_OUTBREAK],
    schismEventsA: eventsA[EventType.RELIGIOUS_SCHISM],
    rebellionEventsA: eventsA[EventType.REBELLION_ERUPTED],
    stormsB: statsB.stormsTriggered,
    stormEventsB,
    txDropsTotal: transportA.stats.txDropped + transportB.stats.txDropped,
  };
}

async function main() {
  const config = await loadBalanceConfig();
  const { pairs, elderHours, contactTicks } = parseArgs(process.argv.slice(2), config);

  console.log('=== Tiny Civilizations — Phase 3 Multi-Board Contact Soak ===');
  console.log(
    `Pairs: ${pairs} | Elder maturation: ${elderHours}h (${elderHours * config.anti_stagnation.era_pulse_ticks} ticks) | Contact phase: ${contactTicks} ticks | Channel: 3% drop, 50..300 ms latency`
  );

  const t0 = performance.now();
  const results = [];

  for (let i = 0; i < pairs; i++) {
    const seedA = 1001 + i * 7919;
    const seedB = 5003 + i * 6133;
    results.push(runPair(i, seedA, seedB, elderHours, contactTicks, config));
  }

  const elapsedMs = performance.now() - t0;

  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let p4 = 0;
  let p5 = 0;
  let allPass = 0;

  console.log('\n--- Per-Pair Results ---');
  for (const r of results) {
    if (r.inv1CatchUp) p1++;
    if (r.inv2Survival) p2++;
    if (r.inv3Tech) p3++;
    if (r.inv4ElderShock) p4++;
    if (r.inv5Storm) p5++;
    if (r.passed) allPass++;

    const status = r.passed ? 'PASS' : 'FAIL';
    console.log(
      `Pair ${String(r.pairIdx).padStart(2)} (${r.seedA}/${r.seedB}) [${status}] ` +
        `catchUp=${r.catchUpTicksApplied} ageB=${r.ageHrB}h minFacB=${r.minActiveFactionsPostCatchUpB} ` +
        `techRevB=${r.techRevB} avgTech=${r.techAvgA.toFixed(1)}/${r.techAvgB.toFixed(1)} ` +
        `A_rx(missions=${r.missionsRxA},plagues=${r.culturePlaguesRxA}) ` +
        `A_ev(fc=${r.firstContactA},exp=${r.foreignExpA},plague=${r.plagueEventsA},schism=${r.schismEventsA},reb=${r.rebellionEventsA}) ` +
        `stormB=${r.stormEventsB} drops=${r.txDropsTotal}`
    );
  }

  console.log('\n--- Phase 3 Invariant Summary ---');
  console.log(`Inv 1 (Genesis Catch-Up):          ${p1} / ${pairs}`);
  console.log(`Inv 2 (Board B Survival >=3):      ${p2} / ${pairs}`);
  console.log(`Inv 3 (Tech Catch-Up / Parity):    ${p3} / ${pairs}`);
  console.log(`Inv 4 (Elder Shock on Board A):    ${p4} / ${pairs}`);
  console.log(`Inv 5 (Shrouded-in-Storm):         ${p5} / ${pairs}`);
  console.log(`Overall Pairs Passed:              ${allPass} / ${pairs}`);
  console.log(`Total Elapsed Time:                ${elapsedMs.toFixed(1)} ms`);

  const failed = results.filter((r) => !r.passed);
  if (failed.length > 0) {
    console.log(`\n--- Failures (${failed.length}) ---`);
    for (const f of failed) {
      console.log(`Pair ${f.pairIdx} (${f.seedA}/${f.seedB}): ${f.failures.join(' | ')}`);
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
