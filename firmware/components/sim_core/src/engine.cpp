#include "sim_core/engine.hpp"

#include <cstring>

#include "sim_core/ai.hpp"
#include "sim_core/archipelago.hpp"
#include "sim_core/math.hpp"
#include "sim_core/worldgen.hpp"

namespace sim_core {

// War exhaustion a realm gains for each province it loses (tasks.md 1.14; engine.js mirrors it).
inline constexpr uint8_t LOST_PROVINCE_EXHAUSTION = 16;

SimEngine::SimEngine(const BalanceConfig& cfg) : config(cfg) {}

void SimEngine::attach_archipelago(ArchipelagoNode* node) {
  archipelago_ = node;
}

void SimEngine::detach_archipelago() {
  archipelago_ = nullptr;
}

void SimEngine::init(uint32_t seed, uint32_t board_id) {
  events.reset();
  std::memset(last_faction_event_, 0, sizeof(last_faction_event_));
  std::memset(plague_peak_emitted_, 0, sizeof(plague_peak_emitted_));
  global_peace_ticks_ = 0u;
  generate_world(state, prng, config, seed, board_id);
}

void SimEngine::load_state(const WorldState& src) {
  if (&src != &state) {
    std::memcpy(&state, &src, sizeof(WorldState));
  }
  sync_from_state();
}

void SimEngine::sync_from_state() {
  prng.load_from_world_state(state);
  std::memset(plague_peak_emitted_, 0, sizeof(plague_peak_emitted_));
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if (state.regions[r].plague_load >= 75u) {
      plague_peak_emitted_[r] = 1u;
    }
  }
  bool any_war = false;
  uint32_t min_peace = 0xFFFFu;
  for (uint32_t a = 0; a < FACTION_COUNT; a++) {
    if ((state.factions[a].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    const uint32_t pt = state.factions[a].peace_ticks;
    if (pt < min_peace) min_peace = pt;
    for (uint32_t b = a + 1u; b < FACTION_COUNT; b++) {
      if ((state.factions[b].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
      if ((state.factions[a].diplomacy[b].truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u) {
        any_war = true;
      }
    }
  }
  global_peace_ticks_ = any_war ? 0u : (min_peace == 0xFFFFu ? 0u : min_peace);
}

uint32_t SimEngine::compute_crc32() const {
  return crc32_with_zero_range(
      reinterpret_cast<const uint8_t*>(&state), sizeof(WorldState), 40u, 4u);
}

uint32_t SimEngine::update_crc32() {
  const uint32_t c = compute_crc32();
  state.header.crc32 = c;
  return c;
}

bool SimEngine::verify_crc32() const {
  return state.header.crc32 == compute_crc32();
}

uint8_t SimEngine::recompute_region_counts() {
  std::memset(faction_region_counts_, 0, sizeof(faction_region_counts_));
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t owner = state.regions[r].owner_id;
    if (owner < FACTION_COUNT) {
      faction_region_counts_[owner]++;
    }
  }
  uint8_t active = 0u;
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
      state.factions[f].num_regions = faction_region_counts_[f];
      if (faction_region_counts_[f] > 0u) {
        active++;
      }
    } else {
      state.factions[f].num_regions = 0u;
    }
  }
  state.header.active_factions = active;
  return active;
}

uint8_t SimEngine::find_free_faction_slot() const {
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) == 0u) {
      return static_cast<uint8_t>(f);
    }
  }
  return FACTION_NONE;
}

void SimEngine::clear_all_diplomacy_for(uint8_t f) {
  for (uint32_t p = 0; p < FACTION_COUNT; p++) {
    state.factions[f].diplomacy[p] = DiplomacySlot{0, 0, 0, 0};
    state.factions[p].diplomacy[f] = DiplomacySlot{0, 0, 0, 0};
  }
}

void SimEngine::declare_war_pair(uint8_t a, uint8_t b) {
  const uint8_t tf_a = state.factions[a].diplomacy[b].truce_flags;
  const uint8_t tf_b = state.factions[b].diplomacy[a].truce_flags;
  state.factions[a].diplomacy[b].truce_flags = static_cast<uint8_t>(
      (tf_a & ~(DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::TRUCE_MASK)) |
      DiplomacyTruceFlags::AT_WAR);
  state.factions[b].diplomacy[a].truce_flags = static_cast<uint8_t>(
      (tf_b & ~(DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::TRUCE_MASK)) |
      DiplomacyTruceFlags::AT_WAR);
  state.factions[a].peace_ticks = 0u;
  state.factions[b].peace_ticks = 0u;
}

void SimEngine::set_external_temp_delta(int32_t delta_c) {
  state.header.reserved[16] = static_cast<uint8_t>(static_cast<int8_t>(clamp_int(delta_c, -40, 40)));
}

int32_t SimEngine::find_landmark_at(uint8_t region_id) const {
  if (region_id >= REGION_COUNT) return -1;
  for (uint32_t slot = 0u; slot < 4u; slot++) {
    const uint8_t lm_reg = state.header.reserved[slot * 4u + 0u];
    const uint8_t lm_kind = state.header.reserved[slot * 4u + 1u];
    if (lm_kind != 0u && lm_reg == region_id) {
      return static_cast<int32_t>(slot);
    }
  }
  return -1;
}

bool SimEngine::try_found_landmark(uint8_t region_id, uint8_t kind, uint8_t founder_id) {
  if (region_id >= REGION_COUNT || kind == LandmarkKind::NONE) return false;
  if (find_landmark_at(region_id) >= 0) return false;
  for (uint32_t slot = 0u; slot < 4u; slot++) {
    const uint8_t cur_reg = state.header.reserved[slot * 4u + 0u];
    const uint8_t cur_kind = state.header.reserved[slot * 4u + 1u];
    if (cur_kind == 0u || cur_reg >= REGION_COUNT) {
      state.header.reserved[slot * 4u + 0u] = region_id;
      state.header.reserved[slot * 4u + 1u] = kind;
      state.header.reserved[slot * 4u + 2u] = founder_id;
      state.header.reserved[slot * 4u + 3u] = 0u;
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::LANDMARK_FOUNDED,
                           12,
                           CauseTag::NONE,
                           founder_id,
                           FACTION_NONE,
                           region_id,
                           static_cast<int16_t>(kind),
                           static_cast<int16_t>(slot));
      return true;
    }
  }
  return false;
}

void SimEngine::on_landmark_transfer(uint8_t region_id, uint8_t new_owner, uint8_t prev_owner) {
  const int32_t slot = find_landmark_at(region_id);
  if (slot < 0) return;
  const uint32_t uslot = static_cast<uint32_t>(slot);
  const uint8_t kind = state.header.reserved[uslot * 4u + 1u];
  const uint8_t prev_streak = state.header.reserved[uslot * 4u + 3u];
  state.header.reserved[uslot * 4u + 3u] = 0u;
  emit_milestone_event(state,
                       events,
                       last_faction_event_,
                       EventType::LANDMARK_CHANGED_HANDS,
                       11,
                       CauseTag::RECENT_WIN_BIAS,
                       new_owner,
                       prev_owner,
                       region_id,
                       static_cast<int16_t>(kind),
                       static_cast<int16_t>(prev_streak));
}

void SimEngine::spawn_new_faction_at(uint8_t slot,
                                     uint8_t region_id,
                                     uint8_t parent_faction,
                                     int32_t tech_base) {
  const BalanceConfig::AntiStagnation& anti = config.anti_stagnation;

  clear_all_diplomacy_for(slot);
  Region& reg = state.regions[region_id];
  reg.owner_id = slot;
  reg.core_owner_id = slot;
  reg.garrison = sat_add_u8(reg.garrison, 25);
  reg.fortification = sat_add_u8(reg.fortification, 10);
  reg.unrest = 0u;
  reg.separatism = 0u;
  reg.climate_mod = 0u;

  Faction& fac = state.factions[slot];
  fac.alive_flags = FactionAliveFlags::ALIVE;
  fac.capital_region = region_id;
  fac.treasury = 380u;
  fac.manpower = 650u;
  fac.renown = 25u;
  fac.peace_ticks = 0u;
  fac.war_ticks = 0u;
  fac.name_seed = static_cast<uint16_t>(prng.next_u32() & 0xFFFFu);
  fac.ruler_name_seed = static_cast<uint16_t>(prng.next_u32() & 0xFFFFu);
  fac.era_score = 0;
  fac.tech_level = clamp_u8(tech_base);
  fac.decadence = 0u;
  fac.war_exhaustion = 0u;
  fac.legitimacy = 185u;
  fac.ruler_age = static_cast<uint8_t>(prng.next_range(20, 34));
  fac.ruler_max_age = static_cast<uint8_t>(prng.next_range(58, 84));
  fac.hegemon_lives = static_cast<uint8_t>(anti.hegemon_initial_lives);
  fac.color_hue = static_cast<uint8_t>(prng.next_bounded(256u));
  fac.ideology = static_cast<uint8_t>(prng.next_bounded(8u));
  fac.dynasty_gen =
      parent_faction < FACTION_COUNT ? sat_add_u8(state.factions[parent_faction].dynasty_gen, 1) : 1u;
  fac.active_coalition_target = FACTION_NONE;
  fac.recent_uprising_cd = static_cast<uint8_t>(anti.recent_uprising_cooldown_ticks);

  for (int t = 0; t < 8; t++) {
    fac.traits[t] = static_cast<int8_t>(prng.next_range(-80, 80));
  }
  for (int a = 0; a < 6; a++) {
    fac.bandit_bias[a] = 0;
  }
  for (int cd = 0; cd < 8; cd++) {
    fac.action_cd[cd] = 0u;
  }
  for (int axis = 0; axis < 4; axis++) {
    fac.culture[axis] = reg.culture[axis];
  }
  for (uint32_t p = 0; p < FACTION_COUNT; p++) {
    if (p != slot && (state.factions[p].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
      const int8_t op = static_cast<int8_t>(prng.next_range(-15, 15));
      fac.diplomacy[p].opinion = op;
      state.factions[p].diplomacy[slot].opinion = op;
    }
  }
  last_faction_event_[slot] = 0u;
}

uint8_t SimEngine::relocate_capital(uint8_t f) {
  uint8_t best_r = REGION_UNOWNED;
  int32_t best_pop = -1;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if (state.regions[r].owner_id == f) {
      const int32_t pop = state.regions[r].population;
      if (pop > best_pop) {
        best_pop = pop;
        best_r = static_cast<uint8_t>(r);
      }
    }
  }
  state.factions[f].capital_region = best_r;
  // The court rallies at its new seat.
  if (best_r != REGION_UNOWNED && state.regions[best_r].garrison < 50u) {
    state.regions[best_r].garrison = 50u;
  }
  return best_r;
}

