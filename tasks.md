# Tiny Civilizations — Task Plan

Open work only. Finished phases live in `history.md`. Design background and the reasoning behind these tasks: `docs/civilization-interactions-overview.md` (§11–§15).

**Domain isolation still applies** (`AGENTS.md`): never assign two agents to the same write scope at once. Any change to struct layouts, enums or packet fields goes into `schemas.md` first.

---

## Phase 1. Pacing and Readability Tuning
**Goal:** Bring the world closer to the design brief: arcs over 12–48 hours, places that last, realms worth following. Measured 2026-11-28 (20 seeds × 20,000 ticks): median war 516 ticks (~4.3 h), longest ~7 h; 8.7 realms alive on average; ~23 landmark captures per day; ~64 rebellions per day; ~458 events per day; all four eras in use.

- [x] **1.1 BALANCE: Stretch wars toward 12–48 hours**
  - Today 60% of wars last 3–6 h and almost none pass 12 h. Two causes:
    - the per-pair peace window opens at `war_boredom_ticks: 480` (4 h)
    - conquest is fast: sieges reduce a garrison in a few rolls, so many wars end with the loser wiped out first. In seed 1047162402, Caelelmere took Khorethhold's capital 5 times in ~1 h.
  - Lengthen the window **and** slow sieges or strengthen defense (garrison regen, fort value, capital defense). Watch the soak invariants (No Eternal Hugbox, story density).
  - Done 2026-11-28 on branch `phase1-pacing` (not on `main`: the board's tape must keep replaying under the old rules until 0.2 passes). Changes, identical in `src/sim/engine.js` and `firmware/components/sim_core/src/engine.cpp`, golden seeds regenerated, C++ parity exact:
    - `war_boredom_ticks` 480 → 1440 (12 h), then a 1-in-48 peace roll per politics pulse (was 1-in-18); war exhaustion grows half as fast (every 16 ticks), and adds half as much unrest
    - `peace_boredom_ticks` 140 → 360, so fewer, longer wars (declarations 31 → 10 a day)
    - sieges: a border province attacks 1 tick in 24 (was 15); a won roll strips 2–10 garrison (was 5–22)
    - defense: +45 at any landmark, +60 at a Grand Citadel (was +12 citadel only); +30 at a capital; a relocated capital's garrison rallies to at least 50
    - Result (20 seeds × 20,000 ticks): median war 4.7 h → 14.6 h, 7% over a day, longest ~54 h; wars ending in a side's extinction 18.5% → 4.1%; captures and sacks 145 → 29 a day. Over 10 seeds, the first 12 h went from 29 capital sacks and 11.5 extinctions to 5.4 and 0.9. 100-seed soak 100/100, multi-board soak 10/10, C5 build clean.
- [x] **1.2 BALANCE: Make landmarks change hands over days, not hours**
  - ~23 `LANDMARK_CHANGED_HANDS` events a day means each of the 4 landmarks flips ~6 times daily. Raise their defense or capture threshold so a citadel's story spans weeks.
  - Done 2026-11-28 (branch `phase1-pacing`, with 1.1): landmark defense bonus (above), and a landmark province only rebels at unrest ≥ 230. Before, ~4.4 changes a day came from sieges and ~2.4 from rebellions. Now 21.5 → 1.2 a day across the 4, so a holder keeps one for ~3 days on average. Weeks would need more; revisit after reading a few Gazettes (1.11).
- [ ] **1.3 BALANCE: Cut rebellion churn**
  - ~64 rebellions and ~6 dynasty extinctions a day still read as noise. Aim for decline you can follow, act by act (playbook rule 05).
  - Progress 2026-11-28 (branch `phase1-pacing`): rising odds 1-in-10 → 1-in-20 per pulse; `recent_uprising_cooldown_ticks` 120 → 240 (the field is a u8, so 255 is the ceiling without a schema change); conquered non-core provinces start at separatism 30 (was 45). Rebellions 62 → 27 a day, extinctions 4.0 → 0.2. Half of all risings come in a province conquered within the day. 1-in-32 only got to 25/day and raised the extinction share, so it was reverted. Still the most common big event; next lever is probably the unrest math for over-extended realms.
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

- [x] **1.9 DECIDE: Event density after the rebalance**
  - Slower conquest means fewer events: ~210 a day (soak median 0.071/tick, lowest seed 0.060 against the 0.05 floor), down from ~460 and under the overview's 430–575 target. Upside: the ring now holds ~9 days, plenty for days without docking. Either accept fewer, bigger events (and lower the target) or add texture events (trade, festivals, border incidents) that don't move the map.
  - Decided 2026-11-28: accept fewer, bigger events (~210/day); the overview's 430–575 target is retired. Texture events stay an idea for later.
- [x] **1.10 DECIDE: What a rules change does to a running world**
  - A tape replays only under the rules it was lived under. After the `phase1-pacing` rules reach the board, the old part of the pocket world's tape (and any `worlds/` file) no longer replays on the PC. Options: start a fresh world when flashing new rules (simplest), or stamp a rules version in the `SESSION` record and keep old engines for replay (`schemas.md` first). Decide before merging the branch, after 0.2.
  - Decided 2026-11-28: a rules change starts a fresh world on every board (`espciv flash --fresh`). No rules version on the tape. Tapes from older rules stay readable as files but don't replay.
- [x] **1.11 VERIFY: Read a 3-day Gazette on the new rules**
  - `npm run world -- --days 3` on the branch, then the dashboard link it prints. Does it read as a few storylines you can follow? This is the Phase 1 gate.
  - Passed 2026-11-28: the designer read a 3-day world (seed 1357758670) and it reads well. The terminal Gazette's "Borders held steady" was a bug (`tasks.md` 2.1), not calm. Merged to `main` the same evening.

**Phase 1 Gate:** 100-seed soak still passes, and a 3-day Gazette run reads as a few followable storylines.

---

## Phase 2. Reading the World
**Goal:** Make the worlds easy to get invested in. Everything is built from seed + tape on the PC, so nothing changes on the boards or the tape: the PC replay is exact, so it can be instrumented to show any mechanic. Build on the current dashboard (its look, top bar, map, faction brain inspector, province info, exports all stay); the designer liked the mock-up's back issues, charts, lead story and its chain of causes, not its styling or map (mock-up: https://claude.ai/artifact/A1CmZmyJJwkhDicfoPqDhz). Never remove information; add layers above it.

- [x] **2.1 BUILD: Map changes in the terminal Gazettes**
  - `scripts/world.mjs` and `tape_report.mjs` never pass a `mapDiff`, so every terminal edition says "Borders held steady". The 3-day pacing world's Day 4 edition really had 6 provinces change hands. Compute the 24 h diff from the replay (owners now vs 2,880 ticks ago).
  - Done 2026-11-28: both keep the owners from 2,880 ticks before the end (the first state at or after it, since a catch-up chunk can step past) and pass `computeMapDiff` (`src/map/voronoi.js`, the dashboard's helper). Seed 1357758670 over 3 days: "6 provinces changed hands: Saltfen (Empire of Solethland -> Dominion of Myrethmark)…".
- [x] **2.2 BUILD: Back issues rebuilt from the tape** (dashboard)
  - One edition per day of the world (and per real day once clock times are known), compiled by replaying seed + tape to that morning, so every past edition exists whether or not the page was open. Replaces the 60-edition browser cache as the source; keep the archive drop-down.
  - Done 2026-11-28: `src/ui/history.js` `buildWorldHistory` replays seed + tape once (`TapeReplay`) and compiles each day's morning paper with its own 24 h window and map diff (3 days in ~0.4 s). The dashboard's archive drop-down lists them under "Back issues, rebuilt from the tape"; built automatically when a `?world=` tape opens, or with Build from Tape. Designer: the old page's style with the new parts works.
- [x] **2.3 BUILD: Charts across the days** (dashboard)
  - Provinces per realm over time (stacked) and every war as a bar on the time axis in both sides' colors, with the selected edition marked.
  - Done 2026-11-28: the Across the Days card under the map: Who Holds the Island (stacked provinces per realm, hourly, map colors) and Wars (both sides' colors, hover for hours and captures), the selected back issue marked on both.
- [x] **2.4 BUILD: The lead story's chain of causes**
  - "How it came to this": follow `aux_ref` back from the lead event and show each step with time, realms, place and cause. In the dashboard and the text Gazette. Expose the lead event from `compileMorningGazette` (today it returns only prose).
  - Done 2026-11-28: `compileMorningGazette` returns `leadChain` (oldest first, named as of each step); shown as How It Came to This under the lead in the dashboard and as --- HOW IT CAME TO THIS --- in the text Gazette.
- [x] **2.5 BUILD: Mechanics probe (instrumented replay)**
  - Record the why during the PC replay, without changing the sim: the faction AI's action scores at each decision (the brain inspector's numbers, per decision), siege rolls and garrison before and after, unrest against its thresholds, war exhaustion, peace and rebellion rolls. A side table keyed by event, so the Gazette and the dashboard can ask "why did this happen?"
  - Done 2026-11-29: `engine.probe` (JS only, null by default) is called at four moments: `onDecision` (all six AI scores, causes, veto mask, softmax temperature, the action drawn), `onSiege` (both powers, both rolls, garrison, walls and every defense bonus), `onRebellion`, `onPeace`. It copies values and never writes state or draws from the PRNG: a probed replay ends bit-identical (test), goldens and C++ parity unchanged, soaks 100/100 and 10/10. `src/chronicler/probe.js` `MechanicsProbe` keeps the records (capped at 60k) and answers `siegeAt`, `siegesOn`, `decisionFor`, `rebellionAt`, `peaceAt`; `siegeWinChance` is the exact roll odds. Attached by the history builder, `tape_report.mjs`, `world.mjs` and the dashboard's own world. Finding for 1.3/balance: AI fortify/festival turns take 5-8 off war exhaustion every 4 ticks while war adds 1 per 16, so exhaustion sits near 0 and wars only end by the 1-in-48 weariness roll; the 160 "exhausted into peace" path is effectively dead (designer's call whether that's wanted).
- [x] **2.6 BUILD: Why cards**
  - Each big event explains itself in plain numbers: "declared war because border fear scored 0.41 against gold greed's 0.33; Myrunford's army was half its size".
  - Done 2026-11-29: `src/chronicler/why.js` `explainEvent`: wars (the war score against the runner-up action, the exact chance from the softmax weights, the loudest reason with traits, hours at peace, both armies; or an ally's call to arms, or the too-long-at-peace guard), captures and sacks (siege power against each defense bonus, the per-assault chance, the roll, how many assaults over how many hours), risings (unrest against the thresholds), peace (exhaustion or hours of weariness), decisive battles (both kinds), ruler deaths. In the Gazette as `whyCards` for the lead and every brief; dashboard Why It Happened, text --- WHY IT HAPPENED ---. Example on seed 1357758670: Galehaven held 48 h and 78 assaults because its walls were at 255 (4% per assault).
- [x] **2.7 BUILD: Odds and stakes, and "Questions to watch"**
  - From the probe: how likely a siege falls this day, how long a war has left at current exhaustion, what a realm loses if its capital falls, which heir is next. Each edition ends with a few open questions for the reader.
  - Done 2026-11-29: `src/chronicler/odds.js` `computeOdds`: provinces under siege (per-assault chance from the last assault's powers, assaults per hour, garrison, about how long until it falls, whether it's a capital or landmark), wars (hours, exhaustion, chance of peace per hour), rulers (age against the hidden lifespan, chance of a succession within the hour), provinces near rising (and what blocks them: a small realm, a recent rising, a landmark garrison). Up to four Questions to Watch close each edition (dashboard and text).
- [ ] **2.8 BUILD: Lineage trees**
  - Dynasties (every ruler, generation, epithet, reign length, cause of death) and realm families (which realm split from, rebelled out of or absorbed which), from the name ledger and the events.
- [ ] **2.9 BUILD: Realm biographies**
  - A page per realm: its story so far, provinces over time, rulers, wars, landmarks, relics, its biggest moments, and the chain of causes behind each.
- [x] **2.10 BUILD: News from abroad**
  - What other islands did to this world, from the `PACKET` records: first contacts, trade fleets, expeditions, culture plagues, reverse-engineered tech, storms, reunions, each named by island (board id). Ready for friends' islands.
  - Done 2026-11-29: `src/chronicler/abroad.js`. Each foreign event names its island by sea-lane slot; the slot -> board id map comes from the replay's node (exact) or the tape (order of first BEACON; a test checks the two agree). Packets are counted by type per island. The Gazette gains `newsFromAbroad` (per-island summary plus dated items: first contact, expeditions with strengths, copied tech, foreign plagues and schisms, storms, reunions), shown in the dashboard and as --- NEWS FROM ABROAD ---. Islands get generated names ("the Isle of Norel") unless `islands.json` names them (`islands.example.json`). Found on the way: after a Genesis catch-up the clock mapper still counts 30 s per tick, so events from before the catch-up are stamped hours too early; the replay knows when catch-up ran, so this is fixable PC-side.
- [ ] **2.11 BUILD: A richer story grammar, fed the mechanics**
  - The current grammar (`expandGrammar`, templates with slots filled from the event) reads stiff because its slots only get vague cause tags. Give templates the probe's facts (garrison sizes, war hours, scores, odds) so wording follows the actual situation.
- [ ] **2.12 DECIDE: A local language model as an optional storyteller**
  - Experiment only, after 2.11: a small model on this PC (RTX 3050, 8 GB) rewrites an edition's facts into prose; facts and back issues stay deterministic, and the model may only rephrase what it's given. Keep it, or not, after reading a few.
- [ ] **2.13 VERIFY: A week of back issues**
  - Read a week of a real world's editions with the new layers. Pass if the designer can follow a few realms' stories and wants to know what happens next.

**Phase 2 Gate:** A week of back issues, with charts, causes, why cards and realm pages, that the designer reads for pleasure.

---

## Phase 3. Base Station (Home Archive)
**Goal:** An always-on ESP32 on a USB wall charger (in a printed case) that collects the pocket board's tape over ESP-NOW whenever it's in range, keeps a long-term archive, hands the board the time, and serves everything to the dashboard over USB. It runs **no world of its own**, so it never feeds the simulation. No more USB docking for the pocket board. Design background: `docs/civilization-interactions-overview.md` §16.

**Two roles, nothing more** (designer, 2026-11-28): every board is either the **base** (one per home, always on, runs no world) or an **island** (runs a world). Firmware never knows which island it is or where the others are. Island #1 is the C5 that travels; any other island (a spare at home, a friend's) may or may not be in range on a given day, and when two islands hear each other they interact over the sea lanes. The same firmware runs on any ESP32 chip, set by build config, never by code edits.

- [x] **3.1 DECIDE: Base station hardware**
  - An Elegoo ESP32-WROOM-32 (on hand, 3 of them; 4 MB flash ≈ 3.5 MB archive ≈ 4–6 months of tape at ~13–20 KB a day; needs 3.2), a spare XIAO ESP32-C5 (same chip and build as the pocket board; 8 MB flash ≈ 6 MB archive ≈ a year), or a LilyGO T-Dongle-S3 (plugs into a wall charger like a thumb drive; screen for the latest headline; SD card for a practically unlimited archive; needs a display driver). With 3.2 any of them is a config change, and the protocol is the same, so a WROOM now and a dongle later is fine.
  - Decided 2026-11-28: an Elegoo ESP32-WROOM-32 (labelled WROOM 1, MAC f4:2d:c9:6c:8f:14). A dongle with a screen can come later; the protocol is the same.
- [x] **3.2 BUILD: One firmware for any ESP32 chip** (`firmware/`)
  - Per-chip settings live in `sdkconfig.defaults.<target>` (flash size, PSRAM, band); code branches only on ESP-IDF capability macros (`SOC_USB_SERIAL_JTAG_SUPPORTED`, `SOC_TEMP_SENSOR_SUPPORTED`, `SOC_WIFI_SUPPORT_5G`), never on board names. The sim core is already chip-free (no floats, no heap).
  - Host link: the USB-Serial-JTAG transport where the chip has one (C3, C5, C6, S3), else UART0 through the board's USB bridge (classic ESP32 like the WROOM, CP2102). Same COBS frames, same dashboard. On a UART0 board the ESP log is switched off so it can't corrupt frames.
  - Environment input the same on every Wi-Fi ESP32 (designer, 2026-11-28: no feature only some chips have). Approved 2026-11-28: replace the die temperature with **radio weather**, a count of the Wi-Fi frames the board overhears on its own ESP-NOW channel (promiscuous mode, management + data frames, a counter in the callback; no scan, no channel change, no extra power since the radio already listens all day). Busy airwaves (town, an office) vs. quiet (home at night, outdoors).
    - Keeps the existing mechanics: a log-scale level per sample, a slow baseline, a delta clamped to ±15; a delta of ≥ +4 tips the next season to Drought, ≤ −4 to Ice. The tape record keeps the 4-byte `TEMP` layout, renamed `ENV` (`schemas.md` first). It's a rules change, so it ships with a fresh world (1.10 decision).
    - Randomness is already chip-free: `NOISE` comes from `esp_fill_random`, the hardware RNG every ESP32 has.
  - Progress 2026-11-28 (on `main`: no world rules change, so the C5's tape still replays, CRC MATCH): host link picks USB-Serial-JTAG or UART0 by `SOC_USB_SERIAL_JTAG_SUPPORTED` (UART at 460800, `HOST_LINK_UART_BAUD`; `tape_dump.py`/`hardware_burnin.py` and the dashboard open at 460800, which native USB ignores); 5 GHz lock by `SOC_WIFI_SUPPORT_5G`; radio weather in `espnow_transport.cpp` (`take_overheard_frames`, re-armed after a Wi-Fi recovery) and `main.cpp` (`update_radio_weather_if_due`: rate per minute so partial windows don't skew it, recorded before applied, boot replay restores the baseline); temperature sensor and `esp_driver_tsens` removed; `TEMP` renamed `ENV` in C++ and `schemas.md` (JS keeps `TEMP` as an alias); `sdkconfig.defaults.esp32` turns off console, logs, bootloader log and panic output. Both builds clean: C5 app 0xE7260 B, ESP32 app 0xB9880 B; ESP32 static DRAM 117 KB of 181 KB. Next: flash a WROOM (human checkpoint), check free heap, `espnow_rx_ok` with the C5 nearby (promiscuous mode must not block ESP-NOW), and a docked tape replay.
  - Hardware, same evening (Elegoo ESP32-WROOM-32, ESP32-D0WD-V3 rev 3.1, 4 MB, CP2102 on COM6 after installing the Silicon Labs CP210x driver): the first flash was silent on USB. A logging build showed the app running fine; with the console off, startup never routes UART0 to GPIO 1/3, so `host_link_install()` now calls `uart_set_pin(U0TXD_GPIO_NUM, U0RXD_GPIO_NUM)`. After that: tape and telemetry download over the CP2102, `chunk_gaps=0`, `min_free_heap` 120,684 B (C5: 88,684 B). Erased (fresh world, 18:49) because the test boots had left several worlds' records on one tape (3.4).
  - 16 min later (19:05): it met the C5 at tick 12 (`FOREIGN_FIRST_CONTACT`, one `PACKET` on the tape) and Genesis catch-up carried the young world to tick 2,072 in minutes, as designed. Heap flat (`min_free_heap` 120,936 B), no resets, `chunk_gaps=0`. Replay of seed + tape: 671 of 672 events, the one missing being the contact itself (positional compare then shows every later event as shifted), and the WorldState differs in only 2 bytes. That was the networked-parity gap, fixed the same evening (`history.md` 3.1–3.9): this tape now replays exactly. No `ENV` sample yet: catch-up skipped the tick-120 sample, the next is at tick 2,160 (~45 min).
  - Pass: `idf.py set-target <chip>` + build is clean for `esp32c5` and `esp32`; a WROOM runs a world, docks, and its tape replays with a matching CRC (`tape_dump.py` + `tape_report.mjs`). Bonus: the same build serves the base app too (3.8).
  - Passed 2026-11-28: both chips build clean from one tree; the WROOM runs a world, docks over its CP2102 and replays exactly (`history.md` 3.9: 651/651 events and causal links, CRC MATCH across a wake). Radio weather samples on hardware are still to be read (first one an hour after boot).
- [x] **3.3 BUILD: `espciv flash`, one command for any board**
  - Finds the board's port and chip (`esptool` chip detect), builds that target into its own `build_<chip>/` (so switching chips never needs a clean), and flashes it. `--base` flashes the base app instead of an island. `--fresh` erases the world first: use it whenever the rules change (1.10 decision: a rules change starts a fresh world). Wraps the ESP-IDF profile so nobody has to source it by hand.
  - Windows first (that's where the boards are); USB bridge drivers (CP210x, CH340) are the user's one-time install.
  - Done 2026-11-28: `espciv.cmd` + `scripts/espciv.py`: `list`, `flash [--port] [--fresh] [--base] [--dry-run]` (chip detect with esptool, `build_<target>/`, then checks the board answers) and `pull` (every island from the base into `worlds/`). Tested on all three chips' roles: WROOM island and base (esp32), C5 island (esp32c5).
- [x] **3.4 DESIGN: Tape-sync protocol in `schemas.md`**
  - Its own packet tag (`magic = 0x5442`, "TB") so it can never be mistaken for a sea-lane packet ("TC"). Messages: `BASE_HELLO` (base beacon: unix time, and per-board archive cursor), `TAPE_DATA` (a run of raw tape records, ≤ 230 B, with sector seq + offset), `TAPE_ACK` (new cursor), `SNAPSHOT_DATA` (the 3,648 B WorldState in 16 parts, once per sync, so the base knows the world seed and current state).
  - Rules: base frames are never written to the tape as `PACKET` and never reach `ArchipelagoNode`; resends are idempotent; the pocket board only frees tape the base has acknowledged.
  - Home base: an island syncs its tape only with its home base, the first base it completes a sync with (saved in NVS; `espciv flash --fresh` clears it). A friend's island visiting your house meets your islands over the sea lanes, but its tape waits for its own base, so nothing is freed into an archive its owner never sees. Your base ignores islands that aren't its own (or keeps a copy without acking: decide in the protocol).
  - Done 2026-11-28: `schemas.md` 3a (`TB` packets: HELLO, OFFER, CURSOR, DATA, SNAP, SNAP_ACK; stop-and-wait, idempotent, position = (sector_seq, offset)) and 3b (base archive). Home base: the first base whose `CURSOR` an island accepts, saved in NVS; other bases are ignored.
- [x] **3.5 BUILD: Check the packet tag before recording a radio frame** (`firmware/main/main.cpp`)
  - Today every received ESP-NOW frame is appended to the tape as `PACKET` before the archipelago checks `magic`/`proto_ver`. Frames from other ESP gear nearby waste tape. Record and queue only `TC` frames, route `TB` frames to the sync handler, drop the rest. No effect on the simulation: non-`TC` frames are already rejected as `rx_invalid`, and old tapes still replay.
  - Done 2026-11-28: `EspNowTransport` sorts by magic in the receive callback: `TC` to the simulation queue, `TB` to a sync queue, anything else dropped (`rx_foreign`).
- [x] **3.6 BUILD: Island-side sync sender in the radio task**
  - `sim_task` reads radio frames once per 30 s tick, too slow for a back-and-forth. Handle `TB` frames in `io_radio_task`: on `BASE_HELLO`, stream unsent tape from the base's cursor through the one-in-flight TX FIFO, interleaved with sea-lane beacons, then send the snapshot. Never touch `WorldState`. Expect under 1 s of radio for a day of tape, about a minute for a full 1.5 MB tape.
  - Done 2026-11-28: `island_sync` in `firmware/main/main.cpp`, polled from `io_radio_task` every 25 ms: OFFER on HELLO (then every 10 min while home), DATA from the base's cursor via `ChronicleTape::read_from(seq, off)`, then the WorldState in 19 `SNAP` parts; resend after 1.5 s, give up after 5. Costs ~6.5 KB RAM.
- [x] **3.7 BUILD: Clock hand-off on arrival**
  - On `BASE_HELLO` with a valid time, append a `SESSION` record with flag `0x01` (the same as a USB `SET_CLOCK`). Every homecoming then anchors real clock times; together with 1.8 this gives clock stamps for the whole day.
  - Done 2026-11-28: on HELLO with a time, a `SESSION` 0x01 record (as USB `SET_CLOCK`), at most every 30 min.
- [x] **3.8 BUILD: Base station firmware** (new ESP-IDF app, e.g. `firmware_base/`, reusing `components/transport`)
  - Fixed ESP-NOW channel (`history.md` 3.8); `BASE_HELLO` every few seconds; an append-only archive partition per board (`board_id`, world seed, tape records, latest snapshot); the PC clock set over USB (`SET_CLOCK`) and kept by the base between PC visits.
  - Speak the existing USB protocol (`TAPE_CHUNK`, `WORLD_STATE`, telemetry) so the dashboard's "Connect ESP32" works on the base unchanged. The base archives every island that calls it home (the C5 and the home WROOM islands from day one), so the dashboard needs a world/board picker from the start.
  - Done 2026-11-28: `firmware_base/` (own partition table: 1.25 MB app, 2.75 MB `archive`; reuses `firmware/components`). HELLO every 2 s, per-board slots (8), snapshot sectors A/B per slot, append-only tape log rebuilt at boot, `BASE_INDEX` frame + `board_index` in `ACK` so `tape_dump.py --board N` and `espciv pull` read it. First over-the-air sync 20:56: the C5 (tick 13) and WROOM 2 (tick 0) archived; both pulled worlds replay with a matching CRC. The clock comes from the PC at each pull and is kept while the base stays powered.
- [ ] **3.9 VERIFY: A week without docking**
  - Carry the pocket board, come home, let it sync. Pass if each day reaches the base within a minute of arrival, the archive replays with a matching CRC (`tape_report.mjs`), and the Gazette shows clock times.
- [ ] **3.10 BUILD (optional): Serve the Gazette from the base over home Wi-Fi**
  - The whole dashboard is ~505 KB and fits in the base's flash; the browser does all the work, so a phone can read it with no PC. Joining a router fixes the base's channel to the router's, so set `TINYCIV_ESPNOW_CHANNEL` on every board to match.
  - The router is allowed to change its 2.4 GHz channel ("Auto"); nobody should have to pin it. Smallest firmware that copes: the base follows the router, and a pocket board that has heard the base before (channel saved in NVS) but not for a few hours listens on each channel 1–13 in turn, a minute each, until it hears `BASE_HELLO`, then saves and stays on that channel. A board that has never met a base never hops (keeps `history.md` 3.8). Nothing else changes.
- [ ] **3.11 DESIGN: Case and display**
  - 3D-printed case for the wall-charger base as an art piece; on a T-Dongle-S3, show the latest headline and last-sync time.

**Phase 3 Gate:** A week of pocket days reaches the base with no USB docking, the archive replays exactly, and the Gazette carries clock times.

---

## Decisions

| Decision | Needed by | Options |
| :--- | :--- | :--- |
| 1.4 Target realm count | Phase 1 | keep ~8–9 · cap at 6–8 · let it float (now 8.3) |
| 2.12 Local language model storyteller | Phase 2 | keep as an option · drop |
| 3.1 Base station hardware | Phase 3 | ESP32-WROOM-32 (on hand) · spare XIAO ESP32-C5 · LilyGO T-Dongle-S3 (screen + SD) |
