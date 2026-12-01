#!/usr/bin/env node
// Tiny Civilizations — chronicle tape report.
//
// Reads a dump from scripts/soak/tape_dump.py, then:
//   1. lists tape records, sessions (boots, Long Nights, clock sets) and duplicates
//   2. replays world_seed + tape inputs in live order in the JS engine and
//      compares every event and the final WorldState CRC with the board
//   3. prints a Gazette for the replayed world, stamped with wall-clock times
//      from an optional burn-in log (tick -> PC timestamp)
//
// Usage:
//   node scripts/soak/tape_report.mjs <dump.json> [--burnin <log.jsonl>]
//
// Inputs replayed: NOISE, ENV, PACKET (into the board's sea-lanes node, TX muted,
// Genesis catch-up in 50-tick chunks) and LONG_NIGHT events (engine.applyLongNight),
// in tape order, the same as firmware boot recovery (schemas.md §5.4, TapeReplay).

import { readFileSync } from 'node:fs';
import { NameLedger } from '../../src/chronicler/lineage.js';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const sim = await imp('src/sim/index.js');
const { parseTapeChunkPayload, TapeRecordType: T } = await imp('src/ui/cobs.js');
const gz = await imp('src/chronicler/gazette.js');
const { TapeReplay } = await imp('src/ui/tape_file.js');
const { computeMapDiff } = await imp('src/map/voronoi.js');
const { peerSlotsFromNode } = await imp('src/chronicler/abroad.js');
const { MechanicsProbe } = await imp('src/chronicler/probe.js');
// Your own names for other islands (islands.json at the repo root, optional).
let islandLabels = null;
try { islandLabels = JSON.parse(readFileSync(path.join(root, 'islands.json'), 'utf8')); } catch { /* none */ }
const names = await imp('src/chronicler/names.js');

const args = process.argv.slice(2);
const dumpPath = args.find((a) => !a.startsWith('--'));
const burninIdx = args.indexOf('--burnin');
const burninPath = burninIdx >= 0 ? args[burninIdx + 1] : null;
if (!dumpPath) {
  console.error('usage: node scripts/soak/tape_report.mjs <dump.json> [--burnin log]');
  process.exit(2);
}

const hex = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));
const dump = JSON.parse(readFileSync(dumpPath, 'utf8'));
const records = [];
for (const c of dump.tape_chunks_hex) {
  const parsed = parseTapeChunkPayload(hex(c));
  if (parsed) records.push(...parsed.records);
}
if (dump.chunk_gaps) {
  console.log(`!! ${dump.chunk_gaps} tape chunk(s) lost in transfer: the replay below is incomplete; dump again.`);
}
const ws = new sim.WorldStateView(hex(dump.world_state_hex).buffer);
const seed = ws.getWorldSeed();
const boardId = ws.getBoardId();
const boardTick = ws.getTick();

// ---- 1. tape inventory ---------------------------------------------------
const typeName = Object.fromEntries(Object.entries(T).map(([k, v]) => [v, k]));
const counts = {};
for (const r of records) counts[typeName[r.type]] = (counts[typeName[r.type]] ?? 0) + 1;
const ticks = records.map((r) => r.tick);
console.log(`== Tape: ${records.length} records, ticks ${Math.min(...ticks)}..${Math.max(...ticks)}`);
console.log('   by type:', JSON.stringify(counts));
console.log(`   board snapshot: seed=0x${seed.toString(16).toUpperCase()} board=0x${boardId
  .toString(16)
  .toUpperCase()} tick=${boardTick} longNights=${ws.getLongNightCount()}`);

const sessFlag = (f) =>
  [(f & 1) && 'SET_CLOCK', (f & 2) && 'LONG_NIGHT', f === 0 && 'GENESIS'].filter(Boolean).join('+');
