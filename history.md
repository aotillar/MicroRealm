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

---

## Note: the plan of 2026-11-28
The two sections below come from the second `tasks.md` plan (phases 0–3, numbered `N.M`, not `T`-ids). Code and docs cite them as `history.md` 0.x and 3.x. The base station was that plan's Phase 2 and is now `tasks.md` Phase 3.

## Phase 0 (plan of 2026-11-28). Hardware Validation of the Pocket Build (done — archived 2026-11-28)
**Goal:** Prove the Phase 6 firmware (chronicle tape, exact recovery, Long Night, saved neighbors) on the real XIAO ESP32-C5 before building more on it.

- [x] **0.1 VERIFY: Flash the pocket build and prove power-cut recovery on hardware**
  - `idf.py -p COM5 flash` from `firmware/`. The partition table changed (new 1.5 MB `chronicle` partition at `0x230000`), and older 332-byte peer tables are ignored on first boot by design.
  - Run a few hours, then pull power mid-hour. Confirm: a `LONG_NIGHT` event on boot; no duplicate events on the tape; no duplicate `FOREIGN_FIRST_CONTACT` with a neighbor; no radio packets sent while the boot replay runs.
  - Dock and download the tape. Confirm the PC clock mapper anchors the last session and the timelapse scrubber plays the day.
  - Tools: `scripts/soak/tape_dump.py` downloads the tape over serial without the browser; `node scripts/soak/tape_report.mjs <dump.json> --burnin <log>` lists sessions and duplicates, replays seed + tape in JS, compares every event and the WorldState CRC, and prints the Gazette.
  - 2026-11-28 results so far (USB resets, not yet a real power cut): three mid-run recoveries (two at tick 120, one at 925 from checkpoint 840, 85 ticks replayed). All 170 non-Long-Night events on the tape match the JS replay of seed + tape. The WorldState differs in one byte, the Long Night counter (see 3.6). No duplicate input records, and `espnow_tx_ok` was 0 after boot (no radio sends during replay).
  - Real power cuts (reset_reason 1), same day: moving the cable from PC to battery bank (wake at tick 947), then pulling the bank 101 ticks after checkpoint 960 (wake at 1061). Both recovered, no duplicate events or inputs, and all 196 non-Long-Night events still match the JS replay. The timelapse builds 58 frames from the hardware tape and its final map matches the board in 48/48 provinces. The clock mapper anchors the last session. Not testable solo: duplicate `FOREIGN_FIRST_CONTACT` (needs a second board, covered by 3.3).
  - Opening or closing the serial port with default DTR/RTS reset the C5 (reset_reason 11), so every dock was a Long Night. Fixed in `hardware_burnin.py` (and `tape_dump.py`): hold DTR/RTS low. Verified over five opens and closes with no new wake.
