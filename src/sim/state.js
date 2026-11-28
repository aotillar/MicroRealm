import {
  WORLD_STATE_SIZE,
  REGION_COUNT,
  REGION_OFFSET,
  REGION_STRIDE,
  FACTION_COUNT,
  FACTION_OFFSET,
  FACTION_STRIDE,
  DIPLOMACY_SLOT_SIZE,
  FACTION_DIPLOMACY_OFFSET,
  HEADER_OFFSETS,
  REGION_OFFSETS,
  FACTION_OFFSETS,
  DIPLOMACY_OFFSETS,
  HIST_EVENT_SIZE,
  HIST_EVENT_OFFSETS,
  ROLLING_RING_CAPACITY,
  ANNALS_CAPACITY,
  EVENT_POOL_BYTES,
  SLIM_ROLLING_RING_CAPACITY,
  SLIM_ANNALS_CAPACITY,
  SLIM_EVENT_POOL_BYTES,
  ARCHIPELAGO_PACKET_MAX_SIZE,
  ARCHIPELAGO_HEADER_SIZE,
  ARCHIPELAGO_MAX_PAYLOAD,
  ARCHIPELAGO_OFFSETS,
} from './constants.js';
import { crc32WithZeroRange, crc16CcittWithZeroRange } from './math.js';

function assertIndex(idx, limit, label) {
  if ((idx | 0) !== idx || idx < 0 || idx >= limit) {
    throw new RangeError(`${label} index out of bounds: ${idx} (expected 0..${limit - 1})`);
  }
}

export function packSalienceCause(salience, causeTag) {
  return ((causeTag & 0x0F) << 4) | (salience & 0x0F);
}

export function unpackSalience(v) {
  return v & 0x0F;
}

export function unpackCause(v) {
  return (v >>> 4) & 0x0F;
}

/**
 * Flat 3,648-byte ArrayBuffer wrapper for WorldState (WorldHeader + Region[48] + Faction[16]).
 * All multi-byte reads/writes use little-endian DataView accessors with zero heap allocations.
 */
