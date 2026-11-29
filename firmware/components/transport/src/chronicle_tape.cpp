#include "transport/chronicle_tape.hpp"

#include <cstring>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sim_core/math.hpp"

namespace transport {

namespace {
const char* TAG = "chronicle_tape";

constexpr size_t align4(size_t n) {
  return (n + 3u) & ~size_t(3u);
}
} // namespace

uint16_t ChronicleTape::compute_record_crc(uint8_t type,
                                           uint8_t plen,
                                           uint32_t tick,
                                           const uint8_t* payload,
                                           uint8_t* scratch_264) {
  scratch_264[0] = type;
  scratch_264[1] = plen;
  scratch_264[2] = static_cast<uint8_t>(tick & 0xFFu);
  scratch_264[3] = static_cast<uint8_t>((tick >> 8) & 0xFFu);
  scratch_264[4] = static_cast<uint8_t>((tick >> 16) & 0xFFu);
  scratch_264[5] = static_cast<uint8_t>((tick >> 24) & 0xFFu);
  if (plen > 0u && payload != nullptr) {
    std::memcpy(scratch_264 + 6u, payload, plen);
  }
  return sim_core::crc16_ccitt(scratch_264, 6u + static_cast<size_t>(plen));
}

bool ChronicleTape::read_sector_header(uint32_t sector_idx, TapeSectorHeader& out_hdr) const {
  if (part_ == nullptr || sector_idx >= num_sectors_) return false;
  const size_t offset = static_cast<size_t>(sector_idx) * TAPE_SECTOR_BYTES;
  if (esp_partition_read(part_, offset, &out_hdr, sizeof(out_hdr)) != ESP_OK) {
    return false;
  }
  if (out_hdr.magic != TAPE_SECTOR_MAGIC || out_hdr.sector_seq == 0u) {
    return false;
  }
  const uint32_t calc = sim_core::crc32(reinterpret_cast<const uint8_t*>(&out_hdr), 12u);
  return calc == out_hdr.header_crc32;
}

bool ChronicleTape::open_new_sector(uint32_t sector_idx, uint32_t seq, uint32_t start_tick) {
  if (part_ == nullptr || sector_idx >= num_sectors_) return false;
  const size_t offset = static_cast<size_t>(sector_idx) * TAPE_SECTOR_BYTES;
  esp_err_t err = esp_partition_erase_range(part_, offset, TAPE_SECTOR_BYTES);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "erase failed sector %lu: %d", static_cast<unsigned long>(sector_idx), err);
    return false;
  }

  TapeSectorHeader hdr{};
  hdr.magic = TAPE_SECTOR_MAGIC;
  hdr.sector_seq = seq;
  hdr.start_tick = start_tick;
  hdr.header_crc32 = sim_core::crc32(reinterpret_cast<const uint8_t*>(&hdr), 12u);

  err = esp_partition_write(part_, offset, &hdr, sizeof(hdr));
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "write hdr failed sector %lu: %d", static_cast<unsigned long>(sector_idx), err);
    return false;
  }

  head_sector_ = sector_idx;
  head_offset_ = TAPE_SECTOR_HEADER_BYTES;
  next_sector_seq_ = seq + 1u;
  return true;
}

bool ChronicleTape::scan_sector(uint32_t sec, size_t& io_off, uint32_t& io_max_session) {
  while (io_off + sizeof(TapeRecordHeader) <= TAPE_SECTOR_BYTES) {
    TapeRecordHeader rh{};
    const size_t abs_off = static_cast<size_t>(sec) * TAPE_SECTOR_BYTES + io_off;
    if (esp_partition_read(part_, abs_off, &rh, sizeof(rh)) != ESP_OK) return false;
    if (rh.type == 0xFFu && rh.payload_len == 0xFFu && rh.crc16 == 0xFFFFu) return true;
    if (rh.payload_len > TAPE_MAX_PAYLOAD) return false;
    const size_t total_len = align4(sizeof(TapeRecordHeader) + rh.payload_len);
    if (io_off + total_len > TAPE_SECTOR_BYTES) return false;
    if (rh.payload_len > 0u &&
        esp_partition_read(part_, abs_off + sizeof(rh), read_buf_, rh.payload_len) != ESP_OK) {
      return false;
    }
    const uint16_t calc = compute_record_crc(
        rh.type, rh.payload_len, rh.tick, read_buf_, crc_scratch_);
    if (calc != rh.crc16) return false;
    if (rh.type == TapeRecordType::SESSION && rh.payload_len >= sizeof(TapeSessionPayload)) {
      TapeSessionPayload sp{};
      std::memcpy(&sp, read_buf_, sizeof(sp));
      if (sp.session_index > io_max_session) {
        io_max_session = sp.session_index;
      }
    }
    io_off += total_len;
  }
  return true;
}

