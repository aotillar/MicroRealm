// Phase 1 readability fixes (tasks.md 1.5–1.8): names by lineage, varied epithets,
// never-blank actors, and wall-clock times before the last dock.
import test from 'node:test';
import assert from 'node:assert/strict';

import { FACTION_COUNT, FACTION_NONE, EventType, loadBalanceConfig } from '../src/sim/index.js';
import { LocalSimDriver } from '../src/ui/driver.js';
import { TapeRecordType } from '../src/ui/cobs.js';
import { NameLedger } from '../src/chronicler/lineage.js';
import { getFactionName, getActorName } from '../src/chronicler/names.js';
import { buildClockMapper, buildRulerChronicle } from '../src/chronicler/chronicle.js';
import { extractEventsFromPool } from '../src/chronicler/sifter.js';

test('1.5 the name ledger names a reused slot as its occupant at the time', async () => {
  const config = await loadBalanceConfig();
  const driver = await LocalSimDriver.create({ seed: 1047162402, config });
  driver.step(2 * 2880);
  const st = driver.getStateView();
  const ledger = driver.getNameLedger();
  assert.ok(ledger instanceof NameLedger);

  // Find a slot that changed hands, and check both sides of the change.
  let checked = 0;
  for (let f = 0; f < FACTION_COUNT; f++) {
    const list = ledger.slots[f];
    for (let i = 1; i < list.length; i++) {
      if (list[i].nameSeed === list[i - 1].nameSeed) continue;
      const before = getFactionName(ledger.viewAt(st, list[i].fromTick - 1), f);
      const after = getFactionName(ledger.viewAt(st, list[i].fromTick), f);
      assert.notEqual(before, after, `slot ${f} at tick ${list[i].fromTick}`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'seed 1047162402 reuses slots within two days');

  // The view answers everything else from the live state.
  const v = ledger.viewAt(st, 0);
  assert.equal(v.getTick(), st.getTick());
  assert.equal(v.getWorldSeed(), st.getWorldSeed());

  // A world reset clears the ledger.
  driver.reset(7);
  assert.ok(ledger.slots.every((l) => l.length <= 1));
});

test('1.6 living rulers get distinct epithets earned in their own reign', async () => {
  const config = await loadBalanceConfig();
  for (const seed of [1047162402, 1337, 42]) {
    const driver = await LocalSimDriver.create({ seed, config });
    driver.step(3 * 2880);
    const st = driver.getStateView();
    const all = extractEventsFromPool(driver.getEventPool(), 0);
    const { monarchsByFaction } = buildRulerChronicle(st, all, all, st.getWorldSeed(), null);
    const epithets = [...monarchsByFaction.values()].map((m) => m.epithet);
    assert.ok(epithets.length >= 3, `seed ${seed}: living rulers`);
    assert.equal(new Set(epithets).size, epithets.length, `seed ${seed}: ${epithets.join(', ')}`);
  }
});

test('1.7 an actor with no faction slot still gets a name', () => {
  assert.equal(getActorName(null, FACTION_NONE, EventType.LANDMARK_CHANGED_HANDS), 'rebels');
  assert.equal(getActorName(null, FACTION_NONE, EventType.PLAGUE_OUTBREAK), 'the Unclaimed Wilds');
  assert.match(getActorName(null, 0xF0, EventType.FOREIGN_EXPEDITION), /Armada/);
});

test('1.8 clock times carry back across an instant reboot, not across a power cut', () => {
  const S = TapeRecordType.SESSION;
  const nowMs = new Date(2026, 10, 28, 12, 0, 0).getTime();
  const at = (h, m) => Math.floor(new Date(2026, 10, 28, h, m, 0).getTime() / 1000);
  const tape = [
    { type: S, tick: 0, flags: 0, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 1 },
    // overnight, then docked: the USB open resets the board (reason 11) and the PC sets the clock
    { type: S, tick: 800, flags: 0x02, reasonBoot: 11, unixEpochSec: 0, sessionIndex: 2 },
    { type: S, tick: 800, flags: 0x01, reasonBoot: 11, unixEpochSec: at(8, 0), sessionIndex: 3 },
    // unplugged for an unknown time (power-on reset)
    { type: S, tick: 900, flags: 0x02, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 4 },
  ];
  const m = buildClockMapper(tape, 1000, nowMs, 30);
  // Run 1 ended in an instant reset at tick 800 = 08:00, so tick 680 is an hour earlier.
  assert.equal(m.formatTickTime(680), '~07:00 (today)');
  // Run 2 holds the clock record itself.
  assert.equal(m.formatTickTime(860), '08:30 (today)');
  // Run 3 is timed from "now" at the current tick.
  assert.equal(m.formatTickTime(980), '11:50 (today)');
  // A run that ends in a power cut and holds no clock record can't be timed.
  const cut = buildClockMapper(
    [
      { type: S, tick: 0, flags: 0, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 1 },
      { type: S, tick: 500, flags: 0x02, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 2 },
    ],
    600,
    nowMs,
    30
  );
  assert.match(cut.formatTickTime(100), /^Waking #1 /);
  assert.equal(cut.formatTickTime(550), '11:35 (today)');
});

test('2.14 a Genesis catch-up takes no wall time on the clock', () => {
  const S = TapeRecordType.SESSION;
  const nowMs = new Date(2026, 10, 28, 12, 0, 0).getTime();
  // A fresh island boots at tick 0, meets an older one at tick 20 and catches up 3,000 ticks
  // in a few minutes, then lives 100 more ticks (50 min) until now.
  const tape = [{ type: S, tick: 0, flags: 0, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 1 }];
  const catchUps = [{ tick: 20, ticks: 3000 }];
  const m = buildClockMapper(tape, 3120, nowMs, 30, catchUps);
  assert.equal(m.formatTickTime(3120), '12:00 (today)');
  assert.equal(m.formatTickTime(3020), '11:10 (today)', 'the first tick after the catch-up');
  assert.equal(m.formatTickTime(1500), '11:10 (today)', 'a tick inside the catch-up reads as the moment it ran');
  assert.equal(m.formatTickTime(20), '11:10 (today)');
  assert.equal(m.formatTickTime(0), '11:00 (today)', 'boot, 20 ticks before the meeting');
  // Without the catch-up every tick counts 30 s, and the boot lands a day early.
  assert.equal(buildClockMapper(tape, 3120, nowMs, 30).formatTickTime(0), '10:00 (yesterday)');
  // Waking labels (no clock in the run) skip the catch-up too.
  const cut = [
    { type: S, tick: 0, flags: 0, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 1 },
    { type: S, tick: 4000, flags: 0x02, reasonBoot: 1, unixEpochSec: 0, sessionIndex: 2 },
  ];
  assert.equal(buildClockMapper(cut, 4100, nowMs, 30, catchUps).formatTickTime(3120), 'Waking #1 +1h00m', '20 ticks before the catch-up, 100 after');
});