export class WorldStateView {
  constructor(buffer = new ArrayBuffer(WORLD_STATE_SIZE)) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== WORLD_STATE_SIZE) {
      throw new RangeError(
        `WorldStateView requires a ${WORLD_STATE_SIZE}-byte ArrayBuffer, got ${buffer?.byteLength}`
      );
    }
    this.buffer = buffer;
    this.bytes = new Uint8Array(buffer);
    this.view = new DataView(buffer);
  }

  reset() {
    this.bytes.fill(0);
  }

  // --- WorldHeader (Bytes 0..63) ---
  getWorldSeed() {
    return this.view.getUint32(HEADER_OFFSETS.world_seed, true);
  }
  setWorldSeed(v) {
    this.view.setUint32(HEADER_OFFSETS.world_seed, v >>> 0, true);
  }

  getTick() {
    return this.view.getUint32(HEADER_OFFSETS.tick, true);
  }
  setTick(v) {
    this.view.setUint32(HEADER_OFFSETS.tick, v >>> 0, true);
  }

  getBoardId() {
    return this.view.getUint32(HEADER_OFFSETS.board_id, true);
  }
  setBoardId(v) {
    this.view.setUint32(HEADER_OFFSETS.board_id, v >>> 0, true);
  }

  getPrngState(idx) {
    assertIndex(idx, 4, 'prng_state');
    return this.view.getUint32(HEADER_OFFSETS.prng_state + (idx << 2), true);
  }
  setPrngState(idx, v) {
    assertIndex(idx, 4, 'prng_state');
    this.view.setUint32(HEADER_OFFSETS.prng_state + (idx << 2), v >>> 0, true);
  }

  getEraId() {
    return this.view.getUint8(HEADER_OFFSETS.era_id);
  }
  setEraId(v) {
    this.view.setUint8(HEADER_OFFSETS.era_id, v & 0xFF);
  }

  getGlobalSeason() {
    return this.view.getUint8(HEADER_OFFSETS.global_season);
  }
  setGlobalSeason(v) {
    this.view.setUint8(HEADER_OFFSETS.global_season, v & 0xFF);
  }

  getEraTicks() {
    return this.view.getUint16(HEADER_OFFSETS.era_ticks, true);
  }
  setEraTicks(v) {
    this.view.setUint16(HEADER_OFFSETS.era_ticks, v & 0xFFFF, true);
  }

  getSeasonTicks() {
    return this.view.getUint16(HEADER_OFFSETS.season_ticks, true);
  }
  setSeasonTicks(v) {
    this.view.setUint16(HEADER_OFFSETS.season_ticks, v & 0xFFFF, true);
  }

  getStorytellerChaos() {
    return this.view.getUint8(HEADER_OFFSETS.storyteller_chaos);
  }
  setStorytellerChaos(v) {
    this.view.setUint8(HEADER_OFFSETS.storyteller_chaos, v & 0xFF);
  }

  getActiveFactions() {
    return this.view.getUint8(HEADER_OFFSETS.active_factions);
  }
  setActiveFactions(v) {
    this.view.setUint8(HEADER_OFFSETS.active_factions, v & 0xFF);
  }

  getWorldAgeHr() {
    return this.view.getUint16(HEADER_OFFSETS.world_age_hr, true);
  }
  setWorldAgeHr(v) {
    this.view.setUint16(HEADER_OFFSETS.world_age_hr, v & 0xFFFF, true);
  }

  getTotalAnnals() {
    return this.view.getUint16(HEADER_OFFSETS.total_annals, true);
  }
  setTotalAnnals(v) {
    this.view.setUint16(HEADER_OFFSETS.total_annals, v & 0xFFFF, true);
  }

  getCrc32() {
    return this.view.getUint32(HEADER_OFFSETS.crc32, true);
  }
  setCrc32(v) {
    this.view.setUint32(HEADER_OFFSETS.crc32, v >>> 0, true);
  }

  getHeaderReservedByte(idx) {
    assertIndex(idx, 20, 'header.reserved');
    return this.view.getUint8(HEADER_OFFSETS.reserved + idx);
  }
  setHeaderReservedByte(idx, v) {
    assertIndex(idx, 20, 'header.reserved');
    this.view.setUint8(HEADER_OFFSETS.reserved + idx, v & 0xFF);
  }

  getLandmarkRegion(slot) {
    assertIndex(slot, 4, 'landmark.slot');
    return this.view.getUint8(HEADER_OFFSETS.reserved + slot * 4);
  }
  setLandmarkRegion(slot, v) {
    assertIndex(slot, 4, 'landmark.slot');
    this.view.setUint8(HEADER_OFFSETS.reserved + slot * 4, v & 0xFF);
  }

  getLandmarkKind(slot) {
    assertIndex(slot, 4, 'landmark.slot');
    return this.view.getUint8(HEADER_OFFSETS.reserved + slot * 4 + 1);
  }
  setLandmarkKind(slot, v) {
    assertIndex(slot, 4, 'landmark.slot');
    this.view.setUint8(HEADER_OFFSETS.reserved + slot * 4 + 1, v & 0xFF);
  }

  getLandmarkFounder(slot) {
    assertIndex(slot, 4, 'landmark.slot');
    return this.view.getUint8(HEADER_OFFSETS.reserved + slot * 4 + 2);
  }
  setLandmarkFounder(slot, v) {
    assertIndex(slot, 4, 'landmark.slot');
    this.view.setUint8(HEADER_OFFSETS.reserved + slot * 4 + 2, v & 0xFF);
  }

  getLandmarkStreak(slot) {
    assertIndex(slot, 4, 'landmark.slot');
    return this.view.getUint8(HEADER_OFFSETS.reserved + slot * 4 + 3);
  }
  setLandmarkStreak(slot, v) {
    assertIndex(slot, 4, 'landmark.slot');
    this.view.setUint8(HEADER_OFFSETS.reserved + slot * 4 + 3, v & 0xFF);
  }

  getTempDeltaC() {
    return this.view.getInt8(HEADER_OFFSETS.reserved + 16);
  }
  setTempDeltaC(v) {
    this.view.setInt8(HEADER_OFFSETS.reserved + 16, v | 0);
  }

  getLongNightCount() {
    return this.view.getUint8(HEADER_OFFSETS.reserved + 17);
  }
  setLongNightCount(v) {
    this.view.setUint8(HEADER_OFFSETS.reserved + 17, v & 0xFF);
  }

  computeCrc32() {
    return crc32WithZeroRange(this.bytes, HEADER_OFFSETS.crc32, 4);
  }

  updateCrc32() {
    const c = this.computeCrc32();
    this.setCrc32(c);
    return c;
  }

  verifyCrc32() {
    return this.getCrc32() === this.computeCrc32();
  }

  // --- Region[0..47] (32 Bytes each, Bytes 64..1599) ---
  _regionBase(r) {
    assertIndex(r, REGION_COUNT, 'region');
    return REGION_OFFSET + r * REGION_STRIDE;
  }

  getRegionAdjMask(r) {
    return this.view.getBigUint64(this._regionBase(r) + REGION_OFFSETS.adj_mask, true);
  }
  setRegionAdjMask(r, maskBigInt) {
    this.view.setBigUint64(this._regionBase(r) + REGION_OFFSETS.adj_mask, maskBigInt, true);
  }

  getRegionAdjMaskLo(r) {
    return this.view.getUint32(this._regionBase(r) + REGION_OFFSETS.adj_mask, true);
  }
  getRegionAdjMaskHi(r) {
    return this.view.getUint32(this._regionBase(r) + REGION_OFFSETS.adj_mask + 4, true);
  }
  setRegionAdjMaskLoHi(r, lo, hi) {
    const base = this._regionBase(r) + REGION_OFFSETS.adj_mask;
    this.view.setUint32(base, lo >>> 0, true);
    this.view.setUint32(base + 4, hi >>> 0, true);
  }

  hasRegionNeighbor(r, neighborId) {
    assertIndex(neighborId, REGION_COUNT, 'neighbor');
    const base = this._regionBase(r) + REGION_OFFSETS.adj_mask;
    if (neighborId < 32) {
      const lo = this.view.getUint32(base, true);
      return ((lo >>> neighborId) & 1) !== 0;
    }
    const hi = this.view.getUint32(base + 4, true);
    return ((hi >>> (neighborId - 32)) & 1) !== 0;
  }

  setRegionNeighbor(r, neighborId, connected = true) {
    assertIndex(neighborId, REGION_COUNT, 'neighbor');
    const base = this._regionBase(r) + REGION_OFFSETS.adj_mask;
    if (neighborId < 32) {
      const bit = (1 << neighborId) >>> 0;
      const lo = this.view.getUint32(base, true);
      const next = connected ? (lo | bit) >>> 0 : (lo & ~bit) >>> 0;
      this.view.setUint32(base, next, true);
    } else {
      const bit = (1 << (neighborId - 32)) >>> 0;
      const hi = this.view.getUint32(base + 4, true);
      const next = connected ? (hi | bit) >>> 0 : (hi & ~bit) >>> 0;
      this.view.setUint32(base + 4, next, true);
    }
  }

  getRegionPopulation(r) {
    return this.view.getUint16(this._regionBase(r) + REGION_OFFSETS.population, true);
  }
  setRegionPopulation(r, v) {
    this.view.setUint16(this._regionBase(r) + REGION_OFFSETS.population, v & 0xFFFF, true);
  }

  getRegionProsperity(r) {
    return this.view.getUint16(this._regionBase(r) + REGION_OFFSETS.prosperity, true);
  }
  setRegionProsperity(r, v) {
    this.view.setUint16(this._regionBase(r) + REGION_OFFSETS.prosperity, v & 0xFFFF, true);
  }

  getRegionCoordX(r) {
    return this.view.getInt16(this._regionBase(r) + REGION_OFFSETS.coord_x, true);
  }
  setRegionCoordX(r, v) {
    this.view.setInt16(this._regionBase(r) + REGION_OFFSETS.coord_x, v | 0, true);
  }

  getRegionCoordY(r) {
    return this.view.getInt16(this._regionBase(r) + REGION_OFFSETS.coord_y, true);
  }
  setRegionCoordY(r, v) {
    this.view.setInt16(this._regionBase(r) + REGION_OFFSETS.coord_y, v | 0, true);
  }

  getRegionOwnerId(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.owner_id);
  }
  setRegionOwnerId(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.owner_id, v & 0xFF);
  }

  getRegionCoreOwnerId(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.core_owner_id);
  }
  setRegionCoreOwnerId(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.core_owner_id, v & 0xFF);
  }

  getRegionBiomeFlags(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.biome_flags);
  }
  setRegionBiomeFlags(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.biome_flags, v & 0xFF);
  }

  getRegionResourceType(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.resource_type);
  }
  setRegionResourceType(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.resource_type, v & 0xFF);
  }

  getRegionUnrest(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.unrest);
  }
  setRegionUnrest(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.unrest, v & 0xFF);
  }

  getRegionSeparatism(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.separatism);
  }
  setRegionSeparatism(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.separatism, v & 0xFF);
  }

  getRegionFortification(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.fortification);
  }
  setRegionFortification(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.fortification, v & 0xFF);
  }

  getRegionPlagueLoad(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.plague_load);
  }
  setRegionPlagueLoad(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.plague_load, v & 0xFF);
  }

  getRegionCulture(r, axis) {
    assertIndex(axis, 4, 'region.culture');
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.culture + axis);
  }
  setRegionCulture(r, axis, v) {
    assertIndex(axis, 4, 'region.culture');
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.culture + axis, v & 0xFF);
  }

  getRegionGarrison(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.garrison);
  }
  setRegionGarrison(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.garrison, v & 0xFF);
  }

  getRegionDepletion(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.depletion);
  }
  setRegionDepletion(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.depletion, v & 0xFF);
  }

  getRegionPortalPeerIdx(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.portal_peer_idx);
  }
  setRegionPortalPeerIdx(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.portal_peer_idx, v & 0xFF);
  }

  getRegionClimateMod(r) {
    return this.view.getUint8(this._regionBase(r) + REGION_OFFSETS.climate_mod);
  }
  setRegionClimateMod(r, v) {
    this.view.setUint8(this._regionBase(r) + REGION_OFFSETS.climate_mod, v & 0xFF);
  }

  // --- Faction[0..15] (128 Bytes each, Bytes 1600..3647) ---
  _factionBase(f) {
    assertIndex(f, FACTION_COUNT, 'faction');
    return FACTION_OFFSET + f * FACTION_STRIDE;
  }

  getFactionTreasury(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.treasury, true);
  }
  setFactionTreasury(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.treasury, v & 0xFFFF, true);
  }

  getFactionManpower(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.manpower, true);
  }
  setFactionManpower(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.manpower, v & 0xFFFF, true);
  }

  getFactionRenown(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.renown, true);
  }
  setFactionRenown(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.renown, v & 0xFFFF, true);
  }

  getFactionPeaceTicks(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.peace_ticks, true);
  }
  setFactionPeaceTicks(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.peace_ticks, v & 0xFFFF, true);
  }

  getFactionWarTicks(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.war_ticks, true);
  }
  setFactionWarTicks(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.war_ticks, v & 0xFFFF, true);
  }

  getFactionNameSeed(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.name_seed, true);
  }
  setFactionNameSeed(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.name_seed, v & 0xFFFF, true);
  }

  getFactionRulerNameSeed(f) {
    return this.view.getUint16(this._factionBase(f) + FACTION_OFFSETS.ruler_name_seed, true);
  }
  setFactionRulerNameSeed(f, v) {
    this.view.setUint16(this._factionBase(f) + FACTION_OFFSETS.ruler_name_seed, v & 0xFFFF, true);
  }

  getFactionEraScore(f) {
    return this.view.getInt16(this._factionBase(f) + FACTION_OFFSETS.era_score, true);
  }
  setFactionEraScore(f, v) {
    this.view.setInt16(this._factionBase(f) + FACTION_OFFSETS.era_score, v | 0, true);
  }

  getFactionBanditBias(f, action) {
    assertIndex(action, 6, 'faction.bandit_bias');
    return this.view.getInt16(
      this._factionBase(f) + FACTION_OFFSETS.bandit_bias + (action << 1),
      true
    );
  }
  setFactionBanditBias(f, action, v) {
    assertIndex(action, 6, 'faction.bandit_bias');
    this.view.setInt16(
      this._factionBase(f) + FACTION_OFFSETS.bandit_bias + (action << 1),
      v | 0,
      true
    );
  }

  getFactionTrait(f, traitIdx) {
    assertIndex(traitIdx, 8, 'faction.traits');
    return this.view.getInt8(this._factionBase(f) + FACTION_OFFSETS.traits + traitIdx);
  }
  setFactionTrait(f, traitIdx, v) {
    assertIndex(traitIdx, 8, 'faction.traits');
    this.view.setInt8(this._factionBase(f) + FACTION_OFFSETS.traits + traitIdx, v | 0);
  }

  getFactionActionCd(f, slot) {
    assertIndex(slot, 8, 'faction.action_cd');
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.action_cd + slot);
  }
  setFactionActionCd(f, slot, v) {
    assertIndex(slot, 8, 'faction.action_cd');
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.action_cd + slot, v & 0xFF);
  }

  getFactionCulture(f, axis) {
    assertIndex(axis, 4, 'faction.culture');
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.culture + axis);
  }
  setFactionCulture(f, axis, v) {
    assertIndex(axis, 4, 'faction.culture');
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.culture + axis, v & 0xFF);
  }

  getFactionAliveFlags(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.alive_flags);
  }
  setFactionAliveFlags(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.alive_flags, v & 0xFF);
  }

  getFactionCapitalRegion(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.capital_region);
  }
  setFactionCapitalRegion(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.capital_region, v & 0xFF);
  }

  getFactionTechLevel(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.tech_level);
  }
  setFactionTechLevel(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.tech_level, v & 0xFF);
  }

  getFactionDecadence(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.decadence);
  }
  setFactionDecadence(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.decadence, v & 0xFF);
  }

  getFactionWarExhaustion(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.war_exhaustion);
  }
  setFactionWarExhaustion(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.war_exhaustion, v & 0xFF);
  }

  getFactionLegitimacy(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.legitimacy);
  }
  setFactionLegitimacy(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.legitimacy, v & 0xFF);
  }

  getFactionRulerAge(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.ruler_age);
  }
  setFactionRulerAge(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.ruler_age, v & 0xFF);
  }

  getFactionRulerMaxAge(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.ruler_max_age);
  }
  setFactionRulerMaxAge(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.ruler_max_age, v & 0xFF);
  }

  getFactionHegemonLives(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.hegemon_lives);
  }
  setFactionHegemonLives(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.hegemon_lives, v & 0xFF);
  }

  getFactionNumRegions(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.num_regions);
  }
  setFactionNumRegions(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.num_regions, v & 0xFF);
  }

  getFactionColorHue(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.color_hue);
  }
  setFactionColorHue(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.color_hue, v & 0xFF);
  }

  getFactionIdeology(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.ideology);
  }
  setFactionIdeology(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.ideology, v & 0xFF);
  }

  getFactionDynastyGen(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.dynasty_gen);
  }
  setFactionDynastyGen(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.dynasty_gen, v & 0xFF);
  }

  getFactionActiveCoalitionTarget(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.active_coalition_target);
  }
  setFactionActiveCoalitionTarget(f, v) {
    this.view.setUint8(
      this._factionBase(f) + FACTION_OFFSETS.active_coalition_target,
      v & 0xFF
    );
  }

  getFactionRecentUprisingCd(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.recent_uprising_cd);
  }
  setFactionRecentUprisingCd(f, v) {
    this.view.setUint8(
      this._factionBase(f) + FACTION_OFFSETS.recent_uprising_cd,
      v & 0xFF
    );
  }

  getFactionReserved(f) {
    return this.view.getUint8(this._factionBase(f) + FACTION_OFFSETS.reserved);
  }
  setFactionReserved(f, v) {
    this.view.setUint8(this._factionBase(f) + FACTION_OFFSETS.reserved, v & 0xFF);
  }

  // --- DiplomacySlot[0..15] per Faction (4 Bytes each, Bytes 64..127) ---
  _diplomacyBase(f, peer) {
    assertIndex(peer, FACTION_COUNT, 'diplomacy.peer');
    return this._factionBase(f) + FACTION_DIPLOMACY_OFFSET + peer * DIPLOMACY_SLOT_SIZE;
  }

  getDiplomacyOpinion(f, peer) {
    return this.view.getInt8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.opinion);
  }
  setDiplomacyOpinion(f, peer, v) {
    this.view.setInt8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.opinion, v | 0);
  }

  getDiplomacyGrudge(f, peer) {
    return this.view.getUint8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.grudge);
  }
  setDiplomacyGrudge(f, peer, v) {
    this.view.setUint8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.grudge, v & 0xFF);
  }

  getDiplomacyAeThreat(f, peer) {
    return this.view.getUint8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.ae_threat);
  }
  setDiplomacyAeThreat(f, peer, v) {
    this.view.setUint8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.ae_threat, v & 0xFF);
  }

  getDiplomacyTruceFlags(f, peer) {
    return this.view.getUint8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.truce_flags);
  }
  setDiplomacyTruceFlags(f, peer, v) {
    this.view.setUint8(this._diplomacyBase(f, peer) + DIPLOMACY_OFFSETS.truce_flags, v & 0xFF);
  }
}

