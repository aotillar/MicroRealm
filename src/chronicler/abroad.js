// Tiny Civilizations — News from Abroad (tasks.md 2.10).
//
// What other islands did to this world, from two sources the tape already holds:
//   - the foreign events the sea lanes emit (first contact, expeditions, reverse-
//     engineered tech, foreign plagues and schisms, storms, reunions), which name
//     the other island by its sea-lane slot (actor 0xF0 | slot);
//   - the PACKET records themselves, which carry the sender's board id and the
//     message type (trade fleets, expeditions, culture plagues, beacons).
// The slot -> board id map comes from the replay's ArchipelagoNode when there is
// one, else from the tape (slots are handed out in order of first BEACON).

import { EventType, FACTION_COUNT, REGION_COUNT } from '../sim/constants.js';
import { getFactionName, getRegionName, hashU32 } from './names.js';
import { namesAt } from './lineage.js';

const TICKS_PER_HOUR = 120;
const TAPE_REC_PACKET = 3;

const MSG = { 1: 'beacon', 2: 'trade fleet', 3: 'expedition', 4: 'envoy', 5: 'culture plague', 6: 'relay', 7: 'ack' };

const ISLE_HEADS = ['Ar', 'Bel', 'Cor', 'Dun', 'El', 'Fal', 'Gal', 'Hy', 'Ith', 'Kel', 'Lor', 'Mor',
  'Nor', 'Or', 'Pel', 'Quel', 'Ral', 'Sel', 'Tor', 'Ul', 'Val', 'Wyn', 'Yr', 'Zan'];
const ISLE_TAILS = ['wen', 'dor', 'ys', 'ara', 'oth', 'mere', 'un', 'ia', 'ane', 'ost', 'el', 'ith'];

export const FOREIGN_EVENT_TYPES = new Set([
  EventType.FOREIGN_FIRST_CONTACT,
  EventType.FOREIGN_EXPEDITION,
  EventType.TECH_REVERSE_ENGINEERED,
  EventType.SEA_LANE_STORM,
  EventType.REUNION,
  EventType.PLAGUE_OUTBREAK,
  EventType.RELIGIOUS_SCHISM,
]);

const hex = (id) => (id >>> 0).toString(16).padStart(8, '0');

/**
 * A stable name for another island. `labels` (from islands.json) maps a board id in
 * hex ("d8cddd3c") to the name its owner uses, e.g. "WROOM 2".
 */
export function islandName(boardId, labels = null) {
  const key = hex(boardId);
  if (labels && labels[key]) return labels[key];
  if (!boardId) return 'a distant island';
  const h = hashU32(boardId >>> 0);
  return `the Isle of ${ISLE_HEADS[h % ISLE_HEADS.length]}${ISLE_TAILS[(h >>> 8) % ISLE_TAILS.length]}`;
}

/**
 * One line for an island in a base station's index (tasks.md 3.12), e.g.
 * "WROOM 2 (d8cddd3c) · tick 7272 · synced 08:55 today". `entry` is a
 * `parseBaseIndexPayload` entry.
 */
export function describeBaseIsland(entry, labels = null, nowEpochMs = Date.now()) {
  const id = hex(entry.boardId);
  const name = islandName(entry.boardId, labels);
  let synced = 'never synced';
  if (entry.lastSyncUnix > 0) {
    const d = new Date(entry.lastSyncUnix * 1000);
    const n = new Date(nowEpochMs);
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const ago = Math.round((day(n) - day(d)) / 86400000);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    synced = `synced ${hm} ${ago <= 0 ? 'today' : ago === 1 ? 'yesterday' : d.toLocaleDateString([], { weekday: 'short' })}`;
  }
  return `${name} (${id}) · tick ${entry.snapshotTick} · ${synced}`;
}

