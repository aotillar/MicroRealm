# Tiny Civilizations on ESP32 — System Architecture

## 1. Core Philosophy: Drama Engine + PC Chronicler
- **ESP32 (The Drama Engine):** Purely numerical, authoritative, headless, and blind to prose. Runs a 48-province node graph with 16 factions in integer/fixed-point arithmetic, emits 16-byte binary `HistEvent` records on dramatic milestones, and saves atomic 3,648-byte snapshots to a circular SPI flash partition.
- **Desktop PC (The Chronicler & Cartographer):** Receives binary snapshots and `HistEvent` batches over USB-Serial-JTAG (or a Wi-Fi/USB Gateway), renders organic Voronoi/centroid-dual maps from shared coordinates, runs statistical story sifting, and compiles a daily "Morning Gazette" using deterministic grammars (zero LLM required for v1).
- **Human-Speed Pacing:** Default ambient cadence is **1 tick / 30 seconds** (2,880 ticks/day) so dynasties and wars unfold over 12–48 real hours and 1–3 World Eras occur per week.

---

## 2. Target Hardware & Memory Budgets

| Target Chip | CPU & FPU | RAM Budget | Role |
| :--- | :--- | :--- | :--- |
| **ESP32-S3** (N16R8 / XIAO S3) | Dual-core LX7 @ 240 MHz (FPU) | 512 KB SRAM + optional PSRAM | Primary v1 board & future Archipelago Gateway (Core 0: Sim, Core 1: Radio/USB/UI). |
| **ESP32-C6** (DevKit / XIAO C6) | Single-core RISC-V @ 160 MHz (No FPU) | 512 KB HP SRAM (No PSRAM) | Low-cost expansion island (~$3). Relies on integer-only math. |
| **ESP32-C5** (XIAO C5) | Single-core RISC-V @ 240 MHz (No FPU) | 384 KB SRAM (optional 8 MB PSRAM) | Expansion island / 5 GHz gateway. On non-PSRAM C5, use 16 KB slim event ring; lock ESP-NOW to 2.4 GHz. |

### Hard SRAM & Flash Budgets
- **WorldState:** Exactly **3,648 bytes** (`WorldHeader` 64 B + `Region[48]` 1,536 B + `Faction[16]` 2,048 B). Fits inside a single **4,096-byte SPI flash sector** with 448 bytes spare for checkpoint sequence header + CRC32.
- **Dual-Tier Event Pool (Default 32.0 KB SRAM):**
  - **Rolling Ring Buffer:** 1,920 slots × 16 B = 30.0 KB (stores events with `salience >= 2`; holds ~3.3–4.4 days at ~430–575 events/day).
  - **Permanent Annals:** 128 slots × 16 B = 2.0 KB (retains only landmark `salience >= 12` events permanently even if the rolling ring wraps).
  - *Non-PSRAM C5 Slim Profile:* 960 rolling + 64 Annals = 16.0 KB total.
- **Wi-Fi Stack Headroom:** Always configure ESP-IDF **Memory-Saving Wi-Fi rank** (`WIFI_STATIC_RX_BUFFER_NUM=6`, `DYNAMIC_RX=12`, `DYNAMIC_TX=12`, `RX_BA_WIN=6`) to reclaim ~25.7 KB of internal DRAM.

---

## 3. Spatial Architecture: 48-Node Graph + PC Centroid-Dual Mesh
- **On-MCU Representation:** 48 provinces (`Region[48]`). Adjacency is stored as a single `uint64_t adj_mask` per node for single-cycle neighbor checks and lowest-set-bit iteration (`m &= m - 1`).
- **Terrain & Portals:** Encoded in `biome_flags` (4-bit biome + 4-bit coastal/mountain/river/portal flags). Mountains grant high defense and low cultural diffusion; rivers boost trade; coastal portal nodes hold `portal_peer_idx` for ESP-NOW sea lanes.
- **Seeded Island Generation:** Generate 48 jittered blue-noise / Poisson-disc `(coord_x, coord_y)` points in a 1000×1000 space from `world_seed`, treating outer boundary points as ocean so each board is a self-contained island continent.
- **On-PC Cartography:** Reconstruct Delaunay triangulation from the shared `(coord_x, coord_y)` coordinates and connect triangle **centroids** (barycentric dual) rather than raw Voronoi circumcenters (prevents zero-length edges and guarantees every polygon contains its seed). Trace drainage-tree rivers along dual edges and dissolve internal borders between provinces sharing the same `owner_id`.

---

