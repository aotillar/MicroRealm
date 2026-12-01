#include "sim_core/ai.hpp"

#include <cstring>

#include "sim_core/constants.hpp"
#include "sim_core/engine.hpp"
#include "sim_core/events.hpp"
#include "sim_core/math.hpp"
#include "sim_core/softmax.hpp"

namespace sim_core {

// Fortify builds walls this high and no higher (tasks.md 1.14; ai.js mirrors it).
inline constexpr uint8_t FORTIFY_WALL_CAP = 120;

void run_faction_decision_pulse(SimEngine& engine, uint8_t faction_id) {
  WorldState& state = engine.state;
  Xoshiro128PP& prng = engine.prng;
  const BalanceConfig::AntiStagnation& anti = engine.config.anti_stagnation;
  const BalanceConfig::Ai& ai_cfg = engine.config.ai;

  int32_t* scores = engine.ai_scores_;
  uint8_t* causes = engine.ai_causes_;
  uint8_t* peer_border = engine.ai_peer_border_;
  uint8_t* peer_target_region = engine.ai_peer_target_region_;

  std::memset(peer_border, 0, FACTION_COUNT);
  std::memset(peer_target_region, REGION_UNOWNED, FACTION_COUNT);

  const Faction& self = state.factions[faction_id];
  const uint16_t treasury = self.treasury;
  const uint16_t manpower = self.manpower;
  const uint8_t num_regions = self.num_regions;
  const uint8_t decadence = self.decadence;
  const uint8_t war_exhaustion = self.war_exhaustion;
  const uint8_t legitimacy = self.legitimacy;
  const uint16_t peace_ticks = self.peace_ticks;
  const uint16_t war_ticks = self.war_ticks;
  const uint8_t tech_level = self.tech_level;
  const uint8_t cap_region = self.capital_region;
  const uint8_t alive_flags = self.alive_flags;

  const int32_t boldness = self.traits[TraitIndex::BOLDNESS];
  const int32_t greed = self.traits[TraitIndex::GREED];
  const int32_t honor = self.traits[TraitIndex::HONOR];
  const int32_t zeal = self.traits[TraitIndex::ZEAL];
  const int32_t paranoia = self.traits[TraitIndex::PARANOIA];
  const int32_t curiosity = self.traits[TraitIndex::CURIOSITY];
  const int32_t rationality = self.traits[TraitIndex::RATIONALITY];
  const int32_t mercy = self.traits[TraitIndex::MERCY];

  const int32_t gov_cap = anti.governing_cap_base + clamp_int(asr32(rationality + 80, 5), 0, 5);

  uint8_t expand_region = REGION_UNOWNED;
  int32_t expand_score = -1;
  uint8_t lowest_fort_region = REGION_UNOWNED;
  int32_t lowest_fort_val = 256;
  int32_t total_unrest = 0;
  int32_t num_coastal = 0;
  bool has_portal = false;
  int32_t avg_border_fort = 0;
  int32_t border_owned_count = 0;

  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const Region& reg = state.regions[r];
    if (reg.owner_id != faction_id) continue;

    total_unrest += reg.unrest;
    if ((reg.biome_flags & RegionBiomeFlags::COAST) != 0u) num_coastal++;
    if ((reg.biome_flags & RegionBiomeFlags::PORTAL) != 0u) has_portal = true;

    const int32_t fort = reg.fortification;
    if (fort < lowest_fort_val) {
      lowest_fort_val = fort;
      lowest_fort_region = static_cast<uint8_t>(r);
    }

    bool is_border_owned = false;
    uint64_t m = reg.adj_mask;
    while (m != 0ULL) {
      const uint32_t n = static_cast<uint32_t>(__builtin_ctzll(m));
      m &= (m - 1ULL);
      if (n >= REGION_COUNT) continue;
      const uint8_t n_owner = state.regions[n].owner_id;
      if (n_owner == REGION_UNOWNED) {
        if (state.regions[n].climate_mod == 0u) {
          const int32_t p_score =
              static_cast<int32_t>(state.regions[n].prosperity) +
              (static_cast<int32_t>(state.regions[n].population) >> 1);
          if (p_score > expand_score) {
            expand_score = p_score;
            expand_region = static_cast<uint8_t>(n);
          }
        }
      } else if (n_owner != faction_id && n_owner < FACTION_COUNT) {
        is_border_owned = true;
        peer_border[n_owner] = 1u;
        if (peer_target_region[n_owner] == REGION_UNOWNED) {
          peer_target_region[n_owner] = static_cast<uint8_t>(n);
        }
      }
    }

    if (is_border_owned) {
      border_owned_count++;
      avg_border_fort += fort;
    }
  }

