// MOCK-UP (tasks.md Phase 0, 0.3): the archipelago, rebuilt from every island's tape.
// Not product code: it reads the real modules and computes what the archipelago view would show,
// so the designer can judge it on the real pulled worlds. 0.4 moves what survives review into src/.
//
// Per island: its history (buildWorldHistory), lineage, long view, mesh, and a wall clock that puts
// every tick on one real-time axis. Between islands: every ship each tape heard (PACKET records,
// which carry the sending realm and the sender's port) and every foreign event it caused (landings,
// schisms, tech copied, plague, storms, reunions, first contacts).

import { loadBalanceConfig, EventType, FACTION_COUNT, REGION_COUNT } from '../../../src/sim/index.js';
import { readTapeFile } from '../../../src/ui/tape_file.js';
import { buildWorldHistory } from '../../../src/ui/history.js';
import { buildLineage } from '../../../src/chronicler/lineage_tree.js';
import { buildLongView } from '../../../src/chronicler/long_view.js';
import { buildIslandMesh } from '../../../src/map/voronoi.js';
import { islandName } from '../../../src/chronicler/abroad.js';

export const TICK_MS = 30000;
export const HOUR_MS = 3600000;
const TAPE_REC_PACKET = 3;
const TAPE_REC_SESSION = 4;
const MSG = { 1: 'beacon', 2: 'fleet', 3: 'expedition', 5: 'plague' };

// Island colours: the island's frame on the map, its strand on the lanes, its stretch on the sea strip.
const ISLAND_COLORS = ['#c0573e', '#2f8f88', '#c9a23a', '#7a5ca8', '#5d7f3a', '#b0466f'];

const hex = (id) => (id >>> 0).toString(16).padStart(8, '0');

/**
 * Tick -> wall time for one island, from the base's clock anchors (a SESSION record with the real
 * time every 60 ticks). A Genesis catch-up is spread over the stretch the board was off, so the
 * island's world "runs alone" through it on the shared clock; that stretch is returned as `alone`.
 */
export function wallClock(records, endTick, nowMs, catchUps = []) {
  const bursts = catchUps.filter((c) => c && c.ticks > 0).map((c) => ({ tick: c.tick >>> 0, ticks: c.ticks >>> 0 }));
  const lived = (t) => {
    let n = t;
    for (const c of bursts) n -= Math.min(Math.max(t - c.tick, 0), c.ticks);
    return n;
  };
  const sessions = records.filter((r) => r?.type === TAPE_REC_SESSION).map((r) => ({
    tick: r.tick >>> 0, ms: (r.unixEpochSec >>> 0) * 1000, boot: ((r.flags ?? 0) & 0x02) !== 0 || ((r.flags ?? 0) & 0x01) === 0,
  }));
  const boots = [...new Set(sessions.filter((s) => s.boot).map((s) => s.tick))].sort((a, b) => a - b);
  if (!boots.length || boots[0] > 0) boots.unshift(0);
  const runs = boots.map((start, k) => ({ start, end: boots[k + 1] ?? Infinity, anchors: [] }));
  const runOf = (t) => { let k = 0; while (k + 1 < runs.length && runs[k + 1].start <= t) k++; return k; };
  for (const s of sessions) if (s.ms > 0) runs[runOf(s.tick)].anchors.push(s);
  runs[runOf(endTick)].anchors.push({ tick: endTick, ms: nowMs });
  for (const r of runs) r.anchors.sort((a, b) => a.tick - b.tick);
  // A run with no anchor borrows the next run's start (a short reboot), else the previous run's end.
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
  const alone = [];
  const spreads = [];
  for (const c of bursts) {
    const k = runOf(c.tick);
    const b = runs[k].start;
    if (k === 0) continue;
    const offStart = livedMs(b, k - 1); // the moment the board went dark, read off the run before
    const offEnd = livedMs(c.tick + c.ticks, k);
    if (offEnd > offStart) {
      spreads.push({ from: b, to: c.tick + c.ticks, fromMs: offStart, toMs: offEnd });
      alone.push({ fromMs: offStart, toMs: offEnd, ticks: c.ticks });
    }
  }
  const msAt = (t) => {
    for (const s of spreads) if (t >= s.from && t <= s.to) return s.fromMs + ((t - s.from) / (s.to - s.from)) * (s.toMs - s.fromMs);
    return livedMs(t);
  };
  return { msAt, alone };
}

function parsePacket(bytes) {
  if (!bytes || bytes.length < 20) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint16(0, true) !== 0x5443) return null;
  const msgType = bytes[3];
  const p = { msgType, src: v.getUint32(4, true) >>> 0, dst: v.getUint32(8, true) >>> 0 };
  if ((msgType === 2 || msgType === 3) && bytes.length >= 34) {
    p.realmSlot = bytes[20];
    p.port = bytes[32];
    p.regiment = v.getUint16(22, true);
  }
  return p;
}

const FOREIGN = new Set([
  EventType.FOREIGN_FIRST_CONTACT, EventType.FOREIGN_EXPEDITION, EventType.TECH_REVERSE_ENGINEERED,
  EventType.SEA_LANE_STORM, EventType.REUNION, EventType.PLAGUE_OUTBREAK, EventType.RELIGIOUS_SCHISM,
]);