bool ChronicleTape::init() {
  part_ = esp_partition_find_first(ESP_PARTITION_TYPE_DATA,
                                   static_cast<esp_partition_subtype_t>(0x41),
                                   "chronicle");
  if (part_ == nullptr) {
    ESP_LOGW(TAG, "Partition 'chronicle' not found; tape logging disabled");
    return false;
  }

  num_sectors_ = static_cast<uint32_t>(part_->size / TAPE_SECTOR_BYTES);
  if (num_sectors_ < 4u) {
    ESP_LOGE(TAG, "Partition 'chronicle' too small (%lu sectors)",
             static_cast<unsigned long>(num_sectors_));
    part_ = nullptr;
    return false;
  }

  bool found = false;
  uint32_t min_seq = 0u;
  uint32_t max_seq = 0u;
  uint32_t min_idx = 0u;
  uint32_t max_idx = 0u;

  for (uint32_t idx = 0u; idx < num_sectors_; idx++) {
    TapeSectorHeader hdr{};
    if (!read_sector_header(idx, hdr)) continue;
    if (!found) {
      found = true;
      min_seq = max_seq = hdr.sector_seq;
      min_idx = max_idx = idx;
    } else {
      if (hdr.sector_seq < min_seq) {
        min_seq = hdr.sector_seq;
        min_idx = idx;
      }
      if (hdr.sector_seq > max_seq) {
        max_seq = hdr.sector_seq;
        max_idx = idx;
      }
    }
  }

  if (!found) {
    oldest_sector_ = 0u;
    session_count_ = 0u;
    return open_new_sector(0u, 1u, 0u);
  }

  oldest_sector_ = min_idx;
  head_sector_ = max_idx;
  next_sector_seq_ = max_seq + 1u;

  // Scan the head sector to find the first unwritten 0xFF word.
  uint32_t max_session = 0u;
  size_t off = TAPE_SECTOR_HEADER_BYTES;
  const bool tail_corrupt = !scan_sector(head_sector_, off, max_session);

  // The head sector may hold no SESSION record yet (the tape rolled into it since
  // the last boot). Walk back through older sectors until one does, or a reboot
  // would restart the session numbering at 1.
  const uint32_t used = (head_sector_ >= oldest_sector_)
                            ? (head_sector_ - oldest_sector_) + 1u
                            : (num_sectors_ - oldest_sector_) + head_sector_ + 1u;
  uint32_t sec = head_sector_;
  uint32_t later_seq = max_seq;
  for (uint32_t step = 1u; max_session == 0u && step < used; step++) {
    sec = (sec + num_sectors_ - 1u) % num_sectors_;
    TapeSectorHeader sh{};
    if (!read_sector_header(sec, sh) || sh.sector_seq >= later_seq) break;
    later_seq = sh.sector_seq;
    size_t end = TAPE_SECTOR_HEADER_BYTES;
    scan_sector(sec, end, max_session);
    if ((step & 15u) == 0u) {
      vTaskDelay(pdMS_TO_TICKS(1));
    }
  }
  session_count_ = max_session;

  if (tail_corrupt || off + align4(sizeof(TapeRecordHeader) + 16u) > TAPE_SECTOR_BYTES) {
    const uint32_t next_idx = (head_sector_ + 1u) % num_sectors_;
    if (next_idx == oldest_sector_) {
      oldest_sector_ = (oldest_sector_ + 1u) % num_sectors_;
    }
    open_new_sector(next_idx, next_sector_seq_, 0u);
  } else {
    head_offset_ = static_cast<uint32_t>(off);
  }

  ESP_LOGI(TAG,
           "Initialized (%lu sectors): oldest=%lu head=%lu off=%lu nextSeq=%lu sessions=%lu",
           static_cast<unsigned long>(num_sectors_),
           static_cast<unsigned long>(oldest_sector_),
           static_cast<unsigned long>(head_sector_),
           static_cast<unsigned long>(head_offset_),
           static_cast<unsigned long>(next_sector_seq_),
           static_cast<unsigned long>(session_count_));
  return true;
}

