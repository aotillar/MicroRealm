// Tiny Civilizations — a world's history, rebuilt from seed + tape (tasks.md 2.2, 2.3).
//
// One replay (TapeReplay: exactly as the board lived it, sea lanes included) yields:
//   - back issues: a Morning Gazette for every day of the world, compiled as that
//     morning's paper would have been (its own 24 h window and map diff);
//   - power: provinces held by each realm, hour by hour;
//   - wars: every war as a span, with both sides named as they were then.
// Nothing is stored: any past day can be rebuilt from the tape at any time.

import { SimEngine } from '../sim/engine.js';
import { EventType, REGION_COUNT, FACTION_COUNT, FactionAliveFlags } from '../sim/constants.js';
import { NameLedger } from '../chronicler/lineage.js';
import { getFactionName, getMonarchTitleAndName } from '../chronicler/names.js';
import { createGazetteState, compileMorningGazette } from '../chronicler/gazette.js';
import { computeMapDiff } from '../map/voronoi.js';
import { TapeReplay } from './tape_file.js';
import { peerSlotsFromNode } from '../chronicler/abroad.js';
import { MechanicsProbe } from '../chronicler/probe.js';

const TICKS_PER_DAY = 2880;
const TICKS_PER_HOUR = 120;
const TICK_MS = 30000;

/**
 * @returns {Promise<{ power, realms, wars, editions, tick }>}
 *   power:    [{ tick, prov: { [realmKey]: n } }]  hourly
 *   frames:   [{ tick, owners, factionColors, ..., realmStats }]  the map, hourly (timelapse frame
 *             shape), with every living realm's numbers that hour (realmStatsOf, keyed by realm key)
 *   realms:   [{ key, slot, name, hue, peak, first, last }]
 *   wars:     [{ a, b, aKey, bKey, start, end|null, captures }]
 *   editions: [{ tick, day, gazette }]  one per day boundary reached
 */
