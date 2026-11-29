#!/usr/bin/env node
// Tiny Civilizations — run a world on the desktop exactly the way a board runs it, sped up.
//
//   npm run world                         8 simulated hours, random seed, live noise
//   npm run world -- --days 3 --save penguins
//   npm run world -- --seed 42 --no-noise  the pure, repeatable version of seed 42
//
// Like a board: a random seed, a truly random noise word stirred into the world's dice
// every 12 ticks, and every input and event written to a tape. The tape is saved to
// worlds/ in the same format a board dock produces, so the Gazette, the timelapse and
// `npm run tape` rebuild the world exactly. (A desktop world has no radio weather, so
// there are no ENV records, the same as a board whose airwaves never change.)
//
// Options:
//   --seed N      world seed (omit for a random one, like a fresh board)
//   --hours H     simulated hours to run (default 8)    --days D   same, in days
//   --start HH:MM clock time the world starts at, for the timestamps (default: now - run length)
//   --no-noise    no live noise: the same seed then always gives the same world
//   --save NAME   tape file name, worlds/NAME.json (default: date-time + seed)
//   --no-save     don't write a tape file
//   --board HEX   board id (default 54430001; the board id is part of the world)
//   --all         list every event, not only the big ones
//   --no-gazette  skip the Gazette at the end
//
// One tick = 30 s of board time; 120 ticks = 1 hour. Runs take a second or two.

import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomInt, getRandomValues } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { NameLedger } from '../src/chronicler/lineage.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const sim = await imp('src/sim/index.js');
const N = await imp('src/chronicler/names.js');
const G = await imp('src/chronicler/gazette.js');
const { TapeRecordType } = await imp('src/ui/cobs.js');
const TF = await imp('src/ui/tape_file.js');
const { computeMapDiff } = await imp('src/map/voronoi.js');
const { EventType: E, FACTION_COUNT, REGION_COUNT } = sim;

// ---- options -----------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (name) => argv.includes(`--${name}`);
if (flag('help') || flag('h')) {
  console.log(readUsage());
  process.exit(0);
}
const seed = opt('seed') !== undefined ? Number(opt('seed')) >>> 0 : randomInt(1, 2 ** 31);
const hours = opt('days') !== undefined ? Number(opt('days')) * 24 : Number(opt('hours') ?? 8);
const ticks = Math.max(1, Math.round(hours * 120));
const noise = !flag('no-noise');
const boardId = opt('board') ? parseInt(opt('board'), 16) >>> 0 : 0x54430001;
const showAll = flag('all');
const TICK_MS = 30_000;
let startMs = Date.now() - ticks * TICK_MS;
if (opt('start')) {
  const [hh, mm] = opt('start').split(':').map(Number);
  const d = new Date();
  d.setHours(hh, mm || 0, 0, 0);
  startMs = d.getTime();
}

// ---- world ---------------------------------------------------------------
const config = await sim.loadBalanceConfig(pathToFileURL(path.join(root, 'balance.json')));
const engine = new sim.SimEngine(config);
const { MechanicsProbe } = await imp('src/chronicler/probe.js');
const probe = new MechanicsProbe(); // why cards and odds in the Gazette (tasks.md 2.5-2.7); watches only
engine.probe = probe;
engine.init(seed, boardId);
const ledger = new NameLedger();
ledger.observe(engine.state);
const st = engine.state;
const ws = st.getWorldSeed();

const clock = (tick) =>
  new Date(startMs + tick * TICK_MS).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayOf = (tick) => Math.floor(tick / 2880) + 1;
const realmName = (f) => (f < FACTION_COUNT ? N.getFactionName(st, f) : '');
const place = (r) => (r < REGION_COUNT ? N.getRegionName(ws, r) : 'the known world');

