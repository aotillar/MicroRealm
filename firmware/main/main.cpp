#include <cstdint>
#include <cstddef>
#include <cstring>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdkconfig.h"

#include "sim_core/archipelago.hpp"
#include "sim_core/constants.hpp"
#include "sim_core/engine.hpp"
#include "sim_core/events.hpp"
#include "sim_core/math.hpp"
#include "transport/chronicle_tape.hpp"
#include "transport/espnow_transport.hpp"
#include "transport/tape_sync.hpp"
#include "transport/flash_ring.hpp"
#include "transport/usb_serial_transport.hpp"

namespace {

const char* TAG = "tinyciv";

sim_core::SimEngine g_engine;
sim_core::ArchipelagoNode* g_archipelago = nullptr;
transport::FlashRing g_flash_ring;
transport::ChronicleTape g_chronicle_tape;
transport::EspNowTransport g_espnow;
transport::UsbSerialTransport g_usb;

SemaphoreHandle_t g_state_mutex = nullptr;
SemaphoreHandle_t g_tape_mutex = nullptr;
TaskHandle_t g_sim_task_handle = nullptr;
TaskHandle_t g_io_task_handle = nullptr;

volatile uint32_t g_tick_ms = CONFIG_TINYCIV_TICK_MS;
volatile bool g_req_snapshot = false;
volatile bool g_req_annals = false;
volatile bool g_req_telemetry = false;
volatile bool g_req_checkpoint = false;
volatile bool g_req_tape = false;
volatile bool g_req_clear_tape = false;
volatile uint32_t g_wall_epoch_sec = 0u;
volatile uint32_t g_wall_epoch_tick = 0u;
volatile int64_t g_wall_epoch_us = 0;  // esp_timer at the last clock set (tasks.md 3.13)

// The island's own idea of the time, 0 when it has none (no clock since boot).
uint32_t wall_now_sec() {
  const uint32_t base = g_wall_epoch_sec;
  if (base == 0u) return 0u;
  return base + static_cast<uint32_t>((esp_timer_get_time() - g_wall_epoch_us) / 1000000LL);
}

bool g_flash_recovered = false;
bool g_wifi_rf_ready = false;
uint8_t g_reset_reason = 0u;

// Radio weather (tasks.md 3.2): baseline level and when the counting window opened.
int32_t g_env_baseline = 0;
bool g_env_baseline_init = false;
int64_t g_env_window_start_us = 0;

sim_core::WorldState g_checkpoint_copy{};
sim_core::WorldState g_tx_snapshot_copy{};
sim_core::HistEvent g_event_batch[64]{};
transport::PersistedPeerTable g_peer_table{};
transport::PersistedChronicleCursor g_chronicle_cursor{};

uint32_t g_tape_cursor_sec = 0u;
uint32_t g_tape_cursor_off = transport::TAPE_SECTOR_HEADER_BYTES;
uint32_t g_tape_remaining_sec = 0u;
uint32_t g_tape_chunk_seq = 0u;
bool g_tape_streaming = false;
uint8_t g_tape_chunk_buf[2064]{};

// True while the boot-time tape replay rebuilds the lost hour. Radio TX is
// muted so neighbors don't receive a second copy of fleets already sent live.
volatile bool g_boot_replaying = false;

// Advances the replay by one live sim_task iteration: a pending Genesis
// catch-up chunk runs before the next regular step, exactly as in sim_task.
void replay_advance(sim_core::ArchipelagoNode* node) {
  esp_task_wdt_reset();
  if (node != nullptr && node->pending_catch_up_ticks() > 0u) {
    node->step_catch_up_chunk(50u);
    return;
  }
  g_engine.step();
}

// Streams recorded inputs straight from the tape (no RAM staging buffer).
// The tape is chronological, and inputs for one tick were appended in live
// order (PACKET -> NOISE -> TEMP, then step), so applying each record after
// advancing the engine to its tick reproduces the live run exactly.
void apply_replay_input(uint8_t type,
                        uint32_t tick,
                        const uint8_t* payload,
                        uint8_t len,
                        void* ctx) {
  auto* node = static_cast<sim_core::ArchipelagoNode*>(ctx);
  // A LONG_NIGHT event is replayed as an input (an earlier wake since the
  // snapshot); every other event is re-created by step() and skipped.
  const bool long_night = type == transport::TapeRecordType::EVENT && len >= 16u &&
                          payload[4] == sim_core::EventType::LONG_NIGHT;
  if (type != transport::TapeRecordType::NOISE &&
      type != transport::TapeRecordType::PACKET &&
      type != transport::TapeRecordType::ENV && !long_night) {
    return;
  }
  while (g_engine.state.header.tick < tick) {
    replay_advance(node);
  }
  if (g_engine.state.header.tick != tick) {
    return;  // input predates the recovered snapshot
  }
  if (type == transport::TapeRecordType::NOISE && len >= 4u) {
    const uint32_t rf_word =
        static_cast<uint32_t>(payload[0]) |
        (static_cast<uint32_t>(payload[1]) << 8) |
        (static_cast<uint32_t>(payload[2]) << 16) |
        (static_cast<uint32_t>(payload[3]) << 24);
    g_engine.mix_entropy(rf_word);
  } else if (type == transport::TapeRecordType::PACKET) {
    // Queue only: live packets are drained inside on_tick() at the end of the
    // next step, so draining here would apply them one step too early.
    if (node != nullptr) node->receive_packet(payload, len);
  } else if (type == transport::TapeRecordType::ENV && len >= 3u) {
    g_engine.set_external_temp_delta(static_cast<int8_t>(payload[2]));
    // Keep the live baseline where it was, so a reboot doesn't reset the weather.
    g_env_baseline = static_cast<int8_t>(payload[1]);
    g_env_baseline_init = true;
  } else if (long_night) {
    const uint16_t count = static_cast<uint16_t>(payload[10] | (payload[11] << 8));
    const uint16_t reason = static_cast<uint16_t>(payload[12] | (payload[13] << 8));
    g_engine.apply_long_night(static_cast<uint8_t>(count), static_cast<int16_t>(reason));
  }
}

void log_new_events_to_tape(uint32_t total_before) {
  const uint32_t total_after = g_engine.events.total_written;
  if (total_after <= total_before) return;

  uint32_t count = total_after - total_before;
  if (count > sim_core::ROLLING_RING_CAPACITY) {
    count = sim_core::ROLLING_RING_CAPACITY;
  }
  const sim_core::HistEvent* ring = g_engine.events.rolling_ptr();
  const uint32_t head = g_engine.events.rolling_head;

  if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    for (uint32_t k = 0u; k < count; k++) {
      const uint32_t slot =
          (head + sim_core::ROLLING_RING_CAPACITY - count + k) % sim_core::ROLLING_RING_CAPACITY;
      const sim_core::HistEvent& ev = ring[slot];
      g_chronicle_tape.append_event(ev.tick, &ev);
    }
    xSemaphoreGive(g_tape_mutex);
  }
}