export async function buildWorldHistory({
  config,
  seed,
  boardId,
  records = [],
  targetTick,
  nowEpochMs = Date.now(),
  chunkTicks = 1440,
  onProgress = null,
  islandLabels = null,
}) {
  const engine = new SimEngine(config);
  // Watch the mechanics while replaying (tasks.md 2.5): why cards and odds for every issue.
  const probe = new MechanicsProbe();
  engine.probe = probe;
  // Every event of the world, oldest first (the pool's ring forgets the oldest; 2.8, 2.9 need all).
  const allEvents = [];
  engine.init(seed >>> 0, boardId >>> 0);
  const st = engine.state;
  const ledger = new NameLedger();
  ledger.observe(st);
  const end = targetTick >>> 0;
  // The wall time at `tick`, counting back from the last tick. A Genesis catch-up takes no
  // wall time (2.14); one that runs after `tick` isn't known yet when that issue is printed.
  let replay = null;
  const epochAt = (tick) => {
    let ticks = end - tick;
    for (const c of replay?.catchUps ?? []) ticks -= Math.max(0, Math.min(end, c.tick + c.ticks) - Math.max(tick, c.tick));
    return nowEpochMs - ticks * TICK_MS;
  };

  const realmKey = (f) => `${f}:${st.getFactionNameSeed(f)}`;
  const realms = new Map();
  const power = [];
  const frames = [];
  const wars = [];
  const openWars = new Map();
  const editions = [];
  const ownersAt = new Map();
  const gazetteState = createGazetteState();

  // Wars come straight from the events the replay re-creates.
  const push = engine.events.pushEvent.bind(engine.events);
  engine.events.pushEvent = (...a) => {
    const slot = push(...a);
    const [tick, type, salience, causeTag, A, B, regionId, eraId, magA, magB, auxRef] = a;
    if ((salience | 0) >= 2) {
      allEvents.push({ tick, eventType: type, salience: Math.min(15, salience | 0), causeTag, actorA: A, actorB: B, regionId, eraId, magA, magB, auxRef, slot });
    }
    // A realm that falls leaves its wars with no peace (the sim clears them): end them there.
    if (type === EventType.DYNASTY_EXTINCT && A < FACTION_COUNT) {
      for (const [pair, w] of openWars) {
        const [x, y] = pair.split('-').map(Number);
        if (x !== A && y !== A) continue;
        w.end = tick;
        w.endedByFall = true;
        wars.push(w);
        openWars.delete(pair);
      }
    }
    if (A < FACTION_COUNT && B < FACTION_COUNT) {
      const pair = A < B ? `${A}-${B}` : `${B}-${A}`;
      if (type === EventType.WAR_DECLARED && !openWars.has(pair)) {
        openWars.set(pair, {
          a: getFactionName(st, A), b: getFactionName(st, B), aKey: realmKey(A), bKey: realmKey(B),
          start: tick, end: null, captures: 0,
        });
      } else if (type === EventType.PEACE_SIGNED && openWars.has(pair)) {
        const w = openWars.get(pair);
        w.end = tick;
        wars.push(w);
        openWars.delete(pair);
      } else if ((type === EventType.PROVINCE_CAPTURED || type === EventType.CAPITAL_SACKED) && openWars.has(pair)) {
        openWars.get(pair).captures++;
      }
    }
    return slot;
  };

  const owners = () => Uint8Array.from({ length: REGION_COUNT }, (_, r) => st.getRegionOwnerId(r));
  const samplePower = () => {
    const prov = {};
    for (let r = 0; r < REGION_COUNT; r++) {
      const f = st.getRegionOwnerId(r);
      if (f >= FACTION_COUNT) continue;
      const k = realmKey(f);
      prov[k] = (prov[k] ?? 0) + 1;
      let info = realms.get(k);
      if (!info) {
        info = { key: k, slot: f, name: getFactionName(st, f), hue: st.getFactionColorHue(f), peak: 0, first: st.getTick(), last: 0 };
        realms.set(k, info);
      }
      info.last = st.getTick();
    }
    for (const [k, n] of Object.entries(prov)) {
      const info = realms.get(k);
      if (n > info.peak) info.peak = n;
    }
    power.push({ tick: st.getTick(), prov });
    // The whole map at this hour, for the long view's map on any day (2.18); the same shape
    // as a timelapse frame, so createTimelapseStateProxy can draw it.
    const factionColors = new Uint8Array(FACTION_COUNT);
    const factionFlags = new Uint8Array(FACTION_COUNT);
    const factionCapitals = new Uint8Array(FACTION_COUNT);
    const nameSeeds = new Uint32Array(FACTION_COUNT);
    for (let f = 0; f < FACTION_COUNT; f++) {
      factionColors[f] = st.getFactionColorHue(f);
      factionFlags[f] = st.getFactionAliveFlags(f);
      factionCapitals[f] = st.getFactionCapitalRegion(f);
      nameSeeds[f] = st.getFactionNameSeed(f);
    }
    // Each living realm's numbers this hour, so a realm can be read at any moment (UI overhaul, 2026-12-07).
    const realmStats = {};
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((factionFlags[f] & FactionAliveFlags.ALIVE) !== 0) realmStats[realmKey(f)] = realmStatsOf(st, f);
    }
    frames.push({
      tick: st.getTick(), day: Math.floor(st.getTick() / TICKS_PER_DAY) + 1, eraId: st.getEraId(), seasonId: st.getGlobalSeason(),
      owners: owners(), factionColors, factionFlags, factionCapitals, nameSeeds, realmStats,
    });
  };

  let nextHour = TICKS_PER_HOUR;
  let nextDay = TICKS_PER_DAY;
  let nextOwners = TICKS_PER_DAY;
  ownersAt.set(0, owners());
  samplePower();

  replay = new TapeReplay(engine, records, { onStep: () => ledger.observe(st) });
  while (replay.tick < end) {
    const stop = Math.min(end, replay.tick + chunkTicks);
    while (replay.tick < stop) {
      replay.advanceOne();
      const t = replay.tick;
      if (t >= nextHour) {
        samplePower();
        nextHour = (Math.floor(t / TICKS_PER_HOUR) + 1) * TICKS_PER_HOUR;
      }
      if (t >= nextOwners) {
        ownersAt.set(nextOwners, owners());
        nextOwners += TICKS_PER_DAY;
      }
      if (t >= nextDay) {
        // That morning's paper: its own day of events and its own 24 h map diff.
        const before = ownersAt.get(nextDay - TICKS_PER_DAY) ?? ownersAt.get(0);
        const gazette = compileMorningGazette(st, engine.events, {
          gazetteState,
          mapDiff: computeMapDiff(before, st),
          windowTicks: TICKS_PER_DAY,
          tapeRecords: records,
          catchUps: replay.catchUps,
          nowEpochMs: epochAt(t),
          nameLedger: ledger,
          slotToBoard: peerSlotsFromNode(replay.node),
          islandLabels,
          probe,
          config,
        });
        editions.push({ tick: t, day: gazette.dayNumber, gazette });
        nextDay = (Math.floor(t / TICKS_PER_DAY) + 1) * TICKS_PER_DAY;
      }
    }
    if (typeof onProgress === 'function') onProgress(replay.tick / Math.max(1, end));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  replay.applyDue();
  if (power[power.length - 1]?.tick !== replay.tick) samplePower();
  for (const w of openWars.values()) wars.push(w);
  wars.sort((x, y) => x.start - y.start);

  return {
    power, frames, realms: [...realms.values()], wars, editions, tick: replay.tick,
    events: allEvents, ledger, probe, state: st, seed: seed >>> 0, nowEpochMs,
    slotToBoard: peerSlotsFromNode(replay.node),
    catchUps: replay.catchUps,
  };
}

