// Phase 0 of the plan of 2026-12-07: what read wrong in the Gazette on the boards' worlds.
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadBalanceConfig } from '../src/sim/index.js';
import { buildWorldHistory } from '../src/ui/history.js';
import { getCauseTagProse, getRelicName, getLandmarkName } from '../src/chronicler/names.js';
import { buildClockMapper } from '../src/chronicler/chronicle.js';
import { TapeRecordType } from '../src/ui/cobs.js';

const config = await loadBalanceConfig();
// A few worlds over four days give leads, sampled map diffs, briefs of every kind and relics.
const worlds = [];
for (const seed of [2654435761, 1357758670, 42]) {
  worlds.push(await buildWorldHistory({ config, seed, boardId: 0x54430001, records: [], targetTick: 4 * 2880 }));
}
const editions = worlds.flatMap((h) => h.editions.map((e) => e.gazette));
const causes = Array.from({ length: 16 }, (_, t) => getCauseTagProse(t));
const count = (text, part) => text.split(part).length - 1;

test('0.1 a lead says its cause once', () => {
  let leads = 0;
  for (const g of editions) {
    if (!g.leadStory) continue;
    leads++;
    for (const c of causes) assert.ok(count(g.leadStory, c) <= 1, `"${c}" twice in: ${g.leadStory}`);
  }
  assert.ok(leads >= 6, `only ${leads} leads`);
});

test('0.2 a map diff that names only some of the provinces says so', () => {
  let sampled = 0;
  for (const g of editions) {
    const d = g.mapDiffSummary;
    if (d.flippedCount > 3) {
      sampled++;
      assert.match(d.summaryLine, /changed hands, among them /);
    } else if (d.flippedCount > 0) {
      assert.match(d.summaryLine, /changed hands: /);
    }
  }
  assert.ok(sampled >= 1, 'no edition with more than 3 provinces changed');
});

test('0.4 no two relics or landmarks share a name', () => {
  for (const g of editions) {
    const names = g.relicsAndLandmarks.map((r) => r.name);
    assert.equal(new Set(names).size, names.length, names.join(' | '));
  }
  // The same seed twice gets two names, and the same order of names always comes out the same.
  const taken = new Set();
  const a = getRelicName(12345, taken), b = getRelicName(12345, taken);
  assert.notEqual(a, b);
  assert.equal(a, getRelicName(12345));
  const again = new Set();
  assert.deepEqual([getRelicName(12345, again), getRelicName(12345, again)], [a, b]);
  const lt = new Set();
  assert.notEqual(getLandmarkName(7, 3, 99, lt), getLandmarkName(7, 3, 99, lt));
});

test('0.5 a time more than a week old names its date, not only its weekday', () => {
  const S = TapeRecordType.SESSION;
  const nowMs = new Date(2026, 11, 7, 12, 0, 0).getTime();
  const tape = [{ type: S, tick: 0, flags: 0, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 1 }];
  const end = 9 * 2880; // tick 0 is nine days before now: Sat 28 Nov, 12:00
  const m = buildClockMapper(tape, end, nowMs, 30);
  const old = m.formatTickTime(0);
  assert.match(old, /28/, old);
  const recent = m.formatTickTime(end - 3 * 2880); // three days ago: the weekday is enough
  assert.doesNotMatch(recent, /\(.*\d.*\)/, recent);
  assert.equal(m.formatTickTime(end), '12:00 (today)');
});

test('0.6 briefs open with what happened, not a stock frame', () => {
  let briefs = 0;
  for (const g of editions) {
    for (const b of g.regionalBriefs) {
      if (!b.event) continue; // synthetic surveys of a quiet province
      briefs++;
      assert.doesNotMatch(b.text, /^(Provincial Wire|From .*: Reports confirm|.* Chroniclers log|.*\(.*\): .* acted amid)/, b.text);
    }
  }
  assert.ok(briefs >= 6, `only ${briefs} briefs`);
});
