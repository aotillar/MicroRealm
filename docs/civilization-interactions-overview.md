# Tiny Civilizations: How the Civilizations Interact

*First written 2026-11-27 from commit `fa9f8de` (Phases 0–3). **Last updated 2026-11-28 for `bb86640`** (Phase 6: pocket world, simulation batch, storytelling). §1–§10 describe the current rules. §11 has the latest measurements (20 seeds × 20,000 ticks) with the earlier runs kept for comparison. §12–§15 carry status markers. §16 plans the home base station. §17 parks ideas that aren't planned. The canonical technical spec is `architecture.md`; open work is `tasks.md`.*

---

## 1. The project in one picture

Tiny Civilizations is a **zero-player world** that runs continuously on a small ESP32 board. The board simulates an island of 48 provinces fought over by up to 16 factions. It writes no prose. It records numbered "history events" that a desktop PC turns into maps and a daily newspaper, the **Morning Gazette**.

```text
 ┌──────────── ESP32 board ─────────────┐         ┌──────────── Desktop PC ────────────┐
 │  "Drama Engine" (numbers only)       │         │  "Chronicler & Cartographer"       │
 │                                      │  USB    │                                    │
 │  48 provinces · up to 16 factions    │ ──────► │  Voronoi map of the island         │
 │  1 tick every 30 s (2,880 / day)     │ events  │  Story sifter (finds the arcs)     │
 │  16-byte HistEvent on every drama    │ +state  │  Morning Gazette (daily headline)  │
 └──────────────────┬───────────────────┘         └────────────────────────────────────┘
                    │ ESP-NOW radio ("sea lanes")
                    ▼
 ┌──────────── other ESP32 boards ──────┐
 │  each board = one separate island    │
 │  trade fleets, raids, plague, memes  │
 └──────────────────────────────────────┘
```

At one tick per 30 seconds, a dynasty lasts hours and a world era lasts days. The world is meant to sit on a desk and be checked in on, like an aquarium with politics.

The simulation runs in two bit-identical forms: JavaScript in the browser (`index.html`) and C++ firmware on the ESP32 (current target: a Seeed XIAO ESP32-C5). A parity test keeps them in lockstep. Since Phase 6 the board also keeps a **chronicle tape** in flash, so a day carried in your pocket can be downloaded and replayed later (§14).

---

## 2. Who the actors are

### Provinces (48)
Each province has a biome (plains, forest, hills, desert, tundra, swamp, highlands), optional **coast / mountain / river / portal** flags, a resource, population, prosperity, a garrison and fortification, and a 4-axis **culture** (each axis 0–7). Each province also remembers its **core owner**, the people it "belongs" to, which can differ from whoever holds it now.

### Factions (up to 16)
A faction is a realm with a ruler. It starts with:

| Part | What it is | Why it matters for interaction |
| :--- | :--- | :--- |
| **8 personality traits** (−100..100) | boldness, greed, honor, zeal, paranoia, curiosity, rationality, mercy | Bias every decision. Two traits drift ±15 at every succession, so a dynasty's character changes over generations. |
| **Culture** (4 axes) | the realm's "official" culture | Provinces whose culture drifts away from it grow restless and separatist. |
| **Resources** | treasury, manpower, tech level | Wars cost manpower; actions cost gold; tech decides battles. |
| **Stability** | legitimacy, decadence, war exhaustion, unrest in its provinces | Decides whether the realm holds together or breaks apart. |
| **Bandit memory** (6 numbers) | how well each kind of action has paid off recently | "Emboldened by recent plunder" or "chastened by a failed siege." |

The game starts with **6–8 factions** spread apart on the island. More appear later through rebellions and succession splits (see §6), but the rules keep about 8–9 alive at a time: rebellions only found new realms while slots are under the cap. The board has 16 slots in all.

### The relationship ledger (every faction pair)
Every faction keeps a 4-byte record about **every other faction**. Nearly all interaction runs through it:

| Field | Meaning | Goes **up** when… | Goes **down** when… |
| :--- | :--- | :--- | :--- |
| **Opinion** (−128..127) | how much A likes B | B trades with A (+6 to +8) | B declares war (−45), B spies on A (−10), sharing a border while at peace (−1 every 12 ticks) |
| **Grudge** (0..255) | a remembered wrong | B declares war on A (+20), B takes A's province (+18) | slowly fades (−2 every 12 ticks), A trades with B (−5) |
| **AE threat** (0..255) | "aggressive expansion": how dangerous B looks | B declares war on *anyone* (+7 if neighbor, +3 otherwise), B conquers *anyone's* province (+6) | fades (−5 every 12 ticks) |
| **Flags** | at war / allied / truce countdown | war declared, alliance at opinion ≥ 55 | peace signed (120-tick truce), idle alliances decay |

Grudge and AE threat work differently. **Grudge is personal**: only the victim feels it. **AE threat is public**: every faction on the island watches an aggressor and gets more nervous. That shared alarm is what is supposed to drive coalitions against a runaway empire.

---

## 3. The rhythm of the world

The simulation runs on four nested clocks:

```text
 tick  ▏ 1 ▏ 2 ▏ 3 ▏ 4 ▏ 5 ▏ 6 ▏ 7 ▏ 8 ▏ 9 ▏10 ▏11 ▏12 ▏ ...   ▏120 ▏
 every │ ● │ ● │ ● │ ● │ ● │ ● │ ● │ ● │ ● │ ● │ ● │ ● │         │ ●  │   economy, sieges, plague
 /4    │   │   │   │ ◆ │   │   │   │ ◆ │   │   │   │ ◆ │         │ ◆  │   every faction makes a decision
 /12   │   │   │   │   │   │   │   │   │   │   │   │ ■ │         │ ■  │   politics, culture, rebellion, peace
 /120  │   │   │   │   │   │   │   │   │   │   │   │   │         │ ★  │   world era check, save, send to PC
        ◄──────────── 6 minutes real time ────────────►   1 hour ►
```

- **Every tick (30 s):** provinces grow or shrink, gold and manpower flow in and upkeep flows out, armies at war attack one border province, plague spreads.
- **Every 4 ticks (2 min):** every living faction picks one of six actions (§4).
- **Every 12 ticks (6 min):** the "politics pulse": overextension, separatism, rebellions, rulers age and die, culture drifts, grudges fade, tired wars end, coalitions form.
- **Every 120 ticks (1 hour):** the world era is re-judged, and the state is saved and sent to the PC.
- **Every 400 ticks (~3.3 h):** the **global season** rotates: *Plenty → Sun/Drought → Ash/Plague → Ice → Zeal*. Each season helps some biomes and hurts others.

---

## 4. How a faction decides what to do

Every 4 ticks each faction looks at its borders and its rivals, then **scores six possible actions**:

```mermaid
flowchart LR
    S[Look at borders,<br/>rivals, treasury,<br/>unrest] --> SC[Score 6 actions<br/>from traits + situation]
    SC --> V[Veto impossible ones<br/>e.g. no manpower,<br/>no neighbor, broke]
    V --> SM[Pick one with weighted<br/>randomness, softmax.<br/>Calm, rational rulers<br/>pick the top score more often]
    SM --> A[Do it]
    A --> B[Score the payoff,<br/>update bandit memory]
    B -.next pulse.-> S
```

| Action | Mostly driven by | What it does **to other factions** |
| :--- | :--- | :--- |
| **WAR / RAID** | boldness, greed, zeal, grudges, a hegemon next door, *boredom after long peace* | Declares war on the best-scoring neighbor (grudge + threat − opinion). If already at war, raids a border province for loot. Every faction on the island marks the aggressor as more threatening, and up to 2 of the victim's allies join the war. |
| **FORTIFY** | paranoia, a stronger hostile neighbor, weak border forts, war exhaustion | Inward-facing: raises walls and garrison on the weakest province. |
| **TRADE / DIPLOMACY** | greed, low treasury, curiosity, coastline, war weariness, mercy | Earns gold. Raises opinion with the friendliest peer and softens grudges. At opinion ≥ 55 the two become **allies**. 25% chance to learn +1 tech from a partner 3+ levels ahead. |
| **EXPAND / SETTLE** | free land next door, being under the governing cap, Plenty season | Claims an empty neighboring province. Not directly hostile, but it tightens borders. |
| **SUBVERT / SPY** | paranoia, low honor, a hegemon next door, grudges | Raises unrest and cuts garrison in a rival's border province, lowers their legitimacy, can steal tech. The victim's opinion drops by 10. |
| **FESTIVAL / REFORM** | decadence, unrest, low legitimacy, zeal | Inward-facing: cuts unrest, decadence and exhaustion, gains renown. Rarely forges a named **relic**. |

