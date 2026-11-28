import {
  ARCHIPELAGO_PACKET_MAX_SIZE,
  ARCHIPELAGO_HEADER_SIZE,
  ARCHIPELAGO_MAX_PAYLOAD,
  ARCHIPELAGO_MAGIC,
  ARCHIPELAGO_PROTO_VER,
} from '../sim/constants.js';
import { ArchipelagoPacketView } from '../sim/state.js';
import { Xoshiro128PP } from '../sim/prng.js';

function toUint8Array(packetBytes) {
  if (packetBytes instanceof Uint8Array) {
    return packetBytes;
  }
  if (packetBytes instanceof ArrayBuffer) {
    return new Uint8Array(packetBytes);
  }
  if (ArrayBuffer.isView(packetBytes)) {
    return new Uint8Array(
      packetBytes.buffer,
      packetBytes.byteOffset,
      packetBytes.byteLength
    );
  }
  return null;
}

/**
 * Deterministic in-memory multi-board switch for VirtualEspNow transports.
 * Enables headless Node.js multi-board simulation and latency-ordered packet delivery.
 */
export class VirtualEspNowBus {
  constructor(options = {}) {
    this.useVirtualClock = options.useVirtualClock !== false;
    this.nowMs = 0;
    this._transports = new Set();
    this._queue = [];
    this._seqCounter = 0;
    this._timers = new Set();
  }

  register(transport) {
    if (transport) {
      this._transports.add(transport);
    }
  }

  unregister(transport) {
    if (transport) {
      this._transports.delete(transport);
    }
  }

  getQueueDepth() {
    return this._queue.length;
  }

  dispatch(senderTransport, packetCopy, latencyMs = 0) {
    const delay = Math.max(0, latencyMs | 0);
    if (!this.useVirtualClock) {
      const tid = setTimeout(() => {
        this._timers.delete(tid);
        this._deliver(senderTransport, packetCopy);
      }, delay);
      this._timers.add(tid);
      return this._timers.size;
    }

    const entry = {
      deliverAtMs: this.nowMs + delay,
      seqOrder: this._seqCounter++,
      senderTransport,
      packetCopy,
    };

    // Keep queue ordered by (deliverAtMs, seqOrder)
    let insertIdx = this._queue.length;
    while (insertIdx > 0) {
      const prev = this._queue[insertIdx - 1];
      if (
        prev.deliverAtMs < entry.deliverAtMs ||
        (prev.deliverAtMs === entry.deliverAtMs && prev.seqOrder <= entry.seqOrder)
      ) {
        break;
      }
      insertIdx--;
    }
    this._queue.splice(insertIdx, 0, entry);
    return this._queue.length;
  }

  _deliver(senderTransport, packetCopy) {
    for (const transport of this._transports) {
      if (transport === senderTransport || transport._closed) {
        continue;
      }
      transport._deliverIncoming(packetCopy.slice());
    }
  }

  advanceMs(ms) {
    const step = Math.max(0, Number(ms) || 0);
    this.nowMs += step;
    let delivered = 0;
    while (this._queue.length > 0 && this._queue[0].deliverAtMs <= this.nowMs) {
      const item = this._queue.shift();
      this._deliver(item.senderTransport, item.packetCopy);
      delivered++;
    }
    return delivered;
  }

  flushAll() {
    let delivered = 0;
    while (this._queue.length > 0) {
      const item = this._queue.shift();
      if (item.deliverAtMs > this.nowMs) {
        this.nowMs = item.deliverAtMs;
      }
      this._deliver(item.senderTransport, item.packetCopy);
      delivered++;
    }
    return delivered;
  }

  close() {
    for (const tid of this._timers) {
      clearTimeout(tid);
    }
    this._timers.clear();
    this._queue.length = 0;
    this._transports.clear();
  }
}

/**
 * Virtual ESP-NOW v1.0 Transport Shim.
 * Enforces 250-byte packet cap, CRC-16-CCITT framing validation, deterministic
 * Xoshiro128++ packet loss (default 3%) and latency jitter (default 50..300 ms).
 */
