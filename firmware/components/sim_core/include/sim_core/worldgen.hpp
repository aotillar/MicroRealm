#pragma once

#include <cstdint>

#include "sim_core/balance_defaults.hpp"
#include "sim_core/prng.hpp"
#include "sim_core/schemas.hpp"

namespace sim_core {

void generate_world(WorldState& state,
                    Xoshiro128PP& prng,
                    const BalanceConfig& config,
                    uint32_t seed,
                    uint32_t board_id = 0x54430001u);

} // namespace sim_core
