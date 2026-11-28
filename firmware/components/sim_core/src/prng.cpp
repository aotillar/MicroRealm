#include "sim_core/prng.hpp"

namespace sim_core {

uint32_t splitmix32_step(uint32_t state_u32) {
  uint32_t z = state_u32 + 0x9E3779B9u;
  z = (z ^ (z >> 16)) * 0x85EBCA6Bu;
  z = (z ^ (z >> 13)) * 0xC2B2AE35u;
  return z ^ (z >> 16);
}

void seed_xoshiro_from_u32(uint32_t seed, uint32_t out_state[4]) {
  uint32_t s = seed;
  for (int i = 0; i < 4; i++) {
    out_state[i] = splitmix32_step(s);
    s += 0x9E3779B9u;
  }
  if ((out_state[0] | out_state[1] | out_state[2] | out_state[3]) == 0u) {
    out_state[0] = 0x9E3779B9u;
  }
}

Xoshiro128PP::Xoshiro128PP(uint32_t seed) {
  seed_from_u32(seed);
}

void Xoshiro128PP::seed_from_u32(uint32_t seed) {
  seed_xoshiro_from_u32(seed, s);
}

void Xoshiro128PP::set_state(uint32_t s0, uint32_t s1, uint32_t s2, uint32_t s3) {
  s[0] = s0;
  s[1] = s1;
  s[2] = s2;
  s[3] = s3;
  if ((s[0] | s[1] | s[2] | s[3]) == 0u) {
    s[0] = 0x9E3779B9u;
  }
}

void Xoshiro128PP::load_from_world_state(const WorldState& ws) {
  set_state(ws.header.prng_state[0],
            ws.header.prng_state[1],
            ws.header.prng_state[2],
            ws.header.prng_state[3]);
}

void Xoshiro128PP::save_to_world_state(WorldState& ws) const {
  ws.header.prng_state[0] = s[0];
  ws.header.prng_state[1] = s[1];
  ws.header.prng_state[2] = s[2];
  ws.header.prng_state[3] = s[3];
}

uint32_t Xoshiro128PP::next_u32() {
  const uint32_t s0 = s[0];
  uint32_t s1 = s[1];
  uint32_t s2 = s[2];
  uint32_t s3 = s[3];

  const uint32_t result = rotl32(s0 + s3, 7) + s0;
  const uint32_t t = s1 << 9;

  s2 ^= s0;
  s3 ^= s1;
  s1 ^= s2;
  const uint32_t next_s0 = s0 ^ s3;

  s2 ^= t;
  s3 = rotl32(s3, 11);

  s[0] = next_s0;
  s[1] = s1;
  s[2] = s2;
  s[3] = s3;

  return result;
}

uint32_t Xoshiro128PP::next_bounded(uint32_t bound) {
  if (bound <= 1u) {
    return 0u;
  }
  const uint32_t threshold = (0u - bound) % bound;
  for (;;) {
    const uint32_t r = next_u32();
    if (r >= threshold) {
      return r % bound;
    }
  }
}

int32_t Xoshiro128PP::next_range(int32_t min_val, int32_t max_val) {
  if (max_val <= min_val) {
    return min_val;
  }
  const uint32_t span = static_cast<uint32_t>(max_val - min_val) + 1u;
  return min_val + static_cast<int32_t>(next_bounded(span));
}

void Xoshiro128PP::mix_entropy(uint32_t word_u32) {
  const uint32_t w0 = splitmix32_step(word_u32);
  const uint32_t w1 = splitmix32_step(word_u32 + 0x9E3779B9u);
  s[0] ^= w0;
  s[2] ^= w1;
  if ((s[0] | s[1] | s[2] | s[3]) == 0u) {
    s[0] = 0x9E3779B9u;
  }
  (void)next_u32();
}

} // namespace sim_core
