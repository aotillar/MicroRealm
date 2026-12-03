import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REGION_COUNT,
  PORTAL_UNPAIRED,
  ARCHIPELAGO_PACKET_MAX_SIZE,
  ARCHIPELAGO_HEADER_SIZE,
  ARCHIPELAGO_MAGIC,
  ARCHIPELAGO_PROTO_VER,
  ArchipelagoMsgType,
  CauseTag,
  EventType,
  RegionBiomeFlags,
  FactionAliveFlags,
  loadBalanceConfig,
  ArchipelagoPacketView,
  SimEngine,
  ArchipelagoNode,
} from '../src/sim/index.js';
import { VirtualEspNowBus, VirtualEspNow } from '../src/ui/virtual_espnow.js';
import { LocalSimDriver } from '../src/ui/driver.js';
import { extractEventsFromPool } from '../src/chronicler/sifter.js';

function buildSignedPacket({
  msgType = ArchipelagoMsgType.BEACON,
  srcBoardId = 0x54430001,
  dstBoardId = 0xFFFFFFFF,
  seqNum = 1,
  srcWorldAgeHr = 0,
  portalSlot = 0,
  payload = new Uint8Array(10),
} = {}) {
  const pkt = new ArchipelagoPacketView();
  pkt.setMagic(ARCHIPELAGO_MAGIC);
  pkt.setProtoVer(ARCHIPELAGO_PROTO_VER);
  pkt.setMsgType(msgType);
  pkt.setSrcBoardId(srcBoardId);
  pkt.setDstBoardId(dstBoardId);
  pkt.setSeqNum(seqNum);
  pkt.setSrcWorldAgeHr(srcWorldAgeHr);
  pkt.setPortalSlot(portalSlot);
  pkt.setPayloadLen(payload.length);
  pkt.setPayloadBytes(payload, 0);
  pkt.updateCrc16();
  return pkt.bytes.slice(0, ARCHIPELAGO_HEADER_SIZE + payload.length);
}

// ============================================================================
// 1. VirtualEspNow & VirtualEspNowBus Unit Tests
// ============================================================================
test('1a. VirtualEspNow rejects oversize/undersize, bad magic/version, and corrupted CRC-16 frames', () => {
  const bus = new VirtualEspNowBus({ useVirtualClock: true });
  const tx = new VirtualEspNow({ bus, boardId: 0x1111, dropRate: 0, minLatencyMs: 50, maxLatencyMs: 100 });
  const rx = new VirtualEspNow({ bus, boardId: 0x2222, dropRate: 0, minLatencyMs: 50, maxLatencyMs: 100 });

  let rxCount = 0;
  rx.onReceive(() => {
    rxCount++;
  });

  // Oversize (251 B) and undersize (19 B) rejected
  assert.equal(tx.send(new Uint8Array(251)), false);
  assert.equal(tx.send(new Uint8Array(19)), false);
  assert.equal(tx.getStats().oversizeRejected, 2);

  // Bad magic
  const badMagic = buildSignedPacket();
  badMagic[0] ^= 0xFF;
  assert.equal(tx.send(badMagic), false);

  // Bad proto_ver
  const badVer = buildSignedPacket();
  badVer[2] = 0x99;
  assert.equal(tx.send(badVer), false);

  // Corrupted payload CRC-16
  const badCrc = buildSignedPacket();
  badCrc[22] ^= 0x01;
  assert.equal(tx.send(badCrc), false);

  assert.equal(tx.getStats().crcErrors, 3);
  bus.flushAll();
  assert.equal(rxCount, 0);

  // Inbound corruption caught by receiver too
  rx._deliverIncoming(badCrc);
  assert.equal(rx.getStats().crcErrors, 1);
  assert.equal(rxCount, 0);

  tx.close();
  rx.close();
  bus.close();
});

