#include "sim_core/events.hpp"

#include "sim_core/math.hpp"

namespace sim_core {

HistEventPool::HistEventPool() {
  reset();
}

void HistEventPool::reset() {
  std::memset(rolling_, 0, sizeof(rolling_));
  std::memset(annals_, 0, sizeof(annals_));
  rolling_head = 0;
  rolling_count = 0;
  total_written = 0;
  annals_count = 0;
  acked_total = 0;
}

int32_t HistEventPool::push_event(uint32_t tick,
                                  uint8_t event_type,
                                  uint8_t salience,
                                  uint8_t cause_tag,
                                  uint8_t actor_a,
                                  uint8_t actor_b,
                                  uint8_t region_id,
                                  uint8_t era_id,
                                  int16_t mag_a,
                                  int16_t mag_b,
                                  uint16_t aux_ref) {
  if (salience < 2u) {
    return -1;
  }
  const uint8_t clamped_sal = salience > 15u ? 15u : salience;
  const uint32_t slot = rolling_head;

  HistEvent ev{};
  ev.tick = tick;
  ev.event_type = event_type;
  ev.salience_cause = pack_salience_cause(clamped_sal, cause_tag);
  ev.actor_a = actor_a;
  ev.actor_b = actor_b;
  ev.region_id = region_id;
  ev.era_id = era_id;
  ev.mag_a = mag_a;
  ev.mag_b = mag_b;
  ev.aux_ref = aux_ref;

  rolling_[slot] = ev;
  rolling_head = (slot + 1u) % ROLLING_RING_CAPACITY;
  total_written += 1u;
  if (rolling_count < ROLLING_RING_CAPACITY) {
    rolling_count += 1u;
  }

  // If the rolling ring overwrote unacked events, drop the overwritten tail safely.
  if (total_written - acked_total > ROLLING_RING_CAPACITY) {
    acked_total = total_written - ROLLING_RING_CAPACITY;
  }

  if (clamped_sal >= 12u && annals_count < ANNALS_CAPACITY) {
    annals_[annals_count] = ev;
    annals_count += 1u;
  }

  return static_cast<int32_t>(slot);
}

uint32_t HistEventPool::unacked_count() const {
  if (total_written <= acked_total) {
    return 0u;
  }
  const uint32_t diff = total_written - acked_total;
  return diff > ROLLING_RING_CAPACITY ? ROLLING_RING_CAPACITY : diff;
}

uint32_t HistEventPool::copy_unacked_batch(HistEvent* out_events, uint32_t max_events) const {
  const uint32_t avail = unacked_count();
  const uint32_t count = avail < max_events ? avail : max_events;
  if (count == 0u || out_events == nullptr) {
    return 0u;
  }

  const uint32_t tail_seq = total_written - avail;
  const uint32_t start_slot = tail_seq % ROLLING_RING_CAPACITY;
  for (uint32_t i = 0; i < count; i++) {
    out_events[i] = rolling_[(start_slot + i) % ROLLING_RING_CAPACITY];
  }
  return count;
}

void HistEventPool::advance_ack(uint32_t acked_events) {
  const uint32_t avail = unacked_count();
  const uint32_t step = acked_events < avail ? acked_events : avail;
  acked_total += step;
}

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
                             int32_t aux_ref_override) {
  uint16_t aux_ref = 0u;
  if (aux_ref_override >= 0) {
    aux_ref = static_cast<uint16_t>(aux_ref_override & 0xFFFF);
  } else if (actor_a < FACTION_COUNT) {
    aux_ref = last_faction_event_ref[actor_a];
  }

  const int32_t slot = pool.push_event(state.header.tick,
                                       event_type,
                                       salience,
                                       cause_tag,
                                       actor_a,
                                       actor_b,
                                       region_id,
                                       state.header.era_id,
                                       mag_a,
                                       mag_b,
                                       aux_ref);

  if (slot >= 0) {
    if (actor_a < FACTION_COUNT) {
      last_faction_event_ref[actor_a] = static_cast<uint16_t>(slot & 0xFFFF);
    }
    if (actor_b < FACTION_COUNT) {
      last_faction_event_ref[actor_b] = static_cast<uint16_t>(slot & 0xFFFF);
    }
    if (salience >= 12u) {
      state.header.total_annals = sat_add_u16(state.header.total_annals, 1);
    }
  }

  return slot;
}

} // namespace sim_core
