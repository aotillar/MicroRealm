# Tiny Civilizations (ESP32) — Agent Orchestration Guide

## Project Mission
Build **Tiny Civilizations**: an unattended, zero-player "world in your pocket" that runs continuously on an ESP32 (current target: Seeed XIAO ESP32-C5; S3 and C6 supported). It's carried on a USB battery bank, and its history is streamed or downloaded to a desktop PC Chronicler & Cartographer, which renders maps, a daily Morning Gazette and a timelapse of the day.

The simulation is built **PC-first** in a C-mirrored `ArrayBuffer` JS prototype (`src/sim/`), validated by a 100-seed Monte Carlo soak harness, and kept **bit-exact** with the ESP-IDF C++17 port (`firmware/components/sim_core/`).

## Canonical Project Documents
Always consult these before planning or editing code:
- @architecture.md — system architecture, determinism model, hardware/memory budgets, loop, AI, anti-stagnation rules, persistence and pocket mode, narrative pipeline, verification status.
- @schemas.md — exact packed binary layouts (`WorldState` = 3,648 B, `HistEvent` = 16 B, `ArchipelagoPacket` ≤ 250 B, flash/tape formats), enums, wire framing, and the **input recording & replay order** (§5.4).
- @tasks.md — open work only, in the workspace format (`## Phase N. Title`, `- [ ] **N.M TAG: title**`, decisions table). Finished phases move to @history.md.
- @balance.json — tuning constants shared by the JS engine, soak harness and C++ defaults (`balance_defaults.hpp`).
- `docs/civilization-interactions-overview.md` — narrative explainer of how civilizations interact, measured run data, and the design direction (§13–§15).
- `docs/esp32_tiny_civilizations_design_playbook.html` — the original research brief. Historical: don't update it; where it disagrees with the docs above, they win.

## Multi-Agent Orchestration Rules
This workspace is structured for parallel subagent orchestration. To prevent merge conflicts and architectural drift, strictly enforce **domain isolation**:

| Subagent Role | Definition File | Exclusive Write Scope |
| :--- | :--- | :--- |
| **Sim Engineer** | `.agents/agents/sim-engineer.md` | `src/sim/`, `firmware/components/sim_core/`, `balance.json` |
| **Chronicler & UI** | `.agents/agents/chronicler-ui.md` | `src/chronicler/`, `src/map/`, `src/ui/`, `index.html` |
| **Soak & QA** | `.agents/agents/soak-qa.md` | `tests/`, `scripts/soak/` |
| **Firmware Engineer** | `.agents/agents/firmware-engineer.md` | `firmware/main/`, `firmware/components/transport/`, `firmware/partitions.csv`, `firmware/sdkconfig.defaults*` |

Mandatory engineering invariants for all roles: `.agents/rules/sim-invariants.md`.

### Orchestrator Workflow
1. **Plan & Assign:** pick the next unblocked sub-task in @tasks.md (`.ai_state.json` `next_action` names it). Dispatch tasks in parallel only when their write scopes don't overlap.
2. **Contract First:** any change to struct layouts, enums, packet fields, tape records or replay order is made in @schemas.md first and approved before downstream agents change parsers or firmware.
3. **Verify Before Merging:**
   - Simulation changes pass `npm test` AND `npm run soak` (100 seeds × 20,000 ticks) with zero invariant violations. Sea-lane changes also pass `npm run soak:archipelago`.
   - Every rule change lands in **both** JS and C++. `tests/cpp_parity.test.js` must match all 5 golden seeds at tick 10,000. (The one JS-only exception is the observe-only mechanics probe, `engine.probe`: it may watch but must never write state or draw from the PRNG.) Regenerate `scripts/soak/golden_seeds.json` only as part of a deliberate, schema-approved batch.
   - Firmware changes build cleanly for every supported chip (at least `esp32c5` and `esp32`, ESP-IDF v5.5) before any flash. Flash with `espciv flash` (repo root): it detects the chip and builds that target into `firmware/build_<target>/`; `--fresh` erases the world first.
4. **Bookkeeping:** after any change to code or tasks, update `.ai_state.json` and run `python "F:\AI Projects\dashboard\pm.py" check ESPCiv` until it reports `FORMAT OK`.
5. **Human Checkpoints:** pause for human review at the end of each phase in @tasks.md, and always before tuning balance curves or flashing hardware.