/**
 * Dual-tier flat ArrayBuffer pool for 16-byte HistEvent records.
 * Default: 32,768 B (1,920 rolling + 128 annals).
 * Slim ({ slim: true }): 16,384 B (960 rolling + 64 annals).
 */
export class HistEventPool {
  static packSalienceCause = packSalienceCause;
  static unpackSalience = unpackSalience;
  static unpackCause = unpackCause;

  constructor(options = {}) {
    const slim = Boolean(options.slim);
    this.rollingCapacity = slim ? SLIM_ROLLING_RING_CAPACITY : ROLLING_RING_CAPACITY;
    this.annalsCapacity = slim ? SLIM_ANNALS_CAPACITY : ANNALS_CAPACITY;
    const expectedBytes = slim ? SLIM_EVENT_POOL_BYTES : EVENT_POOL_BYTES;

    if (options.buffer !== undefined) {
      if (!(options.buffer instanceof ArrayBuffer) || options.buffer.byteLength !== expectedBytes) {
        throw new RangeError(
          `HistEventPool requires a ${expectedBytes}-byte ArrayBuffer, got ${options.buffer?.byteLength}`
        );
      }
      this.buffer = options.buffer;
    } else {
      this.buffer = new ArrayBuffer(expectedBytes);
    }

    this.bytes = new Uint8Array(this.buffer);
    this.view = new DataView(this.buffer);
    this.rollingHead = 0;
    this.rollingCount = 0;
    this.totalWritten = 0;
    this.annalsCount = 0;
  }