// A landing (FOREIGN_EXPEDITION): magA is the force that came ashore, magB the defence it met:
// garrison + walls + terrain, raised on home soil (archipelago.js). It is a strength, not a
// head count. A force above the defence plunders the province; otherwise it is thrown back.
const landingBroke = (e) => e.actorB < FACTION_COUNT && e.magA > e.magB;
function landingOutcome(e, realm, past = false) {
  if (e.actorB >= FACTION_COUNT) return '';
  const who = `${realm(e.actorB, e.tick)}'s defence (strength ${e.magB})`;
  if (past) return landingBroke(e) ? ` broke ${who}` : ` was thrown back by ${who}`;
  return landingBroke(e) ? `, breaks ${who} and carries off plunder` : ` and is thrown back by ${who}`;
}

const BROADCAST = 0xFFFFFFFF;

/**
 * A PACKET record's header, and for a fleet or an expedition the sending realm (payload byte 0),
 * its strength and the sender's port for this island (payload byte 12; archipelago.js
 * _sendMissionToPeer). Null if it isn't an archipelago packet.
 */
export function readPacket(bytes) {
  if (!bytes || bytes.length < 20) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint16(0, true) !== 0x5443) return null;
  const p = { msgType: bytes[3], src: v.getUint32(4, true) >>> 0, dst: v.getUint32(8, true) >>> 0 };
  if ((p.msgType === 2 || p.msgType === 3) && bytes.length >= 34) {
    p.realmSlot = bytes[20];
    p.regiment = v.getUint16(22, true);
    p.port = bytes[32];
  }
  return p;
}

/**
 * Was this packet for the board whose tape holds it? A tape also records packets the board
 * overheard on their way to another island; the sim ignores those (archipelago.js), and so
 * must everything that counts what an island received.
 */
export function packetIsFor(p, boardId) {
  return p.dst === BROADCAST || p.dst === (boardId >>> 0);
}
const parsePacket = readPacket;

/**
 * Sea-lane slot -> board id, rebuilt from the tape: the node gives a slot to each new
 * board at its first BEACON, in order. (Only records after the last GENESIS count.)
 */
export function peerSlotsFromTape(records = [], localBoardId = 0) {
  let start = 0;
  for (let i = 0; i < records.length; i++) {
    if (records[i]?.type === 4 && (records[i].flags ?? 0) === 0) start = i;
  }
  const slots = new Map();
  const seen = new Set();
  for (let i = start; i < records.length; i++) {
    const r = records[i];
    if (r?.type !== TAPE_REC_PACKET) continue;
    const p = parsePacket(r.packetBytes);
    if (!p || p.src === 0 || p.src === localBoardId || seen.has(p.src) || p.msgType !== 1) continue;
    seen.add(p.src);
    slots.set(slots.size, p.src);
  }
  return slots;
}

/** Map from a replay's ArchipelagoNode (exact), when one is at hand. */
export function peerSlotsFromNode(node) {
  const slots = new Map();
  if (!node || typeof node.getPeers !== 'function') return slots;
  for (const p of node.getPeers()) slots.set(p.slot, p.boardId >>> 0);
  return slots;
}

function slotOf(actor) {
  return actor >= 0xF0 && actor !== 0xFF ? actor & 0x0F : -1;
}

/**
 * @param {object} o
 * @param {Array} o.events    HistEvents in the window (extractEventsFromPool shape)
 * @param {Array} o.records   tape records (for PACKET counts)
 * @param {number} o.sinceTick, o.untilTick
 * @param {Map} o.slotToBoard
 * @returns {{ islands: Array, items: Array }}
 */
