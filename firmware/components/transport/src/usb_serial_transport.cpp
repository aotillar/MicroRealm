#include "transport/usb_serial_transport.hpp"

#include <cstring>

#include "driver/usb_serial_jtag.h"
#include "freertos/FreeRTOS.h"
#include "sim_core/constants.hpp"
#include "transport/cobs.hpp"

namespace transport {

bool UsbSerialTransport::init() {
  usb_serial_jtag_driver_config_t cfg = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
  cfg.tx_buffer_size = 4096;
  cfg.rx_buffer_size = 1024;
  if (usb_serial_jtag_driver_install(&cfg) != ESP_OK) {
    return false;
  }
  installed_ = true;
  rx_frame_len_ = 0u;
  rx_overflow_ = false;
  return true;
}

bool UsbSerialTransport::is_connected() const {
  return installed_ && usb_serial_jtag_is_connected();
}

bool UsbSerialTransport::send_frame(uint8_t frame_type, const uint8_t* payload, size_t payload_len) {
  if (!is_connected()) {
    return false;
  }
  const size_t framed_len = encode_wire_frame(
      frame_type, payload, payload_len, tx_raw_buf_, sizeof(tx_raw_buf_), tx_encoded_buf_, sizeof(tx_encoded_buf_));
  if (framed_len == 0u) {
    return false;
  }

  size_t sent = 0u;
  while (sent < framed_len) {
    const size_t chunk = (framed_len - sent) > 512u ? 512u : (framed_len - sent);
    const int n = usb_serial_jtag_write_bytes(
        tx_encoded_buf_ + sent, chunk, pdMS_TO_TICKS(25));
    if (n <= 0) {
      return false;
    }
    sent += static_cast<size_t>(n);
  }
  return true;
}

bool UsbSerialTransport::poll_rx(HostAckCommand& out_cmd) {
  out_cmd = HostAckCommand{};
  if (!installed_) {
    return false;
  }

  uint8_t rx_chunk[128];
  const int n = usb_serial_jtag_read_bytes(rx_chunk, sizeof(rx_chunk), 0);
  if (n <= 0) {
    return false;
  }

  for (int i = 0; i < n; i++) {
    const uint8_t b = rx_chunk[i];
    if (b == 0x00u) {
      if (rx_overflow_) {
        rx_overflow_ = false;
        rx_frame_len_ = 0u;
        continue;
      }
      if (rx_frame_len_ > 0u) {
        uint8_t ftype = 0u;
        uint8_t payload[64]{};
        size_t plen = 0u;
        const bool ok = decode_wire_frame(
            rx_frame_buf_, rx_frame_len_, &ftype, payload, sizeof(payload), &plen);
        rx_frame_len_ = 0u;
        if (ok && ftype == sim_core::WireFrameType::ACK && plen >= 8u) {
          out_cmd.valid = true;
          out_cmd.ack_events_count =
              static_cast<uint32_t>(payload[0]) |
              (static_cast<uint32_t>(payload[1]) << 8) |
              (static_cast<uint32_t>(payload[2]) << 16) |
              (static_cast<uint32_t>(payload[3]) << 24);
          out_cmd.flags = payload[4];
          out_cmd.tick_ms_override =
              static_cast<uint16_t>(payload[6] | (static_cast<uint16_t>(payload[7]) << 8));
          if (plen >= 12u) {
            out_cmd.unix_epoch_sec =
                static_cast<uint32_t>(payload[8]) |
                (static_cast<uint32_t>(payload[9]) << 8) |
                (static_cast<uint32_t>(payload[10]) << 16) |
                (static_cast<uint32_t>(payload[11]) << 24);
          }
          return true;
        }
      }
    } else if (!rx_overflow_) {
      if (rx_frame_len_ >= sizeof(rx_frame_buf_)) {
        rx_overflow_ = true;
        rx_frame_len_ = 0u;
      } else {
        rx_frame_buf_[rx_frame_len_++] = b;
      }
    }
  }

  return false;
}

} // namespace transport
