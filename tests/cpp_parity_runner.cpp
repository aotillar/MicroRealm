#include <cstdio>
#include <cstdlib>
#include <cstdint>
#include <cstring>

#include "sim_core/archipelago.hpp"
#include "sim_core/engine.hpp"
#include "sim_core/math.hpp"

using namespace sim_core;

namespace {

bool verify_crc_vectors() {
  const uint8_t vec[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
  const uint32_t c32 = crc32(vec, sizeof(vec));
  const uint16_t c16 = crc16_ccitt(vec, sizeof(vec));
  return c32 == 0xCBF43926u && c16 == 0x29B1u;
}

bool verify_snapshot_resume_parity(uint32_t seed) {
  SimEngine a;
  a.init(seed, 0x54430001u);
  const uint32_t crc_cont = a.run_ticks(1000u);

  SimEngine b1;
  b1.init(seed, 0x54430001u);
  b1.run_ticks(500u);

  SimEngine b2;
  b2.load_state(b1.state);
  const uint32_t crc_resumed = b2.run_ticks(500u);

  return crc_cont == crc_resumed &&
         std::memcmp(&a.state, &b2.state, sizeof(WorldState)) == 0;
}

bool verify_archipelago_smoke() {
  SimEngine eng_a;
  eng_a.init(1001u, 0x5443000Au);
  eng_a.run_ticks(120u);

  struct Capture {
    uint8_t pkt[ARCHIPELAGO_PACKET_MAX_SIZE]{};
    size_t len = 0;
  } cap;

  ArchipelagoNode node_a(
      eng_a,
      [](const uint8_t* data, size_t len, void* ctx) -> bool {
        auto* c = static_cast<Capture*>(ctx);
        if (len > ARCHIPELAGO_PACKET_MAX_SIZE) return false;
        std::memcpy(c->pkt, data, len);
        c->len = len;
        return true;
      },
      &cap);
  if (!node_a.send_beacon()) return false;
  if (cap.len < ARCHIPELAGO_HEADER_SIZE || cap.len > ARCHIPELAGO_PACKET_MAX_SIZE) return false;

  SimEngine eng_b;
  eng_b.init(2026u, 0x5443000Bu);
  ArchipelagoNode node_b(eng_b);
  if (!node_b.receive_packet(cap.pkt, cap.len)) return false;
  node_b.drain_inbox();
  return node_b.stats.beacons_received == 1u && node_b.stats.catch_up_count == 1u &&
         eng_b.state.header.tick == 120u;
}

} // namespace

int main(int argc, char** argv) {
  if (!verify_crc_vectors()) {
    std::fprintf(stderr, "CRC check vector failed\n");
    return 2;
  }
  if (!verify_snapshot_resume_parity(1001u)) {
    std::fprintf(stderr, "Snapshot resume parity failed\n");
    return 3;
  }
  if (!verify_archipelago_smoke()) {
    std::fprintf(stderr, "Archipelago smoke failed\n");
    return 4;
  }

  SimEngine mix_eng;
  mix_eng.init(1001u, 0x54430001u);
  mix_eng.mix_entropy(0xDEADBEEFu);
  const uint32_t mix_crc = mix_eng.run_ticks(200u);

  uint32_t ticks = 10000u;
  uint32_t default_seeds[] = {1001u, 2026u, 4242u, 7777u, 9001u};
  const uint32_t* seeds = default_seeds;
  size_t seed_count = sizeof(default_seeds) / sizeof(default_seeds[0]);

  uint32_t cli_seeds[16]{};
  if (argc > 1) {
    ticks = static_cast<uint32_t>(std::strtoul(argv[1], nullptr, 10));
    if (argc > 2) {
      seed_count = 0;
      for (int i = 2; i < argc && seed_count < 16; i++) {
        cli_seeds[seed_count++] = static_cast<uint32_t>(std::strtoul(argv[i], nullptr, 10));
      }
      seeds = cli_seeds;
    }
  }

  std::printf("{\n  \"crcVectorsOk\": true,\n  \"snapshotParityOk\": true,\n  \"archipelagoSmokeOk\": true,\n  \"mixEntropyCrc32\": \"0x%08X\",\n  \"results\": [\n", mix_crc);
  for (size_t i = 0; i < seed_count; i++) {
    const uint32_t seed = seeds[i];
    SimEngine eng;
    eng.init(seed, 0x54430001u);
    const uint32_t crc = eng.run_ticks(ticks);
    std::printf(
        "    {\"seed\": %u, \"ticks\": %u, \"crc32\": \"0x%08X\", \"crc32U32\": %u, "
        "\"totalWritten\": %u, \"annalsCount\": %u, \"activeFactions\": %u, "
        "\"eraId\": %u, \"globalSeason\": %u, \"worldAgeHr\": %u}%s\n",
        seed,
        eng.state.header.tick,
        crc,
        crc,
        eng.events.total_written,
        eng.events.annals_count,
        eng.state.header.active_factions,
        eng.state.header.era_id,
        eng.state.header.global_season,
        eng.state.header.world_age_hr,
        (i + 1 < seed_count) ? "," : "");
  }
  std::printf("  ]\n}\n");
  return 0;
}
