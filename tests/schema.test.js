import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WORLD_HEADER_OFFSET,
  WORLD_HEADER_SIZE,
  REGION_COUNT,
  REGION_OFFSET,
  REGION_STRIDE,
  REGIONS_TOTAL_SIZE,
  FACTION_COUNT,
  FACTION_OFFSET,
  FACTION_STRIDE,
  FACTIONS_TOTAL_SIZE,
  DIPLOMACY_SLOT_SIZE,
  FACTION_DIPLOMACY_OFFSET,
  WORLD_STATE_SIZE,
  HIST_EVENT_SIZE,
  ROLLING_RING_CAPACITY,
  ANNALS_CAPACITY,
  EVENT_POOL_BYTES,
  SLIM_ROLLING_RING_CAPACITY,
  SLIM_ANNALS_CAPACITY,
  SLIM_EVENT_POOL_BYTES,
  ARCHIPELAGO_PACKET_MAX_SIZE,
  ARCHIPELAGO_HEADER_SIZE,
  ARCHIPELAGO_MAX_PAYLOAD,
  ARCHIPELAGO_MAGIC,
  ARCHIPELAGO_PROTO_VER,
  HEADER_OFFSETS,
  REGION_OFFSETS,
  FACTION_OFFSETS,
  DIPLOMACY_OFFSETS,
  HIST_EVENT_OFFSETS,
  ARCHIPELAGO_OFFSETS,
  CauseTag,
  EventType,
  MacroAction,
  LandmarkKind,
  ArchipelagoMsgType,
  WorldStateView,
  HistEventPool,
  ArchipelagoPacketView,
  packSalienceCause,
  unpackSalience,
  unpackCause,
  crc32,
  crc16Ccitt,
  clampInt,
  clampU8,
  clampU16,
  clampI8,
  clampI16,
  satAddU8,
  satSubU8,
  satAddU16,
  satSubU16,
  satAddI8,
  satSubI8,
  satAddI16,
  satSubI16,
  Xoshiro128PP,
  EXP_LUT,
  computeSoftmaxWeights,
  sampleSoftmax,
  loadBalanceConfig,
  validateBalanceConfig,
  assertValidBalanceConfig,
} from '../src/sim/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SIM_DIR = path.join(ROOT_DIR, 'src', 'sim');

/**
 * Helper to assert a write modifies ONLY [offset, offset + byteWidth),
 * leaves every other byte in the buffer untouched (canary check),
 * and produces exact little-endian bytes and round-trip getter value.
 */
function assertFieldNoOverlap(viewObj, offset, byteWidth, writeFn, readFn, expectedValue, expectedBytes) {
  viewObj.bytes.fill(0xA5);
  const before = viewObj.bytes.slice();

  writeFn();

  assert.equal(readFn(), expectedValue, `round-trip mismatch at offset ${offset}`);
  assert.equal(expectedBytes.length, byteWidth, `expectedBytes length mismatch at offset ${offset}`);

  for (let i = 0; i < byteWidth; i++) {
    assert.equal(
      viewObj.bytes[offset + i],
      expectedBytes[i],
      `byte mismatch at offset ${offset + i} (field start ${offset})`
    );
  }

  for (let i = 0; i < viewObj.bytes.length; i++) {
    if (i < offset || i >= offset + byteWidth) {
      assert.equal(
        viewObj.bytes[i],
        before[i],
        `neighbor byte corrupted at offset ${i} when writing field [${offset}, ${offset + byteWidth})`
      );
    }
  }
}

function u16LE(v) {
  return [v & 0xFF, (v >>> 8) & 0xFF];
}

function i16LE(v) {
  const u = v & 0xFFFF;
  return [u & 0xFF, (u >>> 8) & 0xFF];
}

function u32LE(v) {
  const u = v >>> 0;
  return [u & 0xFF, (u >>> 8) & 0xFF, (u >>> 16) & 0xFF, (u >>> 24) & 0xFF];
}

// ============================================================================
// 1. Struct Sizes & Total Allocations
// ============================================================================
test('1. Struct sizes, offsets, and total buffer allocations match schemas.md', () => {
  assert.equal(WORLD_HEADER_OFFSET, 0);
  assert.equal(WORLD_HEADER_SIZE, 64);

  assert.equal(REGION_COUNT, 48);
  assert.equal(REGION_OFFSET, 64);
  assert.equal(REGION_STRIDE, 32);
  assert.equal(REGIONS_TOTAL_SIZE, 1536);
  assert.equal(REGION_COUNT * REGION_STRIDE, REGIONS_TOTAL_SIZE);

  assert.equal(FACTION_COUNT, 16);
  assert.equal(FACTION_OFFSET, 1600);
  assert.equal(FACTION_STRIDE, 128);
  assert.equal(FACTIONS_TOTAL_SIZE, 2048);
  assert.equal(FACTION_COUNT * FACTION_STRIDE, FACTIONS_TOTAL_SIZE);

  assert.equal(DIPLOMACY_SLOT_SIZE, 4);
  assert.equal(FACTION_DIPLOMACY_OFFSET, 64);
  assert.equal(FACTION_DIPLOMACY_OFFSET + FACTION_COUNT * DIPLOMACY_SLOT_SIZE, FACTION_STRIDE);

  assert.equal(WORLD_STATE_SIZE, 3648);
  assert.equal(WORLD_HEADER_SIZE + REGIONS_TOTAL_SIZE + FACTIONS_TOTAL_SIZE, WORLD_STATE_SIZE);

  const ws = new WorldStateView();
  assert.equal(ws.buffer.byteLength, 3648);
  assert.equal(ws.bytes.byteLength, 3648);

  assert.equal(HIST_EVENT_SIZE, 16);
  assert.equal(ROLLING_RING_CAPACITY, 1920);
  assert.equal(ANNALS_CAPACITY, 128);
  assert.equal(EVENT_POOL_BYTES, 32768);
  assert.equal((ROLLING_RING_CAPACITY + ANNALS_CAPACITY) * HIST_EVENT_SIZE, EVENT_POOL_BYTES);

  const defaultPool = new HistEventPool();
  assert.equal(defaultPool.buffer.byteLength, 32768);
  assert.equal(defaultPool.rollingCapacity, 1920);
  assert.equal(defaultPool.annalsCapacity, 128);

  assert.equal(SLIM_ROLLING_RING_CAPACITY, 960);
  assert.equal(SLIM_ANNALS_CAPACITY, 64);
  assert.equal(SLIM_EVENT_POOL_BYTES, 16384);
  assert.equal((SLIM_ROLLING_RING_CAPACITY + SLIM_ANNALS_CAPACITY) * HIST_EVENT_SIZE, SLIM_EVENT_POOL_BYTES);

  const slimPool = new HistEventPool({ slim: true });
  assert.equal(slimPool.buffer.byteLength, 16384);
  assert.equal(slimPool.rollingCapacity, 960);
  assert.equal(slimPool.annalsCapacity, 64);

  assert.equal(ARCHIPELAGO_PACKET_MAX_SIZE, 250);
  assert.equal(ARCHIPELAGO_HEADER_SIZE, 20);
  assert.equal(ARCHIPELAGO_MAX_PAYLOAD, 230);
  assert.equal(ARCHIPELAGO_HEADER_SIZE + ARCHIPELAGO_MAX_PAYLOAD, ARCHIPELAGO_PACKET_MAX_SIZE);

  const pkt = new ArchipelagoPacketView();
  assert.equal(pkt.buffer.byteLength, 250);

  // Wrong-sized or invalid buffer rejection
  for (const badSize of [0, 1, 64, 3647, 3649, 4096]) {
    assert.throws(() => new WorldStateView(new ArrayBuffer(badSize)), RangeError);
  }
  assert.throws(() => new WorldStateView(new Uint8Array(WORLD_STATE_SIZE)), RangeError);
  assert.throws(() => new WorldStateView(null), RangeError);

  for (const badSize of [0, 20, 249, 251, 512]) {
    assert.throws(() => new ArchipelagoPacketView(new ArrayBuffer(badSize)), RangeError);
  }
  assert.throws(() => new ArchipelagoPacketView(new Uint8Array(ARCHIPELAGO_PACKET_MAX_SIZE)), RangeError);
  assert.throws(() => new ArchipelagoPacketView(null), RangeError);

  assert.throws(() => new HistEventPool({ buffer: new ArrayBuffer(16384) }), RangeError);
  assert.throws(() => new HistEventPool({ slim: true, buffer: new ArrayBuffer(32768) }), RangeError);
});

