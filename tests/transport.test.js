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
  AckFlags,
  TapeRecordType,
  buildAckPayload,
  parseTelemetryPayload,
  parseTapeChunkPayload,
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
  const initAck = decodeWireFrame(sentToMcu[0].subarray(1, sentToMcu[0].length - 1));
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
  const batchAck = decodeWireFrame(sentToMcu[1].subarray(1, sentToMcu[1].length - 1));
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

test('5. Pocket transport: SET_CLOCK 12-byte ACK and TAPE_CHUNK CRC16 decode/WebSerialDriver ingestion', async () => {
  const ack = buildAckPayload(12, AckFlags.SET_CLOCK | AckFlags.REQ_TAPE, 0, 1732750000);
  assert.equal(ack.length, 12);
  const ackDv = new DataView(ack.buffer);
  assert.equal(ackDv.getUint32(0, true), 12);
  assert.equal(ack[4], AckFlags.SET_CLOCK | AckFlags.REQ_TAPE);
  assert.equal(ackDv.getUint32(8, true), 1732750000);

  // Build synthetic TAPE_CHUNK with 1 NOISE record (4 B) + 1 TEMP record (4 B) + 1 SESSION record (12 B)
  function crc16Ccitt(bytes) {
    let crc = 0xFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i] << 8;
      for (let b = 0; b < 8; b++) {
        crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
      }
    }
    return crc;
  }

  function makeRec(type, tick, payloadBytes) {
    const plen = payloadBytes.length;
    const out = new Uint8Array(8 + plen);
    const dv = new DataView(out.buffer);
    out[0] = type;
    out[1] = plen;
    dv.setUint32(4, tick >>> 0, true);
    out.set(payloadBytes, 8);

    const crcBuf = new Uint8Array(6 + plen);
    crcBuf[0] = type;
    crcBuf[1] = plen;
    crcBuf[2] = tick & 0xFF;
    crcBuf[3] = (tick >>> 8) & 0xFF;
    crcBuf[4] = (tick >>> 16) & 0xFF;
    crcBuf[5] = (tick >>> 24) & 0xFF;
    crcBuf.set(payloadBytes, 6);
    dv.setUint16(2, crc16Ccitt(crcBuf), true);
    return out;
  }

  const noisePayload = new Uint8Array(4);
  new DataView(noisePayload.buffer).setUint32(0, 0xDEADBEEF, true);
  const tempPayload = new Uint8Array(4);
  new DataView(tempPayload.buffer).setInt8(0, 29);
  new DataView(tempPayload.buffer).setInt8(1, 25);
  new DataView(tempPayload.buffer).setInt8(2, 4);
  const sessPayload = new Uint8Array(12);
  sessPayload[0] = 4; // boot reason
  sessPayload[1] = 0x02; // LONG_NIGHT
  new DataView(sessPayload.buffer).setUint32(4, 1732750000, true);
  new DataView(sessPayload.buffer).setUint32(8, 2, true);

  const r1 = makeRec(TapeRecordType.NOISE, 100, noisePayload);
  const r2 = makeRec(TapeRecordType.TEMP, 120, tempPayload);
  const r3 = makeRec(TapeRecordType.SESSION, 150, sessPayload);

  const chunk = new Uint8Array(8 + r1.length + r2.length + r3.length);
  const cdv = new DataView(chunk.buffer);
  cdv.setUint32(0, 0, true); // chunkSeq
  cdv.setUint16(4, 0x01, true); // EOF
  cdv.setUint16(6, 3, true); // expectedCount
  let pos = 8;
  chunk.set(r1, pos); pos += r1.length;
  chunk.set(r2, pos); pos += r2.length;
  chunk.set(r3, pos);

  const parsed = parseTapeChunkPayload(chunk);
  assert.ok(parsed);
  assert.equal(parsed.isEof, true);
  assert.equal(parsed.records.length, 3);
  assert.equal(parsed.records[0].rfWord, 0xDEADBEEF);
  assert.equal(parsed.records[1].deltaC, 4);
  assert.equal(parsed.records[2].sessionIndex, 2);
  assert.equal(parsed.records[2].flags, 0x02);

  // Feed encoded TAPE_CHUNK through WebSerialDriver
  const frameBytes = encodeWireFrame(WireFrameType.TAPE_CHUNK, chunk);
  const config = await loadBalanceConfig();
  const ws = new WorldStateView();
  const pool = new HistEventPool({ slim: true });
  generateWorld(ws, new Xoshiro128PP(99), config, 0x54430099);

  let streamCtrl = null;
  const readable = new ReadableStream({ start(c) { streamCtrl = c; } });
  const writable = new WritableStream({ write() {} });
  const driver = new WebSerialDriver();
  await driver.connectStream(readable, writable);
  streamCtrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, ws.bytes));
  streamCtrl.enqueue(frameBytes);
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(driver.isTapeSynced(), true);
  assert.equal(driver.getTapeRecords().length, 3);
  streamCtrl.close();
  await driver.disconnect();
});