  reset() {
    this.bytes.fill(0);
    this.rollingHead = 0;
    this.rollingCount = 0;
    this.totalWritten = 0;
    this.annalsCount = 0;
  }

  _writeEventAt(
    byteOffset,
    tick,
    eventType,
    salience,
    causeTag,
    actorA,
    actorB,
    regionId,
    eraId,
    magA,
    magB,
    auxRef
  ) {
    const v = this.view;
    v.setUint32(byteOffset + HIST_EVENT_OFFSETS.tick, tick >>> 0, true);
    v.setUint8(byteOffset + HIST_EVENT_OFFSETS.event_type, eventType & 0xFF);
    v.setUint8(byteOffset + HIST_EVENT_OFFSETS.salience_cause, packSalienceCause(salience, causeTag));
    v.setUint8(byteOffset + HIST_EVENT_OFFSETS.actor_a, actorA & 0xFF);
    v.setUint8(byteOffset + HIST_EVENT_OFFSETS.actor_b, actorB & 0xFF);
    v.setUint8(byteOffset + HIST_EVENT_OFFSETS.region_id, regionId & 0xFF);
    v.setUint8(byteOffset + HIST_EVENT_OFFSETS.era_id, eraId & 0xFF);
    v.setInt16(byteOffset + HIST_EVENT_OFFSETS.mag_a, magA | 0, true);
    v.setInt16(byteOffset + HIST_EVENT_OFFSETS.mag_b, magB | 0, true);
    v.setUint16(byteOffset + HIST_EVENT_OFFSETS.aux_ref, auxRef & 0xFFFF, true);
  }