// ============================================================================
// 2. Every Single Byte Offset & Little-Endian Alignment
// ============================================================================
test('2a. WorldHeader byte offsets (0..63), LE alignment, and zero-overlap', () => {
  assert.deepEqual(HEADER_OFFSETS, {
    world_seed: 0,
    tick: 4,
    board_id: 8,
    prng_state: 12,
    era_id: 28,
    global_season: 29,
    era_ticks: 30,
    season_ticks: 32,
    storyteller_chaos: 34,
    active_factions: 35,
    world_age_hr: 36,
    total_annals: 38,
    crc32: 40,
    reserved: 44,
  });

  const ws = new WorldStateView();

  assertFieldNoOverlap(ws, 0, 4, () => ws.setWorldSeed(0x12345678), () => ws.getWorldSeed(), 0x12345678, u32LE(0x12345678));
  assertFieldNoOverlap(ws, 4, 4, () => ws.setTick(0x9ABCDEF0), () => ws.getTick(), 0x9ABCDEF0, u32LE(0x9ABCDEF0));
  assertFieldNoOverlap(ws, 8, 4, () => ws.setBoardId(0xDEADBEEF), () => ws.getBoardId(), 0xDEADBEEF, u32LE(0xDEADBEEF));

  for (let i = 0; i < 4; i++) {
    const val = (0x10203040 + i * 0x01010101) >>> 0;
    assertFieldNoOverlap(
      ws,
      12 + i * 4,
      4,
      () => ws.setPrngState(i, val),
      () => ws.getPrngState(i),
      val,
      u32LE(val)
    );
  }

  assertFieldNoOverlap(ws, 28, 1, () => ws.setEraId(0x05), () => ws.getEraId(), 0x05, [0x05]);
  assertFieldNoOverlap(ws, 29, 1, () => ws.setGlobalSeason(0x03), () => ws.getGlobalSeason(), 0x03, [0x03]);
  assertFieldNoOverlap(ws, 30, 2, () => ws.setEraTicks(0xABCD), () => ws.getEraTicks(), 0xABCD, u16LE(0xABCD));
  assertFieldNoOverlap(ws, 32, 2, () => ws.setSeasonTicks(0x4321), () => ws.getSeasonTicks(), 0x4321, u16LE(0x4321));
  assertFieldNoOverlap(ws, 34, 1, () => ws.setStorytellerChaos(0xE7), () => ws.getStorytellerChaos(), 0xE7, [0xE7]);
  assertFieldNoOverlap(ws, 35, 1, () => ws.setActiveFactions(0x0C), () => ws.getActiveFactions(), 0x0C, [0x0C]);
  assertFieldNoOverlap(ws, 36, 2, () => ws.setWorldAgeHr(0x7F8E), () => ws.getWorldAgeHr(), 0x7F8E, u16LE(0x7F8E));
  assertFieldNoOverlap(ws, 38, 2, () => ws.setTotalAnnals(0x0080), () => ws.getTotalAnnals(), 0x0080, u16LE(0x0080));
  assertFieldNoOverlap(ws, 40, 4, () => ws.setCrc32(0xCAFEBABE), () => ws.getCrc32(), 0xCAFEBABE, u32LE(0xCAFEBABE));

  for (let i = 0; i < 20; i++) {
    const b = (0x10 + i) & 0xFF;
    assertFieldNoOverlap(
      ws,
      44 + i,
      1,
      () => ws.setHeaderReservedByte(i, b),
      () => ws.getHeaderReservedByte(i),
      b,
      [b]
    );
  }
});

