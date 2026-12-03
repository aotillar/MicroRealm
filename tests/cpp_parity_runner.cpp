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

// A board resuming from a checkpoint restores the chronicle cursor (rolling_head,
// total_written, last_faction_event_; schemas.md 5.2a, `history.md` 3.7). Then every
// later event lands in the same ring slot with the same aux_ref as a run that
// never stopped.
bool verify_chronicle_cursor_resume(uint32_t seed) {
  static SimEngine a;
  a.init(seed, 0x54430001u);
  a.run_ticks(600u);
  const uint32_t mark = a.events.total_written;
  a.run_ticks(1600u);  // ~120 events on the Phase 1 pacing rules

  static SimEngine b;
  b.init(seed, 0x54430001u);
  b.run_ticks(600u);
  static SimEngine c;
  c.load_state(b.state);
  c.events.rolling_head = b.events.rolling_head;
  c.events.rolling_count = 0u;
  c.events.total_written = b.events.total_written;
  c.events.acked_total = b.events.total_written;
  std::memcpy(c.last_faction_event_, b.last_faction_event_, sizeof(c.last_faction_event_));
  c.run_ticks(1600u);

  if (c.events.total_written != a.events.total_written || a.events.total_written - mark < 50u) return false;
  const uint32_t n = a.events.total_written - mark;
  if (n > ROLLING_RING_CAPACITY) return false;
  for (uint32_t k = 0; k < n; k++) {
    const uint32_t slot = (a.events.rolling_head + ROLLING_RING_CAPACITY - 1u - k) % ROLLING_RING_CAPACITY;
    if (std::memcmp(&a.events.rolling_ptr()[slot], &c.events.rolling_ptr()[slot], sizeof(HistEvent)) != 0) {
      return false;
    }
  }
  return std::memcmp(&a.state, &c.state, sizeof(WorldState)) == 0;
}

