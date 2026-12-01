// Tiny Civilizations — a week of Gazettes from three neighbouring islands (tasks.md 2.13 preview).
//
// Runs three boards side by side the way the 1.16 flash will start them: the first island
// boots, the other two boot five minutes later and catch up to it (Genesis). Each board's
// tape is then replayed through the dashboard's history builder, exactly as a pulled tape
// would be, and every morning edition is written out as JSON.
//
//   node scripts/soak/week_preview.mjs [--days 7] [--seed N] [--out worlds/week_preview.json]
import { writeFileSync } from 'node:fs';
import { loadBalanceConfig } from '../../src/sim/index.js';
import { TapeRecordType } from '../../src/ui/cobs.js';
import { buildWorldHistory } from '../../src/ui/history.js';
import { makeBoard, boardIteration } from '../../tests/sea_lane_scenario.js';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const days = Number(opt('--days', 7));
const base = Number(opt('--seed', 0x16a2b3c4)) >>> 0;
const out = opt('--out', 'worlds/week_preview.json');
const config = await loadBalanceConfig();

const LATE = 10; // the second and third islands boot 10 ticks (5 min) after the first
const start = new Date(2026, 11, 1, 21, 0, 0).getTime(); // flashed one evening
const specs = [
  { label: 'C5', seed: base, boardId: 0xa3cd0e20, boot: 0 },
  { label: 'WROOM 2', seed: (base ^ 0x9e3779b9) >>> 0, boardId: 0xd8cddd3c, boot: LATE },
  { label: 'WROOM 3', seed: (base ^ 0x7f4a7c15) >>> 0, boardId: 0xd8ccd604, boot: LATE },
];
// (Keep makeBoard's own object: its radio sends through `b.peer`, so a copy would never be heard.)
const boards = specs.map((s) => Object.assign(makeBoard(config, s.seed, s.boardId), { spec: s }));
const live = [];
// Every board hears every other that is powered: a fan-out radio.
const relink = () => {
  for (const b of boards) b.peer = live.includes(b) ? { radio: { push: (bytes) => { for (const o of live) if (o !== b) o.radio.push(bytes); } } } : null;
};
const iterations = days * 2880 + LATE;
for (let i = 0; i < iterations; i++) {
  for (const b of boards) {
    if (b.spec.boot === i) {
      // The boot's SESSION record carries the clock (a board flashed fresh learns it from the base).
      b.tape.push({ type: TapeRecordType.SESSION, tick: 0, flags: 0, reasonBoot: 1, unixEpochSec: Math.floor((start + i * 30000) / 1000), sessionIndex: 1 });
      live.push(b);
      relink();
    }
  }
  for (const b of live) boardIteration(b);
}
const nowMs = start + iterations * 30000;
const labels = Object.fromEntries(specs.map((s) => [s.boardId.toString(16).padStart(8, '0'), s.label]));

const islands = [];
for (const b of boards) {
  const h = await buildWorldHistory({
    config, seed: b.seed, boardId: b.boardId, records: b.tape, targetTick: b.engine.state.getTick(), nowEpochMs: nowMs, islandLabels: labels,
  });
  const ok = h.state.computeCrc32() >>> 0 === b.engine.state.computeCrc32() >>> 0;
  if (!ok) throw new Error(`${b.spec.label}: the replay does not match the live world`);
  islands.push({
    label: b.spec.label,
    boardId: b.boardId.toString(16).padStart(8, '0'),
    seed: b.seed,
    tick: h.tick,
    catchUps: h.catchUps,
    realms: h.realms.length,
    wars: h.wars.length,
    editions: h.editions.map(({ tick, gazette: g }) => ({
      edition: g.editionNumber,
      at: nowMs - (h.tick - tick) * 30000, // printed at this wall time (catch-ups all ran before the first issue)
      day: g.dayNumber,
      dateline: g.clockSummary.datelineTime,
      era: g.eraName,
      season: g.seasonName,
      headline: g.headline,
      subhead: g.subhead,
      leadTime: g.leadTimeLabel,
      lead: g.leadStory,
      chain: (g.leadChain ?? []).map((c) => ({ time: c.timeLabel, type: c.typeName, who: `${c.actorA}${c.actorB ? ` vs ${c.actorB}` : ''}${c.regionName ? ` at ${c.regionName}` : ''}`, cause: c.causeName })),
      storylines: (g.ongoingStorylines ?? []).map((s) => s.text),
      why: (g.whyCards ?? []).map((c) => ({ title: c.title, time: c.timeLabel, lines: c.lines })),
      abroad: {
        islands: (g.newsFromAbroad?.islands ?? []).map((i) => i.summary),
        items: (g.newsFromAbroad?.items ?? []).slice(-8).map((i) => ({ time: i.timeLabel, text: i.text })),
      },
      briefs: g.regionalBriefs.map((x) => ({ time: x.timeLabel, text: x.text })),
      map: g.mapDiffSummary.summaryLine,
      power: g.powerRankings.slice(0, 6).map((p) => ({ name: p.name, ruler: p.monarchFull, regions: p.regions, renown: p.renown, hegemon: !!p.isHegemon })),
      obituaries: (g.obituaries ?? []).map((o) => o.text),
      questions: g.odds?.questions ?? [],
    })),
  });
  console.log(`${b.spec.label}: tick ${h.tick}, ${h.editions.length} editions, ${h.realms.length} realms, ${h.wars.length} wars, catch-ups ${JSON.stringify(h.catchUps)} (replay matches)`);
}
writeFileSync(out, JSON.stringify({ start, now: nowMs, days, islands }, null, 1));
console.log(`wrote ${out}`);