void SimEngine::step_economy_and_plague(uint32_t tick) {
  const uint8_t season = state.header.global_season;

  std::memset(faction_region_counts_, 0, sizeof(faction_region_counts_));
  std::memset(faction_pop_totals_, 0, sizeof(faction_pop_totals_));
  std::memset(faction_prosp_totals_, 0, sizeof(faction_prosp_totals_));
  std::memset(faction_fort_totals_, 0, sizeof(faction_fort_totals_));
  std::memset(plague_deltas_, 0, sizeof(plague_deltas_));

  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    Region& reg = state.regions[r];
    const uint8_t owner = reg.owner_id;
    const uint8_t bf = reg.biome_flags;
    const uint8_t biome = bf & RegionBiomeFlags::BIOME_MASK;
    const uint8_t res_type = reg.resource_type;
    uint16_t pop = reg.population;
    uint16_t prosp = reg.prosperity;
    uint8_t depl = reg.depletion;
    const uint8_t plague = reg.plague_load;

    int32_t biome_base_cap = 3600;
    if (biome == BiomeType::PLAINS) biome_base_cap = 5600;
    else if (biome == BiomeType::FOREST) biome_base_cap = 4200;
    else if (biome == BiomeType::HILLS) biome_base_cap = 3800;
    else if (biome == BiomeType::HIGHLANDS) biome_base_cap = 3200;
    else if (biome == BiomeType::SWAMP) biome_base_cap = 3300;
    else if (biome == BiomeType::DESERT) biome_base_cap = 2600;
    else if (biome == BiomeType::TUNDRA) biome_base_cap = 2400;

    if ((bf & RegionBiomeFlags::RIVER) != 0u) biome_base_cap += 900;
    if ((bf & RegionBiomeFlags::COAST) != 0u) biome_base_cap += 500;

    if (season == GlobalSeason::PLENTY) {
      biome_base_cap += 600;
    } else if (season == GlobalSeason::SUN_DROUGHT) {
      biome_base_cap += (biome == BiomeType::PLAINS || biome == BiomeType::DESERT) ? -800 : 450;
    } else if (season == GlobalSeason::ASH_PLAGUE) {
      biome_base_cap -= 500;
    } else if (season == GlobalSeason::ICE) {
      biome_base_cap += (biome == BiomeType::TUNDRA || biome == BiomeType::HIGHLANDS) ? -600 : 650;
    } else if (season == GlobalSeason::ZEAL) {
      biome_base_cap += 200;
    }

    const int32_t pop_cap =
        clamp_int(biome_base_cap + (prosp >> 1) - (static_cast<int32_t>(depl) << 3), 800, 32000);
    if (plague > 40u) {
      const int32_t p_loss = clamp_int((static_cast<int32_t>(pop) * plague) >> 12, 1, 80);
      pop = sat_sub_u16(pop, p_loss);
    } else if (pop < pop_cap) {
      const int32_t growth = clamp_int((pop_cap - pop) >> 7, 1, 20);
      pop = sat_add_u16(pop, growth);
    } else if (pop > pop_cap) {
      const int32_t shrink = clamp_int((pop - pop_cap) >> 6, 1, 20);
      pop = sat_sub_u16(pop, shrink);
    }
    if (owner < FACTION_COUNT && pop < 120u) {
      pop = 120u;
    } else if (pop < 50u) {
      pop = 50u;
    }
    reg.population = pop;

    int32_t prosp_target = 1500 + (pop >> 2) + ((bf & RegionBiomeFlags::RIVER) != 0u ? 600 : 0) +
                           ((bf & RegionBiomeFlags::COAST) != 0u ? 300 : 0) -
                           (static_cast<int32_t>(depl) << 3);
    if (res_type == ResourceType::GOLD || res_type == ResourceType::SPICE) {
      prosp_target += 600;
    } else if (res_type == ResourceType::GRAIN || res_type == ResourceType::FISH) {
      prosp_target += 350;
    }
    const int32_t prosp_cap = clamp_int(prosp_target, 600, 18000);
    int32_t delta_p = asr32(prosp_cap - static_cast<int32_t>(prosp), 6);
    if (delta_p == 0 && prosp < prosp_cap) delta_p = 1;
    prosp = clamp_u16(static_cast<int32_t>(prosp) + delta_p);
    if (prosp < 200u) prosp = 200u;
    reg.prosperity = prosp;

    if (owner < FACTION_COUNT) {
      if (prosp > 3000u && prng.next_bounded(24u) == 0u) {
        depl = sat_add_u8(depl, 2);
      } else if (prng.next_bounded(16u) == 0u) {
        depl = sat_sub_u8(depl, 1);
      }

      if (depl >= 220u) {
        depl = 60u;
        prosp = sat_sub_u16(prosp, prosp >> 2);
        reg.prosperity = prosp;
        emit_milestone_event(state,
                             events,
                             last_faction_event_,
                             EventType::RESOURCE_BUST,
                             6,
                             CauseTag::FAMINE_DESPERATION,
                             owner,
                             FACTION_NONE,
                             static_cast<uint8_t>(r),
                             220,
                             static_cast<int16_t>(prosp));
        const uint32_t boom_r = prng.next_bounded(REGION_COUNT);
        const uint8_t boom_owner = state.regions[boom_r].owner_id;
        state.regions[boom_r].depletion = 0u;
        const uint16_t boom_prosp = sat_add_u16(state.regions[boom_r].prosperity, 900);
        state.regions[boom_r].prosperity = boom_prosp;
        if (boom_owner < FACTION_COUNT) {
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::RESOURCE_BOOM,
                               6,
                               CauseTag::GOLD_GREED,
                               boom_owner,
                               FACTION_NONE,
                               static_cast<uint8_t>(boom_r),
                               900,
                               static_cast<int16_t>(boom_prosp));
        }
      } else if (depl < 40u && prng.next_bounded(8192u) == 0u) {
        prosp = sat_add_u16(prosp, 700);
        reg.prosperity = prosp;
        emit_milestone_event(state,
                             events,
                             last_faction_event_,
                             EventType::RESOURCE_BOOM,
                             5,
                             CauseTag::GOLD_GREED,
                             owner,
                             FACTION_NONE,
                             static_cast<uint8_t>(r),
                             700,
                             static_cast<int16_t>(prosp));
      }
      reg.depletion = depl;

      if ((tick & 3u) == 0u) {
        bool owner_at_war = false;
        for (uint32_t p = 0; p < FACTION_COUNT; p++) {
          if (p != owner && (state.factions[p].alive_flags & FactionAliveFlags::ALIVE) != 0u &&
              (state.factions[owner].diplomacy[p].truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u) {
            owner_at_war = true;
            break;
          }
        }
        if (!owner_at_war || (tick & 7u) == 0u) {
          const uint8_t fort = reg.fortification;
          const uint8_t gar_target = static_cast<uint8_t>(25u + (fort >> 1));
          const uint8_t gar = reg.garrison;
          if (gar < gar_target) {
            reg.garrison = sat_add_u8(gar, 1);
          }
        }
      }

      faction_region_counts_[owner]++;
      faction_pop_totals_[owner] += pop;
      faction_prosp_totals_[owner] += prosp;
      faction_fort_totals_[owner] += reg.fortification;
    } else {
      if (depl > 0u && prng.next_bounded(8u) == 0u) {
        reg.depletion = sat_sub_u8(depl, 1);
      }
    }

    if (plague > 0u) {
      plague_deltas_[r] -= static_cast<int16_t>(clamp_int((plague >> 4) + 2, 2, 18));
      if (plague >= 30u) {
        uint64_t m = reg.adj_mask;
        while (m != 0ULL) {
          const uint32_t n = static_cast<uint32_t>(__builtin_ctzll(m));
          m &= (m - 1ULL);
          if (n < REGION_COUNT && state.regions[n].plague_load < plague &&
              prng.next_bounded(8u) == 0u) {
            plague_deltas_[n] += static_cast<int16_t>(clamp_int(plague >> 3, 4, 24));
          }
        }
      }
    } else if (pop > 2800u) {
      const uint32_t outbreak_roll = season == GlobalSeason::ASH_PLAGUE ? 2400u : 10000u;
      if (prng.next_bounded(outbreak_roll) == 0u) {
        plague_deltas_[r] += static_cast<int16_t>(75u + prng.next_bounded(45u));
      }
    }
  }

  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t next_p =
        clamp_u8(static_cast<int32_t>(state.regions[r].plague_load) + plague_deltas_[r]);
    state.regions[r].plague_load = next_p;
    if (next_p < 20u) {
      plague_peak_emitted_[r] = 0u;
    } else if (next_p >= 75u && plague_peak_emitted_[r] == 0u) {
      plague_peak_emitted_[r] = 1u;
      const uint8_t owner = state.regions[r].owner_id;
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::PLAGUE_OUTBREAK,
                           7,
                           CauseTag::FAMINE_DESPERATION,
                           owner < FACTION_COUNT ? owner : FACTION_NONE,
                           FACTION_NONE,
                           static_cast<uint8_t>(r),
                           static_cast<int16_t>(next_p),
                           static_cast<int16_t>(state.regions[r].population));
    }
  }
}

