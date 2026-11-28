#include "sim_core/softmax.hpp"

#include <climits>

namespace sim_core {

const uint8_t EXP_LUT[256] = {
    255, 247, 240, 232, 225, 218, 211, 205, 199, 192, 187, 181, 175, 170, 165, 160,
    155, 150, 145, 141, 136, 132, 128, 124, 120, 117, 113, 110, 106, 103, 100, 97,
    94,  91,  88,  85,  83,  80,  78,  75,  73,  71,  69,  67,  64,  62,  61,  59,
    57,  55,  53,  52,  50,  49,  47,  46,  44,  43,  42,  40,  39,  38,  37,  36,
    35,  33,  32,  31,  30,  30,  29,  28,  27,  26,  25,  24,  24,  23,  22,  22,
    21,  20,  20,  19,  18,  18,  17,  17,  16,  16,  15,  15,  14,  14,  14,  13,
    13,  12,  12,  12,  11,  11,  11,  10,  10,  10,  9,   9,   9,   8,   8,   8,
    8,   7,   7,   7,   7,   7,   6,   6,   6,   6,   6,   5,   5,   5,   5,   5,
    5,   5,   4,   4,   4,   4,   4,   4,   4,   4,   3,   3,   3,   3,   3,   3,
    3,   3,   3,   3,   2,   2,   2,   2,   2,   2,   2,   2,   2,   2,   2,   2,
    2,   2,   2,   2,   2,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,
    1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,
    1,   1,   1,   1,   1,   1,   1,   1,   0,   0,   0,   0,   0,   0,   0,   0,
    0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,
    0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,
    0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,   0,
};

uint8_t softmax_weight_from_delta(int32_t delta, int32_t temp) {
  if (delta <= 0) {
    return 255u;
  }
  const int32_t t = temp < 1 ? 1 : temp;
  if (delta >= (t << 3)) {
    return EXP_LUT[255];
  }
  const int32_t idx = (delta << SOFTMAX_LUT_SHIFT) / t;
  return EXP_LUT[idx > 255 ? 255 : idx];
}

int32_t compute_softmax_weights(const int32_t* scores,
                                int32_t n,
                                uint32_t veto_mask,
                                int32_t temp,
                                uint8_t* out_weights) {
  int32_t max_score = INT32_MIN;
  bool has_unvetoed = false;

  for (int32_t i = 0; i < n; i++) {
    if ((veto_mask & (1u << i)) != 0u) {
      continue;
    }
    const int32_t s = scores[i];
    if (!has_unvetoed || s > max_score) {
      max_score = s;
      has_unvetoed = true;
    }
  }

  if (!has_unvetoed) {
    for (int32_t i = 0; i < n; i++) {
      out_weights[i] = 0u;
    }
    return 0;
  }

  int32_t total_weight = 0;
  for (int32_t i = 0; i < n; i++) {
    if ((veto_mask & (1u << i)) != 0u) {
      out_weights[i] = 0u;
    } else {
      const uint8_t w = softmax_weight_from_delta(max_score - scores[i], temp);
      out_weights[i] = w;
      total_weight += static_cast<int32_t>(w);
    }
  }
  return total_weight;
}

int32_t sample_softmax(const int32_t* scores,
                       int32_t n,
                       uint32_t veto_mask,
                       int32_t temp,
                       Xoshiro128PP& prng) {
  int32_t max_score = INT32_MIN;
  bool has_unvetoed = false;

  for (int32_t i = 0; i < n; i++) {
    if ((veto_mask & (1u << i)) != 0u) {
      continue;
    }
    const int32_t s = scores[i];
    if (!has_unvetoed || s > max_score) {
      max_score = s;
      has_unvetoed = true;
    }
  }

  if (!has_unvetoed) {
    return -1;
  }

  int32_t total_weight = 0;
  for (int32_t i = 0; i < n; i++) {
    if ((veto_mask & (1u << i)) == 0u) {
      total_weight += static_cast<int32_t>(softmax_weight_from_delta(max_score - scores[i], temp));
    }
  }

  if (total_weight <= 0) {
    return -1;
  }

  const int32_t target = static_cast<int32_t>(prng.next_bounded(static_cast<uint32_t>(total_weight)));
  int32_t acc = 0;
  for (int32_t i = 0; i < n; i++) {
    if ((veto_mask & (1u << i)) != 0u) {
      continue;
    }
    acc += static_cast<int32_t>(softmax_weight_from_delta(max_score - scores[i], temp));
    if (target < acc) {
      return i;
    }
  }

  return -1;
}

} // namespace sim_core
