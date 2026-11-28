# Tiny Civilizations (ESP32) — Agent Orchestration Guide

## Project Mission
Build **Tiny Civilizations**, an unattended, zero-player desktop art simulation that runs continuously on ESP32 microcontrollers (ESP32-S3, C6, or C5) and streams compact binary history to a desktop PC Chronicler & Cartographer.

We build **PC-first** using a C-mirrored `ArrayBuffer` HTML5/JS prototype (validated by a 100-seed Monte Carlo soak harness) before porting the pure integer simulation core bit-for-bit to ESP-IDF C++.

## Canonical Project Documents
Always consult these authoritative specs before planning or editing code:
- @architecture.md — System architecture, hardware budgets, AI design, anti-stagnation cycle, narrative pipeline, and ESP-NOW archipelago protocol.
- @schemas.md — Exact packed binary layouts (`WorldState` = 3,648 B, `HistEvent` = 16 B, `ArchipelagoPacket` = 250 B), JS `DataView` offsets, enums, and wire framing.
- @tasks.md — Phased orchestration checklist with parallel workstreams, file ownership, and verification gates.
- @balance.json — Externalized simulation tuning constants shared by the JS prototype, soak harness, and C++ header generator.

## Multi-Agent Orchestration Rules
This workspace is structured for parallel subagent orchestration. To prevent merge conflicts and architectural drift, strictly enforce **domain isolation**:

| Subagent Role | Definition File | Exclusive Write Scope |
| :--- | :--- | :--- |
| **Sim Engineer** | `.agents/agents/sim-engineer.md` | `src/sim/`, `firmware/components/sim_core/`, `balance.json` |
| **Chronicler & UI** | `.agents/agents/chronicler-ui.md` | `src/chronicler/`, `src/map/`, `src/ui/`, `index.html` |
| **Soak & QA** | `.agents/agents/soak-qa.md` | `tests/`, `scripts/soak/` |
| **Firmware Engineer** | `.agents/agents/firmware-engineer.md` | `firmware/main/`, `firmware/components/transport/`, `firmware/partitions.csv`, `firmware/sdkconfig.defaults` |

### Orchestrator Workflow
1. **Plan & Assign:** Pick the next unblocked milestone in `@tasks.md`. Dispatch independent tasks in parallel only when their Exclusive Write Scopes do not overlap.
2. **Contract First:** Any change to struct layouts, enums, or packet fields MUST be updated in `@schemas.md` first and approved before downstream agents modify parsers or firmware.
3. **Verify Before Merging:**
   - Every simulation logic change must pass unit tests AND the Monte Carlo Soak Harness (`100 seeds × 20,000 ticks`) with zero invariant violations.
   - Every C++ port milestone must pass bit-exact CRC32 parity against the JS reference engine on the 3 Golden Replay Seeds after 10,000 ticks.
4. **Human Checkpoints:** Pause for human review at the end of each Phase in `@tasks.md` (especially before tuning balance curves or flashing hardware).
