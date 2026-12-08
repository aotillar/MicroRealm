# Tiny Civilizations on ESP32 — System Architecture

*Current as of commit `bb86640` (2026-11-28): Phases 0–6 done (see `history.md`), open work in `tasks.md`. Binary layouts are defined in `schemas.md`. Tuning values live in `balance.json`, and the numbers quoted here are their current values. The original research brief is `docs/esp32_tiny_civilizations_design_playbook.html` (historical, not updated). A narrative explainer and design review is `docs/civilization-interactions-overview.md`.*

## 1. Core Philosophy: Drama Engine + PC Chronicler
- **ESP32 (the Drama Engine):** purely numerical, authoritative, headless and blind to prose. It runs a 48-province island with up to 16 faction slots (6–8 founding realms, typically ~9 alive) in integer/fixed-point arithmetic. It emits 16-byte `HistEvent` records on dramatic milestones, saves an atomic 3,648-byte snapshot every hour, and records every outside input on an append-only **chronicle tape** in flash.
- **Desktop PC (the Chronicler & Cartographer):** receives snapshots, events and the tape over USB-Serial-JTAG. It renders Voronoi/centroid-dual maps, sifts stories statistically, and compiles the **Morning Gazette** from deterministic grammars (no LLM). It can rebuild any day as a tick-by-tick **timelapse** from seed + tape.
- **The world in your pocket:** the intended use is a board carried all day on a USB battery bank and checked in on later. See §8 and the overview doc §14.
- **Human-speed pacing:** 1 tick / 30 s (2,880 ticks/day). The design target is arcs over 12–48 real hours. Wars now run a median ~15 h, up to ~2 days (`tasks.md` 1.1).

## 2. Determinism Model
- **The core is a pure function:** `state(t+1) = step(state(t), inputs(t))`. Integer math only, one Xoshiro128++ dice stream, fixed iteration order (regions 0→47, factions 0→15). The PRNG state is part of `WorldState`. The JS (`src/sim/`) and C++ (`firmware/components/sim_core/`) engines are bit-exact, checked by `tests/cpp_parity.test.js` against 5 golden seeds at tick 10,000.
- **Uniqueness comes from recorded inputs, not hidden randomness:**
  - the genesis seed (`esp_fill_random()` on first boot)
  - live RF noise stirred into the PRNG every 12 ticks (`CONFIG_TINYCIV_LIVE_RF_ENTROPY`, on by default)
  - received sea-lane packets
  - hourly radio weather: how busy the Wi-Fi traffic on the board's channel is against its own average (`ENV`, every Wi-Fi ESP32 alike; was die temperature before `tasks.md` 3.2)

  Each input is appended to the tape *before* it is applied (`schemas.md` §5.4). Two boards never share a history, yet any history replays exactly from seed + tape.
- **The clock only paces.** `sim_task` steps when `tick_ms` has elapsed. Changing speed doesn't change a solo board's history.

## 3. Target Hardware & Memory Budgets

| Target | CPU & FPU | RAM | Role |
| :--- | :--- | :--- | :--- |
| **ESP32-C5** (Seeed XIAO) | single-core RISC-V @ 240 MHz, no FPU | 384 KB SRAM (321 KB HP SRAM usable) | **Current build target** (`sdkconfig.defaults.esp32c5`, 8 MB flash). Locks ESP-NOW to 2.4 GHz. |
| **ESP32-C6** (XIAO / DevKit) | single-core RISC-V @ 160 MHz, no FPU | 512 KB, no PSRAM | Low-cost neighbor island. 4 MB flash: the partition table fits. |
| **ESP32-S3** | dual-core LX7 @ 240 MHz, FPU | 512 KB + optional PSRAM | Supported. Sim on Core 0, radio/USB on Core 1. |

