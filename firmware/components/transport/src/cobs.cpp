#include "transport/cobs.hpp"

#include <cstring>

#include "sim_core/math.hpp"

namespace transport {

size_t cobs_encode(const uint8_t* src, size_t len, uint8_t* dst, size_t dst_cap) {
  if (dst == nullptr || dst_cap == 0u) return 0u;
  if (len > 0u && src == nullptr) return 0u;

  size_t read_idx = 0u;
  size_t write_idx = 1u;
  size_t code_idx = 0u;
  uint8_t code = 1u;

  while (read_idx < len) {
    if (write_idx >= dst_cap) return 0u;
    const uint8_t b = src[read_idx++];
    if (b == 0u) {
      dst[code_idx] = code;
      code_idx = write_idx++;
      code = 1u;
    } else {
      dst[write_idx++] = b;
      code++;
      if (code == 0xFFu) {
        dst[code_idx] = code;
        if (read_idx < len) {
          if (write_idx >= dst_cap) return 0u;
          code_idx = write_idx++;
          code = 1u;
        } else {
          // Avoid emitting an extra trailing 0x01 block if input ends on exact 254-byte run
          code = 0u;
        }
      }
    }
  }

  if (code != 0u) {
    dst[code_idx] = code;
  }
  return write_idx;
}

bool cobs_decode(const uint8_t* src, size_t len, uint8_t* dst, size_t dst_cap, size_t* out_len) {
  if (out_len == nullptr) return false;
  *out_len = 0u;
  if (len == 0u) return true;
  if (src == nullptr || dst == nullptr) return false;

  size_t read_idx = 0u;
  size_t write_idx = 0u;

  while (read_idx < len) {
    const uint8_t code = src[read_idx++];
    if (code == 0u) return false;
    const size_t copy_len = static_cast<size_t>(code - 1u);
    if (read_idx + copy_len > len) return false;

    for (size_t i = 0u; i < copy_len; i++) {
      const uint8_t b = src[read_idx++];
      if (b == 0u) return false;
      if (write_idx >= dst_cap) return false;
      dst[write_idx++] = b;
    }

    if (code < 0xFFu && read_idx < len) {
      if (write_idx >= dst_cap) return false;
      dst[write_idx++] = 0u;
    }
  }

  *out_len = write_idx;
  return true;
}

size_t encode_wire_frame(uint8_t frame_type,
                         const uint8_t* payload,
                         size_t payload_len,
                         uint8_t* raw_scratch,
                         size_t raw_scratch_cap,
                         uint8_t* out_frame,
                         size_t out_cap) {
  if (payload_len > WIRE_MAX_PAYLOAD || out_frame == nullptr || raw_scratch == nullptr) return 0u;
  if (payload_len > 0u && payload == nullptr) return 0u;
  const size_t body_len = WIRE_HEADER_SIZE + payload_len;
  if (body_len + WIRE_CRC_SIZE > raw_scratch_cap) return 0u;

  raw_scratch[0] = frame_type;
  raw_scratch[1] = static_cast<uint8_t>(payload_len & 0xFFu);
  raw_scratch[2] = static_cast<uint8_t>((payload_len >> 8) & 0xFFu);
  if (payload_len > 0u) {
    std::memcpy(&raw_scratch[WIRE_HEADER_SIZE], payload, payload_len);
  }
  const uint16_t crc = sim_core::crc16_ccitt(raw_scratch, body_len);
  raw_scratch[body_len] = static_cast<uint8_t>(crc & 0xFFu);
  raw_scratch[body_len + 1u] = static_cast<uint8_t>((crc >> 8) & 0xFFu);

  const size_t enc_len =
      cobs_encode(raw_scratch, body_len + WIRE_CRC_SIZE, out_frame, out_cap > 0u ? out_cap - 1u : 0u);
  if (enc_len == 0u || enc_len + 1u > out_cap) {
    return 0u;
  }
  out_frame[enc_len] = 0x00u;
  return enc_len + 1u;
}

bool decode_wire_frame(const uint8_t* encoded_no_zero,
                       size_t encoded_len,
                       uint8_t* out_type,
                       uint8_t* out_payload,
                       size_t payload_cap,
                       size_t* out_payload_len) {
  if (encoded_no_zero == nullptr || out_type == nullptr || out_payload_len == nullptr) {
    return false;
  }
  uint8_t raw[WIRE_HEADER_SIZE + 512 + WIRE_CRC_SIZE]{};
  size_t raw_len = 0u;
  if (!cobs_decode(encoded_no_zero, encoded_len, raw, sizeof(raw), &raw_len)) {
    return false;
  }
  if (raw_len < WIRE_HEADER_SIZE + WIRE_CRC_SIZE) {
    return false;
  }
  const uint8_t frame_type = raw[0];
  const size_t plen = static_cast<size_t>(raw[1] | (static_cast<size_t>(raw[2]) << 8));
  if (raw_len != WIRE_HEADER_SIZE + plen + WIRE_CRC_SIZE || plen > payload_cap) {
    return false;
  }
  const uint16_t rx_crc = static_cast<uint16_t>(
      raw[WIRE_HEADER_SIZE + plen] | (static_cast<uint16_t>(raw[WIRE_HEADER_SIZE + plen + 1u]) << 8));
  const uint16_t calc_crc = sim_core::crc16_ccitt(raw, WIRE_HEADER_SIZE + plen);
  if (rx_crc != calc_crc) {
    return false;
  }
  *out_type = frame_type;
  *out_payload_len = plen;
  if (plen > 0u && out_payload != nullptr) {
    std::memcpy(out_payload, &raw[WIRE_HEADER_SIZE], plen);
  }
  return true;
}

} // namespace transport
