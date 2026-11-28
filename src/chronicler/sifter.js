import {
  FACTION_COUNT,
  FACTION_NONE,
  CauseTag,
  EventType,
  FactionAliveFlags,
} from '../sim/constants.js';

export const StoryArchetype = Object.freeze({
  BETRAYAL: 'Betrayal',
  VENGEANCE: 'Vengeance',
  PYRRHIC_VICTORY: 'Pyrrhic Victory',
  GIANT_SLAYER: 'Giant-Slayer',
  ERA_SHIFT: 'Era Shift',
  PARTITION: 'Confederate Partition',
  COALITION: 'Hegemon Coalition',
  CAPITAL_SACK: 'Capital Sacked',
  PLAGUE: 'Plague Outbreak',
  PHOENIX: 'Phoenix Rising',
  RELIC: 'Relic Forged',
  EXTINCTION: 'Dynasty Extinct',
  SCHISM: 'Religious Schism',
  SUCCESSION: 'Royal Succession',
  CONQUEST: 'Frontier Conquest',
  REBELLION: 'Separatist Uprising',
  DISCOVERY: 'Tech & Discovery',
  RESOURCE_SHIFT: 'Resource Fortune',
  WAR_OUTBREAK: 'War Outbreak',
  PEACE_TREATY: 'Peace Accord',
  LONG_NIGHT: 'The Long Night',
  REUNION: 'Sea-Lane Reunion',
  LANDMARK: 'Historic Landmark',
});

const LANDMARK_ARCHETYPES = Object.freeze({
  [EventType.ERA_SHIFT]: StoryArchetype.ERA_SHIFT,
  [EventType.CONFEDERATE_PARTITION]: StoryArchetype.PARTITION,
  [EventType.HEGEMON_COALITION]: StoryArchetype.COALITION,
  [EventType.CAPITAL_SACKED]: StoryArchetype.CAPITAL_SACK,
  [EventType.PLAGUE_OUTBREAK]: StoryArchetype.PLAGUE,
  [EventType.PHOENIX_TRIBE_BORN]: StoryArchetype.PHOENIX,
  [EventType.RELIC_FORGED]: StoryArchetype.RELIC,
  [EventType.DYNASTY_EXTINCT]: StoryArchetype.EXTINCTION,
  [EventType.RELIGIOUS_SCHISM]: StoryArchetype.SCHISM,
  [EventType.MONARCH_DEATH]: StoryArchetype.SUCCESSION,
  [EventType.PROVINCE_CAPTURED]: StoryArchetype.CONQUEST,
  [EventType.REBELLION_ERUPTED]: StoryArchetype.REBELLION,
  [EventType.TECH_REVERSE_ENGINEERED]: StoryArchetype.DISCOVERY,
  [EventType.RESOURCE_BOOM]: StoryArchetype.RESOURCE_SHIFT,
  [EventType.RESOURCE_BUST]: StoryArchetype.RESOURCE_SHIFT,
  [EventType.WAR_DECLARED]: StoryArchetype.WAR_OUTBREAK,
  [EventType.PEACE_SIGNED]: StoryArchetype.PEACE_TREATY,
  [EventType.LONG_NIGHT]: StoryArchetype.LONG_NIGHT,
  [EventType.REUNION]: StoryArchetype.REUNION,
  [EventType.LANDMARK_FOUNDED]: StoryArchetype.LANDMARK,
  [EventType.LANDMARK_CHANGED_HANDS]: StoryArchetype.LANDMARK,
});

function pairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Extract chronological HistEvent records from the rolling ring buffer.
 * Handles ring wrap cleanly via rollingHead and rollingCount.
 * @param {import('../sim/state.js').HistEventPool} eventPool
 * @param {number} [sinceTick=0]
 */
export function extractEventsFromPool(eventPool, sinceTick = 0) {
  if (!eventPool || eventPool.rollingCount === 0) {
    return [];
  }

  const cap = eventPool.rollingCapacity;
  const count = eventPool.rollingCount;
  const head = eventPool.rollingHead;
  const oldest = (head - count + cap) % cap;
  const out = [];

  for (let i = 0; i < count; i++) {
    const slot = (oldest + i) % cap;
    const ev = eventPool.readRollingEvent(slot);
    if (ev.eventType === 0) continue;
    if (ev.tick < sinceTick) continue;
    ev.slot = slot;
    out.push(ev);
  }

  return out;
}

/**
 * Extract permanent landmark events from the Annals tier.
 * @param {import('../sim/state.js').HistEventPool} eventPool
 */
