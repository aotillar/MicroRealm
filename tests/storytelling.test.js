// tasks.md Phase 0, 0.6: the new storytelling, read from the three islands of the 2026-12-07 base pull
// (kept as scripts/soak/archipelago_*.json): the decision tally in the mechanics probe, every realm's
// saga (src/chronicler/saga.js) and the tree of realms (src/ui/realm_tree.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadBalanceConfig } from '../src/sim/index.js';
import { readTapeFile } from '../src/ui/tape_file.js';
import { buildWorldHistory, renderWarsSvg } from '../src/ui/history.js';
import { buildLineage } from '../src/chronicler/lineage_tree.js';
import { buildClockMapper } from '../src/chronicler/chronicle.js';
import { buildSaga, buildAllSagas, splitRulerName } from '../src/chronicler/saga.js';
import { layoutRealmTree, renderRealmTreeSvg, renderRealmTreeKey, budKind, TREE_LEFT, TREE_RIGHT } from '../src/ui/realm_tree.js';
import { buildArchipelago, fmtMs } from '../src/chronicler/sea_lanes.js';

const config = await loadBalanceConfig();
const FILES = ['archipelago_c5', 'archipelago_wroom3', 'archipelago_wroom2'];
const tapes = FILES.map((f) => readTapeFile(JSON.parse(readFileSync(new URL(`../scripts/soak/${f}.json`, import.meta.url), 'utf8'))));

async function build(tape) {
  const nowMs = tape.epochSec * 1000;
  const history = await buildWorldHistory({ config, seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, nowEpochMs: nowMs });
  const lineage = buildLineage({ ledger: history.ledger, events: history.events, stateView: history.state });
  const clock = buildClockMapper(tape.records, history.tick, nowMs, 30, history.catchUps);
  const fmt = (t) => clock.formatTickTime(t);
  return { tape, nowMs, history, lineage, fmt };
}
const worlds = [];
for (const tape of tapes) worlds.push(await build(tape));
for (const w of worlds) Object.assign(w, buildAllSagas({ history: w.history, lineage: w.lineage, fmtTick: w.fmt }), { tree: layoutRealmTree(w.history, w.lineage) });

