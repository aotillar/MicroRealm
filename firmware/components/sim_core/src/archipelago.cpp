#include "sim_core/archipelago.hpp"

#include <cstring>

#include "sim_core/engine.hpp"
#include "sim_core/events.hpp"
#include "sim_core/math.hpp"

namespace sim_core {

namespace {

inline constexpr uint32_t BROADCAST_BOARD_ID = 0xFFFFFFFFu;
inline constexpr int32_t BEACHHEAD_REGIMENT_CAP = 180;
inline constexpr uint8_t BEACON_PAYLOAD_LEN = 10;
inline constexpr uint8_t MISSION_PAYLOAD_LEN = 14;
inline constexpr uint8_t CULTURE_PLAGUE_PAYLOAD_LEN = 8;

// Familiarity (tasks.md 1.13): islands that live side by side stop being news. Each
// visit from a peer adds to it; it fades while apart. Mirrors src/sim/archipelago.js.
inline constexpr uint8_t FAMILIARITY_PER_VISIT = 32;
inline constexpr uint32_t FAMILIARITY_DECAY_TICKS = 8;
inline constexpr uint8_t LANDINGS_PER_SHORE = 8;
inline constexpr int32_t FAMILIAR_STRENGTH = 128;

// How hard a visit lands, 33..256 of 256: a stranger at full force, an old neighbour at an eighth.
inline int32_t contact_strength(uint8_t familiarity) {
  return 256 - ((static_cast<int32_t>(familiarity) * 7) >> 3);
}

inline uint16_t read_u16_le(const uint8_t* p) {
  return static_cast<uint16_t>(p[0] | (static_cast<uint16_t>(p[1]) << 8));
}

inline void write_u16_le(uint8_t* p, uint16_t v) {
  p[0] = static_cast<uint8_t>(v & 0xFFu);
  p[1] = static_cast<uint8_t>((v >> 8) & 0xFFu);
}

} // namespace

ArchipelagoNode::ArchipelagoNode(SimEngine& engine,
                                 TxFn tx_fn,
                                 void* tx_ctx,
                                 uint32_t beacon_interval_in,
                                 uint32_t mission_interval_in,
                                 bool allow_catch_up_in,
                                 uint32_t max_catch_up_ticks_in)
    : beacon_interval(beacon_interval_in < 1u ? 1u : beacon_interval_in),
      mission_interval(mission_interval_in < 1u ? 1u : mission_interval_in),
      allow_catch_up(allow_catch_up_in),
      max_catch_up_ticks(max_catch_up_ticks_in),
      engine_(engine),
      tx_fn_(tx_fn),
      tx_ctx_(tx_ctx) {
  std::memset(peer_portal_region_, REGION_UNOWNED, sizeof(peer_portal_region_));
}

void ArchipelagoNode::set_tx_callback(TxFn tx_fn, void* tx_ctx) {
  tx_fn_ = tx_fn;
  tx_ctx_ = tx_ctx;
}

uint16_t ArchipelagoNode::next_seq() {
  const uint16_t seq = tx_seq_;
  tx_seq_ = static_cast<uint16_t>(tx_seq_ + 1u);
  if (tx_seq_ == 0u) tx_seq_ = 1u;
  return seq;
}

int32_t ArchipelagoNode::find_peer_slot(uint32_t board_id) const {
  for (uint32_t i = 0; i < MAX_PEERS; i++) {
    if (peer_active_[i] != 0u && peer_board_id_[i] == board_id) {
      return static_cast<int32_t>(i);
    }
  }
  return -1;
}

bool ArchipelagoNode::is_duplicate_seq(uint32_t slot, uint16_t seq_num) const {
  const uint8_t count = peer_seq_ring_count_[slot];
  for (uint8_t i = 0; i < count; i++) {
    if (peer_seq_ring_[slot][i] == seq_num) {
      return true;
    }
  }
  return false;
}

void ArchipelagoNode::record_seq(uint32_t slot, uint16_t seq_num) {
  const uint8_t head = peer_seq_ring_head_[slot];
  peer_seq_ring_[slot][head] = seq_num;
  peer_seq_ring_head_[slot] = static_cast<uint8_t>((head + 1u) % SEQ_RING_SIZE);
  if (peer_seq_ring_count_[slot] < SEQ_RING_SIZE) {
    peer_seq_ring_count_[slot]++;
  }
}

uint8_t ArchipelagoNode::find_or_pair_portal_region(uint32_t slot) {
  const uint8_t existing = peer_portal_region_[slot];
  if (existing < REGION_COUNT) {
    return existing;
  }
  WorldState& state = engine_.state;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if ((state.regions[r].biome_flags & RegionBiomeFlags::PORTAL) != 0u &&
        state.regions[r].portal_peer_idx == PORTAL_UNPAIRED) {
      state.regions[r].portal_peer_idx = static_cast<uint8_t>(slot);
      peer_portal_region_[slot] = static_cast<uint8_t>(r);
      return static_cast<uint8_t>(r);
    }
  }
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if ((state.regions[r].biome_flags & RegionBiomeFlags::COAST) != 0u &&
        state.regions[r].portal_peer_idx == PORTAL_UNPAIRED) {
      state.regions[r].portal_peer_idx = static_cast<uint8_t>(slot);
      peer_portal_region_[slot] = static_cast<uint8_t>(r);
      return static_cast<uint8_t>(r);
    }
  }
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if ((state.regions[r].biome_flags & RegionBiomeFlags::PORTAL) != 0u) {
      peer_portal_region_[slot] = static_cast<uint8_t>(r);
      return static_cast<uint8_t>(r);
    }
  }
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if ((state.regions[r].biome_flags & RegionBiomeFlags::COAST) != 0u) {
      peer_portal_region_[slot] = static_cast<uint8_t>(r);
      return static_cast<uint8_t>(r);
    }
  }
  peer_portal_region_[slot] = 0u;
  return 0u;
}

