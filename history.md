# Tiny Civilizations: History (Completed Phases)

Archived from `tasks.md` on 2026-11-28. Original phase numbers and T-ids are kept as written. The one open item from the old Phase 4 (T4.5, the 24-hour hardware burn-in) moved to `tasks.md` as Phase 0, 0.2.

## Phase 0. Workspace & Contract Foundation (done — archived 2026-11-28)
**Goal:** Lock down binary memory layouts, deterministic PRNG, and fixed-point math so JS and C++ stay bit-exact.

- [x] **T0.1 — Project Scaffold & Config** *(Owner: Sim Engineer)*
  - Create directory tree: `src/sim/`, `src/chronicler/`, `src/map/`, `src/ui/`, `tests/`, `scripts/soak/`, `firmware/`.
  - Verify `balance.json` schema and build a small config loader.
- [x] **T0.2 — Flat `ArrayBuffer` State & `DataView` Accessors** *(Owner: Sim Engineer)*
  - Implement `src/sim/state.js` allocating the exact 3,648-byte `WorldState` `ArrayBuffer` and 32 KB `HistEvent` dual-tier ring buffer matching `@schemas.md`.
  - Implement saturating math helpers (`satAddU16`, `satSubU16`, `satAddU8`, `clampI8`) and CRC32/CRC16-CCITT.
- [x] **T0.3 — Deterministic PRNG & Integer Softmax LUT** *(Owner: Sim Engineer)*
  - Implement `Xoshiro128++` using strict 32-bit JS bitwise ops (`| 0`, `>>> 0`, `Math.imul`).
  - Precompute the 256-byte fixed-point `exp(-d / T)` Boltzmann Softmax lookup table.
- [x] **T0.4 — Schema & Byte-Alignment Unit Tests** *(Owner: Soak & QA)*
  - Write `tests/schema.test.js` verifying every byte offset, struct size (64 B / 32 B / 128 B / 16 B / 250 B), endianness, and CRC round-trip.

**Phase 0 Gate:** All schema & PRNG unit tests pass.

---

## Phase 1. Core Simulation Engine & Monte Carlo Soak Harness (done — archived 2026-11-28)
**Goal:** Prove the simulation produces lively, non-stagnant 20,000-tick histories before building any firmware.
*(T1.1–T1.4 run sequentially in `src/sim/`; T1.5 can run in parallel in `scripts/soak/` once T0.2 is done.)*

- [x] **T1.1 — Seeded 48-Node Island Worldgen** *(Owner: Sim Engineer)*
  - Generate 48 Poisson-disc/blue-noise `(coord_x, coord_y)` points in 1000×1000 canvas, compute `uint64_t adj_mask`, assign biomes, mountains, rivers, resources, and coastal portal slots.
  - Seed initial 6–10 factions with randomized CK3-style `traits[8]` and 4-byte `culture[4]`.
- [x] **T1.2 — Staggered Core Loop (1 / 4 / 12 / 120 Ticks)** *(Owner: Sim Engineer)*
  - Tick 1: Economy, proportional upkeep sinks, depletion, active war sieges, plague diffusion.
  - Tick 4: 6-arm Utility AI + integer Boltzmann Softmax + 12-byte EWMA Bandit + 4-bit Causal Bookkeeping.
  - Tick 12: Governing cap, separatism, ruler mortality + Confederate Partition, Axelrod cultural drift, Hegemon 3-Lives Coalition, War/Peace Boredom, Phoenix Spawner.
  - Tick 120: Dynamic World Era transitions and Global Season rotation.
- [x] **T1.3 — Milestone Event Gate & Dual-Tier Ring Buffer** *(Owner: Sim Engineer)*
  - Emit 16-byte `HistEvent` records strictly on dramatic transitions with salience (0–15), `cause_tag`, and `aux_ref` causal links.
  - Route `salience >= 2` to 1,920-slot rolling ring and `salience >= 12` to 128-slot permanent Annals.
- [x] **T1.4 — Monte Carlo Soak Harness & Golden Seeds** *(Owner: Soak & QA)*
  - Build `scripts/soak/run_soak.js` running **100 seeds × 20,000 ticks** headless against `balance.json`.
  - Assert all 5 invariants (No Extinction, No Permanent Megastate, No Eternal Hugbox, No Saturation/Flatline, Healthy Story Density `0.05–0.50` events/tick).
  - Record 3–5 Golden Replay Seeds and their 10,000-tick `WorldState` CRC32 hashes.

