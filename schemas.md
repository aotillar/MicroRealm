# Tiny Civilizations — Binary Schemas & Wire Contracts

All multi-byte integers are **little-endian**. All C/C++ structs use `__attribute__((packed))` and must pass `static_assert(sizeof(...) == EXPECTED_BYTES)` at compile time. JavaScript `DataView` readers/writers MUST use `littleEndian = true`.

---

## 1. WorldState Memory Map (3,648 Bytes Total)

| Section | Offset (Bytes) | Size (Bytes) | Count × Stride |
| :--- | :--- | :--- | :--- |
| `WorldHeader` | `0` | `64` | `1 × 64 B` |
| `Region[48]` | `64` | `1,536` | `48 × 32 B` |
| `Faction[16]` | `1,600` | `2,048` | `16 × 128 B` |
| **Total `WorldState`** | **`0..3647`** | **`3,648`** | Fits in 1× 4,096 B flash sector |

### 1.1 `WorldHeader` (64 Bytes)
```c
typedef struct __attribute__((packed)) {
    uint32_t world_seed;        // 0..3   Genesis seed from esp_fill_random()
    uint32_t tick;              // 4..7   Monotonic simulation tick
    uint32_t board_id;          // 8..11  Lower 32 bits of factory eFuse MAC
    uint32_t prng_state[4];     // 12..27 Xoshiro128++ state
    uint8_t  era_id;            // 28     Current WorldEra enum
    uint8_t  global_season;     // 29     Current GlobalSeason enum (stays 0, Plenty, since tasks.md 1.20; 1.19)
    uint16_t era_ticks;         // 30..31 Ticks spent in current era
    uint16_t season_ticks;      // 32..33 Unused since tasks.md 1.20 (seasons don't rotate): always 0
    uint8_t  storyteller_chaos; // 34     0..255 chaos modulation
    uint8_t  active_factions;   // 35     Cached count of alive factions (0..16)
    uint16_t world_age_hr;      // 36..37 Elapsed real-equivalent hours (for ESP-NOW beacons)
    uint16_t total_annals;      // 38..39 Count of landmark events recorded
    uint32_t crc32;             // 40..43 CRC32 over WorldState (with this field zeroed)
    WorldLandmark landmarks[4]; // 44..59 4 lasting landmarks (4×4 B: region_id, kind, founder_id, holder_streak_hr)
    int8_t   temp_delta_c;      // 60     Signed relative die temperature delta °C (0 = neutral)
    uint8_t  long_night_count;  // 61     Saturating power-cut wake count
    uint8_t  reserved_tail[2];  // 62..63 Zero-filled alignment padding
} WorldHeader;                  // 64 bytes exact

typedef struct __attribute__((packed)) {
    uint8_t  region_id;         // 0..47, 0xFF = empty landmark slot
    uint8_t  kind;              // 0=NONE, 1=GRAND_CITADEL, 2=SACRED_SANCTUARY, 3=RUINED_CAPITAL, 4=TRADE_EMPORIUM
    uint8_t  founder_id;        // Faction slot 0..15
    uint8_t  holder_streak;     // Consecutive hours (120-tick pulses) held by current owner
} WorldLandmark;                // 4 bytes exact
```

### 1.2 `Region` (32 Bytes × 48 = 1,536 Bytes)
```c
typedef struct __attribute__((packed)) {
    uint64_t adj_mask;          // 0..7   Bitmask of neighboring regions (bits 0..47)
    uint16_t population;        // 8..9   Saturating 0..65535
    uint16_t prosperity;        // 10..11 Saturating economic base 0..65535
    int16_t  coord_x;           // 12..13 Shared Voronoi X seed (0..1000)
    int16_t  coord_y;           // 14..15 Shared Voronoi Y seed (0..1000)
    uint8_t  owner_id;          // 16     0..15 faction ID, 0xFF = unowned/ruins
    uint8_t  core_owner_id;     // 17     Ancestral core faction ID (0xFF = none)
    uint8_t  biome_flags;       // 18     Bits 0..3: BiomeType; Bit4:Coast, Bit5:Mtn, Bit6:River, Bit7:Portal
    uint8_t  resource_type;     // 19     Primary resource enum (Grain, Iron, Gold, Timber, Spice, etc.)
    uint8_t  unrest;            // 20     0..255 local revolt pressure
    uint8_t  separatism;        // 21     0..255 non-core autonomy/revolt drag
    uint8_t  fortification;     // 22     0..255 defensive level
    uint8_t  plague_load;       // 23     0..255 active epidemic intensity
    uint8_t  culture[4];        // 24..27 4-axis Axelrod cultural vector
    uint8_t  garrison;          // 28     0..255 standing local defense force
    uint8_t  depletion;         // 29     0..255 resource exhaustion level
    uint8_t  portal_peer_idx;   // 30     0xFF = local/unpaired; 0..19 = ESP-NOW peer slot
    uint8_t  climate_mod;       // 31     Unused since tasks.md 1.20 (no resettlement lockout): always 0
} Region;                       // 32 bytes exact
```