const BROKEN = /undefined|NaN|null|\[object|\s,|\s\.(?!\.)|\.\./;

test('0.6 the probe tallies every action each slot drew, and the tally reads a window of it', () => {
  for (const { history } of worlds) {
    const probe = history.probe;
    const total = probe.decisions.reduce((n, d) => n + d.length, 0);
    assert.ok(total > 10000, `decisions logged: ${total}`);
    for (let slot = 0; slot < probe.decisions.length; slot++) {
      const log = probe.decisions[slot];
      for (let i = 1; i < log.length; i++) assert.ok(log[i] >= log[i - 1], 'oldest first');
      const all = probe.decisionTally(slot, 0, history.tick + 1);
      assert.equal(all.reduce((a, b) => a + b, 0), log.length);
      // A window is exactly the entries whose tick falls inside it.
      const from = Math.floor(history.tick / 3), to = Math.floor((2 * history.tick) / 3);
      const expect = new Array(6).fill(0);
      for (const x of log) { const t = Math.floor(x / 8); if (t >= from && t < to) expect[x & 7]++; }
      assert.deepEqual(probe.decisionTally(slot, from, to), expect);
    }
  }
});

test('0.6 every realm has a saga: its rulers whole, its chapters end to end, no broken text', () => {
  let realms = 0, chapters = 0;
  for (const { history, lineage, sagas } of worlds) {
    for (const r of lineage.realms.values()) {
      const s = sagas.get(r.key);
      assert.ok(s, `saga for ${r.name}`);
      realms++;
      assert.equal(s.rulers.length, r.rulers.length, `${r.name}: The Line has every ruler`);
      s.rulers.forEach((ru, i) => {
        assert.equal(ru.fromTick, r.rulers[i].fromTick);
        assert.ok(ru.epithet && ru.epithet.startsWith('the '), `${ru.name}: epithet "${ru.epithet}"`);
      });
      assert.ok(s.chapters.length >= 1);
      assert.equal(s.chapters[0].fromTick, r.bornTick, `${r.name}: the first chapter starts at its birth`);
      for (let i = 1; i < s.chapters.length; i++) assert.equal(s.chapters[i].fromTick, s.chapters[i - 1].toTick, `${r.name}: chapter ${i + 1} picks up where ${i} ended`);
      const last = s.chapters[s.chapters.length - 1];
      assert.equal(last.toTick, r.diedTick ?? history.tick, `${r.name}: the last chapter runs to its fall or now`);
      for (const c of s.chapters) {
        chapters++;
        assert.ok(c.text.length > 40, `${r.name} ${c.n}: text`);
        for (const txt of [c.title, c.sub, c.text]) assert.doesNotMatch(txt, BROKEN, `${r.name} ${c.n}: "${txt}"`);
      }
      assert.doesNotMatch(s.portrait, BROKEN, `${r.name}: portrait`);
      if (r.diedTick !== null) assert.match(last.text, / fell /, `${r.name}: its fall is told`);
      else assert.match(last.text, /Today /,`${r.name}: its present is told`);
      // The house is the realm's (the title names it as its rulers do).
      const house = splitRulerName(r.rulers[0].name).house;
      if (house) assert.equal(s.title, `The Saga of House ${house}`);
    }
  }
  assert.ok(realms >= 25 && chapters >= 100, `${realms} realms, ${chapters} chapters`);
});

test('0.6 a saga is the same every time it is told (seed + tape), and marks chapters since the last visit', async () => {
  const again = await build(tapes[0]);
  const w = worlds[0];
  for (const r of w.lineage.realms.values()) {
    const a = w.sagas.get(r.key);
    const b = buildSaga({ history: again.history, lineage: again.lineage, key: r.key, fmtTick: again.fmt });
    assert.deepEqual(b, a, `${r.name}: same saga from a second replay`);
  }
  const since = Math.floor(w.history.tick * 0.8);
  for (const r of w.lineage.realms.values()) {
    const s = buildSaga({ history: w.history, lineage: w.lineage, key: r.key, fmtTick: w.fmt, sinceTick: since });
    for (const c of s.chapters) assert.equal(c.isNew, c.toTick > since);
    const none = buildSaga({ history: w.history, lineage: w.lineage, key: r.key, fmtTick: w.fmt });
    assert.ok(none.chapters.every((c) => !c.isNew), 'no last visit: nothing new');
  }
});

test('0.6 the tree: a row per realm, offshoots under their parent, each band the provinces it held', () => {
  for (const { history, lineage, tree } of worlds) {
    assert.equal(tree.rows.length, lineage.realms.size);
    const idx = new Map(tree.rows.map((r, i) => [r.key, i]));
    for (const row of tree.rows) {
      const r = lineage.realms.get(row.key);
      assert.equal(row.kind, budKind(r.bornHow));
      if (row.parentKey) {
        assert.ok(idx.get(row.parentKey) < idx.get(row.key), `${row.name} comes after its parent`);
        assert.equal(row.depth, tree.rows[idx.get(row.parentKey)].depth + 1);
      } else assert.equal(row.depth, 0);
      assert.equal(row.rulers.length, r.rulers.length, `${row.name}: a tick per ruler`);
      for (const p of row.series) {
        assert.ok(p.tick >= row.bornTick && (row.diedTick === null || p.tick <= row.diedTick), `${row.name}: band within its life`);
        assert.equal(p.n, history.power.find((x) => x.tick === p.tick).prov[row.key] ?? 0);
      }
      assert.equal(row.peak, Math.max(0, ...history.power.map((p) => p.prov[row.key] ?? 0)));
    }
    assert.equal(tree.maxN, Math.max(1, ...tree.rows.map((r) => r.peak)));
    // Founders in the order they were born.
    const founders = tree.rows.filter((r) => !r.parentKey);
    for (let i = 1; i < founders.length; i++) assert.ok(founders[i].bornTick >= founders[i - 1].bornTick);
  }
});

test('0.6 the tree draws a clickable branch per realm, a fall per fallen realm, and moves its line on the axis', () => {
  const { tree, epithets, fmt, history } = worlds[0];
  const svg = renderRealmTreeSvg(tree, { markTick: Math.floor(history.tick / 2), epithets, fmtTick: fmt, width: 1600 });
  for (const row of tree.rows) assert.ok(svg.includes(`class="rt-band" data-rt-key="${row.key}"`), `${row.name}: a branch`);
  assert.equal((svg.match(/>✗</g) ?? []).length, tree.rows.filter((r) => r.diedTick !== null).length);
  assert.match(svg, new RegExp(`data-v0="0" data-v1="${history.tick}" data-x0="${TREE_LEFT}" data-x1="${1600 - TREE_RIGHT}"`));
  assert.match(svg, /class="rt-fade"[^>]*\/>/);
  assert.doesNotMatch(svg, /visibility="hidden"/, 'faded after a moment in the middle');
  assert.match(renderRealmTreeSvg(tree, { width: 1600 }), /class="rt-fade"[^>]*visibility="hidden"/, 'nothing faded at now');
  // A ruler's tick names the ruler and the epithet the saga gave them.
  const row = tree.rows.find((r) => r.rulers.length > 2);
  const ru = row.rulers[1];
  assert.ok(svg.includes(`${ru.name}, ${epithets.get(`${row.key}:${ru.gen}`)}`));
  assert.match(renderRealmTreeKey({ maxN: tree.maxN }), new RegExp(`full thickness ${tree.maxN}`));
  // The Wars chart under it shares its margins, so its days line up with the tree's.
  const wars = renderWarsSvg(history, { width: 1600, packed: true, padLeft: TREE_LEFT, padRight: TREE_RIGHT });
  assert.match(wars, new RegExp(`<line x1="${TREE_LEFT}.0" x2="${TREE_LEFT}.0"`));
});

test('0.6 the archipelago trees share one clock: every island drawn on the same wall-clock axis', () => {
  const arch = buildArchipelago(worlds.map((w) => ({ boardId: w.tape.boardId, records: w.tape.records, history: w.history, lineage: w.lineage, nowMs: w.nowMs })));
  const maxN = Math.max(...worlds.map((w) => w.tree.maxN));
  for (const isl of arch.islands) {
    const w = worlds.find((x) => x.history === isl.h);
    const axis = { from: arch.startMs, to: arch.endMs, of: (t) => isl.clock.msAt(t), ticks: [] };
    const svg = renderRealmTreeSvg(w.tree, { axis, maxN, fmtTick: (t) => fmtMs(isl.clock.msAt(t)), width: 1600, title: isl.name });
    assert.match(svg, new RegExp(`data-v0="${arch.startMs}" data-v1="${arch.endMs}"`));
    assert.ok(svg.includes(`>${isl.name}</text>`));
  }
});
