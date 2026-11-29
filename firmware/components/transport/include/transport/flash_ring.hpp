#pragma once

#include <cstddef>
#include <cstdint>

#include "esp_partition.h"
#include "sim_core/archipelago.hpp"
#include "sim_core/schemas.hpp"

namespace transport {

inline constexpr uint32_t FLASH_SECTOR_MAGIC = 0x54434350u; // "TCCP"
inline constexpr uint32_t PEER_TABLE_MAGIC = 0x54435054u;   // "TCPT"
inline constexpr uint32_t CHRONICLE_CURSOR_MAGIC = 0x54434343u; // "TCCC"
inline constexpr uint32_t FLASH_RING_SECTORS = 64u;
inline constexpr uint32_t FLASH_SECTOR_BYTES = 4096u;
inline constexpr uint32_t FLASH_RING_TOTAL_BYTES = FLASH_RING_SECTORS * FLASH_SECTOR_BYTES;

struct __attribute__((packed)) PersistedPeerTable {
  uint32_t magic;
  uint8_t count;
  uint8_t reserved[3];
  sim_core::ArchipelagoNode::PersistedPeer entries[sim_core::ArchipelagoNode::MAX_PEERS];
  sim_core::ArchipelagoNode::PersistedSchedule schedule;
  uint32_t crc32;
};

// Older 332-byte tables fail the CRC check under this layout and are ignored
// on boot (peers re-pair via BEACON), so no explicit migration is needed.
static_assert(sizeof(PersistedPeerTable) == 340, "PersistedPeerTable must be 340 bytes");
static_assert(sizeof(PersistedPeerTable) <= 432, "PersistedPeerTable must fit in reserved[432]");

// Where the event log stood at the checkpoint (schemas.md 5.2a, `history.md` 3.7), so
// boot replay re-creates events in the same ring slots with the same aux_refs.
struct __attribute__((packed)) PersistedChronicleCursor {
  uint32_t magic;
  uint32_t rolling_head;
  uint32_t total_written;
  uint16_t last_faction_event[sim_core::FACTION_COUNT];
  uint32_t crc32;
};
static_assert(sizeof(PersistedChronicleCursor) == 48, "PersistedChronicleCursor must be 48 bytes");
inline constexpr size_t CHRONICLE_CURSOR_OFFSET = sizeof(PersistedPeerTable);
static_assert(CHRONICLE_CURSOR_OFFSET + sizeof(PersistedChronicleCursor) <= 432,
              "peer table + chronicle cursor must fit in reserved[432]");

struct __attribute__((packed)) FlashCheckpointSector {
  uint32_t magic;
  uint32_t seq;
  uint32_t payload_crc32;
  uint32_t header_crc32;
  sim_core::WorldState state;
  uint8_t reserved[432];
};

static_assert(sizeof(FlashCheckpointSector) == FLASH_SECTOR_BYTES,
              "FlashCheckpointSector must be exactly 4096 bytes");

class FlashRing {
 public:
  bool init();
  // out_cursor gets magic 0 when the checkpoint has none (older firmware).
  bool load_latest(sim_core::WorldState& out_state,
                   uint32_t* out_seq = nullptr,
                   PersistedPeerTable* out_peers = nullptr,
                   PersistedChronicleCursor* out_cursor = nullptr);
  bool save_checkpoint(const sim_core::WorldState& state,
                       const PersistedPeerTable* peers = nullptr,
                       const PersistedChronicleCursor* cursor = nullptr);

  uint32_t latest_seq() const { return latest_seq_; }
  uint32_t next_sector() const { return next_sector_; }

 private:
  const esp_partition_t* part_ = nullptr;
  uint32_t next_sector_ = 0u;
  uint32_t next_seq_ = 1u;
  uint32_t latest_seq_ = 0u;
  FlashCheckpointSector sector_buf_{};
  sim_core::WorldState best_state_buf_{};
  PersistedPeerTable best_peers_buf_{};
  PersistedChronicleCursor best_cursor_buf_{};
  bool best_peers_valid_ = false;
};

} // namespace transport