bool ChronicleTape::append_record(uint8_t type, uint32_t tick, const uint8_t* payload, uint8_t len) {
  if (part_ == nullptr || len > TAPE_MAX_PAYLOAD) return false;

  const size_t aligned_len = align4(sizeof(TapeRecordHeader) + static_cast<size_t>(len));
  if (head_offset_ + aligned_len > TAPE_SECTOR_BYTES) {
    const uint32_t next_idx = (head_sector_ + 1u) % num_sectors_;
    if (next_idx == oldest_sector_) {
      oldest_sector_ = (oldest_sector_ + 1u) % num_sectors_;
    }
    if (!open_new_sector(next_idx, next_sector_seq_, tick)) {
      return false;
    }
  }

  TapeRecordHeader hdr{};
  hdr.type = type;
  hdr.payload_len = len;
  hdr.tick = tick;
  hdr.crc16 = compute_record_crc(type, len, tick, payload, crc_scratch_);

  std::memset(write_buf_, 0xFF, aligned_len);
  std::memcpy(write_buf_, &hdr, sizeof(hdr));
  if (len > 0u && payload != nullptr) {
    std::memcpy(write_buf_ + sizeof(hdr), payload, len);
  }

  const size_t abs_off =
      static_cast<size_t>(head_sector_) * TAPE_SECTOR_BYTES + static_cast<size_t>(head_offset_);
  if (esp_partition_write(part_, abs_off, write_buf_, aligned_len) != ESP_OK) {
    return false;
  }

  head_offset_ += static_cast<uint32_t>(aligned_len);
  records_written_++;
  return true;
}

bool ChronicleTape::append_event(uint32_t tick, const void* hist_event_16b) {
  return append_record(TapeRecordType::EVENT, tick, static_cast<const uint8_t*>(hist_event_16b), 16u);
}

bool ChronicleTape::append_noise(uint32_t tick, uint32_t rf_word) {
  uint8_t buf[4]{
      static_cast<uint8_t>(rf_word & 0xFFu),
      static_cast<uint8_t>((rf_word >> 8) & 0xFFu),
      static_cast<uint8_t>((rf_word >> 16) & 0xFFu),
      static_cast<uint8_t>((rf_word >> 24) & 0xFFu),
  };
  return append_record(TapeRecordType::NOISE, tick, buf, 4u);
}

bool ChronicleTape::append_packet(uint32_t tick, const uint8_t* pkt_bytes, uint8_t pkt_len) {
  return append_record(TapeRecordType::PACKET, tick, pkt_bytes, pkt_len);
}

bool ChronicleTape::append_session(uint32_t tick,
                                   uint8_t reason_boot,
                                   uint8_t flags,
                                   uint32_t unix_epoch_sec) {
  session_count_++;
  TapeSessionPayload sp{};
  sp.reason_boot = reason_boot;
  sp.flags = flags;
  sp.unix_epoch_sec = unix_epoch_sec;
  sp.session_index = session_count_;
  return append_record(TapeRecordType::SESSION,
                       tick,
                       reinterpret_cast<const uint8_t*>(&sp),
                       static_cast<uint8_t>(sizeof(sp)));
}

bool ChronicleTape::append_env(uint32_t tick, int8_t level, int8_t baseline, int8_t delta) {
  TapeEnvPayload tp{};
  tp.level = level;
  tp.baseline = baseline;
  tp.delta = delta;
  return append_record(TapeRecordType::ENV,
                       tick,
                       reinterpret_cast<const uint8_t*>(&tp),
                       static_cast<uint8_t>(sizeof(tp)));
}

