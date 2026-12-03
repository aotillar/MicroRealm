// Phase 2, Reading the World: news from abroad (2.10), mechanics probe (2.5), why cards
// (2.6), odds and stakes (2.7), lineage trees (2.8), realm biographies (2.9), folded
// news (2.15), one name per province (2.16).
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
import { getRegionName } from '../src/chronicler/names.js';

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

test('2.15 repeated news from one island at one place folds into one line; the rare stays its own', () => {
  const st = sea.young.engine.state;
  const ev = (tick, eventType, regionId, magA) =>
    ({ tick, eventType, salience: 7, causeTag: 0, actorA: 1, actorB: 0xF0, regionId, eraId: 0, magA, magB: 3, auxRef: 0 });
  const events = [
    ev(100, EventType.RELIGIOUS_SCHISM, 5, 40),
    ev(136, EventType.RELIGIOUS_SCHISM, 5, 20),
    ev(150, EventType.SEA_LANE_STORM, 5, 240),
    ev(172, EventType.RELIGIOUS_SCHISM, 5, 3),
    ev(180, EventType.RELIGIOUS_SCHISM, 6, 9), // another shore: its own line
  ];
  const news = buildNewsFromAbroad({ events, slotToBoard: new Map([[0, 0x12345678]]), stateView: st, worldSeed: st.getWorldSeed() });
  assert.equal(news.items.length, 3);
  const folded = news.items.find((i) => i.count === 3);
  assert.ok(folded, 'three schisms at one shore fold');
  assert.equal(folded.tick, 172, 'dated at the latest');
  assert.equal(folded.firstTick, 100);
  assert.match(folded.text, /3 times since tick 100 \(unrest now 3\)/);
  assert.ok(news.items.some((i) => i.eventType === EventType.SEA_LANE_STORM && !i.count));
  assert.ok(news.items.some((i) => i.tick === 180 && !i.count));
  assert.deepEqual(news.items.map((i) => i.tick), [150, 172, 180]);
  assert.equal(news.islands[0].schisms, 4, 'the summary still counts every one');
});