export class VirtualEspNow {
  constructor(options = {}) {
    this.bus = options.bus ?? null;
    this.channelName = options.channelName ?? 'espciv-archipelago-v1';
    this.boardId = (options.boardId ?? 0) >>> 0;
    this.dropRate = Math.max(0, Math.min(1, Number(options.dropRate ?? 0.03)));
    this.minLatencyMs = Math.max(0, (options.minLatencyMs ?? 50) | 0);
    this.maxLatencyMs = Math.max(this.minLatencyMs, (options.maxLatencyMs ?? 300) | 0);
    this.throwOnOversize = Boolean(options.throwOnOversize);

    const seed =
      options.rngSeed !== undefined
        ? (options.rngSeed >>> 0) || 1
        : ((0x12345678 ^ this.boardId) >>> 0) || 1;
    this._prng = new Xoshiro128PP(seed);

    this._handlers = new Set();
    this._pendingTimers = new Set();
    this._closed = false;

    this._scratchBuffer = new ArrayBuffer(ARCHIPELAGO_PACKET_MAX_SIZE);
    this._scratchPacket = new ArchipelagoPacketView(this._scratchBuffer);

    this.stats = {
      txSent: 0,
      txDropped: 0,
      rxDelivered: 0,
      crcErrors: 0,
      oversizeRejected: 0,
    };

    this._bc = null;
    const useBroadcast = options.useBroadcastChannel ?? !this.bus;

    if (this.bus) {
      this.bus.register(this);
    } else if (useBroadcast && typeof BroadcastChannel !== 'undefined') {
      this._bc = new BroadcastChannel(this.channelName);
      this._bc.onmessage = (ev) => {
        this._deliverIncoming(ev?.data);
      };
    }
  }

  _validateFrame(srcBytes, isTx = true) {
    if (!srcBytes) {
      if (isTx) this.stats.oversizeRejected++;
      else this.stats.crcErrors++;
      return false;
    }

    const len = srcBytes.byteLength | 0;
    if (len < ARCHIPELAGO_HEADER_SIZE || len > ARCHIPELAGO_PACKET_MAX_SIZE) {
      this.stats.oversizeRejected++;
      if (isTx && this.throwOnOversize) {
        throw new RangeError(
          `ArchipelagoPacket length ${len} outside [${ARCHIPELAGO_HEADER_SIZE}..${ARCHIPELAGO_PACKET_MAX_SIZE}]`
        );
      }
      return false;
    }

    const pkt = this._scratchPacket;
    pkt.bytes.fill(0);
    pkt.bytes.set(srcBytes, 0);

    const magic = pkt.getMagic();
    const protoVer = pkt.getProtoVer();
    const plen = pkt.getPayloadLen();

    if (
      magic !== ARCHIPELAGO_MAGIC ||
      protoVer !== ARCHIPELAGO_PROTO_VER ||
      plen > ARCHIPELAGO_MAX_PAYLOAD ||
      ARCHIPELAGO_HEADER_SIZE + plen > len ||
      !pkt.verifyCrc16()
    ) {
      this.stats.crcErrors++;
      return false;
    }

    return true;
  }

  send(packetBytes) {
    if (this._closed) return false;
    const src = toUint8Array(packetBytes);
    if (!this._validateFrame(src, true)) {
      return false;
    }

    const dropThreshold = Math.round(this.dropRate * 10000);
    if (dropThreshold > 0 && this._prng.nextBounded(10000) < dropThreshold) {
      this.stats.txDropped++;
      return true;
    }

    const span = this.maxLatencyMs - this.minLatencyMs;
    const latencyMs =
      this.minLatencyMs + (span > 0 ? this._prng.nextBounded(span + 1) : 0);

    const frameCopy = src.slice();
    this.stats.txSent++;

    if (this.bus) {
      this.bus.dispatch(this, frameCopy, latencyMs);
    } else if (this._bc) {
      const tid = setTimeout(() => {
        this._pendingTimers.delete(tid);
        if (!this._closed && this._bc) {
          this._bc.postMessage(frameCopy);
        }
      }, latencyMs);
      this._pendingTimers.add(tid);
    }

    return true;
  }

  _deliverIncoming(rawData) {
    if (this._closed) return;
    const src = toUint8Array(rawData);
    if (!this._validateFrame(src, false)) {
      return;
    }

    this.stats.rxDelivered++;
    const copy = src.slice();
    for (const fn of this._handlers) {
      fn(copy);
    }
  }

  onReceive(handler) {
    if (typeof handler !== 'function') {
      return () => {};
    }
    this._handlers.add(handler);
    return () => {
      this._handlers.delete(handler);
    };
  }

  getStats() {
    return {
      txSent: this.stats.txSent,
      txDropped: this.stats.txDropped,
      rxDelivered: this.stats.rxDelivered,
      crcErrors: this.stats.crcErrors,
      oversizeRejected: this.stats.oversizeRejected,
      queueDepth: this.bus ? this.bus.getQueueDepth() : this._pendingTimers.size,
    };
  }

  close() {
    if (this._closed) return;
    this._closed = true;

    for (const tid of this._pendingTimers) {
      clearTimeout(tid);
    }
    this._pendingTimers.clear();

    if (this.bus) {
      this.bus.unregister(this);
    }
    if (this._bc) {
      this._bc.close();
      this._bc = null;
    }
    this._handlers.clear();
  }
}
