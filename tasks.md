# Tiny Civilizations — Task Plan

Open work only. Finished phases live in `history.md`. Design background and the reasoning behind these tasks: `docs/civilization-interactions-overview.md` (§11–§15).

**Domain isolation still applies** (`AGENTS.md`): never assign two agents to the same write scope at once. Any change to struct layouts, enums or packet fields goes into `schemas.md` first.

**Task ids.** This is the plan of 2026-12-07. Ids cited in code and docs before that date (`tasks.md 1.24`, `2.18`, `3.12`...) are the earlier plan, archived in `history.md` under "tasks.md until 2026-12-07" with their original numbers (`history.md 3.x` citations are the older networked-parity phase).

**Order** (the designer, 2026-12-07): bug fixes that need no flash, then the web UI overhaul, then the designer explores the worlds and gives feedback, then all the work that needs a flash, then reflash and retest. The boards keep their current worlds (flashed 2026-12-02, 1.24 firmware) until Phase 4.

---

## Phase 0. Bug Fixes Without a Flash
**Goal:** Fix what reads wrong on the PC while the boards keep running. Gazette, Long View, dashboard and scripts only: no change to `src/sim`, the firmware or the tape, so every pulled world still replays.

- [ ] **0.1 BUILD: The lead says its cause twice**
  - Seen in the 2026-12-01 week preview and again in the C5's lead on 2026-12-07: "Driven by coveted bullion, tolls, and mercantile greed, the reckoning marks ..." and, two sentences later, "Driven by coveted bullion, tolls, and mercantile greed, this turn follows ...". Say a cause once per story.
- [ ] **0.2 BUILD: A map diff that counts more than it lists**
  - The 24 h map diff reads "14 provinces changed hands: Deepmere (...); Frostridge (...); Deepcliff (...)." (C5, 2026-12-07): three names after a count of 14 reads as the whole list. Say it's a sample ("among them") or list them all (`gazette.js` `summaryLine`).
- [ ] **0.3 BUILD: The Long View on an island that caught up**
  - WROOM `d8cddd3c` caught up 74 h at 12:08 on 2026-12-07; its Long View now starts three ages at "12:08 (today)" (The Age of Gildasheim, A Time of Turmoil, The Age of Gildelia), so three days read as one minute. The clock is right to fold the catch-up (2.14 of the old plan); the ages and records should still show that the span was 74 h of the world's life, e.g. by world age or by marking the catch-up on the ribbon.
- [ ] **0.4 BUILD: Two relics with the same name**
  - Seen in `month-v33` (old 1.21): "The Ivory Astrolabe of Winter's End" twice. Names aren't sim state, so skip a name already used on the island, as provinces do (old 2.16).
- [ ] **0.5 BUILD: Dates that say which week**
  - Seen in `month-v33` (old 1.21): dates read "(Tue)" with no week, so a month of them is ambiguous; the boards' worlds are now five days old and will pass a week before Phase 4. Add the date or the world day where a weekday no longer identifies the day.
- [ ] **0.6 BUILD: Briefs that open with stock frames**
  - Seen in the 2026-12-01 week preview (old 2.13): briefs open with the same frames ("Chroniclers log X tied to Y, keeping Z on alert", "Provincial Wire — X: ... drew notice on Day 5"). Vary or drop the frame. Wording only; the overhaul (Phase 1) may restructure briefs, so keep this small.

