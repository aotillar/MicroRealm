// Tiny Civilizations — tape files: one format for board docks and desktop worlds.
//
// A tape file is the JSON that scripts/soak/tape_dump.py writes when a board docks:
//   { pc_epoch_sec, world_state_hex, tape_chunks_hex: [...], ... }
// Each chunk is a TAPE_CHUNK wire payload (8-byte chunk header + records), the same
// bytes the board streams over USB. `npm run world` writes the same format, so the
// dashboard, tape_report.mjs and the tests read desktop worlds and board days alike.

import { crc16Ccitt } from '../sim/math.js';
import { WorldStateView } from '../sim/state.js';
import { EventType } from '../sim/constants.js';
import { ArchipelagoNode } from '../sim/archipelago.js';
import { parseTapeChunkPayload, TapeRecordType } from './cobs.js';

const CHUNK_HEADER = 8;
const RECORD_HEADER = 8;
const MAX_CHUNK_BYTES = 4000; // under WIRE_MAX_PAYLOAD (4,096)

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => {
  const out = new Uint8Array(hex.length >>> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
};

/** Encode one parsed-style record (as `parseTapeChunkPayload` returns) into its payload bytes. */
function recordPayload(rec) {
  switch (rec.type) {
    case TapeRecordType.EVENT: {
      const e = rec.event;
      const p = new Uint8Array(16);
      const v = new DataView(p.buffer);
      v.setUint32(0, e.tick >>> 0, true);
      p[4] = e.eventType & 0xff;
      p[5] = ((e.salience & 0x0f) | ((e.causeTag & 0x0f) << 4)) & 0xff;
      p[6] = e.actorA & 0xff;
      p[7] = e.actorB & 0xff;
      p[8] = e.regionId & 0xff;
      p[9] = e.eraId & 0xff;
      v.setInt16(10, e.magA | 0, true);
      v.setInt16(12, e.magB | 0, true);
      v.setUint16(14, e.auxRef & 0xffff, true);
      return p;
    }
    case TapeRecordType.NOISE: {
      const p = new Uint8Array(4);
      new DataView(p.buffer).setUint32(0, rec.rfWord >>> 0, true);
      return p;
    }
    case TapeRecordType.TEMP:
      return Uint8Array.of(rec.tempC & 0xff, rec.baselineC & 0xff, rec.deltaC & 0xff, 0);
    case TapeRecordType.SESSION: {
      const p = new Uint8Array(12);
      const v = new DataView(p.buffer);
      p[0] = rec.reasonBoot & 0xff;
      p[1] = rec.flags & 0xff;
      v.setUint32(4, rec.unixEpochSec >>> 0, true);
      v.setUint32(8, rec.sessionIndex >>> 0, true);
      return p;
    }
    case TapeRecordType.PACKET:
      return new Uint8Array(rec.packetBytes);
    default:
      throw new Error(`unknown tape record type ${rec.type}`);
  }
}

/** Encode records into TAPE_CHUNK payloads (record CRC-16 as on the board). */
export function encodeTapeChunks(records) {
  const chunks = [];
  let parts = [];
  let size = CHUNK_HEADER;
  const flush = (eof) => {
    const buf = new Uint8Array(size);
    const v = new DataView(buf.buffer);
    v.setUint32(0, chunks.length, true);
    v.setUint16(4, eof ? 1 : 0, true);
    v.setUint16(6, parts.length, true);
    let off = CHUNK_HEADER;
    for (const part of parts) {
      buf.set(part, off);
      off += part.length;
    }
    chunks.push(buf);
    parts = [];
    size = CHUNK_HEADER;
  };
  for (const rec of records) {
    const payload = recordPayload(rec);
    const raw = new Uint8Array(RECORD_HEADER + payload.length);
    const v = new DataView(raw.buffer);
    raw[0] = rec.type;
    raw[1] = payload.length;
    v.setUint32(4, rec.tick >>> 0, true);
    raw.set(payload, RECORD_HEADER);
    const crcBuf = new Uint8Array(6 + payload.length);
    crcBuf[0] = rec.type;
    crcBuf[1] = payload.length;
    crcBuf.set(raw.subarray(4, 8), 2);
    crcBuf.set(payload, 6);
    v.setUint16(2, crc16Ccitt(crcBuf, 0, crcBuf.length), true);
    if (size + raw.length > MAX_CHUNK_BYTES) flush(false);
    parts.push(raw);
    size += raw.length;
  }
  flush(true);
  return chunks;
}

/** Build a tape-file object (same shape as tape_dump.py output). */
export function buildTapeFile({ records, worldState, epochSec = Math.floor(Date.now() / 1000), source = 'desktop' }) {
  return {
    source,
    pc_epoch_sec: epochSec,
    clock_sent: true,
    tape_eof: true,
    framing_errors: 0,
    telemetry: null,
    world_state_hex: toHex(worldState.bytes),
    tape_chunks_hex: encodeTapeChunks(records).map(toHex),
  };
}

/**
 * Read a tape file (board dock or desktop world).
 * @returns {{ records, worldState, seed, boardId, tick, epochSec, source }}
 */
export function readTapeFile(json) {
  const records = [];
  let lastSeq = -1;
  for (const hex of json.tape_chunks_hex ?? []) {
    const parsed = parseTapeChunkPayload(fromHex(hex));
    if (!parsed || parsed.chunkSeq === lastSeq) continue; // skip a resent chunk
    lastSeq = parsed.chunkSeq;
    records.push(...parsed.records);
  }
  const worldState = new WorldStateView(fromHex(json.world_state_hex).buffer);
  return {
    records,
    worldState,
    seed: worldState.getWorldSeed(),
    boardId: worldState.getBoardId(),
    tick: worldState.getTick(),
    epochSec: json.pc_epoch_sec ?? 0,
    source: json.source ?? 'board',
  };
}

/** The tape records a replay applies as inputs, in tape order (schemas.md §5.4). */
export function isReplayInput(rec) {
  return (
    rec.type === TapeRecordType.NOISE ||
    rec.type === TapeRecordType.ENV ||
    rec.type === TapeRecordType.PACKET ||
    (rec.type === TapeRecordType.EVENT && rec.event && rec.event.eventType === EventType.LONG_NIGHT)
  );
}

/**
 * Apply one replay input to a SimEngine at the current tick. A PACKET goes to the
 * sea-lanes node's inbox only (drained inside the next step, as live); without a
 * node it's ignored.
 */
export function applyReplayInput(engine, rec, node = null) {
  if (rec.type === TapeRecordType.NOISE) engine.mixEntropy(rec.rfWord >>> 0);
  else if (rec.type === TapeRecordType.ENV) engine.setExternalTempDelta(rec.deltaC | 0);
  else if (rec.type === TapeRecordType.PACKET) {
    if (node) node.receivePacket(rec.packetBytes);
  } else engine.applyLongNight(rec.event.magA, rec.event.magB);
}

/** The board's sea-lanes node, as `app_main` builds it (firmware/main/main.cpp). */
export const BOARD_NODE_OPTIONS = Object.freeze({
  beaconInterval: 24,
  missionInterval: 36,
  allowCatchUp: true,
  maxCatchUpTicks: 20000,
  deferredCatchUp: true,
});
/** Ticks per Genesis catch-up chunk (`step_catch_up_chunk(50)` in sim_task and boot replay). */
export const CATCH_UP_CHUNK_TICKS = 50;

/**
 * Rebuild a world from seed + tape exactly the way the board lived it (schemas.md
 * §5.4, `apply_replay_input` / `replay_advance` in main.cpp): the engine gets the
 * board's sea-lanes node with TX muted (those packets went out live), every input
 * is applied at its tick before that tick's step, and a pending Genesis catch-up
 * runs in 50-tick chunks instead of a regular step.
 *
 *   const replay = new TapeReplay(engine, records);
 *   replay.advanceTo(boardTick);   // engine now matches the board's snapshot
 */
export class TapeReplay {
  constructor(engine, records = [], { onStep = null } = {}) {
    this.engine = engine;
    this.node = new ArchipelagoNode(engine, { ...BOARD_NODE_OPTIONS, transport: { send() {} } });
    engine.attachArchipelago(this.node);
    // Only the current world: a GENESIS session (flags 0) starts a new one, and
    // anything before the last of them belongs to an earlier world (`history.md` 3.4).
    const recs = records ?? [];
    let start = 0;
    for (let k = 0; k < recs.length; k++) {
      if (recs[k] && recs[k].type === TapeRecordType.SESSION && (recs[k].flags ?? 0) === 0) start = k;
    }
    this.inputs = recs.slice(start).filter(isReplayInput);
    this.onStep = onStep;
    this._i = 0;
    /**
     * Genesis catch-ups this replay ran, oldest first: `{ tick, ticks }` = the ticks
     * [tick, tick + ticks) were stepped in one burst (the board runs them in minutes),
     * not 30 s apart. `buildClockMapper` needs them to time a young island's past (2.14).
     */
    this.catchUps = [];
  }

  get tick() {
    return this.engine.state.getTick();
  }

  /** Apply the inputs recorded at the current tick (live, none are recorded while a catch-up is pending). */
  applyDue() {
    if (this.node.pendingCatchUpTicks > 0) return;
    const inputs = this.inputs;
    const t = this.tick;
    while (this._i < inputs.length && inputs[this._i].tick < t) this._i++; // predates this run
    while (this._i < inputs.length && inputs[this._i].tick === t) {
      applyReplayInput(this.engine, inputs[this._i++], this.node);
    }
  }

  /** Apply the inputs due at the current tick, then advance one step or one catch-up chunk. */
  advanceOne() {
    if (this.node.pendingCatchUpTicks > 0) {
      this.node.stepCatchUpChunk(CATCH_UP_CHUNK_TICKS);
    } else {
      this.applyDue();
      this.engine.step();
      const queued = this.node.pendingCatchUpTicks;
      if (queued > 0) this.catchUps.push({ tick: this.tick, ticks: queued });
    }
    if (this.onStep) this.onStep(this.tick);
    return this.tick;
  }

  /**
   * Run until the engine reaches `target`, then apply that tick's inputs too: a
   * board snapshot at a wake tick already holds its Long Night, and any other input
   * stamped `target` only exists if the board went on to step past it.
   */
  advanceTo(target) {
    const end = target >>> 0;
    while (this.tick < end) this.advanceOne();
    this.applyDue();
    return this.tick;
  }
}