  /**
   * Push a 16-byte HistEvent into the rolling ring (and Annals if salience >= 12).
   * Ignores events with salience < 2 (returns -1).
   * @returns {number} Rolling slot index written, or -1 if gated out.
   */
  pushEvent(
    tick,
    eventType,
    salience,
    causeTag,
    actorA,
    actorB,
    regionId,
    eraId,
    magA,
    magB,
    auxRef = 0
  ) {
    const sal = salience | 0;
    if (sal < 2) {
      return -1;
    }
    const clampedSal = sal > 15 ? 15 : sal;
    const slot = this.rollingHead;
    const rollingOffset = slot * HIST_EVENT_SIZE;

    this._writeEventAt(
      rollingOffset,
      tick,
      eventType,
      clampedSal,
      causeTag,
      actorA,
      actorB,
      regionId,
      eraId,
      magA,
      magB,
      auxRef
    );

    this.rollingHead = (slot + 1) % this.rollingCapacity;
    this.totalWritten += 1;
    if (this.rollingCount < this.rollingCapacity) {
      this.rollingCount += 1;
    }

    if (clampedSal >= 12 && this.annalsCount < this.annalsCapacity) {
      const annalsOffset = (this.rollingCapacity + this.annalsCount) * HIST_EVENT_SIZE;
      this._writeEventAt(
        annalsOffset,
        tick,
        eventType,
        clampedSal,
        causeTag,
        actorA,
        actorB,
        regionId,
        eraId,
        magA,
        magB,
        auxRef
      );
      this.annalsCount += 1;
    }

    return slot;
  }

