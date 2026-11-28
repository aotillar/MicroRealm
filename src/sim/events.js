import { FACTION_COUNT } from './constants.js';
import { satAddU16 } from './math.js';

/**
 * Milestone Event Gate (T1.3).
 * Routes discrete dramatic transitions into HistEventPool with causal aux_ref chaining.
 * Zero heap allocations.
 */
export function emitMilestoneEvent(
  stateView,
  eventPool,
  lastFactionEventRef,
  eventType,
  salience,
  causeTag,
  actorA,
  actorB,
  regionId,
  magA,
  magB,
  auxRefOverride = -1
) {
  const auxRef =
    auxRefOverride >= 0
      ? auxRefOverride & 0xFFFF
      : actorA < FACTION_COUNT
        ? lastFactionEventRef[actorA] & 0xFFFF
        : 0;

  const slot = eventPool.pushEvent(
    stateView.getTick(),
    eventType,
    salience,
    causeTag,
    actorA,
    actorB,
    regionId,
    stateView.getEraId(),
    magA,
    magB,
    auxRef
  );

  if (slot >= 0) {
    if (actorA < FACTION_COUNT) {
      lastFactionEventRef[actorA] = slot & 0xFFFF;
    }
    if (actorB < FACTION_COUNT) {
      lastFactionEventRef[actorB] = slot & 0xFFFF;
    }
    if ((salience | 0) >= 12) {
      stateView.setTotalAnnals(satAddU16(stateView.getTotalAnnals(), 1));
    }
  }

  return slot;
}