test('2b. Region[0] and Region[47] byte offsets (64..1599), signed int16, 64-bit adj_mask, and zero-overlap', () => {
  assert.deepEqual(REGION_OFFSETS, {
    adj_mask: 0,
    population: 8,
    prosperity: 10,
    coord_x: 12,
    coord_y: 14,
    owner_id: 16,
    core_owner_id: 17,
    biome_flags: 18,
    resource_type: 19,
    unrest: 20,
    separatism: 21,
    fortification: 22,
    plague_load: 23,
    culture: 24,
    garrison: 28,
    depletion: 29,
    portal_peer_idx: 30,
    climate_mod: 31,
  });

  const ws = new WorldStateView();

  for (const r of [0, 47]) {
    const base = 64 + r * 32;
    const mask = 0x0000_F1E2_D3C4_B5A6n;
    const maskBytes = [0xA6, 0xB5, 0xC4, 0xD3, 0xE2, 0xF1, 0x00, 0x00];

    assertFieldNoOverlap(
      ws,
      base + 0,
      8,
      () => ws.setRegionAdjMask(r, mask),
      () => ws.getRegionAdjMask(r),
      mask,
      maskBytes
    );
    assert.equal(ws.getRegionAdjMaskLo(r), 0xD3C4B5A6);
    assert.equal(ws.getRegionAdjMaskHi(r), 0x0000F1E2);

    // Test 32-bit Lo/Hi setter and bit 31/32 boundary neighbor helpers
    ws.reset();
    ws.setRegionAdjMaskLoHi(r, 0x80000001, 0x00008001);
    assert.equal(ws.getRegionAdjMask(r), 0x00008001_80000001n);
    assert.equal(ws.hasRegionNeighbor(r, 0), true);
    assert.equal(ws.hasRegionNeighbor(r, 1), false);
    assert.equal(ws.hasRegionNeighbor(r, 31), true);
    assert.equal(ws.hasRegionNeighbor(r, 32), true);
    assert.equal(ws.hasRegionNeighbor(r, 33), false);
    assert.equal(ws.hasRegionNeighbor(r, 47), true);

    ws.setRegionNeighbor(r, 31, false);
    ws.setRegionNeighbor(r, 32, false);
    ws.setRegionNeighbor(r, 33, true);
    ws.setRegionNeighbor(r, 46, true);
    assert.equal(ws.hasRegionNeighbor(r, 31), false);
    assert.equal(ws.hasRegionNeighbor(r, 32), false);
    assert.equal(ws.hasRegionNeighbor(r, 33), true);
    assert.equal(ws.hasRegionNeighbor(r, 46), true);

    assertFieldNoOverlap(ws, base + 8, 2, () => ws.setRegionPopulation(r, 0x8765), () => ws.getRegionPopulation(r), 0x8765, u16LE(0x8765));
    assertFieldNoOverlap(ws, base + 10, 2, () => ws.setRegionProsperity(r, 0x4321), () => ws.getRegionProsperity(r), 0x4321, u16LE(0x4321));

    // Signed int16 coord_x / coord_y (positive and negative)
    assertFieldNoOverlap(ws, base + 12, 2, () => ws.setRegionCoordX(r, 987), () => ws.getRegionCoordX(r), 987, i16LE(987));
    assertFieldNoOverlap(ws, base + 12, 2, () => ws.setRegionCoordX(r, -1234), () => ws.getRegionCoordX(r), -1234, i16LE(-1234));
    assertFieldNoOverlap(ws, base + 14, 2, () => ws.setRegionCoordY(r, 654), () => ws.getRegionCoordY(r), 654, i16LE(654));
    assertFieldNoOverlap(ws, base + 14, 2, () => ws.setRegionCoordY(r, -32000), () => ws.getRegionCoordY(r), -32000, i16LE(-32000));

    assertFieldNoOverlap(ws, base + 16, 1, () => ws.setRegionOwnerId(r, 0x0E), () => ws.getRegionOwnerId(r), 0x0E, [0x0E]);
    assertFieldNoOverlap(ws, base + 17, 1, () => ws.setRegionCoreOwnerId(r, 0xFF), () => ws.getRegionCoreOwnerId(r), 0xFF, [0xFF]);
    assertFieldNoOverlap(ws, base + 18, 1, () => ws.setRegionBiomeFlags(r, 0xD3), () => ws.getRegionBiomeFlags(r), 0xD3, [0xD3]);
    assertFieldNoOverlap(ws, base + 19, 1, () => ws.setRegionResourceType(r, 0x04), () => ws.getRegionResourceType(r), 0x04, [0x04]);
    assertFieldNoOverlap(ws, base + 20, 1, () => ws.setRegionUnrest(r, 0x7B), () => ws.getRegionUnrest(r), 0x7B, [0x7B]);
    assertFieldNoOverlap(ws, base + 21, 1, () => ws.setRegionSeparatism(r, 0x8C), () => ws.getRegionSeparatism(r), 0x8C, [0x8C]);
    assertFieldNoOverlap(ws, base + 22, 1, () => ws.setRegionFortification(r, 0x9D), () => ws.getRegionFortification(r), 0x9D, [0x9D]);
    assertFieldNoOverlap(ws, base + 23, 1, () => ws.setRegionPlagueLoad(r, 0xAE), () => ws.getRegionPlagueLoad(r), 0xAE, [0xAE]);

    for (let axis = 0; axis < 4; axis++) {
      const c = 0x21 + axis * 0x11;
      assertFieldNoOverlap(
        ws,
        base + 24 + axis,
        1,
        () => ws.setRegionCulture(r, axis, c),
        () => ws.getRegionCulture(r, axis),
        c,
        [c]
      );
    }

    assertFieldNoOverlap(ws, base + 28, 1, () => ws.setRegionGarrison(r, 0xBF), () => ws.getRegionGarrison(r), 0xBF, [0xBF]);
    assertFieldNoOverlap(ws, base + 29, 1, () => ws.setRegionDepletion(r, 0xC1), () => ws.getRegionDepletion(r), 0xC1, [0xC1]);
    assertFieldNoOverlap(ws, base + 30, 1, () => ws.setRegionPortalPeerIdx(r, 0x13), () => ws.getRegionPortalPeerIdx(r), 0x13, [0x13]);
    assertFieldNoOverlap(ws, base + 31, 1, () => ws.setRegionClimateMod(r, 0x19), () => ws.getRegionClimateMod(r), 0x19, [0x19]);
  }
});

