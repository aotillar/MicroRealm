<p align="center">
  <img src="docs/images/microrealm-banner.png" alt="MicroRealm" width="720">
</p>

<p align="center"><b>A tiny fantasy world that lives on a microcontroller, runs for months, and writes its own newspaper.</b></p>

---

MicroRealm is a zero-player history simulator. Each **island** is a small ESP32 board running a world of
48 provinces and a handful of rival realms. No one plays it. Realms tax, build walls, declare wars, lay
sieges, sign peace, split apart, rebel, catch plagues, crown heirs, and slowly drift in culture and faith,
one step every 30 seconds, all day and all night. You leave it running and check back later to find out
what happened.

When islands sit near each other they find each other over radio (ESP-NOW). They make first contact, send
expeditions and trade fleets, and pass on plagues and strange new faiths. A **base station** board
collects every island's history, and a browser dashboard on the PC rebuilds it into a map, charts,
dynasties and a daily **Morning Gazette**.

<p align="center">
  <img src="docs/images/dashboard.png" alt="The dashboard: the island map beside the Morning Gazette" width="100%">
</p>

## What you get to read

The PC side turns the raw history into something you can follow:

- **The map:** provinces, capitals, rivers, sea portals and landmarks, with the last 24 hours' border changes outlined.
- **The Morning Gazette:** a lead story with its chain of causes ("How it came to this"), why each war started,
  how each siege fell, regional briefs, a power ranking, relics, obituaries, and questions to watch. It's
  written from grammars, not a language model, so every word traces back to something that happened.
- **Back issues and charts:** every past day's paper, rebuilt on demand, and who held the island hour by hour.
- **Realm biographies:** each realm's rise and fall, its wars, its offshoots and every ruler of its line.

<p align="center">
  <img src="docs/images/who-holds-the-island.png" alt="Who holds the island: provinces per realm over 30 days" width="49%">
  <img src="docs/images/realm-biography.png" alt="A realm's biography and dynasty" width="49%">
</p>

<p align="center">
  <img src="docs/images/gazette-briefs.png" alt="Regional briefs, power rankings, relics and obituaries" width="60%">
</p>

*Screenshots from a 30-day world simulated on the desktop with the same rules the boards run.*

## The hardware

<p align="center">
  <img src="docs/images/boards-case.jpg" alt="An island in its 3D-printed case, with the MicroRealm emblem on the lid" width="32%">
  <img src="docs/images/boards-xiao-c5.jpg" alt="A Seeed XIAO ESP32-C5 island with its antenna" width="32%">
  <img src="docs/images/boards-wroom.jpg" alt="A classic ESP32-WROOM dev board island" width="32%">
</p>

<p align="center"><i>An island in its 3D-printed case, a XIAO ESP32-C5, and a classic ESP32-WROOM board.</i></p>

- **Islands:** any Wi-Fi ESP32. Mine are a Seeed XIAO ESP32-C5 and two classic ESP32-WROOM dev boards.
  The S3 and C6 are supported too. Each island runs on a USB battery bank or a wall plug.
- **Base station:** one classic ESP32 that stays on the desk. It listens for nearby islands, keeps
  each one's history, and hands it all to the PC over USB.

An island keeps its world in flash and writes a snapshot every hour, so a pulled plug costs at most an
hour. When it wakes up, a "Long Night" passes in its history.

## How it works

- **Deterministic core.** The whole world is a 3,648-byte state stepped by integer-only rules: no floats,
  no heap, one dice stream. The JavaScript simulation (`src/sim/`) and the C++ firmware
  (`firmware/components/sim_core/`) agree bit for bit, and the tests check that.
- **Every world is unique, and every world replays exactly.** Uniqueness comes from outside: a random
  seed, live radio noise stirred into the dice, how busy the local Wi-Fi is, and packets from other
  islands. Each input is written to an append-only **tape** in flash *before* it's applied, so
  seed + tape rebuilds any moment of a world's history on the PC, tick for tick.
- **Rules, not scripts.** Nothing is timed to make a story happen. Empires grow by conquest and rot from
  it, coalitions rise against whoever gets too big, truces last as long as the exhausted side needs,
  conquered land slowly takes on its conqueror's culture, and realms break apart when their legitimacy fails.
  An empire may hold half the island for as long as the rules let it, but it can always fall.
- **Human-speed time.** One step is 30 seconds. A ruler ages a year every 12 minutes, so a real day is
  about 120 years of history, and a war lasts hours.

More detail: [architecture.md](architecture.md) (system design), [schemas.md](schemas.md) (every byte
layout), [docs/civilization-interactions-overview.md](docs/civilization-interactions-overview.md)
(how the realms interact, in prose), [history.md](history.md) (how the project got here) and
[tasks.md](tasks.md) (what's next).

## Try it without a board

You need [Node.js](https://nodejs.org) 20+ and Python 3. Nothing to install from npm.

```sh
git clone https://github.com/aotillar/MicroRealm.git
cd MicroRealm

# Simulate a world on the desktop, the way a board would (takes a few seconds)
npm run world -- --days 7 --save first

# Open the dashboard (Chrome or Edge), then load the world you just made
python -m http.server 8000
#   http://localhost:8000/?world=worlds/first.json
```

The dashboard can also run a world live in the browser: open http://localhost:8000 and press **Play**
(the driver menu at the top right is set to `LocalSimDriver`). On Windows, `gazette.bat` starts the server
and opens the page.

## Flash a board

Building the firmware needs [ESP-IDF 5.5](https://docs.espressif.com/projects/esp-idf/en/v5.5/). On Windows,
`espciv.cmd` loads the ESP-IDF environment itself:

```sh
espciv list                          # boards on USB
espciv flash --port COM5 --fresh     # an island: detects the chip, builds, erases, flashes
espciv flash --base --port COM6      # the base station
espciv pull --port COM6              # every island's history from the base, into worlds/
```

Then open `http://localhost:8000/?world=worlds/island-<board>-<seed>.json`, or press **Connect ESP32** in
the dashboard with the base plugged in and pick an island.

## Tests

```sh
npm test                    # unit tests, C++/JS parity, exact replay of real hardware tapes
npm run soak                # 100 worlds x 20,000 steps against the world's invariants
npm run soak:archipelago    # pairs of islands meeting over the sea
```

The C++ parity test needs `g++` (C++17) on the path; without it that one test fails.

## Repository layout

| Path | What's there |
| :--- | :--- |
| `src/sim/` | The simulation in JavaScript: the reference the firmware matches |
| `src/chronicler/` | Story sifting and the Morning Gazette |
| `src/map/`, `src/ui/`, `index.html` | The dashboard: map, charts, tapes, Web Serial |
| `firmware/` | The island firmware (ESP-IDF, C++17) |
| `firmware_base/` | The base station firmware |
| `scripts/` | `espciv` board tool, desktop worlds, soak tests, balance research bench |
| `tests/` | Node tests, including parity and hardware tape replays |
| `balance.json` | Every tuning number, shared by JS and C++ |

## Status

A hobby project, in active development. The simulation, firmware, base station and dashboard all work,
and three islands and a base run on my desk. Next up is making a month of history easier to read:
better long-range timelines, and climate driven by the radio traffic around each board.

Built with [Claude Code](https://claude.com/claude-code).

## License

[MIT](LICENSE)
