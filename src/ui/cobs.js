import { crc16Ccitt } from '../sim/math.js';

/**
 * Consistent Overhead Byte Stuffing (COBS) & CRC-16-CCITT Wire Framing
 * matching schemas.md section 4:
 * [FrameType: 1 B][PayloadLen: 2 B LE][Payload: N B][CRC16-CCITT: 2 B LE] -> COBS -> 0x00
 */

export const WIRE_MAX_PAYLOAD = 4096;
export const WIRE_HEADER_SIZE = 3;
export const WIRE_CRC_SIZE = 2;

export function cobsEncode(src) {
  const input = src instanceof Uint8Array ? src : new Uint8Array(src);
  const maxLen = input.length + Math.ceil(input.length / 254) + 2;
  const out = new Uint8Array(maxLen);

  let readIdx = 0;
  let writeIdx = 1;
  let codeIdx = 0;
  let code = 1;

  while (readIdx < input.length) {
    const b = input[readIdx++];
    if (b === 0) {
      out[codeIdx] = code;
      codeIdx = writeIdx++;
      code = 1;
    } else {
      out[writeIdx++] = b;
      code++;
      if (code === 0xFF) {
        out[codeIdx] = code;
        codeIdx = writeIdx++;
        code = 1;
      }
    }
  }

  out[codeIdx] = code;
  return out.subarray(0, writeIdx);
}

export function cobsDecode(src) {
  const input = src instanceof Uint8Array ? src : new Uint8Array(src);
  if (input.length === 0) {
    return new Uint8Array(0);
  }

  const out = new Uint8Array(input.length);
  let readIdx = 0;
  let writeIdx = 0;

  while (readIdx < input.length) {
    const code = input[readIdx++];
    if (code === 0) {
      return null;
    }
    const copyLen = code - 1;
    if (readIdx + copyLen > input.length) {
      return null;
    }
    for (let i = 0; i < copyLen; i++) {
      const b = input[readIdx++];
      if (b === 0) {
        return null;
      }
      out[writeIdx++] = b;
    }
    if (code < 0xFF && readIdx < input.length) {
      out[writeIdx++] = 0;
    }
  }

  return out.subarray(0, writeIdx);
}

export function encodeWireFrame(frameType, payloadBytes = new Uint8Array(0)) {
  const payload =
    payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes);
  const plen = payload.length;
  if (plen > WIRE_MAX_PAYLOAD) {
    throw new RangeError(`Wire frame payload exceeds ${WIRE_MAX_PAYLOAD} bytes: ${plen}`);
  }

  const raw = new Uint8Array(WIRE_HEADER_SIZE + plen + WIRE_CRC_SIZE);
  raw[0] = frameType & 0xFF;
  raw[1] = plen & 0xFF;
  raw[2] = (plen >>> 8) & 0xFF;
  if (plen > 0) {
    raw.set(payload, WIRE_HEADER_SIZE);
  }

  const crc = crc16Ccitt(raw, 0, WIRE_HEADER_SIZE + plen);
  raw[WIRE_HEADER_SIZE + plen] = crc & 0xFF;
  raw[WIRE_HEADER_SIZE + plen + 1] = (crc >>> 8) & 0xFF;

  const encoded = cobsEncode(raw);
  const framed = new Uint8Array(encoded.length + 1);
  framed.set(encoded, 0);
  framed[encoded.length] = 0x00;
  return framed;
}

