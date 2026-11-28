#pragma once

#include <cstddef>
#include <cstdint>

#include "sim_core/constants.hpp"

namespace sim_core {

struct __attribute__((packed)) WorldHeader {
  uint32_t world_seed;        // 0..3
  uint32_t tick;              // 4..7
  uint32_t board_id;          // 8..11
  uint32_t prng_state[4];     // 12..27
  uint8_t era_id;             // 28
  uint8_t global_season;      // 29
  uint16_t era_ticks;         // 30..31
  uint16_t season_ticks;      // 32..33
  uint8_t storyteller_chaos;  // 34
  uint8_t active_factions;    // 35
  uint16_t world_age_hr;      // 36..37
  uint16_t total_annals;      // 38..39
  uint32_t crc32;             // 40..43
  uint8_t reserved[20];       // 44..63
};

struct __attribute__((packed)) Region {
  uint64_t adj_mask;          // 0..7
  uint16_t population;        // 8..9
  uint16_t prosperity;        // 10..11
  int16_t coord_x;            // 12..13
  int16_t coord_y;            // 14..15
  uint8_t owner_id;           // 16
  uint8_t core_owner_id;      // 17
  uint8_t biome_flags;        // 18
  uint8_t resource_type;      // 19
  uint8_t unrest;             // 20
  uint8_t separatism;         // 21
  uint8_t fortification;      // 22
  uint8_t plague_load;        // 23
  uint8_t culture[4];         // 24..27
  uint8_t garrison;           // 28
  uint8_t depletion;          // 29
  uint8_t portal_peer_idx;    // 30
  uint8_t climate_mod;        // 31
};

struct __attribute__((packed)) DiplomacySlot {
  int8_t opinion;             // 0
  uint8_t grudge;             // 1
  uint8_t ae_threat;          // 2
  uint8_t truce_flags;        // 3
};

struct __attribute__((packed)) Faction {
  uint16_t treasury;                 // 0..1
  uint16_t manpower;                 // 2..3
  uint16_t renown;                   // 4..5
  uint16_t peace_ticks;              // 6..7
  uint16_t war_ticks;                // 8..9
  uint16_t name_seed;                // 10..11
  uint16_t ruler_name_seed;          // 12..13
  int16_t era_score;                 // 14..15
  int16_t bandit_bias[6];            // 16..27
  int8_t traits[8];                  // 28..35
  uint8_t action_cd[8];              // 36..43
  uint8_t culture[4];                // 44..47
  uint8_t alive_flags;               // 48
  uint8_t capital_region;            // 49
  uint8_t tech_level;                // 50
  uint8_t decadence;                 // 51
  uint8_t war_exhaustion;            // 52
  uint8_t legitimacy;                // 53
  uint8_t ruler_age;                 // 54
  uint8_t ruler_max_age;             // 55
  uint8_t hegemon_lives;             // 56
  uint8_t num_regions;               // 57
  uint8_t color_hue;                 // 58
  uint8_t ideology;                  // 59
  uint8_t dynasty_gen;               // 60
  uint8_t active_coalition_target;   // 61
  uint8_t recent_uprising_cd;        // 62
  uint8_t reserved;                  // 63
  DiplomacySlot diplomacy[16];       // 64..127
};

struct __attribute__((packed)) WorldState {
  WorldHeader header;                // 0..63
  Region regions[REGION_COUNT];      // 64..1599
  Faction factions[FACTION_COUNT];   // 1600..3647
};

struct __attribute__((packed)) HistEvent {
  uint32_t tick;              // 0..3
  uint8_t event_type;         // 4
  uint8_t salience_cause;     // 5
  uint8_t actor_a;            // 6
  uint8_t actor_b;            // 7
  uint8_t region_id;          // 8
  uint8_t era_id;             // 9
  int16_t mag_a;              // 10..11
  int16_t mag_b;              // 12..13
  uint16_t aux_ref;           // 14..15
};

struct __attribute__((packed)) ArchipelagoPacket {
  uint16_t magic;             // 0..1
  uint8_t proto_ver;          // 2
  uint8_t msg_type;           // 3
  uint32_t src_board_id;      // 4..7
  uint32_t dst_board_id;      // 8..11
  uint16_t seq_num;           // 12..13
  uint16_t src_world_age_hr;  // 14..15
  uint8_t portal_slot;        // 16
  uint8_t payload_len;        // 17
  uint16_t crc16;             // 18..19
  uint8_t payload[ARCHIPELAGO_MAX_PAYLOAD]; // 20..249
};

static_assert(sizeof(WorldHeader) == 64, "WorldHeader must be 64 bytes");
static_assert(sizeof(Region) == 32, "Region must be 32 bytes");
static_assert(sizeof(DiplomacySlot) == 4, "DiplomacySlot must be 4 bytes");
static_assert(sizeof(Faction) == 128, "Faction must be 128 bytes");
static_assert(sizeof(WorldState) == WORLD_STATE_SIZE, "WorldState must be 3648 bytes");
static_assert(sizeof(HistEvent) == HIST_EVENT_SIZE, "HistEvent must be 16 bytes");
static_assert(sizeof(ArchipelagoPacket) == ARCHIPELAGO_PACKET_MAX_SIZE,
              "ArchipelagoPacket must be 250 bytes");

static_assert(offsetof(WorldHeader, crc32) == 40, "WorldHeader.crc32 offset");
static_assert(offsetof(WorldState, regions) == REGION_OFFSET, "WorldState.regions offset");
static_assert(offsetof(WorldState, factions) == FACTION_OFFSET, "WorldState.factions offset");
static_assert(offsetof(Region, culture) == 24, "Region.culture offset");
static_assert(offsetof(Faction, diplomacy) == FACTION_DIPLOMACY_OFFSET, "Faction.diplomacy offset");
static_assert(offsetof(ArchipelagoPacket, payload) == ARCHIPELAGO_HEADER_SIZE,
              "ArchipelagoPacket.payload offset");

} // namespace sim_core
