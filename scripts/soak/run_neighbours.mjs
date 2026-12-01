// Tiny Civilizations — islands that live side by side (tasks.md 1.13).
//
// Three boards in range of each other for a day and a night, then one leaves for
// 10 hours and comes back, the way the base-station run of 2026-11-28/29 went. Counts
// what contact did to each island: big events, schisms, plagues, expeditions, and how
// many provinces the foreign ships touched.
//
//   node scripts/soak/run_neighbours.mjs [--sets N]
import { loadBalanceConfig, EventType, CauseTag } from '../../src/sim/index.js';
const FOREIGN = CauseTag.FOREIGN_CONTACT;
import { makeBoard, boardIteration } from '../../tests/sea_lane_scenario.js';

const args = process.argv.slice(2);
const sets = Number(args[args.indexOf('--sets') + 1] || 5) || 5;
const config = await loadBalanceConfig();
const TICKS_PER_DAY = 2880;

let fewestLandings = Infinity;
const totals = { days: 0, big: 0, schism: 0, bigSchism: 0, bigForeign: 0, plague: 0, expedition: 0, reunion: 0, shores: 0, boards: 0 };
for (let s = 0; s < sets; s++) {
  const boards = [0, 1, 2].map((i) => makeBoard(config, (0x1000 + s * 977 + i * 131) >>> 0, (0xa0000000 + s * 16 + i) >>> 0));
  // Every board hears every other: a fan-out radio.
  const link = (on) => {
    for (const b of boards) b.peer = on.includes(b) ? { radio: { push: (bytes) => { for (const o of on) if (o !== b) o.radio.push(bytes); } } } : null;
  };
  const seen = boards.map(() => ({ written: 0, shores: new Set(), landed: 0 }));
  const count = (b, i) => {
    const ev = b.engine.events;
    const cap = ev.rollingCapacity;
    const n = Math.min(ev.totalWritten - seen[i].written, cap);
    for (let k = 0; k < n; k++) {
      const slot = (ev.rollingHead - n + k + cap) % cap;
      const t = ev.getRollingEventType(slot);
      const sal = ev.getRollingEventSalience(slot);
      if (sal >= 9) totals.big++;
      if (t === EventType.RELIGIOUS_SCHISM) { totals.schism++; if (sal >= 9) totals.bigSchism++; }
      if (sal >= 9 && ev.getRollingEventCause(slot) === FOREIGN) totals.bigForeign++;
      if (t === EventType.PLAGUE_OUTBREAK) totals.plague++;
      if (t === EventType.FOREIGN_EXPEDITION) { totals.expedition++; seen[i].landed++; seen[i].shores.add(ev.getRollingEventRegionId(slot)); }
      if (t === EventType.REUNION) totals.reunion++;
    }
    seen[i].written = ev.totalWritten;
  };
  const run = (n, live) => {
    for (let t = 0; t < n; t++) for (let i = 0; i < boards.length; i++) {
      if (!live.includes(boards[i])) continue;
      boardIteration(boards[i]);
      count(boards[i], i);
    }
  };
  link(boards);
  run(TICKS_PER_DAY, boards); // a day and a night together
  link([boards[0], boards[1]]); // board 2 goes out for 10 hours, powered
  run(1200, boards);
  link(boards); // and comes home
  run(1440, boards);
  totals.days += (3 * (TICKS_PER_DAY + 1200 + 1440)) / TICKS_PER_DAY;
  totals.boards += 3;
  for (const x of seen) { totals.shores += x.shores.size; fewestLandings = Math.min(fewestLandings, x.landed); }
}
const d = totals.days;
console.log(`=== ${sets} sets of 3 neighbouring islands, ${(d / (3 * sets)).toFixed(1)} days each ===`);
console.log(`big events / island-day:   ${(totals.big / d).toFixed(1)}`);
console.log(`schisms / island-day:      ${(totals.schism / d).toFixed(1)}, of them big news ${(totals.bigSchism / d).toFixed(1)} (${((totals.bigSchism / totals.big) * 100).toFixed(1)}% of big events)`);
console.log(`foreign big events:        ${(totals.bigForeign / d).toFixed(1)} / island-day (${((totals.bigForeign / totals.big) * 100).toFixed(1)}% of big events)`);
console.log(`foreign plagues / day:     ${(totals.plague / d).toFixed(1)}`);
console.log(`expeditions / island-day:  ${(totals.expedition / d).toFixed(1)}`);
console.log(`reunions:                  ${totals.reunion}`);
console.log(`provinces landed on / island: ${(totals.shores / totals.boards).toFixed(1)}`);
console.log(`fewest landings on any island: ${fewestLandings} (1.15: 0 meant its neighbours sent their expeditions elsewhere)`);