console.log('== Sessions');
let prevSession = 0;
const sessionBreaks = [];
for (const r of records.filter((x) => x.type === T.SESSION)) {
  const wall = r.unixEpochSec ? new Date(r.unixEpochSec * 1000).toLocaleString() : '-';
  const inOrder = prevSession === 0 || r.sessionIndex === prevSession + 1;
  if (!inOrder) sessionBreaks.push(r.tick);
  prevSession = r.sessionIndex;
  console.log(`   #${String(r.sessionIndex).padEnd(3)} tick ${String(r.tick).padStart(5)}  ${sessFlag(r.flags).padEnd(10)} reset_reason=${r.reasonBoot}  clock=${wall}${inOrder ? '' : '  <-- OUT OF ORDER'}`);
}
console.log(sessionBreaks.length
  ? `   session numbers repeat or skip at tick ${sessionBreaks.join(', ')}`
  : '   session numbers count up by one: OK');

const evRecs = records.filter((r) => r.type === T.EVENT).map((r) => r.event);
const sig = (e) => [e.tick, e.eventType, e.salience, e.causeTag, e.actorA, e.actorB, e.regionId, e.eraId, e.magA, e.magB, e.auxRef].join(':');
const seen = new Map();
for (const e of evRecs) seen.set(sig(e), (seen.get(sig(e)) ?? 0) + 1);
const dups = [...seen].filter(([, n]) => n > 1);
console.log(`== Duplicate EVENT records: ${dups.length}`);
for (const [s, n] of dups.slice(0, 10)) console.log(`   x${n} ${s}`);
const inputKey = (r) => `${r.type}:${r.tick}:${r.rfWord ?? ''}:${r.deltaC ?? ''}`;
const inSeen = new Map();
for (const r of records.filter((x) => x.type === T.NOISE || x.type === T.ENV)) {
  inSeen.set(inputKey(r), (inSeen.get(inputKey(r)) ?? 0) + 1);
}
console.log(`== Duplicate input records: ${[...inSeen].filter(([, n]) => n > 1).length}`);
const ln = evRecs.filter((e) => e.eventType === sim.EventType.LONG_NIGHT);
console.log(`== LONG_NIGHT events: ${ln.length}`, ln.map((e) => `tick ${e.tick} (#${e.magA}, reset ${e.magB})`).join(', '));
const fc = evRecs.filter((e) => e.eventType === sim.EventType.FOREIGN_FIRST_CONTACT);
console.log(`== FOREIGN_FIRST_CONTACT events: ${fc.length}`);

// ---- 2. replay ---------------------------------------------------------
const config = await sim.loadBalanceConfig(pathToFileURL(path.join(root, 'balance.json')));
const engine = new sim.SimEngine(config);
const probe = new MechanicsProbe(); // why cards and odds (tasks.md 2.5-2.7); watches only
engine.probe = probe;
engine.init(seed, boardId);
const replayed = [];
const origPush = engine.events.pushEvent.bind(engine.events);
engine.events.pushEvent = (...a) => {
  const [tick, eventType, salience, causeTag, actorA, actorB, regionId, eraId, magA, magB, auxRef] = a;
  if ((salience | 0) >= 2) replayed.push({ tick, eventType, salience: Math.min(15, salience | 0), causeTag, actorA, actorB, regionId, eraId, magA, magB, auxRef });
  return origPush(...a);
};

const ledger = new NameLedger();
ledger.observe(engine.state);
// Owners a day before the board's tick, for the Gazette's 24 h map diff (tasks.md 2.1).
// A catch-up chunk can step past that tick, so keep the first state at or after it.
const diffFromTick = Math.max(0, boardTick - 2880);
let ownersThen = null;
const keepOwners = () => {
  if (ownersThen || engine.state.getTick() < diffFromTick) return;
  ownersThen = Uint8Array.from({ length: sim.REGION_COUNT }, (_, r) => engine.state.getRegionOwnerId(r));
};
keepOwners();
const replay = new TapeReplay(engine, records, { onStep: () => { ledger.observe(engine.state); keepOwners(); } });
replay.advanceTo(boardTick);
const packets = records.filter((r) => r.type === T.PACKET).length;