/** The last index i with arr[i].ms <= ms (arr sorted by ms), or -1. */
export function lastAtOrBefore(arr, ms, key = 'ms') {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][key] <= ms) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/**
 * @param {Array<{file, label}>} sources  tape files (one per island) and the board's short name
 * @returns the archipelago: islands, contacts, lanes, span
 */
export async function loadArchipelago(sources, { onProgress = () => {} } = {}) {
  const config = await loadBalanceConfig(new URL('../../../balance.json', import.meta.url));
  const islands = [];
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    onProgress(`Replaying ${src.label} (${i + 1} of ${sources.length})`);
    const json = await (await fetch(`../../../${src.file}`, { cache: 'no-store' })).json();
    const tape = readTapeFile(json);
    const nowMs = (tape.epochSec || Math.floor(Date.now() / 1000)) * 1000;
    const h = await buildWorldHistory({ config, seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, nowEpochMs: nowMs });
    const lineage = buildLineage({ ledger: h.ledger, events: h.events, stateView: h.state });
    const clock = wallClock(tape.records, h.tick, nowMs, h.catchUps);
    const view = buildLongView(h, lineage, { fmtTick: (t) => fmtMs(clock.msAt(t)) });
    islands.push({
      idx: i, file: src.file, label: src.label, boardId: tape.boardId >>> 0, id: hex(tape.boardId),
      name: islandName(tape.boardId).replace(/^the /, ''), tape, h, lineage, view, clock,
      mesh: buildIslandMesh(h.state),
      frameMs: h.frames.map((f) => clock.msAt(f.tick)),
      frameMsObj: h.frames.map((f) => ({ ms: clock.msAt(f.tick) })),
      color: ISLAND_COLORS[i % ISLAND_COLORS.length],
    });
  }
  // Fixed spots: in board-id order, so the layout is the same on every visit.
  islands.sort((a, b) => a.boardId - b.boardId);
  islands.forEach((isl, i) => { isl.idx = i; isl.color = ISLAND_COLORS[i]; });
  const byBoard = new Map(islands.map((isl) => [isl.boardId, isl.idx]));

  // --- Contacts, read at the receiving end ---------------------------------------------------
  const heard = [];  // beacons: { ms, from, to } (word on the wind, not ships)
  const ships = [];   // { ms, from, to, kind, realmSlot, port (the sender's port for the receiver) }
  const effects = []; // { ms, from, to, type, region (the receiver's port), broke, magA, magB, defender }
  for (const isl of islands) {
    for (const r of isl.tape.records) {
      if (r?.type !== TAPE_REC_PACKET) continue;
      const p = parsePacket(r.packetBytes);
      if (!p || !byBoard.has(p.src) || p.src === isl.boardId) continue;
      // A tape also holds packets it overheard for other islands; the sim ignores those (archipelago.js).
      if (p.dst !== isl.boardId && p.dst !== 0xFFFFFFFF) continue;
      if (p.msgType === 1) { heard.push({ ms: isl.clock.msAt(r.tick), from: byBoard.get(p.src), to: isl.idx }); continue; }
      ships.push({ ms: isl.clock.msAt(r.tick), from: byBoard.get(p.src), to: isl.idx, kind: MSG[p.msgType] ?? 'other', realmSlot: p.realmSlot, port: p.port, regiment: p.regiment });
    }
    for (const e of isl.h.events) {
      if (!FOREIGN.has(e.eventType)) continue;
      const actor = e.eventType === EventType.FOREIGN_EXPEDITION ? e.actorA : e.actorB;
      if (actor < 0xF0 || actor === 0xFF) continue;
      const board = isl.h.slotToBoard.get(actor & 0x0F);
      if (!byBoard.has(board)) continue;
      const fx = { ms: isl.clock.msAt(e.tick), tick: e.tick, from: byBoard.get(board), to: isl.idx, type: e.eventType, region: e.regionId, magA: e.magA, magB: e.magB, e };
      if (e.eventType === EventType.FOREIGN_EXPEDITION) {
        fx.contested = e.actorB < FACTION_COUNT;
        fx.broke = fx.contested && e.magA > e.magB;
        fx.defenderSlot = e.actorB;
      }
      if (e.eventType === EventType.RELIGIOUS_SCHISM || e.eventType === EventType.TECH_REVERSE_ENGINEERED) fx.realmSlot = e.actorA;
      effects.push(fx);
    }
  }
  ships.sort((a, b) => a.ms - b.ms);
  heard.sort((a, b) => a.ms - b.ms);
  effects.sort((a, b) => a.ms - b.ms);

  // --- Lanes: one per pair; each side's port over time, from the other side's tape --------------
  const lanes = [];
  for (let a = 0; a < islands.length; a++) {
    for (let b = a + 1; b < islands.length; b++) {
      const portA = ships.filter((s) => s.from === a && s.to === b && s.port !== undefined && s.port < REGION_COUNT).map((s) => ({ ms: s.ms, region: s.port, realmSlot: s.realmSlot }));
      const portB = ships.filter((s) => s.from === b && s.to === a && s.port !== undefined && s.port < REGION_COUNT).map((s) => ({ ms: s.ms, region: s.port, realmSlot: s.realmSlot }));
      const all = ships.filter((s) => (s.from === a && s.to === b) || (s.from === b && s.to === a));
      if (!all.length) continue;
      // Silences: gaps with no word either way (no ship, no beacon) longer than two hours (display only).
      const word = [...all, ...heard.filter((s) => (s.from === a && s.to === b) || (s.from === b && s.to === a))].sort((x, y) => x.ms - y.ms);
      const silences = [];
      for (let i = 1; i < word.length; i++) if (word[i].ms - word[i - 1].ms > 2 * HOUR_MS) silences.push({ fromMs: word[i - 1].ms, toMs: word[i].ms });
      lanes.push({ id: `${a}-${b}`, a, b, ports: { [a]: portA, [b]: portB }, ships: all, effects: effects.filter((f) => (f.from === a && f.to === b) || (f.from === b && f.to === a)), silences });
    }
  }

  const startMs = Math.min(...islands.map((i) => i.frameMs[0]));
  const endMs = Math.max(...islands.map((i) => i.frameMs[i.frameMs.length - 1]));
  return { islands, ships, effects, lanes, startMs, endMs };
}

