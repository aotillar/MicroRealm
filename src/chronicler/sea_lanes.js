// Tiny Civilizations — the archipelago, read from every island's tape (tasks.md Phase 0, 0.4).
//
// The base holds each island's tape. Replayed one by one (buildWorldHistory), they give each
// island's own history; this file joins them:
//   - one real-time clock for every island (the base's clock anchors in each tape), so the maps
//     can be read at the same moment; a Genesis catch-up is spread over the stretch the board
//     was off, when its world "ran alone";
//   - the ships between islands, read at the receiving end: each PACKET record carries the
//     sender, the sending realm and the sender's port; the receiver's events say where each
//     landing came ashore and how it went (landings, schisms, tech copied, plague, storms,
//     reunions, first contacts);
//   - lanes (one per pair of islands, port to port), who held the sea and who held the land
//     look by look, each island's largest realm, records of the sea, and a lane's story.
// Pure: no DOM. Drawn by src/ui/archipelago.js.

import { EventType, FACTION_COUNT, REGION_COUNT } from '../sim/constants.js';
import { getRegionName } from './names.js';
import { buildLongView, shortRealmName } from './long_view.js';
import { islandName, readPacket, packetIsFor } from './abroad.js';

export const TICK_MS = 30000;
export const HOUR_MS = 3600000;
const TAPE_REC_PACKET = 3;
const TAPE_REC_SESSION = 4;
const MSG = { 2: 'fleet', 3: 'expedition', 5: 'plague' };
// Silence on a lane: no ship and no beacon either way for longer than this. A display choice
// for the lane's story and records, not a rule of the world.
const SILENCE_MS = 2 * HOUR_MS;

// Island colours: an island's frame on the map, its strand on the lanes, its stretch on the sea strip.
export const ISLAND_COLORS = ['#c0573e', '#2f8f88', '#c9a23a', '#7a5ca8', '#5d7f3a', '#b0466f'];

const FOREIGN = new Set([
  EventType.FOREIGN_FIRST_CONTACT, EventType.FOREIGN_EXPEDITION, EventType.TECH_REVERSE_ENGINEERED,
  EventType.SEA_LANE_STORM, EventType.REUNION, EventType.PLAGUE_OUTBREAK, EventType.RELIGIOUS_SCHISM,
]);

const hex = (id) => (id >>> 0).toString(16).padStart(8, '0');

// --- Time ---------------------------------------------------------------------------------------

/**
 * Tick -> wall time (ms) for one island, from the base's clock anchors (a SESSION record carries
 * the real time every 60 ticks) and the tape's last tick at `nowMs`. Ticks are 30 s apart within a
 * powered run. A Genesis catch-up (all at once, when the board came back) is spread over the
 * stretch the board was off, so on the shared clock its world runs alone through it; those
 * stretches come back as `alone`.
 * @returns {{ msAt: (tick:number) => number, alone: Array<{ fromMs, toMs, ticks }> }}
 */
