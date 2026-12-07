// Phase 1 of the plan of 2026-12-07 (history.md): the overview reads a realm, a province and
// the Gazette at any moment of the rebuilt history.
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadBalanceConfig, SimEngine, FactionAliveFlags, FACTION_COUNT, REGION_COUNT, EventType } from '../src/sim/index.js';
import { buildWorldHistory, realmStatsOf, renderPowerSvg, renderWarsSvg, packWarRows } from '../src/ui/history.js';
import { TapeReplay } from '../src/ui/tape_file.js';
import { provinceChurn } from '../src/chronicler/long_view.js';
import { frameIndexAt, editionIndexAt, frameRealmKey, provinceFacts, realmTrend } from '../src/ui/overview.js';

const config = await loadBalanceConfig();
const SEED = 2654435761;
const BOARD = 0x54430001;
const h = await buildWorldHistory({ config, seed: SEED, boardId: BOARD, records: [], targetTick: 3 * 2880 });
const last = h.frames.length - 1;

function aliveKeys(st) {
  const keys = [];
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) keys.push(`${f}:${st.getFactionNameSeed(f)}`);
  }
  return keys.sort();
}

test('1.2 every frame carries each living realm\'s numbers; the last frame\'s are the final state\'s', () => {
  for (const fr of h.frames) assert.ok(fr.realmStats && typeof fr.realmStats === 'object');
  const st = h.state;
  assert.deepEqual(Object.keys(h.frames[last].realmStats).sort(), aliveKeys(st));
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
    assert.deepEqual(h.frames[last].realmStats[`${f}:${st.getFactionNameSeed(f)}`], realmStatsOf(st, f));
  }
});

test('1.2 a realm\'s numbers at an hour in the middle match a replay stopped at that hour', () => {
  const fi = Math.floor(last / 2);
  const engine = new SimEngine(config);
  engine.init(SEED >>> 0, BOARD >>> 0);
  const replay = new TapeReplay(engine, []);
  while (replay.tick < h.frames[fi].tick) replay.advanceOne();
  const st = engine.state;
  const keys = aliveKeys(st);
  assert.ok(keys.length >= 2);
  assert.deepEqual(Object.keys(h.frames[fi].realmStats).sort(), keys);
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
    assert.deepEqual(h.frames[fi].realmStats[`${f}:${st.getFactionNameSeed(f)}`], realmStatsOf(st, f));
  }
});

test('1.2 the moment finds its frame and its morning paper', () => {
  assert.equal(frameIndexAt(h.frames, 0), 0);
  assert.equal(frameIndexAt(h.frames, h.tick + 999), last);
  for (const i of [1, Math.floor(last / 3), last]) {
    assert.equal(frameIndexAt(h.frames, h.frames[i].tick), i);
    if (i > 0) assert.equal(frameIndexAt(h.frames, h.frames[i].tick - 1), i - 1);
  }
  assert.ok(h.editions.length >= 2);
  assert.equal(editionIndexAt(h.editions, h.editions[0].tick - 1), -1, 'no paper before the first morning');
  assert.equal(editionIndexAt(h.editions, h.editions[0].tick), 0);
  assert.equal(editionIndexAt(h.editions, h.editions[1].tick - 1), 0);
  assert.equal(editionIndexAt(h.editions, h.tick), h.editions.length - 1);
});

test('1.2 a province\'s bubble: owner, held since, times changed hands, last capture', () => {
  const churn = provinceChurn(h);
  let held = 0;
  for (let r = 0; r < REGION_COUNT; r++) {
    for (const fi of [Math.floor(last / 2), last]) {
      const p = provinceFacts(h, r, fi);
      const fr = h.frames;
      assert.equal(p.owner, fr[fi].owners[r]);
      assert.equal(p.key, frameRealmKey(fr[fi], p.owner));
      if (fi === last) assert.equal(p.changes, churn[r], 'counts as the Long View does');
      if (p.heldSince !== null) {
        held++;
        const j = frameIndexAt(fr, p.heldSince);
        for (let k = j; k <= fi; k++) assert.equal(frameRealmKey(fr[k], fr[k].owners[r]), p.key);
        assert.notEqual(frameRealmKey(fr[j - 1], fr[j - 1].owners[r]), p.key);
      } else {
        for (let k = 0; k <= fi; k++) assert.equal(frameRealmKey(fr[k], fr[k].owners[r]), p.key);
      }
      if (p.lastCapture) {
        assert.equal(p.lastCapture.regionId, r);
        assert.ok(p.lastCapture.tick <= fr[fi].tick);
        assert.ok([EventType.PROVINCE_CAPTURED, EventType.CAPITAL_SACKED].includes(p.lastCapture.eventType));
      }
    }
  }
  assert.ok(held > 0, 'some province changed hands in three days');
});

test('1.2 a realm rises or falls against the day before', () => {
  for (const key of Object.keys(h.frames[last].realmStats)) {
    const tr = realmTrend(h, key, last);
    assert.equal(tr.n, h.power[last].prov[key] ?? 0);
    const before = h.power[frameIndexAt(h.frames, h.tick - 2880)].prov[key] ?? 0;
    assert.equal(tr.before, before);
    assert.equal(tr.dir, tr.n > before ? 'rising' : tr.n < before ? 'falling' : 'steady');
  }
  assert.equal(realmTrend(h, Object.keys(h.frames[0].realmStats)[0], 0).dir, null, 'no day before on the first day');
});

test('1.2 the island chart lights the open realm and fades the rest', () => {
  const key = h.realms[0].key;
  const plain = renderPowerSvg(h);
  const lit = renderPowerSvg(h, { highlightKey: key });
  assert.ok(!plain.includes(', 0.18)'));
  assert.ok(lit.includes(', 0.18)'), 'other realms faded');
  assert.equal((lit.match(/, 0\.85\)/g) ?? []).length, 1, 'only the open realm at full colour');
});

test('1.3 the full-width war chart seats wars that never overlap on a shared row', () => {
  assert.ok(h.wars.length >= 4);
  const { rows, count } = packWarRows(h.wars, h.tick);
  assert.equal(rows.length, h.wars.length);
  assert.ok(count < h.wars.length, `${count} rows for ${h.wars.length} wars`);
  for (let i = 0; i < h.wars.length; i++) {
    for (let j = i + 1; j < h.wars.length; j++) {
      if (rows[i] !== rows[j]) continue;
      const [a, b] = h.wars[i].start <= h.wars[j].start ? [h.wars[i], h.wars[j]] : [h.wars[j], h.wars[i]];
      assert.ok((a.end ?? h.tick) <= b.start, `wars ${i} and ${j} overlap on row ${rows[i]}`);
    }
  }
  const svg = renderWarsSvg(h, { packed: true, width: 1600 });
  assert.equal((svg.match(/<g opacity=/g) ?? []).length, h.wars.length, 'every war drawn');
});
