# Tiny Civilizations — Task Plan

Open work only. Finished phases live in `history.md`. Design background and the reasoning behind these tasks: `docs/civilization-interactions-overview.md` (§11–§15).

**Domain isolation still applies** (`AGENTS.md`): never assign two agents to the same write scope at once. Any change to struct layouts, enums or packet fields goes into `schemas.md` first.

---

## Phase 0. Hardware Validation of the Pocket Build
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

## Phase 1. Pacing and Readability Tuning
**Goal:** Bring the world closer to the design brief: arcs over 12–48 hours, places that last, realms worth following. Measured 2026-11-28 (20 seeds × 20,000 ticks): median war 516 ticks (~4.3 h), longest ~7 h; 8.7 realms alive on average; ~23 landmark captures per day; ~64 rebellions per day; ~458 events per day; all four eras in use.

- [ ] **1.1 BALANCE: Stretch wars toward 12–48 hours**
  - Today 60% of wars last 3–6 h and almost none pass 12 h. Two causes:
    - the per-pair peace window opens at `war_boredom_ticks: 480` (4 h)
    - conquest is fast: sieges reduce a garrison in a few rolls, so many wars end with the loser wiped out first. In seed 1047162402, Caelelmere took Khorethhold's capital 5 times in ~1 h.
  - Lengthen the window **and** slow sieges or strengthen defense (garrison regen, fort value, capital defense). Watch the soak invariants (No Eternal Hugbox, story density).
- [ ] **1.2 BALANCE: Make landmarks change hands over days, not hours**
  - ~23 `LANDMARK_CHANGED_HANDS` events a day means each of the 4 landmarks flips ~6 times daily. Raise their defense or capture threshold so a citadel's story spans weeks.
- [ ] **1.3 BALANCE: Cut rebellion churn**
  - ~64 rebellions and ~6 dynasty extinctions a day still read as noise. Aim for decline you can follow, act by act (playbook rule 05).
- [ ] **1.4 DECIDE: Target realm count**
  - Average is 8.7 alive (rebellion caps `<9` / `<8`) against the suggested 5–8. Pick the number the map should read at.
- [x] **1.5 BUILD: Name realms by lineage, not slot, everywhere in the Gazette** (`src/chronicler/`)
  - Briefs and obituaries resolve names from the slot's *current* occupant. When a realm dies and its slot is reused, old events get the new realm's name. Seed 1047162402: "Hegemony of Ironuncrest fell silent at 15:11" was the slot's previous occupant, and a coalition brief names Thalisreach instead of Rivenengard. Capture `name_seed` / `dynasty_gen` per event at sift time (Follow Realm already tracks lineage this way).
  - Done 2026-11-28: `src/chronicler/lineage.js` `NameLedger` records each slot's identity (name seed, ideology, ruler, generation, flags) whenever it changes; `viewAt(state, tick)` answers the name getters as of that tick, so the existing name functions work unchanged. Fed after every step by `LocalSimDriver`, `world.mjs` and `tape_report.mjs`, and on every snapshot by `WebSerialDriver` (coarser: a board only sends snapshots). The Gazette lead, briefs, causal line, relics, map diff and obituaries use it. Seed 1047162402 reuses 9 slots in 2 days; the lead and a brief now name the realm that acted. Test: `tests/gazette_readability.test.js`.