Each choice is stamped with a **cause tag**, the single biggest reason behind it (grudge, greed, hegemon threat, peace boredom…). That tag is how the Gazette later says *why* something happened.

### What alliances mean (and don't)
An alliance is a **non-aggression pact with a defensive call to arms**. Allies won't pick each other as war or spy targets. When a faction is attacked, **up to 2 of its allies that border the attacker** declare war on it. An ally skips the call if it is also allied with the attacker, already at war with it, exhausted (≥ 90), or short of troops (< 180 manpower). Allies are *not* called when their partner is the aggressor. Alliances fade on their own when allies share a border during long peace. Any war or coalition between the two tears the alliance up.

*(History: the first version let allies anywhere join, which produced frontless "paper wars," 41% of all war-time. Requiring a shared border with the attacker cut that to 13%. See §11.)*

---

## 5. War: from declaration to peace

### The life of a relationship

```mermaid
stateDiagram-v2
    [*] --> Neutral
    Neutral --> Allied: trade pushes opinion ≥ 55
    Allied --> Neutral: idle alliance decays<br/>(border + long peace)
    Neutral --> AtWar: AI declares war<br/>or peace-boredom guard<br/>or coalition<br/>or rebellion
    Allied --> AtWar: coalition / rebellion<br/>(breaks the alliance)
    AtWar --> Truce: this war is 4 h+ old (roll)<br/>or one side exhausted
    Truce --> Neutral: 120-tick truce expires
    AtWar --> [*]: one side loses its last province
```

### Fighting
War is fought **province by province along the border**. Each tick, every province an at-war faction holds gets a 1-in-15 roll to attack an adjacent enemy province, with at most one attack per faction per tick. A **Grand Citadel** landmark gives its defender +12.

```text
   ATTACKER POWER                               DEFENDER POWER
   40 + manpower/32 (max +80)                   38 + garrison/2 + fort/2
   + 3 × (tech advantage)                       + 28 mountain / + 10 river
   + 20 if in a Heroic Age                      + 10% if it's their core land
   − up to 25% from decadence                   − up to 25% from decadence
              │                                            │
              └──────── each adds a random 0–54 ───────────┘
                                   │
            attacker wins: garrison loses 6–26, fort −3, both sides lose manpower
            defender wins: attacker loses 20–85 manpower
            garrison hits 0 → PROVINCE CAPTURED (capital → CAPITAL SACKED + loot)
```

Invaders lose extra manpower in forests and mountains that aren't their home (guerrilla attrition). A captured province is unhappy: unrest +25, and **separatism 45** unless it was the attacker's own core land being retaken.

### How wars end
Nobody chooses to make peace. Peace happens to them:
- **War boredom (per pair):** each pair of enemies has its own war clock, stored in spare diplomacy bits. Once *this* war is 480 ticks (4 h) old, each politics pulse has a 1-in-18 chance of a white peace.
- **Exhaustion:** if either side's war exhaustion reaches 160, peace is immediate.
- Peace gives a **120-tick truce**. During it neither side can declare on the other.
- Exhaustion builds at +1 every 4 ticks, so it takes ~640 ticks to force peace.
- A faction at war refills garrisons at half speed, so a long siege wears a province down.
- **Conquest used to end wars first.** Median war length was ~4.3 h, and 18% of wars ended with the loser wiped out. Since the Phase 1 rebalance (`tasks.md` 1.1) wars run a median ~15 h (up to ~2 days) and ~4% end in extinction: sieges are slower, capitals and landmarks defend harder, and a fallen capital's court rallies at its new seat.

### The peace-boredom guard (no "eternal hugbox")
If the **whole island** goes 160 ticks without a single war, the engine forces one: it finds the bordering pair who like each other least and starts a war between them, tagged *peace boredom*.

---

## 6. How civilizations are born, split, and die

Most of the drama comes from realms breaking apart. Several paths create a new faction:

```mermaid
flowchart TD
    subgraph Pressure
        OE[Too many provinces<br/>over governing cap<br/>8 + rationality bonus] --> DEC[Decadence ↑<br/>Legitimacy ↓]
        CD[Province culture drifts<br/>away from the crown] --> SEP[Separatism ↑ · Unrest ↑]
        CQ[Conquered, non-core<br/>province] --> SEP
        DEC --> SEP
    end

    SEP -->|unrest ≥145 or unrest+sep ≥210| REB{{REBELLION}}
    REB -->|old core nation is dead<br/>and < 9 factions alive| RES[That nation is<br/>RESURRECTED as the rebels]
    REB -->|< 8 factions alive| NEW[A new rebel faction<br/>at war with its old master]
    REB -->|otherwise| RAZE[Province is razed:<br/>empty for 25 ticks]

    DEATH[Ruler dies<br/>old age / mortality roll] -->|10+ provinces and<br/>legitimacy ≤ 165| PART{{CONFEDERATE PARTITION}}
    PART --> HEIR[Half the realm splits off<br/>as a sibling dynasty]

    HEG[Hegemon: 19+ provinces<br/>or very threatening] -->|neighbors gang up| COAL{{COALITION WAR}}
    COAL -->|3 coalitions survived<br/>or 30+ provinces| FRAC[Empire fractures in half]

    FEW[Fewer than 3 factions alive] --> PHX{{PHOENIX TRIBE}}
    PHX --> FRESH[New tribe on empty land<br/>at the average tech level]

    LOSE[Faction loses its last province] --> EXT[DYNASTY EXTINCT<br/>slot frees up]
    EXT -.slot reused by.-> NEW
```

Rebels remember who they were. When a province rises up and its **original core nation is gone**, that nation comes back under its old slot. A conquered people can re-emerge generations later.

---

## 7. Forces that cross borders without armies

### Culture (Axelrod drift)
Every 12 ticks each province compares itself to a random neighbor. If they already share at least 2 of 4 cultural traits, the province copies one more (mountains halve the chance). There is also a small random mutation. Cultures spread across political borders. A frontier province can slowly become *more like the enemy than its own crown*, which feeds separatism and rebellion. A big enough gap (distance ≥ 12) can trigger a **religious schism**.

### Plague
A heavy plague (load ≥ 30) spreads to neighboring provinces regardless of who owns them. Crowded provinces (population > 2,800) can start outbreaks, about 4× as often during the *Ash/Plague* season.

### Technology
Tech moves three ways: **trading** with an advanced partner, **spying** on one, and (between boards) the **battle-debris** rule, where contact with a more advanced foreigner gives a jump that grows with the square of the gap.

### Seasons and eras (shared fate)
Seasons change which land is valuable. Drought hurts plains and deserts; Ice hurts tundra and highlands. Every hour the world is also given an **era** label based on everyone's behavior:

| Era | Condition |
| :--- | :--- |
| **Age of Ash** | heavy plague (total > 220), or wars ≥ realms alive (min 4) |
| **Twilight** | any average decadence, or average war exhaustion ≥ 12 |
| **Golden Age** | average prosperity ≥ 2,800 and wars ≤ ⅔ of realms |
| **Age of Legends** | anything else |

All four eras now occur, roughly Legends 40%, Golden 30%, Ash 18%, Twilight 13% (§11). On the board, the radio weather also bends the seasons: how much Wi-Fi traffic the board overhears on its channel, against its own running average. Busy airwaves (4× usual, a town or an office) push the next season to **Drought**; quiet ones (¼ of usual, home at night, outdoors) push it to **Ice**. It works the same on every Wi-Fi ESP32 (`tasks.md` 3.2); before that, the chip's temperature did this job on chips that have a sensor.

