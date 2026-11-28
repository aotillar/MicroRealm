#pragma once

#include <cstdint>

namespace sim_core {

// --- WorldState Binary Layout (3,648 Bytes Total) ---
inline constexpr uint32_t WORLD_HEADER_OFFSET = 0;
inline constexpr uint32_t WORLD_HEADER_SIZE = 64;

inline constexpr uint32_t REGION_COUNT = 48;
inline constexpr uint32_t REGION_OFFSET = 64;
inline constexpr uint32_t REGION_STRIDE = 32;
inline constexpr uint32_t REGIONS_TOTAL_SIZE = 1536;

inline constexpr uint32_t FACTION_COUNT = 16;
inline constexpr uint32_t FACTION_OFFSET = 1600;
inline constexpr uint32_t FACTION_STRIDE = 128;
inline constexpr uint32_t FACTIONS_TOTAL_SIZE = 2048;

inline constexpr uint32_t DIPLOMACY_SLOT_SIZE = 4;
inline constexpr uint32_t FACTION_DIPLOMACY_OFFSET = 64;

inline constexpr uint32_t WORLD_STATE_SIZE = 3648;

// --- HistEvent & Ring Buffer Layout ---
inline constexpr uint32_t HIST_EVENT_SIZE = 16;

inline constexpr uint32_t FULL_ROLLING_RING_CAPACITY = 1920;
inline constexpr uint32_t FULL_ANNALS_CAPACITY = 128;
inline constexpr uint32_t FULL_EVENT_POOL_BYTES = 32768;

inline constexpr uint32_t SLIM_ROLLING_RING_CAPACITY = 960;
inline constexpr uint32_t SLIM_ANNALS_CAPACITY = 64;
inline constexpr uint32_t SLIM_EVENT_POOL_BYTES = 16384;

#ifdef CONFIG_TINYCIV_SLIM_EVENTS
inline constexpr uint32_t ROLLING_RING_CAPACITY = SLIM_ROLLING_RING_CAPACITY;
inline constexpr uint32_t ANNALS_CAPACITY = SLIM_ANNALS_CAPACITY;
inline constexpr uint32_t EVENT_POOL_BYTES = SLIM_EVENT_POOL_BYTES;
#else
inline constexpr uint32_t ROLLING_RING_CAPACITY = FULL_ROLLING_RING_CAPACITY;
inline constexpr uint32_t ANNALS_CAPACITY = FULL_ANNALS_CAPACITY;
inline constexpr uint32_t EVENT_POOL_BYTES = FULL_EVENT_POOL_BYTES;
#endif

// --- ArchipelagoPacket Layout (<= 250 Bytes ESP-NOW v1.0 Cap) ---
inline constexpr uint32_t ARCHIPELAGO_PACKET_MAX_SIZE = 250;
inline constexpr uint32_t ARCHIPELAGO_HEADER_SIZE = 20;
inline constexpr uint32_t ARCHIPELAGO_MAX_PAYLOAD = 230;
inline constexpr uint16_t ARCHIPELAGO_MAGIC = 0x5443; // "TC"
inline constexpr uint8_t ARCHIPELAGO_PROTO_VER = 0x01;

// --- Sentinel IDs ---
inline constexpr uint8_t REGION_UNOWNED = 0xFF;
inline constexpr uint8_t FACTION_NONE = 0xFF;
inline constexpr uint8_t REGION_WORLDWIDE = 0xFF;
inline constexpr uint8_t PORTAL_UNPAIRED = 0xFF;

namespace CauseTag {
inline constexpr uint8_t NONE = 0;
inline constexpr uint8_t GRUDGE = 1;
inline constexpr uint8_t BORDER_FEAR = 2;
inline constexpr uint8_t GOLD_GREED = 3;
inline constexpr uint8_t ZEAL_HERESY = 4;
inline constexpr uint8_t HEGEMON_THREAT = 5;
inline constexpr uint8_t DECADENCE_ROT = 6;
inline constexpr uint8_t FAMINE_DESPERATION = 7;
inline constexpr uint8_t RECENT_WIN_BIAS = 8;
inline constexpr uint8_t PEACE_BOREDOM = 9;
inline constexpr uint8_t WAR_EXHAUSTION = 10;
inline constexpr uint8_t SUCCESSION_CRISIS = 11;
inline constexpr uint8_t FOREIGN_CONTACT = 12;
} // namespace CauseTag

namespace EventType {
inline constexpr uint8_t WAR_DECLARED = 1;
inline constexpr uint8_t PEACE_SIGNED = 2;
inline constexpr uint8_t DECISIVE_BATTLE = 3;
inline constexpr uint8_t PROVINCE_CAPTURED = 4;
inline constexpr uint8_t CAPITAL_SACKED = 5;
inline constexpr uint8_t REBELLION_ERUPTED = 6;
inline constexpr uint8_t CONFEDERATE_PARTITION = 7;
inline constexpr uint8_t RELIGIOUS_SCHISM = 8;
inline constexpr uint8_t MONARCH_CORONATION = 9;
inline constexpr uint8_t MONARCH_DEATH = 10;
inline constexpr uint8_t DYNASTY_EXTINCT = 11;
inline constexpr uint8_t PLAGUE_OUTBREAK = 12;
inline constexpr uint8_t RESOURCE_BOOM = 13;
inline constexpr uint8_t RESOURCE_BUST = 14;
inline constexpr uint8_t ERA_SHIFT = 15;
inline constexpr uint8_t SEASON_SHIFT = 16;
inline constexpr uint8_t HEGEMON_COALITION = 17;
inline constexpr uint8_t PHOENIX_TRIBE_BORN = 18;
inline constexpr uint8_t RELIC_FORGED = 19;
inline constexpr uint8_t FOREIGN_FIRST_CONTACT = 20;
inline constexpr uint8_t FOREIGN_EXPEDITION = 21;
inline constexpr uint8_t TECH_REVERSE_ENGINEERED = 22;
inline constexpr uint8_t SEA_LANE_STORM = 23;
inline constexpr uint8_t LONG_NIGHT = 24;
inline constexpr uint8_t REUNION = 25;
inline constexpr uint8_t LANDMARK_FOUNDED = 26;
inline constexpr uint8_t LANDMARK_CHANGED_HANDS = 27;
} // namespace EventType

namespace LandmarkKind {
inline constexpr uint8_t NONE = 0;
inline constexpr uint8_t GRAND_CITADEL = 1;
inline constexpr uint8_t SACRED_SANCTUARY = 2;
inline constexpr uint8_t RUINED_CAPITAL = 3;
inline constexpr uint8_t TRADE_EMPORIUM = 4;
} // namespace LandmarkKind

namespace MacroAction {
inline constexpr uint8_t WAR_RAID = 0;
inline constexpr uint8_t FORTIFY_ISOLATE = 1;
inline constexpr uint8_t TRADE_DIPLO = 2;
inline constexpr uint8_t EXPAND_SETTLE = 3;
inline constexpr uint8_t SUBVERT_SPY = 4;
inline constexpr uint8_t FESTIVAL_REFORM = 5;
} // namespace MacroAction

namespace WireFrameType {
inline constexpr uint8_t WORLD_STATE = 0x01;
inline constexpr uint8_t HIST_EVENT_BATCH = 0x02;
inline constexpr uint8_t ANNALS_DUMP = 0x03;
inline constexpr uint8_t ACK = 0x04;
inline constexpr uint8_t TELEMETRY = 0x05;
inline constexpr uint8_t TAPE_CHUNK = 0x06;
} // namespace WireFrameType

namespace ArchipelagoMsgType {
inline constexpr uint8_t BEACON = 1;
inline constexpr uint8_t TRADE_FLEET = 2;
inline constexpr uint8_t EXPEDITION = 3;
inline constexpr uint8_t ENVOY = 4;
inline constexpr uint8_t CULTURE_PLAGUE = 5;
inline constexpr uint8_t HIST_RELAY = 6;
inline constexpr uint8_t ACK = 7;
} // namespace ArchipelagoMsgType

namespace RegionBiomeFlags {
inline constexpr uint8_t BIOME_MASK = 0x0F;
inline constexpr uint8_t COAST = 0x10;
inline constexpr uint8_t MTN = 0x20;
inline constexpr uint8_t RIVER = 0x40;
inline constexpr uint8_t PORTAL = 0x80;
} // namespace RegionBiomeFlags

namespace FactionAliveFlags {
inline constexpr uint8_t ALIVE = 0x01;
inline constexpr uint8_t HEGEMON = 0x02;
inline constexpr uint8_t DARK_AGE = 0x04;
inline constexpr uint8_t GOLDEN_AGE = 0x08;
inline constexpr uint8_t HEROIC_AGE = 0x10;
} // namespace FactionAliveFlags

namespace DiplomacyTruceFlags {
inline constexpr uint8_t TRUCE_MASK = 0x3F;
inline constexpr uint8_t AT_WAR = 0x40;
inline constexpr uint8_t ALLIED = 0x80;
} // namespace DiplomacyTruceFlags

namespace WorldEra {
inline constexpr uint8_t AGE_OF_LEGENDS = 0;
inline constexpr uint8_t GOLDEN_AGE = 1;
inline constexpr uint8_t AGE_OF_ASH = 2;
inline constexpr uint8_t TWILIGHT = 3;
} // namespace WorldEra

namespace GlobalSeason {
inline constexpr uint8_t PLENTY = 0;
inline constexpr uint8_t SUN_DROUGHT = 1;
inline constexpr uint8_t ASH_PLAGUE = 2;
inline constexpr uint8_t ICE = 3;
inline constexpr uint8_t ZEAL = 4;
} // namespace GlobalSeason

namespace BiomeType {
inline constexpr uint8_t PLAINS = 0;
inline constexpr uint8_t FOREST = 1;
inline constexpr uint8_t HILLS = 2;
inline constexpr uint8_t DESERT = 3;
inline constexpr uint8_t TUNDRA = 4;
inline constexpr uint8_t SWAMP = 5;
inline constexpr uint8_t HIGHLANDS = 6;
} // namespace BiomeType

namespace ResourceType {
inline constexpr uint8_t GRAIN = 0;
inline constexpr uint8_t IRON = 1;
inline constexpr uint8_t GOLD = 2;
inline constexpr uint8_t TIMBER = 3;
inline constexpr uint8_t SPICE = 4;
inline constexpr uint8_t FISH = 5;
inline constexpr uint8_t STONE = 6;
} // namespace ResourceType

namespace TraitIndex {
inline constexpr uint8_t BOLDNESS = 0;
inline constexpr uint8_t GREED = 1;
inline constexpr uint8_t HONOR = 2;
inline constexpr uint8_t ZEAL = 3;
inline constexpr uint8_t PARANOIA = 4;
inline constexpr uint8_t CURIOSITY = 5;
inline constexpr uint8_t RATIONALITY = 6;
inline constexpr uint8_t MERCY = 7;
} // namespace TraitIndex

} // namespace sim_core
