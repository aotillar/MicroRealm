#pragma once

#include <cstddef>
#include <cstdint>

namespace transport {

inline constexpr size_t WIRE_MAX_PAYLOAD = 4096;
inline constexpr size_t WIRE_HEADER_SIZE = 3;
inline constexpr size_t WIRE_CRC_SIZE = 2;
inline constexpr size_t WIRE_RAW_SCRATCH_SIZE = WIRE_HEADER_SIZE + WIRE_MAX_PAYLOAD + WIRE_CRC_SIZE;

size_t cobs_encode(const uint8_t* src, size_t len, uint8_t* dst, size_t dst_cap);
bool cobs_decode(const uint8_t* src, size_t len, uint8_t* dst, size_t dst_cap, size_t* out_len);

size_t encode_wire_frame(uint8_t frame_type,
                         const uint8_t* payload,
                         size_t payload_len,
                         uint8_t* raw_scratch,
                         size_t raw_scratch_cap,
                         uint8_t* out_frame,
                         size_t out_cap);

bool decode_wire_frame(const uint8_t* encoded_no_zero,
                       size_t encoded_len,
                       uint8_t* out_type,
                       uint8_t* out_payload,
                       size_t payload_cap,
                       size_t* out_payload_len);

} // namespace transport
