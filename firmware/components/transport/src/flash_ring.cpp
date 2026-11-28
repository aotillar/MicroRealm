#include "transport/flash_ring.hpp"

#include <cstring>

#include "esp_log.h"
#include "sim_core/math.hpp"

namespace transport {

namespace {
const char* TAG = "flash_ring";
} // namespace

bool FlashRing::init() {
  part_ = esp_partition_find_first(ESP_PARTITION_TYPE_DATA,
                                   static_cast<esp_partition_subtype_t>(0x40),
                                   "sim_ring");
  if (part_ == nullptr) {
    ESP_LOGE(TAG, "Partition 'sim_ring' not found");
    return false;
  }
  if (part_->size < FLASH_RING_TOTAL_BYTES) {
    ESP_LOGE(TAG, "Partition 'sim_ring' too small: %lu", static_cast<unsigned long>(part_->size));
    part_ = nullptr;
    return false;
  }
  return true;
}

bool FlashRing::load_latest(sim_core::WorldState& out_state, uint32_t* out_seq) {
  if (part_ == nullptr) return false;

  bool found = false;
  uint32_t best_seq = 0u;
  uint32_t best_idx = 0u;

  for (uint32_t idx = 0u; idx < FLASH_RING_SECTORS; idx++) {
    const size_t offset = static_cast<size_t>(idx) * FLASH_SECTOR_BYTES;
    if (esp_partition_read(part_, offset, &sector_buf_, sizeof(sector_buf_)) != ESP_OK) {
      continue;
    }
    if (sector_buf_.magic != FLASH_SECTOR_MAGIC || sector_buf_.seq == 0u) {
      continue;
    }
    const uint32_t hdr_crc = sim_core::crc32(reinterpret_cast<const uint8_t*>(&sector_buf_), 12u);
    if (hdr_crc != sector_buf_.header_crc32) {
      continue;
    }
    const uint32_t pay_crc = sim_core::crc32(
        reinterpret_cast<const uint8_t*>(&sector_buf_.state), sizeof(sim_core::WorldState));
    if (pay_crc != sector_buf_.payload_crc32) {
      continue;
    }
    const uint32_t ws_crc = sim_core::crc32_with_zero_range(
        reinterpret_cast<const uint8_t*>(&sector_buf_.state), sizeof(sim_core::WorldState), 40u, 4u);
    if (ws_crc != sector_buf_.state.header.crc32) {
      continue;
    }

    if (!found || sector_buf_.seq > best_seq) {
      found = true;
      best_seq = sector_buf_.seq;
      best_idx = idx;
      std::memcpy(&best_state_buf_, &sector_buf_.state, sizeof(sim_core::WorldState));
    }
  }

  if (!found) {
    next_sector_ = 0u;
    next_seq_ = 1u;
    latest_seq_ = 0u;
    if (out_seq) *out_seq = 0u;
    return false;
  }

  std::memcpy(&out_state, &best_state_buf_, sizeof(sim_core::WorldState));
  latest_seq_ = best_seq;
  next_seq_ = best_seq + 1u;
  next_sector_ = (best_idx + 1u) % FLASH_RING_SECTORS;
  if (out_seq) *out_seq = best_seq;
  ESP_LOGI(TAG,
           "Recovered WorldState from sector %lu seq=%lu tick=%lu",
           static_cast<unsigned long>(best_idx),
           static_cast<unsigned long>(best_seq),
           static_cast<unsigned long>(out_state.header.tick));
  return true;
}

bool FlashRing::save_checkpoint(const sim_core::WorldState& state) {
  if (part_ == nullptr) return false;

  std::memset(&sector_buf_, 0, sizeof(sector_buf_));
  sector_buf_.magic = FLASH_SECTOR_MAGIC;
  sector_buf_.seq = next_seq_;
  std::memcpy(&sector_buf_.state, &state, sizeof(sim_core::WorldState));
  sector_buf_.state.header.crc32 = sim_core::crc32_with_zero_range(
      reinterpret_cast<const uint8_t*>(&sector_buf_.state), sizeof(sim_core::WorldState), 40u, 4u);
  sector_buf_.payload_crc32 = sim_core::crc32(
      reinterpret_cast<const uint8_t*>(&sector_buf_.state), sizeof(sim_core::WorldState));
  sector_buf_.header_crc32 = sim_core::crc32(reinterpret_cast<const uint8_t*>(&sector_buf_), 12u);

  const size_t offset = static_cast<size_t>(next_sector_) * FLASH_SECTOR_BYTES;
  esp_err_t err = esp_partition_erase_range(part_, offset, FLASH_SECTOR_BYTES);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "erase_range failed at sector %lu: %d", static_cast<unsigned long>(next_sector_), err);
    return false;
  }

  err = esp_partition_write(part_, offset, &sector_buf_, sizeof(sector_buf_));
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "partition_write failed at sector %lu: %d", static_cast<unsigned long>(next_sector_), err);
    return false;
  }

  latest_seq_ = next_seq_;
  next_seq_++;
  next_sector_ = (next_sector_ + 1u) % FLASH_RING_SECTORS;
  return true;
}

} // namespace transport
