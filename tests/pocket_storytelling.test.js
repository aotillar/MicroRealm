import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FACTION_COUNT,
  REGION_COUNT,
  EventType,
  FactionAliveFlags,
  DiplomacyTruceFlags,
  LandmarkKind,
  loadBalanceConfig,
} from '../src/sim/index.js';
import { LocalSimDriver } from '../src/ui/driver.js';
import { TapeRecordType } from '../src/ui/cobs.js';
import {
  getFactionIdentity,
  getLandmarkKindName,
} from '../src/chronicler/names.js';
import {
  buildClockMapper,
  buildRulerChronicle,
  collectWorldLandmarks,
  detectOngoingStorylines,
  buildFollowedSpotlight,
} from '../src/chronicler/chronicle.js';
import {
  createGazetteState,
  compileMorningGazette,
  formatGazetteText,
} from '../src/chronicler/gazette.js';
import { extractEventsFromPool } from '../src/chronicler/sifter.js';
import {
  buildTimelapseFrames,
  createTimelapseStateProxy,
} from '../src/ui/timelapse.js';

test('1. buildClockMapper anchors latest session to desktop time and prior sessions to waking indices', () => {
  const nowMs = Date.UTC(2026, 10, 28, 12, 0, 0);
  const tapeRecords = [
    { type: TapeRecordType.SESSION, tick: 0, flags: 0, unixEpochSec: 0, sessionIndex: 1 },
    { type: TapeRecordType.SESSION, tick: 200, flags: 0x02, unixEpochSec: Math.floor(nowMs / 1000) - 300, sessionIndex: 2 },
  ];

  const mapper = buildClockMapper(tapeRecords, 210, nowMs, 30);
  assert.equal(mapper.sessionCount, 2);
  assert.equal(mapper.hasWallClock, true);
  assert.match(mapper.formatTickTime(40), /^Waking #1 /);
  assert.match(mapper.formatTickTime(205), /\(today\)$/);

  const noTape = buildClockMapper([], 200, nowMs, 30);
  assert.equal(noTape.sessionCount, 0);
  assert.equal(noTape.hasWallClock, false);
  assert.match(noTape.formatTickTime(120), /^Day 1 /);
});

test('2. Faction identity mottos, epithets, landmarks, ongoing storylines, and obituaries populate cleanly', async () => {
  const config = await loadBalanceConfig();
  const driver = await LocalSimDriver.create({ seed: 2026, config });
  driver.step(2880); // 1 full day

  const st = driver.getStateView();
  const allEv = extractEventsFromPool(driver.getEventPool(), 0);
  const mapper = buildClockMapper([], st.getTick(), Date.now(), 30);

  let aliveSlot = -1;
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
      aliveSlot = f;
      break;
    }
  }
  assert.ok(aliveSlot >= 0);

  const id = getFactionIdentity(st, aliveSlot);
  assert.ok(id.motto.length > 0 && id.temperament.length > 0);

  // Force a long bilateral war & landmark streak to inspect chronicle helpers deterministically
  let foeSlot = -1;
  for (let f = aliveSlot + 1; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
      foeSlot = f;
      break;
    }
  }
  if (foeSlot >= 0) {
    st.setDiplomacyTruceFlags(aliveSlot, foeSlot, DiplomacyTruceFlags.AT_WAR | 6);
    st.setDiplomacyTruceFlags(foeSlot, aliveSlot, DiplomacyTruceFlags.AT_WAR | 6);
  }
  st.setLandmarkRegion(0, st.getFactionCapitalRegion(aliveSlot));
  st.setLandmarkKind(0, LandmarkKind.GRAND_CITADEL);
  st.setLandmarkFounder(0, aliveSlot);
  st.setLandmarkStreak(0, 4);

  const landmarks = collectWorldLandmarks(st, st.getWorldSeed());
  assert.ok(landmarks.length >= 1);
  assert.equal(landmarks[0].kindName, getLandmarkKindName(LandmarkKind.GRAND_CITADEL));

  const storylines = detectOngoingStorylines(st, st.getWorldSeed(), landmarks);
  assert.ok(storylines.some((s) => s.kind === 'Long War' || s.kind === 'Landmark Hold'));

  const rulerChron = buildRulerChronicle(st, allEv, allEv, st.getWorldSeed(), mapper);
  assert.ok(rulerChron.monarchsByFaction.has(aliveSlot));
  assert.match(rulerChron.monarchsByFaction.get(aliveSlot).fullName, /"the /);
});

test('3. Follow Realm tracks lineage by nameSeed across slot changes and renders Gazette spotlight', async () => {
  const config = await loadBalanceConfig();
  const driver = await LocalSimDriver.create({ seed: 1337, config });
  driver.step(1440);
  const st = driver.getStateView();

  let targetSlot = -1;
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
      targetSlot = f;
      break;
    }
  }
  const followTarget = {
    slot: (targetSlot + 3) % FACTION_COUNT, // wrong slot, matching nameSeed
    nameSeed: st.getFactionNameSeed(targetSlot),
    name: 'Tracked Realm',
  };

  const gState = createGazetteState();
  const gazette = compileMorningGazette(st, driver.getEventPool(), {
    gazetteState: gState,
    mapDiff: driver.get24hMapDiff(),
    followTarget,
  });

  assert.ok(gazette.followedSpotlight);
  assert.equal(gazette.followedSpotlight.found, true);
  assert.equal(gazette.followedSpotlight.slot, targetSlot);

  const extinctSpotlight = buildFollowedSpotlight(
    { slot: 0, nameSeed: 0xDEADCAFE, name: 'Fallen Kingdom' },
    st,
    [],
    st.getWorldSeed(),
    null,
    null
  );
  assert.equal(extinctSpotlight.found, false);
  assert.match(extinctSpotlight.summaryLine, /passed from the living roll/);

  const txt = formatGazetteText(gazette);
  assert.match(txt, /FOLLOWED REALM:/);
  assert.match(txt, /POWER RANKINGS/);
});