test('1b. VirtualEspNow 3% deterministic drop rate sanity over 2,000 packets & virtual clock latency ordering', () => {
  const bus = new VirtualEspNowBus({ useVirtualClock: true });
  const tx = new VirtualEspNow({
    bus,
    boardId: 0xAAAA,
    dropRate: 0.03,
    minLatencyMs: 50,
    maxLatencyMs: 300,
    rngSeed: 12345,
  });
  const rx = new VirtualEspNow({
    bus,
    boardId: 0xBBBB,
    dropRate: 0,
    minLatencyMs: 50,
    maxLatencyMs: 300,
  });

  const received = [];
  rx.onReceive((bytes) => received.push(bytes));

  // Verify latency gating (< 50 ms held back, >= 300 ms delivered)
  const probe = buildSignedPacket({ seqNum: 1 });
  assert.equal(tx.send(probe), true);
  if (tx.getStats().txSent === 1) {
    assert.equal(bus.advanceMs(49), 0);
    assert.equal(received.length, 0);
    bus.advanceMs(251);
    assert.equal(received.length, 1);
  }

  // Send 2,000 valid frames with fresh bus/counters
  received.length = 0;
  const tx2 = new VirtualEspNow({
    bus,
    boardId: 0xCCCC,
    dropRate: 0.03,
    minLatencyMs: 50,
    maxLatencyMs: 300,
    rngSeed: 98765,
  });

  for (let i = 1; i <= 2000; i++) {
    const pkt = buildSignedPacket({ seqNum: i & 0xFFFF });
    assert.equal(tx2.send(pkt), true);
  }
  bus.flushAll();

  const statsTx = tx2.getStats();
  const statsRx = rx.getStats();
  assert.equal(statsTx.txSent + statsTx.txDropped, 2000);
  assert.ok(
    statsTx.txDropped >= 25 && statsTx.txDropped <= 110,
    `expected ~60 drops for 3% of 2000, got ${statsTx.txDropped}`
  );
  assert.equal(received.length, statsTx.txSent);
  assert.equal(received.length + statsTx.txDropped, 2000);
  assert.equal(statsRx.rxDelivered >= received.length, true);

  tx.close();
  tx2.close();
  rx.close();
  bus.close();
});

test('1c. VirtualEspNowBus real async setTimeout delivery (useVirtualClock: false)', async () => {
  const bus = new VirtualEspNowBus({ useVirtualClock: false });
  const tx = new VirtualEspNow({ bus, boardId: 0x1010, dropRate: 0, minLatencyMs: 50, maxLatencyMs: 80 });
  const rx = new VirtualEspNow({ bus, boardId: 0x2020, dropRate: 0, minLatencyMs: 50, maxLatencyMs: 80 });

  const delivered = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for async delivery')), 1500);
    rx.onReceive((bytes) => {
      clearTimeout(timer);
      resolve(bytes);
    });
    const frame = buildSignedPacket({ srcBoardId: 0x1010, seqNum: 77, srcWorldAgeHr: 5 });
    assert.equal(tx.send(frame), true);
  });

  const view = new ArchipelagoPacketView(new ArrayBuffer(ARCHIPELAGO_PACKET_MAX_SIZE));
  view.bytes.set(delivered, 0);
  assert.equal(view.getSeqNum(), 77);
  assert.equal(view.getSrcWorldAgeHr(), 5);

  tx.close();
  rx.close();
  bus.close();
});

// ============================================================================
// 2. ArchipelagoNode Unit Tests
// ============================================================================
test('2a. BEACON discovery binds coastal PORTAL, emits FOREIGN_FIRST_CONTACT, and drops duplicate seqs', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  engine.init(1001, 0x54430001);
  const node = new ArchipelagoNode(engine, { allowCatchUp: false });

  const payload = new Uint8Array([8, 15, 0, 1, 2, 3, 4, 5, 10, 0]);
  const beacon = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x54430099,
    seqNum: 42,
    srcWorldAgeHr: 12,
    portalSlot: 3,
    payload,
  });

  assert.equal(node.receivePacket(beacon), true);
  node.drainInbox();

  const peers = node.getPeers();
  assert.equal(peers.length, 1);
  assert.equal(peers[0].boardId, 0x54430099);
  assert.equal(peers[0].slot, 0);

  const portalReg = peers[0].portalRegion;
  assert.notEqual(engine.state.getRegionBiomeFlags(portalReg) & RegionBiomeFlags.PORTAL, 0);
  assert.notEqual(engine.state.getRegionBiomeFlags(portalReg) & RegionBiomeFlags.COAST, 0);
  assert.equal(engine.state.getRegionPortalPeerIdx(portalReg), 0);

  const events = extractEventsFromPool(engine.events, 0);
  const fc = events.find((e) => e.eventType === EventType.FOREIGN_FIRST_CONTACT);
  assert.ok(fc, 'expected FOREIGN_FIRST_CONTACT event');
  assert.equal(fc.salience, 12);
  assert.equal(fc.causeTag, CauseTag.FOREIGN_CONTACT);
  assert.equal(fc.regionId, portalReg);

  // Duplicate seqNum 42 is dropped cleanly
  assert.equal(node.receivePacket(beacon), true);
  node.drainInbox();
  assert.equal(node.getStats().rxDuplicates, 1);
  assert.equal(node.getStats().beaconsReceived, 1);
});