### 1.3 `DiplomacySlot` (4 Bytes) & `Faction` (128 Bytes × 16 = 2,048 Bytes)
```c
typedef struct __attribute__((packed)) {
    int8_t   opinion;           // 0      -128..+127 bilateral relation
    uint8_t  grudge;            // 1      0..255 decaying grievance memory
    uint8_t  ae_threat;         // 2      0..255 perceived aggressive expansion
    uint8_t  truce_flags;       // 3      Bits 0..5: truce ticks/4 when AT_WAR=0, OR bilateral war age in hours (120-tick steps, 0..63) when AT_WAR=1; Bit6:AtWar; Bit7:Allied
} DiplomacySlot;                // 4 bytes exact

typedef struct __attribute__((packed)) {
    uint16_t treasury;          // 0..1   Saturating gold reserve
    uint16_t manpower;          // 2..3   Saturating levy pool
    uint16_t renown;            // 4..5   Historical prestige
    uint16_t peace_ticks;       // 6..7   Consecutive ticks at peace (Peace Boredom)
    uint16_t war_ticks;         // 8..9   Consecutive ticks at war (War Boredom)
    uint16_t name_seed;         // 10..11 Deterministic PC Chronicler name/heraldry seed
    uint16_t ruler_name_seed;   // 12..13 Current monarch name seed
    int16_t  era_score;         // 14..15 Progress toward Golden/Dark/Heroic Age
    int16_t  bandit_bias[6];    // 16..27 EWMA payoff memory for 6 macro actions (Q8.8)
    int8_t   traits[8];         // 28..35 boldness, greed, honor, zeal, paranoia, curiosity, rationality, mercy
    uint8_t  action_cd[8];      // 36..43 Unused since tasks.md 1.20 (no AI or coalition cooldowns): always 0
    uint8_t  culture[4];        // 44..47 Official state 4-axis culture vector
    uint8_t  alive_flags;       // 48     Bit0:Alive, Bit1:Hegemon, Bit2:DarkAge, Bit3:GoldenAge, Bit4:HeroicAge
    uint8_t  capital_region;    // 49     0..47 (0xFF if none)
    uint8_t  tech_level;        // 50     0..255 (Q4.4 or discrete tiers)
    uint8_t  decadence;         // 51     0..255 elder empire rot
    uint8_t  war_exhaustion;    // 52     0..255
    uint8_t  legitimacy;        // 53     0..255 (low legitimacy triggers partition)
    uint8_t  ruler_age;         // 54     In sim years/pulses
    uint8_t  ruler_max_age;     // 55     Target mortality curve inflection
    uint8_t  hegemon_lives;     // 56     Unused since tasks.md 1.20 (no scripted split): always 0
    uint8_t  num_regions;       // 57     Cached province count (0..48)
    uint8_t  color_hue;         // 58     0..255 deterministic map hue
    uint8_t  ideology;          // 59     Domain / ethos enum
    uint8_t  dynasty_gen;       // 60     Dynasty generation counter
    uint8_t  active_coalition_target; // 61 Faction ID or 0xFF
    uint8_t  recent_uprising_cd;// 62     Unused since tasks.md 1.20 (no uprising cooldown): always 0
    uint8_t  reserved;          // 63     Alignment padding
    DiplomacySlot diplomacy[16];// 64..127 Peer relations (16 × 4 B = 64 B)
} Faction;                      // 128 bytes exact
```

