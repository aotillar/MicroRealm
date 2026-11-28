#pragma once

#include <cstdint>

namespace sim_core {

class SimEngine;

void run_faction_decision_pulse(SimEngine& engine, uint8_t faction_id);

} // namespace sim_core
