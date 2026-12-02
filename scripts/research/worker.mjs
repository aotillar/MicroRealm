// Runs one rule variant on a list of seeds, one island alone, and writes one JSON line of
// long-run measurements per world. Launched by bench.mjs; rules live in variants.mjs.
//   node worker.mjs <variant> <days> <outFile> <seed> [<seed> ...]
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { variantSpec } from './variants.mjs';
import { anyLockedHegemon, lockBoundTicks } from '../soak/lock_check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [variantName, daysArg, outFile, ...seedArgs] = process.argv.slice(2);
const spec = variantSpec(variantName);
const days = Number(daysArg);
const TPD = 2880; // ticks per day at 30 s
const H = 120; // ticks per hour
const R = 48;
const F = 16;

// A private copy of the sim with this variant's patches (one copy per worker process).
function buildSim() {
  const dir = path.join(root, 'worlds/research/build', String(process.pid), 'sim');
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(root, 'src/sim'), dir, { recursive: true });
  for (const p of spec.patches) {
    const f = path.join(dir, p.file);
    const src = readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); // patches are written with \n
    const n = src.split(p.find).length - 1;
    if (n !== 1) throw new Error(`${variantName}: patch matched ${n} times in ${p.file}: ${p.find.slice(0, 60)}`);
    writeFileSync(f, src.replace(p.find, p.replace));
  }
  return dir;
}
const simDir = buildSim();
const sim = await import(pathToFileURL(path.join(simDir, 'index.js')).href);

// Fall routes: which rule moved a province out of a realm, read from the line of the (patched)
// sim that called setRegionOwnerId, or that called _spawnNewFactionAt which did. Measurement only.
const srcLines = {
  'engine.js': readFileSync(path.join(simDir, 'engine.js'), 'utf8').split('\n'),
  'ai.js': readFileSync(path.join(simDir, 'ai.js'), 'utf8').split('\n'),
};
const ROUTES = [
  [/setRegionOwnerId\(targetN, atk\)/, 'war'], // a siege won (coalition when the winner is in one against the loser)
  [/rebelSlot|REGION_UNOWNED/, 'rebellion'], // a province rises (and its neighbour may join), or rebels raze it
  [/heirSlot/, 'succession'], // partition when a ruler dies
  [/freeSlot/, 'split'], // the scripted hegemon split ("3 lives" or 30 provinces)
  [/spawnR/, 'phoenix'],
  [/expandRegion/, 'expand'],
];
function routeOfCall() {
  for (const fr of new Error().stack.split('\n')) {
    const m = fr.match(/[/\\](engine|ai)\.js:(\d+):\d+/);
    if (!m) continue;
    const line = srcLines[`${m[1]}.js`][Number(m[2]) - 1] ?? '';
    for (const [re, k] of ROUTES) if (re.test(line)) return k;
  }
  return 'other';
}
const ROUTE_KEYS = ['war', 'coalition', 'rebellion', 'succession', 'split', 'other'];
const { ALIVE, GOLDEN_AGE: GOLDEN, DARK_AGE: DARK, HEROIC_AGE: HEROIC } = sim.FactionAliveFlags;
const { AT_WAR } = sim.DiplomacyTruceFlags;
const baseConfig = await sim.loadBalanceConfig(pathToFileURL(path.join(root, 'balance.json')));
const config = structuredClone(baseConfig);
for (const [sec, o] of Object.entries(spec.config)) config[sec] = { ...config[sec], ...o };
const inv = config.soak_invariants;
const lockLimit = lockBoundTicks(config);

