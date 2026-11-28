#include "sim_core/worldgen.hpp"

#include <cstring>

#include "sim_core/constants.hpp"
#include "sim_core/math.hpp"

namespace sim_core {

namespace {

int32_t dist_sq(int32_t x1, int32_t y1, int32_t x2, int32_t y2) {
  const int32_t dx = x1 - x2;
  const int32_t dy = y1 - y2;
  return dx * dx + dy * dy;
}

bool has_neighbor(const WorldState& state, uint32_t r, uint32_t neighbor_id) {
  return (state.regions[r].adj_mask & (1ULL << neighbor_id)) != 0ULL;
}

void set_neighbor(WorldState& state, uint32_t r, uint32_t neighbor_id, bool connected) {
  if (connected) {
    state.regions[r].adj_mask |= (1ULL << neighbor_id);
  } else {
    state.regions[r].adj_mask &= ~(1ULL << neighbor_id);
  }
}

uint32_t bfs_mark_connected(const WorldState& state,
                            uint32_t start_node,
                            uint8_t visited[REGION_COUNT],
                            uint8_t queue[REGION_COUNT]) {
  std::memset(visited, 0, REGION_COUNT);
  uint32_t head = 0;
  uint32_t tail = 0;
  visited[start_node] = 1u;
  queue[tail++] = static_cast<uint8_t>(start_node);

  while (head < tail) {
    const uint32_t u = queue[head++];
    uint64_t m = state.regions[u].adj_mask;
    while (m != 0ULL) {
      const uint32_t bit = static_cast<uint32_t>(__builtin_ctzll(m));
      m &= (m - 1ULL);
      if (bit < REGION_COUNT && visited[bit] == 0u) {
        visited[bit] = 1u;
        queue[tail++] = static_cast<uint8_t>(bit);
      }
    }
  }
  return tail;
}

} // namespace

void generate_world(WorldState& state,
                    Xoshiro128PP& prng,
                    const BalanceConfig& config,
                    uint32_t seed,
                    uint32_t board_id) {
  int16_t xs[REGION_COUNT]{};
  int16_t ys[REGION_COUNT]{};
  uint8_t flags[REGION_COUNT]{};
  uint8_t visited[REGION_COUNT]{};
  uint8_t queue[REGION_COUNT]{};
  int16_t capitals[FACTION_COUNT]{};
  int16_t portals[8]{};
  uint8_t coast_list[REGION_COUNT]{};

  std::memset(&state, 0, sizeof(WorldState));
  state.header.world_seed = seed;
  state.header.board_id = board_id;
  state.header.tick = 0u;
  state.header.era_id = WorldEra::AGE_OF_LEGENDS;
  state.header.global_season = GlobalSeason::PLENTY;
  state.header.era_ticks = 0u;
  state.header.season_ticks = 0u;
  state.header.storyteller_chaos = 128u;
  state.header.world_age_hr = 0u;
  state.header.total_annals = 0u;

  prng.seed_from_u32(seed);

  // 1. 48 Blue-Noise / Jittered 8x6 Grid Points inside [75..925] x [75..925]
  constexpr int32_t min_dist_sq = 8100;
  for (uint32_t gy = 0; gy < 6; gy++) {
    for (uint32_t gx = 0; gx < 8; gx++) {
      const uint32_t r = gy * 8u + gx;
      const int32_t cell_x = 75 + static_cast<int32_t>(gx) * 106;
      const int32_t cell_y = 75 + static_cast<int32_t>(gy) * 141;
      int32_t best_x = cell_x + 53;
      int32_t best_y = cell_y + 70;
      int32_t best_min_d2 = -1;
      bool accepted = false;

      for (int attempt = 0; attempt < 32; attempt++) {
        const int32_t cx = cell_x + 8 + static_cast<int32_t>(prng.next_bounded(90u));
        const int32_t cy = cell_y + 10 + static_cast<int32_t>(prng.next_bounded(121u));

        int32_t local_min_d2 = 0x7FFFFFFF;
        for (uint32_t prev = 0; prev < r; prev++) {
          const int32_t d2 = dist_sq(cx, cy, xs[prev], ys[prev]);
          if (d2 < local_min_d2) {
            local_min_d2 = d2;
          }
        }

        if (r == 0 || local_min_d2 >= min_dist_sq) {
          best_x = cx;
          best_y = cy;
          accepted = true;
          break;
        }
        if (local_min_d2 > best_min_d2) {
          best_min_d2 = local_min_d2;
          best_x = cx;
          best_y = cy;
        }
      }

      if (!accepted && best_min_d2 < 0) {
        best_x = cell_x + 53;
        best_y = cell_y + 70;
      }

      xs[r] = static_cast<int16_t>(best_x);
      ys[r] = static_cast<int16_t>(best_y);
      state.regions[r].coord_x = xs[r];
      state.regions[r].coord_y = ys[r];

      if (gx == 0 || gx == 7 || gy == 0 || gy == 5) {
        flags[r] |= RegionBiomeFlags::COAST;
      }
    }
  }

  // 2. Planar Gabriel Graph Edges
  for (uint32_t u = 0; u < REGION_COUNT; u++) {
    const int32_t ux = xs[u];
    const int32_t uy = ys[u];
    for (uint32_t v = u + 1; v < REGION_COUNT; v++) {
      const int32_t vx = xs[v];
      const int32_t vy = ys[v];
      bool is_gabriel = true;
      for (uint32_t w = 0; w < REGION_COUNT; w++) {
        if (w == u || w == v) {
          continue;
        }
        const int32_t wx = xs[w];
        const int32_t wy = ys[w];
        const int32_t dot = (wx - ux) * (wx - vx) + (wy - uy) * (wy - vy);
        if (dot < 0) {
          is_gabriel = false;
          break;
        }
      }
      if (is_gabriel) {
        set_neighbor(state, u, v, true);
        set_neighbor(state, v, u, true);
      }
    }
  }

  // Verify 100% single-component connectivity via integer BFS
  while (bfs_mark_connected(state, 0u, visited, queue) < REGION_COUNT) {
    uint32_t best_u = 0;
    uint32_t best_v = 0;
    int32_t best_d2 = 0x7FFFFFFF;
    for (uint32_t u = 0; u < REGION_COUNT; u++) {
      if (visited[u] == 0u) continue;
      for (uint32_t v = 0; v < REGION_COUNT; v++) {
        if (visited[v] != 0u) continue;
        const int32_t d2 = dist_sq(xs[u], ys[u], xs[v], ys[v]);
        if (d2 < best_d2) {
          best_d2 = d2;
          best_u = u;
          best_v = v;
        }
      }
    }
    set_neighbor(state, best_u, best_v, true);
    set_neighbor(state, best_v, best_u, true);
  }

  // 3. Coastal Portals (4..6 spaced coastal nodes)
  uint32_t coast_count = 0;
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    if ((flags[r] & RegionBiomeFlags::COAST) != 0u) {
      coast_list[coast_count++] = static_cast<uint8_t>(r);
    }
  }
  const uint32_t num_portals = 4u + prng.next_bounded(3u);
  const uint32_t first_portal = coast_list[prng.next_bounded(coast_count)];
  portals[0] = static_cast<int16_t>(first_portal);
  flags[first_portal] |= RegionBiomeFlags::PORTAL;