### Landmarks (places that last)
Up to **4 landmarks** can exist at once, stored in the world header:
- **Grand Citadels:** found in rich, fortified provinces; +12 defense
- **Trade Emporiums:** rich coastal or river provinces; +prosperity
- **Sacred Sanctuaries:** founded at a capital when a festival forges a relic; −unrest
- **Ruined Capitals:** sacked capitals

The holder gains renown and era score every 12 ticks, and the AI targets landmark provinces in war. Each landmark tracks how many hours its current holder has kept it. They used to change hands ~23 times a day across the 4; since the Phase 1 rebalance it's ~1.2 a day, so a holder keeps a landmark for days (`tasks.md` 1.2).

Each faction also has its own age: **Dark Age** after a bad run (−15% tax), a **Heroic Age** buff on recovering from one, or a **Golden Age** (+20% tax) after a strong run. Bigger realms need more success to reach a Golden Age.

---

## 8. The balancing loops

The design aims at a world that never settles into one empire, eternal peace, or extinction. Each success triggers something that pushes back:

```mermaid
flowchart LR
    BIG[A realm grows big] --> OE[Overextension:<br/>decadence, unrest, separatism]
    BIG --> AE[Everyone's AE threat ↑]
    AE --> COAL[Coalition wars]
    OE --> REB[Rebellions / partition]
    COAL --> SHRINK[Realm shrinks]
    REB --> SHRINK
    REB --> MANY[More, smaller factions]
    MANY --> FRICTION[More shared borders →<br/>opinion slowly sours]
    FRICTION --> WAR[Wars]
    WAR --> TIRED[Exhaustion and boredom → peace]
    TIRED --> PEACE[Long peace]
    PEACE -->|peace-boredom score ↑,<br/>hugbox guard| WAR
    WAR --> BIG
    SHRINK -->|Dark Age → Heroic Age buff| BIG
```

---

## 9. Between islands: the Archipelago

Each board is its own island. Boards find each other over ESP-NOW radio, simulated today with browser tabs (`VirtualEspNow`, with 3% packet loss and 50–300 ms latency). Only factions holding a **portal** (coastal) province take part.

```mermaid
sequenceDiagram
    participant A as Elder island (Board A)
    participant B as New island (Board B)
    A->>B: BEACON (age, avg tech, culture, plague)
    Note over B: First contact! B is younger, so it<br/>fast-forwards its own history to A's age<br/>("Genesis Catch-Up") before opening ports
    B->>A: BEACON
    loop every 36 ticks, alternating
        A->>B: TRADE FLEET (gold, tech)
        Note over B: +gold, +prosperity at the port,<br/>quadratic tech catch-up
        A->>B: EXPEDITION (capped regiment)
        Note over B: -25% ocean attrition, beachhead cap,<br/>home-turf and terrain defense.<br/>Raid loots or is repelled (renown)
        B-->>A: CULTURE/PLAGUE return ships
        Note over A: "Elder Shock": new pathogen hits<br/>crowded, decadent ports. Exotic<br/>culture causes unrest and schism
    end
    Note over A,B: 3 missed beacons → "Shrouded in Storm"
```

The rules lean toward **the newcomer**. A fresh island can't be conquered outright: raids are capped and bleed across the ocean, defenders fight better at home, and contact speeds up their tech. The **elder** island pays in a different way: returning ships bring disease and foreign ideas that hit its crowded, decadent ports hardest.

Two Phase 6 additions:
- **Reunion:** when a storm-shrouded neighbor is heard again, a `REUNION` event records how long the sea was closed.
- **Neighbors survive a power cut:** known neighbors and the fleet schedule are saved with each hourly snapshot, so a reboot reconnects quietly instead of announcing a new First Contact. Catch-up now runs in 50-tick chunks, so a long fast-forward can't trip the board's watchdog.

---

## 10. How the story gets told

```mermaid
flowchart LR
    EV[Every dramatic change →<br/>16-byte HistEvent:<br/>who, whom, where, how big,<br/>cause tag, salience 0–15,<br/>link to actor's previous event] --> RING[Rolling ring<br/>1,920 events]
    EV -->|salience ≥ 12| ANN[Permanent Annals<br/>128 landmark events]
    RING --> SIFT[Story sifter:<br/>Betrayal · Vengeance ·<br/>Pyrrhic Victory · Giant-Slayer]
    SIFT -->|rarest pattern wins| GAZ[Morning Gazette]
    ANN --> GAZ
```

The sifter looks for four story shapes:
- **Betrayal:** war or conquest soon after the two signed peace.
- **Vengeance:** A strikes B after B hurt A, or the war is tagged *grudge*.
- **Pyrrhic Victory:** a win that cost the victor badly.
- **Giant-Slayer:** a small realm hits a hegemon or a realm twice its size.

Candidates are ranked by **how rare that kind of story has been** ("select the unexpected"), so the front page favors surprises over routine wars. Each event's link to its actor's previous event lets the Gazette trace a cause chain backward.

Since Phase 6 an edition contains:
- the headline
- **continuing storylines** (ongoing wars by hour, hegemons, landmark holders)
- three **time-stamped** briefs
- the 24 h map diff
- **power rankings** with each realm's motto and its ruler's epithet
- **ruler obituaries**
- **world landmarks** and relics
- a **Follow Realm** spotlight

A real edition (seed 1047162402, 8 simulated hours starting at 9:00 am, `bb86640`):

```text
=== THE MORNING GAZETTE — EDITION #1 (DAY 1, TICK 960) ===
Age of Twilight | Ash & Plague | 17:00 (today)

Two Thrones from One: Hegemony of Ironuncrest Breaks Free of Republic of Caelelmere
Confederate Partition — Succession Crisis [15:12 (today)]

--- CONTINUING STORYLINES ---
- Hegemony of Ironuncrest commands 24 provinces as Continental Hegemon.
- Hour 4 of the war between Wardenate of Rivenosmont and Imperium of Thalemia.
- Hegemony of Ironuncrest has held The Red Amphitheater of Stoneridge for 2h.

--- POWER RANKINGS ---
1. Hegemony of Ironuncrest ("By Banners and Crown") — Arch-Prelate Oswin III
   of House Therian "the Sacker": 24 prov [HEGEMON]
3. Imperium of Thalemia ("By Tides and Crown") — Imperator Mirella I ...: 10 prov
```

Gazette issues from that run, fixed 2026-11-28 (`tasks.md` 1.5–1.6):
- every ruler got the same epithet ("the Sacker")
- briefs and obituaries name a realm by its faction **slot**, so after a slot is reused, old events carry the new occupant's name

---

## 11. What actually happens in a run

To see how the rules play out, I ran **20 seeds × 20,000 ticks** (about 7 simulated days each) and logged every event and decision. This was done three times: on the original balance (`fa9f8de`), after the first rebalance (`10c12c3`), and after Phase 6 (`bb86640`).

### Latest: after Phase 6 (`bb86640`, 2026-11-28)
Verification: 48/48 tests (incl. C++ ↔ JS parity), 100-seed soak 100/100, multi-board soak 10/10.

| Measure | Original | First rebalance | Phase 6 | **Phase 1 pacing (current)** | Target |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Realms alive (avg) | 15.8 | 12.0 | 8.7 | **8.3** | 5–8 |
| Largest realm (avg provinces) | 8.0 | 10.8 | 13.1 | **11.7** | — |
| Events per day | 945 | 743 | ~460–490 | **~210** (soak median 0.071/tick, lowest seed 0.060 vs the 0.05 floor) | ~200, accepted (`tasks.md` 1.9; was 430–575) |
| Typical war | ~40 min | ~1.9 h | ~4.3 h median, p90 ~7 h | **~14.6 h** median, 7% over a day | 12–48 h |
| Wars at once (avg) | 6.5 | 11.2 | 6.7 | **6.6** | — |
| Frontless "paper wars" | — | 41% | 13% | **—** | low |
| War declarations per day | 232 | 129 | 32 | **10** | — |
| Provinces changing hands per day | 30 | 188 | 169 | **~29** (captures + sacks) | — |
| Rebellions / dynasty extinctions per day | 67 / 2.4 | 69 / 10.2 | **64 / 5.8** | fewer |
| Landmark captures per day | — | — | **~23** | days-to-weeks per landmark |
| World eras (Legends / Golden / Ash / Twilight) | 11 / 1 / 88 / 0% | 16 / 61 / 22 / 1% | **40 / 30 / 18 / 13%** | all in use |

