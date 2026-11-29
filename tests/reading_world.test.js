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

// ---- 2.5 mechanics probe, 2.6 why cards, 2.7 odds -------------------------------
import { SimEngine, MacroAction } from '../src/sim/index.js';
import { TapeReplay } from '../src/ui/tape_file.js';
import { MechanicsProbe, siegeWinChance } from '../src/chronicler/probe.js';
import { explainEvent, decisionOdds } from '../src/chronicler/why.js';
import { computeOdds } from '../src/chronicler/odds.js';

function probedWorld(seed, ticks) {
  const engine = new SimEngine(config);
  engine.init(seed, 0x54430001);
  const probe = new MechanicsProbe();
  engine.probe = probe;
  const events = [];
  const push = engine.events.pushEvent.bind(engine.events);
  engine.events.pushEvent = (...a) => {
    const slot = push(...a);
    const [tick, eventType, salience, causeTag, actorA, actorB, regionId, eraId, magA, magB, auxRef] = a;
    if ((salience | 0) >= 2) events.push({ tick, eventType, salience, causeTag, actorA, actorB, regionId, eraId, magA, magB, auxRef });
    return slot;
  };
  for (let t = 0; t < ticks; t++) engine.step();
  return { engine, probe, events };
}
const world = probedWorld(1357758670, 2 * 2880);

test('2.5 the probe only watches: a probed replay ends bit-identical to an unprobed one', () => {
  for (const b of [sea.elder, sea.young]) {
    const crcs = [false, true].map((withProbe) => {
      const e = new SimEngine(config);
      e.init(b.seed, b.boardId);
      if (withProbe) e.probe = new MechanicsProbe();
      new TapeReplay(e, b.tape).advanceTo(b.engine.state.getTick());
      return e.state.computeCrc32() >>> 0;
    });
    assert.equal(crcs[0], crcs[1]);
    assert.equal(crcs[1], b.engine.state.computeCrc32() >>> 0);
  }
  const plain = new SimEngine(config);
  plain.init(1357758670, 0x54430001);
  plain.runTicks(2 * 2880);
  assert.equal(plain.state.computeCrc32(), world.engine.state.computeCrc32());
});

test('2.5 every capture, rising, peace and AI war has its mechanics on record', () => {
  const { probe, events } = world;
  const captures = events.filter((e) => e.eventType === EventType.PROVINCE_CAPTURED || e.eventType === EventType.CAPITAL_SACKED);
  assert.ok(captures.length > 5);
  for (const e of captures) {
    const s = probe.siegeAt(e.tick, e.regionId, e.actorA);
    assert.ok(s, `siege for capture at ${e.tick}`);
    assert.equal(s.atk, e.actorA);
    assert.ok(s.atkRoll > s.defRoll);
  }
  for (const e of events.filter((x) => x.eventType === EventType.REBELLION_ERUPTED)) {
    const r = probe.rebellionAt(e.tick, e.regionId);
    assert.ok(r && (r.unrest >= 145 || r.unrest + r.separatism >= 210));
  }
  for (const e of events.filter((x) => x.eventType === EventType.PEACE_SIGNED)) {
    assert.ok(probe.peaceAt(e.tick, e.actorA, e.actorB), `peace at ${e.tick}`);
  }
  const wars = events.filter((x) => x.eventType === EventType.WAR_DECLARED);
  const chosen = wars.filter((x) => probe.decisionFor(x.actorA, x.tick));
  assert.ok(chosen.length > 0 && chosen.length <= wars.length);
  for (const w of chosen) assert.equal(probe.decisionFor(w.actorA, w.tick).arm, MacroAction.WAR_RAID);
});

test('2.5 siege odds are exact: ties go to the defender, a 55-point edge always wins', () => {
  assert.ok(siegeWinChance(100, 100) < 0.5);
  assert.equal(siegeWinChance(155, 100), 1);
  assert.equal(siegeWinChance(100, 155), 0);
  // +1: the attacker wins whenever its roll >= the defender's: 55*56/2 of 55*55 pairs
  assert.ok(Math.abs(siegeWinChance(101, 100) - 1540 / 3025) < 1e-12);
  assert.ok(Math.abs(siegeWinChance(100, 100) - 1485 / 3025) < 1e-12);
});

test('2.6 why cards explain captures, wars, risings and peace in numbers', () => {
  const { probe, events, engine } = world;
  const ctx = { probe, stateView: engine.state, worldSeed: engine.state.getWorldSeed() };
  const kinds = [EventType.PROVINCE_CAPTURED, EventType.WAR_DECLARED, EventType.REBELLION_ERUPTED, EventType.PEACE_SIGNED];
  for (const k of kinds) {
    const ev = events.find((e) => e.eventType === k && (k !== EventType.WAR_DECLARED || probe.decisionFor(e.actorA, e.tick)));
    if (!ev) continue;
    const card = explainEvent(ev, ctx);
    assert.ok(card && card.lines.length >= 1, `card for type ${k}`);
    assert.match(card.lines.join(' '), /\d/);
  }
  const d = [...probe.warDecisions.values()][0];
  const odds = decisionOdds(d);
  assert.ok(Math.abs(odds.reduce((a, x) => a + x, 0) - 1) < 1e-9);
  assert.ok(odds[d.arm] > 0, 'the drawn action had a chance');
});

test('2.7 odds and questions follow the mechanics', () => {
  const { probe, engine } = world;
  const o = computeOdds(engine.state, config, probe);
  for (const w of o.wars) {
    assert.ok(w.hours >= 0 && w.expectedHoursLeft > 0);
    if (w.hours >= 12) assert.ok(w.peaceChancePerHour > 0.15 && w.peaceChancePerHour < 0.25);
  }
  for (const s of o.sieges) assert.ok(s.chancePerAssault >= 0 && s.chancePerAssault <= 1);
  for (const r of o.rulers) assert.ok(r.yearsLeft >= 0 && r.pDieNextHour >= 0 && r.pDieNextHour <= 1);
  for (const u of o.unrest) if (engine.state.getFactionNumRegions(u.owner) < 3) assert.equal(u.ready, false);
  assert.ok(o.questions.length >= 1 && o.questions.every((q) => q.startsWith('W')));
});