// auxRef (causal link) is compared separately: it resets on the board at every wake (`history.md` 3.7).
const sigNoAux = (e) => [e.tick, e.eventType, e.salience, e.causeTag, e.actorA, e.actorB, e.regionId, e.eraId, e.magA, e.magB].join(':');
const tapeSigs = evRecs.map(sigNoAux);
const replaySigs = replayed.filter((e) => e.tick <= Math.max(...ticks)).map(sigNoAux);
let match = 0;
while (match < tapeSigs.length && match < replaySigs.length && tapeSigs[match] === replaySigs[match]) match++;
const auxSame = evRecs.filter((e, i) => replayed[i] && e.auxRef === replayed[i].auxRef).length;
const all = match === tapeSigs.length && match === replaySigs.length;
console.log(`== Replay (JS engine, seed + NOISE/ENV/LONG_NIGHT + ${packets} PACKET)`);
if (replay.node.stats.catchUpCount) console.log(`   Genesis catch-up: ${replay.node.stats.catchUpTicksApplied} ticks`);
console.log(`   events: tape ${tapeSigs.length}, replay ${replaySigs.length}, identical ${match}${all ? ' (ALL)' : ''}`);
console.log(`   causal links (auxRef) equal: ${auxSame}/${tapeSigs.length}`);
if (!all) {
  console.log(`   first difference: tape   ${tapeSigs[match] ?? '(end)'}`);
  console.log(`                     replay ${replaySigs[match] ?? '(end)'}`);
}
const crcBoard = ws.computeCrc32() >>> 0;
const crcReplay = engine.state.computeCrc32() >>> 0;
console.log(`   WorldState CRC at tick ${boardTick}: board ${crcBoard.toString(16)}  replay ${crcReplay.toString(16)}  ${crcBoard === crcReplay ? 'MATCH' : 'DIFFER'}`);
if (crcBoard !== crcReplay) {
  const a = ws.bytes, b = engine.state.bytes;
  const diffs = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && i !== 40 && i !== 41 && i !== 42 && i !== 43) diffs.push(i);
  console.log(`   differing bytes (excl. crc): ${diffs.length}  first: ${diffs.slice(0, 12).join(',')}`);
}

// ---- 3. Gazette with wall-clock stamps ----------------------------------
let wallOf = null;
if (burninPath) {
  const pts = [];
  for (const line of readFileSync(burninPath, 'utf8').split('\n')) {
    try {
      const j = JSON.parse(line);
      if (!pts.length || pts[pts.length - 1].tick !== j.tick) pts.push({ tick: j.tick, ts: j.ts });
    } catch { /* skip */ }
  }
  wallOf = (tick) => {
    let best = pts[0];
    for (const p of pts) if (Math.abs(p.tick - tick) < Math.abs(best.tick - tick)) best = p;
    const d = new Date((best.ts + (tick - best.tick) * 30) * 1000);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
}
const g = gz.compileMorningGazette(engine.state, engine.events, {
  tapeRecords: records,
  catchUps: replay.catchUps,
  nameLedger: ledger,
  mapDiff: ownersThen ? computeMapDiff(ownersThen, engine.state) : null,
  slotToBoard: peerSlotsFromNode(replay.node),
  islandLabels,
  probe,
  config,
  // The board's tick is the moment of the dump (from a base pull, the snapshot's time),
  // not the moment this report runs.
  nowEpochMs: (dump.pc_epoch_sec || Math.floor(Date.now() / 1000)) * 1000,
});
console.log('\n== Gazette (replayed world)\n');
console.log(gz.formatGazetteText(g));

console.log('\n== Timeline (salience >= 9)');
for (const e of evRecs.filter((x) => x.salience >= 9)) {
  const when = wallOf ? wallOf(e.tick) : `tick ${e.tick}`;
  // Named as of the event (the slot may hold another realm now); never blank (1.5, 1.7).
  const view = ledger.viewAt(engine.state, e.tick);
  const noActor = e.eventType === sim.EventType.LONG_NIGHT || e.eventType === sim.EventType.ERA_SHIFT || e.eventType === sim.EventType.SEASON_SHIFT;
  const a = noActor ? (e.eventType === sim.EventType.LONG_NIGHT ? `#${e.magA}` : '') : names.getActorName(view, e.actorA, e.eventType);
  const b = e.actorB < 16 ? names.getFactionName(view, e.actorB) : '';
  const where = e.regionId < 48 ? names.getRegionName(seed, e.regionId) : '';
  console.log(`   ${when.padStart(8)}  ${names.getEventTypeName(e.eventType).padEnd(22)} ${a}${b ? ' vs ' + b : ''}${where ? ' @ ' + where : ''}`);
}