  _rollingByteOffset(slot) {
    assertIndex(slot, this.rollingCapacity, 'rollingSlot');
    return slot * HIST_EVENT_SIZE;
  }

  _annalsByteOffset(slot) {
    assertIndex(slot, this.annalsCapacity, 'annalsSlot');
    return (this.rollingCapacity + slot) * HIST_EVENT_SIZE;
  }

  // --- Allocation-free Rolling Tier Getters ---
  getRollingEventTick(slot) {
    return this.view.getUint32(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.tick, true);
  }
  getRollingEventType(slot) {
    return this.view.getUint8(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.event_type);
  }
  getRollingEventSalienceCause(slot) {
    return this.view.getUint8(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.salience_cause);
  }
  getRollingEventSalience(slot) {
    return unpackSalience(this.getRollingEventSalienceCause(slot));
  }
  getRollingEventCause(slot) {
    return unpackCause(this.getRollingEventSalienceCause(slot));
  }
  getRollingEventActorA(slot) {
    return this.view.getUint8(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.actor_a);
  }
  getRollingEventActorB(slot) {
    return this.view.getUint8(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.actor_b);
  }
  getRollingEventRegionId(slot) {
    return this.view.getUint8(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.region_id);
  }
  getRollingEventEraId(slot) {
    return this.view.getUint8(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.era_id);
  }
  getRollingEventMagA(slot) {
    return this.view.getInt16(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.mag_a, true);
  }
  getRollingEventMagB(slot) {
    return this.view.getInt16(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.mag_b, true);
  }
  getRollingEventAuxRef(slot) {
    return this.view.getUint16(this._rollingByteOffset(slot) + HIST_EVENT_OFFSETS.aux_ref, true);
  }