## 4. Staggered Simulation Loop
All simulation math uses **pure integer and fixed-point arithmetic (Q8.8 / Q16.16)** with **saturating helpers** (`sat_add_u16`, `sat_sub_u16`) and a deterministic **Xoshiro128++** PRNG (seeded once at genesis from `esp_fill_random()` after `esp_wifi_start()`).

1. **Every Tick (Local Economy, War & Health — <0.2 ms):**
   - Province yields, population growth, percentage-based upkeep sinks (army, forts, monuments), resource depletion rolls.
   - Active war border sieges (incorporating terrain defense, tech delta, decadence penalty, home-turf buff, and guerrilla attrition).
   - Epidemic diffusion across `adj_mask`.
   - Drain incoming ESP-NOW portal queue.
2. **Every 4 Ticks (Faction Fuzzy AI Decision Pulse — <0.3 ms):**
   - Score 6 macro actions: `WAR_RAID`, `FORTIFY_ISOLATE`, `TRADE_DIPLO`, `EXPAND_SETTLE`, `SUBVERT_SPY`, `FESTIVAL_REFORM`.
   - Sample via integer **Boltzmann Softmax** (`T = 15–30`, modulated by ruler rationality and crisis stress) using a 256-byte ROM `exp(-d/T)` lookup table.
   - Apply action, update 12-byte **EWMA Bandit Bias**, and log salient `HistEvent` stamped with 4-bit `cause_tag`.
3. **Every 12 Ticks (Internal Politics, Culture & Anti-Stagnation):**
   - Governing cap overextension (`4 + stewardship/2`), separatism/unrest rebellions, and "Recent Uprising" cooldowns.
   - Ruler aging and logistic mortality curve -> **Confederate Partition** on oversized realms (`>6` regions + low legitimacy).
   - 4-byte **Axelrod cultural diffusion** (homophily + tuned mutation + mountain friction).
   - Decay grudges, aggressive expansion (AE), and truce timers; update **Hegemon 3-Lives Coalition** and **War/Peace Boredom** clocks.
   - Run **Phoenix Spawner** if `active_factions < 3` (respecting 25-tick razed resettlement lockout).
4. **Every 120 Ticks (1 Real Hour — Persistence, Era & Flush):**
   - Recompute dynamic World Era (*Age of Legends, Golden Age, Age of Ash, Twilight*) and rotate `global_season` every ~400 ticks.
   - Write one atomic 3,648-byte `WorldState` checkpoint to the next 4 KB sector in the 256 KB circular flash partition.
   - Flush pending `HistEvent` batches to PC over COBS/CRC-16 USB-Serial-JTAG (or ESP-NOW Gateway).

---

## 5. Fuzzy AI Engine (128 Bytes / Faction)
- **Personality-Weighted Utility AI:** 8 `int8_t` CK3-style traits (`boldness, greed, honor, zeal, paranoia, curiosity, rationality, mercy`).
- **Quantized Considerations + Veto Masks:** Score 4–6 quantized state brackets (low/med/high) via clamped weighted sums (avoiding multiplicative IAUS decay), apply hard binary vetoes (e.g., active truce, zero manpower), and apply action-duration inertia/cooldowns.
- **Non-Stationary Bandit Memory (12 B):** `int16_t bandit_bias[6]` tracks EWMA payoff for recent strategic actions ("emboldened by recent plunder" vs. "chastened by failed siege").
- **4-Bit Causal Bookkeeping:** Track the single highest-contributing consideration (`argmax`) during scoring and pack it into `HistEvent.salience_cause` (upper 4 bits) so the Chronicler always knows *why* an event happened.

---

## 6. Anti-Stagnation Homeostatic Cycle
Ten lightweight tropes operate as a coupled loop to prevent Monolithic Snowball, Alliance Hugbox, and Extinction Spiral:
1. **Governing Cap & Overextension:** Excess regions drain loyalty and tax efficiency; non-core separatism ticks down slowly.
2. **Hegemon "3 Lives" Coalition:** Factions holding ≥35–40% of regions (or >50 AE) trigger neighbor coalitions; 3 coalition wars force imperial fatigue/fracture.
3. **Confederate Partition:** Monarch death in large low-legitimacy realms splits non-core clusters into rival sibling dynasties.
4. **Imperial Decadence (0–255):** Prolonged dominance erodes up to -66% economy and -25% combat power.
5. **War & Peace Boredom Clocks:** Static frontlines force white peace; shared borders scale friction and decay idle alliances.
6. **Dark -> Heroic Age Rubber-Banding:** Golden Age thresholds scale with size and prior Golden Ages; falling into a Dark Age sheds borders, while recovery grants a Heroic Age buff.
7. **Global Bizarre Seasons:** 200–400 tick global epochs (*Plenty, Sun/Drought, Ash/Plague, Ice, Zeal*) invert biome advantages.
8. **Axelrod Cultural Drift:** Moderate homophily + mutation + mountain isolation prevents monoculture and anomie.
9. **Resource Depletion & Sinks:** High-yield veins deplete and boom elsewhere; proportional upkeep prevents 65535 "mudflation."
10. **Phoenix Spawner:** Seeds new frontier tribes if active factions drop below 3.

