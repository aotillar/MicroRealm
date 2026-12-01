/**
 * Canonical binary layout constants, byte offsets, bitmasks, and enums.
 * Must remain 100% conformant with schemas.md.
 */

// --- WorldState Binary Layout (3,648 Bytes Total) ---
export const WORLD_HEADER_OFFSET = 0;
export const WORLD_HEADER_SIZE = 64;

export const REGION_COUNT = 48;
export const REGION_OFFSET = 64;
export const REGION_STRIDE = 32;
export const REGIONS_TOTAL_SIZE = 1536;

export const FACTION_COUNT = 16;
export const FACTION_OFFSET = 1600;
export const FACTION_STRIDE = 128;
export const FACTIONS_TOTAL_SIZE = 2048;

export const DIPLOMACY_SLOT_SIZE = 4;
export const FACTION_DIPLOMACY_OFFSET = 64;

export const WORLD_STATE_SIZE = 3648;

// --- HistEvent & Ring Buffer Layout ---
export const HIST_EVENT_SIZE = 16;

export const ROLLING_RING_CAPACITY = 1920;
export const ANNALS_CAPACITY = 128;
export const EVENT_POOL_BYTES = 32768;

export const SLIM_ROLLING_RING_CAPACITY = 960;
export const SLIM_ANNALS_CAPACITY = 64;
export const SLIM_EVENT_POOL_BYTES = 16384;

// --- ArchipelagoPacket Layout (<= 250 Bytes ESP-NOW v1.0 Cap) ---
export const ARCHIPELAGO_PACKET_MAX_SIZE = 250;
export const ARCHIPELAGO_HEADER_SIZE = 20;
export const ARCHIPELAGO_MAX_PAYLOAD = 230;
export const ARCHIPELAGO_MAGIC = 0x5443; // "TC"
export const ARCHIPELAGO_PROTO_VER = 0x01;

// --- Sentinel IDs ---
export const REGION_UNOWNED = 0xFF;
export const FACTION_NONE = 0xFF;
export const REGION_WORLDWIDE = 0xFF;
export const PORTAL_UNPAIRED = 0xFF;

// --- Byte Offset Maps (schemas.md) ---
export const HEADER_OFFSETS = Object.freeze({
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

export const REGION_OFFSETS = Object.freeze({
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

export const FACTION_OFFSETS = Object.freeze({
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

export const DIPLOMACY_OFFSETS = Object.freeze({
  opinion: 0,
  grudge: 1,
  ae_threat: 2,
  truce_flags: 3,
});

export const HIST_EVENT_OFFSETS = Object.freeze({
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

export const ARCHIPELAGO_OFFSETS = Object.freeze({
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

// --- Canonical Enums & Bitmasks ---
export const CauseTag = Object.freeze({
  NONE: 0,
  GRUDGE: 1,
  BORDER_FEAR: 2,
  GOLD_GREED: 3,
  ZEAL_HERESY: 4,
  HEGEMON_THREAT: 5,
  DECADENCE_ROT: 6,
  FAMINE_DESPERATION: 7,
  RECENT_WIN_BIAS: 8,
  PEACE_BOREDOM: 9,
  WAR_EXHAUSTION: 10,
  SUCCESSION_CRISIS: 11,
  FOREIGN_CONTACT: 12,
});

export const EventType = Object.freeze({
  WAR_DECLARED: 1,
  PEACE_SIGNED: 2,
  DECISIVE_BATTLE: 3,
  PROVINCE_CAPTURED: 4,
  CAPITAL_SACKED: 5,
  REBELLION_ERUPTED: 6,
  CONFEDERATE_PARTITION: 7,
  RELIGIOUS_SCHISM: 8,
  MONARCH_CORONATION: 9,
  MONARCH_DEATH: 10,
  DYNASTY_EXTINCT: 11,
  PLAGUE_OUTBREAK: 12,
  RESOURCE_BOOM: 13,
  RESOURCE_BUST: 14,
  ERA_SHIFT: 15,
  SEASON_SHIFT: 16,
  HEGEMON_COALITION: 17,
  PHOENIX_TRIBE_BORN: 18,
  RELIC_FORGED: 19,
  FOREIGN_FIRST_CONTACT: 20,
  FOREIGN_EXPEDITION: 21,
  TECH_REVERSE_ENGINEERED: 22,
  SEA_LANE_STORM: 23,
  LONG_NIGHT: 24,
  REUNION: 25,
  LANDMARK_FOUNDED: 26,
  LANDMARK_CHANGED_HANDS: 27,
});

export const LandmarkKind = Object.freeze({
  NONE: 0,
  GRAND_CITADEL: 1,
  SACRED_SANCTUARY: 2,
  RUINED_CAPITAL: 3,
  TRADE_EMPORIUM: 4,
});

export const MacroAction = Object.freeze({
  WAR_RAID: 0,
  FORTIFY_ISOLATE: 1,
  TRADE_DIPLO: 2,
  EXPAND_SETTLE: 3,
  SUBVERT_SPY: 4,
  FESTIVAL_REFORM: 5,
});

export const WireFrameType = Object.freeze({
  WORLD_STATE: 0x01,
  HIST_EVENT_BATCH: 0x02,
  ANNALS_DUMP: 0x03,
  ACK: 0x04,
  TELEMETRY: 0x05,
  TAPE_CHUNK: 0x06,
  BASE_INDEX: 0x07, // base station only (schemas.md 4)
});

export const ArchipelagoMsgType = Object.freeze({
  BEACON: 1,
  TRADE_FLEET: 2,
  EXPEDITION: 3,
  ENVOY: 4,
  CULTURE_PLAGUE: 5,
  HIST_RELAY: 6,
  ACK: 7,
});

export const RegionBiomeFlags = Object.freeze({
  BIOME_MASK: 0x0F,
  COAST: 0x10,
  MTN: 0x20,
  RIVER: 0x40,
  PORTAL: 0x80,
});

export const FactionAliveFlags = Object.freeze({
  ALIVE: 0x01,
  HEGEMON: 0x02,
  DARK_AGE: 0x04,
  GOLDEN_AGE: 0x08,
  HEROIC_AGE: 0x10,
});

export const DiplomacyTruceFlags = Object.freeze({
  TRUCE_MASK: 0x3F,
  AT_WAR: 0x40,
  ALLIED: 0x80,
});

export const WorldEra = Object.freeze({
  AGE_OF_LEGENDS: 0,
  GOLDEN_AGE: 1,
  AGE_OF_ASH: 2,
  TWILIGHT: 3,
});

export const GlobalSeason = Object.freeze({
  PLENTY: 0,
  SUN_DROUGHT: 1,
  ASH_PLAGUE: 2,
  ICE: 3,
  ZEAL: 4,
});

export const BiomeType = Object.freeze({
  PLAINS: 0,
  FOREST: 1,
  HILLS: 2,
  DESERT: 3,
  TUNDRA: 4,
  SWAMP: 5,
  HIGHLANDS: 6,
});

export const ResourceType = Object.freeze({
  GRAIN: 0,
  IRON: 1,
  GOLD: 2,
  TIMBER: 3,
  SPICE: 4,
  FISH: 5,
  STONE: 6,
});

export const TraitIndex = Object.freeze({
  BOLDNESS: 0,
  GREED: 1,
  HONOR: 2,
  ZEAL: 3,
  PARANOIA: 4,
  CURIOSITY: 5,
  RATIONALITY: 6,
  MERCY: 7,
});