  // --- Allocation-free Annals Tier Getters ---
  getAnnalsEventTick(slot) {
    return this.view.getUint32(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.tick, true);
  }
  getAnnalsEventType(slot) {
    return this.view.getUint8(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.event_type);
  }
  getAnnalsEventSalienceCause(slot) {
    return this.view.getUint8(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.salience_cause);
  }
  getAnnalsEventSalience(slot) {
    return unpackSalience(this.getAnnalsEventSalienceCause(slot));
  }
  getAnnalsEventCause(slot) {
    return unpackCause(this.getAnnalsEventSalienceCause(slot));
  }
  getAnnalsEventActorA(slot) {
    return this.view.getUint8(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.actor_a);
  }
  getAnnalsEventActorB(slot) {
    return this.view.getUint8(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.actor_b);
  }
  getAnnalsEventRegionId(slot) {
    return this.view.getUint8(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.region_id);
  }
  getAnnalsEventEraId(slot) {
    return this.view.getUint8(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.era_id);
  }
  getAnnalsEventMagA(slot) {
    return this.view.getInt16(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.mag_a, true);
  }
  getAnnalsEventMagB(slot) {
    return this.view.getInt16(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.mag_b, true);
  }
  getAnnalsEventAuxRef(slot) {
    return this.view.getUint16(this._annalsByteOffset(slot) + HIST_EVENT_OFFSETS.aux_ref, true);
  }

  _readAt(byteOffset, outObj) {
    const target = outObj ?? {};
    const v = this.view;
    const sc = v.getUint8(byteOffset + HIST_EVENT_OFFSETS.salience_cause);
    target.tick = v.getUint32(byteOffset + HIST_EVENT_OFFSETS.tick, true);
    target.eventType = v.getUint8(byteOffset + HIST_EVENT_OFFSETS.event_type);
    target.salienceCause = sc;
    target.salience = unpackSalience(sc);
    target.causeTag = unpackCause(sc);
    target.actorA = v.getUint8(byteOffset + HIST_EVENT_OFFSETS.actor_a);
    target.actorB = v.getUint8(byteOffset + HIST_EVENT_OFFSETS.actor_b);
    target.regionId = v.getUint8(byteOffset + HIST_EVENT_OFFSETS.region_id);
    target.eraId = v.getUint8(byteOffset + HIST_EVENT_OFFSETS.era_id);
    target.magA = v.getInt16(byteOffset + HIST_EVENT_OFFSETS.mag_a, true);
    target.magB = v.getInt16(byteOffset + HIST_EVENT_OFFSETS.mag_b, true);
    target.auxRef = v.getUint16(byteOffset + HIST_EVENT_OFFSETS.aux_ref, true);
    return target;
  }

  readRollingEvent(slot, outObj) {
    return this._readAt(this._rollingByteOffset(slot), outObj);
  }

  readAnnalsEvent(slot, outObj) {
    return this._readAt(this._annalsByteOffset(slot), outObj);
  }
}

/**
 * 250-byte ESP-NOW v1.0 ArchipelagoPacket wrapper (20 B header + up to 230 B payload).
 */