  for (uint32_t p = 1; p < num_portals; p++) {
    int32_t best_node = -1;
    int32_t best_score = -1;
    for (uint32_t ci = 0; ci < coast_count; ci++) {
      const uint32_t cand = coast_list[ci];
      if ((flags[cand] & RegionBiomeFlags::PORTAL) != 0u) continue;
      int32_t min_d2 = 0x7FFFFFFF;
      for (uint32_t q = 0; q < p; q++) {
        const int32_t d2 = dist_sq(xs[cand], ys[cand], xs[portals[q]], ys[portals[q]]);
        if (d2 < min_d2) min_d2 = d2;
      }
      if (min_d2 > best_score) {
        best_score = min_d2;
        best_node = static_cast<int32_t>(cand);
      }
    }
    if (best_node >= 0) {
      portals[p] = static_cast<int16_t>(best_node);
      flags[best_node] |= RegionBiomeFlags::PORTAL;
    }
  }

  // 4. Mountain Clusters (2..3 interior seeds + 1..2 neighbors)
  const uint32_t mtn_seeds = 2u + prng.next_bounded(2u);
  for (uint32_t m = 0; m < mtn_seeds; m++) {
    const uint32_t gx = 1u + prng.next_bounded(6u);
    const uint32_t gy = 1u + prng.next_bounded(4u);
    const uint32_t seed_node = gy * 8u + gx;
    flags[seed_node] |= RegionBiomeFlags::MTN;
    uint32_t added = 0;
    for (uint32_t n = 0; n < REGION_COUNT && added < 2u; n++) {
      if (has_neighbor(state, seed_node, n) && (flags[n] & RegionBiomeFlags::COAST) == 0u) {
        if (prng.next_bounded(2u) == 0u || added == 0u) {
          flags[n] |= RegionBiomeFlags::MTN;
          added++;
        }
      }
    }
  }