/** A realm's numbers as the realm panel reads them (the old Brain Inspector's, less the bias bars). */
export function realmStatsOf(st, f) {
  return {
    flags: st.getFactionAliveFlags(f),
    monarch: getMonarchTitleAndName(st, f),
    rulerAge: st.getFactionRulerAge(f),
    rulerMaxAge: st.getFactionRulerMaxAge(f),
    gen: st.getFactionDynastyGen(f),
    provinces: st.getFactionNumRegions(f),
    treasury: st.getFactionTreasury(f),
    manpower: st.getFactionManpower(f),
    tech: st.getFactionTechLevel(f),
    renown: st.getFactionRenown(f),
    legitimacy: st.getFactionLegitimacy(f),
    decadence: st.getFactionDecadence(f),
    warExhaustion: st.getFactionWarExhaustion(f),
    eraScore: st.getFactionEraScore(f),
    traits: Array.from({ length: 8 }, (_, t) => st.getFactionTrait(f, t)),
  };
}

/** CSS color for a realm, matching the map's hue (src/map/voronoi.js). */
export function realmColor(realm, alpha = 1) {
  if (!realm) return `rgba(132, 116, 96, ${alpha})`;
  const hue = Math.round((realm.hue * 360) / 256);
  return `hsla(${hue}, 46%, 50%, ${alpha})`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Day labels spaced to fit: about one per 70 units of chart width, on whole days past a day or two.
const AXIS_STEPS_DAYS = [0.25, 0.5, 1, 2, 5, 7, 10, 14, 30, 60, 90];
function axisLabels(x, maxT, y0, fmt, width = 600) {
  let out = '';
  const fit = Math.max(2, Math.floor(width / 70));
  // Labels read "Day N", so past two days a step under a day would only repeat them.
  const minDays = maxT > 2 * TICKS_PER_DAY ? 1 : 0;
  const days = AXIS_STEPS_DAYS.find((d) => d >= minDays && maxT / (d * TICKS_PER_DAY) <= fit) ?? AXIS_STEPS_DAYS[AXIS_STEPS_DAYS.length - 1];
  const step = days * TICKS_PER_DAY;
  for (let t = 0; t <= maxT; t += step) {
    const anchor = t === 0 ? 'start' : t + step > maxT ? 'end' : 'middle';
    out += `<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="${y0}" class="hist-grid"/><text x="${x(t)}" y="${y0 + 14}" text-anchor="${anchor}" class="hist-label">${esc(fmt(t))}</text>`;
  }
  return out;
}

/**
 * Stacked provinces-per-realm chart as SVG markup. markTick draws the selected moment;
 * highlightKey lights one realm and fades the rest (the realm panel's open realm, UI overhaul 2026-12-07).
 */
export function renderPowerSvg(history, { markTick = null, highlightKey = null, fmtTick = (t) => `Day ${Math.floor(t / TICKS_PER_DAY) + 1}` } = {}) {
  const W = 600, H = 220, L = 28, R = 8, T = 8, B = 22;
  const maxT = Math.max(1, history.tick);
  const x = (t) => (L + ((W - L - R) * t) / maxT).toFixed(1);
  const y = (v) => (T + (H - T - B) * (1 - v / REGION_COUNT)).toFixed(1);
  const pts = history.power;
  const order = [...history.realms].sort((a, b) => b.peak - a.peak);
  let base = pts.map(() => 0);
  let paths = '';
  for (const r of order) {
    const top = pts.map((p, i) => base[i] + (p.prov[r.key] ?? 0));
    if (top.every((v, i) => v === base[i])) continue;
    const up = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.tick)},${y(top[i])}`).join('');
    const down = pts.map((p, i) => `L${x(pts[pts.length - 1 - i].tick)},${y(base[pts.length - 1 - i])}`).join('');
    paths += `<path d="${up}${down}Z" fill="${realmColor(r, highlightKey === null || highlightKey === r.key ? 0.85 : 0.18)}" stroke="var(--bg-card)" stroke-width="0.6"><title>${esc(r.name)} (peak ${r.peak} provinces)</title></path>`;
    base = top;
  }
  let grid = '';
  for (let v = 0; v <= REGION_COUNT; v += 12) {
    grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="hist-grid"/><text x="${L - 4}" y="${Number(y(v)) + 4}" text-anchor="end" class="hist-label">${v}</text>`;
  }
  const mark = markTick === null ? '' : `<line x1="${x(markTick)}" x2="${x(markTick)}" y1="${T}" y2="${H - B}" class="hist-mark"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" class="history-svg" role="img" aria-label="Provinces per realm over time">${grid}<g transform="translate(0,0)">${axisLabels(x, maxT, H - B, fmtTick, W).replace(/y1="0"/g, `y1="${T}"`)}</g>${paths}${mark}</svg>`;
}