test('4. buildTimelapseFrames reproduces live driver state bit-for-bit across recorded NOISE + TEMP tape records', async () => {
  const config = await loadBalanceConfig();
  const driver = await LocalSimDriver.create({ seed: 4242, boardId: 0x54430077, config });

  driver.step(120);
  driver.injectSimulatedNoise(0x12345678);
  driver.setExternalTempDelta(6);
  driver.step(180);
  driver.injectSimulatedNoise(0xCAFEBABE);
  driver.setExternalTempDelta(-4);
  driver.step(180);

  const liveSt = driver.getStateView();
  const liveCrc = liveSt.computeCrc32();

  const built = buildTimelapseFrames({
    worldSeed: liveSt.getWorldSeed(),
    boardId: liveSt.getBoardId(),
    targetTick: liveSt.getTick(),
    tapeRecords: driver.getTapeRecords(),
    balanceConfig: config,
    maxFrames: 24,
  });

  assert.ok(built.frames.length >= 2);
  const lastFrame = built.frames[built.frames.length - 1];
  assert.equal(lastFrame.tick, liveSt.getTick());
  assert.equal(built.finalState.getTempDeltaC(), -4);

  for (let r = 0; r < REGION_COUNT; r++) {
    assert.equal(lastFrame.owners[r], liveSt.getRegionOwnerId(r), `region ${r} owner parity mismatch`);
  }

  const proxy = createTimelapseStateProxy(liveSt, built.frames[0]);
  assert.equal(proxy.getTick(), 0);
  assert.equal(proxy.getWorldSeed(), liveSt.getWorldSeed());

  // Verify CRC32 matches live state at final tick
  const replayCrc = built.finalState.computeCrc32();
  assert.equal(replayCrc, liveCrc, 'seed+tape replay CRC32 must match live driver with NOISE+TEMP records');
});

test('5. Long Night wakes replay idempotently: seed + tape rebuilds the counter byte for byte (`history.md` 3.6)', async () => {
  const { SimEngine } = await import('../src/sim/engine.js');
  const config = await loadBalanceConfig();
  const live = new SimEngine(config);
  live.init(0x0328ceda, 0xa3cd0e20);
  const tape = [];
  const wake = (count, reason) => {
    live.applyLongNight(count, reason);
    tape.push({
      type: TapeRecordType.EVENT,
      tick: live.state.getTick(),
      event: { tick: live.state.getTick(), eventType: EventType.LONG_NIGHT, magA: count, magB: reason },
    });
  };
  live.runTicks(120);
  wake(1, 1);
  wake(1, 11); // a second boot before the next checkpoint replays wake #1 first (max, not +1)
  live.runTicks(80);
  wake(2, 1);
  live.runTicks(40);
  assert.equal(live.state.getLongNightCount(), 2);

  const built = buildTimelapseFrames({
    worldSeed: live.state.getWorldSeed(),
    boardId: live.state.getBoardId(),
    targetTick: live.state.getTick(),
    tapeRecords: tape,
    balanceConfig: config,
  });
  assert.equal(built.finalState.getLongNightCount(), 2);
  assert.equal(built.finalState.computeCrc32(), live.state.computeCrc32());
});

test('6. Tape files: a live-noise world saved in the board dock format reloads bit-for-bit through LocalSimDriver.loadTapeWorld', async () => {
  const { buildTapeFile, readTapeFile } = await import('../src/ui/tape_file.js');
  const config = await loadBalanceConfig();
  const live = new LocalSimDriver({ seed: 0x1234abcd, boardId: 0x54430001, config, liveNoise: true });
  live.step(600); // 50 noise words, recorded as NOISE like a board's RF entropy
  const noiseCount = live.getTapeRecords().filter((r) => r.type === TapeRecordType.NOISE).length;
  assert.equal(noiseCount, 50);
  live.engine.applyLongNight(1, 1);
  live.getTapeRecords().push({
    type: TapeRecordType.EVENT,
    tick: live.getStateView().getTick(),
    event: { tick: live.getStateView().getTick(), eventType: EventType.LONG_NIGHT, salience: 11, causeTag: 0, actorA: 255, actorB: 255, regionId: 255, eraId: 0, magA: 1, magB: 1, auxRef: 0 },
  });
  live.step(120);

  const file = JSON.parse(JSON.stringify(buildTapeFile({ records: live.getTapeRecords(), worldState: live.getStateView(), epochSec: 1795900000 })));
  const tape = readTapeFile(file);
  assert.equal(tape.records.length, live.getTapeRecords().length);
  assert.equal(tape.tick, 720);

  const viewer = new LocalSimDriver({ config, liveNoise: true });
  await viewer.loadTapeWorld({ seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, epochSec: tape.epochSec });
  assert.equal(viewer.getStateView().computeCrc32(), live.getStateView().computeCrc32());
  assert.equal(viewer.getStateView().getLongNightCount(), 1);
  assert.deepEqual(viewer.clockAnchor, { tick: 720, epochMs: 1795900000 * 1000 });
  assert.equal(viewer.liveNoise, true, 'live noise resumes after the replay');
});