  // 5. Interior-to-Coast River Chains (2..3 rivers)
  const uint32_t num_rivers = 2u + prng.next_bounded(2u);
  for (uint32_t rv = 0; rv < num_rivers; rv++) {
    uint32_t cur = (1u + prng.next_bounded(4u)) * 8u + (1u + prng.next_bounded(6u));
    for (int probe = 0; probe < 12; probe++) {
      const uint32_t cand = (1u + prng.next_bounded(4u)) * 8u + (1u + prng.next_bounded(6u));
      if ((flags[cand] & RegionBiomeFlags::MTN) != 0u) {
        cur = cand;
        break;
      }
    }
    flags[cur] |= RegionBiomeFlags::RIVER;
    for (int step = 0; step < 6; step++) {
      if ((flags[cur] & RegionBiomeFlags::COAST) != 0u) {
        break;
      }
      int32_t next_best = -1;
      int32_t best_dist_from_center = dist_sq(xs[cur], ys[cur], 500, 500);
      for (uint32_t n = 0; n < REGION_COUNT; n++) {
        if (!has_neighbor(state, cur, n)) continue;
        const int32_t d2 = dist_sq(xs[n], ys[n], 500, 500);
        if (d2 > best_dist_from_center) {
          best_dist_from_center = d2;
          next_best = static_cast<int32_t>(n);
        }
      }
      if (next_best < 0) break;
      cur = static_cast<uint32_t>(next_best);
      flags[cur] |= RegionBiomeFlags::RIVER;
    }
  }