export function wallClock(records, endTick, nowMs, catchUps = []) {
  const bursts = (catchUps ?? []).filter((c) => c && c.ticks > 0).map((c) => ({ tick: c.tick >>> 0, ticks: c.ticks >>> 0 }));
  const lived = (t) => {
    let n = t;
    for (const c of bursts) n -= Math.min(Math.max(t - c.tick, 0), c.ticks);
    return n;
  };
  const sessions = (records ?? []).filter((r) => r?.type === TAPE_REC_SESSION).map((r) => ({
    tick: r.tick >>> 0, ms: (r.unixEpochSec >>> 0) * 1000, boot: ((r.flags ?? 0) & 0x02) !== 0 || ((r.flags ?? 0) & 0x01) === 0,
  }));
  const boots = [...new Set(sessions.filter((s) => s.boot).map((s) => s.tick))].sort((a, b) => a - b);
  if (!boots.length || boots[0] > 0) boots.unshift(0);
  const runs = boots.map((start) => ({ start, anchors: [] }));
  const runOf = (t) => { let k = 0; while (k + 1 < runs.length && runs[k + 1].start <= t) k++; return k; };
  for (const s of sessions) if (s.ms > 0) runs[runOf(s.tick)].anchors.push(s);
  runs[runOf(endTick)].anchors.push({ tick: endTick, ms: nowMs });
  for (const r of runs) r.anchors.sort((a, b) => a.tick - b.tick);
  // A run with no anchor of its own borrows the next run's (a quick reboot), else counts back from now.
  const livedMs = (t, k = runOf(t)) => {
    const run = runs[k];
    if (run.anchors.length) {
      let a = run.anchors[0];
      for (const x of run.anchors) if (x.tick <= t) a = x;
      return a.ms + (lived(t) - lived(a.tick)) * TICK_MS;
    }
    if (k + 1 < runs.length) return livedMs(runs[k + 1].start, k + 1) - (lived(runs[k + 1].start) - lived(t)) * TICK_MS;
    return nowMs - (lived(endTick) - lived(t)) * TICK_MS;
  };
  const spreads = [];
  const alone = [];
  for (const c of bursts) {
    const k = runOf(c.tick);
    if (k === 0) continue;
    const from = runs[k].start;
    const fromMs = livedMs(from, k - 1); // the moment the board went dark, read off the run before
    const to = c.tick + c.ticks;
    const toMs = livedMs(to, k);
    if (toMs > fromMs) {
      spreads.push({ from, to, fromMs, toMs });
      alone.push({ fromMs, toMs, ticks: c.ticks });
    }
  }
  const msAt = (t) => {
    for (const s of spreads) if (t >= s.from && t <= s.to) return s.fromMs + ((t - s.from) / (s.to - s.from)) * (s.toMs - s.fromMs);
    return livedMs(t);
  };
  return { msAt, alone };
}

