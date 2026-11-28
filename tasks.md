# Tiny Civilizations — Task Plan

Open work only. Finished phases live in `history.md`. Design background and the reasoning behind these tasks: `docs/civilization-interactions-overview.md` (§11–§15).

**Domain isolation still applies** (`AGENTS.md`): never assign two agents to the same write scope at once. Any change to struct layouts, enums or packet fields goes into `schemas.md` first.

---

## Phase 0. Hardware Validation of the Pocket Build
**Goal:** Prove the Phase 6 firmware (chronicle tape, exact recovery, Long Night, saved neighbors) on the real XIAO ESP32-C5 before building more on it.

- [ ] **0.1 VERIFY: Flash the pocket build and prove power-cut recovery on hardware**
  - `idf.py -p COM5 flash` from `firmware/`. The partition table changed (new 1.5 MB `chronicle` partition at `0x230000`), and older 332-byte peer tables are ignored on first boot by design.
  - Run a few hours, then pull power mid-hour. Confirm: a `LONG_NIGHT` event on boot; no duplicate events on the tape; no duplicate `FOREIGN_FIRST_CONTACT` with a neighbor; no radio packets sent while the boot replay runs.
  - Dock and download the tape. Confirm the PC clock mapper anchors the last session and the timelapse scrubber plays the day.
- [ ] **0.2 VERIFY: 24-hour hardware burn-in** (was T4.5)
  - `python scripts/soak/hardware_burnin.py --port COM5`. Log `esp_get_minimum_free_heap_size()`, `uxTaskGetStackHighWaterMark()`, watchdog resets and checkpoint recovery across 24 h, with at least one intentional mid-run power cut.
  - Also measure: real tick time on the C5 (sets the catch-up chunk size against the 10 s watchdog) and current draw on the battery bank.
  - Static RAM after the 2026-11-28 fixes: 226 KB of 321 KB HP SRAM used, ~95 KB free for Wi-Fi buffers and task stacks.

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

**Phase 2 Gate:** 100-seed soak still passes, and a 3-day Gazette run reads as a few followable storylines.

---

## Decisions

| Decision | Needed by | Options |
| :--- | :--- | :--- |
| 2.4 Target realm count | Phase 2 | keep ~8–9 · cap at 6–8 · let it float |