bool espnow_tx_callback(const uint8_t* data, size_t len, void* ctx) {
  if (g_boot_replaying) {
    return true;  // already sent during the original live run
  }
  auto* espnow = static_cast<transport::EspNowTransport*>(ctx);
  return espnow->enqueue_tx(data, len);
}

void send_snapshot_to_host() {
  if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    std::memcpy(&g_tx_snapshot_copy, &g_engine.state, sizeof(sim_core::WorldState));
    xSemaphoreGive(g_state_mutex);
    g_usb.send_frame(sim_core::WireFrameType::WORLD_STATE,
                     reinterpret_cast<const uint8_t*>(&g_tx_snapshot_copy),
                     sizeof(sim_core::WorldState));
  }
}

void send_annals_to_host() {
  if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    const uint32_t count = g_engine.events.annals_count;
    if (count > 0u) {
      const uint32_t max_send = count > 128u ? 128u : count;
      g_usb.send_frame(sim_core::WireFrameType::ANNALS_DUMP,
                       reinterpret_cast<const uint8_t*>(g_engine.events.annals_ptr()),
                       max_send * sizeof(sim_core::HistEvent));
    }
    xSemaphoreGive(g_state_mutex);
  }
}

void send_events_to_host() {
  uint32_t batch_count = 0u;
  if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    batch_count = g_engine.events.copy_unacked_batch(g_event_batch, 64u);
    xSemaphoreGive(g_state_mutex);
  }
  if (batch_count > 0u) {
    g_usb.send_frame(sim_core::WireFrameType::HIST_EVENT_BATCH,
                     reinterpret_cast<const uint8_t*>(g_event_batch),
                     batch_count * sizeof(sim_core::HistEvent));
  }
}