  // 6. Biomes, Resources & Region Base Stats
  for (uint32_t r = 0; r < REGION_COUNT; r++) {
    const uint8_t f = flags[r];
    const int32_t x = xs[r];
    const int32_t y = ys[r];
    uint8_t biome;
    if ((f & RegionBiomeFlags::MTN) != 0u) {
      biome = prng.next_bounded(2u) == 0u ? BiomeType::HIGHLANDS : BiomeType::HILLS;
    } else if (y < 230) {
      biome = prng.next_bounded(3u) == 0u ? BiomeType::FOREST : BiomeType::TUNDRA;
    } else if (y > 760 && (f & RegionBiomeFlags::RIVER) == 0u) {
      biome = prng.next_bounded(3u) == 0u ? BiomeType::PLAINS : BiomeType::DESERT;
    } else if ((f & RegionBiomeFlags::RIVER) != 0u && x > 280 && x < 720 &&
               prng.next_bounded(3u) == 0u) {
      biome = BiomeType::SWAMP;
    } else {
      const uint32_t roll = prng.next_bounded(10u);
      biome = roll < 4u ? BiomeType::PLAINS : (roll < 8u ? BiomeType::FOREST : BiomeType::HILLS);
    }

    uint8_t res;
    const uint32_t r_roll = prng.next_bounded(10u);
    if ((f & RegionBiomeFlags::COAST) != 0u && r_roll < 4u) {
      res = ResourceType::FISH;
    } else if ((f & RegionBiomeFlags::MTN) != 0u) {
      res = r_roll < 4u ? ResourceType::IRON : (r_roll < 7u ? ResourceType::GOLD : ResourceType::STONE);
    } else if (biome == BiomeType::FOREST) {
      res = r_roll < 5u ? ResourceType::TIMBER : (r_roll < 8u ? ResourceType::SPICE : ResourceType::GRAIN);
    } else if (biome == BiomeType::DESERT) {
      res = r_roll < 4u ? ResourceType::SPICE : (r_roll < 7u ? ResourceType::GOLD : ResourceType::STONE);
    } else {
      res = r_roll < 5u ? ResourceType::GRAIN
                        : (r_roll < 7u ? ResourceType::TIMBER
                                       : (r_roll < 9u ? ResourceType::IRON : ResourceType::GOLD));
    }

    const uint16_t pop = static_cast<uint16_t>(prng.next_range(1500, 4500));
    const uint16_t prosp = static_cast<uint16_t>(prng.next_range(1000, 3000));
    const uint32_t fort_base = (f & RegionBiomeFlags::MTN) != 0u ? 25u : 10u;
    const uint8_t fort = static_cast<uint8_t>(fort_base + prng.next_bounded(21u));
    const uint8_t garrison = static_cast<uint8_t>(prng.next_range(20, 60));

    Region& reg = state.regions[r];
    reg.biome_flags = static_cast<uint8_t>((biome & RegionBiomeFlags::BIOME_MASK) | (f & 0xF0u));
    reg.resource_type = res;
    reg.population = pop;
    reg.prosperity = prosp;
    reg.fortification = fort;
    reg.garrison = garrison;
    reg.depletion = 0u;
    reg.plague_load = 0u;
    reg.unrest = 0u;
    reg.separatism = 0u;
    reg.climate_mod = 0u;
    reg.owner_id = REGION_UNOWNED;
    reg.core_owner_id = REGION_UNOWNED;
    reg.portal_peer_idx = PORTAL_UNPAIRED;
    for (int axis = 0; axis < 4; axis++) {
      reg.culture[axis] = static_cast<uint8_t>(prng.next_bounded(8u));
    }
  }

  // 7. Initial 6..8 Factions via greedy farthest-point capital placement
  for (uint32_t slot = 0; slot < 4u; slot++) {
    state.header.reserved[slot * 4u + 0u] = REGION_UNOWNED;
    state.header.reserved[slot * 4u + 1u] = 0u;
    state.header.reserved[slot * 4u + 2u] = FACTION_NONE;
    state.header.reserved[slot * 4u + 3u] = 0u;
  }
  state.header.reserved[16] = 0u; // temp_delta_c
  state.header.reserved[17] = 0u; // long_night_count

  const uint32_t num_init = 6u + prng.next_bounded(3u);
  const uint32_t first_cap = prng.next_bounded(REGION_COUNT);
  capitals[0] = static_cast<int16_t>(first_cap);

  for (uint32_t f = 1; f < num_init; f++) {
    int32_t best_r = -1;
    int32_t best_min_d2 = -1;
    for (uint32_t r = 0; r < REGION_COUNT; r++) {
      bool taken = false;
      for (uint32_t q = 0; q < f; q++) {
        if (capitals[q] == static_cast<int16_t>(r)) {
          taken = true;
          break;
        }
      }
      if (taken) continue;

      int32_t min_d2 = 0x7FFFFFFF;
      for (uint32_t q = 0; q < f; q++) {
        const int16_t c = capitals[q];
        const int32_t d2 = dist_sq(xs[r], ys[r], xs[c], ys[c]);
        if (d2 < min_d2) min_d2 = d2;
      }
      if (min_d2 > best_min_d2) {
        best_min_d2 = min_d2;
        best_r = static_cast<int32_t>(r);
      }
    }
    capitals[f] = static_cast<int16_t>(best_r);
  }

  const uint8_t hegemon_lives = static_cast<uint8_t>(config.anti_stagnation.hegemon_initial_lives);