// Move a peer's landing to the next free stretch of coast (tasks.md 1.13).
void ArchipelagoNode::rotate_portal_region(uint32_t slot) {
  WorldState& state = engine_.state;
  const uint8_t cur = peer_portal_region_[slot];
  if (cur >= REGION_COUNT) return;
  for (uint32_t k = 1; k < REGION_COUNT; k++) {
    const uint32_t r = (cur + k) % REGION_COUNT;
    if ((state.regions[r].biome_flags & (RegionBiomeFlags::COAST | RegionBiomeFlags::PORTAL)) == 0u) continue;
    if (state.regions[r].portal_peer_idx != PORTAL_UNPAIRED) continue;
    if (state.regions[cur].portal_peer_idx == slot) state.regions[cur].portal_peer_idx = PORTAL_UNPAIRED;
    state.regions[r].portal_peer_idx = static_cast<uint8_t>(slot);
    peer_portal_region_[slot] = static_cast<uint8_t>(r);
    return;
  }
}

uint8_t ArchipelagoNode::find_local_portal_owner(uint8_t portal_reg) const {
  const WorldState& state = engine_.state;
  const uint8_t direct = state.regions[portal_reg].owner_id;
  if (direct < FACTION_COUNT &&
      (state.factions[direct].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
    return direct;
  }
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if ((state.regions[r].biome_flags & RegionBiomeFlags::COAST) == 0u) continue;
    const uint8_t o = state.regions[r].owner_id;
    if (o < FACTION_COUNT && (state.factions[o].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
      return o;
    }
  }
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
      return static_cast<uint8_t>(f);
    }
  }
  return FACTION_NONE;
}

bool ArchipelagoNode::transmit_packet(uint8_t msg_type,
                                      uint32_t dst_board_id,
                                      uint8_t portal_slot,
                                      uint8_t payload_len) {
  if (tx_fn_ == nullptr || payload_len > ARCHIPELAGO_MAX_PAYLOAD) {
    return false;
  }
  const WorldState& state = engine_.state;
  tx_pkt_.magic = ARCHIPELAGO_MAGIC;
  tx_pkt_.proto_ver = ARCHIPELAGO_PROTO_VER;
  tx_pkt_.msg_type = msg_type;
  tx_pkt_.src_board_id = state.header.board_id;
  tx_pkt_.dst_board_id = dst_board_id;
  tx_pkt_.seq_num = next_seq();
  tx_pkt_.src_world_age_hr = state.header.world_age_hr;
  tx_pkt_.portal_slot = portal_slot;
  tx_pkt_.payload_len = payload_len;
  tx_pkt_.crc16 = 0u;

  const size_t total_bytes = ARCHIPELAGO_HEADER_SIZE + payload_len;
  tx_pkt_.crc16 = crc16_ccitt_with_zero_range(
      reinterpret_cast<const uint8_t*>(&tx_pkt_), total_bytes, 18u, 2u);

  const bool ok = tx_fn_(reinterpret_cast<const uint8_t*>(&tx_pkt_), total_bytes, tx_ctx_);
  if (ok) {
    stats.tx_packets++;
  }
  return ok;
}

bool ArchipelagoNode::send_beacon() {
  const WorldState& state = engine_.state;
  uint32_t active_factions = 0;
  uint32_t tech_sum = 0;
  uint8_t top_regions = 0;
  uint8_t top_decadence = 0;
  uint32_t culture_sum[4]{};

  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    active_factions++;
    tech_sum += state.factions[f].tech_level;
    const uint8_t nr = state.factions[f].num_regions;
    if (nr > top_regions) {
      top_regions = nr;
      top_decadence = state.factions[f].decadence;
    }
    for (int axis = 0; axis < 4; axis++) {
      culture_sum[axis] += state.factions[f].culture[axis];
    }
  }

  uint8_t max_plague = 0;
  uint8_t first_portal = 0;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t p = state.regions[r].plague_load;
    if (p > max_plague) max_plague = p;
    if (first_portal == 0u && (state.regions[r].biome_flags & RegionBiomeFlags::PORTAL) != 0u) {
      first_portal = static_cast<uint8_t>(r);
    }
  }

  const uint8_t avg_tech =
      active_factions > 0u ? static_cast<uint8_t>(tech_sum / active_factions) : 10u;

  tx_pkt_.payload[0] = static_cast<uint8_t>(active_factions);
  tx_pkt_.payload[1] = avg_tech;
  tx_pkt_.payload[2] = max_plague;
  for (int axis = 0; axis < 4; axis++) {
    tx_pkt_.payload[3 + axis] =
        active_factions > 0u ? static_cast<uint8_t>(culture_sum[axis] / active_factions) : 0u;
  }
  tx_pkt_.payload[7] = top_regions;
  tx_pkt_.payload[8] = top_decadence;
  tx_pkt_.payload[9] = 0u;

  if (transmit_packet(ArchipelagoMsgType::BEACON, BROADCAST_BOARD_ID, first_portal, BEACON_PAYLOAD_LEN)) {
    stats.beacons_sent++;
    return true;
  }
  return false;
}

