#pragma once

#include <cstddef>
#include <cstdint>

namespace transport {

inline constexpr uint8_t ACK_FLAG_REQ_SNAPSHOT = 0x01;
inline constexpr uint8_t ACK_FLAG_REQ_ANNALS = 0x02;
inline constexpr uint8_t ACK_FLAG_REQ_TELEMETRY = 0x04;
inline constexpr uint8_t ACK_FLAG_REQ_CHECKPOINT = 0x08;
inline constexpr uint8_t ACK_FLAG_SET_TICK_MS = 0x10;
inline constexpr uint8_t ACK_FLAG_REQ_TAPE = 0x20;
inline constexpr uint8_t ACK_FLAG_CLEAR_TAPE = 0x40;
inline constexpr uint8_t ACK_FLAG_SET_CLOCK = 0x80;

// Baud rate when the host link is a UART (classic ESP32 through its USB bridge).
// USB-Serial-JTAG ignores the baud rate, so hosts open every board at this speed.
inline constexpr uint32_t HOST_LINK_UART_BAUD = 460800u;

struct __attribute__((packed)) TelemetryPayload {
  uint32_t tick;
  uint32_t min_free_heap;
  uint32_t free_heap;
  uint32_t sim_stack_hwm;
  uint32_t io_stack_hwm;
  uint32_t espnow_tx_ok;
  uint32_t espnow_tx_drops;
  uint32_t espnow_rx_ok;
  uint32_t flash_checkpoint_seq;
  uint8_t reset_reason;
  uint8_t flash_recovered;
  uint16_t espnow_recoveries;
};

static_assert(sizeof(TelemetryPayload) == 40, "TelemetryPayload must be 40 bytes");

struct HostAckCommand {
  bool valid = false;
  uint32_t ack_events_count = 0u;
  uint8_t flags = 0u;
  uint8_t board_index = 0u;  // base station: which archived board REQ_SNAPSHOT/REQ_TAPE serve
  uint16_t tick_ms_override = 0u;
  uint32_t unix_epoch_sec = 0u;
};

// The board's link to a PC: USB-Serial-JTAG or UART0, whichever the chip has.
class UsbSerialTransport {
 public:
  bool init();
  bool is_connected() const;

  bool send_frame(uint8_t frame_type, const uint8_t* payload, size_t payload_len);
  bool poll_rx(HostAckCommand& out_cmd);

 private:
  bool installed_ = false;
  uint8_t tx_raw_buf_[4104]{};
  uint8_t tx_encoded_buf_[4200]{};
  uint8_t rx_frame_buf_[512]{};
  size_t rx_frame_len_ = 0u;
  bool rx_overflow_ = false;
};

} // namespace transport
