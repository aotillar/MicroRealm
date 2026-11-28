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
  - 2026-11-28 results so far (USB resets, not yet a real power cut): three mid-run recoveries (two at tick 120, one at 925 from checkpoint 840, 85 ticks replayed). All 170 non-Long-Night events on the tape match the JS replay of seed + tape. The WorldState differs in one byte, the Long Night counter (see 1.6). No duplicate input records, and `espnow_tx_ok` was 0 after boot (no radio sends during replay).
  - Real power cuts (reset_reason 1), same day: moving the cable from PC to battery bank (wake at tick 947), then pulling the bank 101 ticks after checkpoint 960 (wake at 1061). Both recovered, no duplicate events or inputs, and all 196 non-Long-Night events still match the JS replay. The timelapse builds 58 frames from the hardware tape and its final map matches the board in 48/48 provinces. The clock mapper anchors the last session. Not testable solo: duplicate `FOREIGN_FIRST_CONTACT` (needs a second board, covered by 1.3).
  - Opening or closing the serial port with default DTR/RTS reset the C5 (reset_reason 11), so every dock was a Long Night. Fixed in `hardware_burnin.py` (and `tape_dump.py`): hold DTR/RTS low. Verified over five opens and closes with no new wake.
- [ ] **0.2 VERIFY: 24-hour hardware burn-in** (was T4.5)
  - `python scripts/soak/hardware_burnin.py --port COM5`. Log `esp_get_minimum_free_heap_size()`, `uxTaskGetStackHighWaterMark()`, watchdog resets and checkpoint recovery across 24 h, with at least one intentional mid-run power cut.
  - Also measure: real tick time on the C5 (sets the catch-up chunk size against the 10 s watchdog) and current draw on the battery bank.
  - Static RAM after the 2026-11-28 fixes: 226 KB of 321 KB HP SRAM used, ~95 KB free for Wi-Fi buffers and task stacks.
  - 2026-11-28 overnight (6.7 h, 01:56 to 08:38, ticks 120 to 923): `min_free_heap` flat at 88,668 B; sim stack HWM ≥ 6,884 B free, IO 7,276 B; no watchdog or panic resets; checkpoints 2 to 8 on schedule; tick period 30.0 s median; 0 ESP-NOW drops. Still needed: a full 24 h run, tick compute time, battery-bank draw.
- [ ] **0.3 VERIFY: Dashboard "Connect ESP32" and disconnect don't reset the board**
  - `WebSerialDriver` (`src/ui/driver.js`) uses Chrome's default line signals. Connect, disconnect, then download the tape and check that no new `LONG_NIGHT` session appeared. If one did, call `port.setSignals({ dataTerminalReady: false, requestToSend: false })` right after `open()` and test again.

**Phase 0 Gate:** 24 h burn-in with flat heap, zero watchdog resets, and a clean power-cut recovery that replays exactly.

---

## Phase 1. Networked Replay Parity
**Goal:** Make "seed + tape replays the day exactly" true for boards with neighbors, not only solo boards. Today the PC timelapse replays `NOISE` and `TEMP` records but skips `PACKET` records.

- [ ] **1.1 BUILD: Mirror the C++ deferred, chunked Genesis catch-up in `src/sim/archipelago.js`**
  - C++ queues catch-up and runs it in 50-tick chunks *after* the current `on_tick()` finishes (beacons and missions go out first). JS runs it immediately inside `_handleBeacon()`. The two orders produce different histories.
- [ ] **1.2 BUILD: Replay `PACKET` records in the PC timelapse** (`src/ui/timelapse.js`)
  - Attach an `ArchipelagoNode` with a muted transport. Queue each packet with `receivePacket()` only, because it's drained inside `onTick()` at the end of the next step, matching `apply_replay_input()` in `firmware/main/main.cpp`. Run pending catch-up chunks before each regular step.
- [ ] **1.3 VERIFY: Extend the C++ parity runner to the sea lanes**
  - Drive `ArchipelagoNode` in both `tests/cpp_parity_runner.cpp` and JS with the same scripted packet tape (beacons, a catch-up, trade fleets, expeditions, a storm and a reunion) and assert matching `WorldState` CRC32s.
- [ ] **1.4 BUILD: Guard tape replay against records from a previous world**
  - A fresh genesis (no valid snapshot) appends a session marker but doesn't clear old tape records, so a later recovery could replay old-world inputs whose ticks overlap the new world. Tag sessions with the world seed and skip foreign records, or clear the tape after the PC acknowledges it.
- [ ] **1.5 BUILD: Never apply an input that wasn't recorded** (`firmware/main/main.cpp`)
  - `sim_task` takes the tape lock with a 20 ms timeout. If that times out (e.g. while the IO task streams `TAPE_CHUNK`s), the packet, noise word or temperature is still applied but not recorded, which breaks replay. On a failed append: drop the packet, skip that noise stir, or keep the previous temperature (`.agents/rules/sim-invariants.md` rule 7).

