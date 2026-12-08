# Tiny Civilizations — Task Plan

Open work only. Finished phases live in `history.md`. Design background and the reasoning behind these tasks: `docs/civilization-interactions-overview.md` (§11–§15).

**Domain isolation still applies** (`AGENTS.md`): never assign two agents to the same write scope at once. Any change to struct layouts, enums or packet fields goes into `schemas.md` first.

**Task ids.** This is the plan of 2026-12-07. Ids cited in code and docs before that date (`tasks.md 1.24`, `2.18`, `3.12`...) are the earlier plan, archived in `history.md` under "tasks.md until 2026-12-07" with their original numbers (`history.md 3.x` citations are the older networked-parity phase). Its finished Phases 0 and 1 are in `history.md` too; on 2026-12-07 the open phases were renumbered from 0 (Explore was Phase 2, flash work 3, reflash 4, case 5).

**Order** (the designer, 2026-12-07): bug fixes that need no flash, then the web UI overhaul, then the designer explores the worlds and gives feedback, then all the work that needs a flash, then reflash and retest. The boards keep their current worlds (flashed 2026-12-02, 1.24 firmware) until Phase 2. Phases 0 (bug fixes without a flash) and 1 (the web UI overhaul) are done and archived in `history.md`.

---

## Phase 0. Explore the Worlds, and Build What Reading Them Needs
**Goal:** The designer lives with the worlds the boards have run so far (flashed 2026-12-02) through the new dashboard, while the two reading layers they asked for are built on the data we already have: an archipelago view and deeper, longer storytelling. Seeing the worlds clearly comes first because it makes the firmware judgements in Phase 1 better (the designer, 2026-12-07). Feedback becomes tasks: those that need no flash go before Phase 1, the rest into Phase 1. Alignment review of 2026-12-07: no carrier view (not wanted); no language model (a grammar instead); the phone stays a later goal (1.3, `docs/reading-the-world-design-notes.md`).

- [ ] **0.1 VERIFY: A week of visits**
  - Check in on the live worlds through the new dashboard (the base with Connect ESP32, or `espciv pull`) as often as comes naturally, for about a week. Say what you notice as you go; it goes into tasks. The verdict at the end is on the new UI: does checking in keep holding you? Runs alongside 0.3 to 0.6; those build on the data already pulled, not on the week.
  - Worth a look (2026-12-07 pull): WROOM `d8ccd604` went quiet from Sat 16:42 (captures per 12 h 33 27 23 16 22 13, then 2 4 5 5; 17 wars, 10 took nothing; 9 realms, largest 8). The C5 tells the clearest story (Myremland 2 to 17 provinces, Halirheim 14 to 3, Highreach changed hands 27 times). `worlds/month-v33.json` for a month (two hegemons drew coalitions, one realm partitioned at a succession).
  - 2026-12-07, with the archipelago view: "I can at least follow all of the empires, and islands now. Names are starting to hold their place in my memory"; still "not totally immersed in the people, rulers, wars" (the gap 0.5 is for).
  - Known from before (old 1.21, 2.13): past the 255th ruler a line stops counting (`dynasty_gen` is a byte), a sim-side limit for Phase 1 if it matters. The 2026-12-01 preview week (`scripts/soak/week_preview.mjs`, private page "Gazette Preview Week") found stock brief openings and repeated cause phrases; Phase 0 of this plan fixed those.
- [ ] **0.2 DECIDE: Target realm count** (was 1.4)
  - Average is 8.7 alive (rebellion caps `<9` / `<8`) against the suggested 5–8. Since 1.18 of the old plan the rules answer this, not a target (no numeric targets). Proposed 2026-12-07: let it float and judge it in 0.1.