test('an expedition line says who won, and calls the defence a strength, not a head count', () => {
  const st = sea.young.engine.state;
  const land = (tick, magA, magB) =>
    ({ tick, eventType: EventType.FOREIGN_EXPEDITION, salience: 8, causeTag: 0, actorA: 0xF0, actorB: 1, regionId: 5, eraId: 0, magA, magB, auxRef: 0 });
  const one = (events) => buildNewsFromAbroad({ events, slotToBoard: new Map([[0, 0x12345678]]), stateView: st, worldSeed: st.getWorldSeed() }).items;
  const [held] = one([land(100, 120, 553)]);
  assert.match(held.text, /\(strength 120\) lands at .+ and is thrown back by .+'s defence \(strength 553\)\.$/);
  const [broke] = one([land(100, 140, 90)]);
  assert.match(broke.text, /, breaks .+'s defence \(strength 90\) and carries off plunder\.$/);
  const [folded] = one([land(100, 120, 553), land(140, 140, 90), land(180, 110, 300)]);
  assert.equal(folded.count, 3);
  assert.match(folded.text, /^3 expeditions from .+ landed at .+ since tick 100, 1 breaking through; the last \(strength 110\) was thrown back by .+'s defence \(strength 300\)\.$/);
});

test('2.16 no two provinces on an island share a name; one that never collided keeps its old name', () => {
  for (let s = 0; s < 500; s++) {
    const seed = Math.imul(s, 2654435761) >>> 0;
    const all = Array.from({ length: REGION_COUNT }, (_, r) => getRegionName(seed, r));
    assert.equal(new Set(all).size, REGION_COUNT, `seed ${seed}`);
  }
  // The C5's world of 2026-11-29: region 17 stays Mossmouth, 33 (its twin) gets a new name.
  assert.equal(getRegionName(0x1ec33b62, 17), 'Mossmouth');
  assert.notEqual(getRegionName(0x1ec33b62, 33), 'Mossmouth');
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
    assert.ok(r && (r.unrest >= 145 || (r.unrest >= 100 && r.unrest + r.separatism >= 210)));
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
    assert.ok(w.hours >= 0 && w.hoursLeftAtMost >= 0);
    // 1.18: peace comes only from exhaustion, so the tired side's 160 bounds the war.
    const left = ((160 - Math.max(w.exhaustionA, w.exhaustionB)) * 16) / 120;
    assert.ok(Math.abs(w.hoursLeftAtMost - Math.max(0, left)) < 1e-9);
  }
  for (const s of o.sieges) assert.ok(s.chancePerAssault >= 0 && s.chancePerAssault <= 1);
  for (const r of o.rulers) assert.ok(r.yearsLeft >= 0 && r.pDieNextHour >= 0 && r.pDieNextHour <= 1);
  for (const u of o.unrest) if (engine.state.getFactionNumRegions(u.owner) < 3) assert.equal(u.ready, false);
  // 1.3: separatism alone never raises a calm province (unrest under 100).
  for (const u of o.unrest) if (u.unrest < 100) assert.equal(u.ready, false, `${u.place}: unrest ${u.unrest} cannot rise`);
  assert.ok(o.questions.length >= 1 && o.questions.every((q) => q.startsWith('W')));
});

// ---- 2.8 lineage trees, 2.9 realm biographies ----------------------------------
import { FactionAliveFlags, FACTION_COUNT, REGION_COUNT } from '../src/sim/index.js';
import { buildWorldHistory } from '../src/ui/history.js';
import { buildLineage, formatLineageText, realmKeyOf } from '../src/chronicler/lineage_tree.js';
import { buildBiography, chainOf, formatBiographyText } from '../src/chronicler/biography.js';
import { buildCausalChain } from '../src/chronicler/sifter.js';

// A world with risings and a reused realm slot in two days (re-picked when the rules change).
const HIST_SEED = 2654435761;
const hist = await buildWorldHistory({ config, seed: HIST_SEED, boardId: 0x54430001, records: [], targetTick: 2 * 2880 });
const lin = buildLineage({ ledger: hist.ledger, events: hist.events, stateView: hist.state });

test('2.8 the family tree holds every realm: living ones standing, extinct ones fallen, risings under their parents', () => {
  const st = hist.state;
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
    const r = lin.realms.get(realmKeyOf(f, st.getFactionNameSeed(f)));
    assert.ok(r, `living slot ${f} has a realm`);
    assert.equal(r.diedTick, null);
  }
  for (const e of hist.events.filter((x) => x.eventType === EventType.DYNASTY_EXTINCT)) {
    const fell = [...lin.realms.values()].find((r) => r.slot === e.actorA && r.diedTick === e.tick);
    assert.ok(fell, `extinction at ${e.tick} recorded`);
  }
  const risings = hist.events.filter((x) => x.eventType === EventType.REBELLION_ERUPTED && x.actorA < FACTION_COUNT && x.actorB < FACTION_COUNT);
  assert.ok(risings.length > 0);
  const born = [...lin.realms.values()].filter((r) => r.bornHow === 'rebellion');
  assert.ok(born.length > 0 && born.every((r) => r.parentKey && lin.realms.get(r.parentKey).children.includes(r.key)));
  const text = formatLineageText(lin);
  for (const r of lin.realms.values()) assert.ok(text.includes(r.name));
});

test('2.8 dynasties are in order, generations without gaps, ages at death from the events', () => {
  let matched = 0;
  for (const r of lin.realms.values()) {
    for (let i = 1; i < r.rulers.length; i++) {
      assert.ok(r.rulers[i].fromTick >= r.rulers[i - 1].fromTick);
      assert.ok(r.rulers[i].gen === r.rulers[i - 1].gen + 1, `${r.name} gen ${r.rulers[i - 1].gen} -> ${r.rulers[i].gen}`);
    }
    matched += r.rulers.filter((x) => x.ageAtDeath !== null).length;
  }
  const deaths = hist.events.filter((x) => x.eventType === EventType.MONARCH_DEATH).length;
  assert.ok(matched >= deaths * 0.9, `${matched} of ${deaths} deaths matched to a ruler`);
});

test('2.9 biographies agree with the events and the map', () => {
  const st = hist.state;
  for (const r of lin.realms.values()) {
    const b = buildBiography(r.key, hist, lin);
    assert.ok(b.story.length >= 2 && b.story[0].includes(r.name));
    assert.equal(b.stats.peakProvinces, Math.max(0, ...b.series.map((p) => p.n)));
    if (r.diedTick === null) {
      let n = 0;
      for (let reg = 0; reg < REGION_COUNT; reg++) if (st.getRegionOwnerId(reg) === r.slot) n++;
      assert.equal(b.stats.provincesNow, n, `${r.name} provinces now`);
    }
    const inLife = (e) => e.tick >= r.bornTick && e.tick <= (r.diedTick ?? hist.tick);
    const took = hist.events.filter((e) => inLife(e) && e.actorA === r.slot && (e.eventType === EventType.PROVINCE_CAPTURED || e.eventType === EventType.CAPITAL_SACKED)).length;
    assert.equal(b.stats.took, took);
    assert.ok(b.moments.length <= 6);
    const kinds = {};
    for (const m of b.moments) {
      kinds[m.typeName] = (kinds[m.typeName] ?? 0) + 1;
      for (const c of m.chain) assert.ok(c.when);
    }
    assert.ok(Object.values(kinds).every((n) => n <= 2));
    assert.ok(formatBiographyText(b).startsWith(`=== ${r.name.toUpperCase()}`));
  }
});

test('2.9 the chain of causes from all events matches the Gazette\'s chain from the event ring', () => {
  // Recent events are still in the ring, so both ways of following aux_ref must agree.
  const engine = new SimEngine(config);
  engine.init(HIST_SEED, 0x54430001);
  engine.runTicks(2 * 2880);
  const ring = extractEventsFromPool(engine.events, 0);
  const recent = hist.events.filter((e) => e.tick > 2 * 2880 - 600 && e.actorA < FACTION_COUNT).slice(-20);
  let compared = 0;
  for (const e of recent) {
    const ringEv = ring.find((x) => x.slot === e.slot && x.tick === e.tick && x.eventType === e.eventType);
    if (!ringEv) continue;
    const a = chainOf(e, hist.events, 4).map((x) => `${x.tick}:${x.eventType}`);
    const b = buildCausalChain(engine.events, ringEv, 4).reverse().map((x) => `${x.tick}:${x.eventType}`);
    assert.deepEqual(a, b);
    compared++;
  }
  assert.ok(compared > 5);
});

// ---- 2.11 a richer story grammar, fed the mechanics ------------------------------
import { gatherFacts, factSentences } from '../src/chronicler/facts.js';
import { compileMorningGazette, createGazetteState } from '../src/chronicler/gazette.js';

test('2.11 fact sentences only say what is true', () => {
  const st = world.engine.state;
  const outnumbered = { type: EventType.WAR_DECLARED, actorA: 'A', actorB: 'B', monarchA: 'King A', armyA: 100, armyB: 300 };
  const many = { ...outnumbered, armyA: 700, armyB: 300 };
  for (let seed = 1; seed < 40; seed++) {
    const a = factSentences(outnumbered, seed, 5).join(' ');
    assert.match(a, /Outnumbered 300 to 100/);
    assert.doesNotMatch(a, /twice their number|close in size/);
    const b = factSentences(many, seed, 5).join(' ');
    assert.match(b, /more than twice their number/);
    assert.doesNotMatch(b, /Outnumbered/);
  }
  assert.deepEqual(factSentences({ type: EventType.PEACE_SIGNED }, 7, 2), [], 'no facts, no sentences');
  // With the probe, a capture knows its siege; without it, it doesn't.
  const cap = world.events.find((e) => e.eventType === EventType.PROVINCE_CAPTURED);
  const withProbe = gatherFacts(cap, { probe: world.probe, stateView: st });
  const without = gatherFacts(cap, { stateView: st });
  assert.ok(withProbe.assaults >= 1 && withProbe.chance >= 0 && withProbe.chance <= 1);
  assert.equal(without.assaults, undefined);
  const s1 = factSentences(withProbe, 123, 2);
  assert.deepEqual(factSentences(withProbe, 123, 2), s1, 'same seed, same sentences');
});

test('2.11 the Gazette carries the facts, and a rebuilt back issue reads exactly the same', async () => {
  const opts = { config, probe: world.probe, windowTicks: 2880 };
  const g = compileMorningGazette(world.engine.state, world.engine.events, { ...opts, gazetteState: createGazetteState() });
  const g2 = compileMorningGazette(world.engine.state, world.engine.events, { ...opts, gazetteState: createGazetteState() });
  assert.equal(g.leadStory, g2.leadStory);
  assert.deepEqual(g.regionalBriefs.map((b) => b.text), g2.regionalBriefs.map((b) => b.text));
  const again = await buildWorldHistory({ config, seed: HIST_SEED, boardId: 0x54430001, records: [], targetTick: 2 * 2880 });
  assert.deepEqual(again.editions.map((e) => e.gazette.leadStory), hist.editions.map((e) => e.gazette.leadStory));
  assert.ok(hist.editions.length >= 1);
});

test('2.11 "now" facts are only told of a realm that still holds its slot', async () => {
  const { namesAt } = await import('../src/chronicler/lineage.js');
  const { getFactionName } = await import('../src/chronicler/names.js');
  const st = hist.state;
  const now = namesAt(hist.ledger, st, st.getTick());
  let gone = 0;
  let kept = 0;
  for (const ev of hist.events) {
    if (ev.actorA >= 16 || ev.actorB >= 16 || ev.actorA === ev.actorB) continue;
    const then = namesAt(hist.ledger, st, ev.tick);
    const f = gatherFacts(ev, { stateView: st, ledger: hist.ledger });
    if (getFactionName(then, ev.actorA) !== getFactionName(now, ev.actorA)) {
      gone++;
      assert.equal(f.provA, undefined, `${f.actorA} no longer exists, so it holds nothing "now"`);
      assert.equal(f.warHour, undefined);
      assert.equal(f.rulerAgeA, undefined);
    } else {
      kept++;
      assert.equal(f.provA, st.getFactionNumRegions(ev.actorA));
    }
    if (f.warHour !== undefined) assert.ok(f.warHour * 120 >= st.getTick() - ev.tick, 'the war hour is of a war already running then');
  }
  assert.ok(gone > 0 && kept > 0, `both cases seen (${gone} gone, ${kept} kept)`);
  assert.match(factSentences({ type: 0, actorA: 'A', actorB: 'B', provA: 1, provB: 4 }, 1, 5).join(' '), /only 1 province against/);
});

test('regnal numbers count earlier rulers of the line with the same name, past XVI', async () => {
  const { romanNumeral, regnalNumber } = await import('../src/chronicler/names.js');
  assert.equal(romanNumeral(4), 'IV');
  assert.equal(romanNumeral(19), 'XIX');
  assert.equal(romanNumeral(255), 'CCLV');
  const seed = 0xBEEF;
  let maxNumber = 0;
  for (let gen = 1; gen <= 120; gen++) {
    const n = regnalNumber(seed, gen);
    maxNumber = Math.max(maxNumber, n);
    assert.ok(n >= 1 && n <= gen);
  }
  assert.equal(regnalNumber(seed, 1), 1, 'the founder is always the first of the name');
  // 32 names over 120 rulers: numbers go past I but nowhere near the generation.
  assert.ok(maxNumber > 1 && maxNumber < 20, `max regnal number ${maxNumber}`);
  assert.equal(regnalNumber(seed, 300), regnalNumber(seed, 255), 'the line stops counting at 255');
});