test('2c. Faction[0], Faction[15], and DiplomacySlot[0]/[15] byte offsets (1600..3647) and zero-overlap', () => {
  assert.deepEqual(FACTION_OFFSETS, {
    treasury: 0,
    manpower: 2,
    renown: 4,
    peace_ticks: 6,
    war_ticks: 8,
    name_seed: 10,
    ruler_name_seed: 12,
    era_score: 14,
    bandit_bias: 16,
    traits: 28,
    action_cd: 36,
    culture: 44,
    alive_flags: 48,
    capital_region: 49,
    tech_level: 50,
    decadence: 51,
    war_exhaustion: 52,
    legitimacy: 53,
    ruler_age: 54,
    ruler_max_age: 55,
    hegemon_lives: 56,
    num_regions: 57,
    color_hue: 58,
    ideology: 59,
    dynasty_gen: 60,
    active_coalition_target: 61,
    recent_uprising_cd: 62,
    reserved: 63,
    diplomacy: 64,
  });

  assert.deepEqual(DIPLOMACY_OFFSETS, {
    opinion: 0,
    grudge: 1,
    ae_threat: 2,
    truce_flags: 3,
  });

  const ws = new WorldStateView();

  for (const f of [0, 15]) {
    const base = 1600 + f * 128;

    assertFieldNoOverlap(ws, base + 0, 2, () => ws.setFactionTreasury(f, 0x1357), () => ws.getFactionTreasury(f), 0x1357, u16LE(0x1357));
    assertFieldNoOverlap(ws, base + 2, 2, () => ws.setFactionManpower(f, 0x2468), () => ws.getFactionManpower(f), 0x2468, u16LE(0x2468));
    assertFieldNoOverlap(ws, base + 4, 2, () => ws.setFactionRenown(f, 0x3579), () => ws.getFactionRenown(f), 0x3579, u16LE(0x3579));
    assertFieldNoOverlap(ws, base + 6, 2, () => ws.setFactionPeaceTicks(f, 0x0042), () => ws.getFactionPeaceTicks(f), 0x0042, u16LE(0x0042));
    assertFieldNoOverlap(ws, base + 8, 2, () => ws.setFactionWarTicks(f, 0x0099), () => ws.getFactionWarTicks(f), 0x0099, u16LE(0x0099));
    assertFieldNoOverlap(ws, base + 10, 2, () => ws.setFactionNameSeed(f, 0xFACE), () => ws.getFactionNameSeed(f), 0xFACE, u16LE(0xFACE));
    assertFieldNoOverlap(ws, base + 12, 2, () => ws.setFactionRulerNameSeed(f, 0xBEEF), () => ws.getFactionRulerNameSeed(f), 0xBEEF, u16LE(0xBEEF));
    assertFieldNoOverlap(ws, base + 14, 2, () => ws.setFactionEraScore(f, -2048), () => ws.getFactionEraScore(f), -2048, i16LE(-2048));

    for (let a = 0; a < 6; a++) {
      const val = a % 2 === 0 ? -(300 + a * 50) : 400 + a * 50;
      assertFieldNoOverlap(
        ws,
        base + 16 + a * 2,
        2,
        () => ws.setFactionBanditBias(f, a, val),
        () => ws.getFactionBanditBias(f, a),
        val,
        i16LE(val)
      );
    }

    for (let t = 0; t < 8; t++) {
      const val = t % 2 === 0 ? -(10 + t * 11) : 15 + t * 12;
      assertFieldNoOverlap(
        ws,
        base + 28 + t,
        1,
        () => ws.setFactionTrait(f, t, val),
        () => ws.getFactionTrait(f, t),
        val,
        [val & 0xFF]
      );
    }

    for (let cd = 0; cd < 8; cd++) {
      const val = (0x30 + cd) & 0xFF;
      assertFieldNoOverlap(
        ws,
        base + 36 + cd,
        1,
        () => ws.setFactionActionCd(f, cd, val),
        () => ws.getFactionActionCd(f, cd),
        val,
        [val]
      );
    }

    for (let axis = 0; axis < 4; axis++) {
      const val = (0x50 + axis * 5) & 0xFF;
      assertFieldNoOverlap(
        ws,
        base + 44 + axis,
        1,
        () => ws.setFactionCulture(f, axis, val),
        () => ws.getFactionCulture(f, axis),
        val,
        [val]
      );
    }

    assertFieldNoOverlap(ws, base + 48, 1, () => ws.setFactionAliveFlags(f, 0x1B), () => ws.getFactionAliveFlags(f), 0x1B, [0x1B]);
    assertFieldNoOverlap(ws, base + 49, 1, () => ws.setFactionCapitalRegion(f, 0x2F), () => ws.getFactionCapitalRegion(f), 0x2F, [0x2F]);
    assertFieldNoOverlap(ws, base + 50, 1, () => ws.setFactionTechLevel(f, 0x34), () => ws.getFactionTechLevel(f), 0x34, [0x34]);
    assertFieldNoOverlap(ws, base + 51, 1, () => ws.setFactionDecadence(f, 0x77), () => ws.getFactionDecadence(f), 0x77, [0x77]);
    assertFieldNoOverlap(ws, base + 52, 1, () => ws.setFactionWarExhaustion(f, 0x66), () => ws.getFactionWarExhaustion(f), 0x66, [0x66]);
    assertFieldNoOverlap(ws, base + 53, 1, () => ws.setFactionLegitimacy(f, 0x88), () => ws.getFactionLegitimacy(f), 0x88, [0x88]);
    assertFieldNoOverlap(ws, base + 54, 1, () => ws.setFactionRulerAge(f, 0x2D), () => ws.getFactionRulerAge(f), 0x2D, [0x2D]);
    assertFieldNoOverlap(ws, base + 55, 1, () => ws.setFactionRulerMaxAge(f, 0x46), () => ws.getFactionRulerMaxAge(f), 0x46, [0x46]);
    assertFieldNoOverlap(ws, base + 56, 1, () => ws.setFactionHegemonLives(f, 0x03), () => ws.getFactionHegemonLives(f), 0x03, [0x03]);
    assertFieldNoOverlap(ws, base + 57, 1, () => ws.setFactionNumRegions(f, 0x12), () => ws.getFactionNumRegions(f), 0x12, [0x12]);
    assertFieldNoOverlap(ws, base + 58, 1, () => ws.setFactionColorHue(f, 0xD2), () => ws.getFactionColorHue(f), 0xD2, [0xD2]);
    assertFieldNoOverlap(ws, base + 59, 1, () => ws.setFactionIdeology(f, 0x05), () => ws.getFactionIdeology(f), 0x05, [0x05]);
    assertFieldNoOverlap(ws, base + 60, 1, () => ws.setFactionDynastyGen(f, 0x09), () => ws.getFactionDynastyGen(f), 0x09, [0x09]);
    assertFieldNoOverlap(ws, base + 61, 1, () => ws.setFactionActiveCoalitionTarget(f, 0x07), () => ws.getFactionActiveCoalitionTarget(f), 0x07, [0x07]);
    assertFieldNoOverlap(ws, base + 62, 1, () => ws.setFactionRecentUprisingCd(f, 0x30), () => ws.getFactionRecentUprisingCd(f), 0x30, [0x30]);
    assertFieldNoOverlap(ws, base + 63, 1, () => ws.setFactionReserved(f, 0x00), () => ws.getFactionReserved(f), 0x00, [0x00]);

    for (const peer of [0, 15]) {
      const dBase = base + 64 + peer * 4;
      assertFieldNoOverlap(ws, dBase + 0, 1, () => ws.setDiplomacyOpinion(f, peer, -120), () => ws.getDiplomacyOpinion(f, peer), -120, [(-120) & 0xFF]);
      assertFieldNoOverlap(ws, dBase + 0, 1, () => ws.setDiplomacyOpinion(f, peer, 120), () => ws.getDiplomacyOpinion(f, peer), 120, [120]);
      assertFieldNoOverlap(ws, dBase + 1, 1, () => ws.setDiplomacyGrudge(f, peer, 0x9E), () => ws.getDiplomacyGrudge(f, peer), 0x9E, [0x9E]);
      assertFieldNoOverlap(ws, dBase + 2, 1, () => ws.setDiplomacyAeThreat(f, peer, 0x4B), () => ws.getDiplomacyAeThreat(f, peer), 0x4B, [0x4B]);
      assertFieldNoOverlap(ws, dBase + 3, 1, () => ws.setDiplomacyTruceFlags(f, peer, 0xC5), () => ws.getDiplomacyTruceFlags(f, peer), 0xC5, [0xC5]);
    }
  }
});