- [x] **0.3 DESIGN: An archipelago view**
  - The designer, 2026-12-07: the islands' maps side by side, placed by how they connect, in the same map-led layout; a "one island / archipelago" switch on the same page. What it shows beside the maps is to explore together (questions, mock-up, review, as in the UI overhaul). Data: the base holds every island's tape; the islands touch through expeditions, trade fleets, plague ships, schisms and reunions (today only the Gazette's News from Abroad shows this).
  - Answers, 2026-12-07: every board hears every other, so islands sit at **fixed spots** (board-id order; a triangle for three, a ring later), equal size, the side panel on the right. **Port-to-port lanes** (each ship carries its realm and its home port; the landing spot moves every 8 landings). **One real-time clock** for all maps; an unplugged island shows as running alone over the stretch it later caught up. **All contact summed** into the lanes, details on click at the right moment, plus **two strips**: who held the sea (landings that broke through) and the largest realm anywhere. Side panel: archipelago records, a card per island, a lane's story, and power across islands. **World names** (generated) with the board in small print. Design for three, note growth. Opens on the archipelago. The one-island view gets **port marks** (who lands where, click to the lane).
  - Mock-up built 2026-12-07: `docs/mockup/archipelago/` (start `gazette.bat`, open http://localhost:8000/docs/mockup/archipelago/). Real modules on the three 2026-12-07 pulls. Params: `?at=HOURS`, `?lane=0-2`, `?isle=0&region=44`, `?sea=N`, `?land=N`.
  - Review round 1 (designer, 2026-12-07): lanes crossing the maps are fine ("abstract, it fits the vibe"); both strips stay; the side panel is the right level of detail. Open: Who Holds the Archipelago (three fixed bands of 48); tried against a second version added the same day (each island's largest realm as a share of its 48, `?power=lines`). **Approved by the designer 2026-12-07**, keeping the largest-realm chart (the every-realm bands go): "I'm digging this a lot, it feels better, and I feel I can get invested."
- [ ] **0.4 BUILD: The archipelago view**
  - As approved in 0.3, on the pulled worlds. Tests for what it computes.
  - The switch is one page, not a reload (designer, 2026-12-07: asked that "Open this island" be smoother than the mock-up's): every island's history is built once on load and shared by both views, so switching is instant and keeps the moment, the province and the followed realm; back to the archipelago the same way. On the base, Connect ESP32 fetches every island's tape (today it fetches one at a time on the picker).
  - Found while building the mock-up: a tape records every packet the board overhears, including those addressed to another island (the sim ignores them, `archipelago.js` dst check). News from Abroad (`abroad.js` `buildNewsFromAbroad`) counts packets by sender only, so its fleet / plague-ship counts include overheard ones (C5 from WROOM 2: "66 trade fleets", 32 of them really to C5). Read packets once, with the dst check, for both the Gazette and the archipelago view.
  - Built 2026-12-07: `src/chronicler/sea_lanes.js` (one clock, ships read at the receiving end, lanes and ports, the two strips, each island's largest realm, records, a lane's story), `src/ui/archipelago.js` (the view), `abroad.js` `readPacket` / `packetIsFor` (the dst fix: News from Abroad now says 32), the overview's port marks with "See the lane" and `goTo`, and `dashboard.js`: a base pull's file finds its sibling islands by name (`island-<board>-<seed>.json` from its `base_index`); Connect ESP32 to a base walks it island by island (`islandReady`), then comes back; every history is cached and shared; the switch keeps the moment (an unmoved island goes back to the exact one); opens on the archipelago (`?view=island` to start on one island). A tie on either strip keeps the island or realm already leading, else it's contested (the mock-up let the lower board id win). `tests/sea_lanes.test.js` (7 tests on the three pulls, kept as `scripts/soak/archipelago_*.json` since `worlds/` is ignored; 102/102). Checked in headless Chrome on the three pulls: opens on the archipelago, card to island and back at the same moment, a port's "See the lane", `?view=island`, single worlds (`month-v33`, a browser world) unchanged, no console errors.
  - Waiting on: the designer's look on the pulls, and on the base (Connect ESP32: the walk through the islands is untested on hardware). `docs/mockup/archipelago/` stays until then, then goes.
- [ ] **0.5 DESIGN: Deeper storytelling from a grammar** (replaces the language-model idea, was 2.12)
  - Not a model: an intelligent program with variation. The designer wants depth and length over variety: stories that span days (a feud building, a dynasty's slow decline, setups that pay off), remembering what was told and calling back to it, so leaders become people to get attached to. First home: rework the Gazette with it. Today: a small Tracery-style grammar (`gazette.js` `expandGrammar`).
- [ ] **0.6 BUILD: The new storytelling**
  - As approved in 0.5. Deterministic from seed + tape like everything the PC tells; tests for what it computes.
- [ ] **0.7 DESIGN: Turn the feedback into tasks**
  - Sort what 0.1 turns up: PC-only fixes and presentation (before Phase 1) and rule changes that need a flash (into Phase 1). Rule changes go through the bench first, as in old 1.18.

**Phase 0 Gate:** The designer has lived with the worlds for a week, the archipelago view and the new storytelling are approved, and the feedback is in tasks.

---

## Phase 1. Work That Needs a Flash
**Goal:** Everything that changes the firmware or the rules, gathered so the boards are flashed once (decision 1.10 of the old plan: a rules change starts a fresh world). JS + C++, parity, soaks, all firmware builds.

- [ ] **1.1 BUILD: The peer table after a reboot** (was 1.26; found in the 2026-12-07 pulls)
  - A 0-tick catch-up spends the peer's catch-up flag: a beacon one hour ahead catches up nothing since 1.24, yet sets `catchUpDone`, which only clears for a new peer. An island off for days whose flags are all spent would never catch up. Fix: set the flag only when ticks are caught up.
  - The silence counter (`peer_ticks_since_rx_`) isn't saved with the peer table, so after a reboot the board counts from its last checkpoint and the PC from the last packet: `d8ccd604`'s `REUNION` read 35 ticks on the board, 9,060 in the replay. Fix: save it with the peer table (the true silence on both).
  - Both in JS and C++, C++ parity, a test each; then a reflash (decision 1.10). Hardware side, not code: `d8ccd604` reboots whenever `d8cddd3c` is plugged or unplugged (Fri 08:27, Mon 11:55); check their power.
- [ ] **1.2 DESIGN: Climate from radio traffic** (was 1.19)
  - Seasons were dropped in 1.18 (a clock, and a real-calendar season would last ~11,000 sim years and wouldn't follow a faster tick). The designer wants climate back later as an outside source: droughts and plenty driven by the radio traffic the board lives in, as a shock route an empire can fall by (the season code already leans on a die-temperature delta). Note: with seasons off, the island sits in "Plenty" permanently; a neutral climate is part of this task.
- [ ] **1.3 BUILD: Serve the Gazette from the base over home Wi-Fi (optional)** (was 3.10)
  - The whole dashboard is ~505 KB and fits in the base's flash; the browser does all the work, so a phone can read it with no PC. Joining a router fixes the base's channel to the router's, so set `TINYCIV_ESPNOW_CHANNEL` on every board to match.
  - The router is allowed to change its 2.4 GHz channel ("Auto"); nobody should have to pin it. Smallest firmware that copes: the base follows the router, and a pocket board that has heard the base before (channel saved in NVS) but not for a few hours listens on each channel 1–13 in turn, a minute each, until it hears `BASE_HELLO`, then saves and stays on that channel. A board that has never met a base never hops (keeps `history.md` 3.8). Nothing else changes.
- [ ] **1.4 BUILD: Rule changes from the designer's reading**
  - Whatever 0.4 puts here.

**Phase 1 Gate:** 100-seed soak and archipelago soak pass, C++ parity exact, all firmware builds clean.

---

## Phase 2. Reflash and Retest
**Goal:** Fresh worlds on every board on the Phase 1 firmware, checked on hardware, then a week of real use.

- [ ] **2.1 VERIFY: Fresh worlds on every board**
  - As old 1.23 (`history.md`): before erasing, pull the base and dump each island; flash every island `--fresh`, then the base `--fresh`; a night side by side; pull: every world replays exactly; new hardware tapes for `tests/networked_replay.test.js`.
  - Also: a long unplug and catch-up (as on 2026-12-07), now with every flag spent, to check 1.1; and the WROOMs' power, so plugging one in doesn't reboot the other.
- [ ] **2.2 VERIFY: A week without docking** (was 3.9)
  - Carry the pocket board, come home, let it sync. Pass if each day reaches the base within a minute of arrival, the archive replays with a matching CRC (`tape_report.mjs`), and the Gazette shows clock times.
- [ ] **2.3 DOCS: Merge to main and update the public repo**
  - `phase1-longrun` is ahead of `main` (6 commits on 2026-12-07). Merge once the boards run the new firmware, then update https://github.com/aotillar/MicroRealm as in old 1.25 (`history.md`).
  - The public repo was updated early at the designer's request, 2026-12-07: `phase1-longrun` through 19c2aa6 (the archipelago view), rewritten to the noreply address as in old 1.25, pushed as its `main` (66f6729..411da58, a fast-forward; a clean clone passes 102/102). The local `main` merge still waits for the reflash.

**Phase 2 Gate:** Every board's world replays exactly, and a week of pocket days reaches the base with no USB docking, with clock times in the Gazette.

---

## Phase 3. Case and Display
**Goal:** The physical piece. Hardware and print work; it doesn't depend on the phases above and can run alongside any of them.

- [ ] **3.1 DESIGN: Case and display** (was 3.11)
  - 3D-printed case for the wall-charger base as an art piece; on a T-Dongle-S3, show the latest headline and last-sync time.
  - Brief: `docs/physical-design-and-creative-directions.md` (target printer, materials, multi-color workflow).

---

## Decisions

| Decision | Needed by | Options |
| :--- | :--- | :--- |
| 0.2 Target realm count | Phase 0 | let it float (proposed) · keep ~8–9 · cap at 6–8 |