export function buildNewsFromAbroad({
  events = [],
  records = [],
  sinceTick = 0,
  untilTick = 0xFFFFFFFF,
  slotToBoard = new Map(),
  labels = null,
  stateView,
  ledger = null,
  worldSeed = 0,
  clockMapper = null,
}) {
  const islands = new Map();
  const island = (boardId) => {
    if (!islands.has(boardId)) {
      islands.set(boardId, {
        boardId, name: islandName(boardId, labels), id: hex(boardId),
        packets: {}, expeditions: 0, techGained: 0, plagues: 0, schisms: 0, storms: 0, reunions: 0,
        firstContactTick: null, lastHeardTick: null,
      });
    }
    return islands.get(boardId);
  };
  const when = (t) => (clockMapper ? clockMapper.formatTickTime(t) : `tick ${t}`);
  const realm = (f, t) => (f < FACTION_COUNT ? getFactionName(namesAt(ledger, stateView, t), f) : 'the coast');
  const place = (r) => (r < REGION_COUNT ? getRegionName(worldSeed, r) : 'the open sea');

  const localBoardId = stateView?.getBoardId?.() ?? null;
  for (const r of records) {
    if (r?.type !== TAPE_REC_PACKET || r.tick < sinceTick || r.tick > untilTick) continue;
    const p = parsePacket(r.packetBytes);
    if (!p || p.src === 0) continue;
    if (localBoardId !== null && !packetIsFor(p, localBoardId)) continue; // overheard, for another island
    const isl = island(p.src);
    const kind = MSG[p.msgType] ?? `type ${p.msgType}`;
    isl.packets[kind] = (isl.packets[kind] ?? 0) + 1;
    isl.lastHeardTick = r.tick;
  }

  const items = [];
  for (const e of events) {
    if (!FOREIGN_EVENT_TYPES.has(e.eventType) || e.tick < sinceTick || e.tick > untilTick) continue;
    const slot = e.eventType === EventType.FOREIGN_EXPEDITION ? slotOf(e.actorA) : slotOf(e.actorB);
    if (slot < 0) continue; // a home-grown plague or schism
    const boardId = slotToBoard.get(slot) ?? 0;
    const isl = island(boardId);
    const name = isl.name;
    let text = '';
    switch (e.eventType) {
      case EventType.FOREIGN_FIRST_CONTACT:
        isl.firstContactTick = e.tick;
        text = `First contact: sails from ${name} reach ${realm(e.actorA, e.tick)} at ${place(e.regionId)}.`;
        break;
      case EventType.FOREIGN_EXPEDITION:
        isl.expeditions++;
        text = `An expedition from ${name} (strength ${e.magA}) lands at ${place(e.regionId)}` + landingOutcome(e, realm) + '.';
        break;
      case EventType.TECH_REVERSE_ENGINEERED:
        isl.techGained += e.magA;
        text = `${realm(e.actorA, e.tick)} copies ${name}'s craft at ${place(e.regionId)}: tech +${e.magA}, now ${e.magB}.`;
        break;
      case EventType.PLAGUE_OUTBREAK:
        isl.plagues++;
        text = `A sickness carried from ${name} breaks out at ${place(e.regionId)} (plague load ${e.magA}).`;
        break;
      case EventType.RELIGIOUS_SCHISM:
        isl.schisms++;
        text = `Ideas from ${name} split the faith of ${realm(e.actorA, e.tick)} at ${place(e.regionId)} (unrest ${e.magA}).`;
        break;
      case EventType.SEA_LANE_STORM:
        isl.storms++;
        text = `Storms close the sea lane to ${name}: no word for ${Math.round(e.magA / TICKS_PER_HOUR * 10) / 10} h.`;
        break;
      case EventType.REUNION:
        isl.reunions++;
        text = `The lane to ${name} reopens at ${place(e.regionId)}; ${realm(e.actorA, e.tick)} sees its sails again.`;
        break;
      default:
        break;
    }
    if (text) items.push({ tick: e.tick, timeLabel: when(e.tick), eventType: e.eventType, boardId, text, e, name });
  }
  items.sort((a, b) => a.tick - b.tick);
  const folded = foldRepeats(items, { when, realm, place });

  const list = [...islands.values()].filter((i) => i.boardId !== 0 || items.some((x) => x.boardId === 0));
  for (const i of list) {
    const p = i.packets;
    const parts = [];
    if (p['trade fleet']) parts.push(`${p['trade fleet']} trade fleet${p['trade fleet'] === 1 ? '' : 's'}`);
    if (p.expedition) parts.push(`${p.expedition} expedition${p.expedition === 1 ? '' : 's'}`);
    if (p['culture plague']) parts.push(`${p['culture plague']} plague ship${p['culture plague'] === 1 ? '' : 's'}`);
    if (p.beacon) parts.push(`${p.beacon} beacon${p.beacon === 1 ? '' : 's'}`);
    const effects = [];
    if (i.techGained) effects.push(`+${i.techGained} tech copied`);
    if (i.schisms) effects.push(`${i.schisms} schism${i.schisms === 1 ? '' : 's'}`);
    if (i.plagues) effects.push(`${i.plagues} plague${i.plagues === 1 ? '' : 's'}`);
    if (i.storms) effects.push(`${i.storms} storm${i.storms === 1 ? '' : 's'}`);
    if (i.reunions) effects.push(`${i.reunions} reunion${i.reunions === 1 ? '' : 's'}`);
    i.summary = `${i.name} (board ${i.id}): ${parts.length ? parts.join(', ') : 'no ships'}${effects.length ? `; ${effects.join(', ')}` : ''}.`;
  }
  return { islands: list, items: folded };
}

