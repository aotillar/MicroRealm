#pragma once

#include <cstdint>

#include "sim_core/balance_defaults.hpp"
#include "sim_core/constants.hpp"
#include "sim_core/events.hpp"
#include "sim_core/prng.hpp"
#include "sim_core/schemas.hpp"

namespace sim_core {

class ArchipelagoNode;

class SimEngine {
 public:
  explicit SimEngine(const BalanceConfig& cfg = default_balance_config());

  void attach_archipelago(ArchipelagoNode* node);
  void detach_archipelago();

  void init(uint32_t seed, uint32_t board_id = 0x54430001u);
  void load_state(const WorldState& src);
  void sync_from_state();

  void step();
  void mix_entropy(uint32_t word_u32);
  void set_external_temp_delta(int32_t delta_c);
  // A wake after power loss: long_night_count = max(current, count) and a
  // LONG_NIGHT event. Used live at boot (count = current + 1) and again for
  // every LONG_NIGHT event on the tape during replay, so it is idempotent.
  void apply_long_night(uint8_t count, int16_t reset_reason);
  int32_t find_landmark_at(uint8_t region_id) const;
  bool try_found_landmark(uint8_t region_id, uint8_t kind, uint8_t founder_id);
  void on_landmark_transfer(uint8_t region_id, uint8_t new_owner, uint8_t prev_owner);
  uint32_t run_ticks(uint32_t n);

  uint32_t compute_crc32() const;
  uint32_t update_crc32();
  bool verify_crc32() const;

  BalanceConfig config;
  WorldState state{};
  HistEventPool events{};
  Xoshiro128PP prng{1u};

  // Preallocated scratch buffers (zero heap allocations during step())
  int32_t ai_scores_[6]{};
  uint8_t ai_causes_[6]{};
  uint8_t ai_peer_border_[FACTION_COUNT]{};
  uint8_t ai_peer_target_region_[FACTION_COUNT]{};
  uint16_t last_faction_event_[FACTION_COUNT]{};

  uint8_t faction_region_counts_[FACTION_COUNT]{};
  uint32_t faction_pop_totals_[FACTION_COUNT]{};
  uint32_t faction_prosp_totals_[FACTION_COUNT]{};
  uint16_t faction_fort_totals_[FACTION_COUNT]{};
  uint8_t faction_at_war_[FACTION_COUNT]{};
  uint8_t faction_war_count_[FACTION_COUNT]{};

  int16_t plague_deltas_[REGION_COUNT]{};
  uint8_t plague_peak_emitted_[REGION_COUNT]{};
  uint8_t border_pairs_[FACTION_COUNT * FACTION_COUNT]{};
  uint8_t candidate_regions_[REGION_COUNT]{};
  uint8_t siege_acted_[FACTION_COUNT]{};

  uint32_t global_peace_ticks_ = 0u;
  ArchipelagoNode* archipelago_ = nullptr;

 private:
  uint8_t recompute_region_counts();
  uint8_t find_free_faction_slot() const;
  void clear_all_diplomacy_for(uint8_t f);
  void declare_war_pair(uint8_t a, uint8_t b);
  void spawn_new_faction_at(uint8_t slot, uint8_t region_id, uint8_t parent_faction, int32_t tech_base);
  uint8_t relocate_capital(uint8_t f);

  void step_economy_and_plague(uint32_t tick);
  void step_faction_economy_and_clocks(uint32_t tick);
  void step_war_sieges();
  void step_politics_pulse();
  void step_era_pulse();
};

} // namespace sim_core
