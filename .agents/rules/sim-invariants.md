---
trigger: always_on
description: Mandatory embedded, determinism, and reliability invariants for Tiny Civilizations (ESP32 + JS prototype).
---

# Tiny Civilizations — Mandatory Engineering Invariants

1. **Zero Floating Point in Simulation Core:**
   - Never use `float`, `double`, `expf()`, or `cosf()` inside `src/sim/` or `firmware/components/sim_core/`.
   - ESP32-C5 and ESP32-C6 lack a hardware FPU. Use pure integer math, Q8.8/Q16.16 fixed-point, and the 256-byte ROM Boltzmann Softmax LUT.
2. **Bit-Exact Memory & PRNG Parity:**
   - `WorldState` MUST remain exactly **3,648 bytes** (`WorldHeader` 64 B, `Region[48]` 1,536 B, `Faction[16]` 2,048 B).
   - `HistEvent` MUST remain exactly **16 bytes**.
   - Never allocate objects or dynamic arrays inside `step()`. All JS simulation state lives inside a flat `ArrayBuffer` accessed via `DataView`/TypedArrays.
   - Always use `Xoshiro128++` with explicit 32-bit integer ops (`| 0`, `>>> 0`, `Math.imul` in JS) — never `Math.random()`.
3. **Saturating Arithmetic Only:**
   - All `uint16_t` and `uint8_t` counters (population, prosperity, treasury, manpower, unrest, decadence) MUST use saturating add/sub helpers to prevent wrap-around bugs.
4. **Flash Persistence Rules (ESP-IDF):**
   - NEVER store `WorldState`, `HistEvent` logs or tape records in NVS.
   - Snapshots use the 256 KB `sim_ring` partition (64 × 4 KB sectors). Always call `esp_partition_erase_range()` on a sector before writing it, and validate CRC32 on boot.
   - The chronicle tape uses the 1.5 MB `chronicle` partition. Erase each sector once when opening it, then only append records into erased flash. Every record carries a CRC-16.
5. **ESP-NOW Production Hardening:**
   - Lock all packets to **≤250 bytes** (ESP-NOW v1.0 cap).
   - Never run simulation logic inside `esp_now_recv_cb_t` (copy to FreeRTOS queue immediately).
   - Never burst `esp_now_send()` calls — enforce a **one-in-flight TX FIFO** with a 2-second dead-man reset timer.
   - On persistent `ESP_ERR_ESPNOW_NO_MEM`, execute full teardown (`esp_now_deinit -> esp_wifi_stop -> esp_wifi_deinit -> 100 ms -> re-init`).
   - On ESP32-C5, force `WIFI_BAND_MODE_2G_ONLY` when interoperating with S3/C6 fleets.
6. **Hardware RNG Safety:**
   - Only call `esp_fill_random()` after `esp_wifi_start()` (RF entropy active). Never call `bootloader_random_enable()` while Wi-Fi/ADC/I2S is active.
7. **Record Every Input, Replay in Live Order:**
   - Anything that changes the simulation from outside must be appended to the chronicle tape **before** it is applied, stamped with the pre-step tick: RF noise words, received sea-lane packets, temperature deltas, and any future sensor.
   - Any replay (boot recovery or the PC timelapse) applies inputs in the exact live order of `schemas.md` §5.4: packets queued and drained at the end of the next step, pending catch-up chunks before regular steps, `LONG_NIGHT` events re-applied with `apply_long_night()` (idempotent), radio TX muted, events never re-appended.
   - Any state change the firmware makes outside `step()` (like the boot wake) must be recorded on the tape and replayable the same way.
   - A board's history must always be reproducible from `world_seed` + tape. If an input can't be recorded, don't apply it.