// --- Reading the archipelago at a moment ------------------------------------------------------

/** The island's frame at wall time `ms` (its first frame before it began). */
export function frameAtMs(isl, ms) {
  return Math.max(0, lastAtOrBefore(isl.frameMsObj, ms));
}

/** A realm key on island `isl` at `ms` for faction slot `slot`. */
export function realmKeyAt(isl, ms, slot) {
  if (slot === undefined || slot >= FACTION_COUNT) return null;
  const fr = isl.h.frames[frameAtMs(isl, ms)];
  return `${slot}:${fr.nameSeeds[slot] >>> 0}`;
}

export function realmName(isl, key) {
  return isl.lineage.realms.get(key)?.name ?? isl.h.realms.find((r) => r.key === key)?.name ?? 'an unknown realm';
}

/** Is island `isl` running alone (unplugged, caught up later) at `ms`? */
export function aloneAt(isl, ms) {
  return isl.clock.alone.find((w) => ms >= w.fromMs && ms <= w.toMs) ?? null;
}

// --- The two strips ---------------------------------------------------------------------------

/** About 30 looks over the whole span, whole hours (as the island strip). */
export function lookMs(arch) {
  return Math.max(HOUR_MS, Math.round((arch.endMs - arch.startMs) / 30 / HOUR_MS) * HOUR_MS);
}

/** Runs of one leader over two or more looks are an age; one-look runs between them are turmoil. */
function agesFromLooks(looks) {
  const runs = [];
  for (const l of looks) {
    const last = runs[runs.length - 1];
    if (last && last.key === l.key) { last.toMs = l.toMs; last.looks++; } else runs.push({ fromMs: l.fromMs, toMs: l.toMs, key: l.key, looks: 1, info: l.info });
  }
  const ages = [];
  for (const r of runs) {
    const turmoil = r.key !== 'calm' && (r.looks < 2 || r.key === null);
    const last = ages[ages.length - 1];
    if (turmoil && last?.turmoil) { last.toMs = r.toMs; continue; }
    ages.push({ fromMs: r.fromMs, toMs: r.toMs, key: turmoil ? null : r.key, turmoil, info: r.info });
  }
  return ages;
}

/** Who held the sea: the island whose landings broke through most in each look; 'calm' if none did. */
export function seaAges(arch) {
  const step = lookMs(arch);
  const looks = [];
  for (let t = arch.startMs; t < arch.endMs; t += step) {
    const to = Math.min(arch.endMs, t + step);
    const n = new Map();
    for (const f of arch.effects) if (f.ms >= t && f.ms < to && f.broke) n.set(f.from, (n.get(f.from) ?? 0) + 1);
    let key = 'calm', best = 0;
    for (const [k, v] of n) if (v > best) { key = k; best = v; }
    looks.push({ fromMs: t, toMs: to, key });
  }
  return agesFromLooks(looks);
}

/** The largest realm anywhere in the archipelago, look by look. */
export function landAges(arch) {
  const step = lookMs(arch);
  const looks = [];
  for (let t = arch.startMs; t < arch.endMs; t += step) {
    const to = Math.min(arch.endMs, t + step);
    let key = null, best = 0, info = null;
    for (const isl of arch.islands) {
      const fi = frameAtMs(isl, to);
      for (const [k, v] of Object.entries(isl.h.power[fi]?.prov ?? {})) if (v > best) { best = v; key = `${isl.idx}|${k}`; info = { isl: isl.idx, key: k, n: v }; }
    }
    looks.push({ fromMs: t, toMs: to, key, info });
  }
  return agesFromLooks(looks);
}

// --- Time labels --------------------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function fmtMs(ms) {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function fmtSpan(ms) {
  const h = ms / HOUR_MS;
  if (h < 1) return `${Math.round(ms / 60000)} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${(h / 24).toFixed(1)} days`;
}