### Measured budgets (C5 build, `idf.py size`)
- **Static HP SRAM:** 226 KB of 321 KB used, ~95 KB free for Wi-Fi buffers and task stacks. Largest objects: `SimEngine` 37 KB (incl. the 32 KB event pool), `ArchipelagoNode` 17.5 KB (16 KB packet inbox), USB transport 8.8 KB.
- **App image:** ~0.93 MB in a 1.9 MB app partition.
- **WorldState:** exactly 3,648 B (`WorldHeader` 64 + `Region[48]` 1,536 + `Faction[16]` 2,048). Fits one 4 KB flash sector with 432 B spare, which now holds the 340 B `PersistedPeerTable`.
- **Event pool (32 KB SRAM):**
  - rolling ring: 1,920 × 16 B, `salience ≥ 2`; at ~210 events/day it holds ~9 days
  - permanent Annals: 128 × 16 B, `salience ≥ 12`
  - slim profile (`TINYCIV_SLIM_EVENTS`): 960 + 64 = 16 KB
- **Flash partitions:**
  - `sim_ring`: 256 KB = 64 × 4 KB snapshot sectors at `0x1F0000`
  - `chronicle`: 1.5 MB = 384 sectors at `0x230000`; ~14 KB/day for a solo board, so ~3 months between docks
- **Wi-Fi:** Memory-Saving rank (`STATIC_RX=6`, `DYNAMIC_RX=12`, `DYNAMIC_TX=12`, `RX_BA_WIN=6`).

## 4. Spatial Architecture: 48-Node Graph + PC Centroid-Dual Mesh
- **On the MCU:** 48 provinces, adjacency as one `uint64_t adj_mask` per node (lowest-set-bit iteration).
- **Terrain & portals:** `biome_flags` = 4-bit biome + coast/mountain/river/portal flags. Mountains defend and slow culture; rivers and coasts raise prosperity; portal provinces carry ESP-NOW sea lanes.
- **Landmarks:** up to 4 lasting places in `WorldHeader.landmarks[4]` (Grand Citadel, Sacred Sanctuary, Ruined Capital, Trade Emporium). Each tracks its founder and an hourly holder streak.
- **Seeded island generation:** 48 Poisson-disc points in a 1000×1000 space from `world_seed`.
- **On the PC:** Delaunay triangulation, then a centroid dual, drainage rivers, and borders dissolved between same-owner provinces.

## 5. Staggered Simulation Loop
All math is integer / fixed-point with saturating helpers.

0. **Before each tick (firmware `sim_task`):** drain received packets into the sea-lane inbox, stir RF noise (every 12 ticks), sample radio weather (hourly). Each is recorded on the tape first (`schemas.md` §5.4). A pending Genesis catch-up runs in 50-tick chunks instead of a regular tick, so the 10 s watchdog is never held.
1. **Every tick:**
   - province yields, growth, proportional upkeep, depletion
   - border sieges: each held province has a 1-in-24 roll to attack an adjacent enemy province (one assault per realm per tick); each side adds 0–54 to its power; a won assault strips 2–10 garrison and 3 walls; fortify turns build walls only up to 120 (`tasks.md` 1.14: uncapped, every province reached 255 by day 3 and the map froze); a lost province adds 16 to the loser's war exhaustion; a realm taking back its own home province is salience 7, not a headline; an assault won by 56+ (the full 10-garrison blow) against a garrison of 35+ is a decisive battle 1 time in 4, and a repulse costing the attacker 70+ is one 1 time in 24 (`tasks.md` 1.17); terrain, tech gap, decadence, home turf, +45 at a landmark (+60 Grand Citadel), +30 at a capital and guerrilla attrition apply
   - plague spread
   - season clock; with a radio-weather delta ≥ +4 / ≤ −4 (4× busier / quieter airwaves than usual) the next season jumps to Drought / Ice
   - sea-lane `on_tick()`: drains the inbox at the end of the step, then sends beacons and missions
   - familiarity per peer (`tasks.md` 1.13): each visit adds 32 (0–255), −1 per 8 ticks; a visit lands at 256 − 7/8·familiarity of 256 (unrest, plague, expedition damage). A schism needs the faith to actually change, and from a familiar island (strength < 128) it's a salience-7 note, not news. After 8 landings a peer's ships move to the next free stretch of coast. Each peer gets expeditions and trade fleets in turn (`tasks.md` 1.15; one shared toggle used to lock each neighbour to one kind). All three persist in the peer table (`schemas.md` 5.2).