test('2d. HistEvent byte offsets (0..15), nibble packing, salience gating, rolling wrap, and Annals survival', () => {
  assert.deepEqual(HIST_EVENT_OFFSETS, {
    tick: 0,
    event_type: 4,
    salience_cause: 5,
    actor_a: 6,
    actor_b: 7,
    region_id: 8,
    era_id: 9,
    mag_a: 10,
    mag_b: 12,
    aux_ref: 14,
  });

  // Exhaustive 4-bit nibble packing/unpacking
  for (let sal = 0; sal < 16; sal++) {
    for (let cause = 0; cause < 16; cause++) {
      const packed = packSalienceCause(sal, cause);
      assert.equal(packed, ((cause & 0x0F) << 4) | (sal & 0x0F));
      assert.equal(unpackSalience(packed), sal);
      assert.equal(unpackCause(packed), cause);
    }
  }

  const pool = new HistEventPool();
  // Salience < 2 is dropped without mutating buffer or counters
  assert.equal(pool.pushEvent(100, EventType.WAR_DECLARED, 0, CauseTag.GRUDGE, 1, 2, 3, 4, 10, 20, 30), -1);
  assert.equal(pool.pushEvent(101, EventType.WAR_DECLARED, 1, CauseTag.GRUDGE, 1, 2, 3, 4, 10, 20, 30), -1);
  assert.equal(pool.pushEvent(102, EventType.WAR_DECLARED, -3, CauseTag.GRUDGE, 1, 2, 3, 4, 10, 20, 30), -1);
  assert.equal(pool.rollingCount, 0);
  assert.equal(pool.totalWritten, 0);
  assert.equal(pool.annalsCount, 0);

  // Write exact sentinel HistEvent and verify every raw byte 0..15
  const slot0 = pool.pushEvent(
    0x11223344,
    EventType.CAPITAL_SACKED, // 5
    12,
    CauseTag.HEGEMON_THREAT, // 5
    0x0A,
    0xF2,
    0x2F,
    0x03,
    -1234,
    23456,
    0xABCD
  );
  assert.equal(slot0, 0);
  assert.equal(pool.rollingCount, 1);
  assert.equal(pool.annalsCount, 1);

  const expected16 = [
    0x44, 0x33, 0x22, 0x11, // tick LE
    5,                      // event_type
    (5 << 4) | 12,          // salience_cause
    0x0A,                   // actor_a
    0xF2,                   // actor_b
    0x2F,                   // region_id
    0x03,                   // era_id
    ...i16LE(-1234),        // mag_a LE
    ...i16LE(23456),        // mag_b LE
    ...u16LE(0xABCD),       // aux_ref LE
  ];
  for (let i = 0; i < 16; i++) {
    assert.equal(pool.bytes[i], expected16[i], `rolling slot 0 byte ${i}`);
    assert.equal(pool.bytes[1920 * 16 + i], expected16[i], `annals slot 0 byte ${i}`);
  }

  assert.equal(pool.getRollingEventTick(0), 0x11223344);
  assert.equal(pool.getRollingEventType(0), EventType.CAPITAL_SACKED);
  assert.equal(pool.getRollingEventSalience(0), 12);
  assert.equal(pool.getRollingEventCause(0), CauseTag.HEGEMON_THREAT);
  assert.equal(pool.getRollingEventActorA(0), 0x0A);
  assert.equal(pool.getRollingEventActorB(0), 0xF2);
  assert.equal(pool.getRollingEventRegionId(0), 0x2F);
  assert.equal(pool.getRollingEventEraId(0), 0x03);
  assert.equal(pool.getRollingEventMagA(0), -1234);
  assert.equal(pool.getRollingEventMagB(0), 23456);
  assert.equal(pool.getRollingEventAuxRef(0), 0xABCD);

  assert.equal(pool.getAnnalsEventTick(0), 0x11223344);
  assert.equal(pool.getAnnalsEventMagA(0), -1234);
  assert.equal(pool.getAnnalsEventAuxRef(0), 0xABCD);

  const reusable = {};
  const readBack = pool.readRollingEvent(0, reusable);
  assert.equal(readBack, reusable);
  assert.deepEqual(readBack, {
    tick: 0x11223344,
    eventType: EventType.CAPITAL_SACKED,
    salienceCause: (5 << 4) | 12,
    salience: 12,
    causeTag: CauseTag.HEGEMON_THREAT,
    actorA: 0x0A,
    actorB: 0xF2,
    regionId: 0x2F,
    eraId: 0x03,
    magA: -1234,
    magB: 23456,
    auxRef: 0xABCD,
  });

  // Ring wrap-around past 1920 rolling events while preserving up to 128 Annals
  pool.reset();
  for (let i = 0; i < 2050; i++) {
    // First 130 events have salience 13 (so 128 enter Annals, 2 exceed cap); remaining have salience 4
    const sal = i < 130 ? 13 : 4;
    const expectedSlot = i % 1920;
    const writtenSlot = pool.pushEvent(1000 + i, (i % 23) + 1, sal, CauseTag.PEACE_BOREDOM, i & 0x0F, 0xFF, i % 48, 1, i - 500, i, i);
    assert.equal(writtenSlot, expectedSlot);
  }
  assert.equal(pool.totalWritten, 2050);
  assert.equal(pool.rollingCount, 1920);
  assert.equal(pool.rollingHead, 2050 % 1920);
  assert.equal(pool.annalsCount, 128);

  // Oldest rolling slots 0..129 were overwritten by events 1920..2049
  assert.equal(pool.getRollingEventTick(0), 1000 + 1920);
  assert.equal(pool.getRollingEventTick(129), 1000 + 2049);
  // Slot 130 still holds event 130
  assert.equal(pool.getRollingEventTick(130), 1000 + 130);

  // Annals 0..127 survived rolling wrap-around intact
  for (let a = 0; a < 128; a++) {
    assert.equal(pool.getAnnalsEventTick(a), 1000 + a);
    assert.equal(pool.getAnnalsEventSalience(a), 13);
    assert.equal(pool.getAnnalsEventMagA(a), a - 500);
  }

  // Slim pool (960 rolling / 64 annals)
  const slim = new HistEventPool({ slim: true });
  for (let i = 0; i < 1000; i++) {
    const sal = i < 70 ? 15 : 3;
    slim.pushEvent(5000 + i, EventType.DECISIVE_BATTLE, sal, CauseTag.RECENT_WIN_BIAS, 0, 1, 2, 0, i, -i, i);
  }
  assert.equal(slim.rollingCount, 960);
  assert.equal(slim.rollingHead, 1000 % 960);
  assert.equal(slim.annalsCount, 64);
  assert.equal(slim.getRollingEventTick(0), 5000 + 960);
  assert.equal(slim.getRollingEventTick(39), 5000 + 999);
  assert.equal(slim.getRollingEventTick(40), 5000 + 40);
  for (let a = 0; a < 64; a++) {
    assert.equal(slim.getAnnalsEventTick(a), 5000 + a);
  }
});