bool ChronicleTape::replay_since(uint32_t min_tick,
                                 TapeReplayFn cb,
                                 void* ctx,
                                 uint32_t* out_max_tick) {
  if (out_max_tick) *out_max_tick = min_tick;
  if (part_ == nullptr || num_sectors_ == 0u) return false;

  uint32_t max_tick_seen = min_tick;
  uint32_t prev_seq = 0u;

  for (uint32_t step = 0u; step < num_sectors_; step++) {
    const uint32_t sec = (oldest_sector_ + step) % num_sectors_;
    TapeSectorHeader sh{};
    if (!read_sector_header(sec, sh)) {
      if (sec == head_sector_) break;
      continue;
    }
    if (prev_seq != 0u && sh.sector_seq <= prev_seq) {
      break;
    }
    prev_seq = sh.sector_seq;

    size_t off = TAPE_SECTOR_HEADER_BYTES;
    const size_t limit = (sec == head_sector_) ? static_cast<size_t>(head_offset_) : TAPE_SECTOR_BYTES;
    while (off + sizeof(TapeRecordHeader) <= limit) {
      TapeRecordHeader rh{};
      const size_t abs_off = static_cast<size_t>(sec) * TAPE_SECTOR_BYTES + off;
      if (esp_partition_read(part_, abs_off, &rh, sizeof(rh)) != ESP_OK) break;
      if (rh.type == 0xFFu && rh.payload_len == 0xFFu && rh.crc16 == 0xFFFFu) break;
      if (rh.payload_len > TAPE_MAX_PAYLOAD) break;

      const size_t aligned_len = align4(sizeof(TapeRecordHeader) + rh.payload_len);
      if (off + aligned_len > limit) break;

      if (rh.payload_len > 0u) {
        if (esp_partition_read(part_, abs_off + sizeof(rh), read_buf_, rh.payload_len) != ESP_OK) break;
      }
      const uint16_t calc = compute_record_crc(
          rh.type, rh.payload_len, rh.tick, read_buf_, crc_scratch_);
      if (calc == rh.crc16) {
        if (rh.tick > max_tick_seen) max_tick_seen = rh.tick;
        if (cb != nullptr && rh.tick >= min_tick) {
          cb(rh.type, rh.tick, read_buf_, rh.payload_len, ctx);
        }
      }
      off += aligned_len;
    }

    if (sec == head_sector_) break;
  }

  if (out_max_tick) *out_max_tick = max_tick_seen;
  return true;
}

void ChronicleTape::reset_read_cursor(uint32_t* out_sector,
                                      uint32_t* out_offset,
                                      uint32_t* out_remaining_sectors) const {
  if (out_sector) *out_sector = oldest_sector_;
  if (out_offset) *out_offset = TAPE_SECTOR_HEADER_BYTES;
  if (out_remaining_sectors) {
    if (num_sectors_ == 0u) {
      *out_remaining_sectors = 0u;
    } else if (head_sector_ >= oldest_sector_) {
      *out_remaining_sectors = (head_sector_ - oldest_sector_) + 1u;
    } else {
      *out_remaining_sectors = (num_sectors_ - oldest_sector_) + head_sector_ + 1u;
    }
  }
}

size_t ChronicleTape::read_chunk(uint32_t& cursor_sector,
                                 uint32_t& cursor_offset,
                                 uint32_t& remaining_sectors,
                                 uint8_t* out_buf,
                                 size_t max_bytes,
                                 bool& out_eof,
                                 uint16_t& out_rec_count) {
  out_eof = false;
  out_rec_count = 0u;
  if (part_ == nullptr || out_buf == nullptr || remaining_sectors == 0u) {
    out_eof = true;
    return 0u;
  }

  size_t written = 0u;
  while (remaining_sectors > 0u) {
    TapeSectorHeader sh{};
    if (!read_sector_header(cursor_sector, sh)) {
      remaining_sectors--;
      cursor_sector = (cursor_sector + 1u) % num_sectors_;
      cursor_offset = TAPE_SECTOR_HEADER_BYTES;
      continue;
    }

    const size_t limit =
        (cursor_sector == head_sector_) ? static_cast<size_t>(head_offset_) : TAPE_SECTOR_BYTES;
    bool packed_room_exhausted = false;

    while (cursor_offset + sizeof(TapeRecordHeader) <= limit) {
      TapeRecordHeader rh{};
      const size_t abs_off = static_cast<size_t>(cursor_sector) * TAPE_SECTOR_BYTES + cursor_offset;
      if (esp_partition_read(part_, abs_off, &rh, sizeof(rh)) != ESP_OK) {
        cursor_offset = static_cast<uint32_t>(limit);
        break;
      }
      if (rh.type == 0xFFu && rh.payload_len == 0xFFu && rh.crc16 == 0xFFFFu) {
        cursor_offset = static_cast<uint32_t>(limit);
        break;
      }
      if (rh.payload_len > TAPE_MAX_PAYLOAD) {
        cursor_offset = static_cast<uint32_t>(limit);
        break;
      }

      const size_t raw_rec_len = sizeof(TapeRecordHeader) + rh.payload_len;
      const size_t aligned_len = align4(raw_rec_len);
      if (cursor_offset + aligned_len > limit) {
        cursor_offset = static_cast<uint32_t>(limit);
        break;
      }

      if (written + raw_rec_len > max_bytes) {
        packed_room_exhausted = true;
        break;
      }

      if (rh.payload_len > 0u) {
        if (esp_partition_read(part_, abs_off + sizeof(rh), read_buf_, rh.payload_len) != ESP_OK) {
          cursor_offset = static_cast<uint32_t>(limit);
          break;
        }
      }
      const uint16_t calc = compute_record_crc(
          rh.type, rh.payload_len, rh.tick, read_buf_, crc_scratch_);
      cursor_offset += static_cast<uint32_t>(aligned_len);
      if (calc == rh.crc16) {
        std::memcpy(out_buf + written, &rh, sizeof(rh));
        if (rh.payload_len > 0u) {
          std::memcpy(out_buf + written + sizeof(rh), read_buf_, rh.payload_len);
        }
        written += raw_rec_len;
        out_rec_count++;
      }
    }

    if (packed_room_exhausted) {
      break;
    }

    remaining_sectors--;
    cursor_sector = (cursor_sector + 1u) % num_sectors_;
    cursor_offset = TAPE_SECTOR_HEADER_BYTES;
  }

  if (remaining_sectors == 0u) {
    out_eof = true;
  }
  return written;
}