/**
 * Wars on rows that wars which don't overlap in time can share, first come first seated, with a
 * small gap so two wars never touch. Returns each war's row (same order as `wars`) and the count.
 */
export function packWarRows(wars, endTick, gapTicks = Math.max(1, Math.round(endTick / 300))) {
  const rowEnds = [];
  const rows = wars.map((w) => {
    const end = w.end ?? endTick;
    let i = rowEnds.findIndex((e) => e + gapTicks <= w.start);
    if (i < 0) { i = rowEnds.length; rowEnds.push(end); } else rowEnds[i] = end;
    return i;
  });
  return { rows, count: rowEnds.length };
}

/**
 * Every war as a bar on the time axis, in both sides' colors: one row per war, or `packed` onto
 * shared rows (the overview's full-width chart, a month has hundreds of wars).
 */
export function renderWarsSvg(history, { markTick = null, width = 600, packed = false, fmtTick = (t) => `Day ${Math.floor(t / TICKS_PER_DAY) + 1}`, padLeft = 4, padRight = 8 } = {}) {
  // padLeft / padRight: the tree of realms passes its own margins so the two share one time axis (0.6).
  const W = width, L = padLeft, R = padRight, T = 4, B = 22;
  const rowH = packed ? 12 : 8;
  const bandH = packed ? 5 : 3;
  const ws = history.wars;
  const maxT = Math.max(1, history.tick);
  const layout = packed ? packWarRows(ws, maxT) : { rows: ws.map((_, i) => i), count: ws.length };
  const H = T + Math.max(1, layout.count) * rowH + B;
  const x = (t) => (L + ((W - L - R) * t) / maxT).toFixed(1);
  const byKey = new Map(history.realms.map((r) => [r.key, r]));
  let bars = '';
  ws.forEach((w, i) => {
    const endT = w.end ?? maxT;
    const yy = T + layout.rows[i] * rowH;
    const wd = Math.max(2, Number(x(endT)) - Number(x(w.start))).toFixed(1);
    const live = markTick !== null && w.start <= markTick && (w.end === null || w.end > markTick);
    const hours = Math.round((endT - w.start) / TICKS_PER_HOUR);
    bars += `<g opacity="${markTick === null || live ? 1 : 0.5}"><rect x="${x(w.start)}" y="${yy}" width="${wd}" height="${bandH}" fill="${realmColor(byKey.get(w.aKey))}"/><rect x="${x(w.start)}" y="${yy + bandH}" width="${wd}" height="${bandH}" fill="${realmColor(byKey.get(w.bKey))}"/><title>${esc(w.a)} vs ${esc(w.b)}: ${hours} h, ${w.captures} provinces taken${w.end === null ? ' (still going)' : ''}</title></g>`;
  });
  const mark = markTick === null ? '' : `<line x1="${x(markTick)}" x2="${x(markTick)}" y1="${T}" y2="${H - B}" class="hist-mark"/>`;
  const axis = axisLabels(x, maxT, H - B, fmtTick, W).replace(/y1="0"/g, `y1="${T}"`);
  return `<svg viewBox="0 0 ${W} ${H}" class="history-svg" role="img" aria-label="Wars over time">${axis}${bars}${mark}</svg>`;
}
