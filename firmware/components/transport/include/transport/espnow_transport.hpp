#pragma once

#include <atomic>

#include <cstddef>
#include <cstdint>

#include "esp_now.h"
#include "esp_wifi_types.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "sim_core/constants.hpp"

namespace transport {

struct EspNowPacketItem {
  uint16_t len;
  uint8_t data[sim_core::ARCHIPELAGO_PACKET_MAX_SIZE];
};

struct EspNowStats {
  uint32_t tx_ok = 0u;
  uint32_t tx_drops = 0u;
  uint32_t rx_ok = 0u;
  uint16_t recoveries = 0u;
  uint8_t channel = 1u;
};

class EspNowTransport {
 public:
  static constexpr uint32_t RX_QUEUE_DEPTH = 16u;
  static constexpr uint32_t TX_QUEUE_DEPTH = 16u;
  static constexpr uint32_t SYNC_QUEUE_DEPTH = 8u;
  static constexpr int64_t DEADMAN_TIMEOUT_US = 2000000LL; // 2 seconds

  // Every Tiny Civ board (and the base station) sits on one fixed channel, so
  // lone boards always hear each other's beacons (`history.md` 3.8).
  bool init(uint8_t channel = 1u);
  bool enqueue_tx(const uint8_t* data, size_t len);
  bool pop_rx(EspNowPacketItem& out_item);
  // Tape-sync ("TB") frames, kept apart from the sea lanes (schemas.md 3a).
  bool pop_sync(EspNowPacketItem& out_item);
  uint32_t rx_foreign() const { return rx_foreign_; }
  void pump_tx();

  EspNowStats get_stats() const;

  // Radio weather (tasks.md 3.2): Wi-Fi management frames (beacons, probes from
  // phones, ...) overheard on this board's channel since the last call, in
  // promiscuous mode. Every Wi-Fi ESP32 has it; no scan, no channel change.
  uint32_t take_overheard_frames();

 private:
  bool init_wifi_and_espnow();
  void teardown_and_reinit();

  static void on_recv_cb(const esp_now_recv_info_t* info, const uint8_t* data, int data_len);
  static void on_send_cb(const esp_now_send_info_t* tx_info, esp_now_send_status_t status);
  static void on_promiscuous_cb(void* buf, wifi_promiscuous_pkt_type_t type);

  QueueHandle_t rx_queue_ = nullptr;
  QueueHandle_t tx_queue_ = nullptr;
  QueueHandle_t sync_queue_ = nullptr;

  volatile bool tx_in_flight_ = false;
  volatile bool last_tx_ok_ = true;
  int64_t tx_start_us_ = 0;
  uint32_t no_mem_streak_ = 0u;
  uint8_t current_channel_ = 1u;

  uint32_t tx_ok_ = 0u;
  uint32_t tx_drops_ = 0u;
  uint32_t rx_ok_ = 0u;
  uint32_t rx_foreign_ = 0u;
  uint16_t recoveries_ = 0u;
  std::atomic<uint32_t> overheard_{0u};
};

} // namespace transport