export function decodeWireFrame(encodedFrameWithoutZero) {
  const decoded = cobsDecode(encodedFrameWithoutZero);
  if (!decoded || decoded.length < WIRE_HEADER_SIZE + WIRE_CRC_SIZE) {
    return { ok: false, error: 'framing', frame: null };
  }

  const frameType = decoded[0];
  const payloadLen = decoded[1] | (decoded[2] << 8);
  const expectedTotal = WIRE_HEADER_SIZE + payloadLen + WIRE_CRC_SIZE;
  if (decoded.length !== expectedTotal) {
    return { ok: false, error: 'framing', frame: null };
  }

  const rxCrc =
    decoded[WIRE_HEADER_SIZE + payloadLen] |
    (decoded[WIRE_HEADER_SIZE + payloadLen + 1] << 8);
  const calcCrc = crc16Ccitt(decoded, 0, WIRE_HEADER_SIZE + payloadLen);
  if (rxCrc !== calcCrc) {
    return { ok: false, error: 'crc', frame: null };
  }

  return {
    ok: true,
    error: null,
    frame: {
      frameType,
      payload: decoded.slice(WIRE_HEADER_SIZE, WIRE_HEADER_SIZE + payloadLen),
    },
  };
}

export class CobsStreamDecoder {
  constructor(onFrame, maxFrameBytes = 4200) {
    this.onFrame = onFrame;
    this.maxFrameBytes = maxFrameBytes;
    this._buf = new Uint8Array(maxFrameBytes);
    this._len = 0;
    this._overflow = false;
    this.framesDecoded = 0;
    this.framingErrors = 0;
    this.crcErrors = 0;
  }

  reset() {
    this._len = 0;
    this._overflow = false;
  }

  push(chunk) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x00) {
        if (this._overflow) {
          this.framingErrors++;
          this._len = 0;
          this._overflow = false;
          continue;
        }
        if (this._len > 0) {
          const res = decodeWireFrame(this._buf.subarray(0, this._len));
          this._len = 0;
          if (res.ok) {
            this.framesDecoded++;
            if (typeof this.onFrame === 'function') {
              this.onFrame(res.frame);
            }
          } else if (res.error === 'crc') {
            this.crcErrors++;
          } else {
            this.framingErrors++;
          }
        }
      } else if (!this._overflow) {
        if (this._len >= this.maxFrameBytes) {
          this._overflow = true;
          this._len = 0;
        } else {
          this._buf[this._len++] = b;
        }
      }
    }
  }
}

export const AckFlags = Object.freeze({
  REQ_SNAPSHOT: 0x01,
  REQ_ANNALS: 0x02,
  REQ_TELEMETRY: 0x04,
  REQ_CHECKPOINT: 0x08,
  SET_TICK_MS: 0x10,
  REQ_TAPE: 0x20,
  CLEAR_TAPE: 0x40,
  SET_CLOCK: 0x80,
});

export const TapeRecordType = Object.freeze({
  EVENT: 1,
  NOISE: 2,
  PACKET: 3,
  SESSION: 4,
  // Environment sample feeding the season clock. Was the die temperature (TEMP);
  // since tasks.md 3.2 it's radio weather (ENV) on every chip. Same 4-byte layout
  // [level, baseline, delta, 0]; parsed fields keep their old names (tempC,
  // baselineC, deltaC) so old and new tapes read the same. ENV comes last so
  // reverse lookups name type 5 "ENV".
  TEMP: 5,
  ENV: 5,
});

export function buildAckPayload(
  ackEventsCount = 0,
  flags = 0,
  tickMsOverride = 0,
  unixEpochSec = 0,
  boardIndex = 0
) {
  const hasClock = (flags & AckFlags.SET_CLOCK) !== 0 && unixEpochSec > 0;
  const buf = new Uint8Array(hasClock ? 12 : 8);
  const view = new DataView(buf.buffer);
  view.setUint32(0, ackEventsCount >>> 0, true);
  buf[4] = flags & 0xFF;
  buf[5] = boardIndex & 0xFF; // on a base: which archived island to serve (islands ignore it)
  view.setUint16(6, tickMsOverride & 0xFFFF, true);
  if (hasClock) {
    view.setUint32(8, unixEpochSec >>> 0, true);
  }
  return buf;
}