test('3.12 a base station lists its islands and the driver switches between them', async () => {
  const { parseBaseIndexPayload } = await import('../src/ui/cobs.js');
  const { describeBaseIsland } = await import('../src/chronicler/abroad.js');
  const config = await loadBalanceConfig();
  const world = (seed, boardId) => {
    const ws = new WorldStateView();
    generateWorld(ws, new Xoshiro128PP(seed), config, seed, boardId);
    ws.updateCrc32();
    return ws;
  };
  const a = world(11, 0x0000000a);
  const b = world(12, 0x0000000b);
  const syncA = Math.floor(new Date(2026, 10, 30, 8, 55).getTime() / 1000);
  const syncB = Math.floor(new Date(2026, 10, 29, 23, 10).getTime() / 1000);
  // BASE_INDEX: [count][pad x3] + 24 B per island (schemas.md 4).
  const index = new Uint8Array(4 + 2 * 24);
  index[0] = 2;
  const iv = new DataView(index.buffer);
  [[0x0a, 0x1111, 7306, syncA, 9000, syncA], [0x0b, 0x2222, 7272, syncB, 8000, syncB]].forEach((e, i) =>
    e.forEach((x, k) => iv.setUint32(4 + i * 24 + k * 4, x, true))
  );
  const parsed = parseBaseIndexPayload(index);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[1], { boardIndex: 1, boardId: 0x0b, worldSeed: 0x2222, snapshotTick: 7272, snapshotUnix: syncB, tapeBytes: 8000, lastSyncUnix: syncB });
  assert.equal(parseBaseIndexPayload(index.subarray(0, 30)), null, 'a truncated index is rejected');
  const nowMs = new Date(2026, 10, 30, 12, 0).getTime();
  assert.equal(describeBaseIsland(parsed[0], { '0000000a': 'C5' }, nowMs), 'C5 (0000000a) · tick 7306 · synced 08:55 today');
  assert.equal(describeBaseIsland(parsed[1], { '0000000a': 'C5' }, nowMs).endsWith('(0000000b) · tick 7272 · synced 23:10 yesterday'), true);

  const tapeEof = (seq) => {
    const c = new Uint8Array(8);
    new DataView(c.buffer).setUint32(0, seq, true);
    c[4] = 0x01; // EOF, no records
    return encodeWireFrame(WireFrameType.TAPE_CHUNK, c);
  };
  let ctrl = null;
  const sent = [];
  const readable = new ReadableStream({ start(c) { ctrl = c; } });
  const writable = new WritableStream({ write(chunk) { sent.push(new Uint8Array(chunk)); } });
  const driver = new WebSerialDriver();
  const reasons = [];
  driver.subscribe((_, r) => reasons.push(r));
  await driver.connectStream(readable, writable);
  const settle = () => new Promise((r) => setTimeout(r, 30));

  ctrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, a.bytes));
  ctrl.enqueue(encodeWireFrame(WireFrameType.BASE_INDEX, index));
  ctrl.enqueue(tapeEof(0));
  await settle();
  assert.equal(driver.baseIndex.length, 2);
  assert.ok(reasons.includes('baseIndex'));
  assert.equal(driver.getStateView().getBoardId(), 0x0a);
  assert.deepEqual(driver.clockAnchor, { tick: 7306, epochMs: syncA * 1000 }, "the island's time is when the base got its snapshot");

  sent.length = 0;
  await driver.selectIsland(1);
  const ack = decodeWireFrame(sent[0].subarray(1, sent[0].length - 1));
  assert.equal(ack.frame.frameType, WireFrameType.ACK);
  assert.equal(ack.frame.payload[5], 1, 'the ACK names board_index 1');
  assert.ok(ack.frame.payload[4] & AckFlags.REQ_SNAPSHOT && ack.frame.payload[4] & AckFlags.REQ_TAPE);
  assert.equal(driver.getStateView(), null, 'the last island is forgotten');
  assert.equal(driver.isTapeSynced(), false);

  // Still on the wire from island 0: its tape and a polled snapshot. Both are dropped.
  ctrl.enqueue(tapeEof(0));
  ctrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, a.bytes));
  await settle();
  assert.equal(driver.isTapeSynced(), false);
  assert.equal(driver.getStateView(), null);
  // Island 1's answer: snapshot, then tape.
  ctrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, b.bytes));
  ctrl.enqueue(tapeEof(0));
  await settle();
  assert.equal(driver.getStateView().getBoardId(), 0x0b);
  assert.equal(driver.isTapeSynced(), true);
  assert.deepEqual(driver.clockAnchor, { tick: 7272, epochMs: syncB * 1000 });
  // Later polls keep asking for island 1.
  sent.length = 0;
  driver.step();
  await settle();
  assert.equal(decodeWireFrame(sent[0].subarray(1, sent[0].length - 1)).frame.payload[5], 1);
  ctrl.close();
  await driver.disconnect();
});