void send_telemetry_to_host() {
  transport::TelemetryPayload tel{};
  if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    tel.tick = g_engine.state.header.tick;
    xSemaphoreGive(g_state_mutex);
  }
  tel.min_free_heap = esp_get_minimum_free_heap_size();
  tel.free_heap = esp_get_free_heap_size();
  tel.sim_stack_hwm = g_sim_task_handle ? uxTaskGetStackHighWaterMark(g_sim_task_handle) : 0u;
  tel.io_stack_hwm = g_io_task_handle ? uxTaskGetStackHighWaterMark(g_io_task_handle) : 0u;
  const transport::EspNowStats es = g_espnow.get_stats();
  tel.espnow_tx_ok = es.tx_ok;
  tel.espnow_tx_drops = es.tx_drops;
  tel.espnow_rx_ok = es.rx_ok;
  tel.flash_checkpoint_seq = g_flash_ring.latest_seq();
  tel.reset_reason = g_reset_reason;
  tel.flash_recovered = g_flash_recovered ? 1u : 0u;
  tel.espnow_recoveries = es.recoveries;

  g_usb.send_frame(sim_core::WireFrameType::TELEMETRY,
                   reinterpret_cast<const uint8_t*>(&tel),
                   sizeof(tel));
}

void pump_tape_chunk_to_host() {
  if (!g_tape_streaming) {
    if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      g_chronicle_tape.reset_read_cursor(&g_tape_cursor_sec, &g_tape_cursor_off, &g_tape_remaining_sec);
      xSemaphoreGive(g_tape_mutex);
      g_tape_chunk_seq = 0u;
      g_tape_streaming = true;
    } else {
      return;
    }
  }

  bool eof = false;
  uint16_t rec_count = 0u;
  size_t payload_bytes = 0u;

  // Read with a copy of the cursor and keep it only once the frame is sent, so a
  // send that fails under USB back-pressure resends the same chunk (same seq) on
  // the next pump instead of skipping it.
  uint32_t next_sec = g_tape_cursor_sec;
  uint32_t next_off = g_tape_cursor_off;
  uint32_t next_remaining = g_tape_remaining_sec;
  if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    payload_bytes = g_chronicle_tape.read_chunk(
        next_sec,
        next_off,
        next_remaining,
        g_tape_chunk_buf + 8u,
        sizeof(g_tape_chunk_buf) - 8u,
        eof,
        rec_count);
    xSemaphoreGive(g_tape_mutex);
  } else {
    return;
  }

  const uint16_t flags = eof ? 0x0001u : 0x0000u;
  g_tape_chunk_buf[0] = static_cast<uint8_t>(g_tape_chunk_seq & 0xFFu);
  g_tape_chunk_buf[1] = static_cast<uint8_t>((g_tape_chunk_seq >> 8) & 0xFFu);
  g_tape_chunk_buf[2] = static_cast<uint8_t>((g_tape_chunk_seq >> 16) & 0xFFu);
  g_tape_chunk_buf[3] = static_cast<uint8_t>((g_tape_chunk_seq >> 24) & 0xFFu);
  g_tape_chunk_buf[4] = static_cast<uint8_t>(flags & 0xFFu);
  g_tape_chunk_buf[5] = static_cast<uint8_t>((flags >> 8) & 0xFFu);
  g_tape_chunk_buf[6] = static_cast<uint8_t>(rec_count & 0xFFu);
  g_tape_chunk_buf[7] = static_cast<uint8_t>((rec_count >> 8) & 0xFFu);

  if (g_usb.send_frame(sim_core::WireFrameType::TAPE_CHUNK,
                       g_tape_chunk_buf,
                       8u + payload_bytes)) {
    g_tape_cursor_sec = next_sec;
    g_tape_cursor_off = next_off;
    g_tape_remaining_sec = next_remaining;
    g_tape_chunk_seq++;
    if (eof) {
      g_tape_streaming = false;
      g_req_tape = false;
    }
  }
}

// 2 * log2(x + 1), in half steps: 0 frames -> 0, 1 -> 2, 3 -> 4, 1,000 -> 19.
int32_t radio_level(uint32_t per_min) {
  const uint32_t x = per_min + 1u;
  const int32_t msb = 31 - __builtin_clz(x);
  const int32_t half = (msb > 0 && ((x >> (msb - 1)) & 1u)) ? 1 : 0;
  return 2 * msb + half;
}

