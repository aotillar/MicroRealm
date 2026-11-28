#pragma once

#include <cstddef>
#include <cstdint>

namespace sim_core {

// Portable arithmetic right shift matching JavaScript `>>` on signed 32-bit integers.
constexpr int32_t asr32(int32_t v, int shift) {
  return v >= 0 ? (v >> shift) : ~((~v) >> shift);
}

constexpr int32_t clamp_int(int32_t v, int32_t lo, int32_t hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

constexpr uint8_t clamp_u8(int32_t v) {
  return static_cast<uint8_t>(v <= 0 ? 0 : (v >= 255 ? 255 : v));
}

constexpr uint16_t clamp_u16(int32_t v) {
  return static_cast<uint16_t>(v <= 0 ? 0 : (v >= 65535 ? 65535 : v));
}

constexpr int8_t clamp_i8(int32_t v) {
  return static_cast<int8_t>(v <= -128 ? -128 : (v >= 127 ? 127 : v));
}

constexpr int16_t clamp_i16(int32_t v) {
  return static_cast<int16_t>(v <= -32768 ? -32768 : (v >= 32767 ? 32767 : v));
}

constexpr uint8_t sat_add_u8(int32_t a, int32_t b) {
  return clamp_u8(a + b);
}

constexpr uint8_t sat_sub_u8(int32_t a, int32_t b) {
  return clamp_u8(a - b);
}

constexpr uint16_t sat_add_u16(int32_t a, int32_t b) {
  return clamp_u16(a + b);
}

constexpr uint16_t sat_sub_u16(int32_t a, int32_t b) {
  return clamp_u16(a - b);
}

constexpr int8_t sat_add_i8(int32_t a, int32_t b) {
  return clamp_i8(a + b);
}

constexpr int8_t sat_sub_i8(int32_t a, int32_t b) {
  return clamp_i8(a - b);
}

constexpr int16_t sat_add_i16(int32_t a, int32_t b) {
  return clamp_i16(a + b);
}

constexpr int16_t sat_sub_i16(int32_t a, int32_t b) {
  return clamp_i16(a - b);
}

uint32_t crc32(const uint8_t* data, size_t len);
uint32_t crc32_with_zero_range(const uint8_t* data, size_t len, size_t zero_start, size_t zero_len);

uint16_t crc16_ccitt(const uint8_t* data, size_t len);
uint16_t crc16_ccitt_with_zero_range(const uint8_t* data, size_t len, size_t zero_start, size_t zero_len);

} // namespace sim_core