**Phase 1 Gate:** 100-seed × 20,000-tick soak passes 100% of invariants; tune `balance.json` until metrics sit comfortably in target bands. **Human review checkpoint.**

---

## Phase 2. PC Chronicler, Cartographer & Live Tuning UI (done — archived 2026-11-28)
**Goal:** Build the reusable desktop web dashboard that renders maps, sifts stories, and tunes parameters live.
*(Runs in parallel with late Phase 1 tuning.)*

- [x] **T2.1 — Centroid-Dual Voronoi Map Renderer** *(Owner: Chronicler & UI)*
  - Implement `src/map/voronoi.js`: Delaunay triangulation from shared 48 `(coord_x, coord_y)` points, connect triangle centroids (barycentric dual), trace drainage rivers, dissolve internal faction borders, and render a 24h Map Diff overlay.
- [x] **T2.2 — Statistical Story Sifter & Tracery Gazette** *(Owner: Chronicler & UI)*
  - Implement `src/chronicler/sifter.js` detecting microstory patterns (*Betrayal, Vengeance, Pyrrhic Victory, Giant-Slayer*) ranked by inverse archive frequency ("Select the Unexpected").
  - Implement `src/chronicler/gazette.js` with Tracery/domain grammars, backward-chained `aux_ref` explanations, A-plot/B-plot rotation, template cooldowns, and persistent named relics/landmarks.
- [x] **T2.3 — Live Tweakpane Dashboard & Driver Abstraction** *(Owner: Chronicler & UI)*
  - Mount Tweakpane sliders bound to `balance.json`, live sparklines (active factions, hegemon share, events/tick), and faction brain inspector (traits, bandit biases, recent causes).
  - Abstract data ingestion behind `SimDriver` (`LocalSimDriver` now; `WebSerialDriver` in Phase 4) using the exact same `DataView` decoder.

**Phase 2 Gate:** Watch a 24h-equivalent run in the browser; Morning Gazette reads cleanly without template repetition. **Human review checkpoint.**

---

## Phase 3. Virtual Multi-Board Archipelago & Asymmetric Scaling (done — archived 2026-11-28)
**Goal:** Test 2–4 interconnected boards in browser tabs before touching ESP-NOW radio code.

- [x] **T3.1 — `VirtualEspNow` BroadcastChannel Shim** *(Owner: Chronicler & UI / Sim Engineer)*
  - Wrap browser `BroadcastChannel` enforcing the 250-byte `ArchipelagoPacket` cap, CRC-16, 3% packet drop, and 50–300 ms latency.
- [x] **T3.2 — Asymmetric New-Board Scaling Mechanics** *(Owner: Sim Engineer)*
  - Implement `BEACON` discovery + **Headless Genesis Catch-Up** (fast-forward to elder `src_world_age_hr`).
  - Implement Trans-Oceanic Logistics Attrition, Battle-Debris Reverse-Engineering (`Δtech²`), Home-Turf/Guerrilla buffs, and **Elder Shock** (novel pathogen + exotic meme backfire).
  - Handle missing neighbor beacons ("Shrouded in Storm" after 3 missed heartbeats).
- [x] **T3.3 — Multi-Board Contact Soak Test** *(Owner: Soak & QA)*
  - Simulate Board A running 72h alone, then connecting fresh Board B; verify Board B survives, catches up in tech, and triggers drama on Board A without instant annexation.

**Phase 3 Gate:** Multi-tab live contact test and automated asymmetric soak pass.

---

## Phase 4. ESP-IDF C++ Port & Hardware Burn-In (archived 2026-11-28; T4.5 moved to tasks.md)
**Goal:** Port `sim_core` bit-for-bit to ESP-IDF C++ and run a 24-hour hardware soak on ESP32-S3 / C6 / C5.

- [x] **T4.1 — C++17 `sim_core` Port & Bit-Exact Parity** *(Owner: Sim Engineer)*
  - Port `src/sim/` to `firmware/components/sim_core/` (`#pragma once`, pure integer, zero heap allocs, `static_assert` on all struct sizes).
  - Compile natively on host PC and verify **identical CRC32 hashes** against the JS Golden Replay Seeds at tick 10,000.
- [x] **T4.2 — Circular Flash Persistence & Memory-Saving Wi-Fi** *(Owner: Firmware Engineer)*
  - Create `firmware/partitions.csv` with a **256 KB raw data partition** (64 × 4 KB sectors).
  - Implement hourly erase-then-write circular checkpointing with boot-time sequence/CRC32 recovery.
  - Configure `sdkconfig.defaults`: Memory-Saving Wi-Fi rank, Task Watchdog (`CONFIG_ESP_TASK_WDT=y`), disable auto light-sleep for USB-Serial-JTAG.