export function parseTapeChunkPayload(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 8) {
    return null;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const chunkSeq = view.getUint32(0, true);
  const flags = view.getUint16(4, true);
  const expectedCount = view.getUint16(6, true);
  const isEof = (flags & 0x01) !== 0;

  const records = [];
  let off = 8;
  while (off + 8 <= buf.byteLength && records.length < expectedCount) {
    const type = buf[off];
    const plen = buf[off + 1];
    const rxCrc = view.getUint16(off + 2, true);
    const tick = view.getUint32(off + 4, true);
    off += 8;
    if (off + plen > buf.byteLength) {
      break;
    }

    const crcBuf = new Uint8Array(6 + plen);
    crcBuf[0] = type;
    crcBuf[1] = plen;
    crcBuf[2] = tick & 0xFF;
    crcBuf[3] = (tick >>> 8) & 0xFF;
    crcBuf[4] = (tick >>> 16) & 0xFF;
    crcBuf[5] = (tick >>> 24) & 0xFF;
    if (plen > 0) {
      crcBuf.set(buf.subarray(off, off + plen), 6);
    }
    const calcCrc = crc16Ccitt(crcBuf, 0, crcBuf.length);
    const payload = buf.subarray(off, off + plen);
    const pView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    off += plen;

    if (calcCrc !== rxCrc) {
      continue;
    }

    if (type === TapeRecordType.EVENT && plen >= 16) {
      const sc = payload[5];
      records.push({
        type,
        tick,
        event: {
          tick: pView.getUint32(0, true),
          eventType: payload[4],
          salience: sc & 0x0F,
          causeTag: (sc >>> 4) & 0x0F,
          actorA: payload[6],
          actorB: payload[7],
          regionId: payload[8],
          eraId: payload[9],
          magA: pView.getInt16(10, true),
          magB: pView.getInt16(12, true),
          auxRef: pView.getUint16(14, true),
        },
      });
    } else if (type === TapeRecordType.NOISE && plen >= 4) {
      records.push({
        type,
        tick,
        rfWord: pView.getUint32(0, true),
      });
    } else if (type === TapeRecordType.PACKET) {
      records.push({
        type,
        tick,
        packetBytes: new Uint8Array(payload),
      });
    } else if (type === TapeRecordType.SESSION && plen >= 12) {
      records.push({
        type,
        tick,
        reasonBoot: payload[0],
        flags: payload[1],
        unixEpochSec: pView.getUint32(4, true),
        sessionIndex: pView.getUint32(8, true),
      });
    } else if (type === TapeRecordType.TEMP && plen >= 4) {
      records.push({
        type,
        tick,
        tempC: pView.getInt8(0),
        baselineC: pView.getInt8(1),
        deltaC: pView.getInt8(2),
      });
    }
  }

  return {
    chunkSeq,
    flags,
    isEof,
    expectedCount,
    records,
  };
}

/**
 * A base station's archived islands (`BASE_INDEX`, schemas.md 4): `[count:u8][pad:3]`
 * then `count` x 24 B. Entry i is `board_index` i in an `ACK`. Returns null if malformed.
 */
export function parseBaseIndexPayload(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 4) return null;
  const n = buf[0];
  if (buf.byteLength < 4 + n * 24) return null;
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = 4 + i * 24;
    out.push({
      boardIndex: i,
      boardId: v.getUint32(o, true),
      worldSeed: v.getUint32(o + 4, true),
      snapshotTick: v.getUint32(o + 8, true),
      snapshotUnix: v.getUint32(o + 12, true),
      tapeBytes: v.getUint32(o + 16, true),
      lastSyncUnix: v.getUint32(o + 20, true),
    });
  }
  return out;
}

export function parseTelemetryPayload(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 40) {
    return null;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    tick: view.getUint32(0, true),
    minFreeHeap: view.getUint32(4, true),
    freeHeap: view.getUint32(8, true),
    simStackHwm: view.getUint32(12, true),
    ioStackHwm: view.getUint32(16, true),
    espnowTxOk: view.getUint32(20, true),
    espnowTxDrops: view.getUint32(24, true),
    espnowRxOk: view.getUint32(28, true),
    flashCheckpointSeq: view.getUint32(32, true),
    resetReason: buf[36],
    flashRecovered: buf[37] !== 0,
    espnowRecoveries: view.getUint16(38, true),
  };
}
