#include "transport/espnow_transport.hpp"

#include <cstring>

#include "esp_log.h"
#include "esp_now.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/task.h"
#include "soc/soc_caps.h"
#include "transport/tape_sync.hpp"

namespace transport {

namespace {
const char* TAG = "espnow_tx";
const uint8_t BROADCAST_MAC[ESP_NOW_ETH_ALEN] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
EspNowTransport* g_instance = nullptr;
} // namespace

void EspNowTransport::on_recv_cb(const esp_now_recv_info_t* info, const uint8_t* data, int data_len) {
  (void)info;
  if (g_instance == nullptr || data == nullptr || data_len <= 0 ||
      static_cast<size_t>(data_len) > sim_core::ARCHIPELAGO_PACKET_MAX_SIZE) {
    return;
  }
  // Sort by magic (schemas.md 3a, tasks.md 3.5): sea-lane packets ("TC") go to the
  // simulation, tape-sync packets ("TB") to the sync handler, anything else (other
  // ESP-NOW gear nearby) is dropped and never reaches the tape.
  const bool is_tc = data_len >= 2 && data[0] == (sim_core::ARCHIPELAGO_MAGIC & 0xFFu) &&
                     data[1] == (sim_core::ARCHIPELAGO_MAGIC >> 8);
  const bool is_tb = transport::tb_is(data, static_cast<size_t>(data_len));
  if (!is_tc && !is_tb) {
    g_instance->rx_foreign_++;
    return;
  }
  EspNowPacketItem item{};
  item.len = static_cast<uint16_t>(data_len);
  std::memcpy(item.data, data, static_cast<size_t>(data_len));
  QueueHandle_t q = is_tc ? g_instance->rx_queue_ : g_instance->sync_queue_;
  if (q != nullptr && xQueueSend(q, &item, 0) == pdTRUE) {
    g_instance->rx_ok_++;
  }
}

void EspNowTransport::on_promiscuous_cb(void* buf, wifi_promiscuous_pkt_type_t type) {
  (void)buf;
  if (g_instance == nullptr || type != WIFI_PKT_MGMT) return;
  g_instance->overheard_.fetch_add(1u, std::memory_order_relaxed);
}

uint32_t EspNowTransport::take_overheard_frames() {
  return overheard_.exchange(0u, std::memory_order_relaxed);
}

void EspNowTransport::on_send_cb(const esp_now_send_info_t* tx_info, esp_now_send_status_t status) {
  (void)tx_info;
  if (g_instance == nullptr) return;
  g_instance->last_tx_ok_ = (status == ESP_NOW_SEND_SUCCESS);
  g_instance->tx_in_flight_ = false;
}

bool EspNowTransport::init_wifi_and_espnow() {
  wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
  if (esp_wifi_init(&cfg) != ESP_OK) {
    return false;
  }
  if (esp_wifi_set_storage(WIFI_STORAGE_RAM) != ESP_OK) {
    return false;
  }
  if (esp_wifi_set_mode(WIFI_MODE_STA) != ESP_OK) {
    return false;
  }
  if (esp_wifi_start() != ESP_OK) {
    return false;
  }

#if SOC_WIFI_SUPPORT_5G
  // Dual-band chips (C5, ...) stay on 2.4 GHz so every ESP32 can hear them.
  esp_err_t band_err = esp_wifi_set_band_mode(WIFI_BAND_MODE_2G_ONLY);
  if (band_err != ESP_OK) {
    ESP_LOGW(TAG, "esp_wifi_set_band_mode(2G_ONLY) returned %d", band_err);
  }
#endif

  esp_wifi_set_channel(current_channel_, WIFI_SECOND_CHAN_NONE);

  // Radio weather: count management frames on our channel. Failure only means
  // a calm forecast; ESP-NOW doesn't depend on it.
  wifi_promiscuous_filter_t filter{};
  filter.filter_mask = WIFI_PROMIS_FILTER_MASK_MGMT;
  esp_wifi_set_promiscuous_filter(&filter);
  esp_wifi_set_promiscuous_rx_cb(on_promiscuous_cb);
  if (esp_wifi_set_promiscuous(true) != ESP_OK) {
    ESP_LOGW(TAG, "promiscuous mode unavailable; radio weather stays calm");
  }

  if (esp_now_init() != ESP_OK) {
    return false;
  }
  if (esp_now_register_recv_cb(on_recv_cb) != ESP_OK) {
    return false;
  }
  if (esp_now_register_send_cb(on_send_cb) != ESP_OK) {
    return false;
  }

  esp_now_peer_info_t bcast{};
  std::memcpy(bcast.peer_addr, BROADCAST_MAC, ESP_NOW_ETH_ALEN);
  bcast.channel = 0; // Follow current Wi-Fi channel
  bcast.ifidx = WIFI_IF_STA;
  bcast.encrypt = false;
  if (!esp_now_is_peer_exist(BROADCAST_MAC)) {
    esp_now_add_peer(&bcast);
  }

  tx_in_flight_ = false;
  no_mem_streak_ = 0u;
  return true;
}

bool EspNowTransport::init(uint8_t channel) {
  g_instance = this;
  current_channel_ = (channel >= 1u && channel <= 13u) ? channel : 1u;
  if (rx_queue_ == nullptr) {
    rx_queue_ = xQueueCreate(RX_QUEUE_DEPTH, sizeof(EspNowPacketItem));
  }
  if (tx_queue_ == nullptr) {
    tx_queue_ = xQueueCreate(TX_QUEUE_DEPTH, sizeof(EspNowPacketItem));
  }
  if (sync_queue_ == nullptr) {
    sync_queue_ = xQueueCreate(SYNC_QUEUE_DEPTH, sizeof(EspNowPacketItem));
  }
  if (rx_queue_ == nullptr || tx_queue_ == nullptr) {
    return false;
  }
  return init_wifi_and_espnow();
}

void EspNowTransport::teardown_and_reinit() {
  ESP_LOGW(TAG, "Executing full ESP-NOW + Wi-Fi teardown recovery");
  esp_now_deinit();
  esp_wifi_stop();
  esp_wifi_deinit();
  vTaskDelay(pdMS_TO_TICKS(100));
  init_wifi_and_espnow();
  recoveries_++;
}

bool EspNowTransport::enqueue_tx(const uint8_t* data, size_t len) {
  if (tx_queue_ == nullptr || data == nullptr || len == 0u ||
      len > sim_core::ARCHIPELAGO_PACKET_MAX_SIZE) {
    return false;
  }
  EspNowPacketItem item{};
  item.len = static_cast<uint16_t>(len);
  std::memcpy(item.data, data, len);
  if (xQueueSend(tx_queue_, &item, 0) != pdTRUE) {
    tx_drops_++;
    return false;
  }
  return true;
}

bool EspNowTransport::pop_sync(EspNowPacketItem& out_item) {
  if (sync_queue_ == nullptr) return false;
  return xQueueReceive(sync_queue_, &out_item, 0) == pdTRUE;
}

bool EspNowTransport::pop_rx(EspNowPacketItem& out_item) {
  if (rx_queue_ == nullptr) return false;
  return xQueueReceive(rx_queue_, &out_item, 0) == pdTRUE;
}

void EspNowTransport::pump_tx() {
  const int64_t now_us = esp_timer_get_time();

  if (tx_in_flight_ && (now_us - tx_start_us_) >= DEADMAN_TIMEOUT_US) {
    ESP_LOGW(TAG, "ESP-NOW TX dead-man timer tripped; resetting FIFO");
    tx_in_flight_ = false;
    tx_drops_++;
  }

  // No channel sweep: two lone boards hopping 1..13 in lockstep stay a fixed
  // number of channels apart and may never hear each other (`history.md` 3.8).

  if (tx_in_flight_ || tx_queue_ == nullptr) {
    return;
  }

  EspNowPacketItem item{};
  if (xQueueReceive(tx_queue_, &item, 0) != pdTRUE) {
    return;
  }

  const esp_err_t err = esp_now_send(BROADCAST_MAC, item.data, item.len);
  if (err == ESP_OK) {
    tx_in_flight_ = true;
    tx_start_us_ = now_us;
    tx_ok_++;
    no_mem_streak_ = 0u;
  } else if (err == ESP_ERR_ESPNOW_NO_MEM) {
    tx_drops_++;
    no_mem_streak_++;
    if (no_mem_streak_ >= 3u) {
      teardown_and_reinit();
    }
  } else {
    tx_drops_++;
  }
}

EspNowStats EspNowTransport::get_stats() const {
  EspNowStats s{};
  s.tx_ok = tx_ok_;
  s.tx_drops = tx_drops_;
  s.rx_ok = rx_ok_;
  s.recoveries = recoveries_;
  s.channel = current_channel_;
  return s;
}

} // namespace transport
