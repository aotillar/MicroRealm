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
import { namesAt } from './lineage.js';

const TICKS_PER_DAY = 2880;
const TAPE_REC_SESSION = 4;
const TAPE_REC_EVENT = 1;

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

// Reset reasons after which the board is back within seconds (ESP-IDF esp_reset_reason_t:
// SW 3, PANIC 4, INT_WDT 5, TASK_WDT 6, WDT 7, USB 11, JTAG 12). Power-on (1), external
// (2) and brownout (9) can hide any amount of time with the power off.
const INSTANT_RESET_REASONS = new Set([3, 4, 5, 6, 7, 11, 12]);

function dayLabel(epochMs, nowEpochMs) {
  const d = new Date(epochMs);
  const n = new Date(nowEpochMs);
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayStart(n) - dayStart(d)) / 86400000);
  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  // A weekday names one day only within the past week; older than that, it says the date too,
  // or a month of "(Tue)" is ambiguous (tasks.md 0.5).
  if (diffDays > 1 && diffDays < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Put wall-clock times on ticks (tasks.md 1.8).
 *
 * The tape splits into powered runs at each boot (`SESSION` with the Long Night
 * flag, or genesis). Within a run ticks are 30 s apart, so any clock anchor in
 * the run (a `SESSION` carrying unix time, or "now" at the current tick) times
 * the whole run, before and after it. Across a boot the anchor is carried only
 * if the reset was instant (watchdog, software, USB); those times are marked
 * "~". Runs with no anchor keep the "Waking #n +Xm" label, where n is the
 * board's Long Night number for that wake (the LONG_NIGHT event's magA).
 *
 * `catchUps` (from `TapeReplay.catchUps`, tasks.md 2.14): a Genesis catch-up runs
 * thousands of ticks in a few minutes, so its ticks take no wall time. Every tick in
 * [tick, tick + ticks) reads as the moment the catch-up ran, and the run's other
 * ticks are counted 30 s apart around it.
 */
