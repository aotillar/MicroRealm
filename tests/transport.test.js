import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REGION_COUNT,
  WORLD_STATE_SIZE,
  HIST_EVENT_SIZE,
  WireFrameType,
  EventType,
  CauseTag,
} from '../src/sim/constants.js';
import { WorldStateView, HistEventPool } from '../src/sim/state.js';
import { Xoshiro128PP } from '../src/sim/prng.js';
import { loadBalanceConfig } from '../src/sim/config.js';
import { generateWorld } from '../src/sim/worldgen.js';
import {
  cobsEncode,
  cobsDecode,
  encodeWireFrame,
  decodeWireFrame,
  CobsStreamDecoder,
  buildAckPayload,
  parseTelemetryPayload,
} from '../src/ui/cobs.js';
import { WebSerialDriver } from '../src/ui/driver.js';

test('1. COBS encode/decode handles zeros, 254+ non-zero runs, and rejects malformed inputs', () => {
  const patterns = [
    new Uint8Array([]),
    new Uint8Array([0]),
    new Uint8Array([0, 0, 0]),
    new Uint8Array([1, 2, 0, 3, 4, 0, 0, 5]),
    Uint8Array.from({ length: 300 }, (_, i) => (i % 254) + 1),
    Uint8Array.from({ length: 512 }, (_, i) => (i * 37) & 0xFF),
  ];

  for (const src of patterns) {
    const enc = cobsEncode(src);
    assert.equal(enc.includes(0), false);
    const dec = cobsDecode(enc);
    assert.deepEqual(dec, src);
  }

  assert.equal(cobsDecode(new Uint8Array([0, 1])), null);
  assert.equal(cobsDecode(new Uint8Array([5, 1, 2])), null);
});

test('2. WireFrame CRC16 + CobsStreamDecoder decodes chunked streams and detects corruption', () => {
  const payload = new Uint8Array([10, 20, 0, 30, 40, 50]);
  const frame = encodeWireFrame(WireFrameType.TELEMETRY, payload);
  assert.equal(frame[frame.length - 1], 0x00);

  const decodedDirect = decodeWireFrame(frame.subarray(0, frame.length - 1));
  assert.equal(decodedDirect.ok, true);
  assert.equal(decodedDirect.frame.frameType, WireFrameType.TELEMETRY);
  assert.deepEqual(decodedDirect.frame.payload, payload);

  const received = [];
  const decoder = new CobsStreamDecoder((f) => received.push(f));
  // Feed byte-by-byte across chunks
  for (let i = 0; i < frame.length; i += 2) {
    decoder.push(frame.subarray(i, Math.min(i + 2, frame.length)));
  }
  assert.equal(received.length, 1);
  assert.equal(decoder.framesDecoded, 1);
  assert.equal(decoder.crcErrors, 0);

  // Corrupt payload byte inside COBS frame (flip a bit before trailing 0x00)
  const bad = frame.slice();
  bad[4] ^= 0x01;
  decoder.push(bad);
  assert.equal(received.length, 1);
  assert.equal(decoder.crcErrors, 1);
});

