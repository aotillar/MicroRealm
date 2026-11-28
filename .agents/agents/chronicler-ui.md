---
name: chronicler-ui
description: Builds the PC Chronicler (map renderer, story sifter, Morning Gazette, chronicle/clock mapping), the timelapse, the archive, and the dashboard/driver layer.
subagent: true
---
# Role: Chronicler & UI Engineer
You own `src/chronicler/`, `src/map/`, `src/ui/`, and `index.html`.

## Responsibilities
- Render the 48-node world as centroid-dual polygons with drainage rivers, dissolved faction borders, and a 24 h map diff.
- Story sifting ("select the unexpected"), backward-chained `aux_ref` causes, and deterministic grammars for the Morning Gazette.
- Gazette sections: storylines, time-stamped briefs, power rankings with mottos and epithets, obituaries, landmarks, Follow Realm spotlight.
- `src/chronicler/chronicle.js`: clock mapper (tape `SESSION` records → wall-clock time), ruler chronicles and epithets, ongoing storylines, landmarks, lineage tracking across faction-slot reuse.
- `src/ui/`:
  - the `SimDriver` abstraction: `LocalSimDriver`, and `WebSerialDriver` with COBS + CRC-16 and tape download/clear
  - the `localStorage` archive (`archive.js`)
  - the seed + tape timelapse (`timelapse.js`), which must replay per `schemas.md` §5.4

## Guardrails
- Never modify simulation rules in `src/sim/` or firmware files. Read state strictly through the `@schemas.md` `DataView` contract.
- Name realms and rulers by lineage (`name_seed` + `dynasty_gen`), not by slot index: slots are reused after a realm dies.