test('2b. Headless Genesis Catch-Up fast-forwards 0h Board B when receiving 72h beacon', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  engine.init(2026, 0x544300B0);
  const node = new ArchipelagoNode(engine);

  assert.equal(engine.state.getWorldAgeHr(), 0);
  assert.equal(engine.state.getTick(), 0);

  const payload = new Uint8Array([10, 18, 0, 2, 3, 4, 5, 8, 20, 0]);
  const beacon72h = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300A0,
    seqNum: 1,
    srcWorldAgeHr: 72,
    portalSlot: 1,
    payload,
  });

  node.receivePacket(beacon72h);
  node.drainInbox();

  const stats = node.getStats();
  assert.equal(stats.catchUpCount, 1);
  // All but the last hour: a beacon's age is known only to the hour (tasks.md 1.24).
  assert.equal(stats.catchUpTicksApplied, 71 * 120);
  assert.equal(engine.state.getTick(), 8520);
  assert.ok(engine.state.getWorldAgeHr() >= 71);
});

test('2c. Trans-oceanic attrition + home-turf bonus prevent instant annexation and trigger Δtech² reverse-engineering', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  engine.init(4242, 0x544300B1);
  const node = new ArchipelagoNode(engine, { allowCatchUp: false });

  // Discover peer first
  const beacon = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300A1,
    seqNum: 1,
    srcWorldAgeHr: 0,
    payload: new Uint8Array([8, 26, 0, 1, 2, 3, 4, 4, 0, 0]),
  });
  node.receivePacket(beacon);
  node.drainInbox();

  const peer = node.getPeers()[0];
  const portalReg = peer.portalRegion;
  // Ensure portal region is owned by an alive faction as its core with low tech (10)
  const defender = 0;
  engine.state.setFactionAliveFlags(defender, FactionAliveFlags.ALIVE);
  engine.state.setRegionOwnerId(portalReg, defender);
  engine.state.setRegionCoreOwnerId(portalReg, defender);
  engine.state.setRegionGarrison(portalReg, 80);
  engine.state.setRegionFortification(portalReg, 60);
  engine.state.setFactionTechLevel(defender, 10);

  // Send EXPEDITION from high-tech (tech=26, delta=16) foreign realm with max regiment (180)
  const missionPayload = new Uint8Array(14);
  const dv = new DataView(missionPayload.buffer);
  missionPayload[0] = 2; // srcFactionId
  missionPayload[1] = 26; // foreignTech -> delta = 16 -> gain = 1 + (256 >> 4) = 17, clamped to delta (16)
  dv.setUint16(2, 180, true); // regimentStrength
  missionPayload[8] = 80; // pathogenStrain
  dv.setUint16(9, 60, true); // goldCargo
  missionPayload[12] = 0; // originPortalSlot

  const expPkt = buildSignedPacket({
    msgType: ArchipelagoMsgType.EXPEDITION,
    srcBoardId: 0x544300A1,
    dstBoardId: 0x544300B1,
    seqNum: 2,
    payload: missionPayload,
  });

  node.receivePacket(expPkt);
  node.drainInbox();

  // Single-packet expedition must NOT annex the province
  assert.equal(engine.state.getRegionOwnerId(portalReg), defender);
  assert.ok(engine.state.getRegionGarrison(portalReg) >= 10);

  // Quadratic Δtech² reverse-engineering boosted defender from 10 to 26
  assert.equal(engine.state.getFactionTechLevel(defender), 26);
  assert.equal(node.getStats().reverseEngineeredCount, 1);

  const events = extractEventsFromPool(engine.events, 0);
  const expEv = events.find((e) => e.eventType === EventType.FOREIGN_EXPEDITION);
  assert.ok(expEv, 'expected FOREIGN_EXPEDITION');
  // effectiveForce = 180 * 0.75 = 135 (or 115 if mountain/forest); defStrength = (80 + 60 + ...) * 1.10 >= 154
  assert.ok(expEv.magA < expEv.magB, `expected effectiveForce (${expEv.magA}) < defStrength (${expEv.magB})`);

  const techEv = events.find((e) => e.eventType === EventType.TECH_REVERSE_ENGINEERED);
  assert.ok(techEv, 'expected TECH_REVERSE_ENGINEERED');
  assert.equal(techEv.magA, 16);
  assert.equal(techEv.magB, 26);
});