---

## 7. Narrative Pipeline & PC Chronicler
1. **MCU Milestone Gate:** Emit `HistEvent` only on discrete state transitions (war start, decisive battle >30% wiped, province flip, capital sack, revolt/schism, coronation/death, plague peak, era shift, foreign contact).
2. **Statistical Story Sifting ("Select the Unexpected"):** Scan the last 24h archive for microstory patterns (*Betrayal, Vengeance, Pyrrhic Victory, Giant-Slayer*) and rank by inverse archive frequency so the most surprising arc becomes the front-page headline.
3. **Backward Chaining & Grammars:** Follow `aux_ref` causal links backward to connect climax to trigger; expand prose via Tracery / domain replacement grammars with A-plot/B-plot rotation and template cooldowns.
4. **Daily Artifact ("The Morning Gazette"):** Front-page headline, 3 regional briefs, 24-hour Map Diff, named relic/landmark tracking, and power-ranking sparklines.

---

## 8. Persistence, Transport & Multi-Board ESP-NOW Archipelago
- **Power-Loss-Safe Flash Ring (No NVS for State):** 256 KB raw data partition (64 × 4 KB sectors). Hourly erase-then-write around the ring (`0.375` erases/sector/day = **73–730 years** flash endurance). Boot scans all 64 headers and loads the highest valid sequence + CRC32.
- **PC Transport:** Native `USB_SERIAL_JTAG` framed with **COBS + CRC-16-CCITT** (disable automatic light-sleep so USB never drops). Optional **Heatshrink LZSS** (`N=8, M=4`, 528 B encoder RAM) if burst speeds are ever enabled.
- **ESP-NOW Archipelago (≤250 B v1.0 Cap):**
  - Auto-pairing via 2.4 GHz channel 1–13 `BEACON` sweep; lock C5 to `WIFI_BAND_MODE_2G_ONLY`.
  - **Reliability Defenses:** Copy RX in `esp_now_recv_cb_t` directly to FreeRTOS queue; route all TX through a **one-in-flight TX FIFO** with a **2-second dead-man timer**; isolate blocking Wi-Fi tasks; on persistent `ESP_ERR_ESPNOW_NO_MEM`, execute full `esp_now_deinit -> esp_wifi_stop -> esp_wifi_deinit -> 100ms -> re-init`.
  - **Asymmetric New-Board Scaling:**
    1. *Genesis Catch-Up:* New board detects elder's `src_world_age_hr` and fast-forwards headless at full CPU speed (~1.3–8.6 s for 3 days) before opening ports.
    2. *Trans-Oceanic Attrition & Beachhead Caps:* Overseas expeditions bleed supply and cap regiment size.
    3. *Battle-Debris Reverse-Engineering:* Trading or losing skirmishes grants quadratic tech catch-up (`Δtech²`).
    4. *Home-Turf & Guerrilla Attrition:* +10% defense/+25% speed on home turf; non-core invaders bleed attrition in forests/mountains.
    5. *The Elder Shock:* Returning ships carry novel `pathogen_strain` and exotic cultural memes back to decadent elder megacities.

---

## 9. Prototyping & Verification Strategy
- **Path A (C-Mirrored HTML5/JS):** Allocate `WorldState` inside a single 3,648-byte `ArrayBuffer` accessed via `DataView`/TypedArrays. Use `BroadcastChannel` wrapped in a `VirtualEspNow` shim (250 B cap, 3% packet loss, 50–300 ms latency) to live-test multi-board contact across browser tabs. Mount **Tweakpane** sliders beside live sparklines. Reuse the exact UI for hardware by swapping `LocalSimDriver` for `WebSerialDriver`.
- **Monte Carlo Soak Harness:** 100 random seeds × 20,000 ticks must pass all 5 invariants:
  1. No Extinction (`active_factions >= 3` for >95% of ticks, never 0).
  2. No Permanent Megastate (no faction >75% regions for >500 consecutive ticks).
  3. No Eternal Hugbox (no >300 consecutive ticks of global peace).
  4. No Saturation/Flatline (no `uint16_t` pop/treasury pegged at 65535 or globally 0).
  5. Healthy Story Density (`0.05` to `0.50` `HistEvent`s per tick).