// Radio weather, once an hour (every 120 ticks at 30 s): Wi-Fi traffic overheard
// on our channel against its own slow average. Busy airwaves (+4, 4x normal) push
// the next season toward Drought, quiet ones (-4) toward Ice, through the same
// delta the die temperature used to feed. Same on every Wi-Fi ESP32.
void update_radio_weather_if_due(uint32_t tick) {
  if (!g_wifi_rf_ready || (tick % 120u) != 0u) return;
  const int64_t now_us = esp_timer_get_time();
  const uint32_t frames = g_espnow.take_overheard_frames();
  const int64_t window_us = now_us - g_env_window_start_us;
  g_env_window_start_us = now_us;
  if (window_us < 60LL * 1000000LL) return; // first window after boot is partial
  const uint64_t per_min64 = (static_cast<uint64_t>(frames) * 60000000ULL) / static_cast<uint64_t>(window_us);
  const uint32_t per_min = per_min64 > 0xFFFFFFFFULL ? 0xFFFFFFFFu : static_cast<uint32_t>(per_min64);
  const int32_t level = radio_level(per_min);
  if (!g_env_baseline_init) {
    g_env_baseline = level;
    g_env_baseline_init = true;
  } else {
    g_env_baseline = (g_env_baseline * 7 + level) / 8;
  }
  const int32_t delta = sim_core::clamp_int(level - g_env_baseline, -15, 15);

  // Record before applying (schemas.md tape rules); an unrecorded sample is skipped.
  if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(20)) != pdTRUE) return;
  const bool logged = g_chronicle_tape.append_env(tick,
                                                  static_cast<int8_t>(level),
                                                  static_cast<int8_t>(g_env_baseline),
                                                  static_cast<int8_t>(delta));
  xSemaphoreGive(g_tape_mutex);
  if (logged) g_engine.set_external_temp_delta(delta);
}

void sim_task(void* arg) {
  (void)arg;
  esp_task_wdt_add(nullptr);

  int64_t last_step_us = esp_timer_get_time();

  for (;;) {
    esp_task_wdt_reset();

    // Chunked Genesis Catch-Up pump (prevents holding mutex across 10s WDT)
    if (g_archipelago != nullptr && g_archipelago->pending_catch_up_ticks() > 0u) {
      if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        const uint32_t ev_before = g_engine.events.total_written;
        g_archipelago->step_catch_up_chunk(50u);
        g_engine.update_crc32();
        log_new_events_to_tape(ev_before);
        xSemaphoreGive(g_state_mutex);
      }
      vTaskDelay(pdMS_TO_TICKS(10));
      continue;
    }

    const int64_t now_us = esp_timer_get_time();
    const int64_t interval_us = static_cast<int64_t>(g_tick_ms) * 1000LL;
    bool did_step = false;
    bool do_checkpoint = g_req_checkpoint;

    if (now_us - last_step_us >= interval_us) {
      last_step_us = now_us;
      if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        const uint32_t cur_tick = g_engine.state.header.tick;

        // Every input is recorded before it's applied, and one that can't be
        // recorded isn't applied at all, so replay stays exact (`history.md` 3.5,
        // sim-invariants rule 7): a packet is dropped, as if lost at sea.
        transport::EspNowPacketItem rx_item{};
        while (g_espnow.pop_rx(rx_item)) {
          if (g_archipelago == nullptr) continue;
          bool logged = false;
          if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
            logged = g_chronicle_tape.append_packet(cur_tick, rx_item.data, rx_item.len);
            xSemaphoreGive(g_tape_mutex);
          }
          if (logged) g_archipelago->receive_packet(rx_item.data, rx_item.len);
        }

#if CONFIG_TINYCIV_LIVE_RF_ENTROPY
        if (g_wifi_rf_ready &&
            (cur_tick % static_cast<uint32_t>(CONFIG_TINYCIV_RF_ENTROPY_INTERVAL_TICKS)) == 0u) {
          uint32_t rf_word = 0u;
          esp_fill_random(&rf_word, sizeof(rf_word));
          bool logged = false;
          if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
            logged = g_chronicle_tape.append_noise(cur_tick, rf_word);
            xSemaphoreGive(g_tape_mutex);
          }
          if (logged) g_engine.mix_entropy(rf_word);  // unrecorded: skip this stir
        }
#endif

        update_radio_weather_if_due(cur_tick);

        const uint32_t ev_before = g_engine.events.total_written;
        g_engine.step();
        g_engine.update_crc32();
        did_step = true;

        log_new_events_to_tape(ev_before);

        if ((g_engine.state.header.tick % 120u) == 0u) {
          do_checkpoint = true;
        }
        xSemaphoreGive(g_state_mutex);
      }
    }

    if (do_checkpoint) {
      g_req_checkpoint = false;
      if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        std::memcpy(&g_checkpoint_copy, &g_engine.state, sizeof(sim_core::WorldState));
        g_chronicle_cursor.rolling_head = g_engine.events.rolling_head;
        g_chronicle_cursor.total_written = g_engine.events.total_written;
        std::memcpy(g_chronicle_cursor.last_faction_event, g_engine.last_faction_event_,
                    sizeof(g_chronicle_cursor.last_faction_event));
        std::memset(&g_peer_table, 0, sizeof(g_peer_table));
        if (g_archipelago != nullptr) {
          g_peer_table.count = g_archipelago->export_peers(
              g_peer_table.entries, sim_core::ArchipelagoNode::MAX_PEERS);
          g_peer_table.schedule = g_archipelago->export_schedule();
        }
        xSemaphoreGive(g_state_mutex);
        g_flash_ring.save_checkpoint(g_checkpoint_copy, &g_peer_table, &g_chronicle_cursor);
        g_req_telemetry = true;
      }
    }

    if (did_step && g_usb.is_connected()) {
      g_req_snapshot = true;
      g_req_telemetry = true;
    }

    vTaskDelay(pdMS_TO_TICKS(50));
  }
}