// Kinds that repeat all day between neighbours and fold into one line (tasks.md 2.15).
// First contacts, storms and reunions are rare and stay one line each.
const FOLDABLE = new Set([
  EventType.FOREIGN_EXPEDITION,
  EventType.TECH_REVERSE_ENGINEERED,
  EventType.PLAGUE_OUTBREAK,
  EventType.RELIGIOUS_SCHISM,
]);

/**
 * Fold repeats: the same kind of news from one island at one place, to the same realm,
 * becomes a single line with a count and the time it started, dated at the latest.
 * A single occurrence keeps its own wording. Items come back oldest-latest first.
 */
function foldRepeats(items, { when, realm, place }) {
  const groups = new Map();
  const out = [];
  for (const it of items) {
    const e = it.e;
    const target = e.eventType === EventType.FOREIGN_EXPEDITION ? e.actorB : e.actorA;
    const key = FOLDABLE.has(e.eventType) ? `${it.boardId}:${e.eventType}:${e.regionId}:${realm(target, e.tick)}` : null;
    const g = key !== null ? groups.get(key) : null;
    if (g) {
      g.all.push(it);
      continue;
    }
    const fresh = { all: [it] };
    if (key !== null) groups.set(key, fresh);
    out.push(fresh);
  }
  const lines = out.map(({ all }) => {
    const last = all[all.length - 1];
    const strip = ({ e, name, ...rest }) => rest;
    if (all.length === 1) return strip(last);
    const first = all[0];
    const n = all.length;
    const e = last.e;
    const since = `since ${first.timeLabel}`;
    let text;
    switch (e.eventType) {
      case EventType.FOREIGN_EXPEDITION:
      {
        const contested = all.filter((i) => i.e.actorB < FACTION_COUNT);
        const broke = contested.filter((i) => landingBroke(i.e)).length;
        const tally = contested.length === 0 ? '' : broke === 0 ? ', all thrown back' : broke === contested.length ? ', every one breaking through' : `, ${broke} breaking through`;
        text = `${n} expeditions from ${last.name} landed at ${place(e.regionId)} ${since}${tally}` +
          (e.actorB < FACTION_COUNT ? `; the last (strength ${e.magA})${landingOutcome(e, realm, true)}.` : '.');
      }
        break;
      case EventType.TECH_REVERSE_ENGINEERED:
        text = `${realm(e.actorA, e.tick)} copied ${last.name}'s craft ${n} times at ${place(e.regionId)} ${since}: tech now ${e.magB}.`;
        break;
      case EventType.PLAGUE_OUTBREAK:
        text = `Sickness carried from ${last.name} broke out ${n} times at ${place(e.regionId)} ${since} (latest plague load ${e.magA}).`;
        break;
      default: // RELIGIOUS_SCHISM
        text = `Ideas from ${last.name} split the faith of ${realm(e.actorA, e.tick)} at ${place(e.regionId)} ${n} times ${since} (unrest now ${e.magA}).`;
        break;
    }
    return { ...strip(last), text, count: n, firstTick: first.tick, firstTimeLabel: first.timeLabel };
  });
  lines.sort((a, b) => a.tick - b.tick);
  return lines;
}
