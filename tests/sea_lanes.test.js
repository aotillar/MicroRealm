// tasks.md Phase 0, 0.4: the archipelago view, read from every island's tape (src/chronicler/sea_lanes.js),
// on the three islands of the 2026-12-07 base pull: the C5 (a3cd0e20), WROOM 3 (d8ccd604) and
// WROOM 2 (d8cddd3c, unplugged Fri 08:26 to Mon 12:08 and caught up when it came back). The pulls
// (worlds/island-*.json, which git ignores) are kept for the tests as scripts/soak/archipelago_*.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadBalanceConfig, SimEngine } from '../src/sim/index.js';
import { readTapeFile, TapeReplay } from '../src/ui/tape_file.js';
import { buildWorldHistory } from '../src/ui/history.js';
import { buildLineage } from '../src/chronicler/lineage_tree.js';
import { readPacket, packetIsFor, buildNewsFromAbroad } from '../src/chronicler/abroad.js';
import {
  wallClock, buildArchipelago, agesFromLooks, leaderOf, seaAges, landAges, leaderSeries, laneAt, portsAt,
  seaSummary, seaRecords, laneStory, frameAtMs, HOUR_MS,
} from '../src/chronicler/sea_lanes.js';

const config = await loadBalanceConfig();
const FILES = ['archipelago_c5', 'archipelago_wroom3', 'archipelago_wroom2'];
const tapes = FILES.map((f) => readTapeFile(JSON.parse(readFileSync(new URL(`../scripts/soak/${f}.json`, import.meta.url), 'utf8'))));
const islands = [];
for (const tape of tapes) {
  const nowMs = tape.epochSec * 1000;
  const history = await buildWorldHistory({ config, seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, nowEpochMs: nowMs });
  const lineage = buildLineage({ ledger: history.ledger, events: history.events, stateView: history.state });
  islands.push({ boardId: tape.boardId, records: tape.records, history, lineage, nowMs });
}
const arch = buildArchipelago(islands);
const C5 = 0, W3 = 1, W2 = 2; // board-id order
const DAY_MS = 24 * HOUR_MS;

test('0.4 a tape holds packets overheard for other islands; only those for the board count', () => {
  const c5 = tapes[0];
  let forC5 = 0, overheard = 0;
  for (const r of c5.records) {
    if (r.type !== 3) continue;
    const p = readPacket(r.packetBytes);
    if (!p || p.src !== 0xd8cddd3c || p.msgType !== 2) continue; // WROOM 2's trade fleets
    if (packetIsFor(p, c5.boardId)) forC5++; else overheard++;
  }
  assert.equal(forC5, 32);
  assert.equal(overheard, 34, 'WROOM 2\'s fleets to WROOM 3, heard by the C5');
  // A fleet carries the sending realm and the sender's port.
  const p = readPacket(c5.records.find((r) => r.type === 3 && readPacket(r.packetBytes)?.msgType === 2).packetBytes);
  assert.ok(p.realmSlot < 16 && p.port < 48);
});

test('0.4 News from Abroad counts only the fleets that came to this island', () => {
  const h = islands[0].history;
  const news = buildNewsFromAbroad({ events: h.events, records: tapes[0].records, slotToBoard: h.slotToBoard, stateView: h.state, ledger: h.ledger, worldSeed: h.state.getWorldSeed() });
  const w2 = news.islands.find((i) => i.boardId === 0xd8cddd3c);
  assert.equal(w2.packets['trade fleet'], 32);
  assert.match(w2.summary, /32 trade fleets/);
});

test('0.4 one clock: anchors 30 s a tick, and a catch-up spread over the time the board was off', () => {
  // No catch-up: a tick is 30 s from the nearest anchor at or before it.
  const recs = [{ type: 4, tick: 0, flags: 0 }, { type: 4, tick: 0, flags: 1, unixEpochSec: 1000 }, { type: 4, tick: 60, flags: 1, unixEpochSec: 2800 }];
  const c = wallClock(recs, 100, 4000 * 1000);
  assert.equal(c.msAt(0), 1000 * 1000);
  assert.equal(c.msAt(30), 1900 * 1000);
  assert.equal(c.msAt(100), 4000 * 1000);
  assert.deepEqual(c.alone, []);
  // WROOM 2: unplugged Fri 08:26 (15:26 UTC), back Mon 11:55 and caught up; it runs alone until 12:08.
  const w2 = arch.islands[W2];
  assert.equal(w2.clock.alone.length, 1);
  const a = w2.clock.alone[0];
  assert.equal(new Date(a.fromMs).toISOString().slice(0, 16), '2026-12-04T15:26');
  assert.equal(new Date(a.toMs).toISOString().slice(0, 16), '2026-12-07T19:08');
  // Time only moves forward, and the last tick is the pull.
  for (const isl of arch.islands) {
    for (let i = 1; i < isl.frameMs.length; i++) assert.ok(isl.frameMs[i].ms >= isl.frameMs[i - 1].ms);
    assert.equal(isl.clock.msAt(isl.h.tick), islands.find((x) => x.boardId === isl.boardId).nowMs);
  }
  assert.deepEqual(arch.islands[C5].clock.alone, []);
});