size_t ChronicleTape::read_from(uint32_t seq,
                                uint32_t off,
                                uint8_t* out_buf,
                                size_t max_bytes,
                                uint32_t& next_seq,
                                uint32_t& next_off,
                                uint16_t& out_rec_count,
                                bool& out_eof) {
  out_rec_count = 0u;
  out_eof = true;
  next_seq = seq;
  next_off = off;
  if (part_ == nullptr || num_sectors_ == 0u) return 0u;

  TapeSectorHeader head_hdr{};
  if (!read_sector_header(head_sector_, head_hdr)) return 0u;
  const uint32_t head_seq = head_hdr.sector_seq;

  // Find the sector holding seq, walking from the oldest towards the head.
  uint32_t sector = oldest_sector_;
  uint32_t offset = TAPE_SECTOR_HEADER_BYTES;
  uint32_t remaining = 0u;
  uint32_t first_remaining = 0u;
  reset_read_cursor(nullptr, nullptr, &first_remaining);
  bool found = false;
  {
    uint32_t s = oldest_sector_;
    for (uint32_t k = 0; k < first_remaining; k++) {
      TapeSectorHeader h{};
      if (read_sector_header(s, h) && h.sector_seq == seq && seq != 0u) {
        sector = s;
        offset = off < TAPE_SECTOR_HEADER_BYTES ? TAPE_SECTOR_HEADER_BYTES : off;
        remaining = first_remaining - k;
        found = true;
        break;
      }
      s = (s + 1u) % num_sectors_;
      if ((k & 15u) == 15u) vTaskDelay(1);
    }
  }
  if (!found) {
    if (seq != 0u && seq >= head_seq) {  // already at (or past) the head: nothing new
      next_seq = head_seq;
      next_off = seq == head_seq ? off : head_offset_;
      return 0u;
    }
    sector = oldest_sector_;  // older than the tape holds, or a new world: from the start
    offset = TAPE_SECTOR_HEADER_BYTES;
    remaining = first_remaining;
  }

  bool eof = false;
  const size_t n = read_chunk(sector, offset, remaining, out_buf, max_bytes, eof, out_rec_count);
  if (eof) {
    next_seq = head_seq;
    next_off = head_offset_;
  } else {
    TapeSectorHeader h{};
    next_seq = read_sector_header(sector, h) ? h.sector_seq : head_seq;
    next_off = offset;
  }
  out_eof = eof || (next_seq == head_seq && next_off >= head_offset_);
  return n;
}

bool ChronicleTape::clear_all() {
  if (part_ == nullptr || num_sectors_ == 0u) return false;
  uint32_t erased = 0u;
  for (uint32_t idx = 0u; idx < num_sectors_; idx++) {
    TapeSectorHeader hdr{};
    const size_t off = static_cast<size_t>(idx) * TAPE_SECTOR_BYTES;
    if (esp_partition_read(part_, off, &hdr, sizeof(hdr)) == ESP_OK && hdr.magic == TAPE_SECTOR_MAGIC) {
      esp_partition_erase_range(part_, off, TAPE_SECTOR_BYTES);
      erased++;
      if ((erased & 3u) == 0u) {
        vTaskDelay(pdMS_TO_TICKS(5));
      }
    }
  }
  oldest_sector_ = 0u;
  session_count_ = 0u;
  records_written_ = 0u;
  return open_new_sector(0u, 1u, 0u);
}

} // namespace transport