test('0.6 feedback: a lost first request is asked again when the base next sends its index', async () => {
  const { parseBaseIndexPayload } = await import('../src/ui/cobs.js');
  const config = await loadBalanceConfig();
  const a = new WorldStateView();
  generateWorld(a, new Xoshiro128PP(11), config, 11, 0x0000000a);
  a.updateCrc32();
  const index = new Uint8Array(4 + 24);
  index[0] = 1;
  const iv = new DataView(index.buffer);
  [0x0a, 0x1111, 7306, 1764500000, 9000, 1764500000].forEach((x, k) => iv.setUint32(4 + k * 4, x, true));
  assert.equal(parseBaseIndexPayload(index).length, 1);
  const tapeEof = () => {
    const c = new Uint8Array(8);
    c[4] = 0x01; // chunk 0, EOF, no records
    return encodeWireFrame(WireFrameType.TAPE_CHUNK, c);
  };
  let ctrl = null;
  const sent = [];
  const readable = new ReadableStream({ start(c) { ctrl = c; } });
  const writable = new WritableStream({ write(chunk) { sent.push(new Uint8Array(chunk)); } });
  const driver = new WebSerialDriver();
  driver.askAgainAfterMs = 0; // the test doesn't wait 4 s
  await driver.connectStream(readable, writable);
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const acks = () => sent.map((f) => decodeWireFrame(f.subarray(1, f.length - 1)).frame);

  // Every frame starts with a delimiter, so bytes the board kept from before can't spoil it.
  assert.equal(sent[0][0], 0x00);
  const first = acks()[0].payload[4];
  assert.ok(first & AckFlags.REQ_TAPE && first & AckFlags.SET_CLOCK);

  // The request was lost: the base only sends its index, as it does every 5 s. The driver asks again.
  ctrl.enqueue(encodeWireFrame(WireFrameType.BASE_INDEX, index));
  await settle();
  assert.equal(driver.askedAgain, 1);
  assert.equal(acks().length, 2);
  assert.equal(acks()[1].payload[4], first, 'the same request: snapshot, annals, telemetry, tape and the clock');

  // The answer comes; once the island is whole, the index doesn't set off another request.
  ctrl.enqueue(encodeWireFrame(WireFrameType.WORLD_STATE, a.bytes));
  ctrl.enqueue(tapeEof());
  await settle();
  assert.equal(driver.islandReady, true);
  ctrl.enqueue(encodeWireFrame(WireFrameType.BASE_INDEX, index));
  await settle();
  assert.equal(driver.askedAgain, 1);
  assert.equal(acks().length, 2);
  ctrl.close();
  await driver.disconnect();
});