```mermaid
xychart-beta
    title "Typical war length, hours (target 12-48)"
    x-axis ["Original", "1st rebalance", "Phase 6"]
    y-axis "hours" 0 --> 12
    bar [0.7, 1.9, 4.3]
```

**What this means:**
- Story volume, realm count and eras are now on target.
- Phase 1 pacing (`tasks.md` 1.1–1.3): wars now run ~15 h, landmarks change hands ~1.2 times a day (was ~23), rebellions ~27 a day (was ~64), extinctions ~0.2 a day (was ~4).
- Single seeds vary a lot. Seed 1047162402 had 177 province captures in its first 8 hours, about 3× the average pace, because a hegemon rose early.

The subsections below are the **earlier** (first rebalance, `10c12c3`) analysis, kept for history.

### Before and after the first rebalance

| Measure | Before | After | Read |
| :--- | :--- | :--- | :--- |
| Factions alive (avg of 16 slots) | 15.8 | **12.0** | ✅ map no longer saturated |
| Largest realm (avg provinces) | 8.0 | **10.8** | ✅ empires can grow |
| Largest realm ever (100-seed median) | — | **44%** of the map (max 65%) | ✅ real empires rise and fall |
| Time with a hegemon on the map | ~0% | **4.1%** | ✅ |
| Hegemon coalitions per day | 0.01 | **0.22** | ✅ now fires |
| Succession partitions per day | 0 | **0.72** | ✅ now fires |
| Phoenix tribes (whole run) | 0 | 3 | rare, as intended |
| Provinces changing hands per day | 30 | **188** | ✅ wars move borders |
| Capitals sacked per day | 4.3 | **21** | ✅ |
| Dynasties extinguished per day | 2.4 | **10.2** | more churn |
| Wars active at once | 6.5 | **11.2** | ⚠ see "paper wars" |
| Typical war length | ~80 ticks (40 min) | **median 232 ticks (~1.9 h)** | ⚠ still far from 12–48 h |
| Events per day | 945 | **743** | ⚠ still above the 430–575 target |

### Seed 1000 over a week

```mermaid
xychart-beta
    title "Seed 1000 after rebalance"
    x-axis "tick (thousands)" [0.4, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20]
    y-axis "count" 0 --> 24
    line "factions alive" [7, 9, 11, 11, 12, 13, 12, 14, 14, 13, 13]
    line "largest realm" [13, 8, 20, 8, 8, 12, 12, 10, 8, 11, 10]
    line "wars active" [6, 4, 9, 9, 7, 14, 8, 15, 11, 16, 17]
```

The faction count now moves: it fell to 6 at tick 2,800 while one realm held 22 provinces (a hegemon), then recovered. Over the week it creeps up toward 13–14 and wars climb with it.

### War: borders move, but on a timer

```mermaid
xychart-beta
    title "How long wars last (after rebalance, 19,059 wars)"
    x-axis ["< 1 h", "1-3 h", "3-6 h", "6-12 h", "12-24 h", "> 24 h"]
    y-axis "% of wars" 0 --> 100
    bar [12.2, 81.1, 6.7, 0, 0, 0]
```

- Wars last longer and now take territory: **188 province captures a day against 129 war declarations** (before: 30 against 232).
- **No war in 140 simulated days ran past 6 hours.** 81% end between 1 and 3 hours. With `war_boredom_ticks = 200` plus a 1-in-6 roll each politics pulse, nearly every war ends on that clock, whatever is happening at the front.

### Paper wars from the new alliance call-to-arms

| | Count (20 seeds) |
| :--- | :--- |
| Wars started by an aggressor (AI or peace-boredom guard) | 8,423 |
| Allies joining a defender | **9,453** |
| Share of war-time between factions **with no shared border** | **41%** |

Each act of aggression now pulls in **~1.1 allies** on average, so more than half of all wars are defensive joins. Many of those allies can't reach the attacker: siege combat needs adjacent provinces, so they sit in a war with no front line until the 200-tick boredom clock ends it. Meanwhile they pay at-war army upkeep, refill garrisons at half speed, build exhaustion, and count toward the world's war total. This is the main reason "wars active" nearly doubled.

### Why wars start (aggressors only)

```mermaid
pie title War causes, aggressor declarations (8,423)
    "Zeal / heresy" : 23.4
    "Border fear" : 22.7
    "Gold / greed" : 21.2
    "Peace boredom" : 17.5
    "Grudge" : 6.1
    "Recent-win bias" : 5.7
    "Hegemon threat" : 3.3
```

✅ Fixed: before, 83% of wars said "recent victories." Now the explanations are spread out. Two catches remain:
- Almost all allied joins (9,119 of 9,453) are tagged *border fear*, so across **all** war events border fear is 62%. The Gazette will often say "border fear" about an ally that doesn't share a border with the enemy.
- A bold ruler's boldness term now inherits whatever cause the best target had. Boldness itself never appears as a reason.

### What factions choose

```mermaid
pie title Action choices after rebalance (1.20 M decisions)
    "Trade / Diplomacy" : 30.5
    "Festival / Reform" : 25.1
    "Fortify" : 21.5
    "Subvert / Spy" : 19.7
    "War / Raid" : 2.4
    "Expand" : 0.7
```

Close to before. Most wars come from *events* (rebellions, allied joins, the boredom guard, coalitions), not from rulers choosing war.

### Events per simulated day

```mermaid
xychart-beta
    title "Events per simulated day, after rebalance"
    x-axis ["Capture", "War", "Peace", "Battle", "Rebellion", "Ruler dies", "Plague", "Sack", "Relic", "Extinct", "Boom", "Schism"]
    y-axis "events / day" 0 --> 200
    bar [188, 129, 121, 101, 69, 35, 22, 21, 16, 10, 10, 5]
```

Province captures are now the most common event. At ~743/day the 1,920-slot ring holds about **2.6 days** of history (design target 3.3–4.4).

### World eras: the default moved from Ash to Golden

```mermaid
pie title Share of time in each world era, after rebalance
    "Golden Age" : 61.3
    "Age of Ash" : 22.2
    "Age of Legends" : 15.7
    "Twilight" : 0.8
```

Before: Ash 88%. Now Golden Age is the default. Its rule is "wars ≤ factions alive," and with ~11 wars among ~12 factions that is nearly always true. So the island usually reads as a **Golden Age during eleven simultaneous wars**. Twilight's threshold dropped to decadence ≥ 8 but it still almost never shows. Realms rarely exceed the new governing cap of 6+, so decadence stays near zero.

### The Gazette, three days running (seed 2026)

```text
EDITION #1  Golden Age | Ash & Plague
  Succession Splits Bastion of Gildangard as Concord of Khorisheim Rises at Redhold
  Briefs: Relic Forged · Relic Forged · Relic Forged
EDITION #2  Golden Age | Season of Zeal
  A New Epoch Dawns: The World Enters the Golden Age
  Briefs: Capital Sacked · Relic Forged · Relic Forged
EDITION #3  Golden Age | Sun & Drought
  Turn of the Wheel: Chroniclers Proclaim the Golden Age
  Briefs: Capital Sacked · Relic Forged · Relic Forged
```

Headlines now carry real political events (a succession split on day 1). The regional briefs, though, keep landing on *Relic Forged*. Ranking stories by rarity pushes the 188 captures a day off the page in favor of the ~16 relics. (The "24h map diff" line needs the UI driver's snapshot, so it isn't meaningful in this offline run.)

### Multi-island contact (Phase 3 soak)
Board A ran alone for 72 simulated hours, then a fresh Board B connected. All 10 pairs passed (original balance):
- Board B fast-forwarded 8,640 ticks of catch-up history, survived with 16 factions, and gained 0–3 tech boosts from contact.
- Over one contact day Board A received ~77 missions and ~75 plague/culture return fleets. That produced ~25 plague events and ~70 schisms on the elder island, so the Elder Shock works as designed.

---

## 12. Where the project stands

*Current as of `bb86640` (2026-11-28). Finished phases are archived in `history.md`; open work is in `tasks.md`.*

