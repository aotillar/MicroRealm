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
   - NEVER store `WorldState` or `HistEvent` logs in NVS.
   - Use the 256 KB raw circular flash partition (64 × 4 KB sectors). Always call `esp_partition_erase_range()` before `esp_partition_write()` and validate CRC32 on boot.
5. **ESP-NOW Production Hardening:**
   - Lock all packets to **≤250 bytes** (ESP-NOW v1.0 cap).
   - Never run simulation logic inside `esp_now_recv_cb_t` (copy to FreeRTOS queue immediately).
   - Never burst `esp_now_send()` calls — enforce a **one-in-flight TX FIFO** with a 2-second dead-man reset timer.
   - On persistent `ESP_ERR_ESPNOW_NO_MEM`, execute full teardown (`esp_now_deinit -> esp_wifi_stop -> esp_wifi_deinit -> 100 ms -> re-init`).
   - On ESP32-C5, force `WIFI_BAND_MODE_2G_ONLY` when interoperating with S3/C6 fleets.
6. **Hardware RNG Safety:**
   - Only call `esp_fill_random()` after `esp_wifi_start()` (RF entropy active). Never call `bootloader_random_enable()` while Wi-Fi/ADC/I2S is active.