export function buildClockMapper(
  tapeRecords = [],
  currentTick = 0,
  nowEpochMs = Date.now(),
  tickSeconds = 30,
  catchUps = []
) {
  const bursts = (Array.isArray(catchUps) ? catchUps : [])
    .filter((c) => c && c.ticks > 0)
    .map((c) => ({ tick: c.tick >>> 0, ticks: c.ticks >>> 0 }));
  // Ticks lived at 30 s apiece up to t: t minus the catch-up ticks before it.
  const lived = (t) => {
    let n = t;
    for (const c of bursts) n -= Math.min(Math.max(t - c.tick, 0), c.ticks);
    return n;
  };
  const sessions = [];
  const longNightAt = new Map(); // tick -> the board's Long Night number
  if (Array.isArray(tapeRecords)) {
    for (let i = 0; i < tapeRecords.length; i++) {
      const r = tapeRecords[i];
      if (r && r.type === TAPE_REC_EVENT && r.event?.eventType === EventType.LONG_NIGHT) {
        const t = r.tick >>> 0;
        longNightAt.set(t, Math.max(longNightAt.get(t) ?? 0, r.event.magA | 0));
      }
      if (r && r.type === TAPE_REC_SESSION) {
        const flags = r.flags ?? 0;
        sessions.push({
          tick: r.tick >>> 0,
          unixEpochSec: r.unixEpochSec >>> 0,
          sessionIndex: (r.sessionIndex >>> 0) || sessions.length + 1,
          isLongNight: (flags & 0x02) !== 0,
          isBoot: (flags & 0x02) !== 0 || (flags & 0x01) === 0,
          reasonBoot: r.reasonBoot,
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
  const tickMs = tickSeconds * 1000;

  // Powered runs, split at boots. A run's end is instant only if every boot at that tick was.
  const bootTicks = [];
  const instantAt = new Map();
  for (const s of sessions) {
    if (!s.isBoot) continue;
    if (!instantAt.has(s.tick)) bootTicks.push(s.tick);
    const instant = INSTANT_RESET_REASONS.has(s.reasonBoot);
    instantAt.set(s.tick, (instantAt.get(s.tick) ?? true) && instant);
  }
  if (bootTicks.length === 0 || bootTicks[0] > 0) {
    bootTicks.unshift(0);
    instantAt.set(0, false);
  }
  const runs = bootTicks.map((start, k) => ({
    start,
    end: k + 1 < bootTicks.length ? bootTicks[k + 1] : Infinity,
    endsInstant: k + 1 < bootTicks.length && instantAt.get(bootTicks[k + 1]) === true,
    anchor: null, // { tick, ms, estimated }
  }));
  const runOf = (t) => {
    let k = 0;
    while (k + 1 < runs.length && runs[k + 1].start <= t) k++;
    return k;
  };

  const anchors = sessions.filter((s) => s.unixEpochSec > 0).map((s) => ({ tick: s.tick, ms: s.unixEpochSec * 1000 }));
  if (merged.length > 0) anchors.push({ tick: currentTick >>> 0, ms: nowEpochMs });
  for (const a of anchors) {
    const run = runs[runOf(a.tick)];
    if (!run.anchor || a.tick >= run.anchor.tick) run.anchor = { ...a, estimated: false };
  }
  const wallMs = (run, t) => run.anchor.ms + (lived(t) - lived(run.anchor.tick)) * tickMs;
  for (let changed = true; changed; ) {
    changed = false;
    for (let k = 0; k < runs.length; k++) {
      if (runs[k].anchor) continue;
      const next = runs[k + 1];
      const prev = runs[k - 1];
      if (next?.anchor && runs[k].endsInstant) {
        runs[k].anchor = { tick: next.start, ms: wallMs(next, next.start), estimated: true };
        changed = true;
      } else if (prev?.anchor && prev.endsInstant) {
        runs[k].anchor = { tick: runs[k].start, ms: wallMs(prev, runs[k].start), estimated: true };
        changed = true;
      }
    }
  }

  function formatTickTime(tick) {
    const t = tick >>> 0;
    const day = Math.floor(t / TICKS_PER_DAY) + 1;
    if (merged.length === 0) {
      const hm = formatDurationHm(t % TICKS_PER_DAY, tickSeconds);
      return `Day ${day} (${hm})`;
    }
    const k = runOf(t);
    const run = runs[k];
    if (run.anchor) {
      const ms = wallMs(run, t);
      return `${run.anchor.estimated ? '~' : ''}${formatWallHm(ms)} (${dayLabel(ms, nowEpochMs)})`;
    }
    const wakeNo = longNightAt.get(run.start) || k + 1;
    return `Waking #${wakeNo} ${formatDurationHm(lived(t) - lived(run.start), tickSeconds)}`;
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

// Deeds a reign can be known for. Each family has a few variants so two rulers
// known for the same deed still read differently (tasks.md 1.6).
const EPITHET_DEEDS = [
  { match: (ev, f) => ev.eventType === EventType.CAPITAL_SACKED && ev.actorA === f,
    names: ['the Sacker', 'the Scourge', 'the Burner'] },
  { match: (ev, f) => (ev.eventType === EventType.LANDMARK_CHANGED_HANDS || ev.eventType === EventType.LANDMARK_FOUNDED) && ev.actorA === f,
    names: ['the Builder', 'the Keeper of Stones', 'the Citadel-Taker'] },
  { match: (ev, f) => ev.eventType === EventType.RELIC_FORGED && ev.actorA === f,
    names: ['the Patron', 'the Magnificent', 'the Wise'] },
  { match: (ev, f) => ev.eventType === EventType.DECISIVE_BATTLE && ev.actorA === f,
    names: ['the Victorious', 'the Hammer', 'the Lionheart'] },
  { match: (ev, f) => ev.eventType === EventType.PROVINCE_CAPTURED && ev.actorA === f,
    names: ['the Conqueror', 'the Annexer', 'the Wolf'] },
  { match: (ev, f) => ev.eventType === EventType.WAR_DECLARED && ev.actorB === f,
    names: ['the Steadfast', 'the Unyielding', 'the Besieged'] },
  { match: (ev, f) => ev.eventType === EventType.PEACE_SIGNED && (ev.actorA === f || ev.actorB === f),
    names: ['the Peacemaker', 'the Mediator', 'the Just'] },
  { match: (ev, f) => ev.eventType === EventType.WAR_DECLARED && ev.actorA === f,
    names: ['the Warlike', 'the Restless', 'the Belligerent'] },
  { match: (ev, f) => ev.eventType === EventType.RELIGIOUS_SCHISM && ev.actorA === f,
    names: ['the Zealot', 'the Reformer', 'the Heretic'] },
  { match: (ev, f) => ev.eventType === EventType.RESOURCE_BOOM && ev.actorA === f,
    names: ['the Golden', 'the Prosperous', 'the Rich'] },
  { match: (ev, f) => ev.eventType === EventType.PLAGUE_OUTBREAK && ev.actorA === f,
    names: ['the Pale', 'the Afflicted', 'the Unlucky'] },
];

const REIGN_BOUNDARY = new Set([
  EventType.MONARCH_DEATH,
  EventType.MONARCH_CORONATION,
  EventType.DYNASTY_EXTINCT,
]);

/** Tick the current reign in slot f began: its last succession or extinction event, else 0. */
function reignStartTick(f, events) {
  let start = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.actorA === f && REIGN_BOUNDARY.has(ev.eventType) && ev.tick > start) start = ev.tick;
  }
  return start;
}

/** Epithets for a reign with no standout deeds, best first: age, era, then strongest trait. */
function fallbackEpithets(f, stateView) {
  const flags = stateView.getFactionAliveFlags(f);
  const age = stateView.getFactionRulerAge(f);
  const out = [];
  if ((flags & FactionAliveFlags.HEROIC_AGE) !== 0) out.push('the Unbroken');
  if ((flags & FactionAliveFlags.GOLDEN_AGE) !== 0) out.push('the Lawgiver');
  if (age >= 64) out.push('the Elder');
  if (age <= 24) out.push('the Young');
  const traits = [
    [stateView.getFactionTrait(f, TraitIndex.BOLDNESS), 'the Bold'],
    [stateView.getFactionTrait(f, TraitIndex.PARANOIA), 'the Wary'],
    [stateView.getFactionTrait(f, TraitIndex.MERCY), 'the Kind'],
    [stateView.getFactionTrait(f, TraitIndex.GREED), 'the Grasping'],
    [stateView.getFactionTrait(f, TraitIndex.ZEAL), 'the Devout'],
    [stateView.getFactionTrait(f, TraitIndex.RATIONALITY), 'the Shrewd'],
  ].sort((a, b) => b[0] - a[0]);
  for (const [, name] of traits) out.push(name);
  out.push('the Watchful', 'the Quiet', 'the Patient');
  return out;
}

/**
 * One epithet per living ruler, from the deeds of their own reign that are
 * rarest among their peers; variants keep two rulers from sharing a name.
 * @returns {Map<number, string>}
 */
function chooseEpithets(stateView, events) {
  const living = [];
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) living.push(f);
  }
  const counts = new Map(); // f -> count per deed
  const totals = new Array(EPITHET_DEEDS.length).fill(0);
  for (const f of living) {
    const start = reignStartTick(f, events);
    const c = new Array(EPITHET_DEEDS.length).fill(0);
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.tick < start) continue;
      for (let d = 0; d < EPITHET_DEEDS.length; d++) {
        if (EPITHET_DEEDS[d].match(ev, f)) c[d]++;
      }
    }
    for (let d = 0; d < c.length; d++) totals[d] += c[d];
    counts.set(f, c);
  }

  // Score = own count against the other rulers' average; earlier deeds win ties.
  const picks = living.map((f) => {
    const c = counts.get(f);
    const ranked = [];
    for (let d = 0; d < c.length; d++) {
      if (c[d] === 0) continue;
      const others = living.length > 1 ? (totals[d] - c[d]) / (living.length - 1) : 0;
      ranked.push({ d, score: c[d] / (1 + others) });
    }
    ranked.sort((x, y) => y.score - x.score || x.d - y.d);
    return { f, ranked, score: ranked.length ? ranked[0].score : 0 };
  });

  // The most distinctive reigns choose first. A ruler takes an unused variant of
  // their best deed, else of their next deed, else a trait-based epithet.
  picks.sort((a, b) => b.score - a.score || a.f - b.f);
  const used = new Set();
  const out = new Map();
  for (const p of picks) {
    const h = stateView.getFactionRulerNameSeed(p.f) >>> 0;
    let name = null;
    for (const { d } of p.ranked) {
      const names = EPITHET_DEEDS[d].names;
      for (let k = 0; k < names.length && name === null; k++) {
        const cand = names[(h + k) % names.length];
        if (!used.has(cand)) name = cand;
      }
      if (name !== null) break;
    }
    if (name === null) {
      const pool = fallbackEpithets(p.f, stateView);
      name = pool.find((n) => !used.has(n)) ?? pool[0];
    }
    used.add(name);
    out.set(p.f, name);
  }
  return out;
}

/**
 * Derive current monarchs with earned epithets plus Obituaries for fallen rulers.
 */
export function buildRulerChronicle(stateView, windowEvents, allEvents, worldSeed, clockMapper, ledger = null) {
  const poolSrc = Array.isArray(allEvents) && allEvents.length > 0 ? allEvents : (windowEvents ?? []);
  const epithets = chooseEpithets(stateView, poolSrc);

  const monarchsByFaction = new Map();
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
    const baseName = getMonarchTitleAndName(stateView, f);
    const epithet = epithets.get(f) ?? 'the Watchful';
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
    // Named as of the event: the slot may hold a different realm now (1.5).
    const realmName = getFactionName(namesAt(ledger, stateView, ev.tick), f);
    const regionName = getRegionName(worldSeed, ev.regionId);
    const timeLabel = clockMapper ? clockMapper.formatTickTime(ev.tick) : `t=${ev.tick}`;
    if (ev.eventType === EventType.DYNASTY_EXTINCT) {
      obituaries.push({
        kind: 'Extinction',
        factionId: f,
        realmName,
        tick: ev.tick,
        timeLabel,
        text: `${realmName} fell silent${ev.regionId < REGION_COUNT ? ` near ${regionName}` : ''} at ${timeLabel}, closing Dynasty Gen ${ev.magB}.`,
      });
    } else {
      obituaries.push({
        kind: 'Succession',
        factionId: f,
        realmName,
        tick: ev.tick,
        timeLabel,
        text: `The sovereign of ${realmName} died at age ${ev.magA}${ev.regionId < REGION_COUNT ? ` in ${regionName}` : ''} (${timeLabel}); Gen ${ev.magB + 1} ascended.`,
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