test('0.4 lanes: one per pair, ports as the replay has them, silences', () => {
  assert.deepEqual(arch.lanes.map((l) => l.id), ['0-1', '0-2', '1-2']);
  // The C5's port for each neighbour at the end, as its own replay holds it.
  const tape = tapes[0];
  const engine = new SimEngine(config);
  engine.init(tape.seed, tape.boardId);
  const rp = new TapeReplay(engine, tape.records, {});
  while (rp.tick < tape.tick) rp.advanceOne();
  const slotOf = new Map(rp.node.getPeers().map((p) => [p.boardId >>> 0, p.slot]));
  for (const p of portsAt(arch, C5, arch.endMs)) {
    const slot = slotOf.get(arch.islands[p.other].boardId);
    assert.equal(p.region, rp.node._peerPortalRegion[slot], `port for ${arch.islands[p.other].id}`);
  }
  // C5 <-> WROOM 2 went silent while WROOM 2 was unplugged.
  const lane = arch.lanes.find((l) => l.id === '0-2');
  const longest = Math.max(...lane.silences.map((s) => s.toMs - s.fromMs));
  assert.ok(longest > 3 * DAY_MS, `longest silence ${longest / DAY_MS} days`);
  const quiet = laneAt(lane, Date.UTC(2026, 11, 5, 12), arch.lookMs);
  assert.equal(quiet.silent, true);
  const busy = laneAt(arch.lanes[0], Date.UTC(2026, 11, 5, 12), arch.lookMs);
  assert.equal(busy.silent, false);
  assert.ok(busy.A.port && busy.B.port);
});

test('0.4 strips: runs of one leader are ages, one-look runs between them are turmoil, calm stays calm', () => {
  const L = (keys) => keys.map((key, i) => ({ fromMs: i, toMs: i + 1, key }));
  const ages = agesFromLooks(L([1, 1, 2, 0, 1, 1, 'calm', 'calm', 2]));
  assert.deepEqual(ages.map((a) => (a.turmoil ? 'T' : a.key)), [1, 'T', 1, 'calm', 'T']);
  assert.deepEqual(ages.map((a) => [a.fromMs, a.toMs]), [[0, 2], [2, 4], [4, 6], [6, 8], [8, 9]]);
  // A tie keeps the island already leading; a tie it isn't part of is contested (no board is favoured).
  assert.deepEqual(leaderOf(new Map([[1, 4], [2, 4]]), 2), { key: 2, n: 4 });
  assert.deepEqual(leaderOf(new Map([[1, 4], [2, 4]]), 0), { key: null, n: 4 });
  assert.deepEqual(leaderOf(new Map([[1, 3], [2, 5]]), 1), { key: 2, n: 5 });
  assert.deepEqual(leaderOf(new Map(), 1), { key: null, n: 0 });
  // The first day of the pull: WROOM 2 (Norel) broke through most in the first look, then held level.
  assert.equal(seaAges(arch)[0].key, W2);
  for (const strip of [seaAges(arch), landAges(arch)]) {
    assert.equal(strip[0].fromMs, arch.startMs);
    assert.equal(strip[strip.length - 1].toMs, arch.endMs);
    for (let i = 1; i < strip.length; i++) assert.equal(strip[i].fromMs, strip[i - 1].toMs);
  }
  // The land strip names a realm on an island, largest at the end of its stretch.
  const land = landAges(arch).find((a) => !a.turmoil);
  assert.ok(land.info.n > 0 && arch.islands[land.info.isl].h.realms.some((r) => r.key === land.info.key));
});

test('0.4 largest realm on each island: the largest each hour, and a tie keeps the leader', () => {
  const { times, series } = leaderSeries(arch);
  assert.equal(series.length, 3);
  times.forEach((t, i) => {
    arch.islands.forEach((isl, k) => {
      const prov = isl.h.power[frameAtMs(isl, t)]?.prov ?? {};
      assert.equal(series[k][i].n, Math.max(0, ...Object.values(prov)));
    });
  });
  // A made-up island where two realms draw level: the one already leading keeps the lead.
  const power = [{ prov: { a: 5, b: 3 } }, { prov: { a: 4, b: 4 } }, { prov: { b: 4, a: 4 } }, { prov: { a: 3, b: 6 } }];
  const fake = { startMs: 0, endMs: 3 * HOUR_MS, islands: [{ h: { power }, frameMs: power.map((_, i) => ({ ms: i * HOUR_MS })) }] };
  assert.deepEqual(leaderSeries(fake).series[0].map((p) => p.key), ['a', 'a', 'a', 'b']);
});

test('0.4 telling it: summary, records and a lane\'s story', () => {
  const s = seaSummary(arch);
  assert.ok(s.firstContactMs >= arch.startMs);
  assert.deepEqual(s.alone.map((a) => a.idx), [W2]);
  assert.equal(s.best.idx, W2, 'WROOM 2\'s landings broke through most often');
  assert.equal(s.busiestLaneId, '0-1');
  const recs = seaRecords(arch);
  assert.deepEqual(recs.map((r) => r.label), ['First contact', 'Most raided coast', 'Longest silence', 'Most craft copied', 'Most faiths split', 'Strongest landing', 'Faced the sea longest']);
  for (const r of recs) assert.ok(r.text.length > 10 && !r.text.includes('undefined'), r.text);
  const story = laneStory(arch, '0-2', arch.endMs);
  assert.equal(story.totals[W2].fleets, 32);
  assert.equal(story.totals[W2].broke, story.totals[W2].landed, 'every WROOM 2 landing on the C5 broke through');
  assert.equal(story.bins.length, Math.ceil((arch.endMs - arch.startMs) / arch.lookMs));
  assert.ok(story.moments.some((m) => m.text.startsWith('First contact')));
  assert.ok(story.moments.some((m) => m.text.startsWith('The lane falls silent')));
  for (let i = 1; i < story.moments.length; i++) assert.ok(story.moments[i].ms >= story.moments[i - 1].ms);
});
