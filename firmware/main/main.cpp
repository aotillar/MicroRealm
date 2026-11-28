#include <cstdint>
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
#include "nvs_flash.h"
#include "sdkconfig.h"

#include "sim_core/archipelago.hpp"
#include "sim_core/constants.hpp"
#include "sim_core/engine.hpp"
#include "transport/espnow_transport.hpp"
#include "transport/flash_ring.hpp"
#include "transport/usb_serial_transport.hpp"

namespace {

const char* TAG = "tinyciv";

sim_core::SimEngine g_engine;
sim_core::ArchipelagoNode* g_archipelago = nullptr;
transport::FlashRing g_flash_ring;
transport::EspNowTransport g_espnow;
transport::UsbSerialTransport g_usb;

SemaphoreHandle_t g_state_mutex = nullptr;
TaskHandle_t g_sim_task_handle = nullptr;
TaskHandle_t g_io_task_handle = nullptr;

volatile uint32_t g_tick_ms = CONFIG_TINYCIV_TICK_MS;
volatile bool g_req_snapshot = false;
volatile bool g_req_annals = false;
volatile bool g_req_telemetry = false;
volatile bool g_req_checkpoint = false;
bool g_flash_recovered = false;
bool g_wifi_rf_ready = false;
uint8_t g_reset_reason = 0u;

sim_core::WorldState g_checkpoint_copy{};
sim_core::WorldState g_tx_snapshot_copy{};
sim_core::HistEvent g_event_batch[64]{};

bool espnow_tx_callback(const uint8_t* data, size_t len, void* ctx) {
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

void sim_task(void* arg) {
  (void)arg;
  esp_task_wdt_add(nullptr);

  int64_t last_step_us = esp_timer_get_time();

  for (;;) {
    esp_task_wdt_reset();

    const int64_t now_us = esp_timer_get_time();
    const int64_t interval_us = static_cast<int64_t>(g_tick_ms) * 1000LL;
    bool did_step = false;
    bool do_checkpoint = g_req_checkpoint;

    if (now_us - last_step_us >= interval_us) {
      last_step_us = now_us;
      if (xSemaphoreTake(g_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        transport::EspNowPacketItem rx_item{};
        while (g_espnow.pop_rx(rx_item)) {
          if (g_archipelago != nullptr) {
            g_archipelago->receive_packet(rx_item.data, rx_item.len);
          }
        }

#if CONFIG_TINYCIV_LIVE_RF_ENTROPY
        if (g_wifi_rf_ready &&
            (g_engine.state.header.tick % static_cast<uint32_t>(CONFIG_TINYCIV_RF_ENTROPY_INTERVAL_TICKS)) == 0u) {
          uint32_t rf_word = 0u;
          esp_fill_random(&rf_word, sizeof(rf_word));
          g_engine.mix_entropy(rf_word);
        }
#endif
        g_engine.step();
        g_engine.update_crc32();
        did_step = true;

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
        xSemaphoreGive(g_state_mutex);
        g_flash_ring.save_checkpoint(g_checkpoint_copy);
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

void io_radio_task(void* arg) {
  (void)arg;
  esp_task_wdt_add(nullptr);

  int64_t last_periodic_us = esp_timer_get_time();
  bool was_connected = false;

  for (;;) {
    esp_task_wdt_reset();

    const bool has_peers = g_archipelago != nullptr && g_archipelago->stats.beacons_received > 0u;
    g_espnow.pump_tx(has_peers);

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
        if ((cmd.flags & transport::ACK_FLAG_SET_TICK_MS) != 0u) {
          g_tick_ms = cmd.tick_ms_override >= 50u ? cmd.tick_ms_override : CONFIG_TINYCIV_TICK_MS;
        }
      }
    }

    const bool connected = g_usb.is_connected();
    if (connected && !was_connected) {
      g_req_snapshot = true;
      g_req_annals = true;
      g_req_telemetry = true;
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
  g_wifi_rf_ready = g_espnow.init();
  if (!g_wifi_rf_ready) {
    ESP_LOGE(TAG, "ESP-NOW init failed");
  }

  uint8_t mac[6]{};
  esp_read_mac(mac, ESP_MAC_EFUSE_FACTORY);
  const uint32_t board_id =
      (static_cast<uint32_t>(mac[2]) << 24) | (static_cast<uint32_t>(mac[3]) << 16) |
      (static_cast<uint32_t>(mac[4]) << 8) | static_cast<uint32_t>(mac[5]);

  g_flash_ring.init();
  uint32_t recovered_seq = 0u;
  if (g_flash_ring.load_latest(g_checkpoint_copy, &recovered_seq)) {
    g_engine.load_state(g_checkpoint_copy);
    g_flash_recovered = true;
  } else {
    uint32_t seed = 0u;
    esp_fill_random(&seed, sizeof(seed));
    if (seed == 0u) seed = 0x54431337u;
    g_engine.init(seed, board_id);
    g_flash_recovered = false;
  }

  static sim_core::ArchipelagoNode archipelago_node(
      g_engine, espnow_tx_callback, &g_espnow, 24u, 36u, true, 20000u);
  g_archipelago = &archipelago_node;
  g_engine.attach_archipelago(g_archipelago);

  g_usb.init();
  g_state_mutex = xSemaphoreCreateMutex();

#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
  xTaskCreatePinnedToCore(sim_task, "sim_task", 8192, nullptr, 5, &g_sim_task_handle, 0);
  xTaskCreatePinnedToCore(io_radio_task, "io_radio_task", 8192, nullptr, 4, &g_io_task_handle, 1);
#else
  xTaskCreatePinnedToCore(sim_task, "sim_task", 8192, nullptr, 5, &g_sim_task_handle, 0);
  xTaskCreatePinnedToCore(io_radio_task, "io_radio_task", 8192, nullptr, 4, &g_io_task_handle, 0);
#endif
}
