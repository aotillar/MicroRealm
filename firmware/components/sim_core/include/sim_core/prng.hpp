#pragma once

#include <cstdint>

#include "sim_core/schemas.hpp"

namespace sim_core {

constexpr uint32_t rotl32(uint32_t x, int k) {
  return (x << k) | (x >> (32 - k));
}

uint32_t splitmix32_step(uint32_t state_u32);
void seed_xoshiro_from_u32(uint32_t seed, uint32_t out_state[4]);

class Xoshiro128PP {
 public:
  explicit Xoshiro128PP(uint32_t seed = 1);

  void seed_from_u32(uint32_t seed);
  void set_state(uint32_t s0, uint32_t s1, uint32_t s2, uint32_t s3);
  void load_from_world_state(const WorldState& ws);
  void save_to_world_state(WorldState& ws) const;

  uint32_t next_u32();
  uint32_t next_bounded(uint32_t bound);
  int32_t next_range(int32_t min_val, int32_t max_val);
  void mix_entropy(uint32_t word_u32);

  uint32_t s[4]{};
};

} // namespace sim_core