---

## 2. `HistEvent` (16 Bytes Exact)
```c
typedef struct __attribute__((packed)) {
    uint32_t tick;              // 0..3   Monotonic sim tick
    uint8_t  event_type;        // 4      EventType enum (0..255)
    uint8_t  salience_cause;    // 5      Bits 0..3: Salience (0..15); Bits 4..7: CauseTag (0..15)
    uint8_t  actor_a;           // 6      Initiator faction (0..15), rebel, or foreign board (0xF0..0xFE)
    uint8_t  actor_b;           // 7      Target faction/board (0xFF = none/self)
    uint8_t  region_id;         // 8      Province 0..47 (0xFF = world-wide)
    uint8_t  era_id;            // 9      Active WorldEra
    int16_t  mag_a;             // 10..11 Primary metric (casualties, gold delta, tech tier)
    int16_t  mag_b;             // 12..13 Secondary metric (provinces held, pop left, plague load)
    uint16_t aux_ref;           // 14..15 Causal parent ring index OR deterministic flavor seed
} HistEvent;                    // 16 bytes exact
```

### Canonical Enums
- **CauseTag (4-bit, 0–15):** `0:NONE`, `1:GRUDGE`, `2:BORDER_FEAR`, `3:GOLD_GREED`, `4:ZEAL_HERESY`, `5:HEGEMON_THREAT`, `6:DECADENCE_ROT`, `7:FAMINE_DESPERATION`, `8:RECENT_WIN_BIAS`, `9:PEACE_BOREDOM`, `10:WAR_EXHAUSTION`, `11:SUCCESSION_CRISIS`, `12:FOREIGN_CONTACT`.
- **EventType (Key Milestones):** `1:WAR_DECLARED`, `2:PEACE_SIGNED`, `3:DECISIVE_BATTLE`, `4:PROVINCE_CAPTURED`, `5:CAPITAL_SACKED`, `6:REBELLION_ERUPTED`, `7:CONFEDERATE_PARTITION`, `8:RELIGIOUS_SCHISM`, `9:MONARCH_CORONATION`, `10:MONARCH_DEATH`, `11:DYNASTY_EXTINCT`, `12:PLAGUE_OUTBREAK`, `13:RESOURCE_BOOM`, `14:RESOURCE_BUST`, `15:ERA_SHIFT`, `16:SEASON_SHIFT`, `17:HEGEMON_COALITION`, `18:PHOENIX_TRIBE_BORN`, `19:RELIC_FORGED`, `20:FOREIGN_FIRST_CONTACT`, `21:FOREIGN_EXPEDITION`, `22:TECH_REVERSE_ENGINEERED`, `23:SEA_LANE_STORM`, `24:LONG_NIGHT`, `25:REUNION`, `26:LANDMARK_FOUNDED`, `27:LANDMARK_CHANGED_HANDS`.
- **LandmarkKind (8-bit, 0–4):** `0:NONE`, `1:GRAND_CITADEL`, `2:SACRED_SANCTUARY`, `3:RUINED_CAPITAL`, `4:TRADE_EMPORIUM`.
- **Macro Actions (6 Arms):** `0:WAR_RAID`, `1:FORTIFY_ISOLATE`, `2:TRADE_DIPLO`, `3:EXPAND_SETTLE`, `4:SUBVERT_SPY`, `5:FESTIVAL_REFORM`.

---

## 3. `ArchipelagoPacket` (≤250 Bytes ESP-NOW v1.0 Cap)
```c
typedef struct __attribute__((packed)) {
    uint16_t magic;             // 0..1   0x5443 ("TC")
    uint8_t  proto_ver;         // 2      0x01
    uint8_t  msg_type;          // 3      BEACON, TRADE_FLEET, EXPEDITION, ENVOY, CULTURE_PLAGUE, HIST_RELAY, ACK
    uint32_t src_board_id;      // 4..7   Source board ID
    uint32_t dst_board_id;      // 8..11  Target board ID (0xFFFFFFFF = broadcast)
    uint16_t seq_num;           // 12..13 Monotonic sequence number (duplicate drop)
    uint16_t src_world_age_hr;  // 14..15 Triggers headless Genesis Catch-Up on newer boards
    uint8_t  portal_slot;       // 16     Source coastal portal index
    uint8_t  payload_len;       // 17     0..230
    uint16_t crc16;             // 18..19 CRC-16-CCITT over header (crc16=0) + payload
    uint8_t  payload[230];      // 20..249 Up to 7×32 B expeditions/fleets OR 14×16 B HistEvents
} ArchipelagoPacket;            // 250 bytes max
```