// ---- Tape sync with the home base station (schemas.md 3a, tasks.md 3.4-3.7) ----------
// Runs in io_radio_task, never touches WorldState except to copy a snapshot, and is
// never recorded: the world can't tell a base exists.
namespace island_sync {

constexpr int64_t RESEND_US = 1500000LL;
constexpr uint8_t MAX_RETRIES = 5u;
constexpr int64_t RESYNC_US = 10LL * 60LL * 1000000LL;  // while home, sync every 10 min
constexpr int64_t CLOCK_EVERY_US = 30LL * 60LL * 1000000LL;
constexpr uint8_t SNAP_PARTS =
    static_cast<uint8_t>((sizeof(sim_core::WorldState) + transport::TB_SNAP_PART_BYTES - 1u) /
                         transport::TB_SNAP_PART_BYTES);

enum class State : uint8_t { IDLE, OFFERED, SENDING, SNAP };

State state = State::IDLE;
uint32_t home_base = 0u;
uint32_t base_id = 0u;
bool clock_set = false;
int64_t last_clock_us = 0;
bool ever_done = false;
int64_t last_done_us = 0;
int64_t last_tx_us = 0;
uint8_t retries = 0u;
uint8_t snap_part = 0u;
uint8_t last_pkt[sim_core::ARCHIPELAGO_PACKET_MAX_SIZE]{};
size_t last_len = 0u;
sim_core::WorldState snapshot{};
transport::TbData data_buf{};

void load_home() {
  nvs_handle_t h;
  if (nvs_open("tinyciv", NVS_READONLY, &h) == ESP_OK) {
    nvs_get_u32(h, "home_base", &home_base);
    nvs_close(h);
  }
}

void save_home(uint32_t id) {
  home_base = id;
  nvs_handle_t h;
  if (nvs_open("tinyciv", NVS_READWRITE, &h) == ESP_OK) {
    nvs_set_u32(h, "home_base", id);
    nvs_commit(h);
    nvs_close(h);
  }
}

void send(const void* pkt, size_t len) {
  std::memcpy(last_pkt, pkt, len);
  last_len = len;
  retries = 0u;
  last_tx_us = esp_timer_get_time();
  g_espnow.enqueue_tx(last_pkt, last_len);
}

uint32_t my_id() { return g_engine.state.header.board_id; }
uint32_t my_seed() { return g_engine.state.header.world_seed; }

void send_snap_part() {
  transport::TbSnap m{};
  transport::tb_header(m.h, transport::TbType::SNAP, my_id(), base_id);
  m.world_seed = snapshot.header.world_seed;
  m.tick = snapshot.header.tick;
  m.part = snap_part;
  m.parts = SNAP_PARTS;
  const size_t start = static_cast<size_t>(snap_part) * transport::TB_SNAP_PART_BYTES;
  const size_t left = sizeof(sim_core::WorldState) - start;
  m.len = static_cast<uint8_t>(left < transport::TB_SNAP_PART_BYTES ? left : transport::TB_SNAP_PART_BYTES);
  std::memcpy(m.bytes, reinterpret_cast<const uint8_t*>(&snapshot) + start, m.len);
  send(&m, offsetof(transport::TbSnap, bytes) + m.len);
}

void finish() {
  state = State::IDLE;
  ever_done = true;
  last_done_us = esp_timer_get_time();
}

void on_hello(const transport::TbHello& m) {
  if (home_base != 0u && m.h.src_id != home_base) return;  // someone else's base
  const int64_t now = esp_timer_get_time();
  if (m.unix_sec > 0u && (!clock_set || now - last_clock_us > CLOCK_EVERY_US)) {
    // Clock hand-off (tasks.md 3.7): the same SESSION 0x01 record as a USB SET_CLOCK.
    uint32_t cur_tick = 0u;
    if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      cur_tick = g_engine.state.header.tick;
      xSemaphoreGive(g_state_mutex);
      g_wall_epoch_sec = m.unix_sec;
      g_wall_epoch_tick = cur_tick;
      g_wall_epoch_us = now;
      if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        g_chronicle_tape.append_session(cur_tick, g_reset_reason, 0x01u, m.unix_sec);
        xSemaphoreGive(g_tape_mutex);
        clock_set = true;
        last_clock_us = now;
      }
    }
  }
  if (state == State::IDLE && (!ever_done || now - last_done_us > RESYNC_US)) {
    base_id = m.h.src_id;
    transport::TbOffer o{};
    transport::tb_header(o.h, transport::TbType::OFFER, my_id(), base_id);
    o.world_seed = my_seed();
    o.tick = g_engine.state.header.tick;
    o.unix_sec = wall_now_sec();  // hands the time back to a base that lost it (3.13)
    state = State::OFFERED;
    send(&o, sizeof(o));
  }
}