bool verify_archipelago_smoke() {
  SimEngine eng_a;
  eng_a.init(1001u, 0x5443000Au);
  eng_a.run_ticks(240u); // two hours: a young island catches up all but the last (tasks.md 1.24)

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

// A scripted two-island day, run the way firmware/main/main.cpp's sim_task runs a
// board (`history.md` 3.3). tests/sea_lane_scenario.js runs the identical scenario in JS;
// cpp_parity.test.js compares the two islands' final CRCs and stats.
struct Board {
  static constexpr uint32_t RADIO_CAP = 64;
  SimEngine engine;
  ArchipelagoNode node;
  Board* peer = nullptr;
  uint32_t noise = 0;
  uint8_t radio[RADIO_CAP][ARCHIPELAGO_PACKET_MAX_SIZE]{};
  size_t radio_len[RADIO_CAP]{};
  uint32_t radio_count = 0;
  uint32_t packets_recorded = 0;

  static bool tx(const uint8_t* data, size_t len, void* ctx) {
    auto* self = static_cast<Board*>(ctx);
    Board* to = self->peer;
    if (to == nullptr) return true;  // nobody in range: the radio still sends
    if (to->radio_count >= RADIO_CAP || len > ARCHIPELAGO_PACKET_MAX_SIZE) return true;
    std::memcpy(to->radio[to->radio_count], data, len);
    to->radio_len[to->radio_count] = len;
    to->radio_count++;
    return true;
  }

  Board(uint32_t seed, uint32_t board_id)
      : node(engine, &Board::tx, this, 24u, 36u, true, 20000u) {
    engine.init(seed, board_id);
    node.deferred_catch_up = true;
    engine.attach_archipelago(&node);
    noise = seed;
  }

  void iteration() {
    if (node.pending_catch_up_ticks() > 0u) {
      node.step_catch_up_chunk(50u);
      return;
    }
    const uint32_t cur = engine.state.header.tick;
    for (uint32_t i = 0; i < radio_count; i++) {
      packets_recorded++;
      node.receive_packet(radio[i], radio_len[i]);
    }
    radio_count = 0;
    if (cur % 12u == 0u) {
      noise = noise * 1664525u + 1013904223u;
      engine.mix_entropy(noise);
    }
    engine.step();
  }
};

Board g_elder(0xC0FFEE01u, 0xA3CD0E20u);
Board g_young(0x0BADF00Du, 0xD8CDDD3Cu);

void run_sea_lane_scenario() {
  for (int i = 0; i < 1200; i++) g_elder.iteration();
  g_elder.peer = &g_young;
  g_young.peer = &g_elder;
  auto both = [](int n) {
    for (int i = 0; i < n; i++) {
      g_elder.iteration();
      g_young.iteration();
    }
  };
  both(900);
  g_elder.peer = nullptr;  // out of range long enough for a sea-lane storm
  g_young.peer = nullptr;
  both(200);
  g_elder.peer = &g_young;  // reunion
  g_young.peer = &g_elder;
  both(300);
}

// A board that reboots mid-contact restores its peer table (familiarity, landings,
// tasks.md 1.13) and schedule from the checkpoint, then replays the packets it had
// recorded since. It must end bit-identical to a board that never stopped, or a
// pulled tape would stop replaying after the first power cut.
struct LoggedPacket {
  uint32_t tick;
  size_t len;
  uint8_t bytes[ARCHIPELAGO_PACKET_MAX_SIZE];
};
LoggedPacket g_log[4096];
uint32_t g_log_count = 0;
Board g_rp(0x13572468u, 0xB0000001u);
Board g_rq(0x24681357u, 0xB0000002u);
Board g_rq2(0x24681357u, 0xB0000002u);
ArchipelagoNode::PersistedPeer g_peers[ArchipelagoNode::MAX_PEERS];

void step_logged(Board& q) {
  const uint32_t cur = q.engine.state.header.tick;
  for (uint32_t i = 0; i < q.radio_count && g_log_count < 4096u; i++) {
    LoggedPacket& lp = g_log[g_log_count++];
    lp.tick = cur;
    lp.len = q.radio_len[i];
    std::memcpy(lp.bytes, q.radio[i], q.radio_len[i]);
  }
  q.iteration();
}

bool verify_peer_table_resume() {
  g_rp.peer = &g_rq;
  g_rq.peer = &g_rp;
  // Live together long enough for familiarity to build and the landings to move,
  // stopping at a checkpoint tick (main.cpp saves one every 120 ticks), and one where the
  // next mission to the peer is an expedition, so the restore must carry that turn (1.15).
  const auto next_is_expedition = [] {
    ArchipelagoNode::PersistedPeer tmp[ArchipelagoNode::MAX_PEERS];
    const uint8_t k = g_rq.node.export_peers(tmp, ArchipelagoNode::MAX_PEERS);
    return k > 0u && (tmp[0].flags & 0x40u) != 0u;
  };
  while (g_rq.engine.state.header.tick < 1800u || (g_rq.engine.state.header.tick % 120u) != 0u ||
         g_rq.node.pending_catch_up_ticks() != 0u || !next_is_expedition()) {
    g_rp.iteration();
    step_logged(g_rq);
  }
  // The checkpoint, as main.cpp writes and restores it.
  const uint32_t log_mark = g_log_count;
  const uint8_t n = g_rq.node.export_peers(g_peers, ArchipelagoNode::MAX_PEERS);
  const ArchipelagoNode::PersistedSchedule sched = g_rq.node.export_schedule();
  g_rq2.engine.load_state(g_rq.engine.state);
  g_rq2.engine.events.rolling_head = g_rq.engine.events.rolling_head;
  g_rq2.engine.events.rolling_count = 0u;
  g_rq2.engine.events.total_written = g_rq.engine.events.total_written;
  g_rq2.engine.events.acked_total = g_rq.engine.events.total_written;
  std::memcpy(g_rq2.engine.last_faction_event_, g_rq.engine.last_faction_event_,
              sizeof(g_rq2.engine.last_faction_event_));
  g_rq2.node.import_peers(g_peers, n);
  g_rq2.node.import_schedule(sched);
  g_rq2.noise = g_rq.noise;
  // The live board carries on for a day; the rebooted one gets the same packets.
  for (int i = 0; i < 2880; i++) {
    g_rp.iteration();
    step_logged(g_rq);
  }
  uint32_t next = log_mark;
  while (g_rq2.engine.state.header.tick < g_rq.engine.state.header.tick) {
    const uint32_t cur = g_rq2.engine.state.header.tick;
    g_rq2.radio_count = 0;
    while (next < g_log_count && g_log[next].tick == cur && g_rq2.radio_count < Board::RADIO_CAP) {
      std::memcpy(g_rq2.radio[g_rq2.radio_count], g_log[next].bytes, g_log[next].len);
      g_rq2.radio_len[g_rq2.radio_count++] = g_log[next].len;
      next++;
    }
    g_rq2.iteration();
  }
  const uint32_t live = g_rq.engine.update_crc32();
  const uint32_t rebooted = g_rq2.engine.update_crc32();
  if (live != rebooted) {
    std::fprintf(stderr, "peer resume: live 0x%08X rebooted 0x%08X at tick %u (log %u)\n", live, rebooted,
                 g_rq.engine.state.header.tick, g_log_count);
  }
  return n > 0u && g_rq.node.stats.culture_plagues_received > 0u && live == rebooted;
}

void print_board(const char* name, Board& b, bool comma) {
  const uint32_t crc = b.engine.update_crc32();
  std::printf(
      "    \"%s\": {\"tick\": %u, \"crc32\": \"0x%08X\", \"packets\": %u, \"catchUps\": %u, "
      "\"catchUpTicks\": %u, \"missionsSent\": %u, \"beaconsReceived\": %u, \"storms\": %u, "
      "\"totalWritten\": %u}%s\n",
      name, b.engine.state.header.tick, crc, b.packets_recorded, b.node.stats.catch_up_count,
      b.node.stats.catch_up_ticks_applied, b.node.stats.missions_sent, b.node.stats.beacons_received,
      b.node.stats.storms_triggered, b.engine.events.total_written, comma ? "," : "");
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
  if (!verify_chronicle_cursor_resume(1001u)) {
    std::fprintf(stderr, "Chronicle cursor resume failed\n");
    return 5;
  }
  if (!verify_peer_table_resume()) {
    std::fprintf(stderr, "Peer table resume failed\n");
    return 6;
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

  std::printf("{\n  \"crcVectorsOk\": true,\n  \"snapshotParityOk\": true,\n  \"archipelagoSmokeOk\": true,\n  \"chronicleCursorOk\": true,\n  \"mixEntropyCrc32\": \"0x%08X\",\n  \"results\": [\n", mix_crc);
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
  std::printf("  ],\n  \"seaLanes\": {\n");
  run_sea_lane_scenario();
  print_board("elder", g_elder, true);
  print_board("young", g_young, false);
  std::printf("  }\n}\n");
  return 0;
}
