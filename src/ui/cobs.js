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
});

export function buildAckPayload(ackEventsCount = 0, flags = 0, tickMsOverride = 0) {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setUint32(0, ackEventsCount >>> 0, true);
  buf[4] = flags & 0xFF;
  buf[5] = 0;
  view.setUint16(6, tickMsOverride & 0xFFFF, true);
  return buf;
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