2. **Every 4 ticks:** each faction scores 6 macro actions (`WAR_RAID`, `FORTIFY_ISOLATE`, `TRADE_DIPLO`, `EXPAND_SETTLE`, `SUBVERT_SPY`, `FESTIVAL_REFORM`), samples one via integer Boltzmann softmax (T = 15–30), updates its EWMA bandit memory (rewards centered on 50), and logs a `HistEvent` with a 4-bit cause tag.
3. **Every 12 ticks (politics):**
   - governing cap and overextension
   - separatism and rebellions
   - ruler aging, death and Confederate Partition
   - Axelrod cultural drift and schisms
   - grudge/AE/truce decay; per-pair war peace checks
   - the global-peace (hugbox) guard
   - Hegemon coalitions, Dark/Heroic/Golden ages
   - Phoenix spawner; landmark passive effects
4. **Every 120 ticks (1 h):** world age +1 h; landmark holder streaks and organic landmark founding; world era re-judged; checkpoint written to the next `sim_ring` sector with the peer table and sea-lane schedule.

## 6. Fuzzy AI Engine (128 Bytes / Faction)
- **Personality-weighted utility AI:** 8 `int8_t` traits (boldness, greed, honor, zeal, paranoia, curiosity, rationality, mercy). Two traits drift ±15 at each succession.
- **Considerations + vetoes:** clamped weighted sums per action; hard vetoes (no neighbor, no manpower, broke, active truce); per-action cooldowns.
- **Bandit memory:** `int16_t bandit_bias[6]`, Q8.8 EWMA of recent payoff.
- **Causal bookkeeping:** the highest-contributing consideration becomes the event's 4-bit cause tag. Aggressor war causes are spread across zeal, border fear, greed, boredom, grudge, recent wins and hegemon threat.
- **Defensive alliances:** when a faction is attacked, up to 2 of its allies that **border the attacker** join the war. Allies skip the call if they're exhausted (≥ 90), short of troops (< 180 manpower), or tied to the attacker.

## 7. Anti-Stagnation Homeostatic Cycle

| Mechanic | Current rule (`balance.json` / engine) |
| :--- | :--- |
| Governing cap & overextension | cap = `8` + rationality bonus (0–5); excess provinces add decadence and drain legitimacy; non-core provinces build separatism |
| Realm count | 6–8 founding realms. Rebellions only found a new realm while < 8 are alive, or resurrect a dead core nation while < 9; otherwise the province is razed (25-tick lockout) |
| Rebellion trigger | unrest ≥ 145, or unrest ≥ 100 with unrest + separatism ≥ 210 (a landmark province only at unrest ≥ 230); 1-in-20 per pulse; 240-tick uprising cooldown; realms under 3 provinces and capitals never rise |
| Confederate Partition | on a ruler's death with ≥ 10 provinces and legitimacy ≤ 165 (or ≥ 18 provinces), while slots allow |
| Hegemon coalition (3 lives) | ≥ 38% of provinces, or AE > 55 with ≥ 8 provinces; neighbors gang up; 3 coalitions or ≥ 30 provinces fractures the empire |
| War & peace clocks | per-pair war age in `truce_flags` bits 0–5 (hours, 0–63); after `1440` ticks (12 h), 1-in-48 chance of white peace per pulse; exhaustion ≥ 160 forces peace: war adds 1 per 16 ticks and fortify/festival turns only recover it in peace (5 / 8), and each lost province adds 16 (`tasks.md` 1.14), so about two-thirds of wars end exhausted; truce `120` ticks; global peace > 160 ticks forces a war |
| Decadence | up to −66% economy and −25% combat |
| Dark → Heroic / Golden ages | era-score thresholds scale with realm size |
| Global seasons | Plenty → Drought → Ash/Plague → Ice → Zeal every 400 ticks, biased by radio weather |
| World eras | Ash: plague > 220 or wars ≥ alive realms (min 4); Twilight: any decadence or war exhaustion avg ≥ 12; Golden: prosperity ≥ 2,800 and wars ≤ ⅔ of realms; else Legends. All four occur (~40/30/18/13%) |
| Resource depletion & sinks | rich provinces deplete and boom elsewhere; proportional upkeep |
| Phoenix spawner | new tribe if < 3 realms alive |

