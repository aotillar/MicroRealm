/**
 * Name ledger: which realm held each faction slot, and when (tasks.md 1.5).
 *
 * A dead realm's slot is reused by the next rebellion, so naming an old event
 * from the *current* WorldState gives it the new occupant's name. The ledger
 * watches the WorldState as the world runs (or replays) and keeps, per slot,
 * the identity fields that names are built from. `viewAt(stateView, tick)`
 * returns a stateView-like object whose name getters answer as of that tick,
 * so the existing name functions (`getFactionName`, `getMonarchTitleAndName`)
 * work unchanged.
 *
 * PC-only. It never touches the simulation.
 */
import { FACTION_COUNT } from '../sim/constants.js';

const MAX_ENTRIES_PER_SLOT = 256;

function readEntry(stateView, f, tick) {
  return {
    fromTick: tick,
    nameSeed: stateView.getFactionNameSeed(f) >>> 0,
    ideology: stateView.getFactionIdeology(f),
    rulerSeed: stateView.getFactionRulerNameSeed(f) >>> 0,
    dynastyGen: stateView.getFactionDynastyGen(f),
    aliveFlags: stateView.getFactionAliveFlags(f),
  };
}

function sameIdentity(a, b) {
  return (
    a.nameSeed === b.nameSeed &&
    a.ideology === b.ideology &&
    a.rulerSeed === b.rulerSeed &&
    a.dynastyGen === b.dynastyGen &&
    a.aliveFlags === b.aliveFlags
  );
}

export class NameLedger {
  constructor() {
    this.reset();
  }

  reset() {
    /** @type {Array<Array<ReturnType<typeof readEntry>>>} */
    this.slots = Array.from({ length: FACTION_COUNT }, () => []);
    this.lastTick = -1;
  }

  /**
   * Record any slot whose identity changed. Call after every step (or every
   * snapshot, for a board that only sends snapshots). Events stamped with this
   * tick resolve to what is observed here.
   */
  observe(stateView) {
    if (!stateView) return;
    const tick = stateView.getTick() >>> 0;
    if (tick < this.lastTick) this.reset(); // a new or rewound world
    const first = this.lastTick < 0;
    this.lastTick = tick;
    for (let f = 0; f < FACTION_COUNT; f++) {
      const list = this.slots[f];
      const cur = readEntry(stateView, f, first ? 0 : tick);
      const prev = list[list.length - 1];
      if (prev && sameIdentity(prev, cur)) continue;
      // A realm that died keeps its name until a new one takes the slot.
      if (prev && (cur.aliveFlags & 0x01) === 0 && cur.nameSeed === prev.nameSeed) continue;
      list.push(cur);
      if (list.length > MAX_ENTRIES_PER_SLOT) list.shift();
    }
  }

  /** The identity a slot had at `tick`, or null if the ledger never saw it. */
  entryAt(f, tick) {
    const list = this.slots[f];
    if (!list || list.length === 0) return null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].fromTick <= tick) return list[i];
    }
    return list[0];
  }

  /**
   * A stateView whose name getters answer as of `tick`; everything else comes
   * from the live `stateView`.
   */
  viewAt(stateView, tick) {
    const at = (f) => (f >= 0 && f < FACTION_COUNT ? this.entryAt(f, tick) : null);
    return Object.assign(Object.create(stateView), {
      getFactionNameSeed: (f) => at(f)?.nameSeed ?? stateView.getFactionNameSeed(f),
      getFactionIdeology: (f) => at(f)?.ideology ?? stateView.getFactionIdeology(f),
      getFactionRulerNameSeed: (f) => at(f)?.rulerSeed ?? stateView.getFactionRulerNameSeed(f),
      getFactionDynastyGen: (f) => at(f)?.dynastyGen ?? stateView.getFactionDynastyGen(f),
      getFactionAliveFlags: (f) => at(f)?.aliveFlags ?? stateView.getFactionAliveFlags(f),
    });
  }
}

/** `viewAt` when a ledger is present, else the live view (old behavior). */
export function namesAt(ledger, stateView, tick) {
  return ledger ? ledger.viewAt(stateView, tick) : stateView;
}