  for (uint32_t f = 0; f < num_init; f++) {
    const uint32_t cap = static_cast<uint32_t>(capitals[f]);
    state.regions[cap].owner_id = static_cast<uint8_t>(f);
    state.regions[cap].core_owner_id = static_cast<uint8_t>(f);
    state.regions[cap].fortification = static_cast<uint8_t>(state.regions[cap].fortification + 15u);
    state.regions[cap].garrison = static_cast<uint8_t>(state.regions[cap].garrison + 25u);

    Faction& fac = state.factions[f];
    fac.alive_flags = FactionAliveFlags::ALIVE;
    fac.capital_region = static_cast<uint8_t>(cap);
    fac.treasury = static_cast<uint16_t>(prng.next_range(400, 1200));
    fac.manpower = static_cast<uint16_t>(prng.next_range(500, 1500));
    fac.renown = static_cast<uint16_t>(prng.next_range(15, 60));
    fac.peace_ticks = 0u;
    fac.war_ticks = 0u;
    fac.name_seed = static_cast<uint16_t>(prng.next_u32() & 0xFFFFu);
    fac.ruler_name_seed = static_cast<uint16_t>(prng.next_u32() & 0xFFFFu);
    fac.era_score = 0;
    fac.tech_level = static_cast<uint8_t>(prng.next_range(8, 20));
    fac.decadence = static_cast<uint8_t>(prng.next_range(0, 15));
    fac.war_exhaustion = 0u;
    fac.legitimacy = static_cast<uint8_t>(prng.next_range(160, 220));
    fac.ruler_age = static_cast<uint8_t>(prng.next_range(18, 38));
    fac.ruler_max_age = static_cast<uint8_t>(prng.next_range(55, 85));
    fac.hegemon_lives = hegemon_lives;
    fac.color_hue = static_cast<uint8_t>(((f * 256u) / num_init) & 0xFFu);
    fac.ideology = static_cast<uint8_t>(prng.next_bounded(8u));
    fac.dynasty_gen = 1u;
    fac.active_coalition_target = FACTION_NONE;
    fac.recent_uprising_cd = 0u;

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
      const uint8_t c_val = static_cast<uint8_t>(prng.next_bounded(8u));
      fac.culture[axis] = c_val;
      state.regions[cap].culture[axis] = c_val;
    }
  }

  // Assign 1-2 adjacent unowned provinces to each faction
  for (uint32_t f = 0; f < num_init; f++) {
    const uint32_t cap = static_cast<uint32_t>(capitals[f]);
    const uint32_t target_extra = 1u + prng.next_bounded(2u);
    uint32_t granted = 0;
    for (uint32_t n = 0; n < REGION_COUNT && granted < target_extra; n++) {
      if (!has_neighbor(state, cap, n)) continue;
      if (state.regions[n].owner_id != REGION_UNOWNED) continue;
      bool near_other_cap = false;
      for (uint32_t q = 0; q < num_init; q++) {
        if (q != f && capitals[q] == static_cast<int16_t>(n)) {
          near_other_cap = true;
          break;
        }
      }
      if (near_other_cap) continue;
      state.regions[n].owner_id = static_cast<uint8_t>(f);
      state.regions[n].core_owner_id = static_cast<uint8_t>(f);
      for (int axis = 0; axis < 4; axis++) {
        state.regions[n].culture[axis] = state.factions[f].culture[axis];
      }
      granted++;
    }
  }

  // Initialize bilateral opinions (-15..+15) and zero diplomacy slots
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    for (uint32_t peer = 0; peer < FACTION_COUNT; peer++) {
      DiplomacySlot& ds = state.factions[f].diplomacy[peer];
      ds.grudge = 0u;
      ds.ae_threat = 0u;
      ds.truce_flags = 0u;
      if (f == peer || f >= num_init || peer >= num_init) {
        ds.opinion = 0;
      } else {
        ds.opinion = static_cast<int8_t>(prng.next_range(-15, 15));
      }
    }
  }

  // Count owned regions per faction
  for (uint32_t f = 0; f < FACTION_COUNT; f++) {
    uint8_t count = 0u;
    if (f < num_init) {
      for (uint32_t r = 0; r < REGION_COUNT; r++) {
        if (state.regions[r].owner_id == f) count++;
      }
    }
    state.factions[f].num_regions = count;
  }
  state.header.active_factions = static_cast<uint8_t>(num_init);

  prng.save_to_world_state(state);
  state.header.crc32 = crc32_with_zero_range(
      reinterpret_cast<const uint8_t*>(&state), sizeof(WorldState), 40u, 4u);
}

} // namespace sim_core