export class ArchipelagoPacketView {
  constructor(buffer = new ArrayBuffer(ARCHIPELAGO_PACKET_MAX_SIZE)) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== ARCHIPELAGO_PACKET_MAX_SIZE) {
      throw new RangeError(
        `ArchipelagoPacketView requires a ${ARCHIPELAGO_PACKET_MAX_SIZE}-byte ArrayBuffer, got ${buffer?.byteLength}`
      );
    }
    this.buffer = buffer;
    this.bytes = new Uint8Array(buffer);
    this.view = new DataView(buffer);
  }

  reset() {
    this.bytes.fill(0);
  }

  getMagic() {
    return this.view.getUint16(ARCHIPELAGO_OFFSETS.magic, true);
  }
  setMagic(v) {
    this.view.setUint16(ARCHIPELAGO_OFFSETS.magic, v & 0xFFFF, true);
  }

  getProtoVer() {
    return this.view.getUint8(ARCHIPELAGO_OFFSETS.proto_ver);
  }
  setProtoVer(v) {
    this.view.setUint8(ARCHIPELAGO_OFFSETS.proto_ver, v & 0xFF);
  }

  getMsgType() {
    return this.view.getUint8(ARCHIPELAGO_OFFSETS.msg_type);
  }
  setMsgType(v) {
    this.view.setUint8(ARCHIPELAGO_OFFSETS.msg_type, v & 0xFF);
  }

  getSrcBoardId() {
    return this.view.getUint32(ARCHIPELAGO_OFFSETS.src_board_id, true);
  }
  setSrcBoardId(v) {
    this.view.setUint32(ARCHIPELAGO_OFFSETS.src_board_id, v >>> 0, true);
  }

  getDstBoardId() {
    return this.view.getUint32(ARCHIPELAGO_OFFSETS.dst_board_id, true);
  }
  setDstBoardId(v) {
    this.view.setUint32(ARCHIPELAGO_OFFSETS.dst_board_id, v >>> 0, true);
  }

  getSeqNum() {
    return this.view.getUint16(ARCHIPELAGO_OFFSETS.seq_num, true);
  }
  setSeqNum(v) {
    this.view.setUint16(ARCHIPELAGO_OFFSETS.seq_num, v & 0xFFFF, true);
  }

  getSrcWorldAgeHr() {
    return this.view.getUint16(ARCHIPELAGO_OFFSETS.src_world_age_hr, true);
  }
  setSrcWorldAgeHr(v) {
    this.view.setUint16(ARCHIPELAGO_OFFSETS.src_world_age_hr, v & 0xFFFF, true);
  }

  getPortalSlot() {
    return this.view.getUint8(ARCHIPELAGO_OFFSETS.portal_slot);
  }
  setPortalSlot(v) {
    this.view.setUint8(ARCHIPELAGO_OFFSETS.portal_slot, v & 0xFF);
  }

  getPayloadLen() {
    return this.view.getUint8(ARCHIPELAGO_OFFSETS.payload_len);
  }
  setPayloadLen(v) {
    if ((v | 0) !== v || v < 0 || v > ARCHIPELAGO_MAX_PAYLOAD) {
      throw new RangeError(
        `payload_len out of range: ${v} (max ${ARCHIPELAGO_MAX_PAYLOAD})`
      );
    }
    this.view.setUint8(ARCHIPELAGO_OFFSETS.payload_len, v);
  }

  getCrc16() {
    return this.view.getUint16(ARCHIPELAGO_OFFSETS.crc16, true);
  }
  setCrc16(v) {
    this.view.setUint16(ARCHIPELAGO_OFFSETS.crc16, v & 0xFFFF, true);
  }

  getPayloadByte(idx) {
    assertIndex(idx, ARCHIPELAGO_MAX_PAYLOAD, 'payload');
    return this.bytes[ARCHIPELAGO_OFFSETS.payload + idx];
  }
  setPayloadByte(idx, val) {
    assertIndex(idx, ARCHIPELAGO_MAX_PAYLOAD, 'payload');
    this.bytes[ARCHIPELAGO_OFFSETS.payload + idx] = val & 0xFF;
  }

  setPayloadBytes(srcBytes, offset = 0) {
    if ((offset | 0) !== offset || offset < 0 || offset + srcBytes.length > ARCHIPELAGO_MAX_PAYLOAD) {
      throw new RangeError(
        `Payload write exceeds ${ARCHIPELAGO_MAX_PAYLOAD} bytes (offset=${offset}, len=${srcBytes.length})`
      );
    }
    this.bytes.set(srcBytes, ARCHIPELAGO_OFFSETS.payload + offset);
  }

  getPayloadSlice(length = this.getPayloadLen()) {
    if ((length | 0) !== length || length < 0 || length > ARCHIPELAGO_MAX_PAYLOAD) {
      throw new RangeError(
        `Payload slice length out of range: ${length} (max ${ARCHIPELAGO_MAX_PAYLOAD})`
      );
    }
    return this.bytes.subarray(
      ARCHIPELAGO_OFFSETS.payload,
      ARCHIPELAGO_OFFSETS.payload + length
    );
  }

  computeCrc16() {
    const plen = this.getPayloadLen();
    if (plen > ARCHIPELAGO_MAX_PAYLOAD) {
      throw new RangeError(
        `payload_len exceeds ${ARCHIPELAGO_MAX_PAYLOAD}: ${plen}`
      );
    }
    return crc16CcittWithZeroRange(
      this.bytes,
      ARCHIPELAGO_HEADER_SIZE + plen,
      ARCHIPELAGO_OFFSETS.crc16,
      2
    );
  }

  updateCrc16() {
    const c = this.computeCrc16();
    this.setCrc16(c);
    return c;
  }

  verifyCrc16() {
    const plen = this.getPayloadLen();
    if (plen > ARCHIPELAGO_MAX_PAYLOAD) {
      return false;
    }
    return this.getCrc16() === this.computeCrc16();
  }
}