bool ArchipelagoNode::send_mission_to_peer(uint32_t slot, int32_t force_type) {
  if (peer_active_[slot] == 0u || peer_shrouded_[slot] != 0u) {
    return false;
  }
  WorldState& state = engine_.state;
  const uint8_t portal_reg = find_or_pair_portal_region(slot);
  const uint8_t src_faction = find_local_portal_owner(portal_reg);
  if (src_faction == FACTION_NONE) {
    return false;
  }

  const bool is_expedition = force_type >= 0
                                 ? (force_type == ArchipelagoMsgType::EXPEDITION)
                                 : (peer_expedition_next_[slot] != 0u);
  // Each neighbour gets expeditions and trade fleets in turn (tasks.md 1.15).
  peer_expedition_next_[slot] = is_expedition ? 0u : 1u;

  const uint8_t msg_type =
      is_expedition ? ArchipelagoMsgType::EXPEDITION : ArchipelagoMsgType::TRADE_FLEET;
  const uint8_t tech = state.factions[src_faction].tech_level;
  const uint16_t manpower = state.factions[src_faction].manpower;
  const uint16_t treasury = state.factions[src_faction].treasury;
  const uint8_t decadence = state.factions[src_faction].decadence;

  int32_t regiment = clamp_int(manpower >> 3, 40, BEACHHEAD_REGIMENT_CAP);
  int32_t gold_cargo = clamp_int(treasury >> 4, 20, 220);
  if (!is_expedition) {
    regiment = clamp_int(regiment >> 1, 25, 90);
  } else {
    gold_cargo = clamp_int(gold_cargo >> 1, 15, 90);
    state.factions[src_faction].manpower = sat_sub_u16(manpower, regiment >> 1);
  }

  uint8_t local_max_plague = 0u;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if (state.regions[r].plague_load > local_max_plague) {
      local_max_plague = state.regions[r].plague_load;
    }
  }
  const int32_t pathogen_strain = clamp_int(
      40 + (local_max_plague >> 1) + static_cast<int32_t>((state.header.tick >> 2) & 63u),
      40,
      220);

  tx_pkt_.payload[0] = src_faction;
  tx_pkt_.payload[1] = tech;
  write_u16_le(&tx_pkt_.payload[2], static_cast<uint16_t>(regiment));
  for (int axis = 0; axis < 4; axis++) {
    tx_pkt_.payload[4 + axis] = state.factions[src_faction].culture[axis];
  }
  tx_pkt_.payload[8] = static_cast<uint8_t>(pathogen_strain);
  write_u16_le(&tx_pkt_.payload[9], static_cast<uint16_t>(gold_cargo));
  tx_pkt_.payload[11] = decadence;
  tx_pkt_.payload[12] = portal_reg;
  tx_pkt_.payload[13] = static_cast<uint8_t>(slot);

  const bool sent = transmit_packet(msg_type, peer_board_id_[slot], portal_reg, MISSION_PAYLOAD_LEN);
  if (sent) {
    stats.missions_sent++;
    if (is_expedition) {
      stats.expeditions_sent++;
    } else {
      stats.trade_fleets_sent++;
    }
  }
  return sent;
}

bool ArchipelagoNode::send_culture_plague_return(uint32_t slot,
                                                 uint8_t origin_faction_id,
                                                 uint8_t origin_portal_slot,
                                                 uint8_t local_portal_reg,
                                                 uint8_t defender_faction) {
  if (peer_active_[slot] == 0u) return false;
  const WorldState& state = engine_.state;

  uint8_t max_local_plague = 0u;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if (state.regions[r].plague_load > max_local_plague) {
      max_local_plague = state.regions[r].plague_load;
    }
  }

  const int32_t pathogen_strain = clamp_int(
      70 + (max_local_plague >> 1) +
          static_cast<int32_t>((state.header.tick ^ (static_cast<uint32_t>(local_portal_reg) * 13u)) &
                               63u),
      70,
      235);
  const int32_t meme_strength =
      clamp_int(90 + ((state.regions[local_portal_reg].prosperity >> 6) & 127), 90, 240);

  tx_pkt_.payload[0] = origin_faction_id;
  tx_pkt_.payload[1] = static_cast<uint8_t>(pathogen_strain);
  for (int axis = 0; axis < 4; axis++) {
    const uint8_t c = defender_faction < FACTION_COUNT
                          ? state.factions[defender_faction].culture[axis]
                          : state.regions[local_portal_reg].culture[axis];
    tx_pkt_.payload[2 + axis] = c;
  }
  tx_pkt_.payload[6] = origin_portal_slot;
  tx_pkt_.payload[7] = static_cast<uint8_t>(meme_strength);

  if (transmit_packet(ArchipelagoMsgType::CULTURE_PLAGUE,
                      peer_board_id_[slot],
                      local_portal_reg,
                      CULTURE_PLAGUE_PAYLOAD_LEN)) {
    stats.culture_plagues_sent++;
    return true;
  }
  return false;
}