**Phase 0 Gate:** JS tests pass; the three pulled worlds (`worlds/island-*.json`) replay as before (exactly, except WROOM `d8ccd604`'s one `REUNION` number, 3.1); the fixed lines read right on them.

---

## Phase 1. Web UI Overhaul
**Goal:** A major overhaul of what the dashboard shows and how it shows it (the designer, 2026-12-07: "all of it except the phone"). The look stays: colors, style, the design choices so far. PC only, built from seed + tape. Its own session, with design questions, a mock-up and the designer's review before building.

- [ ] **1.1 DESIGN: What the dashboard shows, and how**
  - Start from `docs/reading-the-world-design-notes.md` (scales of time, three ways of reading a world, watch-only), the Long View (old 2.18) and the current dashboard on the boards' worlds. Ask the designer what each part is for, what they look for first, what they never use, and whether the earlier rule "never remove information, add layers above it" still holds.
  - Output: a proposal and a mock-up the designer reviews, then approves, before 1.2.
- [ ] **1.2 BUILD: The overhaul**
  - As approved in 1.1. Tests for whatever it computes; screenshots of the boards' worlds for review.
- [ ] **1.3 VERIFY: The designer reviews it on the real worlds**
  - Open the three pulled worlds and `month-v33` in the new dashboard.
  - With the base on USB: Connect ESP32 and switch islands with the picker (old 3.12, left over from old 1.23). Each island should load its own map, tape and Gazette, with its last sync as "now".

**Phase 1 Gate:** The designer approves the overhaul on the real worlds.

---

## Phase 2. Explore the Worlds
**Goal:** The designer explores the worlds the boards have lived so far (flashed 2026-12-02; old enough, the designer said 2026-12-07) through the new dashboard and says what holds them, what doesn't, and what the rules produce that they like or don't. Feedback becomes tasks: those that need no flash go in a phase before Phase 3, the rest into Phase 3.

- [ ] **2.1 VERIFY: Read the boards' worlds and a simulated month**
  - The three islands (`espciv pull` for fresh copies) and `worlds/month-v33.json`. Pass if the designer can follow a few realms' stories, sees realms rise and fall for reasons they can see, and wants to know what happens next. Absorbs old 1.21 (read a simulated month) and old 2.13 (a week of back issues).
  - From old 1.21:
    - `worlds/month-v33.json` (random seed, 30 days; two hegemons drew coalitions, one realm partitioned at a succession): start `gazette.bat`, open http://localhost:8000/?world=worlds/month-v33.json. Does it read as realms rising and falling for reasons you can see? This is the gate before any C++ work.
    - Seen while preparing it (telling, Phase 2, not rules): regnal numbers stop at XVI after a month (every ruler reads "XVI"), and dates say "(Tue)" with no week, so a month of them is ambiguous.
    - Regnal numbers fixed 2026-12-02 (for 1.25's screenshots): the number was the generation, capped at XVI. Now a ruler's given name comes from the realm's name seed and generation (`names.js` `givenNameIndex`), so every earlier ruler of the line can be named from the WorldState, and the number counts earlier rulers of the line with the same name (Isolde I, Nadia I, Isolde II); the title follows the name's gender ("King Isolde" is gone). PC only; tapes and firmware untouched. Every ruler's name in existing worlds changes. Past the 255th ruler the line stops counting (`dynasty_gen` is a byte; a busy realm has 100 rulers a month), a sim-side limit for later. Also seen: two relics can share a name ("The Ivory Astrolabe of Winter's End" twice in `month-v33`).
  - From old 2.13:
    - Read a week of a real world's editions with the new layers. Pass if the designer can follow a few realms' stories and wants to know what happens next.
    - Preview 2026-12-01: `scripts/soak/week_preview.mjs` runs three islands side by side for a week on the 1.16 rules and writes every edition as JSON (each replay matches its live world). Published as a private page, "Gazette Preview Week" (claude.ai artifact 5jKXoMWtzoGYFGfDPGBKbt). The real check is still a week from the reflashed boards. Things seen in the preview: the lead repeats its cause phrase ("Driven by coveted bullion ..." twice); briefs open with stock frames ("Chroniclers log X tied to Y, keeping Z on alert").
    - Design conversation 2026-12-01 on why the worlds don't yet hold the designer: `docs/reading-the-world-design-notes.md` (scales of time, three ways of reading a world, watch-only). Read it before designing the next reading layer.
  - Worth a look (2026-12-07 pull): WROOM `d8ccd604` went quiet from Sat 16:42 (captures per 12 h 33 27 23 16 22 13, then 2 4 5 5; 17 wars, 10 took nothing; 9 realms, largest 8). The C5 tells the clearest story (Myremland 2 to 17 provinces, Halirheim 14 to 3, Highreach changed hands 27 times).
- [ ] **2.2 DECIDE: Target realm count** (was 1.4)
  - Average is 8.7 alive (rebellion caps `<9` / `<8`) against the suggested 5–8. Pick the number the map should read at.
  - Since 1.18 of the old plan the rules answer this, not a target (no numeric targets). Proposed 2026-12-07: let it float and judge it in 2.1.
- [ ] **2.3 DECIDE: A local language model as an optional storyteller** (was 2.12)
  - Experiment only, after 2.11: a small model on this PC (RTX 3050, 8 GB) rewrites an edition's facts into prose; facts and back issues stay deterministic, and the model may only rephrase what it's given. Keep it, or not, after reading a few.
- [ ] **2.4 DESIGN: Turn the feedback into tasks**
  - Sort what 2.1 turns up: PC-only fixes and presentation (before Phase 3) and rule changes that need a flash (into Phase 3). Rule changes go through the bench first, as in old 1.18.

**Phase 2 Gate:** The designer has read the worlds and the feedback is in tasks.

---

## Phase 3. Work That Needs a Flash
**Goal:** Everything that changes the firmware or the rules, gathered so the boards are flashed once (decision 1.10 of the old plan: a rules change starts a fresh world). JS + C++, parity, soaks, all firmware builds.

- [ ] **3.1 BUILD: The peer table after a reboot** (was 1.26; found in the 2026-12-07 pulls)
  - A 0-tick catch-up spends the peer's catch-up flag: a beacon one hour ahead catches up nothing since 1.24, yet sets `catchUpDone`, which only clears for a new peer. An island off for days whose flags are all spent would never catch up. Fix: set the flag only when ticks are caught up.
  - The silence counter (`peer_ticks_since_rx_`) isn't saved with the peer table, so after a reboot the board counts from its last checkpoint and the PC from the last packet: `d8ccd604`'s `REUNION` read 35 ticks on the board, 9,060 in the replay. Fix: save it with the peer table (the true silence on both).
  - Both in JS and C++, C++ parity, a test each; then a reflash (decision 1.10). Hardware side, not code: `d8ccd604` reboots whenever `d8cddd3c` is plugged or unplugged (Fri 08:27, Mon 11:55); check their power.
- [ ] **3.2 DESIGN: Climate from radio traffic** (was 1.19)
  - Seasons were dropped in 1.18 (a clock, and a real-calendar season would last ~11,000 sim years and wouldn't follow a faster tick). The designer wants climate back later as an outside source: droughts and plenty driven by the radio traffic the board lives in, as a shock route an empire can fall by (the season code already leans on a die-temperature delta). Note: with seasons off, the island sits in "Plenty" permanently; a neutral climate is part of this task.
- [ ] **3.3 BUILD: Serve the Gazette from the base over home Wi-Fi (optional)** (was 3.10)
  - The whole dashboard is ~505 KB and fits in the base's flash; the browser does all the work, so a phone can read it with no PC. Joining a router fixes the base's channel to the router's, so set `TINYCIV_ESPNOW_CHANNEL` on every board to match.
  - The router is allowed to change its 2.4 GHz channel ("Auto"); nobody should have to pin it. Smallest firmware that copes: the base follows the router, and a pocket board that has heard the base before (channel saved in NVS) but not for a few hours listens on each channel 1–13 in turn, a minute each, until it hears `BASE_HELLO`, then saves and stays on that channel. A board that has never met a base never hops (keeps `history.md` 3.8). Nothing else changes.
- [ ] **3.4 BUILD: Rule changes from the designer's reading**
  - Whatever 2.4 puts here.

**Phase 3 Gate:** 100-seed soak and archipelago soak pass, C++ parity exact, all firmware builds clean.

---

## Phase 4. Reflash and Retest
**Goal:** Fresh worlds on every board on the Phase 3 firmware, checked on hardware, then a week of real use.

- [ ] **4.1 VERIFY: Fresh worlds on every board**
  - As old 1.23 (`history.md`): before erasing, pull the base and dump each island; flash every island `--fresh`, then the base `--fresh`; a night side by side; pull: every world replays exactly; new hardware tapes for `tests/networked_replay.test.js`.
  - Also: a long unplug and catch-up (as on 2026-12-07), now with every flag spent, to check 3.1; and the WROOMs' power, so plugging one in doesn't reboot the other.
- [ ] **4.2 VERIFY: A week without docking** (was 3.9)
  - Carry the pocket board, come home, let it sync. Pass if each day reaches the base within a minute of arrival, the archive replays with a matching CRC (`tape_report.mjs`), and the Gazette shows clock times.
- [ ] **4.3 DOCS: Merge to main and update the public repo**
  - `phase1-longrun` is ahead of `main` (6 commits on 2026-12-07). Merge once the boards run the new firmware, then update https://github.com/aotillar/MicroRealm as in old 1.25 (`history.md`).

**Phase 4 Gate:** Every board's world replays exactly, and a week of pocket days reaches the base with no USB docking, with clock times in the Gazette.

---

## Phase 5. Case and Display
**Goal:** The physical piece. Hardware and print work; it doesn't depend on the phases above and can run alongside any of them.

- [ ] **5.1 DESIGN: Case and display** (was 3.11)
  - 3D-printed case for the wall-charger base as an art piece; on a T-Dongle-S3, show the latest headline and last-sync time.
  - Brief: `docs/physical-design-and-creative-directions.md` (target printer, materials, multi-color workflow).

---

## Decisions

| Decision | Needed by | Options |
| :--- | :--- | :--- |
| 2.2 Target realm count | Phase 2 | let it float (proposed) · keep ~8–9 · cap at 6–8 |
| 2.3 Local language model storyteller | Phase 2 | keep as an option · drop |