- [ ] **1.6 BUILD: Replay Long Night wakes during boot recovery and in the PC timelapse**
  - The boot `LONG_NIGHT` bumps `long_night_count` (header reserved[17]) and emits an event, but `apply_replay_input()` skips `SESSION` records. A second reboot before the next checkpoint therefore loses the earlier wake. On hardware, two boots at tick 120 both logged "Long Night #1", and the board reports 2 Long Nights after 3 wakes.
  - Apply `SESSION` flag `0x02` records as inputs in both `firmware/main/main.cpp` and `src/ui/timelapse.js` (count += 1, emit the event, don't re-append), so seed + tape rebuilds the WorldState byte for byte.
- [ ] **1.7 BUILD: Keep causal links across a reboot**
  - `last_faction_event_` isn't checkpointed, so the first events after each boot carry `auxRef = 0` on hardware where the uninterrupted replay links them to earlier events. Gazette "because" chains break at every wake. Rebuild the table from the tape on recovery, or store it with the checkpoint (`schemas.md` first).

**Phase 1 Gate:** A two-board scripted day replays bit-exact on the PC, and the C++ and JS sea-lane CRCs match.

---

## Phase 2. Pacing and Readability Tuning
**Goal:** Bring the world closer to the design brief: arcs over 12–48 hours, places that last, realms worth following. Measured 2026-11-28 (20 seeds × 20,000 ticks): median war 516 ticks (~4.3 h), longest ~7 h; 8.7 realms alive on average; ~23 landmark captures per day; ~64 rebellions per day; ~458 events per day; all four eras in use.

- [ ] **2.1 BALANCE: Stretch wars toward 12–48 hours**
  - Today 60% of wars last 3–6 h and almost none pass 12 h. Two causes:
    - the per-pair peace window opens at `war_boredom_ticks: 480` (4 h)
    - conquest is fast: sieges reduce a garrison in a few rolls, so many wars end with the loser wiped out first. In seed 1047162402, Caelelmere took Khorethhold's capital 5 times in ~1 h.
  - Lengthen the window **and** slow sieges or strengthen defense (garrison regen, fort value, capital defense). Watch the soak invariants (No Eternal Hugbox, story density).
- [ ] **2.2 BALANCE: Make landmarks change hands over days, not hours**
  - ~23 `LANDMARK_CHANGED_HANDS` events a day means each of the 4 landmarks flips ~6 times daily. Raise their defense or capture threshold so a citadel's story spans weeks.
- [ ] **2.3 BALANCE: Cut rebellion churn**
  - ~64 rebellions and ~6 dynasty extinctions a day still read as noise. Aim for decline you can follow, act by act (playbook rule 05).
- [ ] **2.4 DECIDE: Target realm count**
  - Average is 8.7 alive (rebellion caps `<9` / `<8`) against the suggested 5–8. Pick the number the map should read at.
- [ ] **2.5 BUILD: Name realms by lineage, not slot, everywhere in the Gazette** (`src/chronicler/`)
  - Briefs and obituaries resolve names from the slot's *current* occupant. When a realm dies and its slot is reused, old events get the new realm's name. Seed 1047162402: "Hegemony of Ironuncrest fell silent at 15:11" was the slot's previous occupant, and a coalition brief names Thalisreach instead of Rivenengard. Capture `name_seed` / `dynasty_gen` per event at sift time (Follow Realm already tracks lineage this way).
- [ ] **2.6 BUILD: Vary ruler epithets**
  - In seed 1047162402 every ruler in the power rankings is "the Sacker." Weight epithets by each reign's *distinctive* deeds (rarest relative to others), and add more epithet families.
- [ ] **2.7 BUILD: Name rebel and empty-slot actors in the timeline**
  - On the hardware tape, a `LANDMARK_CHANGED_HANDS` at Sunreach (05:26) has an actor whose name resolves to an empty string. Fall back to the lineage name or "rebels".
- [ ] **2.8 BUILD: Keep wall-clock times for sessions before the last dock**
  - `buildClockMapper` only puts clock times on ticks after the latest `SESSION`; earlier ones read "Waking #5 +27m". On the hardware tape most of the night shows as "Waking #2 +5h00m". When a wake lost no ticks (recovered tick = last tape tick), carry the anchor backwards across it; otherwise estimate the gap from a stored uptime or the next `SET_CLOCK`. This is what makes "4:45 pm, the Kingdom of Penguins…" work.

**Phase 2 Gate:** 100-seed soak still passes, and a 3-day Gazette run reads as a few followable storylines.

---

## Decisions

| Decision | Needed by | Options |
| :--- | :--- | :--- |
| 2.4 Target realm count | Phase 2 | keep ~8–9 · cap at 6–8 · let it float |
