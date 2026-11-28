#pragma once

#include <cstddef>
#include <cstdint>

#include "esp_now.h"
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
  static constexpr int64_t DEADMAN_TIMEOUT_US = 2000000LL; // 2 seconds

  // Every Tiny Civ board (and the base station) sits on one fixed channel, so
  // lone boards always hear each other's beacons (tasks.md 2.8).
  bool init(uint8_t channel = 1u);
  bool enqueue_tx(const uint8_t* data, size_t len);
  bool pop_rx(EspNowPacketItem& out_item);
  void pump_tx();

  EspNowStats get_stats() const;

 private:
  bool init_wifi_and_espnow();
  void teardown_and_reinit();

  static void on_recv_cb(const esp_now_recv_info_t* info, const uint8_t* data, int data_len);
  static void on_send_cb(const esp_now_send_info_t* tx_info, esp_now_send_status_t status);

  QueueHandle_t rx_queue_ = nullptr;
  QueueHandle_t tx_queue_ = nullptr;

  volatile bool tx_in_flight_ = false;
  volatile bool last_tx_ok_ = true;
  int64_t tx_start_us_ = 0;
  uint32_t no_mem_streak_ = 0u;
  uint8_t current_channel_ = 1u;

  uint32_t tx_ok_ = 0u;
  uint32_t tx_drops_ = 0u;
  uint32_t rx_ok_ = 0u;
  uint16_t recoveries_ = 0u;
};

} // namespace transport