| Phase (original numbering, `history.md`) | Status |
| :--- | :--- |
| 0. Binary layouts, PRNG, fixed-point math | ✅ done |
| 1. Simulation engine + 100-seed soak harness | ✅ done (100/100 on current balance) |
| 2. PC map, story sifter, Gazette, tuning dashboard | ✅ done |
| 3. Virtual multi-board archipelago | ✅ done (10/10) |
| 4. C++ port, flash ring, USB/COBS + ESP-NOW transport | ✅ done; C++ ↔ JS parity on 5 golden seeds. The 24 h burn-in moved to the hardware validation phase, now in `history.md` |
| 5. Live RF entropy mixing, Gazette archive | ✅ done |
| 6. Pocket world: chronicle tape, exact recovery, simulation batch, storytelling | ✅ done in software; boot replay fixed on top (live order, muted TX, catch-up chunks, saved schedule, −32 KB RAM) |

| Open work (`tasks.md`) | What |
| :--- | :--- |
| **Phase 0. Hardware validation** | Flash the C5, prove power-cut recovery on real hardware, 24 h burn-in (heap, watchdog, tick time, battery draw) |
| **Phase 1. Pacing & readability** | Longer wars (window *and* slower sieges), landmarks that last days, less rebellion churn, realm-count decision, Gazette lineage naming, epithet variety |
| **Phase 2. Base station** | An always-on ESP32 on a wall charger collects the pocket board's tape over ESP-NOW, keeps the archive, hands over the time, and serves the dashboard over USB (§16) |
| **Phase 3. Networked replay parity** | JS catch-up order to match C++, timelapse replays packets, C++ sea-lane parity test, guard against old-world tape, never apply an unrecorded input |

### Status of the earlier review points

| # | Point (raised 2026-11-27/28) | Status now |
| :--- | :--- | :--- |
| 1 | Map saturated at 16 small realms; coalition / partition / phoenix unused | ✅ fixed: ~9 realms; coalitions and partitions fire |
| 2 | One era dominated (first Ash, then Golden) | ✅ fixed: all four eras in use |
| 3 | Wars too short; borders rarely moved | ✅ borders move; wars ~14.6 h median, up to ~2 days (`tasks.md` 1.1) |
| 4 | Alliances never defensive, then frontless "paper wars" | ✅ fixed: defensive allies must border the attacker (41% → 13%) |
| 5 | War causes all read "recent victories" | ✅ fixed |
| 6 | Event volume too high for the ring buffer | ✅ fixed: ~210/day (accepted, `tasks.md` 1.9), ring holds ~9 days |
| 7 | Gazette briefs dominated by *Relic Forged* | ✅ fixed: briefs carry sacks, battles, schisms |
| 8 | New: repeated epithets, slot-reuse naming in the Gazette | ✅ fixed: names by lineage (name ledger), epithets from each reign's rarest deeds (`tasks.md` 1.5–1.6) |

---

## 13. Direction

*Review from three angles (art director, game designer, architect), 2026-11-28. These are recommendations, not decisions.*

> [!NOTE]
> **Status (`bb86640`):** most of this section was built in Phase 6. Each table below now carries its status. What's still open lives in `tasks.md`.

### Verdict
Keep the simulation **deterministic**. Don't stir radio noise into its dice. The architecture from the original research was right. Where the build falls short of that research is **pacing and memory**, not randomness.

### The foundations are right

| Choice from the research | Verdict |
| :--- | :--- |
| Board simulates, PC tells the story | **Right.** It keeps the board tiny and lets the visuals and writing improve without reflashing. |
| 48 provinces as a graph, Voronoi map drawn on the PC | **Right.** The whole world fits in one 4 KB flash sector. |
| Integer-only math, one dice stream, bit-exact with C++ | **Right**, and proven by the C++ parity test. |
| Build in JS first, with a 100-seed soak harness | **Right.** It exposed every balance problem before hardware. |
| Personality-weighted AI with weighted dice and a recorded cause per decision | **Right.** A legible "why" is the heart of a chronicle. |
| Rules that favor a new board joining an old one, incl. Elder Shock | **Right**, and the most original idea in the project. |

### Deterministic core, entropy at the edges

```text
 ENTROPY AT THE EDGES                             DETERMINISTIC CORE
 ┌─────────────────────────┐    ┌───────────┐    ┌──────────────────┐
 │ seed at genesis       ✓ │    │ tick-     │    │ state + input    │
 │ radio packets         ✓ │──► │ stamped   │──► │ → next state     │
 │ RF noise → storms     ○ │    │ journal   │    │ one dice stream  │
 │ button / sensor omen  ○ │    │           │    │ replayable       │
 └─────────────────────────┘    └───────────┘    └────────┬─────────┘
  ✓ built   ○ suggested                                   ▼
                                                    events → Gazette
```

The principle: randomness can come in **from outside** as a named input, stamped with its tick and recorded. It should never be hidden inside the dice.

Why not mix radio noise into the dice (task T5.1 as written):
- **Every board is already unique.** A fresh board picks its seed from hardware noise (`firmware/main/main.cpp`). Two owners will never see the same world. "Same seed, same history" only happens when a seed is reused on purpose, and that's a feature: sharing seeds, replaying a great week, debugging a collapse.
- **Noise would make the history book contradict itself.** After a power cut a solo board rolls back up to an hour and replays it exactly, so everything the PC already printed still happened. With noise in the dice, the replayed hour comes out different, and the Gazette has published events that "never happened."
- **The shipped behavior would be the untested one.** The parity tests need noise switched off, so hardware would run a mode the 100-seed soak never checked.
- **Nobody can see the difference.** At one tick per 30 seconds no viewer ever sees the alternate timeline. What feels alive is surprise you can't predict, and the existing chaos already gives that.

Radio noise has a better home **as weather, not as dice.** Measure real channel interference and turn it into storms on the sea lanes. Each storm becomes a recorded input event that drives the existing "Shrouded in Storm" mechanic. A real-world quirk becomes something the viewer can see and read about.

### Two gaps in the "history never contradicts itself" promise

| Gap | Effect | Fix |
| :--- | :--- | :--- |
| Known peers (`ArchipelagoNode` peer table) aren't saved with the checkpoint | After a power cut, every neighbor triggers a fresh **First Contact**. That event is important enough (salience 12) to be written into the permanent Annals, so the Annals gain a duplicate entry every time the power drops. | Save peer board IDs and catch-up flags with the checkpoint. |
| Received packets since the last checkpoint aren't recorded | A rolled-back hour on a networked board replays differently from what the PC already printed. | Keep a small tick-stamped log of received packets and replay it after recovery. |

**Status:** ✅ both fixed. Neighbors and the fleet schedule are saved with each snapshot, and packets, noise words and temperatures are recorded on the chronicle tape and replayed in live order (`schemas.md` §5.4).

### Pacing: the world runs too fast for a daily check-in

```text
                0        1h       3h       6h       12h      24h      48h
                ▏────────▏────────▏────────▏────────▏────────▏────────▏
 wars (now)              █████████  81% of wars; none past 6 h
 reigns (now)                              █████████  ~8 h average
 design brief                                       ██████████████████
```

**Status:** since the Phase 1 rebalance, wars run a median ~14.6 h and up to ~2 days, inside the brief (`tasks.md` 1.1).

### The research's five check-in rules against the current build

| Rule | Status |
| :--- | :--- |
| 01 Human-speed pacing (arcs over 12–48 h) | 🟨 Wars ~14.6 h, inside the brief (`tasks.md` 1.1). Events fell to ~210/day, fewer and bigger, which the designer accepted (`tasks.md` 1.9). |
| 02 Morning Gazette | ✓ Built. Briefs now carry real politics, and editions add storylines, time stamps, epithets and obituaries. Epithet variety and slot-reuse naming fixed (`tasks.md` 1.5–1.6). |
| 03 Lasting map scars (ruins that successors fight over) | ✓ 4 landmarks live in the simulation and now change hands ~1.2 times a day, so holders keep them for days (`tasks.md` 1.2). |
| 04 Rare hidden events (rebel press, corsair league) | ✗ None built. These are where the sense of wonder comes from. |
| 05 Decline you can follow, act by act | 🟨 Coalitions and partitions fire; extinctions down to ~0.2/day, rebellions ~27/day (was ~64), still the most common big event (`tasks.md` 1.3). |