test('2d. Elder Shock (CULTURE_PLAGUE) injects plague_load, exotic culture shift, unrest, and RELIGIOUS_SCHISM', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  engine.init(7777, 0x544300A2);
  const node = new ArchipelagoNode(engine, { allowCatchUp: false });

  const beacon = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300B2,
    seqNum: 1,
    srcWorldAgeHr: 0,
    payload: new Uint8Array([8, 12, 0, 5, 6, 7, 1, 3, 0, 0]),
  });
  node.receivePacket(beacon);
  node.drainInbox();

  const portalReg = node.getPeers()[0].portalRegion;
  const owner = 0;
  engine.state.setFactionAliveFlags(owner, FactionAliveFlags.ALIVE);
  engine.state.setRegionOwnerId(portalReg, owner);
  engine.state.setRegionPopulation(portalReg, 5000);
  engine.state.setRegionPlagueLoad(portalReg, 10);
  engine.state.setRegionUnrest(portalReg, 40);
  engine.state.setFactionDecadence(owner, 160);
  engine.state.setFactionCulture(owner, 0, 0);
  engine.state.setFactionCulture(owner, 1, 0);

  // Exotic culture (7, 7, 7, 7), high pathogenStrain (200), high memeStrength (220)
  const cpPayload = new Uint8Array([1, 200, 7, 7, 7, 7, portalReg, 220]);
  const cpPkt = buildSignedPacket({
    msgType: ArchipelagoMsgType.CULTURE_PLAGUE,
    srcBoardId: 0x544300A2 === 0x544300B2 ? 0 : 0x544300B2,
    dstBoardId: 0x544300A2,
    seqNum: 2,
    payload: cpPayload,
  });

  node.receivePacket(cpPkt);
  node.drainInbox();

  assert.ok(engine.state.getRegionPlagueLoad(portalReg) >= 60, 'expected Elder Shock plague surge');
  assert.equal(engine.state.getRegionCulture(portalReg, 0), 7);
  assert.equal(engine.state.getRegionCulture(portalReg, 1), 7);
  assert.ok(engine.state.getRegionUnrest(portalReg) >= 55);

  const events = extractEventsFromPool(engine.events, 0);
  assert.ok(events.some((e) => e.eventType === EventType.PLAGUE_OUTBREAK), 'expected PLAGUE_OUTBREAK');
  assert.ok(events.some((e) => e.eventType === EventType.RELIGIOUS_SCHISM), 'expected RELIGIOUS_SCHISM');
});

test('2e. Shrouded-in-Storm triggers after 3 missed beacons, halts dispatches, and recovers on fresh BEACON', async () => {
  const config = await loadBalanceConfig();
  const bus = new VirtualEspNowBus({ useVirtualClock: true });
  const transport = new VirtualEspNow({ bus, boardId: 0x544300C1, dropRate: 0, minLatencyMs: 10, maxLatencyMs: 10 });

  const engine = new SimEngine(config);
  engine.init(9001, 0x544300C1);
  const node = new ArchipelagoNode(engine, {
    transport,
    beaconInterval: 24,
    missionInterval: 12,
    allowCatchUp: false,
  });
  engine.attachArchipelago(node);

  // Receive initial beacon from peer 0x544300C2
  const beacon1 = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300C2,
    seqNum: 1,
    srcWorldAgeHr: 10,
    payload: new Uint8Array([8, 12, 0, 1, 2, 3, 4, 3, 0, 0]),
  });
  node.receivePacket(beacon1);
  node.drainInbox();

  assert.equal(node.getPeers()[0].shrouded, false);

  // Step 3 * 24 = 72 ticks with no packets from peer -> triggers SEA_LANE_STORM
  for (let i = 0; i < 72; i++) {
    engine.step();
  }

  assert.equal(node.getPeers()[0].shrouded, true);
  assert.equal(node.getStats().stormsTriggered, 1);
  const events = extractEventsFromPool(engine.events, 0);
  assert.ok(events.some((e) => e.eventType === EventType.SEA_LANE_STORM));

  // Verify missions halted while shrouded
  const missionsBefore = node.getStats().missionsSent;
  for (let i = 0; i < 36; i++) {
    engine.step();
  }
  assert.equal(node.getStats().missionsSent, missionsBefore);

  // Fresh beacon clears shrouded state and resumes dispatches
  const beacon2 = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300C2,
    seqNum: 2,
    srcWorldAgeHr: 11,
    payload: new Uint8Array([8, 12, 0, 1, 2, 3, 4, 3, 0, 0]),
  });
  node.receivePacket(beacon2);
  node.drainInbox();
  assert.equal(node.getPeers()[0].shrouded, false);

  for (let i = 0; i < 24; i++) {
    engine.step();
  }
  assert.ok(node.getStats().missionsSent > missionsBefore, 'missions should resume after storm clears');

  transport.close();
  bus.close();
});