export function extractAnnalsFromPool(eventPool) {
  if (!eventPool || eventPool.annalsCount === 0) {
    return [];
  }
  const out = [];
  for (let i = 0; i < eventPool.annalsCount; i++) {
    const ev = eventPool.readAnnalsEvent(i);
    if (ev.eventType === 0) continue;
    ev.slot = i;
    ev.isAnnals = true;
    out.push(ev);
  }
  return out;
}

/**
 * Follow aux_ref links backward in the rolling ring to reconstruct causal lineage.
 * Guards against empty slots, future ticks (wrapped slots), and cycles.
 * @param {import('../sim/state.js').HistEventPool} eventPool
 * @param {object} event
 * @param {number} [maxDepth=4]
 */
export function buildCausalChain(eventPool, event, maxDepth = 4) {
  if (!eventPool || !event || maxDepth <= 0) {
    return [];
  }
  const chain = [];
  const visited = new Set();
  if (typeof event.slot === 'number') {
    visited.add(event.slot);
  }

  let cur = event;
  for (let depth = 0; depth < maxDepth; depth++) {
    const auxSlot = cur.auxRef;
    if (
      typeof auxSlot !== 'number' ||
      auxSlot < 0 ||
      auxSlot >= eventPool.rollingCount ||
      auxSlot >= eventPool.rollingCapacity ||
      visited.has(auxSlot)
    ) {
      break;
    }

    const parent = eventPool.readRollingEvent(auxSlot);
    if (parent.eventType === 0 || parent.tick > cur.tick) {
      break;
    }

    // Slot 0 is also the initial sentinel in _lastFactionEvent; verify continuity if auxSlot === 0
    if (auxSlot === 0) {
      if (cur.actorA >= FACTION_COUNT) {
        break;
      }
      const sharesActor =
        (parent.actorA < FACTION_COUNT &&
          (parent.actorA === cur.actorA || parent.actorA === cur.actorB)) ||
        (parent.actorB < FACTION_COUNT &&
          (parent.actorB === cur.actorA || parent.actorB === cur.actorB));
      const sharesRegion =
        cur.regionId !== 0xFF && parent.regionId === cur.regionId;
      if (!sharesActor && !sharesRegion) {
        break;
      }
    }

    parent.slot = auxSlot;
    chain.push(parent);
    visited.add(auxSlot);
    cur = parent;
  }

  return chain;
}

/**
 * Scan events and rank microstories via "Select the Unexpected" (inverse archive frequency * salience).
 * Detects Betrayal, Vengeance, Pyrrhic Victory, Giant-Slayer, plus landmark event arcs.
 * @param {Array<object>} events
 * @param {import('../sim/state.js').WorldStateView} stateView
 * @param {import('../sim/state.js').HistEventPool} [eventPool]
 * @param {object} [options]
 */