## 8. Persistence, Transport & the Pocket World
- **Snapshot ring (no NVS):** hourly erase-then-write around 64 sectors. Boot loads the highest valid sequence + CRC32.
- **Chronicle tape:** an append-only circular log of `EVENT`, `NOISE`, `PACKET`, `SESSION` and `ENV` (radio weather) records (`schemas.md` §5.3). Sectors are erased once on opening, then records are appended into erased flash. The PC downloads it (`REQ_TAPE` → `TAPE_CHUNK` frames) and clears it after acknowledging (`CLEAR_TAPE`).
- **Exact power-cut recovery:**
  1. Load the latest snapshot, peer table and sea-lane schedule.
  2. Stream the tape since the snapshot tick in live order with radio TX muted (`schemas.md` §5.4).
  3. Write a `SESSION` marker and a `LONG_NIGHT` event (`WorldHeader.long_night_count`).

  With no neighbor present the world sleeps while powered off. With a neighbor, Genesis catch-up fast-forwards it on reconnect.
- **Real time:** the board has no RTC. The PC sets wall-clock time when you dock (`SET_CLOCK`), stored as a `SESSION` record. The PC's clock mapper anchors the last power session exactly and orders earlier sessions as "wakings."
- **PC transport:** USB-Serial-JTAG with COBS + CRC-16 framing (`schemas.md` §4). Auto light-sleep is disabled.
- **ESP-NOW Archipelago (≤ 250 B):**
  - beacon auto-pairing on one fixed channel (`CONFIG_TINYCIV_ESPNOW_CHANNEL`, default 1; no channel sweep); RX copied to a FreeRTOS queue; one-in-flight TX FIFO with a 2 s dead-man timer; full Wi-Fi teardown on persistent `ESP_ERR_ESPNOW_NO_MEM`
  - **Asymmetric scaling:**
    - Genesis catch-up (chunked)
    - trans-oceanic attrition and a 180-man beachhead cap
    - quadratic tech reverse-engineering
    - home-turf and guerrilla defense
    - Elder Shock pathogen and meme returns
  - **Lore events:** `SEA_LANE_STORM` after 3 missed beacons; `REUNION` when a shrouded neighbor is heard again.

## 9. Narrative Pipeline & PC Chronicler
1. **Milestone gate:** events only on discrete transitions. Salience ≥ 2 goes to the ring; ≥ 12 also goes to the Annals.
2. **Story sifting:** Betrayal, Vengeance, Pyrrhic Victory and Giant-Slayer patterns, ranked by inverse archive frequency.
3. **Grammars:** Tracery-style expansion with backward-chained `aux_ref` causes, A/B-plot rotation and template cooldowns.
4. **Morning Gazette:**
   - headline, continuing storylines, 3 time-stamped regional briefs
   - 24 h map diff, power rankings with mottos and ruler epithets
   - ruler obituaries, world landmarks, relics
   - a Follow Realm spotlight that tracks lineage by `name_seed` across slot reuse
   - names old events as of their tick (`src/chronicler/lineage.js` name ledger), so a reused slot never renames history; epithets come from each reign's own rarest deeds (`tasks.md` 1.5–1.6)
5. **Archive & timelapse:** editions, telemetry and events persist in browser `localStorage` (`src/ui/archive.js`). `src/ui/timelapse.js` rebuilds frames from seed + tape.
6. **Reading the world (`tasks.md` Phase 2), all rebuilt from seed + tape on the PC:** back issues and the Across the Days charts (`src/ui/history.js`); the lead's chain of causes; News from Abroad (`src/chronicler/abroad.js`); why cards and odds with Questions to Watch (`why.js`, `odds.js`) from the **mechanics probe** (`probe.js`); realm families, dynasties and biographies (`lineage_tree.js`, `biography.js`; `npm run realms`).
   - The probe is the one deliberate JS-only part of the engine: `engine.probe` (null unless the PC attaches one) is called at AI decisions, siege assaults, risings and peace, and only copies values; it never writes state or draws from the PRNG. A probed replay is bit-identical (`tests/reading_world.test.js`), so it needs no C++ twin.