void SimEngine::step_faction_economy_and_clocks(uint32_t tick) {
  const BalanceConfig::AntiStagnation& anti = config.anti_stagnation;

  std::memset(faction_at_war_, 0, sizeof(faction_at_war_));
  std::memset(faction_war_count_, 0, sizeof(faction_war_count_));

  bool any_war_active = false;
  for (uint32_t a = 0; a < FACTION_COUNT; a++) {
    if ((state.factions[a].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    for (uint32_t b = a + 1u; b < FACTION_COUNT; b++) {
      if ((state.factions[b].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
      if ((state.factions[a].diplomacy[b].truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u) {
        faction_at_war_[a] = 1u;
        faction_at_war_[b] = 1u;
        faction_war_count_[a]++;
        faction_war_count_[b]++;
        any_war_active = true;
      }
    }
  }

  global_peace_ticks_ = any_war_active ? 0u : global_peace_ticks_ + 1u;

  uint8_t active_factions = 0u;
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    Faction& fac = state.factions[f];
    const uint8_t alive_flags = fac.alive_flags;
    if ((alive_flags & FactionAliveFlags::ALIVE) == 0u) {
      fac.num_regions = 0u;
      continue;
    }

    const uint8_t num_reg = faction_region_counts_[f];
    fac.num_regions = num_reg;

    if (num_reg == 0u) {
      const uint8_t cap = fac.capital_region;
      const uint16_t renown = fac.renown;
      const uint8_t d_gen = fac.dynasty_gen;
      fac.alive_flags = 0u;
      clear_all_diplomacy_for(static_cast<uint8_t>(f));
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::DYNASTY_EXTINCT,
                           13,
                           CauseTag::NONE,
                           static_cast<uint8_t>(f),
                           FACTION_NONE,
                           cap,
                           static_cast<int16_t>(renown),
                           static_cast<int16_t>(d_gen));
      continue;
    }

    active_factions++;
    const uint8_t decadence = fac.decadence;
    const int32_t econ_penalty_pct = (decadence * anti.decadence_max_econ_penalty_pct) / 255;
    const int32_t gov_cap =
        anti.governing_cap_base +
        clamp_int(asr32(static_cast<int32_t>(fac.traits[TraitIndex::RATIONALITY]) + 80, 5), 0, 5);
    const int32_t over_ext = num_reg > gov_cap ? num_reg - gov_cap : 0;

    int32_t tax_eff_pct = clamp_int(100 - econ_penalty_pct - over_ext * 4, 20, 115);
    if ((alive_flags & FactionAliveFlags::GOLDEN_AGE) != 0u) tax_eff_pct += 20;
    if ((alive_flags & FactionAliveFlags::DARK_AGE) != 0u) tax_eff_pct -= 15;

    const int32_t raw_income = static_cast<int32_t>(faction_prosp_totals_[f] >> 7) +
                               static_cast<int32_t>(faction_pop_totals_[f] >> 10) +
                               static_cast<int32_t>(num_reg) * 5;
    const int32_t income = (raw_income * tax_eff_pct) / 100;

    const uint16_t treasury = fac.treasury;
    const uint16_t manpower = fac.manpower;
    const bool at_war = faction_at_war_[f] != 0u;

    const int32_t army_upkeep = (manpower >> 7) + (at_war ? (manpower >> 7) : 0);
    const int32_t fort_upkeep = static_cast<int32_t>(num_reg) * 2 + (faction_fort_totals_[f] >> 5);
    const int32_t bureau_sink = treasury >> 6;
    const int32_t net_gold = income - (army_upkeep + fort_upkeep + bureau_sink);
    fac.treasury = static_cast<uint16_t>(clamp_int(static_cast<int32_t>(treasury) + net_gold, 15, 60000));

    const int32_t mp_cap = clamp_int(static_cast<int32_t>(faction_pop_totals_[f] >> 2), 200, 18000);
    if (manpower < mp_cap) {
      const int32_t mp_gain = clamp_int((mp_cap - manpower) >> 5, 6, 90);
      fac.manpower = sat_add_u16(manpower, mp_gain);
    } else if (manpower > mp_cap) {
      fac.manpower = sat_sub_u16(manpower, clamp_int((manpower - mp_cap) >> 5, 1, 50));
    }

    if (at_war) {
      fac.war_ticks = sat_add_u16(fac.war_ticks, 1);
      fac.peace_ticks = 0u;
      if ((tick & 15u) == 0u) {
        fac.war_exhaustion = sat_add_u8(fac.war_exhaustion, 1);
      }
    } else {
      fac.peace_ticks = sat_add_u16(fac.peace_ticks, 1);
      fac.war_ticks = 0u;
      if ((tick & 3u) == 0u) {
        fac.war_exhaustion = sat_sub_u8(fac.war_exhaustion, 3);
      }
    }
  }

  state.header.active_factions = active_factions;
}

void SimEngine::step_war_sieges() {
  const BalanceConfig::AntiStagnation& anti = config.anti_stagnation;
  const BalanceConfig::AsymmetricScaling& asym = config.asymmetric_scaling;

  std::memset(siege_acted_, 0, sizeof(siege_acted_));

  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t atk = state.regions[r].owner_id;
    if (atk >= FACTION_COUNT || faction_at_war_[atk] == 0u || siege_acted_[atk] != 0u) {
      continue;
    }
    const uint16_t atk_manpower = state.factions[atk].manpower;
    if (atk_manpower < 80u) continue;
    if (prng.next_bounded(24u) != 0u) continue;

    uint8_t target_n = REGION_UNOWNED;
    uint8_t target_def = FACTION_NONE;

    uint64_t m = state.regions[r].adj_mask;
    while (m != 0ULL) {
      const uint32_t n = static_cast<uint32_t>(__builtin_ctzll(m));
      m &= (m - 1ULL);
      if (n >= REGION_COUNT) continue;
      const uint8_t n_owner = state.regions[n].owner_id;
      if (n_owner < FACTION_COUNT && n_owner != atk &&
          (state.factions[atk].diplomacy[n_owner].truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u) {
        target_n = static_cast<uint8_t>(n);
        target_def = n_owner;
        break;
      }
    }

    if (target_n == REGION_UNOWNED) continue;
    siege_acted_[atk] = 1u;

    const int32_t atk_tech = state.factions[atk].tech_level;
    const int32_t def_tech = state.factions[target_def].tech_level;
    const int32_t atk_pen =
        (state.factions[atk].decadence * anti.decadence_max_combat_penalty_pct) / 255;
    const int32_t def_pen =
        (state.factions[target_def].decadence * anti.decadence_max_combat_penalty_pct) / 255;

    int32_t atk_base = 40 + clamp_int(atk_manpower >> 5, 0, 80) + (atk_tech - def_tech) * 3;
    if ((state.factions[atk].alive_flags & FactionAliveFlags::HEROIC_AGE) != 0u) {
      atk_base += 20;
    }
    const int32_t atk_power = clamp_int((atk_base * (100 - atk_pen)) / 100, 10, 200);

    const uint8_t def_biome = state.regions[target_n].biome_flags;
    const int32_t terrain_bonus = ((def_biome & RegionBiomeFlags::MTN) != 0u ? 28 : 0) +
                                  ((def_biome & RegionBiomeFlags::RIVER) != 0u ? 10 : 0);
    const int32_t home_bonus = state.regions[target_n].core_owner_id == target_def
                                   ? asym.home_turf_damage_bonus_pct
                                   : 0;
    const uint8_t def_gar = state.regions[target_n].garrison;
    const uint8_t def_fort = state.regions[target_n].fortification;
    const int32_t lm_slot = find_landmark_at(target_n);
    const int32_t landmark_bonus =
        lm_slot < 0 ? 0
        : state.header.reserved[static_cast<uint32_t>(lm_slot) * 4u + 1u] == LandmarkKind::GRAND_CITADEL
            ? 60
            : 45;
    // A capital is the realm's last redoubt: sacking it should be an event, not a habit.
    const int32_t capital_bonus = state.factions[target_def].capital_region == target_n ? 30 : 0;
    const int32_t def_base =
        38 + (def_gar >> 1) + (def_fort >> 1) + terrain_bonus + landmark_bonus + capital_bonus;
    const int32_t def_power =
        clamp_int((def_base * (100 - def_pen + home_bonus)) / 100, 10, 250);

    if (state.regions[target_n].core_owner_id != atk) {
      const bool is_rough = (def_biome & RegionBiomeFlags::MTN) != 0u ||
                            (def_biome & RegionBiomeFlags::BIOME_MASK) == BiomeType::FOREST;
      if (is_rough) {
        state.factions[atk].manpower = sat_sub_u16(atk_manpower, 20);
      }
    }

    const int32_t atk_roll = atk_power + static_cast<int32_t>(prng.next_bounded(55u));
    const int32_t def_roll = def_power + static_cast<int32_t>(prng.next_bounded(55u));

    if (atk_roll > def_roll) {
      const int32_t gar_dmg = clamp_int(3 + ((atk_roll - def_roll) >> 3), 2, 10);
      const uint8_t new_gar = sat_sub_u8(def_gar, gar_dmg);
      state.regions[target_n].garrison = new_gar;
      state.regions[target_n].fortification = sat_sub_u8(def_fort, 3);
      state.factions[atk].manpower =
          sat_sub_u16(state.factions[atk].manpower, 20 + (def_power >> 3));
      state.factions[target_def].manpower =
          sat_sub_u16(state.factions[target_def].manpower, 28 + (atk_power >> 3));

      // A crushing assault (the largest blow, a roll won by 56 or more) on a real garrison.
      // Until 2026-12-01 this asked for a blow of 16, past the cap of 10, so it never ran.
      if (def_gar >= 35u && gar_dmg >= 10 && prng.next_bounded(4u) == 0u) {
        emit_milestone_event(state,
                             events,
                             last_faction_event_,
                             EventType::DECISIVE_BATTLE,
                             8,
                             CauseTag::RECENT_WIN_BIAS,
                             atk,
                             target_def,
                             target_n,
                             static_cast<int16_t>(gar_dmg),
                             static_cast<int16_t>(new_gar));
        state.factions[atk].renown = sat_add_u16(state.factions[atk].renown, 12);
        state.factions[atk].era_score = sat_add_i16(state.factions[atk].era_score, 8);
        state.factions[target_def].era_score = sat_sub_i16(state.factions[target_def].era_score, 6);
      }

      if (new_gar == 0u) {
        const bool was_cap = state.factions[target_def].capital_region == target_n;
        state.regions[target_n].owner_id = atk;
        state.regions[target_n].garrison = 60u;
        state.regions[target_n].unrest = sat_add_u8(state.regions[target_n].unrest, 25);
        state.regions[target_n].separatism =
            state.regions[target_n].core_owner_id == atk ? 0u : 30u;
        state.regions[target_n].prosperity = sat_sub_u16(
            state.regions[target_n].prosperity, state.regions[target_n].prosperity >> 3);
        faction_region_counts_[atk]++;
        if (faction_region_counts_[target_def] > 0u) {
          faction_region_counts_[target_def]--;
        }

        state.factions[atk].renown = sat_add_u16(state.factions[atk].renown, 20);
        state.factions[atk].era_score = sat_add_i16(state.factions[atk].era_score, 15);
        state.factions[target_def].era_score = sat_sub_i16(state.factions[target_def].era_score, 15);

        for (uint32_t p = 0; p < FACTION_COUNT; p++) {
          if (p != atk && (state.factions[p].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
            state.factions[p].diplomacy[atk].ae_threat =
                sat_add_u8(state.factions[p].diplomacy[atk].ae_threat, 6);
          }
        }
        state.factions[target_def].diplomacy[atk].grudge =
            sat_add_u8(state.factions[target_def].diplomacy[atk].grudge, 18);
        // A lost province wears the loser down (tasks.md 1.14).
        state.factions[target_def].war_exhaustion =
            sat_add_u8(state.factions[target_def].war_exhaustion, LOST_PROVINCE_EXHAUSTION);

        if (was_cap) {
          const uint16_t def_treas = state.factions[target_def].treasury;
          const int32_t max_loot = def_treas > 20u ? static_cast<int32_t>(def_treas) - 20 : 0;
          const int32_t loot = clamp_int(def_treas >> 2, 0, max_loot < 250 ? max_loot : 250);
          state.factions[target_def].treasury = sat_sub_u16(def_treas, loot);
          state.factions[atk].treasury = sat_add_u16(state.factions[atk].treasury, loot);
          relocate_capital(target_def);
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::CAPITAL_SACKED,
                               13,
                               CauseTag::GOLD_GREED,
                               atk,
                               target_def,
                               target_n,
                               static_cast<int16_t>(state.regions[target_n].population),
                               static_cast<int16_t>(loot));
        } else {
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::PROVINCE_CAPTURED,
                               // Taking back one's own home province is a note (tasks.md 1.14).
                               state.regions[target_n].core_owner_id == atk ? 7 : 9,
                               CauseTag::RECENT_WIN_BIAS,
                               atk,
                               target_def,
                               target_n,
                               static_cast<int16_t>(state.regions[target_n].population),
                               static_cast<int16_t>(faction_region_counts_[atk]));
        }
        on_landmark_transfer(target_n, atk, target_def);
        if (was_cap) {
          try_found_landmark(target_n, LandmarkKind::RUINED_CAPITAL, target_def);
        }
      }
    } else {
      const int32_t atk_loss = clamp_int(25 + ((def_roll - atk_roll) >> 1), 20, 85);
      state.factions[atk].manpower = sat_sub_u16(state.factions[atk].manpower, atk_loss);
      state.regions[target_n].garrison = sat_sub_u8(def_gar, 3);
      if (atk_loss >= 70 && prng.next_bounded(24u) == 0u) {
        emit_milestone_event(state,
                             events,
                             last_faction_event_,
                             EventType::DECISIVE_BATTLE,
                             7,
                             CauseTag::BORDER_FEAR,
                             target_def,
                             atk,
                             target_n,
                             static_cast<int16_t>(atk_loss),
                             static_cast<int16_t>(def_gar));
      }
    }
  }
}

void SimEngine::step_politics_pulse() {
  const BalanceConfig::AntiStagnation& anti = config.anti_stagnation;
  const int32_t pulse_ticks = anti.politics_pulse_ticks;

  uint8_t active_factions = recompute_region_counts();

  // 1. Cooldowns & Razed Lockouts
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
      state.factions[f].recent_uprising_cd =
          sat_sub_u8(state.factions[f].recent_uprising_cd, pulse_ticks);
    }
  }
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t lock = state.regions[r].climate_mod;
    if (lock > 0u) {
      state.regions[r].climate_mod = sat_sub_u8(lock, pulse_ticks);
    }
  }

  // 2. Governing Cap, Overextension, Separatism & Decadence
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    Faction& fac = state.factions[f];
    if ((fac.alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    const int32_t gov_cap =
        anti.governing_cap_base +
        clamp_int(asr32(static_cast<int32_t>(fac.traits[TraitIndex::RATIONALITY]) + 80, 5), 0, 5);
    const int32_t num_reg = fac.num_regions;
    const int32_t over_ext = num_reg > gov_cap ? num_reg - gov_cap : 0;
    if (over_ext > 0) {
      fac.decadence = sat_add_u8(fac.decadence, clamp_int(over_ext, 1, 8));
      fac.legitimacy = sat_sub_u8(fac.legitimacy, clamp_int(over_ext, 1, 6));
    } else {
      fac.decadence = sat_sub_u8(fac.decadence, 2);
      fac.legitimacy = sat_add_u8(fac.legitimacy, 2);
    }
  }

  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    Region& reg = state.regions[r];
    const uint8_t owner = reg.owner_id;
    if (owner >= FACTION_COUNT) continue;
    const uint8_t core = reg.core_owner_id;
    const int32_t gov_cap =
        anti.governing_cap_base +
        clamp_int(asr32(static_cast<int32_t>(state.factions[owner].traits[TraitIndex::RATIONALITY]) + 80,
                        5),
                  0,
                  5);
    const int32_t num_reg = state.factions[owner].num_regions;
    const int32_t over_ext = num_reg > gov_cap ? num_reg - gov_cap : 0;

    int32_t cultural_dist = 0;
    for (int axis = 0; axis < 4; axis++) {
      const int32_t d = static_cast<int32_t>(reg.culture[axis]) -
                        static_cast<int32_t>(state.factions[owner].culture[axis]);
      cultural_dist += d < 0 ? -d : d;
    }

    if (core != owner) {
      const int32_t sep_delta = 2 + (over_ext > 0 ? 3 : 0) + (cultural_dist > 6 ? 2 : 0);
      reg.separatism = sat_add_u8(reg.separatism, sep_delta);
    } else {
      reg.separatism = sat_sub_u8(reg.separatism, 4);
    }

    const int32_t unrest_delta =
        (over_ext > 0 ? (anti.excess_region_loyalty_penalty >> 3) + (over_ext >> 1) : -4) +
        (cultural_dist > 8 ? 3 : 0) + (state.factions[owner].war_exhaustion >> 6) -
        (reg.garrison >> 5);
    reg.unrest = clamp_u8(static_cast<int32_t>(reg.unrest) + unrest_delta);
  }

  // 3. Separatist Rebellions (keep headroom in 16 slots for Confederate Partition)
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    Region& reg = state.regions[r];
    const uint8_t owner = reg.owner_id;
    if (owner >= FACTION_COUNT) continue;
    if (state.factions[owner].capital_region == r) continue;
    if (state.factions[owner].num_regions < 3u) continue;
    if (state.factions[owner].recent_uprising_cd != 0u) continue;

    const uint8_t unrest = reg.unrest;
    const uint8_t sep = reg.separatism;
    // Separatism alone doesn't raise a content province: it also needs real unrest (tasks.md 1.3).
    if (unrest < 145u && (unrest < 100u || unrest + sep < 210u)) continue;
    // A landmark's seat is held by its garrison: it only rises at the very edge of collapse.
    if (unrest < 230u && find_landmark_at(static_cast<uint8_t>(r)) >= 0) continue;
    if (prng.next_bounded(20u) != 0u) continue;

    const uint8_t core = reg.core_owner_id;
    uint8_t rebel_slot = FACTION_NONE;
    if (core < FACTION_COUNT &&
        (state.factions[core].alive_flags & FactionAliveFlags::ALIVE) == 0u &&
        active_factions < 9u) {
      rebel_slot = core;
    } else if (active_factions < 8u) {
      rebel_slot = find_free_faction_slot();
    }

    state.factions[owner].recent_uprising_cd =
        static_cast<uint8_t>(anti.recent_uprising_cooldown_ticks);

    if (rebel_slot != FACTION_NONE) {
      const uint8_t owner_tech = state.factions[owner].tech_level;
      spawn_new_faction_at(rebel_slot, static_cast<uint8_t>(r), owner, owner_tech);
      declare_war_pair(rebel_slot, owner);
      on_landmark_transfer(static_cast<uint8_t>(r), rebel_slot, owner);
      // Match JS getRegionAdjMaskLo loop (bits 0..31)
      uint32_t lo = static_cast<uint32_t>(reg.adj_mask & 0xFFFFFFFFULL);
      int joined = 0;
      while (lo != 0u && joined < 1) {
        const uint32_t n = static_cast<uint32_t>(__builtin_ctz(lo));
        lo &= (lo - 1u);
        if (state.regions[n].owner_id == owner && state.factions[owner].capital_region != n &&
            state.regions[n].unrest + state.regions[n].separatism >= 90u) {
          state.regions[n].owner_id = rebel_slot;
          state.regions[n].unrest = 10u;
          state.regions[n].garrison = 30u;
          on_landmark_transfer(static_cast<uint8_t>(n), rebel_slot, owner);
          joined++;
        }
      }
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::REBELLION_ERUPTED,
                           10,
                           CauseTag::DECADENCE_ROT,
                           rebel_slot,
                           owner,
                           static_cast<uint8_t>(r),
                           static_cast<int16_t>(unrest),
                           static_cast<int16_t>(sep));
    } else {
      reg.owner_id = REGION_UNOWNED;
      reg.unrest = 0u;
      reg.separatism = 0u;
      reg.climate_mod = static_cast<uint8_t>(anti.razed_resettlement_lockout_ticks);
      on_landmark_transfer(static_cast<uint8_t>(r), FACTION_NONE, owner);
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::REBELLION_ERUPTED,
                           9,
                           CauseTag::DECADENCE_ROT,
                           owner,
                           FACTION_NONE,
                           static_cast<uint8_t>(r),
                           static_cast<int16_t>(unrest),
                           static_cast<int16_t>(sep));
    }
    active_factions = recompute_region_counts();
  }

  // 4. Ruler Aging, Logistic Mortality & Confederate Partition
  const bool age_tick = (state.header.tick % static_cast<uint32_t>(pulse_ticks * 2)) == 0u;
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    Faction& fac = state.factions[f];
    if ((fac.alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    if (!age_tick) continue;
    const uint8_t age = sat_add_u8(fac.ruler_age, 1);
    const uint8_t max_age = fac.ruler_max_age;
    fac.ruler_age = age;

    const bool should_die =
        age >= max_age ||
        (age + 14u > max_age &&
         prng.next_bounded(static_cast<uint32_t>(
             clamp_int(static_cast<int32_t>(max_age) - static_cast<int32_t>(age) + 2, 2, 20))) ==
             0u);
    if (!should_die) continue;

    const uint8_t old_gen = fac.dynasty_gen;
    const uint8_t num_reg = fac.num_regions;
    const uint8_t legit = fac.legitimacy;
    const uint8_t cap = fac.capital_region;

    fac.ruler_age = static_cast<uint8_t>(prng.next_range(18, 32));
    fac.ruler_max_age = static_cast<uint8_t>(prng.next_range(55, 85));
    fac.ruler_name_seed = static_cast<uint16_t>(prng.next_u32() & 0xFFFFu);
    fac.dynasty_gen = sat_add_u8(old_gen, 1);
    for (int k = 0; k < 2; k++) {
      const uint32_t ti = prng.next_bounded(8u);
      fac.traits[ti] = static_cast<int8_t>(
          clamp_int(static_cast<int32_t>(fac.traits[ti]) + prng.next_range(-15, 15), -100, 100));
    }

    const bool do_partition =
        num_reg >= anti.partition_min_regions &&
        (legit <= anti.partition_max_legitimacy || num_reg >= 18u) &&
        (active_factions < 9u || num_reg >= 16u);

    if (do_partition) {
      const uint8_t heir_slot = find_free_faction_slot();
      if (heir_slot != FACTION_NONE) {
        int32_t cand_count = 0;
        for (uint32_t r = 0; r < REGION_COUNT; r++) {
          if (state.regions[r].owner_id == f && r != cap) {
            candidate_regions_[cand_count++] = static_cast<uint8_t>(r);
          }
        }
        if (cand_count >= 2) {
          const int32_t split_target = clamp_int(num_reg >> 1, 2, cand_count);
          const uint8_t heir_cap = candidate_regions_[cand_count - 1];
          spawn_new_faction_at(heir_slot, heir_cap, static_cast<uint8_t>(f), fac.tech_level);
          on_landmark_transfer(heir_cap, heir_slot, static_cast<uint8_t>(f));
          int32_t moved = 1;
          for (int32_t i = cand_count - 2; i >= 0 && moved < split_target; i--) {
            const uint8_t reg = candidate_regions_[i];
            if (state.regions[reg].core_owner_id != f || moved < (split_target >> 1) + 1) {
              state.regions[reg].owner_id = heir_slot;
              state.regions[reg].separatism = 0u;
              state.regions[reg].unrest = 5u;
              on_landmark_transfer(reg, heir_slot, static_cast<uint8_t>(f));
              moved++;
            }
          }
          fac.legitimacy = sat_add_u8(legit, 35);
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::CONFEDERATE_PARTITION,
                               13,
                               CauseTag::SUCCESSION_CRISIS,
                               heir_slot,
                               static_cast<uint8_t>(f),
                               heir_cap,
                               static_cast<int16_t>(num_reg),
                               static_cast<int16_t>(moved));
          active_factions = recompute_region_counts();
        }
      }
    }

    emit_milestone_event(state,
                         events,
                         last_faction_event_,
                         EventType::MONARCH_DEATH,
                         6,
                         CauseTag::SUCCESSION_CRISIS,
                         static_cast<uint8_t>(f),
                         FACTION_NONE,
                         cap,
                         static_cast<int16_t>(age),
                         static_cast<int16_t>(old_gen));
  }

  // 5. 4-Byte Axelrod Cultural Diffusion & Rare Religious Schism
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    Region& reg = state.regions[r];
    const uint8_t owner = reg.owner_id;
    if (owner >= FACTION_COUNT) continue;
    const bool is_mtn = (reg.biome_flags & RegionBiomeFlags::MTN) != 0u;

    uint8_t cand_n = REGION_UNOWNED;
    uint32_t n_count = 0;
    uint64_t m = reg.adj_mask;
    while (m != 0ULL) {
      const uint32_t n = static_cast<uint32_t>(__builtin_ctzll(m));
      m &= (m - 1ULL);
      if (n >= REGION_COUNT) continue;
      n_count++;
      if (prng.next_bounded(n_count) == 0u) {
        cand_n = static_cast<uint8_t>(n);
      }
    }

    if (cand_n != REGION_UNOWNED) {
      int32_t matches = 0;
      for (int axis = 0; axis < 4; axis++) {
        const int32_t d =
            static_cast<int32_t>(reg.culture[axis]) - static_cast<int32_t>(state.regions[cand_n].culture[axis]);
        if (d >= -1 && d <= 1) matches++;
      }
      const uint32_t diff_gate =
          (is_mtn || (state.regions[cand_n].biome_flags & RegionBiomeFlags::MTN) != 0u) ? 4u : 2u;
      if (matches >= 2 && prng.next_bounded(diff_gate) == 0u) {
        const uint32_t axis = prng.next_bounded(4u);
        reg.culture[axis] = state.regions[cand_n].culture[axis];
      }
    }

    if (prng.next_bounded(1000u) < static_cast<uint32_t>(anti.axelrod_mutation_permille)) {
      const uint32_t axis = prng.next_bounded(4u);
      reg.culture[axis] = static_cast<uint8_t>(prng.next_bounded(8u));
    }

    int32_t cultural_dist = 0;
    for (int axis = 0; axis < 4; axis++) {
      const int32_t d = static_cast<int32_t>(reg.culture[axis]) -
                        static_cast<int32_t>(state.factions[owner].culture[axis]);
      cultural_dist += d < 0 ? -d : d;
    }
    if (cultural_dist >= 12 && prng.next_bounded(400u) == 0u) {
      const uint32_t axis = prng.next_bounded(4u);
      reg.culture[axis] = static_cast<uint8_t>((reg.culture[axis] + 4u) & 7u);
      reg.unrest = sat_add_u8(reg.unrest, 25);
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::RELIGIOUS_SCHISM,
                           8,
                           CauseTag::ZEAL_HERESY,
                           owner,
                           FACTION_NONE,
                           static_cast<uint8_t>(r),
                           static_cast<int16_t>(cultural_dist),
                           static_cast<int16_t>(reg.unrest));
    }
  }

  // 6. Border Matrix, Grudge/AE Decay, Idle Alliance Decay & War Boredom White Peace
  std::memset(border_pairs_, 0, sizeof(border_pairs_));
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t a = state.regions[r].owner_id;
    if (a >= FACTION_COUNT) continue;
    uint64_t m = state.regions[r].adj_mask;
    while (m != 0ULL) {
      const uint32_t n = static_cast<uint32_t>(__builtin_ctzll(m));
      m &= (m - 1ULL);
      if (n >= REGION_COUNT) continue;
      const uint8_t b = state.regions[n].owner_id;
      if (b < FACTION_COUNT && b != a) {
        border_pairs_[a * FACTION_COUNT + b] = 1u;
        border_pairs_[b * FACTION_COUNT + a] = 1u;
      }
    }
  }

  const uint8_t truce_quarter = static_cast<uint8_t>(clamp_int(anti.post_war_truce_ticks >> 2, 1, 63));
  for (uint32_t a = 0; a < FACTION_COUNT; a++) {
    if ((state.factions[a].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    for (uint32_t b = a + 1u; b < FACTION_COUNT; b++) {
      if ((state.factions[b].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;

      state.factions[a].diplomacy[b].grudge = sat_sub_u8(state.factions[a].diplomacy[b].grudge, 2);
      state.factions[b].diplomacy[a].grudge = sat_sub_u8(state.factions[b].diplomacy[a].grudge, 2);
      state.factions[a].diplomacy[b].ae_threat =
          sat_sub_u8(state.factions[a].diplomacy[b].ae_threat, 5);
      state.factions[b].diplomacy[a].ae_threat =
          sat_sub_u8(state.factions[b].diplomacy[a].ae_threat, 5);

      const uint8_t tf_a = state.factions[a].diplomacy[b].truce_flags;
      const uint8_t tf_b = state.factions[b].diplomacy[a].truce_flags;
      const bool at_war = (tf_a & DiplomacyTruceFlags::AT_WAR) != 0u;

      if (!at_war && border_pairs_[a * FACTION_COUNT + b] != 0u) {
        state.factions[a].diplomacy[b].opinion =
            sat_add_i8(state.factions[a].diplomacy[b].opinion, -1);
        state.factions[b].diplomacy[a].opinion =
            sat_add_i8(state.factions[b].diplomacy[a].opinion, -1);
        if ((tf_a & DiplomacyTruceFlags::ALLIED) != 0u && state.factions[a].peace_ticks > 80u &&
            prng.next_bounded(6u) == 0u) {
          state.factions[a].diplomacy[b].truce_flags =
              static_cast<uint8_t>(tf_a & ~DiplomacyTruceFlags::ALLIED);
          state.factions[b].diplomacy[a].truce_flags =
              static_cast<uint8_t>(tf_b & ~DiplomacyTruceFlags::ALLIED);
        }
      }

      if (at_war) {
        const uint8_t pair_hours = tf_a & DiplomacyTruceFlags::TRUCE_MASK;
        const int32_t pair_war_ticks = static_cast<int32_t>(pair_hours) * 120;
        const uint8_t we_a = state.factions[a].war_exhaustion;
        const uint8_t we_b = state.factions[b].war_exhaustion;
        if ((pair_war_ticks >= anti.war_boredom_ticks && prng.next_bounded(48u) == 0u) ||
            we_a >= 160u || we_b >= 160u) {
          state.factions[a].diplomacy[b].truce_flags = static_cast<uint8_t>(
              (tf_a & ~(DiplomacyTruceFlags::AT_WAR | DiplomacyTruceFlags::TRUCE_MASK)) |
              truce_quarter);
          state.factions[b].diplomacy[a].truce_flags = static_cast<uint8_t>(
              (tf_b & ~(DiplomacyTruceFlags::AT_WAR | DiplomacyTruceFlags::TRUCE_MASK)) |
              truce_quarter);
          state.factions[a].war_exhaustion = sat_sub_u8(we_a, 40);
          state.factions[b].war_exhaustion = sat_sub_u8(we_b, 40);
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::PEACE_SIGNED,
                               7,
                               CauseTag::WAR_EXHAUSTION,
                               static_cast<uint8_t>(a),
                               static_cast<uint8_t>(b),
                               state.factions[a].capital_region,
                               static_cast<int16_t>(pair_war_ticks),
                               static_cast<int16_t>(we_a));
        }
      }
    }
  }

  // 7. Eternal Hugbox Guard
  if (global_peace_ticks_ >= 160u) {
    uint8_t best_a = FACTION_NONE;
    uint8_t best_b = FACTION_NONE;
    int32_t lowest_op = 999;
    for (uint32_t a = 0; a < FACTION_COUNT; a++) {
      if ((state.factions[a].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
      for (uint32_t b = a + 1u; b < FACTION_COUNT; b++) {
        if ((state.factions[b].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
        if (border_pairs_[a * FACTION_COUNT + b] == 0u) continue;
        const int32_t op = static_cast<int32_t>(state.factions[a].diplomacy[b].opinion) +
                           static_cast<int32_t>(state.factions[b].diplomacy[a].opinion);
        if (op < lowest_op) {
          lowest_op = op;
          best_a = static_cast<uint8_t>(a);
          best_b = static_cast<uint8_t>(b);
        }
      }
    }
    if (best_a != FACTION_NONE && best_b != FACTION_NONE) {
      declare_war_pair(best_a, best_b);
      global_peace_ticks_ = 0u;
      emit_milestone_event(state,
                           events,
                           last_faction_event_,
                           EventType::WAR_DECLARED,
                           8,
                           CauseTag::PEACE_BOREDOM,
                           best_a,
                           best_b,
                           state.factions[best_b].capital_region,
                           static_cast<int16_t>(state.factions[best_a].manpower),
                           static_cast<int16_t>(state.factions[best_b].manpower));
    }
  }

  // 8. Hegemon 3-Lives Coalition & Imperial Fatigue Fracture
  const int32_t hegemon_thresh = (static_cast<int32_t>(REGION_COUNT) * anti.hegemon_region_share_pct + 99) / 100;
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    uint8_t flags = state.factions[f].alive_flags;
    if ((flags & FactionAliveFlags::ALIVE) == 0u) continue;

    const uint8_t num_reg = state.factions[f].num_regions;
    uint8_t max_ae = 0u;
    int32_t coalition_wars = 0;
    for (uint32_t p = 0; p < FACTION_COUNT; p++) {
      if (p == f || (state.factions[p].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
      const uint8_t ae = state.factions[p].diplomacy[f].ae_threat;
      if (ae > max_ae) max_ae = ae;
      if ((state.factions[p].diplomacy[f].truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u) {
        coalition_wars++;
      }
    }

    const bool is_hegemon =
        num_reg >= hegemon_thresh || (max_ae > anti.hegemon_ae_threshold && num_reg >= 8u);
    if (is_hegemon) {
      flags |= FactionAliveFlags::HEGEMON;
      state.factions[f].alive_flags = flags;

      const uint8_t coal_cd = state.factions[f].action_cd[6];
      if (coalition_wars == 0 && coal_cd == 0u) {
        int32_t joined = 0;
        uint8_t leader = FACTION_NONE;
        for (uint32_t p = 0; p < FACTION_COUNT && joined < 3; p++) {
          if (p == f || (state.factions[p].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
          const uint8_t tf = state.factions[p].diplomacy[f].truce_flags;
          if ((tf & DiplomacyTruceFlags::AT_WAR) != 0u) continue;
          if (border_pairs_[p * FACTION_COUNT + f] != 0u ||
              state.factions[p].diplomacy[f].ae_threat >= 25u || joined == 0) {
            declare_war_pair(static_cast<uint8_t>(p), static_cast<uint8_t>(f));
            state.factions[p].active_coalition_target = static_cast<uint8_t>(f);
            if (leader == FACTION_NONE) leader = static_cast<uint8_t>(p);
            joined++;
          }
        }
        if (joined > 0) {
          const uint8_t lives_left = sat_sub_u8(state.factions[f].hegemon_lives, 1);
          state.factions[f].hegemon_lives = lives_left;
          state.factions[f].action_cd[6] = 16u;
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::HEGEMON_COALITION,
                               12,
                               CauseTag::HEGEMON_THREAT,
                               static_cast<uint8_t>(f),
                               leader,
                               state.factions[f].capital_region,
                               static_cast<int16_t>(num_reg),
                               static_cast<int16_t>(lives_left));
        }
      }

      if (state.factions[f].hegemon_lives == 0u || num_reg >= 30u) {
        const uint8_t cap = state.factions[f].capital_region;
        int32_t cand_count = 0;
        for (uint32_t r = 0; r < REGION_COUNT; r++) {
          if (state.regions[r].owner_id == f && r != cap) {
            candidate_regions_[cand_count++] = static_cast<uint8_t>(r);
          }
        }
        const uint8_t free_slot = find_free_faction_slot();
        if (free_slot != FACTION_NONE && cand_count >= 2) {
          const int32_t split_n = clamp_int(num_reg >> 1, 2, cand_count);
          const uint8_t new_cap = candidate_regions_[cand_count - 1];
          spawn_new_faction_at(free_slot, new_cap, static_cast<uint8_t>(f), state.factions[f].tech_level);
          on_landmark_transfer(new_cap, free_slot, static_cast<uint8_t>(f));
          for (int32_t i = cand_count - 2; i >= cand_count - split_n && i >= 0; i--) {
            const uint8_t reg = candidate_regions_[i];
            state.regions[reg].owner_id = free_slot;
            state.regions[reg].separatism = 0u;
            state.regions[reg].unrest = 5u;
            on_landmark_transfer(reg, free_slot, static_cast<uint8_t>(f));
          }
          state.factions[f].hegemon_lives = static_cast<uint8_t>(anti.hegemon_initial_lives);
          state.factions[f].decadence = sat_sub_u8(state.factions[f].decadence, 40);
          emit_milestone_event(state,
                               events,
                               last_faction_event_,
                               EventType::CONFEDERATE_PARTITION,
                               13,
                               CauseTag::HEGEMON_THREAT,
                               free_slot,
                               static_cast<uint8_t>(f),
                               new_cap,
                               static_cast<int16_t>(num_reg),
                               static_cast<int16_t>(split_n));
          active_factions = recompute_region_counts();
        }
      }
    } else {
      state.factions[f].alive_flags = static_cast<uint8_t>(flags & ~FactionAliveFlags::HEGEMON);
    }
  }

  // 9. Dark -> Heroic / Golden Age Rubber-Banding
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    uint8_t flags = state.factions[f].alive_flags;
    if ((flags & FactionAliveFlags::ALIVE) == 0u) continue;

    int16_t era_score = state.factions[f].era_score;
    const uint8_t num_reg = state.factions[f].num_regions;
    const int32_t golden_thresh = 35 + static_cast<int32_t>(num_reg) * 2;

    if ((flags & FactionAliveFlags::DARK_AGE) != 0u) {
      if (era_score >= 15) {
        flags = static_cast<uint8_t>((flags & ~FactionAliveFlags::DARK_AGE) |
                                     FactionAliveFlags::HEROIC_AGE);
        state.factions[f].alive_flags = flags;
        era_score = 0;
      }
    } else if (era_score <= -25) {
      flags = static_cast<uint8_t>(
          (flags & ~(FactionAliveFlags::GOLDEN_AGE | FactionAliveFlags::HEROIC_AGE)) |
          FactionAliveFlags::DARK_AGE);
      state.factions[f].alive_flags = flags;
    } else if (era_score >= golden_thresh) {
      flags = static_cast<uint8_t>(
          (flags & ~(FactionAliveFlags::DARK_AGE | FactionAliveFlags::HEROIC_AGE)) |
          FactionAliveFlags::GOLDEN_AGE);
      state.factions[f].alive_flags = flags;
    }

    if (era_score > 0) era_score--;
    else if (era_score < 0) era_score++;
    state.factions[f].era_score = era_score;
  }

  // 10. Phoenix Spawner
  active_factions = recompute_region_counts();
  int32_t avg_tech = 12;
  if (active_factions > 0u) {
    int32_t tech_sum = 0;
    for (uint32_t f = 0; f < FACTION_COUNT; f++) {
      if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
        tech_sum += state.factions[f].tech_level;
      }
    }
    avg_tech = tech_sum / static_cast<int32_t>(active_factions);
  }

  while (active_factions < anti.phoenix_min_factions) {
    const uint8_t slot = find_free_faction_slot();
    if (slot == FACTION_NONE) break;

    uint8_t spawn_r = REGION_UNOWNED;
    int32_t cand_count = 0;
    for (uint32_t r = 0; r < REGION_COUNT; r++) {
      if (state.regions[r].owner_id == REGION_UNOWNED && state.regions[r].climate_mod == 0u) {
        candidate_regions_[cand_count++] = static_cast<uint8_t>(r);
      }
    }

    if (cand_count > 0) {
      spawn_r = candidate_regions_[prng.next_bounded(static_cast<uint32_t>(cand_count))];
    } else {
      uint8_t largest_f = FACTION_NONE;
      uint8_t largest_count = 1u;
      for (uint32_t f = 0; f < FACTION_COUNT; f++) {
        if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
        const uint8_t cnt = state.factions[f].num_regions;
        if (cnt > largest_count) {
          largest_count = cnt;
          largest_f = static_cast<uint8_t>(f);
        }
      }
      if (largest_f != FACTION_NONE) {
        const uint8_t cap = state.factions[largest_f].capital_region;
        for (uint32_t r = 0; r < REGION_COUNT; r++) {
          if (state.regions[r].owner_id == largest_f && r != cap) {
            spawn_r = static_cast<uint8_t>(r);
            break;
          }
        }
      }
    }

    if (spawn_r == REGION_UNOWNED) break;

    spawn_new_faction_at(slot, spawn_r, FACTION_NONE, avg_tech);
    // Match JS getRegionAdjMaskLo loop (bits 0..31)
    uint32_t lo = static_cast<uint32_t>(state.regions[spawn_r].adj_mask & 0xFFFFFFFFULL);
    int claimed = 0;
    while (lo != 0u && claimed < 1) {
      const uint32_t n = static_cast<uint32_t>(__builtin_ctz(lo));
      lo &= (lo - 1u);
      if (state.regions[n].owner_id == REGION_UNOWNED && state.regions[n].climate_mod == 0u) {
        state.regions[n].owner_id = slot;
        state.regions[n].core_owner_id = slot;
        for (int axis = 0; axis < 4; axis++) {
          state.regions[n].culture[axis] = state.factions[slot].culture[axis];
        }
        claimed++;
      }
    }

    active_factions = recompute_region_counts();
    emit_milestone_event(state,
                         events,
                         last_faction_event_,
                         EventType::PHOENIX_TRIBE_BORN,
                         9,
                         CauseTag::NONE,
                         slot,
                         FACTION_NONE,
                         spawn_r,
                         static_cast<int16_t>(active_factions),
                         static_cast<int16_t>(state.header.tick & 0x7FFFu));
  }

  // 11. Lasting Landmark Passive Effects
  for (uint32_t slot = 0u; slot < 4u; slot++) {
    const uint8_t reg = state.header.reserved[slot * 4u + 0u];
    const uint8_t kind = state.header.reserved[slot * 4u + 1u];
    if (reg >= REGION_COUNT || kind == LandmarkKind::NONE) continue;
    const uint8_t owner = state.regions[reg].owner_id;
    if (owner >= FACTION_COUNT || (state.factions[owner].alive_flags & FactionAliveFlags::ALIVE) == 0u) {
      continue;
    }
    state.factions[owner].renown = sat_add_u16(state.factions[owner].renown, 2);
    state.factions[owner].era_score = sat_add_i16(state.factions[owner].era_score, 1);
    if (kind == LandmarkKind::TRADE_EMPORIUM) {
      state.regions[reg].prosperity = sat_add_u16(state.regions[reg].prosperity, 8);
    } else if (kind == LandmarkKind::SACRED_SANCTUARY) {
      state.regions[reg].unrest = sat_sub_u8(state.regions[reg].unrest, 3);
    }
  }
}

void SimEngine::step_era_pulse() {
  const int32_t era_pulse = config.anti_stagnation.era_pulse_ticks;
  state.header.world_age_hr = sat_add_u16(state.header.world_age_hr, 1);

  for (uint32_t slot = 0u; slot < 4u; slot++) {
    const uint8_t reg = state.header.reserved[slot * 4u + 0u];
    const uint8_t kind = state.header.reserved[slot * 4u + 1u];
    if (reg < REGION_COUNT && kind != LandmarkKind::NONE) {
      const uint8_t owner = state.regions[reg].owner_id;
      if (owner < FACTION_COUNT &&
          (state.factions[owner].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
        state.header.reserved[slot * 4u + 3u] =
            sat_add_u8(state.header.reserved[slot * 4u + 3u], 1);
      }
    }
  }
  const uint32_t scan_start = (state.header.tick >> 7) % REGION_COUNT;
  for (uint32_t k = 0u; k < REGION_COUNT; k++) {
    const uint32_t r = (scan_start + k) % REGION_COUNT;
    const uint8_t owner = state.regions[r].owner_id;
    if (owner >= FACTION_COUNT || find_landmark_at(static_cast<uint8_t>(r)) >= 0) continue;
    const uint16_t prosp = state.regions[r].prosperity;
    const uint8_t fort = state.regions[r].fortification;
    const uint8_t bf = state.regions[r].biome_flags;
    if (prosp >= 3200u && fort >= 55u) {
      try_found_landmark(static_cast<uint8_t>(r), LandmarkKind::GRAND_CITADEL, owner);
      break;
    } else if (prosp >= 3100u && (bf & (RegionBiomeFlags::COAST | RegionBiomeFlags::RIVER)) != 0u) {
      try_found_landmark(static_cast<uint8_t>(r), LandmarkKind::TRADE_EMPORIUM, owner);
      break;
    }
  }

  const uint16_t era_ticks = sat_add_u16(state.header.era_ticks, era_pulse);
  const uint8_t cur_era = state.header.era_id;

  int32_t total_plague = 0;
  int32_t total_prosp = 0;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    total_plague += state.regions[r].plague_load;
    total_prosp += state.regions[r].prosperity;
  }

  int32_t active_wars = 0;
  int32_t total_decadence = 0;
  int32_t total_war_exhaustion = 0;
  int32_t alive_count = 0;
  for (uint32_t a = 0; a < FACTION_COUNT; a++) {
    if ((state.factions[a].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
    alive_count++;
    total_decadence += state.factions[a].decadence;
    total_war_exhaustion += state.factions[a].war_exhaustion;
    for (uint32_t b = a + 1u; b < FACTION_COUNT; b++) {
      if ((state.factions[b].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
      const uint8_t tf_a = state.factions[a].diplomacy[b].truce_flags;
      if ((tf_a & DiplomacyTruceFlags::AT_WAR) != 0u) {
        active_wars++;
        const uint8_t war_hours = tf_a & DiplomacyTruceFlags::TRUCE_MASK;
        if (war_hours < 63u) {
          state.factions[a].diplomacy[b].truce_flags =
              static_cast<uint8_t>((tf_a & ~DiplomacyTruceFlags::TRUCE_MASK) | (war_hours + 1u));
          const uint8_t tf_b = state.factions[b].diplomacy[a].truce_flags;
          state.factions[b].diplomacy[a].truce_flags =
              static_cast<uint8_t>((tf_b & ~DiplomacyTruceFlags::TRUCE_MASK) | (war_hours + 1u));
        }
      }
    }
  }

  const int32_t avg_prosp = total_prosp / static_cast<int32_t>(REGION_COUNT);
  const int32_t avg_dec = alive_count > 0 ? (total_decadence / alive_count) : 0;
  const int32_t avg_we = alive_count > 0 ? (total_war_exhaustion / alive_count) : 0;

  const int32_t ash_war_thresh = alive_count >= 5 ? alive_count : 4;
  uint8_t next_era = WorldEra::AGE_OF_LEGENDS;
  if (total_plague > 220 || active_wars >= ash_war_thresh) {
    next_era = WorldEra::AGE_OF_ASH;
  } else if (avg_dec >= 1 || avg_we >= 12) {
    next_era = WorldEra::TWILIGHT;
  } else if (avg_prosp >= 2800 && active_wars * 3 <= alive_count * 2) {
    next_era = WorldEra::GOLDEN_AGE;
  }

  if (next_era != cur_era && era_ticks >= static_cast<uint32_t>(era_pulse * 3)) {
    state.header.era_id = next_era;
    state.header.era_ticks = 0u;
    emit_milestone_event(state,
                         events,
                         last_faction_event_,
                         EventType::ERA_SHIFT,
                         13,
                         CauseTag::NONE,
                         FACTION_NONE,
                         FACTION_NONE,
                         REGION_WORLDWIDE,
                         static_cast<int16_t>(next_era),
                         static_cast<int16_t>(cur_era));
  } else {
    state.header.era_ticks = era_ticks;
  }
}

void SimEngine::step() {
  const uint32_t tick = state.header.tick + 1u;
  state.header.tick = tick;

  step_economy_and_plague(tick);
  step_faction_economy_and_clocks(tick);
  step_war_sieges();

  // Season rotation clock (biased by relative external die temperature delta)
  const BalanceConfig::AntiStagnation& anti = config.anti_stagnation;
  const int32_t next_season_ticks = static_cast<int32_t>(state.header.season_ticks) + 1;
  if (next_season_ticks >= anti.season_duration_ticks) {
    state.header.season_ticks = 0u;
    const uint8_t cur_season = state.header.global_season;
    const int8_t temp_delta = static_cast<int8_t>(state.header.reserved[16]);
    uint8_t next_season = static_cast<uint8_t>((cur_season + 1u) % 5u);
    if (temp_delta >= 4 && cur_season != GlobalSeason::SUN_DROUGHT) {
      next_season = GlobalSeason::SUN_DROUGHT;
    } else if (temp_delta <= -4 && cur_season != GlobalSeason::ICE) {
      next_season = GlobalSeason::ICE;
    }
    state.header.global_season = next_season;
    emit_milestone_event(state,
                         events,
                         last_faction_event_,
                         EventType::SEASON_SHIFT,
                         5,
                         CauseTag::NONE,
                         FACTION_NONE,
                         FACTION_NONE,
                         REGION_WORLDWIDE,
                         static_cast<int16_t>(next_season),
                         static_cast<int16_t>(tick & 0x7FFFu));
  } else {
    state.header.season_ticks = static_cast<uint16_t>(next_season_ticks);
  }

  // Tick 4: Fuzzy AI Decision Pulse
  if ((tick % static_cast<uint32_t>(config.ai.decision_pulse_ticks)) == 0u) {
    for (uint32_t f = 0; f < FACTION_COUNT; f++) {
      if ((state.factions[f].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
      for (int cd = 0; cd < 8; cd++) {
        const uint8_t cur_cd = state.factions[f].action_cd[cd];
        if (cur_cd > 0u) {
          state.factions[f].action_cd[cd] = static_cast<uint8_t>(cur_cd - 1u);
        }
      }
      for (uint32_t p = 0; p < FACTION_COUNT; p++) {
        const uint8_t tf = state.factions[f].diplomacy[p].truce_flags;
        const uint8_t truce = tf & DiplomacyTruceFlags::TRUCE_MASK;
        if ((tf & DiplomacyTruceFlags::AT_WAR) == 0u && truce > 0u) {
          state.factions[f].diplomacy[p].truce_flags =
              static_cast<uint8_t>((tf & ~DiplomacyTruceFlags::TRUCE_MASK) | (truce - 1u));
        }
      }
      run_faction_decision_pulse(*this, static_cast<uint8_t>(f));
    }
  }

  // Tick 12: Internal Politics, Culture & Anti-Stagnation
  if ((tick % static_cast<uint32_t>(anti.politics_pulse_ticks)) == 0u) {
    step_politics_pulse();
  }

  // Tick 120: Era & Age Pulse
  if ((tick % static_cast<uint32_t>(anti.era_pulse_ticks)) == 0u) {
    step_era_pulse();
  }

  prng.save_to_world_state(state);

  if (archipelago_ != nullptr && !archipelago_->is_catching_up) {
    archipelago_->on_tick();
  }
}

void SimEngine::mix_entropy(uint32_t word_u32) {
  prng.mix_entropy(word_u32);
  prng.save_to_world_state(state);
}

void SimEngine::apply_long_night(uint8_t count, int16_t reset_reason) {
  if (count > state.header.reserved[17]) {
    state.header.reserved[17] = count;  // long_night_count
  }
  emit_milestone_event(state,
                       events,
                       last_faction_event_,
                       EventType::LONG_NIGHT,
                       11,
                       CauseTag::NONE,
                       FACTION_NONE,
                       FACTION_NONE,
                       REGION_WORLDWIDE,
                       static_cast<int16_t>(count),
                       reset_reason);
  update_crc32();
}

uint32_t SimEngine::run_ticks(uint32_t n) {
  for (uint32_t i = 0; i < n; i++) {
    step();
  }
  return update_crc32();
}

} // namespace sim_core
