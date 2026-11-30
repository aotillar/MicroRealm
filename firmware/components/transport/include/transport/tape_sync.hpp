#pragma once

// Tape sync between an island and its base station ("TB" packets, schemas.md 3a,
// tasks.md 3.4). Shared by the island firmware and firmware_base.

#include <cstddef>
#include <cstdint>

namespace transport {

inline constexpr uint16_t TB_MAGIC = 0x5442u;  // "TB"
inline constexpr uint8_t TB_VER = 1u;
inline constexpr size_t TB_MAX_RECORD_BYTES = 200u;
inline constexpr size_t TB_SNAP_PART_BYTES = 200u;

namespace TbType {
inline constexpr uint8_t HELLO = 1;
inline constexpr uint8_t OFFER = 2;
inline constexpr uint8_t CURSOR = 3;
inline constexpr uint8_t DATA = 4;
inline constexpr uint8_t SNAP = 5;
inline constexpr uint8_t SNAP_ACK = 6;
}  // namespace TbType

struct __attribute__((packed)) TbHeader {
  uint16_t magic;
  uint8_t ver;
  uint8_t type;
  uint32_t src_id;
  uint32_t dst_id;  // 0 = everyone
};
static_assert(sizeof(TbHeader) == 12, "TbHeader must be 12 bytes");

struct __attribute__((packed)) TbHello {
  TbHeader h;
  uint32_t unix_sec;
};

struct __attribute__((packed)) TbOffer {
  TbHeader h;
  uint32_t world_seed;
  uint32_t tick;
  // The island's clock, 0 if it has none (tasks.md 3.13). A base that lost its clock
  // in a power cut takes it from here. Islands older than 3.13 send the OFFER without
  // this field; a base reads it only when the frame is long enough.
  uint32_t unix_sec;
};
inline constexpr size_t TB_OFFER_MIN_BYTES = 20u;  // the OFFER before 3.13

inline constexpr uint8_t TB_CURSOR_FLAG_FULL = 0x01u;
struct __attribute__((packed)) TbCursor {
  TbHeader h;
  uint32_t world_seed;
  uint32_t seq;
  uint32_t off;
  uint8_t flags;
};

struct __attribute__((packed)) TbData {
  TbHeader h;
  uint32_t world_seed;
  uint32_t seq;
  uint32_t off;
  uint32_t next_seq;
  uint32_t next_off;
  uint16_t count;
  uint8_t len;
  uint8_t eof;
  uint8_t records[TB_MAX_RECORD_BYTES];
};
static_assert(sizeof(TbData) <= 250, "TbData must fit one ESP-NOW frame");

struct __attribute__((packed)) TbSnap {
  TbHeader h;
  uint32_t world_seed;
  uint32_t tick;
  uint8_t part;
  uint8_t parts;
  uint8_t len;
  uint8_t pad;
  uint8_t bytes[TB_SNAP_PART_BYTES];
};
static_assert(sizeof(TbSnap) <= 250, "TbSnap must fit one ESP-NOW frame");

struct __attribute__((packed)) TbSnapAck {
  TbHeader h;
  uint32_t world_seed;
  uint8_t part;
};

inline void tb_header(TbHeader& h, uint8_t type, uint32_t src, uint32_t dst) {
  h.magic = TB_MAGIC;
  h.ver = TB_VER;
  h.type = type;
  h.src_id = src;
  h.dst_id = dst;
}

inline bool tb_is(const uint8_t* data, size_t len) {
  return len >= sizeof(TbHeader) && data[0] == (TB_MAGIC & 0xFFu) && data[1] == (TB_MAGIC >> 8) &&
         data[2] == TB_VER;
}

}  // namespace transport