const quant = (a, p) => {
  if (!a.length) return null;
  const s = Float64Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

for (const seedStr of seedArgs) {
  const seed = Number(seedStr) >>> 0;
  const engine = new sim.SimEngine(config);
  engine.init(seed, 0xa3cd0e20);
  const s = engine.state;

  // Count every event the world records, by type.
  const events = {};
  const pool = engine.events;
  const push = pool.pushEvent.bind(pool);
  pool.pushEvent = (tick, type, ...rest) => {
    const slot = push(tick, type, ...rest);
    if (slot >= 0) events[type] = (events[type] ?? 0) + 1;
    return slot;
  };

  // Empires (realms that reached 19 provinces): every province lost afterwards, by route, and
  // the loser's state at that moment against the rules' own lines (partition legitimacy 165,
  // the war chest's broke line 20 gold, exhaustion peace 160, decadence 96 = drains legitimacy).
  const emp = new Map();
  const reachedSeed = new Int32Array(F).fill(-1);
  const lastLossHr = new Map();
  let curHr = 0;
  const setOwner = s.setRegionOwnerId.bind(s);
  s.setRegionOwnerId = (r, o) => {
    const old = s.getRegionOwnerId(r);
    if (old < F && old !== o) {
      const key = `${old}:${s.getFactionNameSeed(old)}`;
      lastLossHr.set(key, curHr);
      const E = emp.get(key);
      if (E) {
        let route = routeOfCall();
        if (route === 'war' && o < F && s.getFactionActiveCoalitionTarget(o) === old) route = 'coalition';
        if (route === 'phoenix' || route === 'expand') route = 'other';
        E.loss[route]++;
        E.n++;
        if (s.getFactionLegitimacy(old) <= 165) E.lowLegit++;
        if (s.getFactionTreasury(old) <= 20) E.broke++;
        if (s.getFactionWarExhaustion(old) >= 160) E.exhausted++;
        if (s.getFactionDecadence(old) >= 96) E.decadent++;
      }
    }
    setOwner(r, o);
  };
  let firstEmpireHr = null;
  let domStart = null, quietDomMax = 0;
  const leadDec = [], leadLegit = [];

  let noise = seed;
  let prev = new Uint8Array(R).fill(255);
  let changes = 0;
  const daily = [];
  const hourly = [];
  const life = new Map();
  const lead = [];
  const cnt = new Uint8Array(F);
  let maxPeaceStreak = 0, lockStreak = 0, maxLockStreak = 0, zeroRealmTicks = 0, floorTicks = 0;
  let half = 0, longestHalf = 0, halfKey = null, minRealms = 99, under3 = 0;
  let satHours = 0, zeroPopHours = 0, zeroTreasHours = 0;

  for (let t = 0; t <= days * TPD; t++) {
    curHr = t / H;
    if (t > 0) {
      // Radio noise, stirred in every 12 ticks as on a board.
      if (t % 12 === 0) {
        noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
        engine.mixEntropy(noise);
      }
      engine.step();
    }
    const own = new Uint8Array(R);
    cnt.fill(0);
    for (let r = 0; r < R; r++) {
      const o = s.getRegionOwnerId(r);
      own[r] = o;
      if (o < F) cnt[o]++;
      if (t > 0 && o !== prev[r]) changes++;
    }
    prev = own;
    // Per-tick versions of the soak invariants (balance.json soak_invariants).
    let top = 0, alive = 0;
    for (let f = 0; f < F; f++) {
      if (cnt[f] > top) top = cnt[f];
      if (s.getFactionAliveFlags(f) & ALIVE) alive++;
      if (cnt[f] >= 19 && reachedSeed[f] !== s.getFactionNameSeed(f)) {
        reachedSeed[f] = s.getFactionNameSeed(f);
        const key = `${f}:${reachedSeed[f]}`;
        if (!emp.has(key)) emp.set(key, { loss: Object.fromEntries(ROUTE_KEYS.map((k) => [k, 0])), n: 0, lowLegit: 0, broke: 0, exhausted: 0, decadent: 0 });
        if (firstEmpireHr === null) firstEmpireHr = t / H;
      }
    }
    if (alive === 0) zeroRealmTicks++;
    if (alive >= inv.min_factions_95pct_floor) floorTicks++;
    if (anyLockedHegemon(s)) { lockStreak++; maxLockStreak = Math.max(maxLockStreak, lockStreak); } else lockStreak = 0;
    maxPeaceStreak = Math.max(maxPeaceStreak, engine._globalPeaceTicks);
    if (t % TPD === 0) daily.push(own);
    if (t % H) continue;

    // Hourly sample.
    const hr = t / H;
    const counts = new Map();
    for (let r = 0; r < R; r++) {
      const o = own[r];
      if (o < F && (s.getFactionAliveFlags(o) & ALIVE)) {
        const k = `${o}:${s.getFactionNameSeed(o)}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    for (const [k, c] of counts) {
      const L = life.get(k) ?? { first: hr, last: hr, peak: 0, fell: false };
      L.last = hr;
      L.peak = Math.max(L.peak, c);
      if (L.peak >= 19 && c < 10) L.fell = true; // a hegemon brought back below 10 provinces
      life.set(k, L);
    }
    const v = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const n1 = v[0]?.[1] ?? 0;
    if (v.length) {
      const lf = Number(v[0][0].split(':')[0]);
      leadDec.push(s.getFactionDecadence(lf));
      leadLegit.push(s.getFactionLegitimacy(lf));
    }
    // Lock-in check: how long a realm holding half the island went without losing a province.
    if (n1 >= R / 2) {
      const k = v[0][0];
      if (domStart?.k !== k) domStart = { k, hr };
      quietDomMax = Math.max(quietDomMax, hr - Math.max(domStart.hr, lastLossHr.get(k) ?? -1));
    } else domStart = null;
    let hhi = 0;
    for (const [, c] of v) hhi += (c / R) ** 2;

    let wars = 0, golden = 0, dark = 0, heroic = 0, aliveF = 0, dec = 0, legit = 0, tech = 0, techMax = 0, treasSum = 0, sat = false;
    for (let f = 0; f < F; f++) {
      const fl = s.getFactionAliveFlags(f);
      if (!(fl & ALIVE)) continue;
      aliveF++;
      if (fl & GOLDEN) golden++;
      if (fl & DARK) dark++;
      if (fl & HEROIC) heroic++;
      dec += s.getFactionDecadence(f);
      legit += s.getFactionLegitimacy(f);
      const te = s.getFactionTechLevel(f);
      tech += te;
      techMax = Math.max(techMax, te);
      const tr = s.getFactionTreasury(f);
      treasSum += tr;
      if (tr === 65535) sat = true;
      for (let p = f + 1; p < F; p++) {
        if ((s.getFactionAliveFlags(p) & ALIVE) && (s.getDiplomacyTruceFlags(f, p) & AT_WAR)) wars++;
      }
    }
    const popOf = new Array(F).fill(0);
    for (let r = 0; r < R; r++) if (own[r] < F) popOf[own[r]] += s.getRegionPopulation(r);
    const treas = [], mpFr = [];
    for (let f = 0; f < F; f++) {
      if (!(s.getFactionAliveFlags(f) & ALIVE) || !cnt[f]) continue;
      treas.push(s.getFactionTreasury(f));
      mpFr.push(s.getFactionManpower(f) / Math.min(18000, Math.max(200, popOf[f] >> 2)));
    }
    let unrest = 0, sep = 0, owned = 0, pop = 0, coreHeld = 0;
    for (let r = 0; r < R; r++) {
      const p = s.getRegionPopulation(r);
      pop += p;
      if (p === 65535) sat = true;
      if (own[r] < F) { owned++; unrest += s.getRegionUnrest(r); sep += s.getRegionSeparatism(r); if (s.getRegionCoreOwnerId(r) === own[r]) coreHeld++; }
    }
    if (sat) satHours++;
    if (pop === 0) zeroPopHours++;
    if (treasSum === 0) zeroTreasHours++;
    const a = Math.max(1, aliveF);
    hourly.push({
      realms: v.length, n1, n2: v[1]?.[1] ?? 0, eff: hhi ? 1 / hhi : 0, empty: R - owned,
      wars, golden: golden / a, dark: dark / a, heroic: heroic / a, dec: dec / a, legit: legit / a, tech: tech / a, techMax,
      unrest: owned ? unrest / owned : 0, sep: owned ? sep / owned : 0, pop,
      coreFrac: owned ? coreHeld / owned : 0, treasury: quant(treas, 0.5) ?? 0, broke: treas.length ? treas.filter((x) => x <= 20).length / treas.length : 0, mpFrac: quant(mpFr, 0.5) ?? 0,
    });
    lead.push(n1 >= 10 ? v[0][0] : null);
    minRealms = Math.min(minRealms, v.length);
    if (v.length < 3) under3++;
    if (n1 >= R / 2) {
      if (halfKey === v[0][0]) half++;
      else { half = 1; halfKey = v[0][0]; }
      longestHalf = Math.max(longestHalf, half);
    } else { half = 0; halfKey = null; }
  }

  // Ages: first place with 10+ provinces, the same realm (a 12 h break forgiven), held 48 h+.
  const runs = [];
  for (const x of lead) {
    const r = runs.at(-1);
    if (r && r.k === x) r.len++;
    else runs.push({ k: x, len: 1 });
  }
  const merged = [];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i], p = merged.at(-1), nx = runs[i + 1];
    if (p && p.k && nx && nx.k === p.k && r.len <= 12) { p.len += r.len + nx.len; i++; continue; }
    if (p && p.k === r.k) p.len += r.len;
    else merged.push({ ...r });
  }
  const seg = [];
  for (const r of merged) {
    const k = r.k && r.len >= 48 ? r.k : null;
    const p = seg.at(-1);
    if (p && p.k === null && k === null) p.len += r.len;
    else seg.push({ k, len: r.len });
  }
  const reigns = seg.filter((x) => x.k).map((x) => x.len / 24);

  const lastHr = days * 24;
  const lifes = [...life.values()].map((L) => (L.last - L.first + 1) / 24);
  const founders = [...life.values()].filter((L) => L.first === 0);
  const hegemons = [...life.values()].filter((L) => L.peak >= 19);
  const bigLifes = [...life.values()].filter((L) => L.peak >= 10).map((L) => (L.last - L.first + 1) / 24);
  const weekly = [];
  for (let d = 7; d < daily.length; d++) {
    let diff = 0;
    for (let r = 0; r < R; r++) if (daily[d][r] !== daily[d - 7][r]) diff++;
    weekly.push(diff / R);
  }
  // Evenness of the event mix: 1 when every kind of event is equally common, 0 when one kind is all.
  const evTotal = Object.values(events).reduce((x, y) => x + y, 0);
  let ent = 0;
  for (const c of Object.values(events)) { const p = c / evTotal; ent -= p * Math.log(p); }
  const evenness = Object.keys(events).length > 1 ? ent / Math.log(Object.keys(events).length) : 0;

  const pick = (k) => hourly.map((h) => h[k]);
  const n1s = pick('n1');
  const ticks = days * TPD + 1;
  const eventsPerTick = evTotal / ticks;
  const perDay = (type) => (events[type] ?? 0) / days;
  const out = {
    variant: variantName, off: spec.off, on: spec.on, seed, days,
    // shape of the map
    realms: mean(pick('realms')), minRealms, under3Hours: under3, effRealms: mean(pick('eff')),
    leader: mean(n1s), leaderP90: quant(n1s, 0.9), leaderMax: Math.max(...n1s), second: mean(pick('n2')), emptyAvg: mean(pick('empty')),
    hoursOver19: n1s.filter((x) => x >= 19).length, hoursOver24: n1s.filter((x) => x >= 24).length, hoursOver36: n1s.filter((x) => x >= 36).length,
    longestHalfHours: longestHalf,
    // arcs
    hegemonsRisen: hegemons.length, hegemonsFallen: hegemons.filter((L) => L.fell || L.last < lastHr).length,
    ages: seg.filter((x) => x.k || x.len >= 48).length, reignMedianD: quant(reigns, 0.5), reignMaxD: reigns.length ? Math.max(...reigns) : 0,
    distinctRealms: life.size, realmLifeMedianD: quant(lifes, 0.5),
    foundersAliveFrac: founders.length ? founders.filter((L) => L.last === lastHr).length / founders.length : null,
    firstEmpireD: firstEmpireHr === null ? null : firstEmpireHr / 24,
    bigRealms: bigLifes.length, bigRealmLifeMedianD: quant(bigLifes, 0.5),
    quietDominanceMaxD: quietDomMax / 24,
    leaderDecadence: mean(leadDec), leaderLegitimacy: mean(leadLegit),
    // every empire (peak 19+): provinces lost after first reaching 19, by route, and the state it was in
    empires: [...life.entries()].filter(([k, L]) => L.peak >= 19 && emp.has(k)).map(([k, L]) => ({
      fell: L.fell || L.last < lastHr, died: L.last < lastHr, peak: L.peak, lifeD: (L.last - L.first + 1) / 24, ...emp.get(k),
    })),
    // motion
    changesPerDay: changes / days, weeklyMapChange: mean(weekly), warsAtOnce: mean(pick('wars')),
    warsPerDay: perDay(1), peacesPerDay: perDay(2), capturesPerDay: perDay(4), sacksPerDay: perDay(5),
    rebellionsPerDay: perDay(6), partitionsPerDay: perDay(7), schismsPerDay: perDay(8), extinctionsPerDay: perDay(11),
    plaguesPerDay: perDay(12), boomsPerDay: perDay(13), bustsPerDay: perDay(14), coalitionsPerDay: perDay(17), phoenixPerDay: perDay(18),
    // inner life of realms
    goldenFrac: mean(pick('golden')), darkFrac: mean(pick('dark')), heroicFrac: mean(pick('heroic')),
    decadence: mean(pick('dec')), legitimacy: mean(pick('legit')), unrest: mean(pick('unrest')), separatism: mean(pick('sep')),
    techAvgEnd: hourly.at(-1).tech, techMaxEnd: hourly.at(-1).techMax, popEndToStart: hourly.at(-1).pop / Math.max(1, hourly[1]?.pop ?? 1),
    // economy
    coreFrac: mean(pick('coreFrac')), treasuryMedian: quant(pick('treasury'), 0.5), brokeFrac: mean(pick('broke')), manpowerFrac: mean(pick('mpFrac')),
    // story
    eventsPerDay: evTotal / days, eventEvenness: evenness,
    // the brief's soak invariants, measured over the whole run (saturation sampled hourly)
    maxPeaceStreakTicks: maxPeaceStreak, maxLockStreakTicks: maxLockStreak,
    inv1NoExtinction: zeroRealmTicks === 0 && floorTicks / ticks > 0.95,
    inv2NoLockedHegemon: maxLockStreak <= lockLimit,
    inv3NoHugbox: maxPeaceStreak <= inv.max_global_peace_consecutive_ticks,
    inv4NoSaturation: satHours === 0 && zeroPopHours === 0 && zeroTreasHours === 0,
    inv5StoryDensity: eventsPerTick >= inv.min_events_per_tick && eventsPerTick <= inv.max_events_per_tick,
    events,
  };
  appendFileSync(outFile, JSON.stringify(out) + '\n');
}