void on_cursor(const transport::TbCursor& m) {
  if (state == State::IDLE || m.h.src_id != base_id || m.world_seed != my_seed()) return;
  if (home_base == 0u) save_home(base_id);
  if ((m.flags & transport::TB_CURSOR_FLAG_FULL) != 0u) {
    finish();
    return;
  }
  transport::TbData& d = data_buf;
  d = transport::TbData{};
  transport::tb_header(d.h, transport::TbType::DATA, my_id(), base_id);
  d.world_seed = my_seed();
  d.seq = m.seq;
  d.off = m.off;
  uint32_t next_seq = m.seq, next_off = m.off;
  uint16_t count = 0u;
  bool eof = true;
  size_t n = 0u;
  if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(50)) != pdTRUE) return;  // the resend timer retries
  n = g_chronicle_tape.read_from(m.seq, m.off, d.records, sizeof(d.records), next_seq, next_off, count, eof);
  xSemaphoreGive(g_tape_mutex);
  if (n == 0u) {
    // The base has everything: send the world as it stands now.
    if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) != pdTRUE) return;
    std::memcpy(&snapshot, &g_engine.state, sizeof(sim_core::WorldState));
    xSemaphoreGive(g_state_mutex);
    snapshot.header.crc32 = sim_core::crc32_with_zero_range(
        reinterpret_cast<const uint8_t*>(&snapshot), sizeof(sim_core::WorldState), 40u, 4u);
    snap_part = 0u;
    state = State::SNAP;
    send_snap_part();
    return;
  }
  d.next_seq = next_seq;
  d.next_off = next_off;
  d.count = count;
  d.len = static_cast<uint8_t>(n);
  d.eof = eof ? 1u : 0u;
  state = State::SENDING;
  send(&d, offsetof(transport::TbData, records) + n);
}

void on_snap_ack(const transport::TbSnapAck& m) {
  if (state != State::SNAP || m.h.src_id != base_id || m.part != snap_part) return;
  snap_part++;
  if (snap_part >= SNAP_PARTS) {
    finish();
    return;
  }
  send_snap_part();
}

void poll() {
  transport::EspNowPacketItem it{};
  while (g_espnow.pop_sync(it)) {
    if (it.len < sizeof(transport::TbHeader)) continue;
    transport::TbHeader h{};
    std::memcpy(&h, it.data, sizeof(h));
    if (h.src_id == my_id() || (h.dst_id != 0u && h.dst_id != my_id())) continue;
    if (h.type == transport::TbType::HELLO && it.len >= sizeof(transport::TbHello)) {
      transport::TbHello m{};
      std::memcpy(&m, it.data, sizeof(m));
      on_hello(m);
    } else if (h.type == transport::TbType::CURSOR && it.len >= sizeof(transport::TbCursor)) {
      transport::TbCursor m{};
      std::memcpy(&m, it.data, sizeof(m));
      on_cursor(m);
    } else if (h.type == transport::TbType::SNAP_ACK && it.len >= sizeof(transport::TbSnapAck)) {
      transport::TbSnapAck m{};
      std::memcpy(&m, it.data, sizeof(m));
      on_snap_ack(m);
    }
  }
  if (state != State::IDLE && esp_timer_get_time() - last_tx_us > RESEND_US) {
    if (retries >= MAX_RETRIES) {
      state = State::IDLE;  // try again at the next HELLO
      return;
    }
    retries++;
    last_tx_us = esp_timer_get_time();
    g_espnow.enqueue_tx(last_pkt, last_len);
  }
}

}  // namespace island_sync

