import {
  REGION_COUNT,
  FACTION_COUNT,
  CauseTag,
  EventType,
  WorldEra,
  FactionAliveFlags,
  DiplomacyTruceFlags,
  loadBalanceConfig,
  SimEngine,
} from '../../src/sim/index.js';

const SEEDS = 20;
const TICKS = 20000;
const TICKS_PER_DAY = 2880;

function reverseEnum(obj) {
  const map = new Map();
  for (const [k, v] of Object.entries(obj)) map.set(v, k);
  return map;
}

const EVENT_NAMES = reverseEnum(EventType);
const CAUSE_NAMES = reverseEnum(CauseTag);
const ERA_NAMES = reverseEnum(WorldEra);

async function main() {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  // Observe-only probe (tasks.md 2.5): how each war ended, and what drove the risings.
  const peaceStats = { total: 0, byExhaustion: 0, exhaustionSum: 0 };
  const riseStats = { total: 0, byUnrest: 0, bySeparatism: 0, unrestSum: 0 };
  engine.probe = {
    onDecision() {},
    onSiege() {},
    onRebellion(r) {
      riseStats.total++;
      riseStats.unrestSum += r.unrest;
      if (r.unrest >= 145) riseStats.byUnrest++;
      else riseStats.bySeparatism++;
    },
    onPeace(p) {
      peaceStats.total++;
      if (p.byExhaustion) peaceStats.byExhaustion++;
      peaceStats.exhaustionSum += Math.max(p.exhaustionA, p.exhaustionB);
    },
  };

  let sumAlive = 0;
  let sumMaxReg = 0;
  let sumConcurrentWars = 0;
  let hegemonTicks = 0;
  const eraTicks = new Uint32Array(4);

  const eventCounts = new Uint32Array(256);
  const warCauseCounts = new Uint32Array(16);
  const allCauseCounts = new Uint32Array(16);

  let warStartTicksSum = 0;
  let warsCompleted = 0;
  let totalWarPairTicks = 0;
  let frontlessWarPairTicks = 0;
  const completedWarDurations = [];
  const warHist = new Uint32Array(6); // <1h, 1-3h, 3-6h, 6-12h, 12-24h, >24h
  const warActiveSince = new Int32Array(FACTION_COUNT * FACTION_COUNT);
  let warsEndedByExtinction = 0; // a side was wiped out before peace
  const borderPairs = new Uint8Array(FACTION_COUNT * FACTION_COUNT);

  for (let sIdx = 0; sIdx < SEEDS; sIdx++) {
    const seed = 1000 + sIdx * 7919;
    engine.init(seed);
    warActiveSince.fill(-1);
    const state = engine.state;
    const events = engine.events;
    const cap = events.rollingCapacity;

    for (let t = 0; t < TICKS; t++) {
      const prevWritten = events.totalWritten;
      engine.step();
      const delta = events.totalWritten - prevWritten;
      if (delta > 0) {
        const count = Math.min(delta, cap);
        const head = events.rollingHead;
        for (let k = 0; k < count; k++) {
          const slot = (head - count + k + cap) % cap;
          const et = events.getRollingEventType(slot);
          const ct = events.getRollingEventCause(slot);
          eventCounts[et]++;
          allCauseCounts[ct]++;
          if (et === EventType.WAR_DECLARED) {
            warCauseCounts[ct]++;
          }
        }
      }

      sumAlive += state.getActiveFactions();
      eraTicks[state.getEraId()]++;

      borderPairs.fill(0);
      for (let r = 0; r < REGION_COUNT; r++) {
        const a = state.getRegionOwnerId(r);
        if (a >= FACTION_COUNT) continue;
        let lo = state.getRegionAdjMaskLo(r) >>> 0;
        while (lo !== 0) {
          const n = 31 - Math.clz32((lo & -lo) >>> 0);
          lo = (lo & (lo - 1)) >>> 0;
          const b = state.getRegionOwnerId(n);
          if (b < FACTION_COUNT && b !== a) {
            borderPairs[a * FACTION_COUNT + b] = 1;
            borderPairs[b * FACTION_COUNT + a] = 1;
          }
        }
        let hi = state.getRegionAdjMaskHi(r) >>> 0;
        while (hi !== 0) {
          const n = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
          hi = (hi & (hi - 1)) >>> 0;
          const b = state.getRegionOwnerId(n);
          if (b < FACTION_COUNT && b !== a) {
            borderPairs[a * FACTION_COUNT + b] = 1;
            borderPairs[b * FACTION_COUNT + a] = 1;
          }
        }
      }

      let maxReg = 0;
      let hasHegemon = false;
      let warsNow = 0;

      for (let a = 0; a < FACTION_COUNT; a++) {
        const flags = state.getFactionAliveFlags(a);
        if ((flags & FactionAliveFlags.ALIVE) === 0) continue;
        if ((flags & FactionAliveFlags.HEGEMON) !== 0) hasHegemon = true;
        const nr = state.getFactionNumRegions(a);
        if (nr > maxReg) maxReg = nr;

        for (let b = a + 1; b < FACTION_COUNT; b++) {
          if ((state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;
          const atWar = (state.getDiplomacyTruceFlags(a, b) & DiplomacyTruceFlags.AT_WAR) !== 0;
          const idx = a * FACTION_COUNT + b;
          if (atWar) {
            warsNow++;
            totalWarPairTicks++;
            if (borderPairs[idx] === 0) frontlessWarPairTicks++;
            if (warActiveSince[idx] < 0) warActiveSince[idx] = t;
          } else if (warActiveSince[idx] >= 0) {
            const dur = t - warActiveSince[idx];
            warStartTicksSum += dur;
            warsCompleted++;
            completedWarDurations.push(dur);
            const hrs = (dur * 30) / 3600;
            if (hrs < 1) warHist[0]++;
            else if (hrs < 3) warHist[1]++;
            else if (hrs < 6) warHist[2]++;
            else if (hrs < 12) warHist[3]++;
            else if (hrs < 24) warHist[4]++;
            else warHist[5]++;
            warActiveSince[idx] = -1;
          }
        }
      }

      for (let a = 0; a < FACTION_COUNT; a++) {
        const aliveA = (state.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) !== 0;
        for (let b = a + 1; b < FACTION_COUNT; b++) {
          const idx = a * FACTION_COUNT + b;
          if (warActiveSince[idx] < 0) continue;
          if (aliveA && (state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) !== 0) continue;
          warsEndedByExtinction++;
          warActiveSince[idx] = -1;
        }
      }

      sumMaxReg += maxReg;
      sumConcurrentWars += warsNow;
      if (hasHegemon) hegemonTicks++;
    }
  }

  const totalTicks = SEEDS * TICKS;
  const totalDays = totalTicks / TICKS_PER_DAY;
  const totalEvents = eventCounts.reduce((a, b) => a + b, 0);
  const avgWarTicks = warsCompleted > 0 ? warStartTicksSum / warsCompleted : 0;
  completedWarDurations.sort((a, b) => a - b);
  const medWarTicks =
    completedWarDurations.length > 0
      ? completedWarDurations[Math.floor(completedWarDurations.length / 2)]
      : 0;
  const maxWarTicks =
    completedWarDurations.length > 0
      ? completedWarDurations[completedWarDurations.length - 1]
      : 0;
  const warDecls = eventCounts[EventType.WAR_DECLARED];
  const captures = eventCounts[EventType.PROVINCE_CAPTURED] + eventCounts[EventType.CAPITAL_SACKED];

  console.log(`=== Simulation Drama & Pacing Diagnostics (${SEEDS} seeds x ${TICKS} ticks = ${totalDays.toFixed(1)} sim days) ===`);
  console.log(`Avg alive factions:       ${(sumAlive / totalTicks).toFixed(2)} / ${FACTION_COUNT}`);
  console.log(`Avg largest realm:        ${(sumMaxReg / totalTicks).toFixed(2)} / ${REGION_COUNT} prov`);
  console.log(`Hegemon active % ticks:   ${((hegemonTicks / totalTicks) * 100).toFixed(1)}%`);
  console.log(`Avg concurrent wars:      ${(sumConcurrentWars / totalTicks).toFixed(2)}`);
  console.log(`Frontless war share:      ${totalWarPairTicks > 0 ? ((frontlessWarPairTicks / totalWarPairTicks) * 100).toFixed(1) : '0.0'}%`);
  console.log(`War declarations / day:   ${(warDecls / totalDays).toFixed(1)}`);
  console.log(`War duration (completed=${warsCompleted}): avg ${avgWarTicks.toFixed(1)}t (${((avgWarTicks * 30) / 3600).toFixed(2)}h), med ${medWarTicks}t (${((medWarTicks * 30) / 3600).toFixed(2)}h), max ${maxWarTicks}t (${((maxWarTicks * 30) / 3600).toFixed(2)}h)`);
  if (warsCompleted > 0) {
    console.log(
      `War histogram (<1h / 1-3h / 3-6h / 6-12h / 12-24h / >24h): ${Array.from(warHist)
        .map((c) => `${((c / warsCompleted) * 100).toFixed(1)}%`)
        .join(' / ')}`
    );
  }
  const warEnds = warsCompleted + warsEndedByExtinction;
  console.log(`Wars ended by a side's extinction: ${warEnds > 0 ? ((warsEndedByExtinction / warEnds) * 100).toFixed(1) : '0.0'}% (${warsEndedByExtinction})`);
  console.log(`Landmark changes / day:   ${(eventCounts[EventType.LANDMARK_CHANGED_HANDS] / totalDays).toFixed(1)} (founded ${(eventCounts[EventType.LANDMARK_FOUNDED] / totalDays).toFixed(1)}/day)`);
  console.log(`Rebellions / day:         ${(eventCounts[EventType.REBELLION_ERUPTED] / totalDays).toFixed(1)}, extinctions / day ${(eventCounts[EventType.DYNASTY_EXTINCT] / totalDays).toFixed(1)}`);
  console.log(`Captures+Sacks / day:     ${(captures / totalDays).toFixed(1)} (${warDecls > 0 ? (captures / warDecls).toFixed(2) : '0.00'} per war)`);
  console.log(`Events / day (density):   ${(totalEvents / totalDays).toFixed(1)} (${(totalEvents / totalTicks).toFixed(3)} / tick, ring holds ${(1920 / (totalEvents / totalDays)).toFixed(2)} days)`);
  console.log(`Peace by exhaustion:      ${peaceStats.total ? ((peaceStats.byExhaustion / peaceStats.total) * 100).toFixed(1) : '0.0'}% of ${peaceStats.total} (avg higher-side exhaustion at peace ${peaceStats.total ? (peaceStats.exhaustionSum / peaceStats.total).toFixed(0) : 0} of 160)`);
  console.log(`Risings by trigger:       unrest>=145 ${riseStats.byUnrest}, unrest+separatism ${riseStats.bySeparatism} (avg unrest ${riseStats.total ? (riseStats.unrestSum / riseStats.total).toFixed(0) : 0})`);
  console.log(`Schisms / day:            ${(eventCounts[EventType.RELIGIOUS_SCHISM] / totalDays).toFixed(1)}`);

  console.log('\n--- Era Share ---');
  for (let e = 0; e < 4; e++) {
    console.log(`  ${(ERA_NAMES.get(e) ?? `ERA_${e}`).padEnd(16)} ${((eraTicks[e] / totalTicks) * 100).toFixed(1)}%`);
  }

  console.log('\n--- Key Drama Counts (20 seeds total) ---');
  for (const et of [
    EventType.WAR_DECLARED,
    EventType.PEACE_SIGNED,
    EventType.DECISIVE_BATTLE,
    EventType.PROVINCE_CAPTURED,
    EventType.CAPITAL_SACKED,
    EventType.REBELLION_ERUPTED,
    EventType.CONFEDERATE_PARTITION,
    EventType.HEGEMON_COALITION,
    EventType.PHOENIX_TRIBE_BORN,
    EventType.DYNASTY_EXTINCT,
    EventType.MONARCH_DEATH,
    EventType.RELIGIOUS_SCHISM,
    EventType.PLAGUE_OUTBREAK,
    EventType.RELIC_FORGED,
  ]) {
    console.log(`  ${(EVENT_NAMES.get(et) ?? `EV_${et}`).padEnd(24)} ${String(eventCounts[et]).padStart(6)} (${(eventCounts[et] / totalDays).toFixed(1)}/day)`);
  }

  console.log('\n--- WAR_DECLARED CauseTag Breakdown ---');
  for (let c = 0; c < 16; c++) {
    if (warCauseCounts[c] > 0) {
      console.log(`  ${(CAUSE_NAMES.get(c) ?? `CAUSE_${c}`).padEnd(22)} ${String(warCauseCounts[c]).padStart(6)} (${((warCauseCounts[c] / Math.max(1, warDecls)) * 100).toFixed(1)}%)`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