// Names are captured when each event happens, so a reused slot never renames history.
const big = new Set([
  E.WAR_DECLARED, E.PEACE_SIGNED, E.CAPITAL_SACKED, E.REBELLION_ERUPTED, E.CONFEDERATE_PARTITION,
  E.RELIGIOUS_SCHISM, E.DYNASTY_EXTINCT, E.PLAGUE_OUTBREAK, E.ERA_SHIFT, E.HEGEMON_COALITION,
  E.PHOENIX_TRIBE_BORN, E.RELIC_FORGED, E.LANDMARK_FOUNDED, E.LANDMARK_CHANGED_HANDS, E.MONARCH_DEATH,
]);
function describe(type, a, b, where, magA) {
  switch (type) {
    case E.WAR_DECLARED: return `${a} declares war on ${b}`;
    case E.PEACE_SIGNED: return `${a} and ${b} make peace`;
    case E.DECISIVE_BATTLE: return `${a} wins a decisive battle against ${b} near ${where}`;
    case E.PROVINCE_CAPTURED: return b ? `${a} takes ${where} from ${b}` : `${a} takes ${where}`;
    case E.CAPITAL_SACKED: return `${a} sacks ${b}'s capital at ${where}`;
    case E.REBELLION_ERUPTED: return b ? `${where} rises against ${b}: ${a} is born` : `rebellion in ${where} against ${a}`;
    case E.CONFEDERATE_PARTITION: return `${b} splits apart; ${a} breaks away at ${where}`;
    case E.RELIGIOUS_SCHISM: return `a schism tears through ${a}`;
    case E.MONARCH_CORONATION: return `a new ruler is crowned in ${a}`;
    case E.MONARCH_DEATH: return `the ruler of ${a} dies at ${where}`;
    case E.DYNASTY_EXTINCT: return `${a} falls silent; its dynasty is extinct`;
    case E.PLAGUE_OUTBREAK: return `plague breaks out in ${where}`;
    case E.ERA_SHIFT: return `a new age begins: ${N.getEraName(magA)}`;
    case E.HEGEMON_COALITION: return `the realms unite against ${b || a}`;
    case E.PHOENIX_TRIBE_BORN: return `${a} rises from the ashes at ${where}`;
    case E.RELIC_FORGED: return `${a} forges a relic at ${where}`;
    case E.LANDMARK_FOUNDED: return `a landmark is raised at ${where} (${a || 'unclaimed'})`;
    case E.LANDMARK_CHANGED_HANDS: return `${a || 'rebels'} seize the landmark at ${where}${b ? ` from ${b}` : ''}`;
    case E.LONG_NIGHT: return `the Long Night #${magA}`;
    default: return `${N.getEventTypeName(type)} ${a}${b ? ` / ${b}` : ''} @ ${where}`;
  }
}

const log = [];
const counts = new Map();
// The tape: a session marker with the clock (like a board whose clock was set at boot),
// then inputs before the step they affect and events as they happen (schemas.md §5.4).
const tape = [{ type: TapeRecordType.SESSION, tick: 0, reasonBoot: 1, flags: 0x01, unixEpochSec: Math.floor(startMs / 1000), sessionIndex: 1 }];
const origPush = engine.events.pushEvent.bind(engine.events);
engine.events.pushEvent = (tick, type, sal, cause, a, b, region, era, magA, magB, ...rest) => {
  // salience < 2 is dropped before storage, so a board never records it either
  if ((sal | 0) >= 2) tape.push({
    type: TapeRecordType.EVENT,
    tick,
    event: { tick, eventType: type, salience: sal, causeTag: cause, actorA: a, actorB: b, regionId: region, eraId: era, magA, magB, auxRef: rest[0] ?? 0 },
  });
  counts.set(type, (counts.get(type) ?? 0) + 1);
  if (type !== E.SEASON_SHIFT && (showAll || big.has(type) || sal >= 11)) {
    log.push({ tick, text: describe(type, realmName(a), realmName(b), place(region), magA) });
  }
  return origPush(tick, type, sal, cause, a, b, region, era, magA, magB, ...rest);
};

function realms() {
  const out = [];
  for (let f = 0; f < FACTION_COUNT; f++) {
    if (!(st.getFactionAliveFlags(f) & 1)) continue;
    out.push({ f, name: realmName(f), prov: st.getFactionNumRegions(f), ruler: N.getMonarchTitleAndName(st, f) });
  }
  return out.sort((x, y) => y.prov - x.prov);
}

// ---- run -----------------------------------------------------------------
const opening = realms();
const t0 = performance.now();
const randomWord = () => getRandomValues(new Uint32Array(1))[0] >>> 0; // like esp_fill_random()
const snapshots = [];
const every = Math.max(120, Math.ceil(ticks / 12 / 120) * 120);
// Owners a day before the end, for the Gazette's 24 h map diff (tasks.md 2.1).
const diffFromTick = Math.max(0, st.getTick() + ticks - 2880);
const ownersThen = new Uint8Array(sim.REGION_COUNT);
const keepOwners = () => { for (let r = 0; r < sim.REGION_COUNT; r++) ownersThen[r] = st.getRegionOwnerId(r); };
if (st.getTick() === diffFromTick) keepOwners();
for (let t = 0; t < ticks; t++) {
  if (noise && st.getTick() % 12 === 0) {
    const word = randomWord();
    tape.push({ type: TapeRecordType.NOISE, tick: st.getTick(), rfWord: word });
    engine.mixEntropy(word);
  }
  engine.step();
  ledger.observe(st);
  if (st.getTick() === diffFromTick) keepOwners();
  if (st.getTick() % every === 0 || t === ticks - 1) snapshots.push({ tick: st.getTick(), realms: realms() });
}
const ms = performance.now() - t0;

// ---- report --------------------------------------------------------------
const line = '─'.repeat(72);
console.log(line);
console.log(`Tiny Civilizations · seed ${seed}${noise ? ' + live noise' : ' (no noise)'} · ${hours} h simulated (${ticks} ticks) in ${(ms / 1000).toFixed(1)} s`);
console.log(`World clock ${clock(0)} → ${clock(ticks)}${dayOf(ticks) > 1 ? ` (day ${dayOf(ticks)})` : ''} · era: ${N.getEraName(st.getEraId())} · season: ${N.getSeasonName(st.getGlobalSeason())}`);
console.log(line);

