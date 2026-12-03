import {
  REGION_COUNT,
  FACTION_COUNT,
  REGION_UNOWNED,
  FACTION_NONE,
  PORTAL_UNPAIRED,
  ARCHIPELAGO_PACKET_MAX_SIZE,
  ARCHIPELAGO_HEADER_SIZE,
  ARCHIPELAGO_MAX_PAYLOAD,
  ARCHIPELAGO_MAGIC,
  ARCHIPELAGO_PROTO_VER,
  ArchipelagoMsgType,
  CauseTag,
  EventType,
  RegionBiomeFlags,
  FactionAliveFlags,
} from './constants.js';
import { clampInt, satAddU8, satSubU8, satAddU16, satSubU16, satAddI16 } from './math.js';
import { ArchipelagoPacketView } from './state.js';
import { emitMilestoneEvent } from './events.js';

const MAX_PEERS = 20;
const INBOX_CAPACITY = 64;
const SEQ_RING_SIZE = 8;
const BROADCAST_BOARD_ID = 0xFFFFFFFF;
const BEACHHEAD_REGIMENT_CAP = 180;

const BEACON_PAYLOAD_LEN = 10;
const MISSION_PAYLOAD_LEN = 14;
const CULTURE_PLAGUE_PAYLOAD_LEN = 8;

// Familiarity (tasks.md 1.13): islands that live side by side stop being news.
// Each visit from a peer (a fleet, an expedition, ships coming home) adds to it; it
// fades while apart, so a reunion after a day away lands with most of its old force.
const FAMILIARITY_PER_VISIT = 32;
const FAMILIARITY_DECAY_TICKS = 8; // -1 every 8 ticks: 255 -> 0 in 17 h apart
// After this many landings the peer's ships try the next stretch of coast.
const LANDINGS_PER_SHORE = 8;
// Below this contact strength (familiarity about 146 of 255) a schism is no longer big news.
const FAMILIAR_STRENGTH = 128;

/** How hard a visit lands, 33..256 of 256: a stranger at full force, an old neighbour at an eighth. */
function contactStrength(familiarity) {
  return 256 - ((familiarity * 7) >> 3);
}

/**
 * Pure-integer, preallocated-buffer ESP-NOW Archipelago protocol node (T3.2).
 * Implements BEACON discovery, headless Genesis Catch-Up, sea-lane missions,
 * trans-oceanic logistics attrition, home-turf guerrilla defense, quadratic
 * battle-debris reverse-engineering, Elder Shock pathogen/meme return fleets,
 * and Shrouded-in-Storm detection.
 */
export class ArchipelagoNode {
  constructor(engine, options = {}) {
    this.engine = engine;
    this.transport = options.transport ?? null;
    this.beaconInterval = (options.beaconInterval ?? 24) | 0;
    if (this.beaconInterval < 1) this.beaconInterval = 1;
    this.missionInterval = (options.missionInterval ?? 36) | 0;
    if (this.missionInterval < 1) this.missionInterval = 1;
    this.allowCatchUp = options.allowCatchUp !== false;
    this.maxCatchUpTicks = (options.maxCatchUpTicks ?? 20000) | 0;

    this.isCatchingUp = false;
    this.portsOpen = options.portsOpen !== false;

    // Deferred catch-up (the firmware's mode, `deferred_catch_up = true` in main.cpp):
    // a beacon only queues the Genesis catch-up; the caller runs it afterwards in
    // chunks with stepCatchUpChunk(), so the rest of this on_tick (and its inbox)
    // finishes first. Off by default: the virtual archipelago soak runs it inline.
    this.deferredCatchUp = options.deferredCatchUp === true;
    this._pendingCatchUpTicks = 0;
    this._pendingCatchUpSlot = 0;

    this._txSeq = 1;
    this._tickCounter = 0;
    this._missionPeerCursor = 0;

    // Preallocated TX / RX scratch packets
    this._txBuffer = new ArrayBuffer(ARCHIPELAGO_PACKET_MAX_SIZE);
    this._txPacket = new ArchipelagoPacketView(this._txBuffer);
    this._rxBuffer = new ArrayBuffer(ARCHIPELAGO_PACKET_MAX_SIZE);
    this._rxPacket = new ArchipelagoPacketView(this._rxBuffer);

    // Preallocated 64-slot inbound packet ring buffer
    this._inboxBuffers = new Uint8Array(INBOX_CAPACITY * ARCHIPELAGO_PACKET_MAX_SIZE);
    this._inboxLengths = new Uint8Array(INBOX_CAPACITY);
    this._inboxHead = 0;
    this._inboxTail = 0;
    this._inboxCount = 0;

    // Preallocated 20-peer table (matching portal_peer_idx 0..19)
    this._peerActive = new Uint8Array(MAX_PEERS);
    this._peerBoardId = new Uint32Array(MAX_PEERS);
    this._peerSeqRing = new Uint16Array(MAX_PEERS * SEQ_RING_SIZE);
    this._peerSeqRingHead = new Uint8Array(MAX_PEERS);
    this._peerSeqRingCount = new Uint8Array(MAX_PEERS);
    this._peerWorldAgeHr = new Uint16Array(MAX_PEERS);
    this._peerPortalRegion = new Uint8Array(MAX_PEERS);
    this._peerPortalRegion.fill(REGION_UNOWNED);
    this._peerRemotePortalSlot = new Uint8Array(MAX_PEERS);
    this._peerTicksSinceRx = new Uint32Array(MAX_PEERS);
    this._peerShrouded = new Uint8Array(MAX_PEERS);
    this._peerLastKnownTech = new Uint8Array(MAX_PEERS);
    this._peerLastKnownActiveFactions = new Uint8Array(MAX_PEERS);
    this._peerLastKnownMaxPlague = new Uint8Array(MAX_PEERS);
    this._peerCulture = new Uint8Array(MAX_PEERS * 4);
    this._peerCatchUpDone = new Uint8Array(MAX_PEERS);
    this._peerFamiliarity = new Uint8Array(MAX_PEERS);
    this._peerLandings = new Uint8Array(MAX_PEERS);
    // Each neighbour gets expeditions and trade fleets in turn (tasks.md 1.15): 1 = the next
    // mission to this peer is an expedition. One shared toggle locked a peer to one kind.
    this._peerExpeditionNext = new Uint8Array(MAX_PEERS);

    this._cultureSum = new Uint16Array(4);

    this.stats = {
      txPackets: 0,
      rxPackets: 0,
      rxInvalid: 0,
      rxDuplicates: 0,
      beaconsSent: 0,
      beaconsReceived: 0,
      catchUpCount: 0,
      catchUpTicksApplied: 0,
      missionsSent: 0,
      tradeFleetsSent: 0,
      expeditionsSent: 0,
      culturePlaguesSent: 0,
      tradeFleetsReceived: 0,
      expeditionsReceived: 0,
      culturePlaguesReceived: 0,
      stormsTriggered: 0,
      reverseEngineeredCount: 0,
    };
  }