// ============================================================================
// 3. End-to-End 72h Board A + Fresh Board B Integration via LocalSimDriver
// ============================================================================
test('3. End-to-end 72h Board A + fresh Board B contact integration over VirtualEspNowBus + LocalSimDriver', async () => {
  const config = await loadBalanceConfig();
  const bus = new VirtualEspNowBus({ useVirtualClock: true });

  const driverA = await LocalSimDriver.create({
    seed: 1001,
    boardId: 0x544300A9,
    config,
  });
  driverA.step(72 * 120); // 72h mature elder board
  assert.ok(driverA.getStateView().getWorldAgeHr() >= 72);

  const driverB = await LocalSimDriver.create({
    seed: 5003,
    boardId: 0x544300B9,
    config,
  });
  assert.equal(driverB.getStateView().getWorldAgeHr(), 0);

  driverA.enableArchipelago({ bus, dropRate: 0, minLatencyMs: 50, maxLatencyMs: 150 });
  driverB.enableArchipelago({ bus, dropRate: 0, minLatencyMs: 50, maxLatencyMs: 150 });

  for (let t = 0; t < 480; t++) {
    driverA.step(1);
    driverB.step(1);
    bus.advanceMs(100);
  }

  const statusA = driverA.getArchipelagoStatus();
  const statusB = driverB.getArchipelagoStatus();

  assert.equal(statusA.enabled, true);
  assert.equal(statusB.enabled, true);
  assert.equal(statusA.peers.length, 1);
  assert.equal(statusB.peers.length, 1);
  assert.equal(statusB.simStats.catchUpCount, 1);
  assert.equal(statusB.simStats.catchUpTicksApplied, 71 * 120); // all but the last hour (1.24)
  assert.ok(driverB.getStateView().getWorldAgeHr() >= 71);
  assert.ok(driverB.getStateView().getActiveFactions() >= 3);
  assert.ok(statusA.simStats.missionsSent > 0 && statusB.simStats.missionsSent > 0);
  assert.ok(statusA.simStats.culturePlaguesReceived > 0);

  driverA.disableArchipelago();
  driverB.disableArchipelago();
  bus.close();
});

test('4. Archipelago shrouded reconnection emits EventType.REUNION when peer returns after SEA_LANE_STORM', async () => {
  const config = await loadBalanceConfig();
  const bus = new VirtualEspNowBus({ useVirtualClock: true });
  const engine = new SimEngine(config);
  engine.init(2026, 0x544300E1);
  const transport = new VirtualEspNow({ bus, boardId: 0x544300E1, dropRate: 0 });
  const node = new ArchipelagoNode(engine, {
    transport,
    beaconInterval: 10,
    allowCatchUp: false,
  });

  const payload = new Uint8Array([8, 12, 0, 1, 2, 3, 4, 3, 0, 0]);
  const beacon1 = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300E2,
    seqNum: 1,
    srcWorldAgeHr: 5,
    payload,
  });
  node.receivePacket(beacon1);
  node.drainInbox();
  assert.equal(node.getPeers()[0].shrouded, false);

  // Trigger SEA_LANE_STORM by advancing 3 missed beacons without Rx
  for (let i = 0; i < 35; i++) {
    node.onTick();
  }
  assert.equal(node.getPeers()[0].shrouded, true);

  const beacon2 = buildSignedPacket({
    msgType: ArchipelagoMsgType.BEACON,
    srcBoardId: 0x544300E2,
    seqNum: 2,
    srcWorldAgeHr: 12,
    payload,
  });
  node.receivePacket(beacon2);
  node.drainInbox();

  assert.equal(node.getPeers()[0].shrouded, false);
  const events = extractEventsFromPool(engine.events, 0);
  const reunion = events.find((e) => e.eventType === EventType.REUNION);
  assert.ok(reunion, 'expected EventType.REUNION when shrouded peer reconnects');

  transport.close();
  bus.close();
});