void io_radio_task(void* arg) {
  (void)arg;
  esp_task_wdt_add(nullptr);

  int64_t last_periodic_us = esp_timer_get_time();
  bool was_connected = false;

  for (;;) {
    esp_task_wdt_reset();

    g_espnow.pump_tx();
    island_sync::poll();

    transport::HostAckCommand cmd{};
    while (g_usb.poll_rx(cmd)) {
      if (cmd.valid) {
        if (cmd.ack_events_count > 0u &&
            xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
          g_engine.events.advance_ack(cmd.ack_events_count);
          xSemaphoreGive(g_state_mutex);
        }
        if ((cmd.flags & transport::ACK_FLAG_REQ_SNAPSHOT) != 0u) g_req_snapshot = true;
        if ((cmd.flags & transport::ACK_FLAG_REQ_ANNALS) != 0u) g_req_annals = true;
        if ((cmd.flags & transport::ACK_FLAG_REQ_TELEMETRY) != 0u) g_req_telemetry = true;
        if ((cmd.flags & transport::ACK_FLAG_REQ_CHECKPOINT) != 0u) g_req_checkpoint = true;
        if ((cmd.flags & transport::ACK_FLAG_REQ_TAPE) != 0u) {
          g_tape_streaming = false;
          g_req_tape = true;
        }
        if ((cmd.flags & transport::ACK_FLAG_CLEAR_TAPE) != 0u) {
          g_req_clear_tape = true;
        }
        if ((cmd.flags & transport::ACK_FLAG_SET_CLOCK) != 0u && cmd.unix_epoch_sec > 0u) {
          uint32_t cur_tick = 0u;
          if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
            cur_tick = g_engine.state.header.tick;
            xSemaphoreGive(g_state_mutex);
          }
          g_wall_epoch_sec = cmd.unix_epoch_sec;
          g_wall_epoch_tick = cur_tick;
          g_wall_epoch_us = esp_timer_get_time();
          if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
            g_chronicle_tape.append_session(cur_tick, g_reset_reason, 0x01u, cmd.unix_epoch_sec);
            xSemaphoreGive(g_tape_mutex);
          }
        }
        if ((cmd.flags & transport::ACK_FLAG_SET_TICK_MS) != 0u) {
          g_tick_ms = cmd.tick_ms_override >= 50u ? cmd.tick_ms_override : CONFIG_TINYCIV_TICK_MS;
        }
      }
    }

    if (g_req_clear_tape) {
      g_req_clear_tape = false;
      g_req_tape = false;
      g_tape_streaming = false;
      if (xSemaphoreTake(g_tape_mutex, pdMS_TO_TICKS(200)) == pdTRUE) {
        g_chronicle_tape.clear_all();
        xSemaphoreGive(g_tape_mutex);
      }
    }

    const bool connected = g_usb.is_connected();
    if (connected && !was_connected) {
      g_req_snapshot = true;
      g_req_annals = true;
      g_req_telemetry = true;
      g_tape_streaming = false;
      g_req_tape = true;
    }
    was_connected = connected;

    const int64_t now_us = esp_timer_get_time();
    if (connected && (now_us - last_periodic_us) >= 1000000LL) {
      last_periodic_us = now_us;
      send_events_to_host();
      g_req_telemetry = true;
    }

    if (connected) {
      if (g_req_snapshot) {
        g_req_snapshot = false;
        send_snapshot_to_host();
      }
      if (g_req_annals) {
        g_req_annals = false;
        send_annals_to_host();
      }
      if (g_req_telemetry) {
        g_req_telemetry = false;
        send_telemetry_to_host();
      }
      if (g_req_tape) {
        pump_tape_chunk_to_host();
      }
    }

    vTaskDelay(pdMS_TO_TICKS(25));
  }
}

} // namespace