**Art direction: fewer, bigger, slower.** Twelve realms on 48 provinces looks like confetti on the map. Six to eight long-lived realms, wars that can last a day, and eras that mean something make a more readable piece. Today the era usually reads "Golden Age" during eleven simultaneous wars (§11).

### Recommended next steps

| # | Step | Area |
| :--- | :--- | :--- |
| 1 | ✅ **Commit** the rebalance and C++ port *(done: `10c12c3`, then `bb86640`)* | housekeeping |
| 2 | ✅ **Fix the reboot gaps:** save known peers with the checkpoint; record received packets between checkpoints | architecture |
| 3 | ✅ ~~Rewrite T5.1 as radio weather~~ *Superseded:* keep T5.1 noise mixing, but **record each noise word** *(done: `NOISE` tape records)* | architecture |
| 4 | 🟨 **Slow the world:** give each pair of factions its own war clock (today `war_ticks` is per faction); cap the map at ~8 living realms; aim for ~500 events/day; judge eras by wars per realm; let only allies that border the attacker join *(done, except war length: `tasks.md` 1.1)* | game design |
| 5 | 🟨 **Make memory part of the simulation:** keep ruins and relics in the world state so they matter in play, then add 3–5 rare hidden events. Unused space for small additions: 20 bytes in the header, 1 per faction, plus 448 spare bytes in the flash sector *(landmarks done; rare hidden events not started)* | game design / art |
| 6 | ✅ **Rebalance the Gazette:** keep one brief slot for the day's biggest border change so routine wars aren't always pushed out by relics *(outcome achieved: briefs no longer dominated by relics)* | art direction |

---

## 14. The World in Your Pocket

*Added 2026-11-28. Design notes for the project's real use case: a world you carry all day and check in on later.*

> [!NOTE]
> **Status (`bb86640`):** built in software as Phase 6. The chronicle tape (1.5 MB, not the 2 MB proposed below), exact recovery, saved neighbors, Long Night, temperature seasons, the clock mapper and the seed + tape timelapse all exist. Not yet proven on hardware (`history.md`, hardware validation). The timelapse was exact for solo boards only until Phase 3 (`history.md` 3.1–3.3); it now replays sea-lane packets and Genesis catch-up too.

### The idea
The appeal isn't randomness. It's that **this world lived through your day**. You carry a board around, and in the evening (or a week later) you open the Gazette or a timelapse to see what unfolded in your pocket. The inspirations are the Rick and Morty microverse battery and the French project Microcontrôland.

Determinism stays, but it stops meaning "fate" and starts meaning **"a faithful record of what this world went through."** Same seed + same day gives the same world. A different day gives a different world.

### The hardware, today and for the foreseeable future

| Have | Don't have (yet) |
| :--- | :--- |
| Seeed XIAO ESP32 board (the current build targets the ESP32-C5, 8 MB flash) | SD card |
| USB battery bank; sometimes the car's USB port | A readable battery level (the bank doesn't report its charge) |
| One or two neighbor boards over the sea lanes | A real-time clock that survives a power cut |
| The PC to dock with | A screen on the board (a LilyGO T-Dongle-S3 would add a small screen and a card slot later) |

Expect **a few power-offs a day**: unplugging, swapping between bank and car, the bank running flat. Two boards on the same bank lose power together.

### A day in the pocket

```text
        YOUR DAY                          THE POCKET WORLD
 08:00 ▏ unplugged from PC, onto bank    → a young king is crowned
 09:10 ▏ neighbor board in range         → foreign sails sighted
 12:30 ▏ bank → car, power blips         → THE LONG NIGHT falls
 12:31 ▏ back on                         → dawn; the court counts its dead
 15:00 ▏ neighbor out of range           → western sea shrouded in storm
 22:00 ▏ docked at the PC                → the Gazette is printed
```

### What a power cut did before Phase 6, and now

| What | Before Phase 6 | Now (`bb86640`) |
| :--- | :--- | :--- |
| World state | Rolled back up to 1 h to the last checkpoint | Snapshot + tape replay rebuilds it to within ~12 ticks of the cut |
| **Events (the story)** | **Lost unless already sent to the PC** (RAM only) | Saved on the chronicle tape as they happen |
| The lost hour | Replayed differently (noise not recorded) | Replays exactly: noise, packets and temperature are recorded |
| Neighbor boards | Forgotten; duplicate "First Contact" | Saved with the snapshot, along with the fleet schedule |
| Time | Unknown | Still unknown without an RTC; the PC anchors sessions on docking |

Before Phase 6, a few cuts a day meant losing most of each day's story. The tape fixes that, pending the hardware proof in `history.md` 0.1.

### The fix: internal flash as the chronicle tape

The build uses about 2.2 MB of the C5's 8 MB flash (bootloader, a 1.9 MB app slot holding a ~0.9 MB app, and a 256 KB snapshot ring). Several megabytes are free. Add one append-only **`chronicle`** partition:

```text
 0       1       2       3       4       5       6       7       8 MB
 ▏───────▏───────▏───────▏───────▏───────▏───────▏───────▏───────▏
 ██████████████████ app + snapshot ring (in use, ~2.2 MB)
                   ████████████████ chronicle tape (proposed, 2 MB)
                                   ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ free
```

| Record (appended as it happens) | Size | Per day (approx.) |
| :--- | :--- | :--- |
| Each HistEvent | 16 B | ~8–12 KB at 500–743 events/day |
| Each noise word used by T5.1 (every 12 ticks) | 8 B (tick + word) | ~2 KB |
| Each received sea-lane packet's payload | ~20–40 B | ~1–3 KB per neighbor |
| Session marker at boot ("the world woke up") | 8 B | a few |

That's about **15 KB a day**, so a 2 MB tape holds **4+ months** between docks. Flash supports appending to an already-erased sector without another erase, so wear is negligible: roughly one 4 KB erase every 6–8 hours. Docking at the PC copies the tape off, and the PC's acknowledgment lets the board clear it. This works the same over USB later, and the SD card becomes an optional bigger tape.

### Recovery after a power cut

```mermaid
flowchart LR
    BOOT[Power back on] --> LOAD[Load last<br/>hourly snapshot]
    LOAD --> REPLAY[Replay recorded noise words<br/>and packets up to the last<br/>tick on the tape]
    REPLAY --> SAME[World is exactly where<br/>it stopped, minus at most<br/>~12 ticks]
    SAME --> SKIP[Don't re-write events<br/>already on the tape]
    SKIP --> NIGHT[Write a Session marker<br/>+ THE LONG NIGHT event]
    NIGHT --> RUN[Resume ticking]
```

- Recording the noise words gives two things at once. Every board is unique, because the noise is real. Every history can be **replayed exactly** from seed + tape, because the noise is written down.
- The noise words also act as a **heartbeat**: the last one on the tape says how far the world had got (within 12 ticks, about 6 minutes).
- Save **known neighbors** in the snapshot too, so a reboot reconnects instead of re-announcing First Contact.

### What happens to the world while the power is off?

| Option | When | Lore |
| :--- | :--- | :--- |
| **The world sleeps** (default) | Board was alone | Time stops. On waking, a **Long Night** event: "the stars went out, and the realms held their breath." |
| **The world moved on** | A neighbor stayed powered | The existing catch-up rule fast-forwards to the neighbor's age: "you return to find the world changed." |

How often the power goes off can become part of the story: a day of many cuts could set the era (an "Age of Restless Nights").

### Real-world inputs that work on this hardware

| Input | Available now? | Effect in the pocket world |
| :--- | :--- | :--- |
| Power cuts / boot count | ✅ free | Long Night events; restless eras |
| Session length (uptime) | ✅ free | Long uninterrupted days → stable golden ages |
| Neighbor boards in range | ✅ built | Sea lanes open, close and reopen; reunion lore |
| T5.1 radio noise | ✅ built and recorded | Uniqueness |
| Radio weather (overheard Wi-Fi traffic, sampled hourly; replaced chip temperature in `tasks.md` 3.2) | 🟨 built, not yet on hardware | Seasons: busy airwaves = drought, quiet = ice |
| Wi-Fi networks nearby | 🟨 possible later | Busy city = trade and rumors. Scanning competes with ESP-NOW and costs power. |
| Battery level | ✗ bank doesn't report it | Later, with a LiPo on the XIAO battery pads |
| Real clock time | ✗ no RTC | See below |

