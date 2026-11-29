// Phase 2, Reading the World: news from abroad (2.10), mechanics probe (2.5), why cards
// (2.6), odds and stakes (2.7), lineage trees (2.8), realm biographies (2.9).
import test from 'node:test';
import assert from 'node:assert/strict';

import { EventType, loadBalanceConfig } from '../src/sim/index.js';
import { TapeRecordType } from '../src/ui/cobs.js';
import { extractEventsFromPool } from '../src/chronicler/sifter.js';
import {
  buildNewsFromAbroad,
  islandName,
  peerSlotsFromNode,
  peerSlotsFromTape,
} from '../src/chronicler/abroad.js';
import { runSeaLaneScenario } from './sea_lane_scenario.js';

const config = await loadBalanceConfig();
const sea = runSeaLaneScenario(config);

test('2.10 island names are stable, distinct, and can be overridden by islands.json labels', () => {
  assert.equal(islandName(0xd8cddd3c), islandName(0xd8cddd3c));
  assert.notEqual(islandName(0xd8cddd3c), islandName(0xa3cd0e20));
  assert.match(islandName(0xd8cddd3c), /^the Isle of [A-Z][a-z]+$/);
  assert.equal(islandName(0xd8cddd3c, { d8cddd3c: 'WROOM 2' }), 'WROOM 2');
});

test('2.10 the slot map rebuilt from the tape equals the replay node\'s own', () => {
  for (const b of [sea.elder, sea.young]) {
    const fromTape = peerSlotsFromTape(b.tape, b.boardId);
    const fromNode = peerSlotsFromNode(b.node);
    assert.ok(fromNode.size >= 1);
    assert.deepEqual([...fromTape], [...fromNode]);
  }
});

test('2.10 news from abroad covers the scripted day: expeditions, storm, reunion, packet counts', () => {
  const b = sea.young;
  const events = extractEventsFromPool(b.engine.events, 0);
  const news = buildNewsFromAbroad({
    events,
    records: b.tape,
    slotToBoard: peerSlotsFromNode(b.node),
    stateView: b.engine.state,
    worldSeed: b.engine.state.getWorldSeed(),
  });
  assert.equal(news.islands.length, 1);
  const isl = news.islands[0];
  assert.equal(isl.boardId, sea.elder.boardId);
  const packets = b.tape.filter((r) => r.type === TapeRecordType.PACKET).length;
  assert.equal(Object.values(isl.packets).reduce((a, n) => a + n, 0), packets, 'every packet counted');
  const types = new Set(news.items.map((i) => i.eventType));
  for (const t of [EventType.SEA_LANE_STORM, EventType.REUNION]) assert.ok(types.has(t), `has ${t}`);
  assert.ok(isl.storms >= 1 && isl.reunions >= 1);
  assert.ok(news.items.every((i) => i.text.includes(isl.name)), 'every item names the island');
  assert.match(isl.summary, /board [0-9a-f]{8}/);
});