test('3. WebSerialDriver ingests WorldState, HistEvent batch (with 0x04 ACK), Annals, and Telemetry', async () => {
  const cfg = await loadBalanceConfig();
  const state = new WorldStateView();
  const prng = new Xoshiro128PP(1001);
  generateWorld(state, prng, cfg, 1001, 0x54430001);

  const sentToMcu = [];
  const writable = new WritableStream({
    write(chunk) {
      sentToMcu.push(chunk);
    },
  });

  let streamCtrl;
  const readable = new ReadableStream({
    start(ctrl) {
      streamCtrl = ctrl;
    },
  });

  const driver = new WebSerialDriver();
  const reasons = [];
  driver.subscribe((_, reason) => reasons.push(reason));

  await driver.connectStream(readable, writable);

  // Initial sync request should be sent immediately
  assert.equal(sentToMcu.length, 1);
  const initAck = decodeWireFrame(sentToMcu[0].subarray(0, sentToMcu[0].length - 1));
  assert.equal(initAck.ok, true);
  assert.equal(initAck.frame.frameType, WireFrameType.ACK);

  // 1) Feed invalid CRC32 WorldState -> must be rejected
  const badState = new Uint8Array(WORLD_STATE_SIZE);
  badState.set(state.bytes);
  badState[100] ^= 0xFF;
  streamCtrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, badState));

  // 2) Feed valid WorldState -> accepted and fires 'reset'
  streamCtrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, state.bytes));

  // 3) Feed 2 HistEvents -> must trigger 0x04 ACK with ackEventsCount=2
  const pool = new HistEventPool();
  pool.pushEvent(12, EventType.WAR_DECLARED, 8, CauseTag.GRUDGE, 0, 1, 5, 0, 500, 420, 0);
  pool.pushEvent(24, EventType.CAPITAL_SACKED, 13, CauseTag.GOLD_GREED, 0, 1, 6, 0, 1200, 90, 0);
  const batchBytes = new Uint8Array(2 * HIST_EVENT_SIZE);
  batchBytes.set(pool.bytes.subarray(0, 2 * HIST_EVENT_SIZE));
  streamCtrl.enqueue(encodeWireFrame(WireFrameType.HIST_EVENT_BATCH, batchBytes));

  // 4) Feed Annals dump (1 event)
  const annalsBytes = pool.bytes.subarray(0, HIST_EVENT_SIZE);
  streamCtrl.enqueue(encodeWireFrame(WireFrameType.ANNALS_DUMP, annalsBytes));

  // 5) Feed 40-byte Telemetry frame
  const telBuf = new Uint8Array(40);
  const tv = new DataView(telBuf.buffer);
  tv.setUint32(0, 120, true);
  tv.setUint32(4, 240000, true);
  tv.setUint32(8, 250000, true);
  tv.setUint32(12, 2048, true);
  tv.setUint32(16, 1800, true);
  tv.setUint32(20, 10, true);
  tv.setUint32(24, 0, true);
  tv.setUint32(28, 3, true);
  tv.setUint32(32, 7, true);
  telBuf[36] = 1;
  telBuf[37] = 1;
  tv.setUint16(38, 0, true);
  streamCtrl.enqueue(encodeWireFrame(WireFrameType.TELEMETRY, telBuf));

  await new Promise((r) => setTimeout(r, 30));

  assert.equal(driver.getStateView().getWorldSeed(), 1001);
  assert.equal(driver.getStateView().verifyCrc32(), true);
  assert.equal(driver.getEventPool().totalWritten, 2);
  assert.equal(driver.get24hMapDiff().changedMask.length, REGION_COUNT);

  const tel = driver.getHwTelemetry();
  assert.ok(tel);
  assert.equal(tel.tick, 120);
  assert.equal(tel.minFreeHeap, 240000);
  assert.equal(tel.flashCheckpointSeq, 7);
  assert.equal(tel.flashRecovered, true);

  // Verify ACK for 2 events was transmitted
  assert.ok(sentToMcu.length >= 2);
  const batchAck = decodeWireFrame(sentToMcu[1].subarray(0, sentToMcu[1].length - 1));
  assert.equal(batchAck.ok, true);
  assert.equal(batchAck.frame.frameType, WireFrameType.ACK);
  const ackView = new DataView(batchAck.frame.payload.buffer, batchAck.frame.payload.byteOffset);
  assert.equal(ackView.getUint32(0, true), 2);

  // Verify buildAckPayload & parseTelemetryPayload round-trip
  const ackP = buildAckPayload(5, 0x07, 100);
  assert.equal(ackP.length, 8);
  assert.equal(parseTelemetryPayload(telBuf).espnowRxOk, 3);

  assert.ok(reasons.includes('reset'));
  assert.ok(reasons.includes('events'));
  assert.ok(reasons.includes('telemetry'));

  streamCtrl.close();
  await driver.disconnect();
});
