#pragma once

#include <cstdint>
#include <cstring>

#include "sim_core/constants.hpp"
#include "sim_core/schemas.hpp"

namespace sim_core {

constexpr uint8_t pack_salience_cause(uint8_t salience, uint8_t cause_tag) {
  return static_cast<uint8_t>(((cause_tag & 0x0Fu) << 4) | (salience & 0x0Fu));
}

constexpr uint8_t unpack_salience(uint8_t v) {
  return static_cast<uint8_t>(v & 0x0Fu);
}

constexpr uint8_t unpack_cause(uint8_t v) {
  return static_cast<uint8_t>((v >> 4) & 0x0Fu);
}

class HistEventPool {
 public:
  HistEventPool();

  void reset();

  int32_t push_event(uint32_t tick,
                     uint8_t event_type,
                     uint8_t salience,
                     uint8_t cause_tag,
                     uint8_t actor_a,
                     uint8_t actor_b,
                     uint8_t region_id,
                     uint8_t era_id,
                     int16_t mag_a,
                     int16_t mag_b,
                     uint16_t aux_ref = 0);

  // Accessors for USB-Serial-JTAG streaming & ACK advancement
  uint32_t unacked_count() const;
  uint32_t copy_unacked_batch(HistEvent* out_events, uint32_t max_events) const;
  void advance_ack(uint32_t acked_events);

  const HistEvent* rolling_ptr() const { return rolling_; }
  const HistEvent* annals_ptr() const { return annals_; }

  uint32_t rolling_head = 0;
  uint32_t rolling_count = 0;
  uint32_t total_written = 0;
  uint32_t annals_count = 0;
  uint32_t acked_total = 0;

 private:
  HistEvent rolling_[ROLLING_RING_CAPACITY]{};
  HistEvent annals_[ANNALS_CAPACITY]{};
};

int32_t emit_milestone_event(WorldState& state,
                             HistEventPool& pool,
                             uint16_t* last_faction_event_ref,
                             uint8_t event_type,
                             uint8_t salience,
                             uint8_t cause_tag,
                             uint8_t actor_a,
                             uint8_t actor_b,
                             uint8_t region_id,
                             int16_t mag_a,
                             int16_t mag_b,
                             int32_t aux_ref_override = -1);

} // namespace sim_core
