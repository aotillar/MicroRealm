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
  } ai;

  struct AntiStagnation {
    int32_t politics_pulse_ticks;
    int32_t era_pulse_ticks;
    int32_t hegemon_region_share_pct;
    int32_t hegemon_ae_threshold;
    int32_t partition_min_regions;
    int32_t partition_max_legitimacy;
    int32_t decadence_max_econ_penalty_pct;
    int32_t decadence_max_combat_penalty_pct;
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
  cfg.ai = {4, 15, 20, 30, 51};
  cfg.anti_stagnation = {
      12,  // politics_pulse_ticks
      120, // era_pulse_ticks
      38,  // hegemon_region_share_pct
      55,  // hegemon_ae_threshold
      10,  // partition_min_regions
      165, // partition_max_legitimacy
      66,  // decadence_max_econ_penalty_pct
      25,  // decadence_max_combat_penalty_pct
      3,   // phoenix_min_factions
      12   // axelrod_mutation_permille
  };
  cfg.asymmetric_scaling = {10, 4, 25, 3};
  return cfg;
}

} // namespace sim_core