bool ArchipelagoNode::receive_packet(const uint8_t* bytes, size_t len) {
  if (bytes == nullptr || len < ARCHIPELAGO_HEADER_SIZE || len > ARCHIPELAGO_PACKET_MAX_SIZE) {
    stats.rx_invalid++;
    return false;
  }
  if (inbox_count_ >= INBOX_CAPACITY) {
    stats.rx_invalid++;
    return false;
  }
  std::memcpy(inbox_buffers_[inbox_tail_], bytes, len);
  inbox_lengths_[inbox_tail_] = static_cast<uint8_t>(len);
  inbox_tail_ = (inbox_tail_ + 1u) % INBOX_CAPACITY;
  inbox_count_++;
  return true;
}

void ArchipelagoNode::drain_inbox() {
  while (inbox_count_ > 0u) {
    const uint32_t idx = inbox_head_;
    const size_t len = inbox_lengths_[idx];

    std::memset(&rx_pkt_, 0, sizeof(rx_pkt_));
    std::memcpy(&rx_pkt_, inbox_buffers_[idx], len);

    inbox_head_ = (idx + 1u) % INBOX_CAPACITY;
    inbox_count_--;

    process_rx_packet(len);
  }
}

void ArchipelagoNode::process_rx_packet(size_t raw_len) {
  const WorldState& state = engine_.state;
  const uint32_t local_board_id = state.header.board_id;

  if (rx_pkt_.magic != ARCHIPELAGO_MAGIC || rx_pkt_.proto_ver != ARCHIPELAGO_PROTO_VER) {
    stats.rx_invalid++;
    return;
  }
  const uint8_t plen = rx_pkt_.payload_len;
  if (plen > ARCHIPELAGO_MAX_PAYLOAD || ARCHIPELAGO_HEADER_SIZE + plen != raw_len) {
    stats.rx_invalid++;
    return;
  }
  const uint16_t computed_crc = crc16_ccitt_with_zero_range(
      reinterpret_cast<const uint8_t*>(&rx_pkt_), raw_len, 18u, 2u);
  if (rx_pkt_.crc16 != computed_crc) {
    stats.rx_invalid++;
    return;
  }

  const uint32_t src_board_id = rx_pkt_.src_board_id;
  const uint32_t dst_board_id = rx_pkt_.dst_board_id;
  if (src_board_id == 0u || src_board_id == local_board_id) {
    return;
  }
  if (dst_board_id != BROADCAST_BOARD_ID && dst_board_id != local_board_id) {
    return;
  }

  const uint8_t msg_type = rx_pkt_.msg_type;
  const uint16_t seq_num = rx_pkt_.seq_num;
  const int32_t slot = find_peer_slot(src_board_id);

  if (slot >= 0 && is_duplicate_seq(static_cast<uint32_t>(slot), seq_num)) {
    stats.rx_duplicates++;
    return;
  }

  stats.rx_packets++;

  if (msg_type == ArchipelagoMsgType::BEACON) {
    if (plen < BEACON_PAYLOAD_LEN) {
      stats.rx_invalid++;
      return;
    }
    handle_beacon(src_board_id, seq_num, slot);
    return;
  }

  if (slot < 0) {
    return;
  }

  const uint32_t uslot = static_cast<uint32_t>(slot);
  record_seq(uslot, seq_num);
  clear_peer_shroud(uslot);
  peer_ticks_since_rx_[uslot] = 0u;

  if (is_catching_up) {
    return;
  }

  if (msg_type == ArchipelagoMsgType::TRADE_FLEET || msg_type == ArchipelagoMsgType::EXPEDITION) {
    if (plen < MISSION_PAYLOAD_LEN) {
      stats.rx_invalid++;
      return;
    }
    handle_mission(uslot, msg_type);
  } else if (msg_type == ArchipelagoMsgType::CULTURE_PLAGUE) {
    if (plen < CULTURE_PLAGUE_PAYLOAD_LEN) {
      stats.rx_invalid++;
      return;
    }
    handle_culture_plague(uslot);
  }
}

void ArchipelagoNode::clear_peer_shroud(uint32_t slot) {
  if (peer_shrouded_[slot] == 0u) return;
  peer_shrouded_[slot] = 0u;
  const uint8_t portal_reg = peer_portal_region_[slot] < REGION_COUNT
                                 ? peer_portal_region_[slot]
                                 : find_or_pair_portal_region(slot);
  const uint8_t portal_owner = find_local_portal_owner(portal_reg);
  emit_milestone_event(engine_.state,
                       engine_.events,
                       engine_.last_faction_event_,
                       EventType::REUNION,
                       10,
                       CauseTag::FOREIGN_CONTACT,
                       portal_owner,
                       static_cast<uint8_t>(0xF0u | (slot & 0x0Fu)),
                       portal_reg,
                       static_cast<int16_t>(peer_world_age_hr_[slot]),
                       static_cast<int16_t>(peer_ticks_since_rx_[slot] & 0x7FFFu));
}