test('2e. ArchipelagoPacket byte offsets (0..249), magic 0x5443 LE, payload_len cap, and zero-overlap', () => {
  assert.deepEqual(ARCHIPELAGO_OFFSETS, {
    magic: 0,
    proto_ver: 2,
    msg_type: 3,
    src_board_id: 4,
    dst_board_id: 8,
    seq_num: 12,
    src_world_age_hr: 14,
    portal_slot: 16,
    payload_len: 17,
    crc16: 18,
    payload: 20,
  });

  const pkt = new ArchipelagoPacketView();

  assertFieldNoOverlap(pkt, 0, 2, () => pkt.setMagic(ARCHIPELAGO_MAGIC), () => pkt.getMagic(), 0x5443, [0x43, 0x54]);
  assertFieldNoOverlap(pkt, 2, 1, () => pkt.setProtoVer(ARCHIPELAGO_PROTO_VER), () => pkt.getProtoVer(), 0x01, [0x01]);
  assertFieldNoOverlap(pkt, 3, 1, () => pkt.setMsgType(ArchipelagoMsgType.EXPEDITION), () => pkt.getMsgType(), 3, [3]);
  assertFieldNoOverlap(pkt, 4, 4, () => pkt.setSrcBoardId(0x11223344), () => pkt.getSrcBoardId(), 0x11223344, u32LE(0x11223344));
  assertFieldNoOverlap(pkt, 8, 4, () => pkt.setDstBoardId(0xFFFFFFFF), () => pkt.getDstBoardId(), 0xFFFFFFFF, u32LE(0xFFFFFFFF));
  assertFieldNoOverlap(pkt, 12, 2, () => pkt.setSeqNum(0x2A1B), () => pkt.getSeqNum(), 0x2A1B, u16LE(0x2A1B));
  assertFieldNoOverlap(pkt, 14, 2, () => pkt.setSrcWorldAgeHr(0x03E8), () => pkt.getSrcWorldAgeHr(), 0x03E8, u16LE(0x03E8));
  assertFieldNoOverlap(pkt, 16, 1, () => pkt.setPortalSlot(0x07), () => pkt.getPortalSlot(), 0x07, [0x07]);
  assertFieldNoOverlap(pkt, 17, 1, () => pkt.setPayloadLen(230), () => pkt.getPayloadLen(), 230, [230]);
  assertFieldNoOverlap(pkt, 18, 2, () => pkt.setCrc16(0x29B1), () => pkt.getCrc16(), 0x29B1, u16LE(0x29B1));

  // Payload read/write & cap enforcement
  assert.throws(() => pkt.setPayloadLen(231), RangeError);
  assert.throws(() => pkt.setPayloadLen(-1), RangeError);
  assert.throws(() => pkt.setPayloadByte(230, 0x01), RangeError);
  assert.throws(() => pkt.getPayloadByte(230), RangeError);
  assert.throws(() => pkt.setPayloadBytes(new Uint8Array(10), 221), RangeError);
  assert.throws(() => pkt.getPayloadSlice(231), RangeError);

  pkt.reset();
  const payloadData = Uint8Array.from({ length: 16 }, (_, i) => (0xC0 + i) & 0xFF);
  pkt.setPayloadLen(16);
  pkt.setPayloadBytes(payloadData, 0);
  pkt.setPayloadByte(15, 0xEE);
  assert.equal(pkt.bytes[20], 0xC0);
  assert.equal(pkt.bytes[35], 0xEE);
  assert.equal(pkt.getPayloadByte(15), 0xEE);
  const slice = pkt.getPayloadSlice();
  assert.equal(slice.length, 16);
  assert.equal(slice[0], 0xC0);
  assert.equal(slice[15], 0xEE);
});

// ============================================================================
// 3. CRC32 & CRC16-CCITT Standard Vectors & Round-Trips
// ============================================================================
test('3. CRC32 and CRC16-CCITT standard vectors, non-mutation, and bit-flip detection', () => {
  const vec = new TextEncoder().encode('123456789');
  assert.equal(crc32(vec), 0xCBF43926);
  assert.equal(crc16Ccitt(vec), 0x29B1);

  // WorldStateView CRC32 round-trip
  const ws = new WorldStateView();
  ws.setWorldSeed(0xABCD1234);
  ws.setTick(999);
  ws.setRegionPopulation(0, 12345);
  ws.setFactionTreasury(15, 54321);
  ws.setCrc32(0x11111111); // non-zero prior value must be ignored during compute

  const computed = ws.computeCrc32();
  // computeCrc32() must NOT mutate header.crc32 or buffer
  assert.equal(ws.getCrc32(), 0x11111111);

  const updated = ws.updateCrc32();
  assert.equal(updated, computed);
  assert.equal(ws.getCrc32(), updated);

  const snapshot = ws.bytes.slice();
  assert.equal(ws.verifyCrc32(), true);
  assert.deepEqual(ws.bytes, snapshot); // verifyCrc32() must not mutate buffer

  // Flipping a bit in header (0..39), crc field (40..43), or body (44..3647) fails verification
  for (const byteIdx of [0, 12, 39, 40, 43, 44, 64, 1599, 1600, 3647]) {
    ws.bytes[byteIdx] ^= 0x01;
    assert.equal(ws.verifyCrc32(), false, `CRC32 failed to detect flip at byte ${byteIdx}`);
    ws.bytes[byteIdx] ^= 0x01;
    assert.equal(ws.verifyCrc32(), true);
  }

  // ArchipelagoPacketView CRC16 round-trip
  for (const plen of [0, 16, 230]) {
    const pkt = new ArchipelagoPacketView();
    pkt.setMagic(ARCHIPELAGO_MAGIC);
    pkt.setProtoVer(ARCHIPELAGO_PROTO_VER);
    pkt.setMsgType(ArchipelagoMsgType.HIST_RELAY);
    pkt.setSrcBoardId(0x01020304);
    pkt.setDstBoardId(0x05060708);
    pkt.setSeqNum(42);
    pkt.setSrcWorldAgeHr(120);
    pkt.setPortalSlot(2);
    pkt.setPayloadLen(plen);
    for (let i = 0; i < plen; i++) {
      pkt.setPayloadByte(i, (i * 17 + 3) & 0xFF);
    }

    const c16 = pkt.updateCrc16();
    assert.equal(pkt.getCrc16(), c16);
    assert.equal(pkt.verifyCrc16(), true);

    // Bytes past header + plen are outside CRC coverage
    if (20 + plen < 250) {
      pkt.bytes[249] ^= 0xFF;
      assert.equal(pkt.verifyCrc16(), true);
    }

    // Corrupting header or active payload fails verifyCrc16
    const probeIndices = plen > 0 ? [0, 4, 17, 18, 20, 20 + plen - 1] : [0, 4, 17, 18];
    for (const idx of probeIndices) {
      pkt.bytes[idx] ^= 0x80;
      assert.equal(pkt.verifyCrc16(), false, `CRC16 failed to detect flip at byte ${idx} (plen=${plen})`);
      pkt.bytes[idx] ^= 0x80;
      assert.equal(pkt.verifyCrc16(), true);
    }
  }

  // Raw corrupt payload_len > 230 rejected safely
  const badPkt = new ArchipelagoPacketView();
  badPkt.bytes[ARCHIPELAGO_OFFSETS.payload_len] = 231;
  assert.equal(badPkt.verifyCrc16(), false);
  assert.throws(() => badPkt.computeCrc16(), RangeError);
});