extern "C" void app_main(void) {
  g_reset_reason = static_cast<uint8_t>(esp_reset_reason());

  esp_err_t ret = nvs_flash_init();
  if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    nvs_flash_erase();
    nvs_flash_init();
  }
  ESP_ERROR_CHECK(esp_netif_init());
  ESP_ERROR_CHECK(esp_event_loop_create_default());

  // Start Wi-Fi & ESP-NOW first so RF entropy is active before esp_fill_random()
  g_wifi_rf_ready = g_espnow.init(static_cast<uint8_t>(CONFIG_TINYCIV_ESPNOW_CHANNEL));
  if (!g_wifi_rf_ready) {
    ESP_LOGE(TAG, "ESP-NOW init failed");
  }

  g_env_window_start_us = esp_timer_get_time();

  uint8_t mac[6]{};
  esp_read_mac(mac, ESP_MAC_EFUSE_FACTORY);
  const uint32_t board_id =
      (static_cast<uint32_t>(mac[2]) << 24) | (static_cast<uint32_t>(mac[3]) << 16) |
      (static_cast<uint32_t>(mac[4]) << 8) | static_cast<uint32_t>(mac[5]);

  g_flash_ring.init();
  g_chronicle_tape.init();

  static sim_core::ArchipelagoNode archipelago_node(
      g_engine, espnow_tx_callback, &g_espnow, 24u, 36u, true, 20000u);
  archipelago_node.deferred_catch_up = true;
  g_archipelago = &archipelago_node;
  g_engine.attach_archipelago(g_archipelago);

  uint32_t recovered_seq = 0u;
  if (g_flash_ring.load_latest(g_checkpoint_copy, &recovered_seq, &g_peer_table, &g_chronicle_cursor)) {
    g_engine.load_state(g_checkpoint_copy);
    if (g_chronicle_cursor.magic == transport::CHRONICLE_CURSOR_MAGIC) {
      // Same ring slots and causal links as an uninterrupted run (`history.md` 3.7).
      g_engine.events.rolling_head = g_chronicle_cursor.rolling_head;
      g_engine.events.rolling_count = 0u;
      g_engine.events.total_written = g_chronicle_cursor.total_written;
      g_engine.events.acked_total = g_chronicle_cursor.total_written;
      std::memcpy(g_engine.last_faction_event_, g_chronicle_cursor.last_faction_event,
                  sizeof(g_engine.last_faction_event_));
    }
    if (g_peer_table.magic == transport::PEER_TABLE_MAGIC) {
      if (g_peer_table.count > 0u) {
        archipelago_node.import_peers(g_peer_table.entries, g_peer_table.count);
      }
      archipelago_node.import_schedule(g_peer_table.schedule);
    }
    g_flash_recovered = true;

    // Replay recorded tape inputs (NOISE / PACKET / TEMP) since the snapshot,
    // streaming from flash in live order, with radio TX muted. Events
    // re-emitted during replay are already on the tape, so none are appended.
    g_boot_replaying = true;
    uint32_t max_tape_tick = g_engine.state.header.tick;
    g_chronicle_tape.replay_since(
        g_engine.state.header.tick, apply_replay_input, &archipelago_node, &max_tape_tick);
    while (g_engine.state.header.tick < max_tape_tick) {
      replay_advance(&archipelago_node);
    }
    g_boot_replaying = false;

    // Record "The Long Night" wake marker & milestone event
    const uint8_t ln_count = sim_core::sat_add_u8(g_engine.state.header.reserved[17], 1);
    const uint32_t ev_before = g_engine.events.total_written;
    g_engine.apply_long_night(ln_count, static_cast<int16_t>(g_reset_reason));

    g_chronicle_tape.append_session(g_engine.state.header.tick, g_reset_reason, 0x02u, 0u);
    if (g_engine.events.total_written > ev_before) {
      const uint32_t slot =
          (g_engine.events.rolling_head + sim_core::ROLLING_RING_CAPACITY - 1u) %
          sim_core::ROLLING_RING_CAPACITY;
      g_chronicle_tape.append_event(g_engine.state.header.tick,
                                    &g_engine.events.rolling_ptr()[slot]);
    }
    ESP_LOGI(TAG,
             "Pocket boot recovered tick=%lu longNights=%u",
             static_cast<unsigned long>(g_engine.state.header.tick),
             static_cast<unsigned>(ln_count));
  } else {
    uint32_t seed = 0u;
    esp_fill_random(&seed, sizeof(seed));
    if (seed == 0u) seed = 0x54431337u;
    g_engine.init(seed, board_id);
    g_flash_recovered = false;
    // A new world gets a new tape: records left by a previous world would
    // replay into this one (`history.md` 3.4). Cheap on a fresh board (only
    // written sectors are erased); after a lost checkpoint the old world can't
    // be resumed anyway.
    g_chronicle_tape.clear_all();
    g_chronicle_tape.append_session(0u, g_reset_reason, 0x00u, 0u);
  }

  island_sync::load_home();
  g_usb.init();
  g_state_mutex = xSemaphoreCreateMutex();
  g_tape_mutex = xSemaphoreCreateMutex();

#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
  xTaskCreatePinnedToCore(sim_task, "sim_task", 8192, nullptr, 5, &g_sim_task_handle, 0);
  xTaskCreatePinnedToCore(io_radio_task, "io_radio_task", 8192, nullptr, 4, &g_io_task_handle, 1);
#else
  xTaskCreatePinnedToCore(sim_task, "sim_task", 8192, nullptr, 5, &g_sim_task_handle, 0);
  xTaskCreatePinnedToCore(io_radio_task, "io_radio_task", 8192, nullptr, 4, &g_io_task_handle, 0);
#endif
}
