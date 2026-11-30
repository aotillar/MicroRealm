// Tiny Civilizations base station (tasks.md 3.8; protocol and archive: schemas.md 3a/3b).
//
// Always on, runs no world. Beacons HELLO with the time, takes each home island's tape
// over ESP-NOW (stop-and-wait, idempotent), keeps a snapshot per board, and serves it
// all over USB as ordinary WORLD_STATE / TAPE_CHUNK frames, so tape_dump.py --board N,
// tape_report.mjs and the dashboard read the base like a docked board.

#include <cstddef>
#include <cstdint>
#include <cstring>

#include "esp_event.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_partition.h"
#include "esp_system.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "sim_core/constants.hpp"
#include "sim_core/math.hpp"
#include "sim_core/schemas.hpp"
#include "transport/espnow_transport.hpp"
#include "transport/tape_sync.hpp"
#include "transport/usb_serial_transport.hpp"

namespace {

using namespace transport;

constexpr uint8_t FRAME_BASE_INDEX = 0x07;
constexpr uint32_t SECTOR = 4096u;
constexpr uint32_t MAX_SLOTS = 16u;
constexpr uint32_t SNAP_SECTORS = MAX_SLOTS * 2u;  // two per slot, written alternately
constexpr uint32_t SNAP_MAGIC = 0x4E534254u;  // "TBSN"
constexpr uint16_t LOG_MAGIC = 0xA51Cu;
constexpr uint32_t LOG_START = SNAP_SECTORS * SECTOR;
constexpr int64_t HELLO_EVERY_US = 2000000LL;

struct __attribute__((packed)) SnapSector {
  uint32_t magic;
  uint32_t seq;
  uint32_t board_id;
  uint32_t world_seed;
  uint32_t tick;
  uint32_t unix_sec;
  uint32_t crc32;  // over state
  sim_core::WorldState state;
};
static_assert(sizeof(SnapSector) <= SECTOR, "snapshot sector");

struct __attribute__((packed)) LogHdr {
  uint16_t magic;
  uint8_t slot;
  uint8_t pad;
  uint16_t len;    // payload bytes after this header
  uint16_t crc16;  // over the payload
};

struct __attribute__((packed)) LogTape {
  uint32_t board_id;
  uint32_t world_seed;
  uint32_t seq;
  uint32_t off;
  uint32_t next_seq;
  uint32_t next_off;
  uint16_t count;
  uint16_t pad;
};

struct Slot {
  bool used = false;
  uint32_t board_id = 0u;
  uint32_t world_seed = 0u;
  uint32_t next_seq = 0u;
  uint32_t next_off = 0u;
  uint32_t tape_bytes = 0u;
  bool has_snap = false;
  uint32_t snap_seq = 0u;
  uint8_t snap_newest = 0u;  // which of the slot's two sectors holds the newest snapshot
  uint32_t snap_tick = 0u;
  uint32_t snap_unix = 0u;
  uint32_t last_sync_unix = 0u;
};

struct __attribute__((packed)) IndexEntry {
  uint32_t board_id;
  uint32_t world_seed;
  uint32_t snapshot_tick;
  uint32_t snapshot_unix;
  uint32_t tape_bytes;
  uint32_t last_sync_unix;
};

EspNowTransport g_espnow;
UsbSerialTransport g_usb;
const esp_partition_t* g_arch = nullptr;
uint32_t g_base_id = 0u;
Slot g_slots[MAX_SLOTS];
uint32_t g_log_end = LOG_START;
uint32_t g_erased_until = LOG_START;
bool g_full = false;

uint32_t g_unix_base = 0u;
int64_t g_unix_at_us = 0;

SnapSector g_snap_buf{};  // scratch: boot scan, snapshot writes, USB serving
// Snapshots being received over the air, one per slot, so two islands can sync at once.
struct RxSnap {
  bool active = false;
  uint32_t tick = 0u;
  uint8_t next_part = 0u;
  sim_core::WorldState state{};
};
RxSnap g_rx_snap[MAX_SLOTS];
uint8_t g_entry_buf[sizeof(LogHdr) + sizeof(LogTape) + TB_MAX_RECORD_BYTES + 4u]{};
uint8_t g_chunk[4000u]{};

uint32_t unix_now() {
  if (g_unix_base == 0u) return 0u;
  return g_unix_base + static_cast<uint32_t>((esp_timer_get_time() - g_unix_at_us) / 1000000LL);
}

uint32_t align4(uint32_t n) { return (n + 3u) & ~3u; }

int find_slot(uint32_t board_id, uint32_t world_seed) {
  for (uint32_t i = 0; i < MAX_SLOTS; i++) {
    if (g_slots[i].used && g_slots[i].board_id == board_id && g_slots[i].world_seed == world_seed) {
      return static_cast<int>(i);
    }
  }
  return -1;
}

int find_or_add_slot(uint32_t board_id, uint32_t world_seed) {
  const int s = find_slot(board_id, world_seed);
  if (s >= 0) return s;
  int pick = -1;
  for (uint32_t i = 0; i < MAX_SLOTS && pick < 0; i++) {
    if (!g_slots[i].used) pick = static_cast<int>(i);
  }
  if (pick < 0) {
    // Full: give up the stalest world, preferring this board's own older worlds
    // (a board that restarted its world leaves the old one behind).
    for (int pass = 0; pass < 2 && pick < 0; pass++) {
      uint32_t oldest = 0xFFFFFFFFu;
      for (uint32_t i = 0; i < MAX_SLOTS; i++) {
        if (pass == 0 && g_slots[i].board_id != board_id) continue;
        if (g_slots[i].last_sync_unix <= oldest) {
          oldest = g_slots[i].last_sync_unix;
          pick = static_cast<int>(i);
        }
      }
    }
    // Forget the old world's snapshots so a reboot can't bring its identity back.
    esp_partition_erase_range(g_arch, static_cast<uint32_t>(pick) * 2u * SECTOR, 2u * SECTOR);
  }
  g_slots[pick] = Slot{};
  g_slots[pick].used = true;
  g_slots[pick].board_id = board_id;
  g_slots[pick].world_seed = world_seed;
  g_rx_snap[pick] = RxSnap{};
  return pick;
}

// ---- archive: boot scan --------------------------------------------------------

void scan_snapshots() {
  for (uint32_t i = 0; i < MAX_SLOTS; i++) {
    for (uint8_t k = 0; k < 2u; k++) {
      const uint32_t off = (i * 2u + k) * SECTOR;
      if (esp_partition_read(g_arch, off, &g_snap_buf, sizeof(g_snap_buf)) != ESP_OK) continue;
      if (g_snap_buf.magic != SNAP_MAGIC) continue;
      if (sim_core::crc32(reinterpret_cast<const uint8_t*>(&g_snap_buf.state), sizeof(sim_core::WorldState)) !=
          g_snap_buf.crc32) {
        continue;
      }
      Slot& s = g_slots[i];
      if (s.used && (s.board_id != g_snap_buf.board_id || s.world_seed != g_snap_buf.world_seed)) continue;
      if (s.has_snap && g_snap_buf.seq <= s.snap_seq) continue;
      s.used = true;
      s.board_id = g_snap_buf.board_id;
      s.world_seed = g_snap_buf.world_seed;
      s.has_snap = true;
      s.snap_seq = g_snap_buf.seq;
      s.snap_newest = k;
      s.snap_tick = g_snap_buf.tick;
      s.snap_unix = g_snap_buf.unix_sec;
      s.last_sync_unix = g_snap_buf.unix_sec;
    }
  }
}

void scan_log() {
  uint32_t off = LOG_START;
  const uint32_t end = static_cast<uint32_t>(g_arch->size);
  uint32_t steps = 0u;
  while (off + sizeof(LogHdr) <= end) {
    LogHdr h{};
    if (esp_partition_read(g_arch, off, &h, sizeof(h)) != ESP_OK) break;
    if (h.magic != LOG_MAGIC) break;
    const uint32_t total = align4(sizeof(LogHdr) + h.len);
    if (h.len < sizeof(LogTape) || h.len > sizeof(LogTape) + TB_MAX_RECORD_BYTES || h.slot >= MAX_SLOTS ||
        off + total > end ||
        esp_partition_read(g_arch, off + sizeof(LogHdr), g_entry_buf, h.len) != ESP_OK ||
        sim_core::crc16_ccitt(g_entry_buf, h.len) != h.crc16) {
      off = ((off / SECTOR) + 1u) * SECTOR;  // torn write: skip to the next sector
      continue;
    }
    LogTape t{};
    std::memcpy(&t, g_entry_buf, sizeof(t));
    Slot& s = g_slots[h.slot];
    if (!s.used) {
      s.used = true;
      s.board_id = t.board_id;
      s.world_seed = t.world_seed;
    }
    // A reused slot keeps the old world's entries in the log: only the slot's current
    // world (set by its snapshot, or the first entry seen) counts.
    if (s.board_id == t.board_id && s.world_seed == t.world_seed) {
      s.next_seq = t.next_seq;
      s.next_off = t.next_off;
      s.tape_bytes += h.len - sizeof(LogTape);
    }
    off += total;
    if ((++steps & 63u) == 0u) vTaskDelay(1);
  }
  g_log_end = off;
  // The rest of the sector holding the log end must still be erased to append there.
  g_erased_until = ((g_log_end + SECTOR - 1u) / SECTOR) * SECTOR;
  uint8_t probe[64];
  for (uint32_t p = g_log_end; p < g_erased_until; p += sizeof(probe)) {
    const uint32_t n = (g_erased_until - p) < sizeof(probe) ? (g_erased_until - p) : sizeof(probe);
    esp_partition_read(g_arch, p, probe, n);
    for (uint32_t i = 0; i < n; i++) {
      if (probe[i] != 0xFFu) {
        g_log_end = g_erased_until;
        break;
      }
    }
    if (g_log_end == g_erased_until) break;
  }
  g_full = g_log_end + sizeof(LogHdr) + sizeof(LogTape) + TB_MAX_RECORD_BYTES > end;
}

// ---- archive: writes -------------------------------------------------------------

bool append_tape(uint8_t slot, const TbData& d) {
  const uint16_t len = static_cast<uint16_t>(sizeof(LogTape) + d.len);
  const uint32_t total = align4(sizeof(LogHdr) + len);
  if (g_log_end + total > g_arch->size) {
    g_full = true;
    return false;
  }
  while (g_log_end + total > g_erased_until) {
    if (esp_partition_erase_range(g_arch, g_erased_until, SECTOR) != ESP_OK) return false;
    g_erased_until += SECTOR;
  }
  std::memset(g_entry_buf, 0xFF, sizeof(g_entry_buf));
  LogTape t{};
  t.board_id = d.h.src_id;
  t.world_seed = d.world_seed;
  t.seq = d.seq;
  t.off = d.off;
  t.next_seq = d.next_seq;
  t.next_off = d.next_off;
  t.count = d.count;
  std::memcpy(g_entry_buf + sizeof(LogHdr), &t, sizeof(t));
  std::memcpy(g_entry_buf + sizeof(LogHdr) + sizeof(t), d.records, d.len);
  LogHdr h{};
  h.magic = LOG_MAGIC;
  h.slot = slot;
  h.len = len;
  h.crc16 = sim_core::crc16_ccitt(g_entry_buf + sizeof(LogHdr), len);
  std::memcpy(g_entry_buf, &h, sizeof(h));
  if (esp_partition_write(g_arch, g_log_end, g_entry_buf, total) != ESP_OK) return false;
  g_log_end += total;
  return true;
}

bool write_snapshot(uint8_t slot) {
  Slot& s = g_slots[slot];
  const uint8_t k = s.has_snap ? static_cast<uint8_t>(s.snap_newest ^ 1u) : 0u;
  const uint32_t off = (slot * 2u + k) * SECTOR;
  g_snap_buf = SnapSector{};
  g_snap_buf.magic = SNAP_MAGIC;
  g_snap_buf.seq = s.snap_seq + 1u;
  g_snap_buf.board_id = s.board_id;
  g_snap_buf.world_seed = s.world_seed;
  g_snap_buf.tick = g_rx_snap[slot].state.header.tick;
  g_snap_buf.unix_sec = unix_now();
  std::memcpy(&g_snap_buf.state, &g_rx_snap[slot].state, sizeof(sim_core::WorldState));
  g_snap_buf.crc32 =
      sim_core::crc32(reinterpret_cast<const uint8_t*>(&g_snap_buf.state), sizeof(sim_core::WorldState));
  if (esp_partition_erase_range(g_arch, off, SECTOR) != ESP_OK) return false;
  if (esp_partition_write(g_arch, off, &g_snap_buf, sizeof(g_snap_buf)) != ESP_OK) return false;
  s.has_snap = true;
  s.snap_seq = g_snap_buf.seq;
  s.snap_newest = k;
  s.snap_tick = g_snap_buf.tick;
  s.snap_unix = g_snap_buf.unix_sec;
  s.last_sync_unix = g_snap_buf.unix_sec;
  return true;
}

// ---- radio -----------------------------------------------------------------------

void send_cursor(uint32_t dst, uint32_t world_seed, int slot) {
  TbCursor c{};
  tb_header(c.h, TbType::CURSOR, g_base_id, dst);
  c.world_seed = world_seed;
  if (slot < 0) {
    c.flags = TB_CURSOR_FLAG_FULL;
  } else {
    c.seq = g_slots[slot].next_seq;
    c.off = g_slots[slot].next_off;
    c.flags = g_full ? TB_CURSOR_FLAG_FULL : 0u;
  }
  g_espnow.enqueue_tx(reinterpret_cast<const uint8_t*>(&c), sizeof(c));
}

void on_packet(const EspNowPacketItem& it) {
  if (it.len < sizeof(TbHeader)) return;
  TbHeader h{};
  std::memcpy(&h, it.data, sizeof(h));
  if (h.dst_id != g_base_id) return;  // HELLOs from other bases, packets for someone else

  if (h.type == TbType::OFFER && it.len >= TB_OFFER_MIN_BYTES) {
    TbOffer o{};
    std::memcpy(&o, it.data, it.len < sizeof(o) ? it.len : sizeof(o));
    // A base that lost its clock (a power cut, no PC pull since) takes it from the
    // first island that still has one (tasks.md 3.13). A PC pull always overrides it.
    if (g_unix_base == 0u && o.unix_sec > 0u) {
      g_unix_base = o.unix_sec;
      g_unix_at_us = esp_timer_get_time();
    }
    send_cursor(h.src_id, o.world_seed, find_or_add_slot(h.src_id, o.world_seed));
  } else if (h.type == TbType::DATA && it.len >= offsetof(TbData, records)) {
    static TbData d;
    d = TbData{};
    std::memcpy(&d, it.data, it.len < sizeof(d) ? it.len : sizeof(d));
    if (d.len > TB_MAX_RECORD_BYTES || it.len < offsetof(TbData, records) + d.len) return;
    const int s = find_slot(h.src_id, d.world_seed);
    if (s < 0) return;
    Slot& sl = g_slots[s];
    if (d.seq == sl.next_seq && d.off == sl.next_off && !g_full) {
      if (append_tape(static_cast<uint8_t>(s), d)) {
        sl.next_seq = d.next_seq;
        sl.next_off = d.next_off;
        sl.tape_bytes += d.len;
        sl.last_sync_unix = unix_now();
      }
    }
    send_cursor(h.src_id, d.world_seed, s);  // the next position, or the same one again
  } else if (h.type == TbType::SNAP && it.len >= offsetof(TbSnap, bytes)) {
    static TbSnap m;
    m = TbSnap{};
    std::memcpy(&m, it.data, it.len < sizeof(m) ? it.len : sizeof(m));
    const int s = find_slot(h.src_id, m.world_seed);
    if (s < 0 || m.len > TB_SNAP_PART_BYTES) return;
    const size_t start = static_cast<size_t>(m.part) * TB_SNAP_PART_BYTES;
    RxSnap& r = g_rx_snap[s];
    // Part 0 of a new snapshot starts over; a repeated part 0 of the same one doesn't.
    if (m.part == 0u && !(r.tick == m.tick && r.next_part > 0u)) {
      r.active = true;
      r.tick = m.tick;
      r.next_part = 0u;
    }
    if (r.tick != m.tick) return;
    if (r.active && m.part == r.next_part && start + m.len <= sizeof(sim_core::WorldState)) {
      std::memcpy(reinterpret_cast<uint8_t*>(&r.state) + start, m.bytes, m.len);
      r.next_part++;
      if (r.next_part == m.parts) {
        r.active = false;
        const uint32_t crc = sim_core::crc32_with_zero_range(
            reinterpret_cast<const uint8_t*>(&r.state), sizeof(sim_core::WorldState), 40u, 4u);
        if (crc == r.state.header.crc32) write_snapshot(static_cast<uint8_t>(s));
      }
    }
    if (m.part < r.next_part) {  // received now or before: acknowledge (again)
      TbSnapAck a{};
      tb_header(a.h, TbType::SNAP_ACK, g_base_id, h.src_id);
      a.world_seed = m.world_seed;
      a.part = m.part;
      g_espnow.enqueue_tx(reinterpret_cast<const uint8_t*>(&a), sizeof(a));
    }
  }
}

void send_hello() {
  TbHello m{};
  tb_header(m.h, TbType::HELLO, g_base_id, 0u);
  m.unix_sec = unix_now();
  g_espnow.enqueue_tx(reinterpret_cast<const uint8_t*>(&m), sizeof(m));
}

// ---- USB -------------------------------------------------------------------------

void send_index() {
  uint8_t buf[4 + MAX_SLOTS * sizeof(IndexEntry)]{};
  uint8_t n = 0u;
  for (uint32_t i = 0; i < MAX_SLOTS; i++) {
    if (!g_slots[i].used) continue;
    IndexEntry e{};
    e.board_id = g_slots[i].board_id;
    e.world_seed = g_slots[i].world_seed;
    e.snapshot_tick = g_slots[i].snap_tick;
    e.snapshot_unix = g_slots[i].snap_unix;
    e.tape_bytes = g_slots[i].tape_bytes;
    e.last_sync_unix = g_slots[i].last_sync_unix;
    std::memcpy(buf + 4 + n * sizeof(IndexEntry), &e, sizeof(e));
    n++;
  }
  buf[0] = n;
  g_usb.send_frame(FRAME_BASE_INDEX, buf, 4 + n * sizeof(IndexEntry));
}

// The board_index-th used slot (the index lists used slots in slot order).
int slot_for_index(uint8_t index) {
  uint8_t k = 0u;
  for (uint32_t i = 0; i < MAX_SLOTS; i++) {
    if (!g_slots[i].used) continue;
    if (k == index) return static_cast<int>(i);
    k++;
  }
  return -1;
}

void send_telemetry(int slot) {
  TelemetryPayload tel{};
  tel.tick = slot >= 0 ? g_slots[slot].snap_tick : 0u;
  tel.min_free_heap = esp_get_minimum_free_heap_size();
  tel.free_heap = esp_get_free_heap_size();
  const EspNowStats es = g_espnow.get_stats();
  tel.espnow_tx_ok = es.tx_ok;
  tel.espnow_tx_drops = es.tx_drops;
  tel.espnow_rx_ok = es.rx_ok;
  tel.reset_reason = static_cast<uint8_t>(esp_reset_reason());
  tel.flash_recovered = 0u;
  g_usb.send_frame(sim_core::WireFrameType::TELEMETRY, reinterpret_cast<const uint8_t*>(&tel), sizeof(tel));
}

void send_snapshot(int slot) {
  if (slot < 0 || !g_slots[slot].has_snap) return;
  const uint32_t off = (static_cast<uint32_t>(slot) * 2u + g_slots[slot].snap_newest) * SECTOR;
  if (esp_partition_read(g_arch, off, &g_snap_buf, sizeof(g_snap_buf)) != ESP_OK) return;
  g_usb.send_frame(sim_core::WireFrameType::WORLD_STATE, reinterpret_cast<const uint8_t*>(&g_snap_buf.state),
                   sizeof(sim_core::WorldState));
}

// Every archived record of one slot, as TAPE_CHUNK frames (8-byte header + records).
void send_tape(int slot) {
  uint32_t chunk_seq = 0u;
  size_t fill = 8u;
  uint16_t count = 0u;
  auto flush = [&](bool eof) {
    const uint16_t flags = eof ? 1u : 0u;
    std::memcpy(g_chunk, &chunk_seq, 4);
    std::memcpy(g_chunk + 4, &flags, 2);
    std::memcpy(g_chunk + 6, &count, 2);
    g_usb.send_frame(sim_core::WireFrameType::TAPE_CHUNK, g_chunk, fill);
    chunk_seq++;
    fill = 8u;
    count = 0u;
    esp_task_wdt_reset();
    g_espnow.pump_tx();
  };
  if (slot >= 0) {
    uint32_t off = LOG_START;
    while (off + sizeof(LogHdr) <= g_log_end) {
      LogHdr h{};
      if (esp_partition_read(g_arch, off, &h, sizeof(h)) != ESP_OK || h.magic != LOG_MAGIC) {
        off = ((off / SECTOR) + 1u) * SECTOR;
        continue;
      }
      const uint32_t total = align4(sizeof(LogHdr) + h.len);
      if (h.slot == static_cast<uint8_t>(slot) && h.len >= sizeof(LogTape) &&
          h.len <= sizeof(LogTape) + TB_MAX_RECORD_BYTES &&
          esp_partition_read(g_arch, off + sizeof(LogHdr), g_entry_buf, h.len) == ESP_OK &&
          sim_core::crc16_ccitt(g_entry_buf, h.len) == h.crc16) {
        LogTape t{};
        std::memcpy(&t, g_entry_buf, sizeof(t));
        if (t.board_id != g_slots[slot].board_id || t.world_seed != g_slots[slot].world_seed) {
          off += total;
          continue;  // an earlier world that used this slot
        }
        const size_t n = h.len - sizeof(LogTape);
        if (fill + n > sizeof(g_chunk)) flush(false);
        std::memcpy(g_chunk + fill, g_entry_buf + sizeof(LogTape), n);
        fill += n;
        count = static_cast<uint16_t>(count + t.count);
      }
      off += total;
    }
  }
  flush(true);
}

void base_task(void*) {
  esp_task_wdt_add(nullptr);
  int64_t last_hello = 0;
  int64_t last_index = 0;
  for (;;) {
    esp_task_wdt_reset();
    const int64_t now = esp_timer_get_time();
    if (now - last_hello >= HELLO_EVERY_US) {
      last_hello = now;
      send_hello();
    }

    EspNowPacketItem it{};
    while (g_espnow.pop_sync(it)) on_packet(it);
    while (g_espnow.pop_rx(it)) {
    }  // sea-lane traffic: the base doesn't sail
    g_espnow.pump_tx();

    HostAckCommand cmd{};
    while (g_usb.poll_rx(cmd)) {
      if (!cmd.valid) continue;
      const int slot = slot_for_index(cmd.board_index);
      if ((cmd.flags & ACK_FLAG_SET_CLOCK) != 0u && cmd.unix_epoch_sec > 0u) {
        g_unix_base = cmd.unix_epoch_sec;
        g_unix_at_us = esp_timer_get_time();
      }
      if ((cmd.flags & ACK_FLAG_REQ_SNAPSHOT) != 0u) send_snapshot(slot);
      if ((cmd.flags & ACK_FLAG_REQ_TELEMETRY) != 0u) {
        send_telemetry(slot);
        send_index();
      }
      if ((cmd.flags & ACK_FLAG_REQ_TAPE) != 0u) send_tape(slot);
    }
    if (now - last_index >= 5000000LL) {  // a host listening gets the index unprompted too
      last_index = now;
      send_index();
    }
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

}  // namespace

extern "C" void app_main(void) {
  esp_err_t ret = nvs_flash_init();
  if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    nvs_flash_erase();
    nvs_flash_init();
  }
  esp_netif_init();
  esp_event_loop_create_default();
  g_espnow.init(static_cast<uint8_t>(CONFIG_TINYCIV_ESPNOW_CHANNEL));

  uint8_t mac[6]{};
  esp_read_mac(mac, ESP_MAC_EFUSE_FACTORY);
  g_base_id = (static_cast<uint32_t>(mac[2]) << 24) | (static_cast<uint32_t>(mac[3]) << 16) |
              (static_cast<uint32_t>(mac[4]) << 8) | static_cast<uint32_t>(mac[5]);

  g_arch = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, static_cast<esp_partition_subtype_t>(0x42), "archive");
  if (g_arch != nullptr) {
    scan_snapshots();
    scan_log();
  }
  g_usb.init();
  xTaskCreatePinnedToCore(base_task, "base_task", 8192, nullptr, 5, nullptr, 0);
}