// ============================================================================
// 4. Saturating Math Edge Cases
// ============================================================================
test('4. Saturating arithmetic and integer clamping edge cases', () => {
  assert.equal(satAddU16(65530, 10), 65535);
  assert.equal(satAddU16(65535, 1), 65535);
  assert.equal(satAddU16(100, -200), 0);
  assert.equal(satSubU16(5, 10), 0);
  assert.equal(satSubU16(0, 1), 0);
  assert.equal(satSubU16(65530, -10), 65535);

  assert.equal(satAddU8(250, 10), 255);
  assert.equal(satAddU8(255, 1), 255);
  assert.equal(satAddU8(5, -10), 0);
  assert.equal(satSubU8(5, 10), 0);
  assert.equal(satSubU8(0, 1), 0);
  assert.equal(satSubU8(250, -10), 255);

  assert.equal(satAddI16(32760, 20), 32767);
  assert.equal(satAddI16(-32760, -20), -32768);
  assert.equal(satAddI16(32767, -32768), -1);
  assert.equal(satSubI16(-32760, 20), -32768);
  assert.equal(satSubI16(32760, -20), 32767);
  assert.equal(satSubI16(-32768, 1), -32768);

  assert.equal(satAddI8(120, 20), 127);
  assert.equal(satAddI8(-120, -20), -128);
  assert.equal(satAddI8(127, -128), -1);
  assert.equal(satSubI8(-120, 20), -128);
  assert.equal(satSubI8(120, -20), 127);
  assert.equal(satSubI8(-128, 1), -128);

  assert.equal(clampI8(-129), -128);
  assert.equal(clampI8(-128), -128);
  assert.equal(clampI8(127), 127);
  assert.equal(clampI8(128), 127);
  assert.equal(clampI8(-42), -42);

  assert.equal(clampI16(-32769), -32768);
  assert.equal(clampI16(-32768), -32768);
  assert.equal(clampI16(32767), 32767);
  assert.equal(clampI16(32768), 32767);
  assert.equal(clampI16(1234), 1234);

  assert.equal(clampU8(-1), 0);
  assert.equal(clampU8(0), 0);
  assert.equal(clampU8(255), 255);
  assert.equal(clampU8(256), 255);
  assert.equal(clampU8(99), 99);

  assert.equal(clampU16(-1), 0);
  assert.equal(clampU16(0), 0);
  assert.equal(clampU16(65535), 65535);
  assert.equal(clampU16(65536), 65535);
  assert.equal(clampU16(40000), 40000);

  assert.equal(clampInt(-10, -5, 5), -5);
  assert.equal(clampInt(10, -5, 5), 5);
  assert.equal(clampInt(2, -5, 5), 2);
});

// ============================================================================
// 5. Deterministic Xoshiro128++ PRNG
// ============================================================================
test('5. Xoshiro128++ known-answer reference sequence, seeding, WorldState round-trip, and bounds', () => {
  // Independent Blackman & Vigna xoshiro128++ reference implementation
  function refXoshiro128pp(s0Init, s1Init, s2Init, s3Init) {
    const s = new Uint32Array([s0Init, s1Init, s2Init, s3Init]);
    const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;
    return () => {
      const result = (rotl((s[0] + s[3]) >>> 0, 7) + s[0]) >>> 0;
      const t = (s[1] << 9) >>> 0;
      s[2] = (s[2] ^ s[0]) >>> 0;
      s[3] = (s[3] ^ s[1]) >>> 0;
      s[1] = (s[1] ^ s[2]) >>> 0;
      s[0] = (s[0] ^ s[3]) >>> 0;
      s[2] = (s[2] ^ t) >>> 0;
      s[3] = rotl(s[3], 11);
      return result;
    };
  }

  const prng = new Xoshiro128PP(1);
  prng.setState(1, 2, 3, 4);
  const refNext = refXoshiro128pp(1, 2, 3, 4);

  // Spot-check first output manually: rotl((1+4), 7) + 1 = (5 << 7) + 1 = 641
  const first = prng.nextU32();
  assert.equal(first, 641);
  assert.equal(first, refNext());

  for (let i = 1; i < 100; i++) {
    assert.equal(prng.nextU32(), refNext(), `known-answer mismatch at step ${i}`);
  }

  // Identical seeds produce identical 1,000-value streams
  const a = new Xoshiro128PP(42);
  const b = new Xoshiro128PP(123);
  b.seedFromU32(42);
  for (let i = 0; i < 1000; i++) {
    assert.equal(a.nextU32(), b.nextU32());
  }

  // Seed 0 and all-zero state guard
  const zeroSeed = new Xoshiro128PP(0);
  const zs = zeroSeed.getState();
  assert.notEqual((zs[0] | zs[1] | zs[2] | zs[3]) >>> 0, 0);

  zeroSeed.setState(0, 0, 0, 0);
  assert.notEqual((zeroSeed.s[0] | zeroSeed.s[1] | zeroSeed.s[2] | zeroSeed.s[3]) >>> 0, 0);

  // saveToWorldState / loadFromWorldState round-trip at bytes 12..27
  const ws = new WorldStateView();
  a.saveToWorldState(ws);
  const dv = new DataView(ws.buffer);
  assert.equal(dv.getUint32(12, true), a.s[0]);
  assert.equal(dv.getUint32(16, true), a.s[1]);
  assert.equal(dv.getUint32(20, true), a.s[2]);
  assert.equal(dv.getUint32(24, true), a.s[3]);

  const resumed = new Xoshiro128PP(999);
  resumed.loadFromWorldState(ws);
  for (let i = 0; i < 200; i++) {
    assert.equal(resumed.nextU32(), a.nextU32());
  }

  // nextBounded & distribution balance
  assert.throws(() => a.nextBounded(0), RangeError);
  for (let i = 0; i < 100; i++) {
    assert.equal(a.nextBounded(1), 0);
  }

  const buckets = new Int32Array(10);
  for (let i = 0; i < 10000; i++) {
    const v = a.nextBounded(10);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 10);
    buckets[v]++;
  }
  for (let i = 0; i < 10; i++) {
    assert.ok(buckets[i] >= 850 && buckets[i] <= 1150, `bucket[${i}] = ${buckets[i]} out of [850, 1150]`);
  }

  // nextRange inclusive bounds (including negative and degenerate ranges)
  assert.throws(() => a.nextRange(5, 4), RangeError);
  for (let i = 0; i < 50; i++) {
    assert.equal(a.nextRange(7, 7), 7);
    const r = a.nextRange(-5, 5);
    assert.ok(r >= -5 && r <= 5);
  }
});

