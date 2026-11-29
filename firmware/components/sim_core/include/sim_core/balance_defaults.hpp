#pragma once

#include <cstdint>

namespace sim_core {

struct BalanceConfig {
  struct Meta {
    int32_t schema_version;
    int32_t default_tick_seconds;
    int32_t ticks_per_day;
    int32_t num_regions;
    int32_t max_factions;
  } meta;

  struct Ai {
    int32_t decision_pulse_ticks;
    int32_t softmax_temp_min;
    int32_t softmax_temp_base;
    int32_t softmax_temp_max;
    int32_t bandit_ewma_alpha_q8;
    int32_t action_cooldown_base;
  } ai;

  struct AntiStagnation {
    int32_t politics_pulse_ticks;
    int32_t era_pulse_ticks;
    int32_t season_duration_ticks;
    int32_t governing_cap_base;
    int32_t excess_region_loyalty_penalty;
    int32_t hegemon_region_share_pct;
    int32_t hegemon_ae_threshold;
    int32_t hegemon_initial_lives;
    int32_t partition_min_regions;
    int32_t partition_max_legitimacy;
    int32_t decadence_max_econ_penalty_pct;
    int32_t decadence_max_combat_penalty_pct;
    int32_t war_boredom_ticks;
    int32_t peace_boredom_ticks;
    int32_t post_war_truce_ticks;
    int32_t razed_resettlement_lockout_ticks;
    int32_t recent_uprising_cooldown_ticks;
    int32_t phoenix_min_factions;
    int32_t axelrod_mutation_permille;
  } anti_stagnation;

  struct AsymmetricScaling {
    int32_t home_turf_damage_bonus_pct;
    int32_t reverse_engineering_quad_scale;
    int32_t ocean_attrition_pct;
    int32_t missed_beacons_for_storm;
  } asymmetric_scaling;
};

inline constexpr BalanceConfig default_balance_config() {
  BalanceConfig cfg{};
  cfg.meta = {1, 30, 2880, 48, 16};
  cfg.ai = {4, 15, 20, 30, 51, 4};
  cfg.anti_stagnation = {
      12,  // politics_pulse_ticks
      120, // era_pulse_ticks
      400, // season_duration_ticks
      8,   // governing_cap_base
      18,  // excess_region_loyalty_penalty
      38,  // hegemon_region_share_pct
      55,  // hegemon_ae_threshold
      3,   // hegemon_initial_lives
      10,  // partition_min_regions
      165, // partition_max_legitimacy
      66,  // decadence_max_econ_penalty_pct
      25,  // decadence_max_combat_penalty_pct
      1440, // war_boredom_ticks
      360, // peace_boredom_ticks
      120, // post_war_truce_ticks
      25,  // razed_resettlement_lockout_ticks
      240, // recent_uprising_cooldown_ticks
      3,   // phoenix_min_factions
      12   // axelrod_mutation_permille
  };
  cfg.asymmetric_scaling = {10, 4, 25, 3};
  return cfg;
}

} // namespace sim_core