### The clock caveat
Without a real-time clock, the board knows ticks, not hours. When you dock, the PC knows "now," so it can pin the **last power session** to real time exactly. Earlier sessions keep their order and length, but not their start times, because the gaps between them are unknown. So the Gazette can say "at 14:32, while you were in a meeting, Redhold fell" for the last session. For earlier ones it says "in the second waking of the day." Fixes for later:
- a neighbor that knows the time passes it on
- a small RTC module
- a phone sync

### Power notes for a battery bank
- **Power saving isn't urgent.** The simulation needs about a millisecond every 30 seconds; the always-on radio is the main draw. As a rough guess, a 10,000 mAh bank should run a XIAO for **a few days**. Measure it to be sure.
- **Bank auto-off.** Many banks switch themselves off when the draw is very low. An ESP32 sitting near idle may fall below that, which could explain some "random" power-offs. Look for a bank with a low-current / always-on mode. The always-on radio helps keep the draw up.

### Making it worth reading
The Gazette feels like garble mostly because there's **nothing to attach to**, not only because it's too fast:
1. **Real-time stamps** (where known): the single biggest "world in my pocket" effect.
2. **5–8 realms with identities**: colors, a motto, a nameable temperament.
3. **Named rulers with earned epithets** and obituaries.
4. **Storylines that carry across editions**: "Day 4 of the siege of Redhold."
5. **A nation to follow**, like a sports team; the Gazette leads with it.
6. **Places that last**: named citadels that change hands over weeks.
7. **Reunion lore** when a board comes back from the storm.

### Build order for pocket mode

| # | Step | Needs new hardware? |
| :--- | :--- | :--- |
| 1 | ✅ **Chronicle tape** partition: events, noise words, packets, session markers | No |
| 2 | ✅ **Exact recovery**: snapshot + tape replay, no duplicate events, neighbors saved *(hardware proof: `history.md` 0.1)* | No |
| 3 | ✅ **Long Night** event and the "world sleeps / world moved on" rule | No |
| 4 | ✅ **Dock sync**: PC copies the tape, acknowledges, board clears; PC rebuilds a **tick-by-tick timelapse** from seed + tape *(solo boards; networked: `history.md`, parity)* | No |
| 5 | ✅ **Temperature → seasons** | No |
| 6 | 🟨 **Pacing and identity**: slower world, 5–8 realms, named rulers, storylines (§13) *(identity done; war length and churn: `tasks.md` Phase 1)* | No |
| 7 | ⬜ Later: SD card, LiPo battery level, RTC, on-board screen (e.g. T-Dongle-S3) | Yes |

---

## 15. Cost Breakdown: Hardware and Firmware

*Added 2026-11-28. Estimates of what the §13–§14 suggestions cost on the board, from the ESP32-C5 build at the time (`firmware/build/tiny_civilizations.map`). Line counts are rough estimates.*

> [!NOTE]
> **Actuals after Phase 6 (`bb86640`):**
>
> | | Estimate | Actual |
> | :--- | :--- | :--- |
> | Firmware lines | ~800–1,200 | ~1,350 added (~975 in `main` + `transport`, ~375 in `sim_core`) |
> | JS simulation lines | — | ~270 |
> | PC (Gazette, driver, UI) lines | ~800–1,200 | ~1,320 |
> | Static RAM added | < 2 KB | +36 KB at first (a 32 KB boot-only replay buffer), removed by streaming the replay. Final: 226 KB of 321 KB HP SRAM used, ~95 KB free |
> | Tape partition | 2 MB | 1.5 MB (fits 4 MB boards too) |
>
> The catch-up watchdog risk below is fixed: catch-up runs in 50-tick chunks.

### Summary
Nearly everything that would make you care about the world runs **on the PC, not the board**. On the board, the proposals:
- add **under 2 KB of RAM**
- need **no change to the 3,648-byte `WorldState` layout**
- amount to roughly **800–1,200 new or changed firmware lines**

That's an extension of the current firmware, not a rewrite. The one large piece is the **chronicle tape** (§14), and most of the rest depends on it.

### Impact vs effort

```mermaid
quadrantChart
    title Emotional impact vs firmware effort
    x-axis Low effort --> High effort
    y-axis Low impact --> High impact
    quadrant-1 Big bets
    quadrant-2 Quick wins
    quadrant-3 Fill-ins
    quadrant-4 Later
    Real-time stamps: [0.25, 0.92]
    Chronicle tape: [0.75, 0.88]
    Slower wars: [0.3, 0.82]
    5-8 realms: [0.28, 0.78]
    Named rulers: [0.08, 0.74]
    Storylines: [0.1, 0.68]
    Follow a nation: [0.05, 0.6]
    Lasting places: [0.62, 0.55]
    Reunion lore: [0.22, 0.45]
    Temp seasons: [0.4, 0.35]
```

### Cost of each change

| Change | Where it lives | Board RAM | Saved data | Changes the simulation? | Firmware lines (rough) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Chronicle tape + exact recovery** (prerequisite) | board + PC | ~1 KB | 2 MB flash partition. Known neighbors (~270 B at 20 peers, ~110 B at 8) fit in the **432 reserved bytes** of each snapshot sector (`FlashCheckpointSector.reserved`) | no | 500–700 |
| Real-time stamps | mostly PC | 0 | 8 B session marker on the tape, plus a PC "set clock" command flag | no | ~50 |
| Slower wars (a war clock per pair of factions) | simulation | 0 | **0 B**: reuse the 6 truce-countdown bits of `truce_flags`, which sit unused during a war. Counting in 120-tick steps, they reach 63 h | yes | ~40 |
| 5–8 realms with identities | simulation + PC | 0 | 0 B: `name_seed`, `color_hue`, `ideology` and traits already exist; mottos and temperaments are derived on the PC | yes (tuning the rebellion caps) | ~20 |
| Named rulers, epithets, obituaries | PC | 0 | 0 B: `ruler_name_seed` exists; deeds come from the event log | no | 0 |
| Storylines across editions | PC | 0 | 0 B | no | 0 |
| Follow a nation | PC | 0 | 0 B. The PC must track lineage (slot + `name_seed` + `dynasty_gen`), because faction slots get reused after a nation dies | no | 0 |
| Places that last (they matter in play) | simulation + PC | 0 | 16 of the 20 spare header bytes (4 landmarks × region, kind, holder streak) | yes | ~150 |
| Reunion lore | sea-lane code | 0 | 0 B; one new event type (`REUNION`) | sea lanes only | ~30 |
| Temperature → seasons | board + simulation | ~0 | readings recorded on the tape as inputs | yes | ~80 |

- **Power:** none of these change current draw noticeably. The always-on radio dominates.
- **Flash:** the build uses ~2.2 MB of the C5's 8 MB. On a 4 MB board (e.g. a XIAO ESP32-C6), a 1 MB tape still holds about two months.

### Hardware headroom (current C5 build)

| | Size |
| :--- | :--- |
| Static RAM in use (code in IRAM 102 KB + data 24 KB + zeroed data 96 KB) | ~222 KB of 384 KB, before Wi-Fi buffers and task stacks |
| Simulation engine (world + 32 KB event ring) | 37 KB |
| Sea-lane node (mostly a 16 KB packet inbox) | 17.5 KB |
| USB transport | 8.8 KB |
| All proposals combined | **< 2 KB** |

Once the tape exists, the RAM event ring could drop to the 16 KB slim size (`TINYCIV_SLIM_EVENTS`) to win back memory, since the tape becomes the long-term store. That's optional.

> [!WARNING]
> **Catch-up and the watchdog.** When a board catches up to a neighbor, it runs up to 20,000 ticks in a single pass (`firmware/components/sim_core/src/archipelago.cpp:519`). It holds the world lock the whole time and never resets the 10-second task watchdog. Short gaps are fine. But §14's "world moved on while you were off" makes long catch-ups normal, and if a tick takes more than ~0.5 ms on the C5, the watchdog will reboot the board mid-catch-up. **Fix:** catch up in chunks, resetting the watchdog and releasing the lock between them (~15 lines). Measure the real tick time during the T4.5 burn-in.

