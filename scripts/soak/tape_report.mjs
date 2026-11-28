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
//   node scripts/soak/tape_report.mjs <dump.json> [--burnin <log.jsonl>] [--long-night]
//     --long-night  also apply SESSION flag 0x02 records the way the firmware
//                   does at boot (long_night_count += 1, LONG_NIGHT event)

import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const sim = await imp('src/sim/index.js');
const { parseTapeChunkPayload, TapeRecordType: T } = await imp('src/ui/cobs.js');
const { emitMilestoneEvent } = await imp('src/sim/events.js');
const gz = await imp('src/chronicler/gazette.js');
const names = await imp('src/chronicler/names.js');

const args = process.argv.slice(2);
const dumpPath = args.find((a) => !a.startsWith('--'));
const burninIdx = args.indexOf('--burnin');
const burninPath = burninIdx >= 0 ? args[burninIdx + 1] : null;
const applyLongNight = args.includes('--long-night');
if (!dumpPath) {
  console.error('usage: node scripts/soak/tape_report.mjs <dump.json> [--burnin log] [--long-night]');
  process.exit(2);
}

const hex = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));
const dump = JSON.parse(readFileSync(dumpPath, 'utf8'));
const records = [];
for (const c of dump.tape_chunks_hex) {
  const parsed = parseTapeChunkPayload(hex(c));
  if (parsed) records.push(...parsed.records);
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
for (const r of records.filter((x) => x.type === T.SESSION)) {
  const wall = r.unixEpochSec ? new Date(r.unixEpochSec * 1000).toLocaleString() : '-';
  console.log(`   tick ${String(r.tick).padStart(5)}  ${sessFlag(r.flags).padEnd(10)} reset_reason=${r.reasonBoot}  clock=${wall}`);
}

const evRecs = records.filter((r) => r.type === T.EVENT).map((r) => r.event);
const sig = (e) => [e.tick, e.eventType, e.salience, e.causeTag, e.actorA, e.actorB, e.regionId, e.eraId, e.magA, e.magB, e.auxRef].join(':');
const seen = new Map();
for (const e of evRecs) seen.set(sig(e), (seen.get(sig(e)) ?? 0) + 1);
const dups = [...seen].filter(([, n]) => n > 1);
console.log(`== Duplicate EVENT records: ${dups.length}`);
for (const [s, n] of dups.slice(0, 10)) console.log(`   x${n} ${s}`);
const inputKey = (r) => `${r.type}:${r.tick}:${r.rfWord ?? ''}:${r.deltaC ?? ''}`;
const inSeen = new Map();
for (const r of records.filter((x) => x.type === T.NOISE || x.type === T.TEMP)) {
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
engine.init(seed, boardId);
const replayed = [];
const origPush = engine.events.pushEvent.bind(engine.events);
engine.events.pushEvent = (...a) => {
  const [tick, eventType, salience, causeTag, actorA, actorB, regionId, eraId, magA, magB, auxRef] = a;
  replayed.push({ tick, eventType, salience, causeTag, actorA, actorB, regionId, eraId, magA, magB, auxRef });
  return origPush(...a);
};

const inputs = records.filter(
  (r) => r.type === T.NOISE || r.type === T.TEMP || (applyLongNight && r.type === T.SESSION && (r.flags & 2))
);
let firstBadTick = null;
for (const r of inputs) {
  while (engine.state.getTick() < r.tick) engine.step();
  if (engine.state.getTick() !== r.tick) continue;
  if (r.type === T.NOISE) engine.mixEntropy(r.rfWord >>> 0);
  else if (r.type === T.TEMP) engine.setExternalTempDelta(r.deltaC | 0);
  else {
    const n = Math.min(255, engine.state.getLongNightCount() + 1);
    engine.state.setLongNightCount(n);
    emitMilestoneEvent(engine.state, engine.events, engine._lastFactionEvent, sim.EventType.LONG_NIGHT,
      11, sim.CauseTag?.NONE ?? 0, sim.FACTION_NONE ?? 0xFF, sim.FACTION_NONE ?? 0xFF,
      sim.REGION_WORLDWIDE ?? 0xFF, n, r.reasonBoot);
  }
}
while (engine.state.getTick() < boardTick) engine.step();

const LN = sim.EventType.LONG_NIGHT;
const sigNoAux = (e) => [e.tick, e.eventType, e.salience, e.causeTag, e.actorA, e.actorB, e.regionId, e.eraId, e.magA, e.magB].join(':');
const tapeSigs = evRecs.filter((e) => applyLongNight || e.eventType !== LN).map(sig);
const tapeSigsNoAux = evRecs.filter((e) => e.eventType !== LN).map(sigNoAux);
const inTape = replayed.filter((e) => e.tick <= Math.max(...ticks));
const replaySigs = inTape.filter((e) => applyLongNight || e.eventType !== LN).map(sig);
const replaySigsNoAux = inTape.filter((e) => e.eventType !== LN).map(sigNoAux);
const sameNoAux = tapeSigsNoAux.length === replaySigsNoAux.length && tapeSigsNoAux.every((x, i) => x === replaySigsNoAux[i]);
let match = 0;
while (match < tapeSigs.length && match < replaySigs.length && tapeSigs[match] === replaySigs[match]) match++;
console.log(`== Replay (JS engine${applyLongNight ? ', Long Night applied' : ''})`);
console.log(`   events${applyLongNight ? '' : ' (LONG_NIGHT excluded)'}: tape ${tapeSigs.length}, replay ${replaySigs.length}, identical prefix ${match}`);
console.log(`   ignoring auxRef links, non-LONG_NIGHT events identical: ${sameNoAux}`);
if (match < Math.max(tapeSigs.length, replaySigs.length)) {
  console.log(`   first difference: tape  ${tapeSigs[match] ?? '(end)'}`);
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
const g = gz.compileMorningGazette(engine.state, engine.events, { tapeRecords: records });
console.log('\n== Gazette (replayed world)\n');
console.log(gz.formatGazetteText(g));

console.log('\n== Timeline (salience >= 9)');
for (const e of evRecs.filter((x) => x.salience >= 9)) {
  const when = wallOf ? wallOf(e.tick) : `tick ${e.tick}`;
  const a = e.actorA < 16 ? names.getFactionName(engine.state, e.actorA) : '';
  const b = e.actorB < 16 ? names.getFactionName(engine.state, e.actorB) : '';
  const where = e.regionId < 48 ? names.getRegionName(seed, e.regionId) : '';
  console.log(`   ${when.padStart(8)}  ${names.getEventTypeName(e.eventType).padEnd(22)} ${a}${b ? ' vs ' + b : ''}${where ? ' @ ' + where : ''}`);
}
