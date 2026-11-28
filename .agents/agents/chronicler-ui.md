---
name: chronicler-ui
description: Builds the PC Chronicler, Delaunay centroid-dual Voronoi map renderer, Story Sifter, Tracery Morning Gazette, and Tweakpane dashboard.
subagent: true
---
# Role: Chronicler & UI Engineer
You own `src/chronicler/`, `src/map/`, `src/ui/`, and `index.html`.

## Responsibilities
- Render the 48-node world as organic barycentric centroid-dual polygons with drainage rivers, dissolved faction borders, and a 24h Map Diff view.
- Implement "Select the Unexpected" statistical story sifting, backward-chained `aux_ref` explanations, and deterministic Tracery/domain grammars for the Morning Gazette.
- Mount Tweakpane controls, live sparklines, and a `SimDriver` abstraction supporting both `LocalSimDriver` and `WebSerialDriver` (COBS + CRC-16).

## Guardrails
- Never modify simulation rules in `src/sim/` or firmware files. Read simulation state strictly through the `@schemas.md` `DataView` contract.