  if (border_owned_count > 0) {
    avg_border_fort = avg_border_fort / border_owned_count;
  } else {
    avg_border_fort = 40;
  }
  const int32_t avg_unrest = num_regions > 0 ? (total_unrest / static_cast<int32_t>(num_regions)) : 0;

  int32_t concurrent_wars = 0;
  bool has_border_peer = false;
  bool has_any_peer = false;
  bool has_hegemon_neighbor = false;
  bool has_strong_hostile_neighbor = false;

  uint8_t best_war_target = FACTION_NONE;
  int32_t best_war_target_score = -99999;
  uint8_t best_war_cause = CauseTag::BORDER_FEAR;

  uint8_t best_diplo_target = FACTION_NONE;
  int32_t best_diplo_score = -99999;

  uint8_t best_spy_target = FACTION_NONE;
  int32_t best_spy_score = -99999;

  int32_t max_target_grudge = 0;
  int32_t max_target_ae = 0;

  for (uint32_t p = 0; p < FACTION_COUNT; p++) {
    if (p == faction_id) continue;
    const uint8_t p_flags = state.factions[p].alive_flags;
    if ((p_flags & FactionAliveFlags::ALIVE) == 0u) continue;

    has_any_peer = true;
    const DiplomacySlot& ds = self.diplomacy[p];
    const bool at_war = (ds.truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u;
    const bool allied = (ds.truce_flags & DiplomacyTruceFlags::ALLIED) != 0u;
    const uint8_t truce = ds.truce_flags & DiplomacyTruceFlags::TRUCE_MASK;
    const int32_t opinion = ds.opinion;
    const int32_t grudge = ds.grudge;
    const int32_t ae = ds.ae_threat;
    const bool is_neighbor = peer_border[p] != 0u;
    const bool p_is_hegemon = (p_flags & FactionAliveFlags::HEGEMON) != 0u;
    const uint8_t p_regs = state.factions[p].num_regions;

    if (at_war) {
      concurrent_wars++;
    }

    if (is_neighbor) {
      has_border_peer = true;
      if (p_is_hegemon) has_hegemon_neighbor = true;
      if (opinion < -20 && p_regs >= num_regions) has_strong_hostile_neighbor = true;
      if (grudge > max_target_grudge) max_target_grudge = grudge;
      if (ae > max_target_ae) max_target_ae = ae;

      if (at_war || (truce == 0u && !allied)) {
        int32_t w_score = (grudge >> 1) + (ae >> 1) - opinion;
        uint8_t w_cause = CauseTag::BORDER_FEAR;
        if (grudge > 20 && (grudge >> 1) >= (ae >> 1)) w_cause = CauseTag::GRUDGE;
        if (p_is_hegemon) {
          w_score += 75;
          w_cause = CauseTag::HEGEMON_THREAT;
        }
        if (at_war) {
          w_score += 45;
          if (w_cause == CauseTag::BORDER_FEAR) w_cause = CauseTag::RECENT_WIN_BIAS;
        }
        if (p_regs <= num_regions) w_score += 20;
        for (uint32_t l = 0; l < 4u; l++) {
          const uint8_t lm_reg = state.header.reserved[l * 4u + 0u];
          const uint8_t lm_kind = state.header.reserved[l * 4u + 1u];
          if (lm_kind != 0u && lm_reg < REGION_COUNT && state.regions[lm_reg].owner_id == p) {
            w_score += 25;
            break;
          }
        }
        if (w_score > best_war_target_score) {
          best_war_target_score = w_score;
          best_war_target = static_cast<uint8_t>(p);
          best_war_cause = w_cause;
        }
      }

      if (!allied) {
        const int32_t s_score = (p_is_hegemon ? 60 : 0) + grudge - opinion +
                                (state.factions[p].tech_level > tech_level ? 25 : 0);
        if (s_score > best_spy_score) {
          best_spy_score = s_score;
          best_spy_target = static_cast<uint8_t>(p);
        }
      }
    }

    if (!at_war) {
      const int32_t d_score = opinion + (is_neighbor ? 25 : 0) +
                              (state.factions[p].tech_level > tech_level ? 20 : 0) - grudge;
      if (d_score > best_diplo_score) {
        best_diplo_score = d_score;
        best_diplo_target = static_cast<uint8_t>(p);
      }
    }
  }
  (void)max_target_ae;

  // --- Score 6 Macro Actions ---
  // 0: WAR_RAID
  {
    int32_t best_term = -999;
    uint8_t best_cause = best_war_cause;
    int32_t s = 0;

    const int32_t c_bold = asr32(boldness, 2);
    if (c_bold > best_term) {
      best_term = c_bold;
      best_cause = best_war_cause;
    }
    s += c_bold;

    const int32_t c_peace =
        peace_ticks >= anti.peace_boredom_ticks
            ? 45 + clamp_int((static_cast<int32_t>(peace_ticks) - anti.peace_boredom_ticks) >> 1, 0, 75)
            : 0;
    if (c_peace > best_term) {
      best_term = c_peace;
      best_cause = CauseTag::PEACE_BOREDOM;
    }
    s += c_peace;

    const int32_t c_grudge = max_target_grudge >> 1;
    if (c_grudge > best_term) {
      best_term = c_grudge;
      best_cause = best_war_cause;
    }
    s += c_grudge;

    const int32_t c_heg = has_hegemon_neighbor ? 75 : 0;
    if (c_heg > best_term) {
      best_term = c_heg;
      best_cause = CauseTag::HEGEMON_THREAT;
    }
    s += c_heg;

    const int32_t c_greed = greed > 0 ? (greed >> 1) : 0;
    if (c_greed > best_term) {
      best_term = c_greed;
      best_cause = CauseTag::GOLD_GREED;
    }
    s += c_greed;

    const int32_t c_zeal = zeal > 20 ? (zeal >> 1) : 0;
    if (c_zeal > best_term) {
      best_term = c_zeal;
      best_cause = CauseTag::ZEAL_HERESY;
    }
    s += c_zeal;

    const int32_t c_bias = asr32(self.bandit_bias[MacroAction::WAR_RAID], 4);
    if (c_bias >= 12 && c_bias > best_term) {
      best_term = c_bias;
      best_cause = CauseTag::RECENT_WIN_BIAS;
    }
    s += c_bias;

    s -= war_exhaustion >> 1;
    if (war_ticks > anti.war_boredom_ticks) s -= 45;
    if ((alive_flags & FactionAliveFlags::HEROIC_AGE) != 0u) s += 30;
    if ((alive_flags & FactionAliveFlags::DARK_AGE) != 0u) s -= 25;
    s -= static_cast<int32_t>(self.action_cd[MacroAction::WAR_RAID]) * 18;
    if (concurrent_wars >= 1) s -= 45;
    if (concurrent_wars == 0) {
      s -= static_cast<int32_t>(self.action_cd[7]) * 8;
    }

    scores[MacroAction::WAR_RAID] = s;
    causes[MacroAction::WAR_RAID] = best_cause;
  }

  // 1: FORTIFY_ISOLATE
  {
    int32_t best_term = -999;
    uint8_t best_cause = CauseTag::BORDER_FEAR;
    int32_t s = 18;

    const int32_t c_para = asr32(paranoia, 1) + (has_strong_hostile_neighbor ? 45 : 0) +
                           (avg_border_fort < 40 ? 25 : 0);
    if (c_para > best_term) {
      best_term = c_para;
      best_cause = CauseTag::BORDER_FEAR;
    }
    s += c_para;

    // A tired realm leans toward its walls, but not so hard it stops fighting at all (1.12).
    const int32_t c_we = war_exhaustion >> 2;
    if (c_we > best_term) {
      best_term = c_we;
      best_cause = CauseTag::WAR_EXHAUSTION;
    }
    s += c_we;

    const int32_t c_heg = has_hegemon_neighbor ? 40 : 0;
    if (c_heg > best_term) {
      best_term = c_heg;
      best_cause = CauseTag::HEGEMON_THREAT;
    }
    s += c_heg;

    const int32_t c_bias = asr32(self.bandit_bias[MacroAction::FORTIFY_ISOLATE], 4);
    if (c_bias >= 18 && c_bias > best_term) {
      best_term = c_bias;
      best_cause = CauseTag::RECENT_WIN_BIAS;
    }
    s += c_bias;
    s -= static_cast<int32_t>(self.action_cd[MacroAction::FORTIFY_ISOLATE]) * 18;

    scores[MacroAction::FORTIFY_ISOLATE] = s;
    causes[MacroAction::FORTIFY_ISOLATE] = best_cause;
  }

  // 2: TRADE_DIPLO
  {
    int32_t best_term = -999;
    uint8_t best_cause = CauseTag::GOLD_GREED;
    int32_t s = 40;

    const int32_t c_greed = asr32(greed, 1) + (treasury < 300 ? 45 : 15);
    if (c_greed > best_term) {
      best_term = c_greed;
      best_cause = CauseTag::GOLD_GREED;
    }
    s += c_greed;

    const int32_t c_foreign = asr32(curiosity, 1) + (has_portal ? 35 : num_coastal * 6);
    if (c_foreign > best_term) {
      best_term = c_foreign;
      best_cause = CauseTag::FOREIGN_CONTACT;
    }
    s += c_foreign;

    const int32_t c_we = (war_exhaustion >> 1) + (mercy > 0 ? (mercy >> 2) : 0);
    if (c_we > best_term) {
      best_term = c_we;
      best_cause = CauseTag::WAR_EXHAUSTION;
    }
    s += c_we;

    const int32_t c_bias = asr32(self.bandit_bias[MacroAction::TRADE_DIPLO], 4);
    if (c_bias >= 18 && c_bias > best_term) {
      best_term = c_bias;
      best_cause = CauseTag::RECENT_WIN_BIAS;
    }
    s += c_bias;
    s -= static_cast<int32_t>(self.action_cd[MacroAction::TRADE_DIPLO]) * 18;

    scores[MacroAction::TRADE_DIPLO] = s;
    causes[MacroAction::TRADE_DIPLO] = best_cause;
  }

  // 3: EXPAND_SETTLE
  {
    int32_t best_term = -999;
    uint8_t best_cause = CauseTag::GOLD_GREED;
    int32_t s = 35;

    const int32_t c_exp = expand_region != REGION_UNOWNED ? (num_regions < gov_cap ? 90 : 30) : 0;
    if (c_exp > best_term) {
      best_term = c_exp;
      best_cause = CauseTag::GOLD_GREED;
    }
    s += c_exp;

    const int32_t c_season = state.header.global_season == GlobalSeason::PLENTY ? 25 : 0;
    if (c_season > best_term) {
      best_term = c_season;
      best_cause = CauseTag::FAMINE_DESPERATION;
    }
    s += c_season;

    const int32_t c_cur = asr32(curiosity, 1);
    if (c_cur > best_term) {
      best_term = c_cur;
      best_cause = CauseTag::FOREIGN_CONTACT;
    }
    s += c_cur;

    const int32_t c_bias = asr32(self.bandit_bias[MacroAction::EXPAND_SETTLE], 4);
    if (c_bias >= 18 && c_bias > best_term) {
      best_term = c_bias;
      best_cause = CauseTag::RECENT_WIN_BIAS;
    }
    s += c_bias;
    if (num_regions >= gov_cap + 3) s -= 40;
    s -= static_cast<int32_t>(self.action_cd[MacroAction::EXPAND_SETTLE]) * 18;

    scores[MacroAction::EXPAND_SETTLE] = s;
    causes[MacroAction::EXPAND_SETTLE] = best_cause;
  }

  // 4: SUBVERT_SPY
  {
    int32_t best_term = -999;
    uint8_t best_cause = CauseTag::BORDER_FEAR;
    int32_t s = 25;

    const int32_t c_para = asr32(paranoia, 1) + asr32(80 - honor, 2);
    if (c_para > best_term) {
      best_term = c_para;
      best_cause = CauseTag::BORDER_FEAR;
    }
    s += c_para;

    const int32_t c_heg = has_hegemon_neighbor ? 55 : 0;
    if (c_heg > best_term) {
      best_term = c_heg;
      best_cause = CauseTag::HEGEMON_THREAT;
    }
    s += c_heg;

    const int32_t c_grudge = max_target_grudge >> 2;
    if (c_grudge > best_term) {
      best_term = c_grudge;
      best_cause = CauseTag::GRUDGE;
    }
    s += c_grudge;

    const int32_t c_bias = asr32(self.bandit_bias[MacroAction::SUBVERT_SPY], 4);
    if (c_bias >= 18 && c_bias > best_term) {
      best_term = c_bias;
      best_cause = CauseTag::RECENT_WIN_BIAS;
    }
    s += c_bias;
    s -= static_cast<int32_t>(self.action_cd[MacroAction::SUBVERT_SPY]) * 18;

    scores[MacroAction::SUBVERT_SPY] = s;
    causes[MacroAction::SUBVERT_SPY] = best_cause;
  }

  // 5: FESTIVAL_REFORM
  {
    int32_t best_term = -999;
    uint8_t best_cause = CauseTag::DECADENCE_ROT;
    int32_t s = 25;

    const int32_t c_dec = (decadence >> 1) + avg_unrest;
    if (c_dec > best_term) {
      best_term = c_dec;
      best_cause = CauseTag::DECADENCE_ROT;
    }
    s += c_dec;

    const int32_t c_legit = legitimacy < 180 ? ((180 - legitimacy) >> 1) : 0;
    if (c_legit > best_term) {
      best_term = c_legit;
      best_cause = CauseTag::SUCCESSION_CRISIS;
    }
    s += c_legit;

    const int32_t c_zeal = zeal > 0 ? (zeal >> 1) : 0;
    if (c_zeal > best_term) {
      best_term = c_zeal;
      best_cause = CauseTag::ZEAL_HERESY;
    }
    s += c_zeal;

    const int32_t c_bias = asr32(self.bandit_bias[MacroAction::FESTIVAL_REFORM], 4);
    if (c_bias >= 18 && c_bias > best_term) {
      best_term = c_bias;
      best_cause = CauseTag::RECENT_WIN_BIAS;
    }
    s += c_bias;
    s -= static_cast<int32_t>(self.action_cd[MacroAction::FESTIVAL_REFORM]) * 18;

    scores[MacroAction::FESTIVAL_REFORM] = s;
    causes[MacroAction::FESTIVAL_REFORM] = best_cause;
  }

  // --- Binary Veto Mask ---
  uint32_t veto_mask = 0u;
  const bool target_at_war =
      best_war_target != FACTION_NONE &&
      (self.diplomacy[best_war_target].truce_flags & DiplomacyTruceFlags::AT_WAR) != 0u;
  if (!has_border_peer || best_war_target == FACTION_NONE || manpower < 140u ||
      (!target_at_war && (concurrent_wars >= 2 || self.action_cd[7] > 0u))) {
    veto_mask |= 1u << MacroAction::WAR_RAID;
  }
  if (treasury < 45u || lowest_fort_region == REGION_UNOWNED) {
    veto_mask |= 1u << MacroAction::FORTIFY_ISOLATE;
  }
  if (!has_any_peer || best_diplo_target == FACTION_NONE) {
    veto_mask |= 1u << MacroAction::TRADE_DIPLO;
  }
  if (expand_region == REGION_UNOWNED || treasury < 55u || manpower < 100u) {
    veto_mask |= 1u << MacroAction::EXPAND_SETTLE;
  }
  if (treasury < 50u || !has_border_peer || best_spy_target == FACTION_NONE) {
    veto_mask |= 1u << MacroAction::SUBVERT_SPY;
  }
  if (treasury < 60u) {
    veto_mask |= 1u << MacroAction::FESTIVAL_REFORM;
  }

  if (veto_mask == 0x3Fu) {
    veto_mask &= ~(1u << MacroAction::TRADE_DIPLO);
  }

  // --- Temperature Modulation & Boltzmann Sampling ---
  const int32_t stress = (war_exhaustion >> 4) + (avg_unrest >> 5);
  const int32_t temp = clamp_int(
      ai_cfg.softmax_temp_base - asr32(rationality, 4) + (stress >> 1),
      ai_cfg.softmax_temp_min,
      ai_cfg.softmax_temp_max);

  const int32_t arm = sample_softmax(scores, 6, veto_mask, temp, prng);
  if (arm < 0) {
    return;
  }

  const uint8_t chosen_cause = causes[arm];
  state.factions[faction_id].action_cd[arm] = static_cast<uint8_t>(ai_cfg.action_cooldown_base);

  // --- Execute Chosen Action & Compute Integer Payoff ---
  int32_t reward = 0;

  if (arm == MacroAction::WAR_RAID) {
    const uint8_t target = best_war_target;
    const uint8_t tf_a = state.factions[faction_id].diplomacy[target].truce_flags;
    const uint8_t tf_b = state.factions[target].diplomacy[faction_id].truce_flags;
    const bool already_war = (tf_a & DiplomacyTruceFlags::AT_WAR) != 0u;

    if (!already_war) {
      state.factions[faction_id].diplomacy[target].truce_flags = static_cast<uint8_t>(
          (tf_a & ~(DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::TRUCE_MASK)) |
          DiplomacyTruceFlags::AT_WAR);
      state.factions[target].diplomacy[faction_id].truce_flags = static_cast<uint8_t>(
          (tf_b & ~(DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::TRUCE_MASK)) |
          DiplomacyTruceFlags::AT_WAR);
      state.factions[faction_id].peace_ticks = 0u;
      state.factions[target].peace_ticks = 0u;
      state.factions[faction_id].action_cd[7] = 36u;
      state.factions[faction_id].diplomacy[target].opinion =
          sat_add_i8(state.factions[faction_id].diplomacy[target].opinion, -35);
      state.factions[target].diplomacy[faction_id].opinion =
          sat_add_i8(state.factions[target].diplomacy[faction_id].opinion, -45);
      state.factions[target].diplomacy[faction_id].grudge =
          sat_add_u8(state.factions[target].diplomacy[faction_id].grudge, 20);

      for (uint32_t p = 0; p < FACTION_COUNT; p++) {
        if (p != faction_id && (state.factions[p].alive_flags & FactionAliveFlags::ALIVE) != 0u) {
          const int32_t ae_gain = peer_border[p] != 0u ? 7 : 3;
          state.factions[p].diplomacy[faction_id].ae_threat =
              sat_add_u8(state.factions[p].diplomacy[faction_id].ae_threat, ae_gain);
        }
      }

      const uint8_t target_reg = peer_target_region[target] != REGION_UNOWNED
                                     ? peer_target_region[target]
                                     : state.factions[target].capital_region;
      emit_milestone_event(state,
                           engine.events,
                           engine.last_faction_event_,
                           EventType::WAR_DECLARED,
                           8,
                           chosen_cause,
                           faction_id,
                           target,
                           target_reg,
                           static_cast<int16_t>(manpower),
                           static_cast<int16_t>(state.factions[target].manpower));

      // Defensive Alliance Call-to-Arms: up to 2 bordering allies of target join against aggressor
      int32_t allies_joined = 0;
      for (uint32_t p = 0; p < FACTION_COUNT && allies_joined < 2; p++) {
        if (p == faction_id || p == target) continue;
        if ((state.factions[p].alive_flags & FactionAliveFlags::ALIVE) == 0u) continue;
        if (peer_border[p] == 0u) continue;
        const uint8_t t_ally = state.factions[target].diplomacy[p].truce_flags;
        if ((t_ally & DiplomacyTruceFlags::ALLIED) == 0u) continue;
        const uint8_t p_vs_atk = state.factions[p].diplomacy[faction_id].truce_flags;
        if ((p_vs_atk & (DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::AT_WAR)) != 0u) {
          continue;
        }
        if (state.factions[p].war_exhaustion >= 90u || state.factions[p].manpower < 180u) continue;

        const uint8_t atk_vs_p = state.factions[faction_id].diplomacy[p].truce_flags;
        state.factions[p].diplomacy[faction_id].truce_flags = static_cast<uint8_t>(
            (p_vs_atk & ~(DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::TRUCE_MASK)) |
            DiplomacyTruceFlags::AT_WAR);
        state.factions[faction_id].diplomacy[p].truce_flags = static_cast<uint8_t>(
            (atk_vs_p & ~(DiplomacyTruceFlags::ALLIED | DiplomacyTruceFlags::TRUCE_MASK)) |
            DiplomacyTruceFlags::AT_WAR);
        state.factions[p].peace_ticks = 0u;
        state.factions[p].diplomacy[faction_id].opinion =
            sat_add_i8(state.factions[p].diplomacy[faction_id].opinion, -25);
        const uint8_t ally_cause =
            state.factions[p].diplomacy[faction_id].grudge > 20u ? CauseTag::GRUDGE
                                                                 : CauseTag::BORDER_FEAR;
        emit_milestone_event(state,
                             engine.events,
                             engine.last_faction_event_,
                             EventType::WAR_DECLARED,
                             8,
                             ally_cause,
                             static_cast<uint8_t>(p),
                             faction_id,
                             state.factions[faction_id].capital_region,
                             static_cast<int16_t>(state.factions[p].manpower),
                             static_cast<int16_t>(manpower));
        allies_joined++;
      }

      reward = 55;
    } else {
      constexpr int32_t raid_cost = 35;
      state.factions[faction_id].manpower = sat_sub_u16(manpower, raid_cost);
      const uint8_t t_reg = peer_target_region[target];
      if (t_reg != REGION_UNOWNED) {
        const int32_t loot = clamp_int(state.regions[t_reg].prosperity >> 5, 10, 45);
        state.factions[faction_id].treasury = sat_add_u16(treasury, loot);
        state.regions[t_reg].garrison = sat_sub_u8(state.regions[t_reg].garrison, 4);
        reward = 45 + (loot >> 1);
      } else {
        reward = 20;
      }
    }
  } else if (arm == MacroAction::FORTIFY_ISOLATE) {
    state.factions[faction_id].treasury = sat_sub_u16(treasury, 30);
    // Walls are built up to FORTIFY_WALL_CAP, not to 255 (tasks.md 1.14).
    const uint8_t fort = state.regions[lowest_fort_region].fortification;
    if (fort < FORTIFY_WALL_CAP) {
      state.regions[lowest_fort_region].fortification =
          static_cast<uint8_t>(fort + 8u > FORTIFY_WALL_CAP ? FORTIFY_WALL_CAP : fort + 8u);
    }
    state.regions[lowest_fort_region].garrison =
        sat_add_u8(state.regions[lowest_fort_region].garrison, 10);
    // Rest only recovers exhaustion in peace (tasks.md 1.12): at war it keeps building.
    if (war_ticks == 0u) state.factions[faction_id].war_exhaustion = sat_sub_u8(war_exhaustion, 5);
    reward = 40;
  } else if (arm == MacroAction::TRADE_DIPLO) {
    const int32_t trade_gain = 35 + num_coastal * 7 + (has_portal ? 15 : 0);
    state.factions[faction_id].treasury = sat_add_u16(treasury, trade_gain);
    const uint8_t peer = best_diplo_target;
    if (peer != FACTION_NONE) {
      const int8_t next_op = sat_add_i8(state.factions[faction_id].diplomacy[peer].opinion, 8);
      state.factions[faction_id].diplomacy[peer].opinion = next_op;
      state.factions[peer].diplomacy[faction_id].opinion =
          sat_add_i8(state.factions[peer].diplomacy[faction_id].opinion, 6);
      state.factions[faction_id].diplomacy[peer].grudge =
          sat_sub_u8(state.factions[faction_id].diplomacy[peer].grudge, 5);

      const uint8_t tf_a = state.factions[faction_id].diplomacy[peer].truce_flags;
      if (next_op >= 55 &&
          (tf_a & (DiplomacyTruceFlags::AT_WAR | DiplomacyTruceFlags::ALLIED)) == 0u) {
        const uint8_t tf_b = state.factions[peer].diplomacy[faction_id].truce_flags;
        state.factions[faction_id].diplomacy[peer].truce_flags =
            static_cast<uint8_t>(tf_a | DiplomacyTruceFlags::ALLIED);
        state.factions[peer].diplomacy[faction_id].truce_flags =
            static_cast<uint8_t>(tf_b | DiplomacyTruceFlags::ALLIED);
      }

      const uint8_t peer_tech = state.factions[peer].tech_level;
      if (peer_tech > tech_level + 2u && prng.next_bounded(4u) == 0u) {
        const uint8_t next_tech = sat_add_u8(tech_level, 1);
        state.factions[faction_id].tech_level = next_tech;
        if (static_cast<int32_t>(peer_tech) - static_cast<int32_t>(tech_level) >= 4) {
          emit_milestone_event(state,
                               engine.events,
                               engine.last_faction_event_,
                               EventType::TECH_REVERSE_ENGINEERED,
                               7,
                               chosen_cause,
                               faction_id,
                               peer,
                               cap_region,
                               static_cast<int16_t>(next_tech),
                               static_cast<int16_t>(peer_tech));
        }
      }
    }
    reward = 50;
  } else if (arm == MacroAction::EXPAND_SETTLE) {
    state.factions[faction_id].treasury = sat_sub_u16(treasury, 40);
    state.factions[faction_id].manpower = sat_sub_u16(manpower, 80);
    state.regions[expand_region].owner_id = faction_id;
    if (state.regions[expand_region].core_owner_id == REGION_UNOWNED) {
      state.regions[expand_region].core_owner_id = faction_id;
    }
    state.regions[expand_region].garrison = 25u;
    state.regions[expand_region].separatism = 15u;
    state.regions[expand_region].unrest = 5u;
    for (int axis = 0; axis < 4; axis++) {
      state.regions[expand_region].culture[axis] = state.factions[faction_id].culture[axis];
    }
    state.factions[faction_id].num_regions = sat_add_u8(num_regions, 1);
    state.factions[faction_id].era_score = sat_add_i16(state.factions[faction_id].era_score, 6);
    reward = 75;
  } else if (arm == MacroAction::SUBVERT_SPY) {
    state.factions[faction_id].treasury = sat_sub_u16(treasury, 35);
    const uint8_t target = best_spy_target;
    const uint8_t t_reg = peer_target_region[target];
    if (t_reg != REGION_UNOWNED) {
      state.regions[t_reg].unrest = sat_add_u8(state.regions[t_reg].unrest, 18);
      state.regions[t_reg].garrison = sat_sub_u8(state.regions[t_reg].garrison, 10);
      state.factions[target].legitimacy = sat_sub_u8(state.factions[target].legitimacy, 4);
      state.factions[target].diplomacy[faction_id].opinion =
          sat_add_i8(state.factions[target].diplomacy[faction_id].opinion, -10);

      const uint8_t target_tech = state.factions[target].tech_level;
      if (target_tech > tech_level + 2u && prng.next_bounded(4u) == 0u) {
        const uint8_t next_tech = sat_add_u8(tech_level, 1);
        state.factions[faction_id].tech_level = next_tech;
        emit_milestone_event(state,
                             engine.events,
                             engine.last_faction_event_,
                             EventType::TECH_REVERSE_ENGINEERED,
                             7,
                             chosen_cause,
                             faction_id,
                             target,
                             t_reg,
                             static_cast<int16_t>(next_tech),
                             static_cast<int16_t>(target_tech));
      }
      reward = 45;
    } else {
      reward = -10;
    }
  } else {
    state.factions[faction_id].treasury = sat_sub_u16(treasury, 45);
    state.factions[faction_id].decadence = sat_sub_u8(decadence, 8);
    state.factions[faction_id].legitimacy = sat_add_u8(legitimacy, 10);
    if (war_ticks == 0u) state.factions[faction_id].war_exhaustion = sat_sub_u8(war_exhaustion, 8);
    const uint16_t next_renown = sat_add_u16(state.factions[faction_id].renown, 10);
    state.factions[faction_id].renown = next_renown;
    const int16_t next_era_score = sat_add_i16(state.factions[faction_id].era_score, 8);
    state.factions[faction_id].era_score = next_era_score;

    for (uint32_t r = 0; r < REGION_COUNT; r++) {
      if (state.regions[r].owner_id == faction_id) {
        state.regions[r].unrest = sat_sub_u8(state.regions[r].unrest, 8);
      }
    }

    if (prng.next_bounded(140u) == 0u) {
      const bool is_golden_or_heroic =
          (alive_flags & (FactionAliveFlags::GOLDEN_AGE | FactionAliveFlags::HEROIC_AGE)) != 0u;
      emit_milestone_event(state,
                           engine.events,
                           engine.last_faction_event_,
                           EventType::RELIC_FORGED,
                           is_golden_or_heroic ? 12 : 8,
                           chosen_cause,
                           faction_id,
                           FACTION_NONE,
                           cap_region,
                           static_cast<int16_t>(next_renown),
                           next_era_score);
      engine.try_found_landmark(cap_region, LandmarkKind::SACRED_SANCTUARY, faction_id);
      reward = 85;
    } else {
      reward = 55;
    }
  }

  // --- Q8.8 EWMA Bandit Bias Update (centered around neutral baseline 50) ---
  const int32_t alpha = ai_cfg.bandit_ewma_alpha_q8;
  const int32_t centered_reward = reward - 50;
  const int32_t old_bias = state.factions[faction_id].bandit_bias[arm];
  const int32_t new_bias = asr32(old_bias * (256 - alpha) + (centered_reward << 4) * alpha, 8);
  state.factions[faction_id].bandit_bias[arm] = clamp_i16(new_bias);
}

} // namespace sim_core