/** The last index i with arr[i][key] <= v (arr sorted by key), or -1. */
export function lastAtOrBefore(arr, v, key = 'ms') {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][key] <= v) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Mon 12:08" in local time. */
export function fmtMs(ms) {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
/** "40 min", "6 h", "3.1 days". */
export function fmtSpan(ms) {
  const h = ms / HOUR_MS;
  if (h < 1) return `${Math.round(ms / 60000)} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${(h / 24).toFixed(1)} days`;
}

// --- Building the archipelago -------------------------------------------------------------------

/**
 * @param {Array<{ boardId, records, history, lineage, nowMs, label?, source? }>} input
 *   one entry per island: its tape records, its history (buildWorldHistory) and lineage, and
 *   "now" for its last tick (the base's snapshot time). `label` is the owner's name for the board
 *   (islands.json), shown small; `source` is passed through (a file, a base index...).
 * @returns the archipelago: { islands, ships, heard, effects, lanes, startMs, endMs, lookMs }
 */
export function buildArchipelago(input) {
  const islands = input.map((x) => {
    const h = x.history;
    const clock = wallClock(x.records, h.tick, x.nowMs, h.catchUps);
    const frameMs = h.frames.map((f) => ({ ms: clock.msAt(f.tick) }));
    return {
      boardId: x.boardId >>> 0, id: hex(x.boardId), label: x.label ?? null, source: x.source ?? null,
      name: islandName(x.boardId >>> 0).replace(/^the /, ''),
      records: x.records, h, lineage: x.lineage, clock, frameMs,
      view: buildLongView(h, x.lineage, { fmtTick: (t) => fmtMs(clock.msAt(t)) }),
    };
  });
  // Fixed spots: board-id order, the same on every visit.
  islands.sort((a, b) => a.boardId - b.boardId);
  islands.forEach((isl, i) => { isl.idx = i; isl.color = ISLAND_COLORS[i % ISLAND_COLORS.length]; });
  const byBoard = new Map(islands.map((isl) => [isl.boardId, isl.idx]));

  const ships = [];   // fleets, expeditions, plague ships: { ms, from, to, kind, realmSlot, port }
  const heard = [];   // beacons: word on the wind, not ships: { ms, from, to }
  const effects = []; // foreign events: { ms, tick, from, to, type, region, magA, magB, contested, broke, e }
  for (const isl of islands) {
    for (const r of isl.records ?? []) {
      if (r?.type !== TAPE_REC_PACKET) continue;
      const p = readPacket(r.packetBytes);
      if (!p || !byBoard.has(p.src) || p.src === isl.boardId || !packetIsFor(p, isl.boardId)) continue;
      const ms = isl.clock.msAt(r.tick);
      if (p.msgType === 1) heard.push({ ms, from: byBoard.get(p.src), to: isl.idx });
      else if (MSG[p.msgType]) ships.push({ ms, from: byBoard.get(p.src), to: isl.idx, kind: MSG[p.msgType], realmSlot: p.realmSlot, port: p.port });
    }
    for (const e of isl.h.events) {
      if (!FOREIGN.has(e.eventType)) continue;
      const actor = e.eventType === EventType.FOREIGN_EXPEDITION ? e.actorA : e.actorB;
      if (actor < 0xF0 || actor === 0xFF) continue; // a home-grown plague or schism
      const board = isl.h.slotToBoard?.get(actor & 0x0F);
      if (!byBoard.has(board)) continue;
      const fx = { ms: isl.clock.msAt(e.tick), tick: e.tick, from: byBoard.get(board), to: isl.idx, type: e.eventType, region: e.regionId, magA: e.magA, magB: e.magB, e };
      if (e.eventType === EventType.FOREIGN_EXPEDITION) {
        fx.contested = e.actorB < FACTION_COUNT;
        fx.broke = fx.contested && e.magA > e.magB;
      }
      effects.push(fx);
    }
  }
  const byMs = (a, b) => a.ms - b.ms;
  ships.sort(byMs);
  heard.sort(byMs);
  effects.sort(byMs);

  const lanes = [];
  for (let a = 0; a < islands.length; a++) {
    for (let b = a + 1; b < islands.length; b++) {
      const pair = (x) => (x.from === a && x.to === b) || (x.from === b && x.to === a);
      const laneShips = ships.filter(pair);
      const word = [...laneShips, ...heard.filter(pair)].sort(byMs);
      if (!word.length) continue;
      // Each side's port, from the ships it sent: the port moves along the coast (archipelago.js).
      const portsOf = (s, o) => laneShips.filter((x) => x.from === s && x.to === o && x.port !== undefined && x.port < REGION_COUNT)
        .map((x) => ({ ms: x.ms, region: x.port, realmSlot: x.realmSlot }));
      const silences = [];
      for (let i = 1; i < word.length; i++) if (word[i].ms - word[i - 1].ms > SILENCE_MS) silences.push({ fromMs: word[i - 1].ms, toMs: word[i].ms });
      lanes.push({ id: `${a}-${b}`, a, b, ports: { [a]: portsOf(a, b), [b]: portsOf(b, a) }, ships: laneShips, firstMs: word[0].ms, effects: effects.filter(pair), silences });
    }
  }

  const startMs = Math.min(...islands.map((i) => i.frameMs[0]?.ms ?? Infinity));
  const endMs = Math.max(...islands.map((i) => i.frameMs[i.frameMs.length - 1]?.ms ?? -Infinity));
  const arch = { islands, ships, heard, effects, lanes, startMs, endMs };
  arch.lookMs = lookMs(arch);
  return arch;
}

// --- Reading it at a moment ---------------------------------------------------------------------

/** The island's frame (hourly map) at wall time `ms`; its first frame before it began. */
export function frameAtMs(isl, ms) {
  return Math.max(0, lastAtOrBefore(isl.frameMs, ms));
}

/** The realm key on an island at `ms` for a faction slot. */
export function realmKeyAt(isl, ms, slot) {
  if (slot === undefined || slot >= FACTION_COUNT) return null;
  const fr = isl.h.frames[frameAtMs(isl, ms)];
  return `${slot}:${fr.nameSeeds[slot] >>> 0}`;
}

export function realmName(isl, key) {
  return isl.lineage.realms.get(key)?.name ?? isl.h.realms.find((r) => r.key === key)?.name ?? 'an unknown realm';
}

/** A province's name on an island. */
export function placeName(isl, r) {
  return r < REGION_COUNT ? getRegionName(isl.h.state.getWorldSeed(), r) : 'the open sea';
}

/** The stretch an island was running alone (unplugged, caught up later) at `ms`, or null. */
export function aloneAt(isl, ms) {
  return isl.clock.alone.find((w) => ms >= w.fromMs && ms <= w.toMs) ?? null;
}

/** About 30 looks over the whole span, in whole hours (as an island's strip). */
export function lookMs(arch) {
  return Math.max(HOUR_MS, Math.round((arch.endMs - arch.startMs) / 30 / HOUR_MS) * HOUR_MS);
}

/**
 * A lane at `ms`: each side's port, the ships each side sent in the window before `ms`, its
 * landings on the other side and how many broke through; silent if nothing crossed.
 */
export function laneAt(lane, ms, windowMs) {
  const from = ms - windowMs;
  const side = (s, o) => {
    const ports = lane.ports[s];
    const pi = lastAtOrBefore(ports, ms);
    const shipsN = lane.ships.filter((x) => x.from === s && x.ms > from && x.ms <= ms).length;
    const landed = lane.effects.filter((f) => f.from === s && f.ms > from && f.ms <= ms && f.type === EventType.FOREIGN_EXPEDITION && f.contested);
    return { s, o, port: pi >= 0 ? ports[pi] : null, ships: shipsN, landed: landed.length, broke: landed.filter((f) => f.broke).length };
  };
  const A = side(lane.a, lane.b);
  const B = side(lane.b, lane.a);
  return { A, B, silent: A.ships + B.ships === 0, started: lane.firstMs <= ms };
}

/** Every island's port for each neighbour at `ms`: [{ region, other, laneId }] for island `i`. */
export function portsAt(arch, i, ms) {
  const out = [];
  for (const lane of arch.lanes) {
    if (lane.a !== i && lane.b !== i) continue;
    const pi = lastAtOrBefore(lane.ports[i], ms);
    if (pi >= 0) out.push({ region: lane.ports[i][pi].region, other: lane.a === i ? lane.b : lane.a, laneId: lane.id });
  }
  return out;
}

/** Landings on island `i` at province `r` up to `ms`, from island `from`: { landed, broke }. */
export function landingsAt(arch, i, r, ms, from = null) {
  const l = arch.effects.filter((f) => f.to === i && f.region === r && f.ms <= ms && f.type === EventType.FOREIGN_EXPEDITION && f.contested && (from === null || f.from === from));
  return { landed: l.length, broke: l.filter((f) => f.broke).length };
}

// --- The two strips -----------------------------------------------------------------------------

/** Runs of one leader over two or more looks are an age; one-look runs between them are turmoil. */
export function agesFromLooks(looks) {
  const runs = [];
  for (const l of looks) {
    const last = runs[runs.length - 1];
    if (last && last.key === l.key) { last.toMs = l.toMs; last.looks++; last.info = l.info ?? last.info; } else runs.push({ fromMs: l.fromMs, toMs: l.toMs, key: l.key, looks: 1, info: l.info });
  }
  const ages = [];
  for (const r of runs) {
    const turmoil = r.key !== 'calm' && (r.looks < 2 || r.key === null);
    const last = ages[ages.length - 1];
    if (turmoil && last?.turmoil) { last.toMs = r.toMs; continue; }
    ages.push({ fromMs: r.fromMs, toMs: r.toMs, key: turmoil ? null : r.key, turmoil, info: turmoil ? null : r.info });
  }
  return ages;
}

/**
 * The leader of one look from counts by key: the largest; on a tie, the previous look's leader if it
 * is among the tied, else no one (null: contested). Only passing the leader takes the lead.
 */
export function leaderOf(counts, prev) {
  let best = 0;
  for (const v of counts.values()) if (v > best) best = v;
  if (best === 0) return { key: null, n: 0 };
  const tied = [...counts.entries()].filter(([, v]) => v === best).map(([k]) => k);
  if (tied.length === 1) return { key: tied[0], n: best };
  return { key: tied.includes(prev) ? prev : null, n: best };
}

/** Who held the sea, look by look: the island whose landings broke through most; 'calm' when none did. */
export function seaAges(arch) {
  const looks = [];
  let prev = null;
  for (let t = arch.startMs; t < arch.endMs; t += arch.lookMs) {
    const to = Math.min(arch.endMs, t + arch.lookMs);
    const n = new Map();
    for (const f of arch.effects) if (f.broke && f.ms >= t && f.ms < to) n.set(f.from, (n.get(f.from) ?? 0) + 1);
    const lead = leaderOf(n, prev);
    const key = n.size === 0 ? 'calm' : lead.key;
    if (key !== 'calm') prev = key;
    looks.push({ fromMs: t, toMs: to, key });
  }
  return agesFromLooks(looks);
}

/** The largest realm anywhere in the archipelago, look by look: { info: { isl, key, n } }. */
export function landAges(arch) {
  const looks = [];
  let prev = null;
  for (let t = arch.startMs; t < arch.endMs; t += arch.lookMs) {
    const to = Math.min(arch.endMs, t + arch.lookMs);
    const counts = new Map();
    for (const isl of arch.islands) {
      for (const [k, v] of Object.entries(isl.h.power[frameAtMs(isl, to)]?.prov ?? {})) counts.set(`${isl.idx}|${k}`, v);
    }
    const lead = leaderOf(counts, prev);
    prev = lead.key ?? prev;
    const info = lead.key ? { isl: Number(lead.key.split('|')[0]), key: lead.key.slice(lead.key.indexOf('|') + 1), n: lead.n } : null;
    looks.push({ fromMs: t, toMs: to, key: lead.key, info });
  }
  return agesFromLooks(looks);
}

/**
 * Each island's largest realm, hour by hour on the shared clock: { times, series: [[{ key, n }]] }.
 * A tie keeps the realm already leading, so the lead changes hands only when someone passes it.
 */
export function leaderSeries(arch) {
  const times = [];
  for (let t = arch.startMs; t <= arch.endMs; t += HOUR_MS) times.push(t);
  if (times[times.length - 1] < arch.endMs) times.push(arch.endMs);
  const series = arch.islands.map((isl) => {
    let prev = null;
    return times.map((t) => {
      const prov = isl.h.power[frameAtMs(isl, t)]?.prov ?? {};
      let key = null, n = 0;
      for (const [k, v] of Object.entries(prov)) if (v > n) { key = k; n = v; }
      if (prev && prov[prev] === n) key = prev;
      prev = key;
      return { key, n };
    });
  });
  return { times, series };
}

// --- Telling it ---------------------------------------------------------------------------------

const short = (isl) => isl.name.replace(/^Isle of /, '');

/** The whole life in a few facts: first contact, unplugged stretches, whose landings broke through most. */
export function seaSummary(arch) {
  const first = arch.effects.find((f) => f.type === EventType.FOREIGN_FIRST_CONTACT) ?? null;
  const alone = arch.islands.flatMap((isl) => isl.clock.alone.map((w) => ({ idx: isl.idx, fromMs: w.fromMs, toMs: w.toMs })));
  const tried = new Map(), broke = new Map();
  for (const f of arch.effects) {
    if (!f.contested) continue;
    tried.set(f.from, (tried.get(f.from) ?? 0) + 1);
    if (f.broke) broke.set(f.from, (broke.get(f.from) ?? 0) + 1);
  }
  let best = null;
  for (const [k, n] of tried) {
    const b = broke.get(k) ?? 0;
    if (!best || b / n > best.broke / best.tried) best = { idx: k, broke: b, tried: n };
  }
  const busiest = [...arch.lanes].sort((x, y) => y.ships.length - x.ships.length)[0] ?? null;
  return { firstContactMs: first?.ms ?? null, alone, best, busiestLaneId: busiest?.id ?? null };
}

/** Records of the sea over the whole life: [{ label, ms|null, text }]. */
export function seaRecords(arch) {
  const I = arch.islands;
  const recs = [];
  const first = arch.effects.find((f) => f.type === EventType.FOREIGN_FIRST_CONTACT);
  if (first) recs.push({ label: 'First contact', ms: first.ms, text: `${short(I[first.from])}'s sails reach ${short(I[first.to])}` });
  const coast = new Map();
  for (const f of arch.effects) {
    if (!f.broke) continue;
    const k = `${f.to}:${f.region}`;
    const c = coast.get(k) ?? { n: 0, last: 0, to: f.to, region: f.region };
    c.n++; c.last = f.ms;
    coast.set(k, c);
  }
  const mc = [...coast.values()].sort((x, y) => y.n - x.n || x.last - y.last)[0];
  if (mc) recs.push({ label: 'Most raided coast', ms: mc.last, text: `${placeName(I[mc.to], mc.region)} on ${short(I[mc.to])}, broken into ${mc.n} times` });
  let ls = null;
  for (const l of arch.lanes) for (const s of l.silences) if (!ls || s.toMs - s.fromMs > ls.s.toMs - ls.s.fromMs) ls = { l, s };
  if (ls) recs.push({ label: 'Longest silence', ms: ls.s.toMs, text: `${short(I[ls.l.a])} ⇄ ${short(I[ls.l.b])}, ${fmtSpan(ls.s.toMs - ls.s.fromMs)}` });
  const per = (type, val) => {
    const m = new Map();
    for (const f of arch.effects) if (f.type === type) m.set(f.to, (m.get(f.to) ?? 0) + val(f));
    return [...m.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0];
  };
  const tech = per(EventType.TECH_REVERSE_ENGINEERED, (f) => f.magA);
  if (tech) recs.push({ label: 'Most craft copied', ms: null, text: `${short(I[tech[0]])}'s realms, tech +${tech[1]} from abroad` });
  const sch = per(EventType.RELIGIOUS_SCHISM, () => 1);
  if (sch) recs.push({ label: 'Most faiths split', ms: null, text: `${short(I[sch[0]])}, ${sch[1]} times by foreign ideas` });
  const strong = arch.effects.filter((f) => f.broke).sort((x, y) => y.magA - x.magA || x.ms - y.ms)[0];
  if (strong) recs.push({ label: 'Strongest landing', ms: strong.ms, text: `${short(I[strong.from])} on ${placeName(I[strong.to], strong.region)}, strength ${strong.magA} against ${strong.magB}` });
  // The realm that faced the sea longest: held a port, hour by hour.
  const faced = new Map();
  for (const l of arch.lanes) {
    for (const s of [l.a, l.b]) {
      const isl = I[s];
      for (let fi = 0; fi < isl.h.frames.length; fi++) {
        const pi = lastAtOrBefore(l.ports[s], isl.frameMs[fi].ms);
        if (pi < 0) continue;
        const fr = isl.h.frames[fi];
        const o = fr.owners[l.ports[s][pi].region];
        if (o >= FACTION_COUNT) continue;
        const k = `${s}|${o}:${fr.nameSeeds[o] >>> 0}`;
        faced.set(k, (faced.get(k) ?? 0) + 1);
      }
    }
  }
  const fl = [...faced.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0];
  if (fl) {
    const [s, key] = fl[0].split('|');
    recs.push({ label: 'Faced the sea longest', ms: null, text: `${shortRealmName(realmName(I[+s], key))} on ${short(I[+s])}, held a port for ${fl[1]} h` });
  }
  return recs;
}

/**
 * A lane's story: totals each way up to `ms`, landings look by look (bins) for its chart, and its
 * biggest moments (firsts, storms, reunions, silences, the fiercest stretch of raids each way).
 */
export function laneStory(arch, laneId, ms) {
  const lane = arch.lanes.find((l) => l.id === laneId);
  if (!lane) return null;
  const I = arch.islands;
  const { a, b } = lane;
  const step = arch.lookMs;
  const totals = (s) => {
    const shipsS = lane.ships.filter((x) => x.from === s && x.ms <= ms);
    const fx = lane.effects.filter((f) => f.from === s && f.ms <= ms);
    const land = fx.filter((f) => f.type === EventType.FOREIGN_EXPEDITION && f.contested);
    return {
      fleets: shipsS.filter((x) => x.kind === 'fleet').length,
      expeditions: shipsS.filter((x) => x.kind === 'expedition').length,
      plagueShips: shipsS.filter((x) => x.kind === 'plague').length,
      landed: land.length,
      broke: land.filter((f) => f.broke).length,
      schisms: fx.filter((f) => f.type === EventType.RELIGIOUS_SCHISM).length,
      plagues: fx.filter((f) => f.type === EventType.PLAGUE_OUTBREAK).length,
      tech: fx.filter((f) => f.type === EventType.TECH_REVERSE_ENGINEERED).reduce((n, f) => n + f.magA, 0),
    };
  };
  const bins = [];
  for (let t = arch.startMs; t < arch.endMs; t += step) {
    const fx = lane.effects.filter((f) => f.ms >= t && f.ms < t + step);
    const c = (s) => {
      const l = fx.filter((f) => f.from === s && f.type === EventType.FOREIGN_EXPEDITION && f.contested);
      return { broke: l.filter((f) => f.broke).length, held: l.filter((f) => !f.broke).length, schisms: fx.filter((f) => f.from === s && f.type === EventType.RELIGIOUS_SCHISM).length };
    };
    bins.push({ fromMs: t, toMs: Math.min(arch.endMs, t + step), A: c(a), B: c(b) });
  }
  const moments = [];
  for (const f of lane.effects) {
    if (f.type === EventType.FOREIGN_FIRST_CONTACT) {
      const key = realmKeyAt(I[f.to], f.ms, f.e.actorA);
      moments.push({ ms: f.ms, text: `First contact: sails from ${short(I[f.from])} reach ${key ? shortRealmName(realmName(I[f.to], key)) : 'the coast'} at ${placeName(I[f.to], f.region)}.` });
    } else if (f.type === EventType.SEA_LANE_STORM) {
      moments.push({ ms: f.ms, text: `Storms close the lane on ${short(I[f.to])}'s side.` });
    } else if (f.type === EventType.REUNION) {
      moments.push({ ms: f.ms, text: `${short(I[f.to])} sees ${short(I[f.from])}'s sails again at ${placeName(I[f.to], f.region)}.` });
    }
  }
  for (const s of lane.silences) moments.push({ ms: s.fromMs, text: `The lane falls silent for ${fmtSpan(s.toMs - s.fromMs)} (to ${fmtMs(s.toMs)}).` });
  for (const [s, o, k] of [[a, b, 'A'], [b, a, 'B']]) {
    const top = [...bins].sort((x, y) => y[k].broke - x[k].broke || x.fromMs - y.fromMs)[0];
    if (!top || top[k].broke === 0) continue;
    const where = [...new Set(lane.effects.filter((f) => f.from === s && f.broke && f.ms >= top.fromMs && f.ms < top.toMs).map((f) => placeName(I[o], f.region)))];
    moments.push({ ms: top.toMs, text: `${short(I[s])}'s fiercest raids: ${top[k].broke} of ${top[k].broke + top[k].held} landings broke through at ${where.slice(0, 2).join(' and ')}${where.length > 2 ? ' and beyond' : ''} (${fmtMs(top.fromMs)} to ${fmtMs(top.toMs)}).` });
  }
  moments.sort((x, y) => x.ms - y.ms);
  return { lane, totals: { [a]: totals(a), [b]: totals(b) }, bins, moments };
}