void ArchipelagoNode::handle_beacon(uint32_t src_board_id, uint16_t seq_num, int32_t existing_slot) {
  WorldState& state = engine_.state;
  stats.beacons_received++;

  int32_t slot = existing_slot;
  bool is_first_contact = false;

  if (slot < 0) {
    for (uint32_t i = 0; i < MAX_PEERS; i++) {
      if (peer_active_[i] == 0u) {
        slot = static_cast<int32_t>(i);
        break;
      }
    }
    if (slot < 0) {
      return;
    }
    const uint32_t uslot = static_cast<uint32_t>(slot);
    peer_active_[uslot] = 1u;
    peer_board_id_[uslot] = src_board_id;
    peer_seq_ring_head_[uslot] = 0u;
    peer_seq_ring_count_[uslot] = 0u;
    peer_catch_up_done_[uslot] = 0u;
    peer_familiarity_[uslot] = 0u;
    peer_landings_[uslot] = 0u;
    peer_expedition_next_[uslot] = 0u;
    is_first_contact = true;
  }

  const uint32_t uslot = static_cast<uint32_t>(slot);
  record_seq(uslot, seq_num);
  clear_peer_shroud(uslot);
  peer_ticks_since_rx_[uslot] = 0u;

  const uint16_t remote_age_hr = rx_pkt_.src_world_age_hr;
  peer_world_age_hr_[uslot] = remote_age_hr;
  peer_remote_portal_slot_[uslot] = rx_pkt_.portal_slot;
  peer_last_known_active_factions_[uslot] = rx_pkt_.payload[0];
  peer_last_known_tech_[uslot] = rx_pkt_.payload[1];
  peer_last_known_max_plague_[uslot] = rx_pkt_.payload[2];
  for (int axis = 0; axis < 4; axis++) {
    peer_culture_[uslot][axis] = rx_pkt_.payload[3 + axis];
  }

  const uint8_t portal_reg = find_or_pair_portal_region(uslot);

  if (is_first_contact) {
    const uint8_t portal_owner = find_local_portal_owner(portal_reg);
    emit_milestone_event(state,
                         engine_.events,
                         engine_.last_faction_event_,
                         EventType::FOREIGN_FIRST_CONTACT,
                         12,
                         CauseTag::FOREIGN_CONTACT,
                         portal_owner,
                         static_cast<uint8_t>(0xF0u | (uslot & 0x0Fu)),
                         portal_reg,
                         static_cast<int16_t>(remote_age_hr),
                         static_cast<int16_t>(peer_last_known_tech_[uslot]));
  }

  const uint16_t local_age_hr = state.header.world_age_hr;
  if (allow_catch_up && !is_catching_up && peer_catch_up_done_[uslot] == 0u &&
      remote_age_hr > local_age_hr) {
    const uint32_t gap_hr = remote_age_hr - local_age_hr;
    const uint32_t era_pulse = static_cast<uint32_t>(engine_.config.anti_stagnation.era_pulse_ticks);
    // A beacon's age is known only to the hour, so a one-hour gap may be a single tick
    // (two islands of the same age either side of an hour mark). Catch up all but the
    // last hour: never past the elder, and same-age islands don't jump (tasks.md 1.24).
    const uint32_t raw_ticks = (gap_hr - 1u) * era_pulse;
    const uint32_t catch_up_ticks =
        raw_ticks > max_catch_up_ticks ? max_catch_up_ticks : raw_ticks;
    peer_catch_up_done_[uslot] = 1u;

    if (catch_up_ticks > 0u) {
      if (deferred_catch_up) {
        pending_catch_up_ticks_ = catch_up_ticks;
        pending_catch_up_slot_ = uslot;
        is_catching_up = true;
      } else {
        is_catching_up = true;
        for (uint32_t t = 0; t < catch_up_ticks; t++) {
          engine_.step();
        }
        is_catching_up = false;
        stats.catch_up_count++;
        stats.catch_up_ticks_applied += catch_up_ticks;
        peer_ticks_since_rx_[uslot] = 0u;
        ports_open = true;
      }
    }
  }
}

uint32_t ArchipelagoNode::step_catch_up_chunk(uint32_t max_ticks) {
  if (pending_catch_up_ticks_ == 0u) {
    return 0u;
  }
  const uint32_t chunk =
      pending_catch_up_ticks_ > max_ticks ? max_ticks : pending_catch_up_ticks_;
  is_catching_up = true;
  for (uint32_t t = 0; t < chunk; t++) {
    engine_.step();
  }
  pending_catch_up_ticks_ -= chunk;
  stats.catch_up_ticks_applied += chunk;
  if (pending_catch_up_ticks_ == 0u) {
    is_catching_up = false;
    stats.catch_up_count++;
    if (pending_catch_up_slot_ < MAX_PEERS) {
      peer_ticks_since_rx_[pending_catch_up_slot_] = 0u;
    }
    ports_open = true;
  }
  return chunk;
}

uint8_t ArchipelagoNode::export_peers(PersistedPeer* out, uint8_t max_entries) const {
  if (out == nullptr || max_entries == 0u) return 0u;
  uint8_t written = 0u;
  for (uint32_t i = 0; i < MAX_PEERS && written < max_entries; i++) {
    if (peer_active_[i] == 0u || peer_board_id_[i] == 0u) continue;
    PersistedPeer& dst = out[written++];
    std::memset(&dst, 0, sizeof(dst));
    dst.board_id = peer_board_id_[i];
    dst.world_age_hr = peer_world_age_hr_[i];
    dst.portal_region = peer_portal_region_[i];
    dst.remote_portal_slot = peer_remote_portal_slot_[i];
    dst.flags = 0x01u |
                (peer_catch_up_done_[i] != 0u ? 0x02u : 0x00u) |
                (peer_shrouded_[i] != 0u ? 0x04u : 0x00u) |
                static_cast<uint8_t>((peer_landings_[i] & 0x07u) << 3) |
                (peer_expedition_next_[i] != 0u ? 0x40u : 0x00u);
    dst.familiarity = peer_familiarity_[i];
    dst.last_known_tech = peer_last_known_tech_[i];
    dst.last_known_factions = peer_last_known_active_factions_[i];
    for (int axis = 0; axis < 4; axis++) {
      dst.culture[axis] = peer_culture_[i][axis];
    }
  }
  return written;
}