### Size of the firmware change

```text
 FIRMWARE SOURCE TODAY  ~5,900 lines (excl. generated sdkconfig)
 sim_core   ████████████████████████████████████████  ~4,800
 transport  ██████                                     ~770
 main       ███                                        ~320

 PROPOSED NEW / CHANGED  ~800-1,200 lines
 tape+sync  ██████                                new component
 recovery   ██                                    main + transport
 sim rules  ███                                   mirrored in JS
 misc       █                                     clock, reunion, temp
```

On the PC side, expect a similar 800–1,200 lines across the Gazette, driver and UI. The timelapse is cheap because the JS engine already matches the C++ one bit for bit, including `mixEntropy`. The PC can re-run seed + tape to rebuild every tick of a day.

**The real cost is process, not code.** Every rule change has to land in both `src/sim/` (JS) and `firmware/components/sim_core/` (C++). Each then re-passes the parity test and the 100-seed soak, and the golden seeds are regenerated. That's why the simulation changes should be **one batch with a single update to `schemas.md` and the golden seeds**, not a series of small ones.

### Contract changes to make first (in `schemas.md`)

Per `AGENTS.md`, layouts and enums change in `schemas.md` before any code:
- new `EventType`s: `LONG_NIGHT`, `REUNION`, `LANDMARK_FOUNDED`, `LANDMARK_CHANGED_HANDS`
- the chronicle tape record format: event / noise word / packet / session marker / temperature
- a new wire frame for tape download (e.g. `TAPE_CHUNK = 0x06`), plus ACK flags for "clear tape" and "set clock"
- the 4-landmark block in the header's reserved bytes
- the meaning of `truce_flags` bits 0–5 while `AT_WAR` is set (war age)
- the persisted neighbor table inside `FlashCheckpointSector.reserved`

### Suggested work packages

| # | Package | Contents | Changes the simulation? |
| :--- | :--- | :--- | :--- |
| 1 | **Pocket foundation** (board + PC) | chronicle tape partition; exact recovery from snapshot + tape; neighbors saved in the snapshot's spare bytes; session markers + Long Night; dock sync (download, acknowledge, clear); chunked catch-up watchdog fix | no (adds inputs) |
| 2 | **Simulation batch** (one schema bump) | per-pair war clock; 5–8 realm cap; lasting places; reunion event; temperature seasons; then JS + C++ parity, golden seeds regenerated, soak re-run | yes |
| 3 | **PC storytelling** | real-time stamps; named rulers and epithets; storylines across editions; follow a nation; timelapse rebuilt from seed + tape | no |

Run them in order 1 → 2 → 3. Package 1 touches `firmware/` (including `sim_core` for neighbor saving and catch-up) and `src/ui/driver.js` for dock sync. Package 2 touches `src/sim/` and `sim_core`, so 1 and 2 overlap. The Gazette-only parts of 3 (`src/chronicler/`) can start alongside 1. Its UI parts overlap with 1's driver work.

---

## 16. The Base Station (Home Archive)

*Added 2026-11-28. Plan: `tasks.md` Phase 2.*

Instead of docking the pocket board over USB, a second ESP32 stays home on a USB wall charger, ideally in a printed case as a small art piece. Whenever the pocket board comes within radio range, it sends the base everything new on its tape. The base keeps the long-term archive, and the dashboard reads it whenever you open it. The PC doesn't have to run anything in the meantime.

```
 ┌──────────────┐  ESP-NOW, when home   ┌──────────────┐  USB, when   ┌──────┐
 │ pocket board │ ── new tape + snap ─► │ base station │ ◄─ you look ─► │  PC  │
 │  (the world) │ ◄── ack + clock ───── │ (archive,    │                │Gazette│
 └──────────────┘                       │  no world)   │                └──────┘
                                        └──────────────┘
```

**The base runs no world of its own.** It's an archive and a clock, not an island. Its packets carry their own tag ("TB", not the sea lanes' "TC"), so the pocket board never records them as simulation inputs, never treats the base as a neighbor, and the simulation is untouched. Determinism and replay are unaffected.

### What it buys

| | Today (USB dock) | With the base station |
| :--- | :--- | :--- |
| Getting the day off the board | plug into the PC, run the download | automatic when you walk in |
| Clock times in the Gazette | only since the last reboot | every homecoming anchors the clock (and 3.8 carries it back) |
| Long-term history | the board's 1.5 MB tape (~90 days of running) | ~6 MB on a XIAO C5 (≈ a year), or an SD card on a T-Dongle-S3 |
| PC | must be on to dock | only when you want to read |

Storage was never the tight limit. A day of tape measured on the real board is ~17 KB (about 200 events, 90 noise words, a few temperature and session records), so "days" here are real days of the board running. The base's value is no docking, a permanent archive, and real clock times.

### Cost

| Piece | Size | On the pocket board |
| :--- | :--- | :--- |
| Sync sender | ~400–600 lines in `firmware/main` and `transport`; `sim_core` untouched | ~1 KB RAM, ~15 KB code; under 1 s of radio a day (a full tape: about a minute) |
| Base station app | ~800–1,200 lines, reusing the radio, tape and USB code | — |
| Dashboard | ~none: the base speaks the same USB protocol, so "Connect ESP32" works on it | — |
| Optional Wi-Fi Gazette from the base | +~500 lines; the dashboard is ~505 KB and fits in its flash | — |

### Prerequisites found while planning
- **One fixed radio channel** (`history.md` 3.8, done). Lone boards used to hop channels in lockstep and could miss each other forever; now every board and the base sit on `TINYCIV_ESPNOW_CHANNEL` (default 1).
- **Check the packet tag before recording** (2.5). Every ESP-NOW frame the board hears was being written to the tape, even other devices' frames.
- **Handle sync in the radio task** (2.6). Radio frames are only read once per 30 s tick, which is too slow for a back-and-forth.

### Hardware
- A spare **XIAO ESP32-C5**: same chip and build as the pocket board, so the simplest start.
- A **LilyGO T-Dongle-S3**: arguably ideal. It plugs straight into a wall charger, its small screen can show the latest headline, and its SD slot gives a practically unlimited archive. It needs the S3 build target and a display driver.
- Power it from a **wall charger, not a PC port.** Many PCs cut USB power when they sleep. Wall chargers don't auto-switch-off the way battery banks can.

---

## 17. Ideas (not planned)

*Parked 2026-11-28. Nothing here is in `tasks.md`. Revisit after living with the base station and reading a few worlds' Gazettes.*

### The world senses your day
Today's outside inputs are real but carry no meaning: radio noise is pure dice, and radio weather only nudges the seasons. The world would feel more alive in your pocket if what it senses meant something, so its history reflected your day. Each signal would be recorded on the tape like noise and radio weather, so replay still works.

| Your day | The world |
| :--- | :--- |
| Many Wi-Fi networks around (downtown) | ports boom, trade and rumors spread |
| Many Bluetooth devices nearby (crowds) | unrest, festivals, plague risk |
| Quiet, no networks (home, outdoors) | calm years, harvests, stability |
| Night (clock from the base station) | armies camp, intrigue rises |
| On the battery bank vs plugged in | a voyage season vs a harbor season |

The goal is a Gazette line like "while you were downtown at 2 PM, the Free Ports grew rich and declared war". Cost: Wi-Fi and BLE scans in the firmware, which briefly compete with ESP-NOW and use some power, plus one batch of simulation rules (JS + C++, golden seeds, soak).

---

### Where things live (for reference)

| Topic | File |
| :--- | :--- |
| Faction decision-making | `src/sim/ai.js` |
| Economy, sieges, politics, rebellion, coalitions, eras | `src/sim/engine.js` |
| Island and starting factions | `src/sim/worldgen.js` |
| Multi-board contact | `src/sim/archipelago.js` |
| Story sifting / Gazette / names | `src/chronicler/` |
| Tuning numbers | `balance.json` |
| Original design brief | `architecture.md`, `docs/esp32_tiny_civilizations_design_playbook.html` |
