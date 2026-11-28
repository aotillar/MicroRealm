import test from 'node:test';
import assert from 'node:assert/strict';

import { SimEngine } from '../src/sim/engine.js';
import { loadBalanceConfig } from '../src/sim/config.js';
import { createGazetteState, compileMorningGazette } from '../src/chronicler/gazette.js';
import {
  ChronicleArchiveStore,
  buildDiagnosticExport,
  createMemoryStorage,
  formatTelemetryCsv,
  makeWorldKey,
} from '../src/ui/archive.js';

function createQuotaStorage(maxBytes) {
  const map = new Map();
  let totalBytes = 0;
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      const k = String(key);
      const v = String(value);
      const prevLen = map.has(k) ? map.get(k).length : 0;
      const nextTotal = totalBytes - prevLen + v.length;
      if (nextTotal > maxBytes) {
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, v);
      totalBytes = nextTotal;
    },
    removeItem(key) {
      const k = String(key);
      if (map.has(k)) {
        totalBytes -= map.get(k).length;
        map.delete(k);
      }
    },
    getTotalBytes() {
      return totalBytes;
    },
  };
}

test('makeWorldKey partitions WebSerial by (boardId, seed) and keeps LocalSim stable by seed', () => {
  const localA = makeWorldKey({ driverName: 'LocalSimDriver', boardId: 0x54430001, worldSeed: 1337 });
  const localB = makeWorldKey({ driverName: 'LocalSimDriver', boardId: 0x54439999, worldSeed: 1337 });
  const localOtherSeed = makeWorldKey({ driverName: 'LocalSimDriver', boardId: 0x54430001, worldSeed: 42 });
  assert.equal(localA, localB);
  assert.notEqual(localA, localOtherSeed);

  const serialA = makeWorldKey({ driverName: 'WebSerialDriver', boardId: 0xA3CD0E20, worldSeed: 0x9A7DADFD });
  const serialB = makeWorldKey({ driverName: 'WebSerialDriver', boardId: 0xA3CD0E21, worldSeed: 0x9A7DADFD });
  const serialDiffSeed = makeWorldKey({ driverName: 'WebSerialDriver', boardId: 0xA3CD0E20, worldSeed: 0x11112222 });
  assert.notEqual(serialA, serialB);
  assert.notEqual(serialA, serialDiffSeed);
  assert.notEqual(serialA, localA);
});

test('ChronicleArchiveStore persists gazettes with same-tick replacement, manual force, cap, and reload', () => {
  const storage = createMemoryStorage();
  let clock = 1700000000000;
  const store = new ChronicleArchiveStore({
    storage,
    maxGazettes: 3,
    now: () => (clock += 1000),
  });
  const meta = { driverName: 'WebSerialDriver', boardId: 0xA3CD0E20, worldSeed: 1337 };

  const mkGaz = (ed, tick, headline) => ({
    editionNumber: ed,
    dayNumber: Math.floor(tick / 2880) + 1,
    tick,
    eraName: 'Age of Legends',
    seasonName: 'Season of Plenty',
    headline,
    subhead: 'Sub',
    leadStory: 'Lead',
    regionalBriefs: [],
    mapDiffSummary: { flippedCount: 0, summaryLine: 'Steady', changes: [] },
    relicsAndLandmarks: [],
    powerRankings: [],
  });

  // Same-tick auto-save replaces without duplicating
  store.saveGazette(meta, mkGaz(1, 100, 'First headline at tick 100'));
  store.saveGazette(meta, mkGaz(2, 100, 'Updated headline at tick 100'));
  assert.equal(store.listGazettes(meta).length, 1);
  assert.equal(store.listGazettes(meta)[0].headline, 'Updated headline at tick 100');

  // Force compile at same tick appends
  store.saveGazette(meta, mkGaz(3, 100, 'Manual special edition'), { force: true });
  assert.equal(store.listGazettes(meta).length, 2);

  // Advancing tick appends and enforces maxGazettes=3
  store.saveGazette(meta, mkGaz(4, 2880, 'Day 2 Morning'));
  store.saveGazette(meta, mkGaz(5, 5760, 'Day 3 Morning'));
  const list = store.listGazettes(meta);
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((g) => g.editionNumber),
    [3, 4, 5]
  );

  // Fresh store instance reloads persisted editions cleanly
  const reloaded = new ChronicleArchiveStore({ storage });
  assert.equal(reloaded.listGazettes(meta).length, 3);
  assert.equal(reloaded.getHighestEditionNumber(meta), 5);

  reloaded.clearWorld(meta);
  assert.equal(reloaded.listGazettes(meta).length, 0);
  assert.equal(reloaded.getHighestEditionNumber(meta), 0);
});