7. **The dashboard's page (the UI overhaul of 2026-12-07, `history.md`):** the overview (`src/ui/overview.js`) leads: the map, scrubbable over the world's ages (the Long View's ribbon), a bubble per province, and a right column that shows the world (since your last visit, records, the island chart) or one realm (its numbers at that hour, carried in every history frame as `realmStats`) at the scrubbed moment. Under them, full width: every war, packed onto shared rows (`packWarRows`), and the folded Gazette, that morning's paper. The page builds the history from the tape as soon as a world loads. Everything from before (the browser simulation, the live map, telemetry, sea lanes, Gazette tools, the brain inspector, balance tuning) lives in the folded Workshop at the bottom.
8. **The archipelago view (`tasks.md` Phase 0, 0.4):** every island at one moment. The islands come from a base pull (a tape file lists every island on the base, so its sibling files are found by name) or from the base itself (Connect ESP32 walks it island by island). Each island's history is built once and cached, and shared with the one-island view, so the switch is instant and keeps the moment. `src/chronicler/sea_lanes.js` joins the tapes: one real-time clock from the base's clock anchors (a Genesis catch-up is spread over the time the board was off, when its world "ran alone"), the ships between islands read at the receiving end (only packets addressed to that board: a tape also holds packets overheard for others), port-to-port lanes, who held the sea and the land look by look (a tie keeps the leader), each island's largest realm, records of the sea and a lane's story. `src/ui/archipelago.js` draws it: the maps at fixed spots (board-id order), lanes, two strips, a side panel, the leader chart. The one-island map marks the other islands' ports.
9. **The tree of realms and the saga (`tasks.md` Phase 0, 0.5 approved, 0.6):** the tree (`src/ui/realm_tree.js`) draws every realm as a branch over time, as thick as its provinces hour by hour, budding off its parent at a rebellion (solid stem) or partition (dotted), ending at a fall (✗) with a dashed thread to the realm that carries it on (`long_view.js` `heirOf`), a tick per ruler; founders in birth order, offshoots under them. It sits full width between the map and the Wars chart, which takes the tree's margins (`renderWarsSvg` `padLeft`/`padRight`) so the two share one time axis; the archipelago view stacks one tree per island on its shared clock with one thickness scale. Scrubbing only moves the tree's moment line (`moveTreeMark`); a click on a branch, stem, fall or thread opens that realm (and moves the moment there). The realm panel tells the realm's saga (`src/chronicler/saga.js`, drawn by `src/ui/saga_view.js`): the house's portrait (its strongest traits and the one that drifted heir by heir, its great rival and why, its usual reason for war), then chapters at turning points (a run of reigns going one way, broken after a blow), each saying why the course turned, dates only for its eras and its two greatest wars, and its remarkable rulers in two or three sentences (temperament against the last ruler told, what their mind chose more than the line did, from the probe's decision tally `probe.js` `decisionTally`, their wars and who came for them, how the reign ended); chapters since the last visit are marked, and a chapter's time line shades its stretch on the tree. The Line (rulers by their epithets) is folded under it. Only what the sim holds: no invented people, no kinship the sim doesn't record.

## 10. Verification

| Check | Command | Status (2026-11-28) |
| :--- | :--- | :--- |
| Unit + parity tests (schema, sim, chronicler, transport, archive, pocket, networked replay, C++ parity incl. sea lanes) | `npm test` | 58/58 |
| Monte Carlo soak: 100 seeds × 20,000 ticks, 5 invariants (no extinction, no permanent megastate, no eternal hugbox, no saturation, story density 0.05–0.50/tick) | `npm run soak` | 100/100, median 0.159 events/tick |
| Multi-board contact soak: 72 h elder + fresh board | `npm run soak:archipelago` | 10/10 |
| ESP-IDF build, any chip | `espciv flash --dry-run` (or `idf.py -B build_<target> -DIDF_TARGET=<target> build` in `firmware/`) | clean for `esp32c5` and `esp32` |
| Hardware: power-cut recovery, pocket day, dashboard dock | `scripts/soak/tape_dump.py` + `tape_report.mjs` | passed (`history.md`, hardware validation) |