- [x] **T4.3 — COBS/CRC-16 USB-Serial-JTAG & `WebSerialDriver`** *(Owner: Firmware Engineer + Chronicler & UI)*
  - Firmware streams snapshots and `HistEvent` batches over `USB_SERIAL_JTAG` with COBS + CRC-16 and ACK-based ring advancement.
  - Wire `WebSerialDriver` in the PC Chronicler UI.
- [x] **T4.4 — Hardened ESP-NOW Archipelago Transport** *(Owner: Firmware Engineer)*
  - Implement channel 1–13 auto-pairing (`WIFI_BAND_MODE_2G_ONLY` on C5), RX FreeRTOS queue, **one-in-flight TX FIFO** with 2-second dead-man timer, and full Wi-Fi teardown recovery on `ESP_ERR_ESPNOW_NO_MEM`.
- [ ] **T4.5 (moved to tasks.md Phase 0, 0.2) — 24-Hour Hardware Burn-In** *(Owner: Firmware Engineer + Soak & QA)*
  - Log `esp_get_minimum_free_heap_size()`, `uxTaskGetStackHighWaterMark()`, and flash checkpoint recovery across a real 24-hour run + intentional mid-run power cut. *(Smoke burn-in & hardware reset flash-recovery verified on ESP32-C5 `COM5`; run `python scripts/soak/hardware_burnin.py --port COM5` for the full 24-hour soak.)*

**Phase 4 Gate:** 24h burn-in completes with flat heap, zero watchdog resets, and clean power-loss recovery.

---

## Phase 5. Post-Burn-In Enhancements (done — archived 2026-11-28)
- [x] **T5.1 — Optional Live RF Entropy Mixing (`CONFIG_TINYCIV_LIVE_RF_ENTROPY`)** *(Owner: Sim Engineer + Firmware Engineer)*
  - Periodically stir `esp_fill_random()` hardware RF thermal noise into `Xoshiro128PP` PRNG state during live hardware runs via `mix_entropy()` / `mixEntropy()` (enabled for live ESP32 builds after Wi-Fi start; bypassed in golden parity runner so deterministic seed replay tests remain bit-exact).
- [x] **T5.2 — Browser Diagnostic & Gazette Archiving** *(Owner: Chronicler & UI)*
  - Persist incoming WebSerial telemetry samples, `HistEvent` batches, and compiled Morning Gazette editions in `localStorage` via `src/ui/archive.js`, with an in-UI Gazette Archive edition switcher and JSON/CSV diagnostic export buttons.

---

## Phase 6. Pocket World Foundation, Simulation Batch & Storytelling (done — archived 2026-11-28)
- [x] **T6.1 — Pocket Foundation (`schemas.md`, `ChronicleTape`, Peer & Power-Loss Continuity)** *(Owner: Firmware Engineer + Sim Engineer)*
  - Added 1.5 MB `chronicle` raw circular flash partition (`0x230000`, `0x180000`), append-only `ChronicleTape` (`EVENT`, `NOISE`, `PACKET`, `SESSION`, `TEMP`, `SET_CLOCK`, `TAPE_CHUNK`), chunked archipelago catch-up, `REUNION` reconnection event, `PersistedPeerTable` checkpoint recovery, `LONG_NIGHT` boot marker, and C5 die temperature baseline delta sampling.
- [x] **T6.2 — Deep Simulation Upgrade (JS + C++17 Bit-Exact Parity)** *(Owner: Sim Engineer + Soak & QA)*
  - Tuned 6–8 realm starts and rebellion equilibrium (`<9`/`<8`), bilateral war age tracking under `AT_WAR`, 4 `WorldLandmark` monuments (`CITADEL`, `EMPORIUM`, `SANCTUARY`, AI priority targeting & capture transfer), temperature-biased seasons, and calibrated 4-era cycles.
- [x] **T6.3 — Pocket Storytelling & Seed+Tape Timelapse** *(Owner: Chronicler & UI)*
  - Added identity mottos/temperaments, `ChronicleTape`-driven clock mapper (`buildClockMapper`), monarch epithets & obituaries, ongoing war/landmark storylines, Follow Realm tracking with persistent spotlight, `LONG_NIGHT`/`REUNION`/`LANDMARK` Tracery coverage, and `buildTimelapseFrames()` interactive map scrubber.
