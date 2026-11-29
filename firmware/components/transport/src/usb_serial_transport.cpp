#include "transport/usb_serial_transport.hpp"

#include <cstring>

#include "freertos/FreeRTOS.h"
#include "sim_core/constants.hpp"
#include "soc/soc_caps.h"
#include "transport/cobs.hpp"

// The host link is chosen by what the chip has, never by board name (tasks.md 3.2):
// the built-in USB-Serial-JTAG port where there is one (C3, C5, C6, S3, ...), else
// UART0, which a classic ESP32 board (e.g. a WROOM) wires to its USB bridge chip.
// Same COBS frames either way. On a UART0 board the ESP console is off
// (sdkconfig.defaults.esp32), so nothing else writes to the link.
#if SOC_USB_SERIAL_JTAG_SUPPORTED
#include "driver/usb_serial_jtag.h"
#else
#include "driver/uart.h"
#include "soc/uart_pins.h"
#endif

namespace transport {

namespace {
#if !SOC_USB_SERIAL_JTAG_SUPPORTED
constexpr uart_port_t HOST_UART = UART_NUM_0;
#endif

bool host_link_install() {
#if SOC_USB_SERIAL_JTAG_SUPPORTED
  usb_serial_jtag_driver_config_t cfg = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
  cfg.tx_buffer_size = 4096;
  cfg.rx_buffer_size = 1024;
  return usb_serial_jtag_driver_install(&cfg) == ESP_OK;
#else
  uart_config_t cfg{};
  cfg.baud_rate = static_cast<int>(HOST_LINK_UART_BAUD);
  cfg.data_bits = UART_DATA_8_BITS;
  cfg.parity = UART_PARITY_DISABLE;
  cfg.stop_bits = UART_STOP_BITS_1;
  cfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
  cfg.source_clk = UART_SCLK_DEFAULT;
  if (uart_driver_install(HOST_UART, 1024, 4096, 0, nullptr, 0) != ESP_OK) {
    return false;
  }
  if (uart_param_config(HOST_UART, &cfg) != ESP_OK) {
    return false;
  }
  // Route UART0 to the pins the USB bridge is wired to. With the console off,
  // startup doesn't do this, and the frames never leave the chip.
  return uart_set_pin(HOST_UART, U0TXD_GPIO_NUM, U0RXD_GPIO_NUM,
                      UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) == ESP_OK;
#endif
}

// A USB-Serial-JTAG port knows whether a host is listening. A UART can't tell,
// and it never blocks on an absent listener, so it always counts as connected.
bool host_link_connected() {
#if SOC_USB_SERIAL_JTAG_SUPPORTED
  return usb_serial_jtag_is_connected();
#else
  return true;
#endif
}

int host_link_write(const uint8_t* data, size_t len) {
#if SOC_USB_SERIAL_JTAG_SUPPORTED
  return usb_serial_jtag_write_bytes(data, len, pdMS_TO_TICKS(25));
#else
  return uart_write_bytes(HOST_UART, data, len);
#endif
}

int host_link_read(uint8_t* data, size_t len) {
#if SOC_USB_SERIAL_JTAG_SUPPORTED
  return usb_serial_jtag_read_bytes(data, len, 0);
#else
  return uart_read_bytes(HOST_UART, data, static_cast<uint32_t>(len), 0);
#endif
}
} // namespace

bool UsbSerialTransport::init() {
  if (!host_link_install()) {
    return false;
  }
  installed_ = true;
  rx_frame_len_ = 0u;
  rx_overflow_ = false;
  return true;
}

bool UsbSerialTransport::is_connected() const {
  return installed_ && host_link_connected();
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
    const int n = host_link_write(tx_encoded_buf_ + sent, chunk);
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
  const int n = host_link_read(rx_chunk, sizeof(rx_chunk));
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
          out_cmd.board_index = payload[5];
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