- [x] **1.6 BUILD: Vary ruler epithets**
  - In seed 1047162402 every ruler in the power rankings is "the Sacker." Weight epithets by each reign's *distinctive* deeds (rarest relative to others), and add more epithet families.
  - Done 2026-11-28: epithets count only the current reign (since the slot's last succession or extinction event, so it works on a board tape too); 11 deed families with 3 variants each; each ruler takes the deed rarest among their peers, the most distinctive reigns pick first, and a used variant falls to the next deed, then to age, era and trait epithets. Seeds 1047162402, 1337 and 42: every living ruler's epithet is different.
- [x] **1.7 BUILD: Name rebel and empty-slot actors in the timeline**
  - On the hardware tape, a `LANDMARK_CHANGED_HANDS` at Sunreach (05:26) has an actor whose name resolves to an empty string. Fall back to the lineage name or "rebels".
  - Done 2026-11-28: `getActorName()` (`names.js`) never returns an empty string: no slot means "rebels" for seizures, captures, sacks and risings, else "the Unclaimed Wilds". Used by the Gazette lead and the `tape_report.mjs` timeline, which also names actors as of the event and numbers each Long Night. Obituaries drop "near the Known World" when the realm had no capital left.
- [x] **1.8 BUILD: Keep wall-clock times for sessions before the last dock**
  - `buildClockMapper` only puts clock times on ticks after the latest `SESSION`; earlier ones read "Waking #5 +27m". On the hardware tape most of the night shows as "Waking #2 +5h00m". When a wake lost no ticks (recovered tick = last tape tick), carry the anchor backwards across it; otherwise estimate the gap from a stored uptime or the next `SET_CLOCK`. This is what makes "4:45 pm, the Kingdom of Penguins…" work.
  - Done 2026-11-28: `buildClockMapper` splits the tape into powered runs at each boot. Any clock record in a run (or "now" at the current tick) times the whole run, before and after it. Across an instant reboot (reset reasons 3–7, 11, 12) the time carries over, marked "~"; across a power cut (1, 2, 9) it doesn't, and those runs keep "Waking #n". Labels say today / yesterday / weekday. On the hardware tape the overnight run now reads ~01:57 to ~08:38 (the burn-in log says 01:56 to 08:38); only the battery run (ended by a real power cut) stays "Waking #5".

**Phase 1 Gate:** 100-seed soak still passes, and a 3-day Gazette run reads as a few followable storylines.

---

## Phase 2. Base Station (Home Archive)
**Goal:** An always-on ESP32 on a USB wall charger (in a printed case) that collects the pocket board's tape over ESP-NOW whenever it's in range, keeps a long-term archive, hands the board the time, and serves everything to the dashboard over USB. It runs **no world of its own**, so it never feeds the simulation. No more USB docking for the pocket board. Design background: `docs/civilization-interactions-overview.md` §16.

**Two roles, nothing more** (designer, 2026-11-28): every board is either the **base** (one per home, always on, runs no world) or an **island** (runs a world). Firmware never knows which island it is or where the others are. Island #1 is the C5 that travels; any other island (a spare at home, a friend's) may or may not be in range on a given day, and when two islands hear each other they interact over the sea lanes. The same firmware runs on any ESP32 chip, set by build config, never by code edits.

- [ ] **2.1 DECIDE: Base station hardware**
  - An Elegoo ESP32-WROOM-32 (on hand, 3 of them; 4 MB flash ≈ 2.5 MB archive ≈ 4–6 months of tape at ~13–20 KB a day; needs 2.2), a spare XIAO ESP32-C5 (same chip and build as the pocket board; 8 MB flash ≈ 6 MB archive ≈ a year), or a LilyGO T-Dongle-S3 (plugs into a wall charger like a thumb drive; screen for the latest headline; SD card for a practically unlimited archive; needs a display driver). With 2.2 any of them is a config change, and the protocol is the same, so a WROOM now and a dongle later is fine.
- [ ] **2.2 BUILD: One firmware for any ESP32 chip** (`firmware/`)
  - Per-chip settings live in `sdkconfig.defaults.<target>` (flash size, PSRAM, band); code branches only on ESP-IDF capability macros (`SOC_USB_SERIAL_JTAG_SUPPORTED`, `SOC_TEMP_SENSOR_SUPPORTED`, `SOC_WIFI_SUPPORT_5G`), never on board names. The sim core is already chip-free (no floats, no heap).
  - Host link: the USB-Serial-JTAG transport where the chip has one (C3, C5, C6, S3), else UART0 through the board's USB bridge (classic ESP32 like the WROOM, CP2102). Same COBS frames, same dashboard. On a UART0 board the ESP log is switched off so it can't corrupt frames.
  - Environment input the same on every Wi-Fi ESP32 (designer, 2026-11-28: no feature only some chips have). Approved 2026-11-28: replace the die temperature with **radio weather**, a count of the Wi-Fi frames the board overhears on its own ESP-NOW channel (promiscuous mode, management + data frames, a counter in the callback; no scan, no channel change, no extra power since the radio already listens all day). Busy airwaves (town, an office) vs. quiet (home at night, outdoors).
    - Keeps the existing mechanics: a log-scale level per sample, a slow baseline, a delta clamped to ±15; a delta of ≥ +4 tips the next season to Drought, ≤ −4 to Ice. The tape record keeps the 4-byte `TEMP` layout, renamed `ENV` (`schemas.md` first). It's a rules change, so it ships with a fresh world (1.10 decision).
    - Randomness is already chip-free: `NOISE` comes from `esp_fill_random`, the hardware RNG every ESP32 has.
  - Progress 2026-11-28 (on `main`: no world rules change, so the C5's tape still replays, CRC MATCH): host link picks USB-Serial-JTAG or UART0 by `SOC_USB_SERIAL_JTAG_SUPPORTED` (UART at 460800, `HOST_LINK_UART_BAUD`; `tape_dump.py`/`hardware_burnin.py` and the dashboard open at 460800, which native USB ignores); 5 GHz lock by `SOC_WIFI_SUPPORT_5G`; radio weather in `espnow_transport.cpp` (`take_overheard_frames`, re-armed after a Wi-Fi recovery) and `main.cpp` (`update_radio_weather_if_due`: rate per minute so partial windows don't skew it, recorded before applied, boot replay restores the baseline); temperature sensor and `esp_driver_tsens` removed; `TEMP` renamed `ENV` in C++ and `schemas.md` (JS keeps `TEMP` as an alias); `sdkconfig.defaults.esp32` turns off console, logs, bootloader log and panic output. Both builds clean: C5 app 0xE7260 B, ESP32 app 0xB9880 B; ESP32 static DRAM 117 KB of 181 KB. Next: flash a WROOM (human checkpoint), check free heap, `espnow_rx_ok` with the C5 nearby (promiscuous mode must not block ESP-NOW), and a docked tape replay.
  - Hardware, same evening (Elegoo ESP32-WROOM-32, ESP32-D0WD-V3 rev 3.1, 4 MB, CP2102 on COM6 after installing the Silicon Labs CP210x driver): the first flash was silent on USB. A logging build showed the app running fine; with the console off, startup never routes UART0 to GPIO 1/3, so `host_link_install()` now calls `uart_set_pin(U0TXD_GPIO_NUM, U0RXD_GPIO_NUM)`. After that: tape and telemetry download over the CP2102, `chunk_gaps=0`, `min_free_heap` 120,684 B (C5: 88,684 B). Erased (fresh world, 18:49) because the test boots had left several worlds' records on one tape (3.4).
  - 16 min later (19:05): it met the C5 at tick 12 (`FOREIGN_FIRST_CONTACT`, one `PACKET` on the tape) and Genesis catch-up carried the young world to tick 2,072 in minutes, as designed. Heap flat (`min_free_heap` 120,936 B), no resets, `chunk_gaps=0`. Replay of seed + tape: 671 of 672 events, the one missing being the contact itself (positional compare then shows every later event as shifted), and the WorldState differs in only 2 bytes. That's Phase 3, and it looks close. No `ENV` sample yet: catch-up skipped the tick-120 sample, the next is at tick 2,160 (~45 min).
  - Pass: `idf.py set-target <chip>` + build is clean for `esp32c5` and `esp32`; a WROOM runs a world, docks, and its tape replays with a matching CRC (`tape_dump.py` + `tape_report.mjs`). Bonus: the same build serves the base app too (2.8).
- [ ] **2.3 BUILD: `espciv flash`, one command for any board**
  - Finds the board's port and chip (`esptool` chip detect), builds that target into its own `build_<chip>/` (so switching chips never needs a clean), and flashes it. `--base` flashes the base app instead of an island. `--fresh` erases the world first: use it whenever the rules change (1.10 decision: a rules change starts a fresh world). Wraps the ESP-IDF profile so nobody has to source it by hand.
  - Windows first (that's where the boards are); USB bridge drivers (CP210x, CH340) are the user's one-time install.
- [ ] **2.4 DESIGN: Tape-sync protocol in `schemas.md`**
  - Its own packet tag (`magic = 0x5442`, "TB") so it can never be mistaken for a sea-lane packet ("TC"). Messages: `BASE_HELLO` (base beacon: unix time, and per-board archive cursor), `TAPE_DATA` (a run of raw tape records, ≤ 230 B, with sector seq + offset), `TAPE_ACK` (new cursor), `SNAPSHOT_DATA` (the 3,648 B WorldState in 16 parts, once per sync, so the base knows the world seed and current state).
  - Rules: base frames are never written to the tape as `PACKET` and never reach `ArchipelagoNode`; resends are idempotent; the pocket board only frees tape the base has acknowledged.
  - Home base: an island syncs its tape only with its home base, the first base it completes a sync with (saved in NVS; `espciv flash --fresh` clears it). A friend's island visiting your house meets your islands over the sea lanes, but its tape waits for its own base, so nothing is freed into an archive its owner never sees. Your base ignores islands that aren't its own (or keeps a copy without acking: decide in the protocol).
- [ ] **2.5 BUILD: Check the packet tag before recording a radio frame** (`firmware/main/main.cpp`)
  - Today every received ESP-NOW frame is appended to the tape as `PACKET` before the archipelago checks `magic`/`proto_ver`. Frames from other ESP gear nearby waste tape. Record and queue only `TC` frames, route `TB` frames to the sync handler, drop the rest. No effect on the simulation: non-`TC` frames are already rejected as `rx_invalid`, and old tapes still replay.
- [ ] **2.6 BUILD: Island-side sync sender in the radio task**
  - `sim_task` reads radio frames once per 30 s tick, too slow for a back-and-forth. Handle `TB` frames in `io_radio_task`: on `BASE_HELLO`, stream unsent tape from the base's cursor through the one-in-flight TX FIFO, interleaved with sea-lane beacons, then send the snapshot. Never touch `WorldState`. Expect under 1 s of radio for a day of tape, about a minute for a full 1.5 MB tape.
- [ ] **2.7 BUILD: Clock hand-off on arrival**
  - On `BASE_HELLO` with a valid time, append a `SESSION` record with flag `0x01` (the same as a USB `SET_CLOCK`). Every homecoming then anchors real clock times; together with 1.8 this gives clock stamps for the whole day.
- [ ] **2.8 BUILD: Base station firmware** (new ESP-IDF app, e.g. `firmware_base/`, reusing `components/transport`)
  - Fixed ESP-NOW channel (3.8); `BASE_HELLO` every few seconds; an append-only archive partition per board (`board_id`, world seed, tape records, latest snapshot); the PC clock set over USB (`SET_CLOCK`) and kept by the base between PC visits.
  - Speak the existing USB protocol (`TAPE_CHUNK`, `WORLD_STATE`, telemetry) so the dashboard's "Connect ESP32" works on the base unchanged. The base archives every island that calls it home (the C5 and the home WROOM islands from day one), so the dashboard needs a world/board picker from the start.
- [ ] **2.9 VERIFY: A week without docking**
  - Carry the pocket board, come home, let it sync. Pass if each day reaches the base within a minute of arrival, the archive replays with a matching CRC (`tape_report.mjs`), and the Gazette shows clock times.
- [ ] **2.10 BUILD (optional): Serve the Gazette from the base over home Wi-Fi**
  - The whole dashboard is ~505 KB and fits in the base's flash; the browser does all the work, so a phone can read it with no PC. Joining a router fixes the base's channel to the router's, so set `TINYCIV_ESPNOW_CHANNEL` on every board to match.
  - The router is allowed to change its 2.4 GHz channel ("Auto"); nobody should have to pin it. Smallest firmware that copes: the base follows the router, and a pocket board that has heard the base before (channel saved in NVS) but not for a few hours listens on each channel 1–13 in turn, a minute each, until it hears `BASE_HELLO`, then saves and stays on that channel. A board that has never met a base never hops (keeps 3.8). Nothing else changes.
- [ ] **2.11 DESIGN: Case and display**
  - 3D-printed case for the wall-charger base as an art piece; on a T-Dongle-S3, show the latest headline and last-sync time.

**Phase 2 Gate:** A week of pocket days reaches the base with no USB docking, the archive replays exactly, and the Gazette carries clock times.

---

## Phase 3. Networked Replay Parity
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
- [ ] **3.9 VERIFY: The Phase 3 firmware on real boards**
  - Flash the WROOM island without erasing (its world and tape stay), let it reach an hourly checkpoint, reset it, dock. Pass if `tape_report.mjs` shows every event, every causal link (`aux_ref`) and the WorldState CRC equal across the wake, with the C5 nearby (packets on the tape). The C5 gets the same firmware with its fresh world at the Phase 1 merge.

**Phase 3 Gate:** A two-board scripted day replays bit-exact on the PC, and the C++ and JS sea-lane CRCs match. Met in software 2026-11-28 (3.3), and on real boards for the C5 + WROOM meeting (3.2); 3.4, 3.5 and 3.7 still need a flash and a reboot on hardware (3.9).

---

## Decisions

| Decision | Needed by | Options |
| :--- | :--- | :--- |
| 1.4 Target realm count | Phase 1 | keep ~8–9 · cap at 6–8 · let it float |
| 2.1 Base station hardware | Phase 2 | ESP32-WROOM-32 (on hand) · spare XIAO ESP32-C5 · LilyGO T-Dongle-S3 (screen + SD) |