ArchipelagoNode::PersistedSchedule ArchipelagoNode::export_schedule() const {
  PersistedSchedule s{};
  s.tick_counter = tick_counter_;
  s.tx_seq = tx_seq_;
  s.mission_peer_cursor = static_cast<uint8_t>(mission_peer_cursor_ % MAX_PEERS);
  s.mission_toggle = 0u; // unused since 1.15: each peer keeps its own turn in the peer table
  return s;
}

void ArchipelagoNode::import_schedule(const PersistedSchedule& sched) {
  tick_counter_ = sched.tick_counter;
  tx_seq_ = sched.tx_seq != 0u ? sched.tx_seq : 1u;
  mission_peer_cursor_ = static_cast<uint32_t>(sched.mission_peer_cursor) % MAX_PEERS;
}

void ArchipelagoNode::import_peers(const PersistedPeer* entries, uint8_t count) {
  if (entries == nullptr || count == 0u) return;
  for (uint8_t i = 0; i < count; i++) {
    const PersistedPeer& src = entries[i];
    if ((src.flags & 0x01u) == 0u || src.board_id == 0u) continue;
    int32_t slot = find_peer_slot(src.board_id);
    if (slot < 0) {
      for (uint32_t j = 0; j < MAX_PEERS; j++) {
        if (peer_active_[j] == 0u) {
          slot = static_cast<int32_t>(j);
          break;
        }
      }
    }
    if (slot < 0) break;
    const uint32_t uslot = static_cast<uint32_t>(slot);
    peer_active_[uslot] = 1u;
    peer_board_id_[uslot] = src.board_id;
    peer_world_age_hr_[uslot] = src.world_age_hr;
    peer_portal_region_[uslot] = src.portal_region;
    peer_remote_portal_slot_[uslot] = src.remote_portal_slot;
    peer_catch_up_done_[uslot] = (src.flags & 0x02u) != 0u ? 1u : 0u;
    peer_shrouded_[uslot] = (src.flags & 0x04u) != 0u ? 1u : 0u;
    peer_landings_[uslot] = static_cast<uint8_t>((src.flags >> 3) & 0x07u);
    peer_expedition_next_[uslot] = (src.flags & 0x40u) != 0u ? 1u : 0u;
    peer_familiarity_[uslot] = src.familiarity;
    peer_last_known_tech_[uslot] = src.last_known_tech;
    peer_last_known_active_factions_[uslot] = src.last_known_factions;
    for (int axis = 0; axis < 4; axis++) {
      peer_culture_[uslot][axis] = src.culture[axis];
    }
    if (src.portal_region < REGION_COUNT) {
      engine_.state.regions[src.portal_region].portal_peer_idx = static_cast<uint8_t>(uslot);
    }
  }
}

void ArchipelagoNode::apply_reverse_engineering(uint8_t defender_faction,
                                                uint8_t foreign_tech,
                                                uint32_t slot,
                                                uint8_t region_id) {
  if (defender_faction >= FACTION_COUNT) return;
  WorldState& state = engine_.state;
  const int32_t local_tech = state.factions[defender_faction].tech_level;
  const int32_t delta = static_cast<int32_t>(foreign_tech) - local_tech;
  if (delta <= 0) return;

  const int32_t scale = engine_.config.asymmetric_scaling.reverse_engineering_quad_scale;
  const int32_t gain = clamp_int(1 + ((delta * delta) >> scale), 1, delta);
  const uint8_t next_tech = sat_add_u8(local_tech, gain);
  state.factions[defender_faction].tech_level = next_tech;
  stats.reverse_engineered_count++;

  emit_milestone_event(state,
                       engine_.events,
                       engine_.last_faction_event_,
                       EventType::TECH_REVERSE_ENGINEERED,
                       9,
                       CauseTag::FOREIGN_CONTACT,
                       defender_faction,
                       static_cast<uint8_t>(0xF0u | (slot & 0x0Fu)),
                       region_id,
                       static_cast<int16_t>(gain),
                       static_cast<int16_t>(next_tech));
}

