#include "sim_core/math.hpp"

#include <utility>

namespace sim_core {

namespace {

constexpr uint32_t compute_crc32_entry(uint32_t idx) {
  uint32_t c = idx;
  for (int k = 0; k < 8; k++) {
    c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
  }
  return c;
}

constexpr uint16_t compute_crc16_entry(uint16_t idx) {
  uint16_t c = static_cast<uint16_t>(idx << 8);
  for (int k = 0; k < 8; k++) {
    c = (c & 0x8000u) ? static_cast<uint16_t>((c << 1) ^ 0x1021u) : static_cast<uint16_t>(c << 1);
  }
  return c;
}

template <size_t... Is>
constexpr auto make_crc32_table(std::index_sequence<Is...>) {
  struct Table {
    uint32_t data[sizeof...(Is)];
  };
  return Table{{compute_crc32_entry(static_cast<uint32_t>(Is))...}};
}

template <size_t... Is>
constexpr auto make_crc16_table(std::index_sequence<Is...>) {
  struct Table {
    uint16_t data[sizeof...(Is)];
  };
  return Table{{compute_crc16_entry(static_cast<uint16_t>(Is))...}};
}

constexpr auto CRC32_TABLE = make_crc32_table(std::make_index_sequence<256>{});
constexpr auto CRC16_TABLE = make_crc16_table(std::make_index_sequence<256>{});

} // namespace

uint32_t crc32(const uint8_t* data, size_t len) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < len; i++) {
    crc = CRC32_TABLE.data[(crc ^ data[i]) & 0xFFu] ^ (crc >> 8);
  }
  return crc ^ 0xFFFFFFFFu;
}

uint32_t crc32_with_zero_range(const uint8_t* data, size_t len, size_t zero_start, size_t zero_len) {
  uint32_t crc = 0xFFFFFFFFu;
  const size_t zero_end = zero_start + zero_len;
  for (size_t i = 0; i < len; i++) {
    const uint8_t b = (i >= zero_start && i < zero_end) ? 0u : data[i];
    crc = CRC32_TABLE.data[(crc ^ b) & 0xFFu] ^ (crc >> 8);
  }
  return crc ^ 0xFFFFFFFFu;
}

uint16_t crc16_ccitt(const uint8_t* data, size_t len) {
  uint16_t crc = 0xFFFFu;
  for (size_t i = 0; i < len; i++) {
    const uint8_t idx = static_cast<uint8_t>((crc >> 8) ^ data[i]);
    crc = static_cast<uint16_t>((crc << 8) ^ CRC16_TABLE.data[idx]);
  }
  return crc;
}

uint16_t crc16_ccitt_with_zero_range(const uint8_t* data,
                                     size_t len,
                                     size_t zero_start,
                                     size_t zero_len) {
  uint16_t crc = 0xFFFFu;
  const size_t zero_end = zero_start + zero_len;
  for (size_t i = 0; i < len; i++) {
    const uint8_t b = (i >= zero_start && i < zero_end) ? 0u : data[i];
    const uint8_t idx = static_cast<uint8_t>((crc >> 8) ^ b);
    crc = static_cast<uint16_t>((crc << 8) ^ CRC16_TABLE.data[idx]);
  }
  return crc;
}

} // namespace sim_core
