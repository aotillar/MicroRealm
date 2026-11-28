#pragma once

#include <cstdint>

#include "sim_core/prng.hpp"

namespace sim_core {

inline constexpr int SOFTMAX_LUT_SHIFT = 5;
inline constexpr int SOFTMAX_LUT_SCALE = 32;

extern const uint8_t EXP_LUT[256];

uint8_t softmax_weight_from_delta(int32_t delta, int32_t temp);

int32_t compute_softmax_weights(const int32_t* scores,
                                int32_t n,
                                uint32_t veto_mask,
                                int32_t temp,
                                uint8_t* out_weights);

int32_t sample_softmax(const int32_t* scores,
                       int32_t n,
                       uint32_t veto_mask,
                       int32_t temp,
                       Xoshiro128PP& prng);

} // namespace sim_core
