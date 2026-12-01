#pragma once

#include <cstddef>
#include <cstdint>

#include "sim_core/constants.hpp"
#include "sim_core/schemas.hpp"

namespace sim_core {

class SimEngine;

class ArchipelagoNode {
 public:
  using TxFn = bool (*)(const uint8_t* data, size_t len, void* ctx);

  static constexpr uint32_t MAX_PEERS = 20;
  static constexpr uint32_t INBOX_CAPACITY = 64;
  static constexpr uint32_t SEQ_RING_SIZE = 8;

  struct Stats {
    uint32_t tx_packets = 0;
    uint32_t rx_packets = 0;
    uint32_t rx_invalid = 0;
    uint32_t rx_duplicates = 0;
    uint32_t beacons_sent = 0;
    uint32_t beacons_received = 0;
    uint32_t catch_up_count = 0;
    uint32_t catch_up_ticks_applied = 0;
    uint32_t missions_sent = 0;
    uint32_t trade_fleets_sent = 0;
    uint32_t expeditions_sent = 0;
    uint32_t culture_plagues_sent = 0;
    uint32_t trade_fleets_received = 0;
    uint32_t expeditions_received = 0;
    uint32_t culture_plagues_received = 0;
    uint32_t storms_triggered = 0;
    uint32_t reverse_engineered_count = 0;
  };

  explicit ArchipelagoNode(SimEngine& engine,
                           TxFn tx_fn = nullptr,
                           void* tx_ctx = nullptr,
                           uint32_t beacon_interval = 24,
                           uint32_t mission_interval = 36,
                           bool allow_catch_up = true,
                           uint32_t max_catch_up_ticks = 20000);

  void set_tx_callback(TxFn tx_fn, void* tx_ctx);

  bool send_beacon();
  bool receive_packet(const uint8_t* bytes, size_t len);
  void drain_inbox();
  void on_tick();
  uint32_t step_catch_up_chunk(uint32_t max_ticks);

  struct __attribute__((packed)) PersistedPeer {
    uint32_t board_id;
    uint16_t world_age_hr;
    uint8_t portal_region;
    uint8_t remote_portal_slot;
    uint8_t flags; // bit0:active, bit1:catch_up_done, bit2:shrouded, bits3-5: landings on this shore (1.13),
                   // bit6: the next mission to this peer is an expedition (1.15), bit7: 0
    uint8_t last_known_tech;
    uint8_t last_known_factions;
    uint8_t culture[4];
    uint8_t familiarity; // tasks.md 1.13 (was reserved)
  };
  static_assert(sizeof(PersistedPeer) == 16, "PersistedPeer must be 16 bytes");

  uint8_t export_peers(PersistedPeer* out, uint8_t max_entries) const;
  void import_peers(const PersistedPeer* entries, uint8_t count);

  // Beacon/mission schedule counters. Persisted with the peer table so a
  // post-power-cut tape replay re-times beacons and fleets exactly as live.
  struct __attribute__((packed)) PersistedSchedule {
    uint32_t tick_counter;
    uint16_t tx_seq;
    uint8_t mission_peer_cursor;
    uint8_t mission_toggle; // unused since 1.15 (written 0); the turn is per peer, in PersistedPeer.flags
  };
  static_assert(sizeof(PersistedSchedule) == 8, "PersistedSchedule must be 8 bytes");

  PersistedSchedule export_schedule() const;
  void import_schedule(const PersistedSchedule& sched);

  bool deferred_catch_up = false;
  uint32_t pending_catch_up_ticks() const { return pending_catch_up_ticks_; }

  bool is_catching_up = false;
  bool ports_open = true;
  uint32_t beacon_interval = 24;
  uint32_t mission_interval = 36;
  bool allow_catch_up = true;
  uint32_t max_catch_up_ticks = 20000;
  Stats stats{};

 private:
  uint32_t pending_catch_up_ticks_ = 0;
  uint32_t pending_catch_up_slot_ = 0;
  uint16_t next_seq();
  int32_t find_peer_slot(uint32_t board_id) const;
  bool is_duplicate_seq(uint32_t slot, uint16_t seq_num) const;
  void record_seq(uint32_t slot, uint16_t seq_num);
  uint8_t find_or_pair_portal_region(uint32_t slot);
  void rotate_portal_region(uint32_t slot);
  uint8_t find_local_portal_owner(uint8_t portal_reg) const;
  bool transmit_packet(uint8_t msg_type, uint32_t dst_board_id, uint8_t portal_slot, uint8_t payload_len);
  bool send_mission_to_peer(uint32_t slot, int32_t force_type = -1);
  bool send_culture_plague_return(uint32_t slot,
                                  uint8_t origin_faction_id,
                                  uint8_t origin_portal_slot,
                                  uint8_t local_portal_reg,
                                  uint8_t defender_faction);
  void process_rx_packet(size_t raw_len);
  void handle_beacon(uint32_t src_board_id, uint16_t seq_num, int32_t existing_slot);
  void apply_reverse_engineering(uint8_t defender_faction,
                                 uint8_t foreign_tech,
                                 uint32_t slot,
                                 uint8_t region_id);
  void handle_mission(uint32_t slot, uint8_t msg_type);
  void handle_culture_plague(uint32_t slot);
  void clear_peer_shroud(uint32_t slot);

  SimEngine& engine_;
  TxFn tx_fn_ = nullptr;
  void* tx_ctx_ = nullptr;

  uint16_t tx_seq_ = 1;
  uint32_t tick_counter_ = 0;
  uint32_t mission_peer_cursor_ = 0;

  ArchipelagoPacket tx_pkt_{};
  ArchipelagoPacket rx_pkt_{};

  uint8_t inbox_buffers_[INBOX_CAPACITY][ARCHIPELAGO_PACKET_MAX_SIZE]{};
  uint8_t inbox_lengths_[INBOX_CAPACITY]{};
  uint32_t inbox_head_ = 0;
  uint32_t inbox_tail_ = 0;
  uint32_t inbox_count_ = 0;

  uint8_t peer_active_[MAX_PEERS]{};
  uint32_t peer_board_id_[MAX_PEERS]{};
  uint16_t peer_seq_ring_[MAX_PEERS][SEQ_RING_SIZE]{};
  uint8_t peer_seq_ring_head_[MAX_PEERS]{};
  uint8_t peer_seq_ring_count_[MAX_PEERS]{};
  uint16_t peer_world_age_hr_[MAX_PEERS]{};
  uint8_t peer_portal_region_[MAX_PEERS]{};
  uint8_t peer_remote_portal_slot_[MAX_PEERS]{};
  uint32_t peer_ticks_since_rx_[MAX_PEERS]{};
  uint8_t peer_shrouded_[MAX_PEERS]{};
  uint8_t peer_last_known_tech_[MAX_PEERS]{};
  uint8_t peer_last_known_active_factions_[MAX_PEERS]{};
  uint8_t peer_last_known_max_plague_[MAX_PEERS]{};
  uint8_t peer_culture_[MAX_PEERS][4]{};
  uint8_t peer_catch_up_done_[MAX_PEERS]{};
  uint8_t peer_familiarity_[MAX_PEERS]{};
  uint8_t peer_landings_[MAX_PEERS]{};
  uint8_t peer_expedition_next_[MAX_PEERS]{};
};

} // namespace sim_core