---

## 3a. Tape Sync (`TB` packets, island ↔ base station, `tasks.md` 3.4)
ESP-NOW broadcast frames on the islands' fixed channel, told apart by `magic`: `0x5443` ("TC") is a sea-lane `ArchipelagoPacket`, `0x5442` ("TB") is tape sync, anything else is dropped before it reaches the tape (`tasks.md` 3.5). `TB` frames never reach `ArchipelagoNode` and are never recorded, so the simulation can't tell a base exists.

Header (12 B), then a message body:
```c
typedef struct __attribute__((packed)) {
    uint16_t magic;      // 0x5442 "TB"
    uint8_t  ver;        // 1
    uint8_t  type;       // TbType
    uint32_t src_id;     // sender's board id (MAC bytes 2..5, like WorldHeader.board_id)
    uint32_t dst_id;     // 0 = everyone
} TbHeader;
```
| `type` | From | Body | Meaning |
| :--- | :--- | :--- | :--- |
| 1 `HELLO` | base | `[unix_sec:u32]` (0 = base has no clock) | every 2 s; "a base is here" |
| 2 `OFFER` | island | `[world_seed:u32][tick:u32][unix_sec:u32]` | "I have tape for you"; `unix_sec` is the island's clock, 0 if none (`tasks.md` 3.13). Islands before 3.13 send it 4 bytes shorter |
| 3 `CURSOR` | base | `[world_seed:u32][seq:u32][off:u32][flags:u8]` | where the base's copy ends; send from here. `flags` bit0 = archive full |
| 4 `DATA` | island | `[world_seed:u32][seq:u32][off:u32][next_seq:u32][next_off:u32][count:u16][len:u8][eof:u8][records: len ≤ 200]` | packed `TapeRecord`s (exactly as in `TAPE_CHUNK`) from `(seq, off)` up to `(next_seq, next_off)` |
| 5 `SNAP` | island | `[world_seed:u32][tick:u32][part:u8][parts:u8][len:u8][pad:u8][bytes: len ≤ 200]` | `WorldState` in 19 parts of ≤ 200 B |
| 6 `SNAP_ACK` | base | `[world_seed:u32][part:u8]` | next part please |

A tape position is `(seq, off)`: `seq` is the tape sector's `sector_seq` (it only grows), `off` the byte offset in that sector (16 = first record). It survives wrap-around: a cursor older than the island's oldest sector starts at the oldest.