- [x] **0.2 VERIFY: Pocket day on the battery bank, past the first day rollover** (replaces the 24 h desk burn-in, was T4.5)
  - Flash the 0.4 + 0.5 build without erasing (`idf.py -p COM5 flash`; the world and tape survive). Carry the board on the battery bank through a normal day. Power interruptions are welcome: each one should wake with a `LONG_NIGHT` (reset reason 1) and carry on.
  - Keep it running past tick 2,880 (the first `Day 2` rollover).
  - Dock in the evening, then run `tape_dump.py` and `tape_report.mjs`. Pass if: `chunk_gaps=0`; all events identical and the WorldState CRC **MATCH**es; no duplicate events or inputs; one `LONG_NIGHT` per real wake, numbered in order; session numbers count up by one after the reflash (the repeat at tick 925 is 0.4 on the old firmware); `min_free_heap` near 88 KB; no watchdog or panic reset reasons (5, 6, 7, 4) in the sessions.
  - Why not 24 h on the desk: the overnight run already showed heap flat to the byte for 6.7 h, no watchdog resets and hourly checkpoints on time; two real power cuts recovered. The battery bank is known to hold (used for a wardriving rig). The checkpoint ring first wraps at ~64 h (64 × 4 KB sectors, one per hour); the wrap math is simple, so check it on a later multi-day pocket run instead of gating on it.
  - Desk overnight, 2026-11-28 (6.7 h, 01:56 to 08:38, ticks 120 to 923): `min_free_heap` flat at 88,668 B; sim stack HWM ≥ 6,884 B free, IO 7,276 B; no watchdog or panic resets; checkpoints 2 to 8 on schedule; tick period 30.0 s median; 0 ESP-NOW drops. Static RAM: 226 KB of 321 KB HP SRAM used.
  - Still unmeasured, nice to have: tick compute time (sets the catch-up chunk size against the 10 s watchdog).
  - Passed 2026-11-28 (designer's call: the day ran 12:16 to 17:57, ticks 1,332 to 1,986, short of 2,880 because the board started the day at 1,332): `chunk_gaps=0`; all 430 events identical and the WorldState CRC MATCHes at tick 1,986; sessions #11 to #18 count up by one; one duplicate event, at tick 120 (old firmware); `min_free_heap` 88,684 B; resets only power-on (1) and USB (11). Five short power cuts in the pocket (wakes at ticks 1,351, 1,357, 1,560, 1,569, 1,944; ~15 min of world time lost in all): check the battery connector before 2.9. The day rollover and the checkpoint-ring wrap are left for a later multi-day run.
- [x] **0.3 VERIFY: Dashboard "Connect ESP32" and disconnect don't reset the board**
  - `WebSerialDriver` (`src/ui/driver.js`) uses Chrome's default line signals. Connect, disconnect, then download the tape and check that no new `LONG_NIGHT` session appeared. If one did, call `port.setSignals({ dataTerminalReady: false, requestToSend: false })` right after `open()` and test again.
  - First try, 2026-11-28 18:15: the board reset (Long Night #12, reset reason 11 at tick 2,021). The connect's `SET_CLOCK` arrived before the wake, so the reset came on disconnect. Replay still MATCHes (441 events). Fix: `WebSerialDriver` now drops DTR and RTS together right after `open()` and again before `close()` (`_holdLinesLow`), and the port picker also lists CP210x and CH340 bridges (WROOM boards). Retest: reload the dashboard, connect, disconnect, dump.
  - Second try (page possibly cached) also reset on disconnect (Long Night #13 at tick 2,025). `_holdLinesLow` now lowers RTS before DTR, never passing RTS high + DTR low (the reset state). Passed 2026-11-28 18:54 after a hard reload: the dashboard's `SET_CLOCK` (session #25, tick 2,099) and no wake after it.
  - Same dump: the C5's first contact with the WROOM island (`FOREIGN_FIRST_CONTACT`, `espnow_rx_ok` 6, `tx_ok` 4), so promiscuous mode on the WROOM doesn't block ESP-NOW. From that contact on, the C5's tape no longer replays exactly (455/465 events, CRC differs), as expected until Phase 3.
- [x] **0.4 BUILD: Keep session numbering across a tape sector rollover** (`chronicle_tape.cpp`)
  - `ChronicleTape::init()` rebuilt `session_count_` from the head sector only. A reboot after the tape rolled into a sector with no `SESSION` record restarted the numbering at 1. The hardware tape shows it: sessions #1–#3, then #1 again at tick 925.
  - Done 2026-11-28: the record scan is one helper (`scan_sector`); when the head sector has no `SESSION`, `init()` walks back through older sectors until one does. No schema change. `tape_report.mjs` now prints each session's number and the ticks where the numbering repeats or skips. C5 build clean.
- [x] **0.5 BUILD: Resend a tape chunk when the USB write fails** (`firmware/main/main.cpp`)
  - `pump_tape_chunk_to_host()` advanced the tape cursor before `send_frame()`. A failed write under back-pressure silently skipped that chunk, so a dump could fail its CRC for a reason that has nothing to do with the world.
  - Done 2026-11-28: the read uses a copy of the cursor, kept only after a successful send, so the same chunk (same seq) goes again on the next pump. `tape_dump.py` skips resends and counts gaps in the chunk sequence (`chunk_gaps`, exit 1 if any); `tape_report.mjs` warns on gaps; the dashboard and `readTapeFile` skip a repeated chunk.

**Phase 0 Gate:** A pocket day past the first day rollover, with flat heap, no watchdog resets, and every wake recovered and replaying with a matching CRC.

---

## Phase 3 (plan of 2026-11-28). Networked Replay Parity (done — archived 2026-11-28)
**Goal:** Make "seed + tape replays the day exactly" true for boards with neighbors, not only solo boards. Islands meeting is the normal case now (Phase 2, two roles): any day the pocket board spends near another island, a spare or a friend's, won't replay on the PC until this phase is done. Today the PC timelapse replays `NOISE` and `TEMP` records but skips `PACKET` records.

- [x] **3.1 BUILD: Mirror the C++ deferred, chunked Genesis catch-up in `src/sim/archipelago.js`**
  - C++ queues catch-up and runs it in 50-tick chunks *after* the current `on_tick()` finishes (beacons and missions go out first). JS runs it immediately inside `_handleBeacon()`. The two orders produce different histories.
  - Done 2026-11-28: `ArchipelagoNode` takes `deferredCatchUp` (the firmware's mode) with `pendingCatchUpTicks` and `stepCatchUpChunk(n)`, the same as C++. The virtual archipelago soak keeps inline catch-up (default off), 10/10.
- [x] **3.2 BUILD: Replay `PACKET` records in the PC timelapse** (`src/ui/timelapse.js`)
  - Attach an `ArchipelagoNode` with a muted transport. Queue each packet with `receivePacket()` only, because it's drained inside `onTick()` at the end of the next step, matching `apply_replay_input()` in `firmware/main/main.cpp`. Run pending catch-up chunks before each regular step.
  - Done 2026-11-28: one replay for every tool, `TapeReplay` (`src/ui/tape_file.js`): the board's node options (`BOARD_NODE_OPTIONS`), TX muted, inputs at their tick before that tick's step, PACKET into the inbox only, a pending catch-up in 50-tick chunks instead of a step, and only records after the last `GENESIS`. Used by `tape_report.mjs`, the timelapse, the dashboard's tape loader and `world.mjs`. Hardware: the C5 tape with 6 packets from the WROOM (465 events) and the WROOM's with a 2,040-tick catch-up (672 events) replay with every event, every `aux_ref` and the WorldState CRC exact; solo tapes still MATCH. Tests: `tests/networked_replay.test.js`.
- [x] **3.3 VERIFY: Extend the C++ parity runner to the sea lanes**
  - Drive `ArchipelagoNode` in both `tests/cpp_parity_runner.cpp` and JS with the same scripted packet tape (beacons, a catch-up, trade fleets, expeditions, a storm and a reunion) and assert matching `WorldState` CRC32s.
  - Done 2026-11-28: `tests/sea_lane_scenario.js` and `run_sea_lane_scenario()` in `cpp_parity_runner.cpp` run the same two-board day the way `sim_task` does (elder alone 10 h, then paired: beacons, a 1,200-tick catch-up, 25 missions each way, trade fleets, expeditions, culture plagues, reverse engineering; then 200 ticks apart, a storm on each side; then a reunion). Both islands' tick, CRC32 and sea-lane stats match between C++ and JS, and each replays exactly from its own seed + tape.
- [x] **3.4 BUILD: Guard tape replay against records from a previous world**
  - A fresh genesis (no valid snapshot) appends a session marker but doesn't clear old tape records, so a later recovery could replay old-world inputs whose ticks overlap the new world. Tag sessions with the world seed and skip foreign records, or clear the tape after the PC acknowledges it.
  - Done 2026-11-28: a genesis (no valid checkpoint) clears the tape first (`clear_all()`, one call in `app_main`): a new world gets a new tape. `TapeReplay` also skips everything before the last `GENESIS` session, for tapes from older firmware (the WROOM's test boots left 8 geneses on one tape). On hardware with the next flash.
- [x] **3.5 BUILD: Never apply an input that wasn't recorded** (`firmware/main/main.cpp`)
  - `sim_task` takes the tape lock with a 20 ms timeout. If that times out (e.g. while the IO task streams `TAPE_CHUNK`s), the packet, noise word or temperature is still applied but not recorded, which breaks replay. On a failed append: drop the packet, skip that noise stir, or keep the previous temperature (`.agents/rules/sim-invariants.md` rule 7).
  - Done 2026-11-28: a packet or noise word is applied only if its tape append succeeded (a dropped packet reads as lost at sea); radio weather already worked this way (2.2). On hardware with the next flash.

- [x] **3.6 BUILD: Replay Long Night wakes during boot recovery and in the PC timelapse**
  - The boot `LONG_NIGHT` bumps `long_night_count` (header reserved[17]) and emits an event, but `apply_replay_input()` skips `SESSION` records. A second reboot before the next checkpoint therefore loses the earlier wake. On hardware, two boots at tick 120 both logged "Long Night #1", and the board reports 2 Long Nights after 3 wakes.
  - Done 2026-11-28: `apply_long_night(count, reason)` in both engines sets the counter to `max(current, count)` and emits the event. Boot uses it live; `apply_replay_input()`, the timelapse and `tape_report.mjs` re-apply every `LONG_NIGHT` event on the tape. The existing hardware tape now replays with a matching WorldState CRC. Test: `tests/pocket_storytelling.test.js` #5. Hardware, same day: flashed without erase (world kept, tick 1,272), then reset again before the next checkpoint; the wakes read #4 then #5 (the old firmware repeated the number) and the replay still matches the board's CRC.
- [x] **3.7 BUILD: Keep causal links across a reboot**
  - `last_faction_event_` isn't checkpointed, so the first events after each boot carry `auxRef = 0` on hardware where the uninterrupted replay links them to earlier events. Gazette "because" chains break at every wake. Rebuild the table from the tape on recovery, or store it with the checkpoint (`schemas.md` first).
  - Found 2026-11-28: worse than the first event after a boot. The rolling ring restarted at slot 0 at every boot, so every later `aux_ref` pointed at the wrong event (C5 tape: 64 of 465 links equal; the WROOM, never rebooted: 672 of 672). Done: `PersistedChronicleCursor` (48 B after the peer table in the checkpoint sector, `schemas.md` 5.2a) saves `rolling_head`, `total_written` and `last_faction_event_`; boot restores them before the tape replay. Older checkpoints have none and boot as before. C++ test: resuming a run from snapshot + cursor gives the same ring slots and events, byte for byte, as never stopping (`chronicleCursorOk`). On hardware with the next flash (a reboot of the WROOM, then `tape_report.mjs` should count every link equal).
- [x] **3.8 BUILD: Put unpaired boards on one fixed ESP-NOW channel** (do before a second board arrives)
  - While a board has no neighbors, `pump_tx()` (`espnow_transport.cpp`) hops channel 1→13 every 5 s, and the beacon goes out every 24 ticks (12 min) on whatever channel it's on. Two lone boards hop in lockstep with a fixed offset set by when each one booted. Unless they booted within a few seconds of each other (mod the 65 s cycle), they're never on the same channel, so they may never meet. The virtual archipelago soak doesn't model channels, so it can't catch this.
  - With no router involved there's no reason to hop: use one fixed channel (Kconfig `TINYCIV_ESPNOW_CHANNEL`, default 1) on every board and the base station. Verify with two real boards booted a minute apart.
  - Done 2026-11-28: the sweep is gone; `EspNowTransport::init(channel)` takes `CONFIG_TINYCIV_ESPNOW_CHANNEL` (1..13, default 1) and stays there. C5 build clean. The two-board check happens with the second board (3.3, 2.9).
- [x] **3.9 VERIFY: The Phase 3 firmware on real boards**
  - Flash the WROOM island without erasing (its world and tape stay), let it reach an hourly checkpoint, reset it, dock. Pass if `tape_report.mjs` shows every event, every causal link (`aux_ref`) and the WorldState CRC equal across the wake, with the C5 nearby (packets on the tape). The C5 gets the same firmware with its fresh world at the Phase 1 merge.
  - Passed 2026-11-28 on the WROOM: flashed at 19:20 with no checkpoint yet, so it booted a genesis and the new firmware cleared the old tape (2 records left: 3.4 on hardware). It met the C5 again and caught up 2,160 ticks; a checkpoint on request (`flash_checkpoint_seq` 1, tick 2,187), a reset (EN pulse, reads as reset reason 1), recovery with the chronicle cursor. Dump at tick 2,193: 651/651 events, 651/651 causal links and the WorldState CRC equal across the wake, 3 packets on the tape. The 362 framing errors in that dump are the ROM's boot text (115200 baud, can't be silenced on a classic ESP32 without an eFuse) left in the PC's serial buffer; the host tools skip it.

**Phase 3 Gate:** A two-board scripted day replays bit-exact on the PC, and the C++ and JS sea-lane CRCs match. Met 2026-11-28: in software (3.3), on real boards for the C5 + WROOM meeting (3.2), and across a reboot on the new firmware (3.9).