void ArchipelagoNode::handle_mission(uint32_t slot, uint8_t msg_type) {
  WorldState& state = engine_.state;
  const BalanceConfig::AsymmetricScaling& asym = engine_.config.asymmetric_scaling;

  const uint8_t src_faction_id = rx_pkt_.payload[0];
  const uint8_t foreign_tech = rx_pkt_.payload[1];
  const uint16_t regiment_strength = read_u16_le(&rx_pkt_.payload[2]);
  const uint16_t gold_cargo = read_u16_le(&rx_pkt_.payload[9]);
  const uint8_t origin_portal_slot = rx_pkt_.payload[12];

  const uint8_t portal_reg = find_or_pair_portal_region(slot);
  const int32_t strength = contact_strength(peer_familiarity_[slot]);
  peer_familiarity_[slot] = sat_add_u8(peer_familiarity_[slot], FAMILIARITY_PER_VISIT);
  uint8_t defender_faction = state.regions[portal_reg].owner_id;
  uint8_t engage_region = portal_reg;

  if (defender_faction >= FACTION_COUNT) {
    defender_faction = find_local_portal_owner(portal_reg);
    if (defender_faction < FACTION_COUNT) {
      const uint8_t cap = state.factions[defender_faction].capital_region;
      if (cap < REGION_COUNT) engage_region = cap;
    }
  }

  if (msg_type == ArchipelagoMsgType::TRADE_FLEET) {
    stats.trade_fleets_received++;
    if (defender_faction < FACTION_COUNT) {
      const int32_t gain_gold = clamp_int(gold_cargo >> 1, 15, 120);
      state.factions[defender_faction].treasury =
          sat_add_u16(state.factions[defender_faction].treasury, gain_gold);
      state.regions[engage_region].prosperity =
          sat_add_u16(state.regions[engage_region].prosperity, 120);
      apply_reverse_engineering(defender_faction, foreign_tech, slot, engage_region);
    }
  } else {
    stats.expeditions_received++;

    const int32_t capped_regiment =
        regiment_strength > BEACHHEAD_REGIMENT_CAP ? BEACHHEAD_REGIMENT_CAP : regiment_strength;
    int32_t effective_force = (capped_regiment * (100 - asym.ocean_attrition_pct)) / 100;

    const uint8_t def_biome = state.regions[engage_region].biome_flags;
    const bool is_mountain = (def_biome & RegionBiomeFlags::MTN) != 0u;
    const bool is_forest = (def_biome & RegionBiomeFlags::BIOME_MASK) == 1u;
    const int32_t terrain_guerrilla = (is_mountain ? 35 : 0) + (is_forest ? 20 : 0);

    if (terrain_guerrilla > 0) {
      effective_force = effective_force > 20 ? effective_force - 20 : 10;
    }

    const uint8_t def_gar = state.regions[engage_region].garrison;
    const uint8_t def_fort = state.regions[engage_region].fortification;
    const int32_t home_bonus =
        (defender_faction < FACTION_COUNT &&
         state.regions[engage_region].core_owner_id == defender_faction)
            ? asym.home_turf_damage_bonus_pct
            : 0;
    const int32_t def_strength =
        ((def_gar + def_fort + terrain_guerrilla) * (100 + home_bonus)) / 100;

    const int32_t gar_dmg = clamp_int((clamp_int(effective_force >> 4, 4, 20) * strength) >> 8, 1, 20);
    const uint8_t next_gar = sat_sub_u8(def_gar, gar_dmg);
    state.regions[engage_region].garrison = next_gar < 10u ? 10u : next_gar;

    if (effective_force > def_strength && defender_faction < FACTION_COUNT) {
      const uint16_t treas = state.factions[defender_faction].treasury;
      const int32_t loot = clamp_int(treas >> 4, 0, treas > 20u ? static_cast<int32_t>(treas) - 20 : 0);
      state.factions[defender_faction].treasury = sat_sub_u16(treas, loot);
      state.regions[engage_region].prosperity =
          sat_sub_u16(state.regions[engage_region].prosperity, 60);
    } else if (defender_faction < FACTION_COUNT) {
      state.factions[defender_faction].renown =
          sat_add_u16(state.factions[defender_faction].renown, 12);
      state.factions[defender_faction].era_score =
          sat_add_i16(state.factions[defender_faction].era_score, 6);
    }

    emit_milestone_event(state,
                         engine_.events,
                         engine_.last_faction_event_,
                         EventType::FOREIGN_EXPEDITION,
                         8,
                         CauseTag::FOREIGN_CONTACT,
                         static_cast<uint8_t>(0xF0u | (slot & 0x0Fu)),
                         defender_faction < FACTION_COUNT ? defender_faction : FACTION_NONE,
                         engage_region,
                         static_cast<int16_t>(effective_force),
                         static_cast<int16_t>(def_strength));

    if (defender_faction < FACTION_COUNT) {
      apply_reverse_engineering(defender_faction, foreign_tech, slot, engage_region);
    }
  }

  send_culture_plague_return(slot, src_faction_id, origin_portal_slot, portal_reg, defender_faction);

  peer_landings_[slot]++;
  if (peer_landings_[slot] >= LANDINGS_PER_SHORE) {
    peer_landings_[slot] = 0u;
    rotate_portal_region(slot);
  }
}