console.log('\nAT THE START');
for (const r of opening) console.log(`  ${r.name.padEnd(34)} ${String(r.prov).padStart(2)} prov · ${r.ruler}`);

console.log(`\nWHAT HAPPENED${showAll ? '' : ' (the big moments; --all for everything)'}`);
let lastDay = 0;
for (const e of log) {
  if (dayOf(e.tick) !== lastDay && ticks > 2880) {
    lastDay = dayOf(e.tick);
    console.log(`  — day ${lastDay} —`);
  }
  console.log(`  ${clock(e.tick).padStart(8)}  ${e.text}`);
}

console.log('\nTHE MAP OVER TIME (provinces held)');
// Columns follow a realm's root name, so "Kingdom of X" crowned "Hegemony of X" stays one column.
const rootName = (name) => name.split(' ').pop();
const cols = [];
for (const s of snapshots) for (const r of s.realms) if (!cols.includes(rootName(r.name))) cols.push(rootName(r.name));
const shown = cols.slice(0, 8);
console.log(`  ${'time'.padStart(8)} ` + shown.map((n) => n.slice(0, 10).padStart(11)).join(''));
for (const s of snapshots) {
  const byRoot = new Map(s.realms.map((r) => [rootName(r.name), r.prov]));
  console.log(`  ${clock(s.tick).padStart(8)} ` + shown.map((n) => String(byRoot.get(n) ?? '·').padStart(11)).join(''));
}
if (cols.length > shown.length) console.log(`  (+${cols.length - shown.length} more realms, not shown)`);

console.log('\nAT THE END');
for (const r of realms()) console.log(`  ${r.name.padEnd(34)} ${String(r.prov).padStart(2)} prov · ${r.ruler}`);

const tally = [
  ['wars', E.WAR_DECLARED], ['peaces', E.PEACE_SIGNED], ['provinces taken', E.PROVINCE_CAPTURED],
  ['capitals sacked', E.CAPITAL_SACKED], ['rebellions', E.REBELLION_ERUPTED], ['dynasties ended', E.DYNASTY_EXTINCT],
  ['landmarks seized', E.LANDMARK_CHANGED_HANDS],
].map(([k, t]) => `${counts.get(t) ?? 0} ${k}`).join(' · ');
console.log(`\nTALLY  ${tally}`);
console.log(`       ${[...counts.values()].reduce((a, b) => a + b, 0)} events in all`);

if (!flag('no-gazette')) {
  const g = G.compileMorningGazette(st, engine.events, {
    probe,
    config,
    gazetteState: G.createGazetteState(),
    nameLedger: ledger,
    mapDiff: computeMapDiff(ownersThen, st),
    windowTicks: Math.min(ticks, 2880),
    tickSeconds: 30,
    nowEpochMs: startMs + ticks * TICK_MS,
    tapeRecords: [{ type: TapeRecordType.SESSION, tick: 0, flags: 1, unixEpochSec: Math.floor(startMs / 1000), sessionIndex: 1 }],
  });
  console.log(`\n${line}\n${G.formatGazetteText(g)}`);
}
// ---- save the tape, like docking a board, and check it replays exactly -----------
if (!flag('no-save')) {
  const stamp = new Date(startMs + ticks * TICK_MS);
  const pad = (n) => String(n).padStart(2, '0');
  const auto = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}-seed${seed}`;
  const name = (opt('save') ?? auto).replace(/[^\w.-]+/g, '-').replace(/\.json$/i, '');
  const dir = path.join(root, 'worlds');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  const doc = TF.buildTapeFile({ records: tape, worldState: st, epochSec: Math.floor((startMs + ticks * TICK_MS) / 1000) });
  doc.hours = hours;
  doc.live_noise = noise;
  writeFileSync(file, JSON.stringify(doc));

  // Self-check: rebuild from seed + tape alone, the way the Gazette and boot recovery do.
  const back = TF.readTapeFile(JSON.parse(readFileSync(file, 'utf8')));
  const check = new sim.SimEngine(config);
  check.init(back.seed, back.boardId);
  new TF.TapeReplay(check, back.records).advanceTo(back.tick);
  const exact = check.state.computeCrc32() === st.computeCrc32();
  const kb = (JSON.stringify(doc).length / 1024).toFixed(0);
  console.log(`\nTape saved: worlds/${name}.json (${back.records.length} records, ${kb} KB) · replay check: ${exact ? 'exact' : 'MISMATCH'}`);
  console.log(`Open it in the Gazette (start gazette.bat first): http://localhost:8000/?world=worlds/${name}.json`);
  console.log(`Or read it here: npm run tape -- worlds/${name}.json`);
  if (!exact) process.exitCode = 1;
} else if (!noise) {
  console.log(`\nOpen it in the Gazette (start gazette.bat first): http://localhost:8000/?seed=${seed}&board=${boardId.toString(16)}&hours=${hours}`);
}

function readUsage() {
  return 'npm run world -- [--seed N] [--hours H | --days D] [--start HH:MM] [--no-noise] [--save NAME | --no-save] [--board HEX] [--all] [--no-gazette]';
}