// ============================================================================
// 6. 256-Byte Integer Boltzmann Softmax LUT
// ============================================================================
test('6. EXP_LUT accuracy, monotonicity, vetoMask, determinism, and temperature sharpness', () => {
  assert.ok(EXP_LUT instanceof Uint8Array);
  assert.equal(EXP_LUT.byteLength, 256);

  for (let x = 0; x < 256; x++) {
    const expected = Math.round(255 * Math.exp(-x / 32));
    assert.equal(EXP_LUT[x], expected, `EXP_LUT[${x}] mismatch`);
    if (x > 0) {
      assert.ok(EXP_LUT[x - 1] >= EXP_LUT[x], `EXP_LUT not monotonic at x=${x}`);
    }
  }

  const scores = new Int32Array([100, 90, 80, 60, 40, 20]);
  const weights = new Uint16Array(6);

  // Veto mask blocks arms 0 and 1
  const total = computeSoftmaxWeights(scores, 0b000011, 20, weights);
  assert.equal(weights[0], 0);
  assert.equal(weights[1], 0);
  assert.equal(weights[2], 255); // max unvetoed arm gets delta=0 -> 255
  assert.ok(total > 255);

  // All vetoed -> returns -1 / 0 total weight
  const prngA = new Xoshiro128PP(777);
  const prngB = new Xoshiro128PP(777);
  assert.equal(computeSoftmaxWeights(scores, 0b111111, 20, weights), 0);
  assert.equal(sampleSoftmax(scores, 0b111111, 20, prngA), -1);

  // Single unvetoed arm (arm 4) always selected
  for (let i = 0; i < 20; i++) {
    assert.equal(sampleSoftmax(scores, 0b101111, 20, prngA), MacroAction.SUBVERT_SPY);
  }

  // Determinism for fixed PRNG seed
  prngA.seedFromU32(2025);
  prngB.seedFromU32(2025);
  for (let i = 0; i < 200; i++) {
    const pickA = sampleSoftmax(scores, 0b000010, 20, prngA);
    const pickB = sampleSoftmax(scores, 0b000010, 20, prngB);
    assert.equal(pickA, pickB);
    assert.notEqual(pickA, 1); // vetoed arm never picked
    assert.ok(pickA >= 0 && pickA < 6);
  }

  // Temperature sharpness: low T concentrates strongly on max score; high T is flatter
  const sharpScores = new Int32Array([100, 80, 60, 40, 20, 0]);
  const lowTempPrng = new Xoshiro128PP(1337);
  const highTempPrng = new Xoshiro128PP(1337);
  let lowTopCount = 0;
  let highTopCount = 0;
  const trials = 2000;
  for (let i = 0; i < trials; i++) {
    if (sampleSoftmax(sharpScores, 0, 10, lowTempPrng) === 0) lowTopCount++;
    if (sampleSoftmax(sharpScores, 0, 60, highTempPrng) === 0) highTopCount++;
  }
  assert.ok(lowTopCount > highTopCount + 400, `expected lowTemp (${lowTopCount}) >> highTemp (${highTopCount})`);
});

// ============================================================================
// 7. Static Invariant Check on src/sim/
// ============================================================================
test('7. Static invariant scan: zero floating-point math or Math.random in src/sim/', () => {
  const files = fs.readdirSync(SIM_DIR).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 6, `expected >= 6 .js files in src/sim, found ${files.length}`);

  const forbiddenPatterns = [
    /\bMath\.random\b/,
    /\bMath\.exp\b/,
    /\bMath\.cos\b/,
    /\bMath\.sin\b/,
    /\bMath\.pow\b/,
    /\bFloat32Array\b/,
    /\bFloat64Array\b/,
  ];

  for (const file of files) {
    const fullPath = path.join(SIM_DIR, file);
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const pat of forbiddenPatterns) {
      assert.equal(
        pat.test(content),
        false,
        `Forbidden construct ${pat} found in src/sim/${file}`
      );
    }
  }
});

// ============================================================================
// 8. Config Loader Verification
// ============================================================================
test('8. loadBalanceConfig() returns frozen validated config and validator rejects invalid configs', async () => {
  const cfg = await loadBalanceConfig();
  assert.equal(Object.isFrozen(cfg), true);
  assert.equal(Object.isFrozen(cfg.meta), true);
  assert.equal(Object.isFrozen(cfg.ai), true);
  assert.equal(Object.isFrozen(cfg.anti_stagnation), true);
  assert.equal(Object.isFrozen(cfg.asymmetric_scaling), true);
  assert.equal(Object.isFrozen(cfg.soak_invariants), true);

  assert.equal(cfg.meta.num_regions, 48);
  assert.equal(cfg.meta.max_factions, 16);
  assert.deepEqual(validateBalanceConfig(cfg), { valid: true, errors: [] });

  // Helper to deep-clone plain object for negative tests
  const cloneCfg = () => JSON.parse(JSON.stringify(cfg));

  // Invalid num_regions
  const badRegions = cloneCfg();
  badRegions.meta.num_regions = 47;
  assert.equal(validateBalanceConfig(badRegions).valid, false);
  assert.throws(() => assertValidBalanceConfig(badRegions), /num_regions/);

  // Invalid softmax temp ordering
  const badTemps = cloneCfg();
  badTemps.ai.softmax_temp_min = 35;
  badTemps.ai.softmax_temp_max = 30;
  assert.equal(validateBalanceConfig(badTemps).valid, false);
  assert.throws(() => assertValidBalanceConfig(badTemps), /softmax_temp/);

  // Missing key
  const missingKey = cloneCfg();
  delete missingKey.anti_stagnation.partition_min_regions;
  assert.equal(validateBalanceConfig(missingKey).valid, false);
  assert.throws(() => assertValidBalanceConfig(missingKey), /partition_min_regions/);

  // Missing section
  const missingSection = cloneCfg();
  delete missingSection.soak_invariants;
  assert.equal(validateBalanceConfig(missingSection).valid, false);
  assert.throws(() => assertValidBalanceConfig(missingSection), /soak_invariants/);

  // Invalid event density range
  const badEvents = cloneCfg();
  badEvents.soak_invariants.min_events_per_tick = 0.8;
  badEvents.soak_invariants.max_events_per_tick = 0.5;
  assert.equal(validateBalanceConfig(badEvents).valid, false);
  assert.throws(() => assertValidBalanceConfig(badEvents), /min_events_per_tick/);

  // Non-object root
  assert.equal(validateBalanceConfig(null).valid, false);
  assert.throws(() => assertValidBalanceConfig([]), /plain object/);
});

test('9. Pocket World header fields (WorldLandmark[4], temp_delta_c, long_night_count) occupy bytes 44..61 without overlap', () => {
  const ws = new WorldStateView();
  assert.equal(ws.buffer.byteLength, 3648);

  for (let slot = 0; slot < 4; slot++) {
    ws.setLandmarkRegion(slot, 10 + slot);
    ws.setLandmarkKind(slot, LandmarkKind.GRAND_CITADEL + (slot % 4));
    ws.setLandmarkFounder(slot, slot + 1);
    ws.setLandmarkStreak(slot, 5 + slot);

    assert.equal(ws.getLandmarkRegion(slot), 10 + slot);
    assert.equal(ws.getLandmarkKind(slot), LandmarkKind.GRAND_CITADEL + (slot % 4));
    assert.equal(ws.getLandmarkFounder(slot), slot + 1);
    assert.equal(ws.getLandmarkStreak(slot), 5 + slot);
  }

  ws.setTempDeltaC(-12);
  assert.equal(ws.getTempDeltaC(), -12);
  ws.setTempDeltaC(19);
  assert.equal(ws.getTempDeltaC(), 19);

  ws.setLongNightCount(42);
  assert.equal(ws.getLongNightCount(), 42);

  assert.equal(EventType.LONG_NIGHT, 24);
  assert.equal(EventType.REUNION, 25);
  assert.equal(EventType.LANDMARK_FOUNDED, 26);
  assert.equal(EventType.LANDMARK_CHANGED_HANDS, 27);
});