void ArchipelagoNode::handle_culture_plague(uint32_t slot) {
  WorldState& state = engine_.state;
  stats.culture_plagues_received++;

  const uint8_t pathogen_strain = rx_pkt_.payload[1];
  const uint8_t origin_portal_slot = rx_pkt_.payload[6];
  const uint8_t meme_strength = rx_pkt_.payload[7];

  uint8_t portal_reg =
      origin_portal_slot < REGION_COUNT ? origin_portal_slot : find_or_pair_portal_region(slot);
  if ((state.regions[portal_reg].biome_flags & RegionBiomeFlags::COAST) == 0u) {
    portal_reg = find_or_pair_portal_region(slot);
  }

  const uint8_t owner = state.regions[portal_reg].owner_id;
  const uint16_t pop = state.regions[portal_reg].population;
  const uint8_t decadence = owner < FACTION_COUNT ? state.factions[owner].decadence : 40u;
  const int32_t strength = contact_strength(peer_familiarity_[slot]);
  peer_familiarity_[slot] = sat_add_u8(peer_familiarity_[slot], FAMILIARITY_PER_VISIT);

  const int32_t pop_scale = clamp_int(pop >> 9, 1, 20);
  const int32_t dec_scale = clamp_int(1 + (decadence >> 5), 1, 9);
  const int32_t plague_delta =
      clamp_int((clamp_int((pathogen_strain * (pop_scale + dec_scale)) >> 5, 25, 130) * strength) >> 8, 3, 130);
  const uint8_t old_plague = state.regions[portal_reg].plague_load;
  const uint8_t new_plague = sat_add_u8(old_plague, plague_delta);
  state.regions[portal_reg].plague_load = new_plague;

  if (new_plague >= 60u && (old_plague < 60u || plague_delta >= 40)) {
    engine_.plague_peak_emitted_[portal_reg] = 1u;
    emit_milestone_event(state,
                         engine_.events,
                         engine_.last_faction_event_,
                         EventType::PLAGUE_OUTBREAK,
                         10,
                         CauseTag::FOREIGN_CONTACT,
                         owner < FACTION_COUNT ? owner : FACTION_NONE,
                         static_cast<uint8_t>(0xF0u | (slot & 0x0Fu)),
                         portal_reg,
                         static_cast<int16_t>(new_plague),
                         static_cast<int16_t>(pop));
  }

  // A schism only when the faith actually changes (tasks.md 1.13), not on every ship.
  bool faith_changed = false;
  for (int axis = 0; axis < 2; axis++) {
    const uint8_t exotic = rx_pkt_.payload[2 + axis] & 7u;
    if (state.regions[portal_reg].culture[axis] != exotic) faith_changed = true;
    state.regions[portal_reg].culture[axis] = exotic;
  }

  const int32_t unrest_delta =
      clamp_int((clamp_int(14 + (decadence >> 3) + (meme_strength >> 4), 14, 60) * strength) >> 8, 2, 60);
  const uint8_t new_unrest = sat_add_u8(state.regions[portal_reg].unrest, unrest_delta);
  state.regions[portal_reg].unrest = new_unrest;

  if (owner < FACTION_COUNT) {
    int32_t cultural_dist = 0;
    for (int axis = 0; axis < 4; axis++) {
      const int32_t d = static_cast<int32_t>(state.regions[portal_reg].culture[axis]) -
                        static_cast<int32_t>(state.factions[owner].culture[axis]);
      cultural_dist += d < 0 ? -d : d;
    }
    if (faith_changed && (new_unrest >= 55u || cultural_dist >= 6)) {
      // From a stranger it's news; from an old neighbour, a line in the annals.
      emit_milestone_event(state,
                           engine_.events,
                           engine_.last_faction_event_,
                           EventType::RELIGIOUS_SCHISM,
                           strength >= FAMILIAR_STRENGTH ? 9 : 7,
                           CauseTag::FOREIGN_CONTACT,
                           owner,
                           static_cast<uint8_t>(0xF0u | (slot & 0x0Fu)),
                           portal_reg,
                           static_cast<int16_t>(new_unrest),
                           static_cast<int16_t>(cultural_dist));
    }
  }
}

void ArchipelagoNode::on_tick() {
  drain_inbox();
  tick_counter_++;

  const uint32_t storm_threshold =
      beacon_interval * static_cast<uint32_t>(engine_.config.asymmetric_scaling.missed_beacons_for_storm);

  for (uint32_t slot = 0; slot < MAX_PEERS; slot++) {
    if (peer_active_[slot] == 0u) continue;
    peer_ticks_since_rx_[slot]++;
    if ((tick_counter_ % FAMILIARITY_DECAY_TICKS) == 0u && peer_familiarity_[slot] > 0u) {
      peer_familiarity_[slot]--;
    }
    if (peer_shrouded_[slot] == 0u && peer_ticks_since_rx_[slot] >= storm_threshold) {
      peer_shrouded_[slot] = 1u;
      stats.storms_triggered++;
      emit_milestone_event(engine_.state,
                           engine_.events,
                           engine_.last_faction_event_,
                           EventType::SEA_LANE_STORM,
                           8,
                           CauseTag::FOREIGN_CONTACT,
                           FACTION_NONE,
                           static_cast<uint8_t>(0xF0u | (slot & 0x0Fu)),
                           peer_portal_region_[slot],
                           static_cast<int16_t>(peer_ticks_since_rx_[slot]),
                           static_cast<int16_t>(storm_threshold));
    }
  }

  if (is_catching_up) {
    return;
  }

  if (tick_counter_ == 1u || (tick_counter_ % beacon_interval) == 0u) {
    send_beacon();
  }

  if (ports_open && (tick_counter_ % mission_interval) == 0u) {
    for (uint32_t attempt = 0; attempt < MAX_PEERS; attempt++) {
      const uint32_t slot = (mission_peer_cursor_ + attempt) % MAX_PEERS;
      if (peer_active_[slot] != 0u && peer_shrouded_[slot] == 0u) {
        mission_peer_cursor_ = (slot + 1u) % MAX_PEERS;
        send_mission_to_peer(slot);
        break;
      }
    }
  }
}

} // namespace sim_core