  setTransport(transport) {
    this.transport = transport ?? null;
  }

  _nextSeq() {
    const seq = this._txSeq & 0xFFFF;
    this._txSeq = (this._txSeq + 1) & 0xFFFF;
    if (this._txSeq === 0) this._txSeq = 1;
    return seq;
  }

  _findPeerSlot(boardId) {
    const id = boardId >>> 0;
    for (let i = 0; i < MAX_PEERS; i++) {
      if (this._peerActive[i] !== 0 && this._peerBoardId[i] === id) {
        return i;
      }
    }
    return -1;
  }

  _isDuplicateSeq(slot, seqNum) {
    const count = this._peerSeqRingCount[slot];
    const base = slot * SEQ_RING_SIZE;
    const seq = seqNum & 0xFFFF;
    for (let i = 0; i < count; i++) {
      if (this._peerSeqRing[base + i] === seq) {
        return true;
      }
    }
    return false;
  }

  _recordSeq(slot, seqNum) {
    const base = slot * SEQ_RING_SIZE;
    const head = this._peerSeqRingHead[slot];
    this._peerSeqRing[base + head] = seqNum & 0xFFFF;
    this._peerSeqRingHead[slot] = (head + 1) % SEQ_RING_SIZE;
    if (this._peerSeqRingCount[slot] < SEQ_RING_SIZE) {
      this._peerSeqRingCount[slot]++;
    }
  }

  _findOrPairPortalRegion(slot) {
    const existing = this._peerPortalRegion[slot];
    if (existing < REGION_COUNT) {
      return existing;
    }
    const state = this.engine.state;
    // 1. Prefer unpaired coastal PORTAL region
    for (let r = 0; r < REGION_COUNT; r++) {
      const bf = state.getRegionBiomeFlags(r);
      if (
        (bf & RegionBiomeFlags.PORTAL) !== 0 &&
        state.getRegionPortalPeerIdx(r) === PORTAL_UNPAIRED
      ) {
        state.setRegionPortalPeerIdx(r, slot);
        this._peerPortalRegion[slot] = r;
        return r;
      }
    }
    // 2. Fallback to any unpaired COAST region
    for (let r = 0; r < REGION_COUNT; r++) {
      const bf = state.getRegionBiomeFlags(r);
      if (
        (bf & RegionBiomeFlags.COAST) !== 0 &&
        state.getRegionPortalPeerIdx(r) === PORTAL_UNPAIRED
      ) {
        state.setRegionPortalPeerIdx(r, slot);
        this._peerPortalRegion[slot] = r;
        return r;
      }
    }
    // 3. Fallback to any PORTAL or COAST region (shared sea lane)
    for (let r = 0; r < REGION_COUNT; r++) {
      if ((state.getRegionBiomeFlags(r) & RegionBiomeFlags.PORTAL) !== 0) {
        this._peerPortalRegion[slot] = r;
        return r;
      }
    }
    for (let r = 0; r < REGION_COUNT; r++) {
      if ((state.getRegionBiomeFlags(r) & RegionBiomeFlags.COAST) !== 0) {
        this._peerPortalRegion[slot] = r;
        return r;
      }
    }
    this._peerPortalRegion[slot] = 0;
    return 0;
  }

