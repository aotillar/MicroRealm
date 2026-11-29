#pragma once

#include <cstddef>
#include <cstdint>

#include "esp_partition.h"

namespace transport {

inline constexpr uint32_t TAPE_SECTOR_MAGIC = 0x54435450u; // "TCTP"
inline constexpr size_t TAPE_SECTOR_BYTES = 4096u;
inline constexpr size_t TAPE_SECTOR_HEADER_BYTES = 16u;
inline constexpr size_t TAPE_MAX_PAYLOAD = 250u;
inline constexpr uint32_t TAPE_TARGET_SECTORS = 384u; // 1.5 MB = 384 x 4 KB

namespace TapeRecordType {
inline constexpr uint8_t EVENT = 1;
inline constexpr uint8_t NOISE = 2;
inline constexpr uint8_t PACKET = 3;
inline constexpr uint8_t SESSION = 4;
inline constexpr uint8_t ENV = 5; // radio weather (was TEMP, die temperature; same layout)
} // namespace TapeRecordType

struct __attribute__((packed)) TapeSectorHeader {
  uint32_t magic;
  uint32_t sector_seq;
  uint32_t start_tick;
  uint32_t header_crc32;
};
static_assert(sizeof(TapeSectorHeader) == TAPE_SECTOR_HEADER_BYTES,
              "TapeSectorHeader must be 16 bytes");

struct __attribute__((packed)) TapeRecordHeader {
  uint8_t type;
  uint8_t payload_len;
  uint16_t crc16;
  uint32_t tick;
};
static_assert(sizeof(TapeRecordHeader) == 8u, "TapeRecordHeader must be 8 bytes");

struct __attribute__((packed)) TapeSessionPayload {
  uint8_t reason_boot;
  uint8_t flags; // bit0:has_wall_clock, bit1:long_night
  uint16_t reserved;
  uint32_t unix_epoch_sec;
  uint32_t session_index;
};
static_assert(sizeof(TapeSessionPayload) == 12u, "TapeSessionPayload must be 12 bytes");

// Radio weather sample (tasks.md 3.2). Levels are 2*log2 of overheard Wi-Fi
// management frames per minute, so a delta of 4 is a 4x change from normal.
struct __attribute__((packed)) TapeEnvPayload {
  int8_t level;
  int8_t baseline;
  int8_t delta;
  uint8_t reserved;
};
static_assert(sizeof(TapeEnvPayload) == 4u, "TapeEnvPayload must be 4 bytes");

using TapeReplayFn = void (*)(uint8_t type,
                              uint32_t tick,
                              const uint8_t* payload,
                              uint8_t len,
                              void* ctx);

class ChronicleTape {
 public:
  bool init();

  bool append_record(uint8_t type, uint32_t tick, const uint8_t* payload, uint8_t len);
  bool append_event(uint32_t tick, const void* hist_event_16b);
  bool append_noise(uint32_t tick, uint32_t rf_word);
  bool append_packet(uint32_t tick, const uint8_t* pkt_bytes, uint8_t pkt_len);
  bool append_session(uint32_t tick, uint8_t reason_boot, uint8_t flags, uint32_t unix_epoch_sec);
  bool append_env(uint32_t tick, int8_t level, int8_t baseline, int8_t delta);

  bool replay_since(uint32_t min_tick,
                    TapeReplayFn cb,
                    void* ctx,
                    uint32_t* out_max_tick = nullptr);

  void reset_read_cursor(uint32_t* out_sector, uint32_t* out_offset, uint32_t* out_remaining_sectors) const;
  size_t read_chunk(uint32_t& cursor_sector,
                    uint32_t& cursor_offset,
                    uint32_t& remaining_sectors,
                    uint8_t* out_buf,
                    size_t max_bytes,
                    bool& out_eof,
                    uint16_t& out_rec_count);

  // Tape sync (schemas.md 3a): read packed records from the position (seq, off),
  // where seq is a sector's sector_seq and off the byte offset in it; (0, 0) or a
  // position older than the oldest sector starts at the oldest record. Returns the
  // bytes written and the position just past them; eof when that is the head.
  size_t read_from(uint32_t seq,
                   uint32_t off,
                   uint8_t* out_buf,
                   size_t max_bytes,
                   uint32_t& next_seq,
                   uint32_t& next_off,
                   uint16_t& out_rec_count,
                   bool& out_eof);

  bool clear_all();

  bool is_ready() const { return part_ != nullptr; }
  uint32_t total_sectors() const { return num_sectors_; }
  uint32_t oldest_sector() const { return oldest_sector_; }
  uint32_t head_sector() const { return head_sector_; }
  uint32_t head_offset() const { return head_offset_; }
  uint32_t session_count() const { return session_count_; }
  uint32_t records_written() const { return records_written_; }

 private:
  bool open_new_sector(uint32_t sector_idx, uint32_t seq, uint32_t start_tick);
  bool read_sector_header(uint32_t sector_idx, TapeSectorHeader& out_hdr) const;
  // Walk records from io_off; leaves io_off at the first unwritten word and raises
  // io_max_session to the highest SESSION index seen. False on a corrupt record.
  bool scan_sector(uint32_t sec, size_t& io_off, uint32_t& io_max_session);
  static uint16_t compute_record_crc(uint8_t type,
                                     uint8_t plen,
                                     uint32_t tick,
                                     const uint8_t* payload,
                                     uint8_t* scratch_264);

  const esp_partition_t* part_ = nullptr;
  uint32_t num_sectors_ = 0u;
  uint32_t oldest_sector_ = 0u;
  uint32_t head_sector_ = 0u;
  uint32_t head_offset_ = TAPE_SECTOR_HEADER_BYTES;
  uint32_t next_sector_seq_ = 1u;
  uint32_t session_count_ = 0u;
  uint32_t records_written_ = 0u;

  uint8_t write_buf_[272]{};
  uint8_t crc_scratch_[264]{};
  uint8_t read_buf_[272]{};
};

} // namespace transport