Flow, stop-and-wait, every step idempotent:
1. The island hears `HELLO`. If it has a home base (NVS `home_base`) and this isn't it, it ignores it. If `unix_sec > 0` and the island hasn't had a clock for 30 min, it appends a `SESSION` with flag `0x01` (the clock hand-off, `tasks.md` 3.7). If it hasn't synced in 10 min, it sends `OFFER`. A base with no clock (power cut, no PC pull since) takes `unix_sec` from the first `OFFER` that carries one; a PC `SET_CLOCK` always overrides it.
2. The base answers `CURSOR` with the end of its copy of `(board, world_seed)` (`(0, 0)` for a new world: start at the island's oldest record). The first `CURSOR` makes this base the island's home (NVS).
3. The island sends `DATA` from the cursor. The base appends it only if `(seq, off)` equals its cursor, then answers `CURSOR(next)`. Anything else gets the current `CURSOR` again, so a lost or repeated packet just resends.
4. When `DATA` has `eof` and nothing new, the island sends `SNAP` parts 0..18, each answered by `SNAP_ACK`. The base keeps the complete snapshot.
5. No reply in 1.5 s: resend the last packet, up to 5 times, then give up until the next `HELLO`. The island never frees tape for the base: the tape is a ring that overwrites its oldest sector anyway.

### 3b. Base archive (`firmware_base/`, partition `archive`, subtype `0x42`)
- Sectors 0..31 (128 KB): snapshot slots, two 4 KB sectors per board slot (16 slots, one per (board, world)), written alternately: `[magic:u32 "TBSN"][seq:u32][board_id:u32][world_seed:u32][tick:u32][unix:u32][crc32:u32][WorldState 3,648 B]`. The higher valid `seq` wins.
- When all 16 slots are taken, a new world takes the stalest slot, the same board's older worlds first; that slot's snapshot sectors are erased, and its old log entries stay but no longer count (entries are matched by board and world seed).
- Sector 32 on: an append-only log of tape entries, never rewritten: `[magic:u16 0xA51C][slot:u8][pad:u8][len:u16][crc16:u16]` + `[board_id:u32][world_seed:u32][seq:u32][off:u32][next_seq:u32][next_off:u32][count:u16][pad:u16][records...]`. The log ends at the first erased header. At boot the base rebuilds each slot's cursor from its last entry. A full log stops archiving (`CURSOR` flag bit0); about 2.8 MB, ~200 board-days at today's ~12 KB per day.
- Serving: `REQ_TAPE` with `board_index` streams that slot's records as ordinary `TAPE_CHUNK` frames, `REQ_SNAPSHOT` its latest snapshot as `WORLD_STATE`, so `tape_dump.py --board N`, `tape_report.mjs` and the dashboard read a base like a docked board.

## 4. USB-Serial-JTAG Wire Framing (COBS + CRC-16)
Every binary frame sent between ESP32 and PC Chronicler is encoded with **Consistent Overhead Byte Stuffing (COBS)** delimited by a single `0x00` byte:
`[FrameType: 1 B][PayloadLen: 2 B LE][Payload: N B][CRC16-CCITT: 2 B LE]` -> COBS encode -> append `0x00`.
- `0x01`: Full `WorldState` snapshot (3,648 B)
- `0x02`: `HistEvent` batch (1..64 × 16 B)
- `0x03`: `Annals` dump (1..128 × 16 B)
- `0x04`: `ACK` (`[ack_events_count:u32][flags:u8][board_index:u8][tick_ms_override:u16]` + optional `[unix_epoch_sec:u32]` when `SET_CLOCK=0x80`). Flags: `0x01=REQ_SNAPSHOT`, `0x02=REQ_ANNALS`, `0x04=REQ_TELEMETRY`, `0x08=REQ_CHECKPOINT`, `0x10=SET_TICK_MS`, `0x20=REQ_TAPE`, `0x40=CLEAR_TAPE`, `0x80=SET_CLOCK`
- `0x05`: Telemetry/Health (`min_free_heap`, `stack_hwm`, `espnow_tx_drops`)
- `0x06`: `TAPE_CHUNK` (`[chunk_seq:u32][flags:u16 (bit0=EOF)][count:u16][packed TapeRecords...]`)
- `0x07`: `BASE_INDEX` (base station only, sent with telemetry): `[count:u8][pad:3]` then `count` × 24 B `[board_id:u32][world_seed:u32][snapshot_tick:u32][snapshot_unix:u32][tape_bytes:u32][last_sync_unix:u32]`. `board_index` in an `ACK` picks which entry `REQ_SNAPSHOT` and `REQ_TAPE` serve (islands ignore it; it was padding).

---

## 5. Flash Partitions & Pocket Persistence Layouts

### 5.1 Partition Table (`firmware/partitions.csv`)
- `sim_ring` (`0x40`): `0x40000` (256 KB = 64 × 4 KB sectors) at `0x1F0000`
- `chronicle` (`0x41`): `0x180000` (1.5 MB = 384 × 4 KB sectors) at `0x230000` (ends at `0x3B0000`, fits both 4 MB & 8 MB boards)

### 5.2 `FlashCheckpointSector.reserved[432]` — `PersistedPeerTable` (340 B)
```c
typedef struct __attribute__((packed)) {
    uint32_t board_id;                 // 0..3
    uint16_t world_age_hr;             // 4..5
    uint8_t  portal_region;            // 6
    uint8_t  remote_portal_slot;       // 7
    uint8_t  flags;                    // 8  Bit0:Active, Bit1:CatchUpDone, Bit2:Shrouded, Bits3-5: landings on this shore (0-7, tasks.md 1.13), Bit6: next mission to this peer is an EXPEDITION (tasks.md 1.15), Bit7: 0
    uint8_t  last_known_tech;          // 9
    uint8_t  last_known_factions;      // 10
    uint8_t  culture[4];               // 11..14
    uint8_t  familiarity;              // 15 0..255, rises per visit, -1 per 8 ticks (tasks.md 1.13; was reserved)
} PersistedPeerEntry;                  // 16 bytes exact

typedef struct __attribute__((packed)) {
    uint32_t tick_counter;             // 0..3   ArchipelagoNode on_tick() count (beacon/mission timing)
    uint16_t tx_seq;                   // 4..5   Next outgoing seq_num
    uint8_t  mission_peer_cursor;      // 6      Round-robin mission target slot
    uint8_t  mission_toggle;           // 7      Unused since tasks.md 1.15 (written 0): each peer's turn is in PersistedPeerEntry.flags bit6
} PersistedSchedule;                   // 8 bytes exact

typedef struct __attribute__((packed)) {
    uint32_t magic;                    // 0..3   0x54435054 ("TCPT")
    uint8_t  count;                    // 4      0..20
    uint8_t  reserved[3];              // 5..7
    PersistedPeerEntry entries[20];    // 8..327
    PersistedSchedule schedule;        // 328..335
    uint32_t crc32;                    // 336..339 CRC32 over bytes 0..335
} PersistedPeerTable;                  // 340 bytes <= 432 bytes reserved
```

Saved with every hourly checkpoint, under the same lock as the `WorldState` copy, so the schedule matches the snapshot's tick. Older 332-byte tables fail the CRC check under this layout and are ignored on boot (peers re-pair via `BEACON`).

### 5.2a `FlashCheckpointSector.reserved[340..387]` — `PersistedChronicleCursor` (48 B)
Where the event log stood at the checkpoint, so events re-created during boot replay (and every event after it) get the same ring slots and causal links (`aux_ref`) as an uninterrupted run (`history.md` 3.7). Without it, each boot restarted the rolling ring at slot 0 and the causal-link table at 0, so every `aux_ref` after a wake pointed at the wrong event.
```c
typedef struct __attribute__((packed)) {
    uint32_t magic;                    // 0..3   0x54434343 ("TCCC")
    uint32_t rolling_head;             // 4..7   HistEventPool next rolling slot
    uint32_t total_written;            // 8..11  events pushed since genesis
    uint16_t last_faction_event[16];   // 12..43 SimEngine last_faction_event_ (aux_ref source)
    uint32_t crc32;                    // 44..47 CRC32 over bytes 0..43
} PersistedChronicleCursor;            // 48 bytes; 340 + 48 = 388 <= 432
```
Saved with the peer table under the same lock. On boot, a valid cursor sets `rolling_head`, `total_written`, `acked_total = total_written` (nothing to resend: those events are already on the tape), `rolling_count = 0` (the ring's contents aren't saved) and `last_faction_event_`, before the tape replay. A checkpoint from older firmware has no cursor (zeros, bad magic) and boots as before. Board-only: the PC always replays from genesis, so the JS engine needs no mirror.

### 5.3 `ChronicleTape` Append-Only Circular Sector & Record Format
- **`TapeSectorHeader` (16 Bytes):** `magic=0x54435450 ("TCTP")`, `sector_seq: u32`, `start_tick: u32`, `header_crc32: u32` (CRC32 over bytes `0..11`).
- **`TapeRecord` (8 B header + payload, padded to 4-byte alignment):**
  `[type: u8][payload_len: u8][crc16: u16][tick: u32][payload: payload_len B][pad: 0..3 B]`
  - `crc16` is CRC-16-CCITT over `[type, payload_len]` + `tick (4 B LE)` + `payload`.
  - Record types:
    - `1 = EVENT`: `16 B` (`HistEvent`)
    - `2 = NOISE`: `4 B` (`uint32_t rf_word` stirred by T5.1)
    - `3 = PACKET`: `20..250 B` (received `ArchipelagoPacket`)
    - `4 = SESSION`: `12 B` (`[reason_boot: u8][flags: u8][reserved: u16][unix_epoch_sec: u32][session_index: u32]`)
    - `5 = ENV`: `4 B` (`[level: int8][baseline: int8][delta: int8][reserved: u8]`). Radio weather (`tasks.md` 3.2), the same on every Wi-Fi ESP32: once an hour (every 120 ticks) `level = 2·log2(1 + f)`, where `f` is the Wi-Fi management frames per minute overheard on the board's ESP-NOW channel (promiscuous mode); `baseline = (7·baseline + level) / 8`, the first sample after boot (or the last `ENV` replayed) seeds it; `delta = clamp(level − baseline, −15, 15)` is what the engine gets (`set_external_temp_delta`; ±4 = 4× busier/quieter than usual tips the next season to Drought/Ice). Before `tasks.md` 3.2 this record was `TEMP` (die temperature in °C, same layout and same `delta` use), so old tapes replay unchanged.

### 5.4 Input Recording & Replay Order (contract for firmware recovery and the PC timelapse)
Every input that changes the simulation from outside (`PACKET`, `NOISE`, `ENV`) is appended to the tape **before** it is applied, stamped with `cur_tick` = `WorldState.tick` *before* the step it affects. Within one live `sim_task` iteration the order is fixed:

1. Pop each received ESP-NOW frame → append `PACKET` → `ArchipelagoNode::receive_packet()` (queue only).
2. If `cur_tick % CONFIG_TINYCIV_RF_ENTROPY_INTERVAL_TICKS == 0` → append `NOISE` → `mix_entropy()`.
3. If a radio-weather sample is due → append `ENV` → `set_external_temp_delta()` (skipped if the append fails).
4. `step()`. Queued packets are drained inside `on_tick()` at the **end** of this step.
5. Append each new `HistEvent` as an `EVENT` record.

**Boot wake (Long Night).** After recovery, the boot calls `apply_long_night(long_night_count + 1, reset_reason)`: `long_night_count` (header `reserved[17]`) becomes `max(current, count)` and a `LONG_NIGHT` event is emitted and appended as an `EVENT` record (`magA` = count, `magB` = reset reason), followed by a `SESSION` record with flag `0x02`. A `LONG_NIGHT` `EVENT` record is the one event that replays treat as an input: they call `apply_long_night(magA, magB)` at its tick. Because it takes the max, replaying a wake twice is harmless.

While a Genesis catch-up is pending, `sim_task` runs catch-up chunks (50 ticks) *instead of* the next regular iteration. Packets arriving meanwhile wait in the radio queue until the next regular iteration.

A replay (firmware boot recovery, or the PC rebuilding a day from seed + tape) must reproduce this exactly:
- Advance to each input's tick, running pending catch-up chunks before regular steps.
- Apply inputs in tape order. Queue packets, never drain them early.
- Mute radio TX: those packets were already sent live.
- Re-apply `LONG_NIGHT` events as above. Skip every other `EVENT` record (`step()` re-creates it), and never re-append events to the tape.

*Status 2026-11-28:* the firmware follows this. Every PC replay (`TapeReplay` in `src/ui/tape_file.js`: `tape_report.mjs`, the timelapse, the dashboard's tape loader, `world.mjs`) follows it, `PACKET` and Genesis catch-up included. Exact on hardware: a solo C5 tape with 7 wakes, the C5's tape with packets from a WROOM island, and the WROOM's with a 2,040-tick catch-up all rebuild the board's WorldState with a matching CRC (`history.md` 3.2).

**Tape files.** A dock download (`scripts/soak/tape_dump.py`) is JSON: `world_state_hex` (the 3,648 B snapshot) and `tape_chunks_hex` (`TAPE_CHUNK` payloads exactly as streamed over USB), plus `pc_epoch_sec` (dock time, belonging to the snapshot's tick). `npm run world` writes the same format for desktop worlds (`worlds/*.json`), with live noise on by default like a board. `src/ui/tape_file.js` reads and writes it; the dashboard opens any tape file with `?world=<path>` and rebuilds it with `LocalSimDriver.loadTapeWorld()` in this replay order.
