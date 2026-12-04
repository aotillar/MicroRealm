// Phase 3: seed + tape replays a day exactly even when islands meet (`history.md` 3.1–3.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SimEngine, loadBalanceConfig } from '../src/sim/index.js';
import { TapeRecordType } from '../src/ui/cobs.js';
import { TapeReplay, CATCH_UP_CHUNK_TICKS, readTapeFile } from '../src/ui/tape_file.js';
import { boardIteration, makeBoard as makeBoardWith, runSeaLaneScenario } from './sea_lane_scenario.js';

const config = await loadBalanceConfig();

function replayCrc(seed, boardId, records, tick) {
  const engine = new SimEngine(config);
  engine.init(seed, boardId);
  const replay = new TapeReplay(engine, records);
  replay.advanceTo(tick);
  return { crc: engine.state.computeCrc32() >>> 0, replay };
}

for (const [name, why] of [
  // Recorded 2026-12-02/03 on the long-run rules with the 1.24 catch-up fix: three islands
  // flashed fresh at 16:38 beside a fresh base, pulled 28 h later. Same-age islands, so no
  // catch-up at all (1.24); the C5 was unplugged once and has a Long Night at tick 203.
  ['c5_longrun_rules', 'a fresh C5 island lives 28 h beside two fresh WROOMs (642 packets, a Long Night, no catch-up)'],
  ['wroom_longrun_rules', 'a fresh WROOM island lives 28 h beside the C5 and another WROOM (646 packets, no catch-up)'],
]) {
  test(`hardware tape ${name} replays exactly: ${why}`, () => {
    const t = readTapeFile(JSON.parse(readFileSync(new URL(`../scripts/soak/${name}.json`, import.meta.url), 'utf8')));
    assert.ok(t.records.some((r) => r.type === TapeRecordType.PACKET), 'tape has packets');
    const { crc, replay } = replayCrc(t.seed, t.boardId, t.records, t.tick);
    assert.equal(crc, t.worldState.computeCrc32() >>> 0);
    assert.equal(replay.catchUps.length, 0, 'same-age islands never catch up (1.24)');
  });
}

test('two islands meet (beacons, catch-up, missions); each replays exactly from seed + its own tape', () => {
  const { elder, young } = runSeaLaneScenario(config);
  assert.ok(young.node.stats.catchUpCount >= 1, 'young island caught up');
  assert.ok(elder.node.stats.missionsSent + young.node.stats.missionsSent > 0, 'missions crossed the sea');
  for (const b of [elder, young]) {
    assert.ok(b.tape.some((r) => r.type === TapeRecordType.PACKET));
    const { crc, replay } = replayCrc(b.seed, b.boardId, b.tape, b.engine.state.getTick());
    assert.equal(crc, b.engine.state.computeCrc32() >>> 0, `board ${b.boardId.toString(16)} replays exactly`);
    assert.equal(replay.node.stats.catchUpCount, b.node.stats.catchUpCount);
    // Each catch-up the replay ran is listed for the clock (tasks.md 2.14).
    assert.equal(replay.catchUps.length, b.node.stats.catchUpCount);
    assert.equal(replay.catchUps.reduce((n, c) => n + c.ticks, 0), b.node.stats.catchUpTicksApplied);
  }
});

const makeBoard = (seed, boardId) => makeBoardWith(config, seed, boardId);

test('deferred catch-up waits for the current tick to finish, then runs in chunks', () => {
  const elder = makeBoard(7, 0x11111111);
  for (let i = 0; i < 600; i++) boardIteration(elder);
  const young = makeBoard(8, 0x22222222);
  elder.peer = young;
  young.peer = elder;
  // The elder's next beacon reaches the young island's radio.
  while (young.radio.length === 0) boardIteration(elder);
  const before = young.engine.state.getTick();
  boardIteration(young); // records + queues the beacon; the step drains it and queues catch-up
  assert.equal(young.engine.state.getTick(), before + 1, 'the beacon tick itself is one regular step');
  const pending = young.node.pendingCatchUpTicks;
  assert.ok(pending > CATCH_UP_CHUNK_TICKS, `catch-up queued (${pending} ticks)`);
  boardIteration(young);
  assert.equal(young.node.pendingCatchUpTicks, pending - CATCH_UP_CHUNK_TICKS, 'one chunk per iteration');
});
