import {
  FACTION_COUNT,
  REGION_COUNT,
  EventType,
  FactionAliveFlags,
  DiplomacyTruceFlags,
  LandmarkKind,
  TraitIndex,
} from '../sim/constants.js';
import {
  getFactionName,
  getFactionIdentity,
  getMonarchTitleAndName,
  getRegionName,
  getLandmarkName,
  getLandmarkKindName,
  getEventTypeName,
  getCauseTagName,
} from './names.js';

const TICKS_PER_DAY = 2880;
const TAPE_REC_SESSION = 4;

function pad2(n) {
  return String(Math.max(0, n | 0)).padStart(2, '0');
}

function formatWallHm(epochMs) {
  const d = new Date(epochMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatDurationHm(ticks, tickSeconds = 30) {
  const mins = Math.max(0, Math.round((ticks * tickSeconds) / 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `+${h}h${pad2(m)}m` : `+${m}m`;
}

/**
 * Pin the latest waking power session to desktop wall-clock time when docked,
 * while labeling earlier waking sessions by waking index and elapsed offset.
 */
export function buildClockMapper(
  tapeRecords = [],
  currentTick = 0,
  nowEpochMs = Date.now(),
  tickSeconds = 30
) {
  const sessions = [];
  if (Array.isArray(tapeRecords)) {
    for (let i = 0; i < tapeRecords.length; i++) {
      const r = tapeRecords[i];
      if (r && r.type === TAPE_REC_SESSION) {
        sessions.push({
          tick: r.tick >>> 0,
          unixEpochSec: r.unixEpochSec >>> 0,
          sessionIndex: (r.sessionIndex >>> 0) || sessions.length + 1,
          isLongNight: ((r.flags ?? 0) & 0x02) !== 0,
        });
      }
    }
  }
  sessions.sort((a, b) => a.tick - b.tick);

  // Merge duplicate session records at same tick (e.g. boot + SET_CLOCK)
  const merged = [];
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const prev = merged[merged.length - 1];
    if (prev && s.tick === prev.tick) {
      if (s.unixEpochSec > 0) prev.unixEpochSec = s.unixEpochSec;
      prev.isLongNight = prev.isLongNight || s.isLongNight;
    } else {
      merged.push({ ...s });
    }
  }

  const latest = merged.length > 0 ? merged[merged.length - 1] : null;
  const sessionStartTick = latest ? latest.tick : 0;
  const hasWallClock = merged.length > 0;
  const anchorEpochMs = nowEpochMs;

  function formatTickTime(tick) {
    const t = tick >>> 0;
    const day = Math.floor(t / TICKS_PER_DAY) + 1;
    if (merged.length === 0) {
      const hm = formatDurationHm(t % TICKS_PER_DAY, tickSeconds);
      return `Day ${day} (${hm})`;
    }
    if (t >= sessionStartTick) {
      const deltaMs = Math.max(0, (currentTick - t) * tickSeconds * 1000);
      return `${formatWallHm(anchorEpochMs - deltaMs)} (today)`;
    }
    // Find which earlier waking session owns tick t
    let wakingNum = 1;
    let wakingStart = 0;
    for (let i = 0; i < merged.length; i++) {
      if (merged[i].tick <= t) {
        wakingNum = i + 1;
        wakingStart = merged[i].tick;
      } else {
        break;
      }
    }
    return `Waking #${wakingNum} ${formatDurationHm(t - wakingStart, tickSeconds)}`;
  }

  return {
    sessionCount: merged.length,
    currentSessionIndex: merged.length,
    sessionStartTick,
    hasWallClock,
    sessions: merged,
    formatTickTime,
  };
}

function chooseEpithet(factionId, stateView, factionEvents) {
  let sacks = 0;
  let captures = 0;
  let relics = 0;
  let warsWon = 0;
  for (let i = 0; i < factionEvents.length; i++) {
    const ev = factionEvents[i];
    if (ev.actorA === factionId) {
      if (ev.eventType === EventType.CAPITAL_SACKED) sacks++;
      else if (ev.eventType === EventType.PROVINCE_CAPTURED) captures++;
      else if (ev.eventType === EventType.RELIC_FORGED) relics++;
    } else if (ev.eventType === EventType.WAR_DECLARED && ev.actorB === factionId) {
      warsWon++;
    }
  }

  const age = stateView.getFactionRulerAge(factionId);
  const bold = stateView.getFactionTrait(factionId, TraitIndex.BOLDNESS);
  const flags = stateView.getFactionAliveFlags(factionId);

  if (sacks >= 1) return 'the Sacker';
  if (captures >= 3) return 'the Conqueror';
  if ((flags & FactionAliveFlags.HEROIC_AGE) !== 0) return 'the Unbroken';
  if (relics >= 1) return 'the Patron';
  if ((flags & FactionAliveFlags.GOLDEN_AGE) !== 0) return 'the Lawgiver';
  if (age >= 64) return 'the Elder';
  if (warsWon >= 2) return 'the Steadfast';
  if (bold >= 40) return 'the Bold';
  return 'the Watchful';
}

/**
 * Derive current monarchs with earned epithets plus Obituaries for fallen rulers.
 */
export function buildRulerChronicle(stateView, windowEvents, allEvents, worldSeed, clockMapper) {
  const eventsByFaction = new Map();
  const poolSrc = Array.isArray(allEvents) && allEvents.length > 0 ? allEvents : windowEvents;
  for (let i = 0; i < poolSrc.length; i++) {
    const ev = poolSrc[i];
    if (ev.actorA < FACTION_COUNT) {
      let arr = eventsByFaction.get(ev.actorA);
      if (!arr) {
        arr = [];
        eventsByFaction.set(ev.actorA, arr);
      }
      arr.push(ev);
    }
  }

  const monarchsByFaction = new Map();
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
    const baseName = getMonarchTitleAndName(stateView, f);
    const epithet = chooseEpithet(f, stateView, eventsByFaction.get(f) ?? []);
    const gen = stateView.getFactionDynastyGen(f);
    monarchsByFaction.set(f, {
      factionId: f,
      baseName,
      epithet,
      fullName: `${baseName} "${epithet}"`,
      age: stateView.getFactionRulerAge(f),
      dynastyGen: gen,
    });
  }

  const obituaries = [];
  const srcWin = Array.isArray(windowEvents) ? windowEvents : [];
  for (let i = srcWin.length - 1; i >= 0 && obituaries.length < 4; i--) {
    const ev = srcWin[i];
    if (ev.eventType !== EventType.MONARCH_DEATH && ev.eventType !== EventType.DYNASTY_EXTINCT) {
      continue;
    }
    const f = ev.actorA;
    if (f >= FACTION_COUNT) continue;
    const realmName = getFactionName(stateView, f);
    const regionName = getRegionName(worldSeed, ev.regionId);
    const timeLabel = clockMapper ? clockMapper.formatTickTime(ev.tick) : `t=${ev.tick}`;
    if (ev.eventType === EventType.DYNASTY_EXTINCT) {
      obituaries.push({
        kind: 'Extinction',
        factionId: f,
        realmName,
        tick: ev.tick,
        timeLabel,
        text: `${realmName} fell silent near ${regionName} at ${timeLabel}, closing Dynasty Gen ${ev.magB}.`,
      });
    } else {
      obituaries.push({
        kind: 'Succession',
        factionId: f,
        realmName,
        tick: ev.tick,
        timeLabel,
        text: `The sovereign of ${realmName} died at age ${ev.magA} in ${regionName} (${timeLabel}); Gen ${ev.magB + 1} ascended.`,
      });
    }
  }

  return { monarchsByFaction, obituaries };
}

/**
 * Extract the 4 persistent simulation-level WorldLandmarks from WorldHeader bytes 44..59.
 */
export function collectWorldLandmarks(stateView, worldSeed) {
  const out = [];
  for (let slot = 0; slot < 4; slot++) {
    const regionId = stateView.getLandmarkRegion(slot);
    const kind = stateView.getLandmarkKind(slot);
    if (regionId >= REGION_COUNT || kind === LandmarkKind.NONE) continue;
    const founderId = stateView.getLandmarkFounder(slot);
    const streakHr = stateView.getLandmarkStreak(slot);
    const ownerId = stateView.getRegionOwnerId(regionId);
    out.push({
      slot,
      regionId,
      regionName: getRegionName(worldSeed, regionId),
      landmarkName: getLandmarkName(worldSeed, regionId, (kind * 131 + founderId * 17) >>> 0),
      kind,
      kindName: getLandmarkKindName(kind),
      founderId,
      founderName: founderId < FACTION_COUNT ? getFactionName(stateView, founderId) : 'Ancient Builders',
      ownerId,
      ownerName: ownerId < FACTION_COUNT ? getFactionName(stateView, ownerId) : 'Unclaimed Wilds',
      streakHr,
    });
  }
  return out;
}

/**
 * Detect persistent multi-edition storylines (long bilateral wars, held landmarks, hegemons).
 */
export function detectOngoingStorylines(stateView, worldSeed, worldLandmarks = []) {
  const lines = [];

  for (let a = 0; a < FACTION_COUNT; a++) {
    if ((stateView.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) === 0) continue;
    for (let b = a + 1; b < FACTION_COUNT; b++) {
      if ((stateView.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;
      const tf = stateView.getDiplomacyTruceFlags(a, b);
      if ((tf & DiplomacyTruceFlags.AT_WAR) === 0) continue;
      const hours = tf & DiplomacyTruceFlags.TRUCE_MASK;
      if (hours >= 3) {
        lines.push({
          kind: 'Long War',
          priority: 100 + hours,
          text: `Hour ${hours} of the war between ${getFactionName(stateView, a)} and ${getFactionName(stateView, b)}.`,
        });
      }
    }
  }

  for (let i = 0; i < worldLandmarks.length; i++) {
    const lm = worldLandmarks[i];
    if (lm.streakHr >= 2) {
      lines.push({
        kind: 'Landmark Hold',
        priority: 60 + lm.streakHr,
        text: `${lm.ownerName} has held ${lm.landmarkName} (${lm.kindName} at ${lm.regionName}) for ${lm.streakHr}h.`,
      });
    }
  }

  for (let f = 0; f < FACTION_COUNT; f++) {
    const flags = stateView.getFactionAliveFlags(f);
    if ((flags & FactionAliveFlags.ALIVE) !== 0 && (flags & FactionAliveFlags.HEGEMON) !== 0) {
      lines.push({
        kind: 'Hegemon',
        priority: 120,
        text: `${getFactionName(stateView, f)} commands ${stateView.getFactionNumRegions(f)} provinces as Continental Hegemon.`,
      });
    }
  }

  lines.sort((x, y) => y.priority - x.priority);
  return lines.slice(0, 5);
}

/**
 * Track a user-chosen ("Followed") nation across ruler changes or slot reuse.
 */
export function buildFollowedSpotlight(
  followTarget,
  stateView,
  events,
  worldSeed,
  clockMapper,
  monarchsByFaction
) {
  if (!followTarget || followTarget.slot === undefined || followTarget.slot < 0) {
    return null;
  }
  let slot = followTarget.slot | 0;
  let match =
    slot >= 0 &&
    slot < FACTION_COUNT &&
    (stateView.getFactionAliveFlags(slot) & FactionAliveFlags.ALIVE) !== 0 &&
    (followTarget.nameSeed === undefined ||
      stateView.getFactionNameSeed(slot) === followTarget.nameSeed);

  if (!match && followTarget.nameSeed !== undefined) {
    for (let f = 0; f < FACTION_COUNT; f++) {
      if (
        (stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0 &&
        stateView.getFactionNameSeed(f) === followTarget.nameSeed
      ) {
        slot = f;
        match = true;
        break;
      }
    }
  }

  const labelName = followTarget.name || `Realm #${slot}`;
  if (!match) {
    return {
      found: false,
      slot,
      name: labelName,
      summaryLine: `${labelName} has passed from the living roll of realms.`,
      deeds: [],
    };
  }

  const curName = getFactionName(stateView, slot);
  const id = getFactionIdentity(stateView, slot);
  const monarch = monarchsByFaction?.get(slot)?.fullName ?? getMonarchTitleAndName(stateView, slot);
  const regs = stateView.getFactionNumRegions(slot);
  const treas = stateView.getFactionTreasury(slot);
  const renown = stateView.getFactionRenown(slot);

  const deeds = [];
  if (Array.isArray(events)) {
    for (let i = events.length - 1; i >= 0 && deeds.length < 3; i--) {
      const ev = events[i];
      if (ev.actorA === slot || ev.actorB === slot) {
        const t = clockMapper ? clockMapper.formatTickTime(ev.tick) : `t=${ev.tick}`;
        deeds.push(
          `${t}: ${getEventTypeName(ev.eventType)} at ${getRegionName(worldSeed, ev.regionId)} (${getCauseTagName(ev.causeTag)})`
        );
      }
    }
  }

  return {
    found: true,
    slot,
    name: curName,
    nameSeed: stateView.getFactionNameSeed(slot),
    motto: id.motto,
    temperament: id.temperament,
    monarch,
    summaryLine: `${curName} ("${id.motto}" · ${id.temperament}) holds ${regs} prov, ${renown} renown, ${treas}g under ${monarch}.`,
    deeds,
  };
}