test('ChronicleArchiveStore throttles telemetry, logs hw snapshots, deduplicates events, and handles QuotaExceededError', async () => {
  const config = await loadBalanceConfig();
  const storage = createMemoryStorage();
  let clock = 1700000000000;
  const store = new ChronicleArchiveStore({
    storage,
    maxTelemetry: 50,
    maxEvents: 8,
    now: () => clock,
  });

  const engine = new SimEngine(config);
  engine.init(777, 0xCAFE0001);
  const meta = { driverName: 'WebSerialDriver', boardId: 0xCAFE0001, worldSeed: 777 };

  const hw1 = {
    tick: 0,
    minFreeHeap: 92440,
    freeHeap: 95000,
    simStackHwm: 7576,
    ioStackHwm: 7268,
    flashCheckpointSeq: 1,
    flashRecovered: false,
    espnowTxOk: 2,
    espnowTxDrops: 0,
    espnowRxOk: 1,
    espnowRecoveries: 0,
    resetReason: 1,
  };

  assert.equal(store.recordTelemetrySample(meta, engine.state, engine.events, hw1, { force: true }).saved, true);
  // Same tick within minWallMs throttled
  clock += 5000;
  assert.equal(
    store.recordTelemetrySample(meta, engine.state, engine.events, hw1, { minTickDelta: 1, minWallMs: 15000 }).saved,
    false
  );
  // Same tick allowed when flashCheckpointSeq changes
  assert.equal(
    store.recordTelemetrySample(
      meta,
      engine.state,
      engine.events,
      { ...hw1, flashCheckpointSeq: 2, flashRecovered: true },
      { minTickDelta: 1, minWallMs: 15000 }
    ).saved,
    true
  );

  // Step forward and check event deduplication + cap
  for (let i = 0; i < 200; i++) engine.step();
  const firstEv = store.recordEventsFromPool(meta, engine.events);
  const secondEv = store.recordEventsFromPool(meta, engine.events);
  assert.ok(firstEv.added > 0);
  assert.equal(secondEv.added, 0);
  assert.ok(store.getStats(meta).eventCount <= 8);

  // Quota recovery test under tight 3500-byte limit
  const quotaStorage = createQuotaStorage(3500);
  const tightStore = new ChronicleArchiveStore({ storage: quotaStorage, now: () => (clock += 1000) });
  const eng2 = new SimEngine(config);
  eng2.init(999, 0x11112222);
  const meta2 = { driverName: 'LocalSimDriver', boardId: 0x11112222, worldSeed: 999 };
  for (let i = 0; i < 40; i++) {
    for (let t = 0; t < 10; t++) eng2.step();
    tightStore.recordTelemetrySample(meta2, eng2.state, eng2.events, { ...hw1, tick: eng2.state.getTick() }, { force: true });
    tightStore.recordEventsFromPool(meta2, eng2.events);
  }
  assert.ok(quotaStorage.getTotalBytes() <= 3500);
  assert.ok(tightStore.getStats(meta2).telemetryCount > 0);
});

test('buildDiagnosticExport and formatTelemetryCsv produce complete structured diagnostics', async () => {
  const config = await loadBalanceConfig();
  const storage = createMemoryStorage();
  let clock = 1700000100000;
  const store = new ChronicleArchiveStore({ storage, now: () => (clock += 1000) });

  const engine = new SimEngine(config);
  engine.init(1337, 0xA3CD0E20);
  const meta = { driverName: 'WebSerialDriver', boardId: 0xA3CD0E20, worldSeed: 1337 };
  const gazetteState = createGazetteState();

  store.recordTelemetrySample(
    meta,
    engine.state,
    engine.events,
    {
      tick: 0,
      minFreeHeap: 94000,
      freeHeap: 96000,
      simStackHwm: 7600,
      ioStackHwm: 7300,
      flashCheckpointSeq: 1,
      flashRecovered: false,
      espnowTxOk: 0,
      espnowTxDrops: 0,
      espnowRxOk: 0,
      espnowRecoveries: 0,
      resetReason: 1,
    },
    { force: true }
  );
  store.saveGazette(meta, compileMorningGazette(engine.state, engine.events, { gazetteState }));

  for (let i = 0; i < 400; i++) engine.step();
  const hwLatest = {
    tick: 400,
    minFreeHeap: 91200,
    freeHeap: 92800,
    simStackHwm: 7400,
    ioStackHwm: 7100,
    flashCheckpointSeq: 4,
    flashRecovered: true,
    espnowTxOk: 15,
    espnowTxDrops: 1,
    espnowRxOk: 12,
    espnowRecoveries: 0,
    resetReason: 3,
  };
  store.recordTelemetrySample(meta, engine.state, engine.events, hwLatest, { force: true });
  store.recordEventsFromPool(meta, engine.events);
  store.saveGazette(meta, compileMorningGazette(engine.state, engine.events, { gazetteState }));

  const report = buildDiagnosticExport({
    worldMeta: meta,
    stateView: engine.state,
    eventPool: engine.events,
    hwTelemetry: hwLatest,
    archiveStore: store,
    driverStatus: 'Connected COM5',
  });

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.world.boardHex, '0xA3CD0E20');
  assert.equal(report.world.seedHex, '0x00000539');
  assert.equal(report.world.tick, 400);
  assert.ok(report.world.factions.length > 0);
  assert.equal(report.archiveCounts.gazettes, 2);
  assert.equal(report.archiveCounts.telemetrySamples, 2);
  assert.ok(report.events.length > 0);
  assert.ok(report.events[0].eventTypeName);
  assert.ok(report.events[0].regionName);

  assert.ok(report.hardwareSummary);
  assert.equal(report.hardwareSummary.sampleCount, 2);
  assert.equal(report.hardwareSummary.minFreeHeapEver, 91200);
  assert.equal(report.hardwareSummary.maxFlashCheckpointSeq, 4);
  assert.equal(report.hardwareSummary.anyFlashRecovered, true);
  assert.deepEqual(report.hardwareSummary.resetReasons, [1, 3]);

  const csv = formatTelemetryCsv(report.telemetryLog);
  const rows = csv.trim().split('\n');
  assert.equal(rows.length, 3); // header + 2 samples
  assert.ok(rows[0].startsWith('tsIso,tick,day,eraId,seasonId,activeFactions,warsActive'));
  assert.ok(rows[2].includes(',400,1,'));
  assert.ok(rows[2].includes(',91200,92800,7400,7100,4,true,15,1,12,0,3'));

  // Null hw column test
  const csvNoHw = formatTelemetryCsv([{ ...report.telemetryLog[0], hw: null }]);
  assert.ok(csvNoHw.trim().split('\n')[1].endsWith(',,,,,,,,,,,'));
});