export function siftMicrostories(events, stateView, eventPool = null, options = {}) {
  const windowEvents = Array.isArray(events) ? events : [];
  const archiveEvents =
    options.archiveEvents ??
    (eventPool ? extractEventsFromPool(eventPool, 0) : windowEvents);

  // Track historical pair/actor context chronologically across the archive + window
  const recentPeaceByPair = new Map();
  const lastAggressionAgainst = new Map(); // `${victim}:${aggressor}` -> event
  const recentCostlyWar = new Map(); // factionId -> event
  const totalArchiveEvents = Math.max(1, archiveEvents.length);

  // Pre-seed context from archive events preceding the window
  const firstWindowTick = windowEvents.length > 0 ? windowEvents[0].tick : 0;
  for (let i = 0; i < archiveEvents.length; i++) {
    const ev = archiveEvents[i];
    if (ev.tick >= firstWindowTick) break;
    updateContextMaps(ev, recentPeaceByPair, lastAggressionAgainst, recentCostlyWar);
  }

  const patternCounts = Object.create(null);
  const bumpCount = (key) => {
    patternCounts[key] = (patternCounts[key] ?? 0) + 1;
  };

  // Count archive-wide baseline frequencies for landmark types & microstory signatures
  for (let i = 0; i < archiveEvents.length; i++) {
    const ev = archiveEvents[i];
    const lm = LANDMARK_ARCHETYPES[ev.eventType];
    if (lm) bumpCount(lm);
  }

  const rawCandidates = [];

  for (let i = 0; i < windowEvents.length; i++) {
    const ev = windowEvents[i];
    const a = ev.actorA;
    const b = ev.actorB;
    const hasBothFactions = a < FACTION_COUNT && b < FACTION_COUNT && a !== b;
    let detectedArchetype = false;

    // 1. Betrayal: War or capital sack breaking recent peace/treaty or sibling partition turncoat
    if (
      hasBothFactions &&
      (ev.eventType === EventType.WAR_DECLARED ||
        ev.eventType === EventType.CAPITAL_SACKED ||
        ev.eventType === EventType.PROVINCE_CAPTURED)
    ) {
      const pk = pairKey(a, b);
      const priorPeace = recentPeaceByPair.get(pk);
      const peaceWindow = ev.tick - (priorPeace ? priorPeace.tick : -99999);
      const greedyReversal =
        ev.causeTag === CauseTag.GOLD_GREED && priorPeace !== undefined;
      if (priorPeace && peaceWindow >= 0 && (peaceWindow <= 900 || greedyReversal)) {
        rawCandidates.push({
          archetype: StoryArchetype.BETRAYAL,
          event: ev,
          relatedEvent: priorPeace,
          isMicrostory: true,
          archetypeBonus: 1.55,
        });
        bumpCount(StoryArchetype.BETRAYAL);
        detectedArchetype = true;
      }
    }

    // 2. Vengeance: Actor A strikes back at Actor B after prior defeat/loss/aggression
    if (
      hasBothFactions &&
      (ev.eventType === EventType.WAR_DECLARED ||
        ev.eventType === EventType.DECISIVE_BATTLE ||
        ev.eventType === EventType.PROVINCE_CAPTURED ||
        ev.eventType === EventType.CAPITAL_SACKED)
    ) {
      const priorHurt = lastAggressionAgainst.get(`${a}:${b}`);
      if (
        (priorHurt && priorHurt.tick < ev.tick) ||
        ev.causeTag === CauseTag.GRUDGE
      ) {
        rawCandidates.push({
          archetype: StoryArchetype.VENGEANCE,
          event: ev,
          relatedEvent: priorHurt ?? null,
          isMicrostory: true,
          archetypeBonus: 1.48,
        });
        bumpCount(StoryArchetype.VENGEANCE);
        detectedArchetype = true;
      }
    }

    // 3. Pyrrhic Victory: Decisive victory or capture with severe casualties/exhaustion
    if (
      ev.eventType === EventType.DECISIVE_BATTLE ||
      ev.eventType === EventType.PROVINCE_CAPTURED ||
      ev.eventType === EventType.CAPITAL_SACKED ||
      (ev.eventType === EventType.PEACE_SIGNED &&
        ev.causeTag === CauseTag.WAR_EXHAUSTION)
    ) {
      const aExhaust = a < FACTION_COUNT ? stateView.getFactionWarExhaustion(a) : 0;
      const aManpower = a < FACTION_COUNT ? stateView.getFactionManpower(a) : 999;
      const highCasualties =
        (ev.eventType === EventType.DECISIVE_BATTLE && ev.magA >= 45) ||
        (ev.eventType === EventType.PROVINCE_CAPTURED && (aExhaust >= 70 || aManpower < 260)) ||
        (ev.eventType === EventType.PEACE_SIGNED &&
          ev.causeTag === CauseTag.WAR_EXHAUSTION &&
          recentCostlyWar.has(a));

      if (highCasualties) {
        rawCandidates.push({
          archetype: StoryArchetype.PYRRHIC_VICTORY,
          event: ev,
          relatedEvent: recentCostlyWar.get(a) ?? null,
          isMicrostory: true,
          archetypeBonus: 1.45,
        });
        bumpCount(StoryArchetype.PYRRHIC_VICTORY);
        detectedArchetype = true;
      }
    }

    // 4. Giant-Slayer: Smaller/underdog/rebel realm defeats or strikes a Hegemon or giant
    if (
      hasBothFactions &&
      (ev.eventType === EventType.DECISIVE_BATTLE ||
        ev.eventType === EventType.PROVINCE_CAPTURED ||
        ev.eventType === EventType.CAPITAL_SACKED ||
        ev.eventType === EventType.WAR_DECLARED ||
        ev.eventType === EventType.HEGEMON_COALITION)
    ) {
      const regsA = stateView.getFactionNumRegions(a);
      const regsB = stateView.getFactionNumRegions(b);
      const bFlags = stateView.getFactionAliveFlags(b);
      const bIsHegemon = (bFlags & FactionAliveFlags.HEGEMON) !== 0;
      const isDavidVsGoliath =
        (ev.eventType !== EventType.HEGEMON_COALITION &&
          ((bIsHegemon && regsA < regsB) ||
            (regsB >= regsA * 2 && regsB >= 6) ||
            (ev.causeTag === CauseTag.HEGEMON_THREAT && regsA <= regsB))) ||
        (ev.eventType === EventType.HEGEMON_COALITION &&
          stateView.getFactionNumRegions(a) >= 8);

      if (isDavidVsGoliath) {
        rawCandidates.push({
          archetype: StoryArchetype.GIANT_SLAYER,
          event: ev,
          relatedEvent: null,
          isMicrostory: true,
          archetypeBonus: 1.52,
        });
        bumpCount(StoryArchetype.GIANT_SLAYER);
        detectedArchetype = true;
      }
    }

    // 5. Landmark Event Candidate (always available, weighted by inverse archive frequency)
    // Dampen RELIC_FORGED since Relics already have a dedicated Gazette column
    const landmarkArchetype = LANDMARK_ARCHETYPES[ev.eventType];
    if (landmarkArchetype) {
      const landmarkBonus =
        ev.eventType === EventType.RELIC_FORGED
          ? 0.55
          : detectedArchetype
            ? 0.85
            : 1.0;
      rawCandidates.push({
        archetype: landmarkArchetype,
        event: ev,
        relatedEvent: null,
        isMicrostory: false,
        archetypeBonus: landmarkBonus,
      });
    }

    updateContextMaps(ev, recentPeaceByPair, lastAggressionAgainst, recentCostlyWar);
  }

  // Score by Inverse Archive Frequency ("Select the Unexpected") * Salience
  const bestBySlot = new Map();
  for (let i = 0; i < rawCandidates.length; i++) {
    const c = rawCandidates[i];
    const freq = Math.max(1, patternCounts[c.archetype] ?? 1);
    // Rare archetypes yield significantly higher unexpectedness multiplier
    const unexpectedness = 1 + Math.log2((totalArchiveEvents + 4) / (freq + 1));
    const salienceWeight = Math.max(2, c.event.salience);
    const recencyBoost =
      windowEvents.length > 0 && windowEvents[windowEvents.length - 1].tick > 0
        ? 0.85 + 0.15 * (c.event.tick / windowEvents[windowEvents.length - 1].tick)
        : 1;
    const score = Number(
      (salienceWeight * unexpectedness * c.archetypeBonus * recencyBoost).toFixed(4)
    );

    const slotKey = c.event.slot ?? `${c.event.tick}:${c.event.eventType}:${i}`;
    const existing = bestBySlot.get(slotKey);
    if (!existing || score > existing.score) {
      bestBySlot.set(slotKey, {
        archetype: c.archetype,
        isMicrostory: c.isMicrostory,
        score,
        unexpectedness: Number(unexpectedness.toFixed(3)),
        archiveFrequency: freq,
        salience: c.event.salience,
        causeTag: c.event.causeTag,
        event: c.event,
        relatedEvent: c.relatedEvent,
        causalChain: eventPool ? buildCausalChain(eventPool, c.event, 4) : [],
      });
    }
  }

  const stories = Array.from(bestBySlot.values()).sort((s1, s2) => {
    if (s2.score !== s1.score) return s2.score - s1.score;
    return s2.event.tick - s1.event.tick;
  });

  return {
    stories,
    patternCounts,
    windowEventsCount: windowEvents.length,
  };
}

function updateContextMaps(ev, recentPeaceByPair, lastAggressionAgainst, recentCostlyWar) {
  const a = ev.actorA;
  const b = ev.actorB;
  if (ev.eventType === EventType.PEACE_SIGNED && a < FACTION_COUNT && b < FACTION_COUNT) {
    recentPeaceByPair.set(pairKey(a, b), ev);
  }
  if (
    a < FACTION_COUNT &&
    b < FACTION_COUNT &&
    (ev.eventType === EventType.PROVINCE_CAPTURED ||
      ev.eventType === EventType.CAPITAL_SACKED ||
      ev.eventType === EventType.DECISIVE_BATTLE ||
      ev.eventType === EventType.WAR_DECLARED)
  ) {
    lastAggressionAgainst.set(`${b}:${a}`, ev);
  }
  if (
    a < FACTION_COUNT &&
    (ev.eventType === EventType.DECISIVE_BATTLE || ev.eventType === EventType.PROVINCE_CAPTURED)
  ) {
    recentCostlyWar.set(a, ev);
  }
}