  /**
   * Move a peer's landing to the next free stretch of coast (tasks.md 1.13), so a
   * neighbour's ships touch more of the island than one province. Keeps the current
   * one when no other coast is free.
   */
  _rotatePortalRegion(slot) {
    const state = this.engine.state;
    const cur = this._peerPortalRegion[slot];
    if (cur >= REGION_COUNT) return;
    for (let k = 1; k < REGION_COUNT; k++) {
      const r = (cur + k) % REGION_COUNT;
      if ((state.getRegionBiomeFlags(r) & (RegionBiomeFlags.COAST | RegionBiomeFlags.PORTAL)) === 0) continue;
      if (state.getRegionPortalPeerIdx(r) !== PORTAL_UNPAIRED) continue;
      if (state.getRegionPortalPeerIdx(cur) === slot) state.setRegionPortalPeerIdx(cur, PORTAL_UNPAIRED);
      state.setRegionPortalPeerIdx(r, slot);
      this._peerPortalRegion[slot] = r;
      return;
    }
  }

  _findLocalPortalOwner(portalReg) {
    const state = this.engine.state;
    const direct = state.getRegionOwnerId(portalReg);
    if (direct < FACTION_COUNT && (state.getFactionAliveFlags(direct) & FactionAliveFlags.ALIVE) !== 0) {
      return direct;
    }
    // Fallback: pick an alive coastal owner or strongest alive faction
    for (let r = 0; r < REGION_COUNT; r++) {
      if ((state.getRegionBiomeFlags(r) & RegionBiomeFlags.COAST) === 0) continue;
      const o = state.getRegionOwnerId(r);
      if (o < FACTION_COUNT && (state.getFactionAliveFlags(o) & FactionAliveFlags.ALIVE) !== 0) {
        return o;
      }
    }
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
        return f;
      }
    }
    return FACTION_NONE;
  }

  _transmitPacket(msgType, dstBoardId, portalSlot, payloadLen) {
    if (!this.transport || typeof this.transport.send !== 'function') {
      return false;
    }
    const state = this.engine.state;
    const pkt = this._txPacket;
    pkt.setMagic(ARCHIPELAGO_MAGIC);
    pkt.setProtoVer(ARCHIPELAGO_PROTO_VER);
    pkt.setMsgType(msgType);
    pkt.setSrcBoardId(state.getBoardId());
    pkt.setDstBoardId(dstBoardId >>> 0);
    pkt.setSeqNum(this._nextSeq());
    pkt.setSrcWorldAgeHr(state.getWorldAgeHr());
    pkt.setPortalSlot(portalSlot & 0xFF);
    pkt.setPayloadLen(payloadLen);
    pkt.updateCrc16();

    const totalBytes = ARCHIPELAGO_HEADER_SIZE + payloadLen;
    this.transport.send(pkt.bytes.slice(0, totalBytes));
    this.stats.txPackets++;
    return true;
  }

  sendBeacon() {
    const state = this.engine.state;
    const pkt = this._txPacket;

    let activeFactions = 0;
    let techSum = 0;
    let topRegions = 0;
    let topDecadence = 0;
    this._cultureSum.fill(0);

    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      activeFactions++;
      techSum += state.getFactionTechLevel(f);
      const nr = state.getFactionNumRegions(f);
      if (nr > topRegions) {
        topRegions = nr;
        topDecadence = state.getFactionDecadence(f);
      }
      for (let axis = 0; axis < 4; axis++) {
        this._cultureSum[axis] += state.getFactionCulture(f, axis);
      }
    }

    let maxPlague = 0;
    let firstPortal = 0;
    for (let r = 0; r < REGION_COUNT; r++) {
      const p = state.getRegionPlagueLoad(r);
      if (p > maxPlague) maxPlague = p;
      if (firstPortal === 0 && (state.getRegionBiomeFlags(r) & RegionBiomeFlags.PORTAL) !== 0) {
        firstPortal = r;
      }
    }

    const avgTech = activeFactions > 0 ? ((techSum / activeFactions) | 0) : 10;

    pkt.setPayloadByte(0, activeFactions & 0xFF);
    pkt.setPayloadByte(1, avgTech & 0xFF);
    pkt.setPayloadByte(2, maxPlague & 0xFF);
    for (let axis = 0; axis < 4; axis++) {
      const c = activeFactions > 0 ? ((this._cultureSum[axis] / activeFactions) | 0) : 0;
      pkt.setPayloadByte(3 + axis, c & 0xFF);
    }
    pkt.setPayloadByte(7, topRegions & 0xFF);
    pkt.setPayloadByte(8, topDecadence & 0xFF);
    pkt.setPayloadByte(9, 0);

    if (this._transmitPacket(ArchipelagoMsgType.BEACON, BROADCAST_BOARD_ID, firstPortal, BEACON_PAYLOAD_LEN)) {
      this.stats.beaconsSent++;
      return true;
    }
    return false;
  }

  _sendMissionToPeer(slot, forceType = -1) {
    if (this._peerActive[slot] === 0 || this._peerShrouded[slot] !== 0) {
      return false;
    }
    const state = this.engine.state;
    const portalReg = this._findOrPairPortalRegion(slot);
    const srcFaction = this._findLocalPortalOwner(portalReg);
    if (srcFaction === FACTION_NONE) {
      return false;
    }

    const isExpedition =
      forceType >= 0
        ? forceType === ArchipelagoMsgType.EXPEDITION
        : this._peerExpeditionNext[slot] === 1;
    this._peerExpeditionNext[slot] = isExpedition ? 0 : 1;

    const msgType = isExpedition ? ArchipelagoMsgType.EXPEDITION : ArchipelagoMsgType.TRADE_FLEET;
    const tech = state.getFactionTechLevel(srcFaction);
    const manpower = state.getFactionManpower(srcFaction);
    const treasury = state.getFactionTreasury(srcFaction);
    const decadence = state.getFactionDecadence(srcFaction);

    let regiment = clampInt(manpower >> 3, 40, BEACHHEAD_REGIMENT_CAP);
    let goldCargo = clampInt(treasury >> 4, 20, 220);
    if (!isExpedition) {
      regiment = clampInt(regiment >> 1, 25, 90);
    } else {
      goldCargo = clampInt(goldCargo >> 1, 15, 90);
      state.setFactionManpower(srcFaction, satSubU16(manpower, regiment >> 1));
    }

    let localMaxPlague = 0;
    for (let r = 0; r < REGION_COUNT; r++) {
      const p = state.getRegionPlagueLoad(r);
      if (p > localMaxPlague) localMaxPlague = p;
    }
    const pathogenStrain = clampInt(40 + (localMaxPlague >> 1) + ((state.getTick() >> 2) & 63), 40, 220);

    const pkt = this._txPacket;
    const pv = pkt.view;
    const pBase = 20;

    pkt.setPayloadByte(0, srcFaction & 0xFF);
    pkt.setPayloadByte(1, tech & 0xFF);
    pv.setUint16(pBase + 2, regiment & 0xFFFF, true);
    for (let axis = 0; axis < 4; axis++) {
      pkt.setPayloadByte(4 + axis, state.getFactionCulture(srcFaction, axis));
    }
    pkt.setPayloadByte(8, pathogenStrain & 0xFF);
    pv.setUint16(pBase + 9, goldCargo & 0xFFFF, true);
    pkt.setPayloadByte(11, decadence & 0xFF);
    pkt.setPayloadByte(12, portalReg & 0xFF);
    pkt.setPayloadByte(13, slot & 0xFF);

    const sent = this._transmitPacket(msgType, this._peerBoardId[slot], portalReg, MISSION_PAYLOAD_LEN);
    if (sent) {
      this.stats.missionsSent++;
      if (isExpedition) {
        this.stats.expeditionsSent++;
      } else {
        this.stats.tradeFleetsSent++;
      }
    }
    return sent;
  }

  _sendCulturePlagueReturn(slot, originFactionId, originPortalSlot, localPortalReg, defenderFaction) {
    if (this._peerActive[slot] === 0) return false;
    const state = this.engine.state;
    const pkt = this._txPacket;

    let maxLocalPlague = 0;
    for (let r = 0; r < REGION_COUNT; r++) {
      const p = state.getRegionPlagueLoad(r);
      if (p > maxLocalPlague) maxLocalPlague = p;
    }

    const pathogenStrain = clampInt(
      70 + (maxLocalPlague >> 1) + ((state.getTick() ^ (localPortalReg * 13)) & 63),
      70,
      235
    );
    const memeStrength = clampInt(
      90 + ((state.getRegionProsperity(localPortalReg) >> 6) & 127),
      90,
      240
    );

    pkt.setPayloadByte(0, originFactionId & 0xFF);
    pkt.setPayloadByte(1, pathogenStrain & 0xFF);
    for (let axis = 0; axis < 4; axis++) {
      const c =
        defenderFaction < FACTION_COUNT
          ? state.getFactionCulture(defenderFaction, axis)
          : state.getRegionCulture(localPortalReg, axis);
      // Shift by +3 mod 8 when exotic to ensure distinct foreign cultural meme pressure
      pkt.setPayloadByte(2 + axis, c & 0xFF);
    }
    pkt.setPayloadByte(6, originPortalSlot & 0xFF);
    pkt.setPayloadByte(7, memeStrength & 0xFF);

    if (
      this._transmitPacket(
        ArchipelagoMsgType.CULTURE_PLAGUE,
        this._peerBoardId[slot],
        localPortalReg,
        CULTURE_PLAGUE_PAYLOAD_LEN
      )
    ) {
      this.stats.culturePlaguesSent++;
      return true;
    }
    return false;
  }

  receivePacket(bytes) {
    if (!bytes || typeof bytes.byteLength !== 'number') {
      this.stats.rxInvalid++;
      return false;
    }
    const len = bytes.byteLength | 0;
    if (len < ARCHIPELAGO_HEADER_SIZE || len > ARCHIPELAGO_PACKET_MAX_SIZE) {
      this.stats.rxInvalid++;
      return false;
    }
    if (this._inboxCount >= INBOX_CAPACITY) {
      this.stats.rxInvalid++;
      return false;
    }

    const dstOffset = this._inboxTail * ARCHIPELAGO_PACKET_MAX_SIZE;
    const srcView =
      bytes instanceof Uint8Array
        ? bytes
        : new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, len);
    this._inboxBuffers.set(srcView, dstOffset);
    this._inboxLengths[this._inboxTail] = len;
    this._inboxTail = (this._inboxTail + 1) % INBOX_CAPACITY;
    this._inboxCount++;
    return true;
  }

  drainInbox() {
    while (this._inboxCount > 0) {
      const idx = this._inboxHead;
      const len = this._inboxLengths[idx];
      const srcOffset = idx * ARCHIPELAGO_PACKET_MAX_SIZE;

      this._rxPacket.bytes.fill(0);
      this._rxPacket.bytes.set(
        this._inboxBuffers.subarray(srcOffset, srcOffset + len),
        0
      );

      this._inboxHead = (idx + 1) % INBOX_CAPACITY;
      this._inboxCount--;

      this._processRxPacket(len);
    }
  }

  _processRxPacket(rawLen) {
    const pkt = this._rxPacket;
    const state = this.engine.state;
    const localBoardId = state.getBoardId();

    if (pkt.getMagic() !== ARCHIPELAGO_MAGIC || pkt.getProtoVer() !== ARCHIPELAGO_PROTO_VER) {
      this.stats.rxInvalid++;
      return;
    }
    const plen = pkt.getPayloadLen();
    if (plen > ARCHIPELAGO_MAX_PAYLOAD || ARCHIPELAGO_HEADER_SIZE + plen !== rawLen) {
      this.stats.rxInvalid++;
      return;
    }
    if (!pkt.verifyCrc16()) {
      this.stats.rxInvalid++;
      return;
    }

    const srcBoardId = pkt.getSrcBoardId();
    const dstBoardId = pkt.getDstBoardId();
    if (srcBoardId === 0 || srcBoardId === localBoardId) {
      return;
    }
    if (dstBoardId !== BROADCAST_BOARD_ID && dstBoardId !== localBoardId) {
      return;
    }

    const msgType = pkt.getMsgType();
    const seqNum = pkt.getSeqNum();
    let slot = this._findPeerSlot(srcBoardId);

    if (slot >= 0 && this._isDuplicateSeq(slot, seqNum)) {
      this.stats.rxDuplicates++;
      return;
    }

    this.stats.rxPackets++;

    if (msgType === ArchipelagoMsgType.BEACON) {
      if (plen < BEACON_PAYLOAD_LEN) {
        this.stats.rxInvalid++;
        return;
      }
      this._handleBeacon(pkt, srcBoardId, seqNum, slot);
      return;
    }

    if (slot < 0) {
      // Unpaired peer sending direct mission before beacon; ignore cleanly until beacon discovery
      return;
    }

    this._recordSeq(slot, seqNum);
    this._clearPeerShroud(slot);
    this._peerTicksSinceRx[slot] = 0;

    if (this.isCatchingUp) {
      return;
    }

    if (msgType === ArchipelagoMsgType.TRADE_FLEET || msgType === ArchipelagoMsgType.EXPEDITION) {
      if (plen < MISSION_PAYLOAD_LEN) {
        this.stats.rxInvalid++;
        return;
      }
      this._handleMission(pkt, slot, msgType);
    } else if (msgType === ArchipelagoMsgType.CULTURE_PLAGUE) {
      if (plen < CULTURE_PLAGUE_PAYLOAD_LEN) {
        this.stats.rxInvalid++;
        return;
      }
      this._handleCulturePlague(pkt, slot);
    }
  }

  _clearPeerShroud(slot) {
    if (this._peerShrouded[slot] === 0) return;
    this._peerShrouded[slot] = 0;
    const portalReg =
      this._peerPortalRegion[slot] < REGION_COUNT
        ? this._peerPortalRegion[slot]
        : this._findOrPairPortalRegion(slot);
    const portalOwner = this._findLocalPortalOwner(portalReg);
    emitMilestoneEvent(
      this.engine.state,
      this.engine.events,
      this.engine._lastFactionEvent,
      EventType.REUNION,
      10,
      CauseTag.FOREIGN_CONTACT,
      portalOwner,
      0xF0 | (slot & 0x0F),
      portalReg,
      this._peerWorldAgeHr[slot],
      this._peerTicksSinceRx[slot] & 0x7FFF
    );
  }

  _handleBeacon(pkt, srcBoardId, seqNum, existingSlot) {
    const state = this.engine.state;
    this.stats.beaconsReceived++;

    let slot = existingSlot;
    let isFirstContact = false;

    if (slot < 0) {
      for (let i = 0; i < MAX_PEERS; i++) {
        if (this._peerActive[i] === 0) {
          slot = i;
          break;
        }
      }
      if (slot < 0) {
        return;
      }
      this._peerActive[slot] = 1;
      this._peerBoardId[slot] = srcBoardId >>> 0;
      this._peerSeqRingHead[slot] = 0;
      this._peerSeqRingCount[slot] = 0;
      this._peerCatchUpDone[slot] = 0;
      this._peerFamiliarity[slot] = 0;
      this._peerLandings[slot] = 0;
      this._peerExpeditionNext[slot] = 0;
      isFirstContact = true;
    }

    this._recordSeq(slot, seqNum);
    this._clearPeerShroud(slot);
    this._peerTicksSinceRx[slot] = 0;

    const remoteAgeHr = pkt.getSrcWorldAgeHr();
    this._peerWorldAgeHr[slot] = remoteAgeHr;
    this._peerRemotePortalSlot[slot] = pkt.getPortalSlot();
    this._peerLastKnownActiveFactions[slot] = pkt.getPayloadByte(0);
    this._peerLastKnownTech[slot] = pkt.getPayloadByte(1);
    this._peerLastKnownMaxPlague[slot] = pkt.getPayloadByte(2);
    for (let axis = 0; axis < 4; axis++) {
      this._peerCulture[slot * 4 + axis] = pkt.getPayloadByte(3 + axis);
    }

    const portalReg = this._findOrPairPortalRegion(slot);

    if (isFirstContact) {
      const portalOwner = this._findLocalPortalOwner(portalReg);
      emitMilestoneEvent(
        state,
        this.engine.events,
        this.engine._lastFactionEvent,
        EventType.FOREIGN_FIRST_CONTACT,
        12,
        CauseTag.FOREIGN_CONTACT,
        portalOwner,
        0xF0 | (slot & 0x0F),
        portalReg,
        remoteAgeHr,
        this._peerLastKnownTech[slot]
      );
    }

    const localAgeHr = state.getWorldAgeHr();
    if (
      this.allowCatchUp &&
      !this.isCatchingUp &&
      this._peerCatchUpDone[slot] === 0 &&
      remoteAgeHr > localAgeHr
    ) {
      const gapHr = remoteAgeHr - localAgeHr;
      const eraPulse = this.engine.config.anti_stagnation.era_pulse_ticks;
      // A beacon's age is known only to the hour, so a one-hour gap may be a single tick
      // (two islands of the same age either side of an hour mark). Catch up all but the
      // last hour: never past the elder, and same-age islands don't jump (tasks.md 1.24).
      const rawTicks = (gapHr - 1) * eraPulse;
      const catchUpTicks = rawTicks > this.maxCatchUpTicks ? this.maxCatchUpTicks : rawTicks;
      this._peerCatchUpDone[slot] = 1;

      if (catchUpTicks > 0 && this.deferredCatchUp) {
        this._pendingCatchUpTicks = catchUpTicks;
        this._pendingCatchUpSlot = slot;
        this.isCatchingUp = true;
      } else if (catchUpTicks > 0) {
        this.isCatchingUp = true;
        for (let t = 0; t < catchUpTicks; t++) {
          this.engine.step();
        }
        this.isCatchingUp = false;
        this.stats.catchUpCount++;
        this.stats.catchUpTicksApplied += catchUpTicks;
        this._peerTicksSinceRx[slot] = 0;
        this.portsOpen = true;
      }
    }
  }

  _applyReverseEngineering(defenderFaction, foreignTech, slot, regionId) {
    if (defenderFaction >= FACTION_COUNT) return;
    const state = this.engine.state;
    const localTech = state.getFactionTechLevel(defenderFaction);
    const delta = (foreignTech | 0) - (localTech | 0);
    if (delta <= 0) return;

    const scale = this.engine.config.asymmetric_scaling.reverse_engineering_quad_scale;
    const gain = clampInt(1 + ((delta * delta) >> scale), 1, delta);
    const nextTech = satAddU8(localTech, gain);
    state.setFactionTechLevel(defenderFaction, nextTech);
    this.stats.reverseEngineeredCount++;

    emitMilestoneEvent(
      state,
      this.engine.events,
      this.engine._lastFactionEvent,
      EventType.TECH_REVERSE_ENGINEERED,
      9,
      CauseTag.FOREIGN_CONTACT,
      defenderFaction,
      0xF0 | (slot & 0x0F),
      regionId,
      gain,
      nextTech
    );
  }

  _handleMission(pkt, slot, msgType) {
    const state = this.engine.state;
    const asym = this.engine.config.asymmetric_scaling;
    const pv = pkt.view;
    const pBase = 20;

    const srcFactionId = pkt.getPayloadByte(0);
    const foreignTech = pkt.getPayloadByte(1);
    const regimentStrength = pv.getUint16(pBase + 2, true);
    const goldCargo = pv.getUint16(pBase + 9, true);
    const originPortalSlot = pkt.getPayloadByte(12);

    const portalReg = this._findOrPairPortalRegion(slot);
    const strength = contactStrength(this._peerFamiliarity[slot]);
    this._peerFamiliarity[slot] = satAddU8(this._peerFamiliarity[slot], FAMILIARITY_PER_VISIT);
    let defenderFaction = state.getRegionOwnerId(portalReg);
    let engageRegion = portalReg;

    if (defenderFaction >= FACTION_COUNT) {
      defenderFaction = this._findLocalPortalOwner(portalReg);
      if (defenderFaction < FACTION_COUNT) {
        const cap = state.getFactionCapitalRegion(defenderFaction);
        if (cap < REGION_COUNT) engageRegion = cap;
      }
    }

    if (msgType === ArchipelagoMsgType.TRADE_FLEET) {
      this.stats.tradeFleetsReceived++;
      if (defenderFaction < FACTION_COUNT) {
        const gainGold = clampInt(goldCargo >> 1, 15, 120);
        state.setFactionTreasury(
          defenderFaction,
          satAddU16(state.getFactionTreasury(defenderFaction), gainGold)
        );
        state.setRegionProsperity(
          engageRegion,
          satAddU16(state.getRegionProsperity(engageRegion), 120)
        );
        this._applyReverseEngineering(defenderFaction, foreignTech, slot, engageRegion);
      }
    } else {
      // ArchipelagoMsgType.EXPEDITION
      this.stats.expeditionsReceived++;

      const cappedRegiment =
        regimentStrength > BEACHHEAD_REGIMENT_CAP ? BEACHHEAD_REGIMENT_CAP : regimentStrength;
      let effectiveForce =
        ((cappedRegiment * (100 - asym.ocean_attrition_pct)) / 100) | 0;

      const defBiome = state.getRegionBiomeFlags(engageRegion);
      const isMountain = (defBiome & RegionBiomeFlags.MTN) !== 0;
      const isForest = (defBiome & RegionBiomeFlags.BIOME_MASK) === 1;
      const terrainGuerrilla = (isMountain ? 35 : 0) + (isForest ? 20 : 0);

      if (terrainGuerrilla > 0) {
        effectiveForce = effectiveForce > 20 ? effectiveForce - 20 : 10;
      }

      const defGar = state.getRegionGarrison(engageRegion);
      const defFort = state.getRegionFortification(engageRegion);
      const homeBonus =
        defenderFaction < FACTION_COUNT &&
        state.getRegionCoreOwnerId(engageRegion) === defenderFaction
          ? asym.home_turf_damage_bonus_pct
          : 0;
      const defStrength =
        (((defGar + defFort + terrainGuerrilla) * (100 + homeBonus)) / 100) | 0;

      const garDmg = clampInt((clampInt(effectiveForce >> 4, 4, 20) * strength) >> 8, 1, 20);
      const nextGar = satSubU8(defGar, garDmg);
      state.setRegionGarrison(engageRegion, nextGar < 10 ? 10 : nextGar);

      if (effectiveForce > defStrength && defenderFaction < FACTION_COUNT) {
        const treas = state.getFactionTreasury(defenderFaction);
        const loot = clampInt(treas >> 4, 0, treas > 20 ? treas - 20 : 0);
        state.setFactionTreasury(defenderFaction, satSubU16(treas, loot));
        state.setRegionProsperity(
          engageRegion,
          satSubU16(state.getRegionProsperity(engageRegion), 60)
        );
      } else if (defenderFaction < FACTION_COUNT) {
        state.setFactionRenown(
          defenderFaction,
          satAddU16(state.getFactionRenown(defenderFaction), 12)
        );
        state.setFactionEraScore(
          defenderFaction,
          satAddI16(state.getFactionEraScore(defenderFaction), 6)
        );
      }

      emitMilestoneEvent(
        state,
        this.engine.events,
        this.engine._lastFactionEvent,
        EventType.FOREIGN_EXPEDITION,
        8,
        CauseTag.FOREIGN_CONTACT,
        0xF0 | (slot & 0x0F),
        defenderFaction < FACTION_COUNT ? defenderFaction : FACTION_NONE,
        engageRegion,
        effectiveForce,
        defStrength
      );

      if (defenderFaction < FACTION_COUNT) {
        this._applyReverseEngineering(defenderFaction, foreignTech, slot, engageRegion);
      }
    }

    // Returning ships carry novel pathogen strain & exotic memes ("The Elder Shock")
    this._sendCulturePlagueReturn(slot, srcFactionId, originPortalSlot, portalReg, defenderFaction);

    this._peerLandings[slot]++;
    if (this._peerLandings[slot] >= LANDINGS_PER_SHORE) {
      this._peerLandings[slot] = 0;
      this._rotatePortalRegion(slot);
    }
  }

  _handleCulturePlague(pkt, slot) {
    const state = this.engine.state;
    this.stats.culturePlaguesReceived++;

    const pathogenStrain = pkt.getPayloadByte(1);
    const originPortalSlot = pkt.getPayloadByte(6);
    const memeStrength = pkt.getPayloadByte(7);

    let portalReg =
      originPortalSlot < REGION_COUNT ? originPortalSlot : this._findOrPairPortalRegion(slot);
    if ((state.getRegionBiomeFlags(portalReg) & RegionBiomeFlags.COAST) === 0) {
      portalReg = this._findOrPairPortalRegion(slot);
    }

    const owner = state.getRegionOwnerId(portalReg);
    const pop = state.getRegionPopulation(portalReg);
    const decadence = owner < FACTION_COUNT ? state.getFactionDecadence(owner) : 40;
    const strength = contactStrength(this._peerFamiliarity[slot]);
    this._peerFamiliarity[slot] = satAddU8(this._peerFamiliarity[slot], FAMILIARITY_PER_VISIT);

    // Elder Shock pathogen surge scaled by population & decadence
    const popScale = clampInt(pop >> 9, 1, 20);
    const decScale = clampInt(1 + (decadence >> 5), 1, 9);
    const plagueDelta = clampInt((clampInt((pathogenStrain * (popScale + decScale)) >> 5, 25, 130) * strength) >> 8, 3, 130);
    const oldPlague = state.getRegionPlagueLoad(portalReg);
    const newPlague = satAddU8(oldPlague, plagueDelta);
    state.setRegionPlagueLoad(portalReg, newPlague);

    if (newPlague >= 60 && (oldPlague < 60 || plagueDelta >= 40)) {
      this.engine._plaguePeakEmitted[portalReg] = 1;
      emitMilestoneEvent(
        state,
        this.engine.events,
        this.engine._lastFactionEvent,
        EventType.PLAGUE_OUTBREAK,
        10,
        CauseTag.FOREIGN_CONTACT,
        owner < FACTION_COUNT ? owner : FACTION_NONE,
        0xF0 | (slot & 0x0F),
        portalReg,
        newPlague,
        pop
      );
    }

    // Exotic meme shock: shift coastal culture and inject unrest
    // A schism only when the faith actually changes (tasks.md 1.13), not on every ship.
    let faithChanged = false;
    for (let axis = 0; axis < 2; axis++) {
      const exoticVal = pkt.getPayloadByte(2 + axis) & 7;
      if (state.getRegionCulture(portalReg, axis) !== exoticVal) faithChanged = true;
      state.setRegionCulture(portalReg, axis, exoticVal);
    }

    const unrestDelta = clampInt((clampInt(14 + (decadence >> 3) + (memeStrength >> 4), 14, 60) * strength) >> 8, 2, 60);
    const newUnrest = satAddU8(state.getRegionUnrest(portalReg), unrestDelta);
    state.setRegionUnrest(portalReg, newUnrest);

    if (owner < FACTION_COUNT) {
      let culturalDist = 0;
      for (let axis = 0; axis < 4; axis++) {
        const d = state.getRegionCulture(portalReg, axis) - state.getFactionCulture(owner, axis);
        culturalDist += d < 0 ? -d : d;
      }
      if (faithChanged && (newUnrest >= 55 || culturalDist >= 6)) {
        // From a stranger it's news; from an old neighbour, a line in the annals.
        emitMilestoneEvent(
          state,
          this.engine.events,
          this.engine._lastFactionEvent,
          EventType.RELIGIOUS_SCHISM,
          strength >= FAMILIAR_STRENGTH ? 9 : 7,
          CauseTag.FOREIGN_CONTACT,
          owner,
          0xF0 | (slot & 0x0F),
          portalReg,
          newUnrest,
          culturalDist
        );
      }
    }
  }

  /** Ticks of deferred Genesis catch-up still to run (0 when none is pending). */
  get pendingCatchUpTicks() {
    return this._pendingCatchUpTicks;
  }

  /**
   * Run up to maxTicks of a pending deferred catch-up, mirroring
   * ArchipelagoNode::step_catch_up_chunk() (the firmware runs 50 per call).
   * Returns the ticks run.
   */
  stepCatchUpChunk(maxTicks) {
    if (this._pendingCatchUpTicks === 0) return 0;
    const chunk = this._pendingCatchUpTicks > maxTicks ? maxTicks : this._pendingCatchUpTicks;
    this.isCatchingUp = true;
    for (let t = 0; t < chunk; t++) {
      this.engine.step();
    }
    this._pendingCatchUpTicks -= chunk;
    this.stats.catchUpTicksApplied += chunk;
    if (this._pendingCatchUpTicks === 0) {
      this.isCatchingUp = false;
      this.stats.catchUpCount++;
      if (this._pendingCatchUpSlot < MAX_PEERS) {
        this._peerTicksSinceRx[this._pendingCatchUpSlot] = 0;
      }
      this.portsOpen = true;
    }
    return chunk;
  }

  onTick() {
    this.drainInbox();
    this._tickCounter++;

    const stormThreshold =
      this.beaconInterval * this.engine.config.asymmetric_scaling.missed_beacons_for_storm;

    for (let slot = 0; slot < MAX_PEERS; slot++) {
      if (this._peerActive[slot] === 0) continue;
      this._peerTicksSinceRx[slot]++;
      if (this._tickCounter % FAMILIARITY_DECAY_TICKS === 0 && this._peerFamiliarity[slot] > 0) {
        this._peerFamiliarity[slot]--;
      }
      if (this._peerShrouded[slot] === 0 && this._peerTicksSinceRx[slot] >= stormThreshold) {
        this._peerShrouded[slot] = 1;
        this.stats.stormsTriggered++;
        emitMilestoneEvent(
          this.engine.state,
          this.engine.events,
          this.engine._lastFactionEvent,
          EventType.SEA_LANE_STORM,
          8,
          CauseTag.FOREIGN_CONTACT,
          FACTION_NONE,
          0xF0 | (slot & 0x0F),
          this._peerPortalRegion[slot],
          this._peerTicksSinceRx[slot],
          stormThreshold
        );
      }
    }

    if (this.isCatchingUp) {
      return;
    }

    if (this._tickCounter === 1 || this._tickCounter % this.beaconInterval === 0) {
      this.sendBeacon();
    }

    if (this.portsOpen && this._tickCounter % this.missionInterval === 0) {
      for (let attempt = 0; attempt < MAX_PEERS; attempt++) {
        const slot = (this._missionPeerCursor + attempt) % MAX_PEERS;
        if (this._peerActive[slot] !== 0 && this._peerShrouded[slot] === 0) {
          this._missionPeerCursor = (slot + 1) % MAX_PEERS;
          this._sendMissionToPeer(slot);
          break;
        }
      }
    }
  }

  step() {
    this.onTick();
  }

  getPeers() {
    const out = [];
    for (let slot = 0; slot < MAX_PEERS; slot++) {
      if (this._peerActive[slot] === 0) continue;
      out.push({
        slot,
        boardId: this._peerBoardId[slot],
        worldAgeHr: this._peerWorldAgeHr[slot],
        portalRegion: this._peerPortalRegion[slot],
        remotePortalSlot: this._peerRemotePortalSlot[slot],
        ticksSinceLastRx: this._peerTicksSinceRx[slot],
        shrouded: this._peerShrouded[slot] !== 0,
        lastKnownTech: this._peerLastKnownTech[slot],
        lastKnownActiveFactions: this._peerLastKnownActiveFactions[slot],
        lastKnownMaxPlague: this._peerLastKnownMaxPlague[slot],
        catchUpDone: this._peerCatchUpDone[slot] !== 0,
        familiarity: this._peerFamiliarity[slot],
        landings: this._peerLandings[slot],
        expeditionNext: this._peerExpeditionNext[slot] !== 0,
      });
    }
    return out;
  }

  getStats() {
    return { ...this.stats };
  }
}
