// MicroRealm — the long view: a whole world at a glance (tasks.md 2.18).
//
// For a reader who looks in once a day, or once in three weeks, and cares about what plays
// out over weeks (docs/reading-the-world-design-notes.md):
//   - since your last visit: a few lines comparing then and now;
//   - the ages: the world's life cut where the largest realm changes, each age named by it;
//     a realm that led for only one look is folded into "a time of turmoil";
//   - the great events of each age, as marks on the ribbon;
//   - records: the long-run contrasts (oldest realm, longest war, greatest fall and rise,
//     most fought over, never taken, longest reign);
//   - a followed realm, and when it falls, the realm that carries its thread.
//
// Everything comes from buildWorldHistory (history.js) and buildLineage (lineage_tree.js):
// PC only, nothing on the boards or the tape changes. Ages and records are read from what
// the rules produced; nothing here is a target.

import { EventType, FACTION_COUNT, REGION_COUNT } from '../sim/constants.js';
import { getFactionName, getRegionName, getEventTypeName } from './names.js';
import { namesAt } from './lineage.js';

const TICKS_PER_HOUR = 120;
const TICKS_PER_DAY = 2880;
// About this many looks across a world's life decide its ages: one a day for a month-old
// world, one every three days at three months, one an hour on its first day. A realm that is
// largest at a single look is turmoil, so the folding grows with the world.
const LOOKS_PER_LIFE = 30;

// Events that can be one of an age's great events (the same kinds a biography calls big).
const GREAT = new Set([
  EventType.WAR_DECLARED, EventType.PEACE_SIGNED, EventType.CAPITAL_SACKED, EventType.CONFEDERATE_PARTITION,
  EventType.DYNASTY_EXTINCT, EventType.RELIGIOUS_SCHISM, EventType.HEGEMON_COALITION, EventType.RELIC_FORGED,
  EventType.LANDMARK_FOUNDED, EventType.LANDMARK_CHANGED_HANDS, EventType.REBELLION_ERUPTED,
  EventType.FOREIGN_FIRST_CONTACT, EventType.TECH_REVERSE_ENGINEERED, EventType.PROVINCE_CAPTURED,
]);
// Era shifts (Age of Legends, Golden Age...) are left out: they're the world's weather, shown in
// the top bar, and would read as rivals to these realm-named ages.
const GREAT_PER_AGE = 3;

export const dayOf = (tick) => Math.floor(tick / TICKS_PER_DAY) + 1;

/** "Kingdom of Dravunspire" -> "Dravunspire" (the part after the last " of "). */
export function shortRealmName(name) {
  const i = name.lastIndexOf(' of ');
  return i >= 0 ? name.slice(i + 4) : name;
}

/** The hourly sample at or before `tick`. */
function sampleAt(power, tick) {
  let lo = 0, hi = power.length - 1, best = power[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (power[mid].tick <= tick) { best = power[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}

/** The realm holding the most provinces in a sample; a tie keeps `prefer` if it is among the tied. */
function largestIn(sample, prefer = null) {
  let key = null, n = -1;
  for (const [k, v] of Object.entries(sample?.prov ?? {})) {
    if (v > n || (v === n && (k === prefer || (key !== prefer && k < key)))) { key = k; n = v; }
  }
  return key === null ? null : { key, n };
}

/** The interval between looks: about LOOKS_PER_LIFE across the life, whole hours, at least one. */
export function lookInterval(endTick) {
  return Math.max(TICKS_PER_HOUR, Math.round(endTick / LOOKS_PER_LIFE / TICKS_PER_HOUR) * TICKS_PER_HOUR);
}

/**
 * The world's ages. Each look names the largest realm; runs of two or more looks by one realm
 * are its age, and the looks between them (each led by someone different) are turmoil.
 * @returns {Array<{ from, to, key|null, turmoil, leaders: string[] }>}
 */
export function computeAges(history) {
  const end = history.tick;
  if (!history.power?.length || end <= 0) return [];
  const step = lookInterval(end);
  const looks = [];
  let prev = null;
  for (let t = step; t < end + step; t += step) {
    const at = Math.min(t, end);
    const lead = largestIn(sampleAt(history.power, at), prev);
    looks.push({ at, key: lead?.key ?? null });
    prev = lead?.key ?? null;
    if (at === end) break;
  }
  // Runs of the same leader.
  const runs = [];
  for (const l of looks) {
    const last = runs[runs.length - 1];
    if (last && last.key === l.key) { last.to = l.at; last.looks++; } else runs.push({ from: last ? last.to : 0, to: l.at, key: l.key, looks: 1 });
  }
  // A one-look run is turmoil; neighbouring turmoil merges.
  const ages = [];
  for (const r of runs) {
    const turmoil = r.looks < 2 || r.key === null;
    const last = ages[ages.length - 1];
    if (turmoil && last?.turmoil) {
      last.to = r.to;
      if (r.key && !last.leaders.includes(r.key)) last.leaders.push(r.key);
    } else {
      ages.push({ from: r.from, to: r.to, key: turmoil ? null : r.key, turmoil, leaders: r.key ? [r.key] : [] });
    }
  }
  return ages;
}

/** How many times each province changed hands, hour by hour (history.frames). */
export function provinceChurn(history) {
  const churn = new Array(REGION_COUNT).fill(0);
  const frames = history.frames ?? [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1].owners, b = frames[i].owners;
    for (let r = 0; r < REGION_COUNT; r++) if (a[r] !== b[r]) churn[r]++;
  }
  return churn;
}

/**
 * @param {object} history  buildWorldHistory()
 * @param {object} lineage  buildLineage()
 * @param {object} [o]
 * @param {number|null} [o.sinceTick]  the tick of the reader's last visit (null on a first visit)
 * @param {string|null} [o.followKey]  `${slot}:${nameSeed}` of the followed realm
 * @param {(tick:number)=>string} [o.fmtTick]  a time label (the clock mapper's, or a day)
 */
export function buildLongView(history, lineage, { sinceTick = null, followKey = null, fmtTick = (t) => `day ${dayOf(t)}` } = {}) {
  const st = history.state;
  const worldSeed = st.getWorldSeed();
  const end = history.tick;
  const realmByKey = new Map(history.realms.map((r) => [r.key, r]));
  const name = (key) => lineage.realms.get(key)?.name ?? realmByKey.get(key)?.name ?? 'an unknown realm';
  const short = (key) => shortRealmName(name(key));
  const place = (r) => (r < REGION_COUNT ? getRegionName(worldSeed, r) : 'the open sea');
  const view = (t) => namesAt(history.ledger, st, t);
  const actor = (f, t) => (f < FACTION_COUNT ? getFactionName(view(t), f) : f >= 0xF0 && f !== 0xFF ? 'a foreign island' : 'rebels');
  const provAt = (key, tick) => sampleAt(history.power, tick)?.prov?.[key] ?? 0;
  const alive = (key) => { const r = lineage.realms.get(key); return r ? r.diedTick === null : (sampleAt(history.power, end)?.prov?.[key] ?? 0) > 0; };

  // --- Ages, each with its story and its great events.
  const ordinalAge = new Map();
  const ages = computeAges(history).map((a) => {
    const inAge = (t) => t > a.from && t <= a.to;
    const born = [...lineage.realms.values()].filter((r) => r.bornTick > 0 && inAge(r.bornTick));
    const fell = [...lineage.realms.values()].filter((r) => r.diedTick !== null && inAge(r.diedTick) && !(r.diedTick === end && alive(r.key)));
    const warsBegun = history.wars.filter((w) => inAge(w.start)).length;
    const story = [];
    let title;
    let peak = null;
    if (a.turmoil) {
      const who = a.leaders.map(short);
      title = 'A Time of Turmoil';
      story.push(who.length > 1
        ? `No realm stayed largest: ${listOf(who)} each led in turn.`
        : `No realm held the lead for long.`);
    } else {
      const nth = (ordinalAge.get(a.key) ?? 0) + 1;
      ordinalAge.set(a.key, nth);
      title = `The ${nth > 1 ? `${ordinalWord(nth)} ` : ''}Age of ${short(a.key)}`;
      peak = history.power.filter((p) => p.tick > a.from && p.tick <= a.to).reduce((b, p) => ((p.prov[a.key] ?? 0) > b.n ? { tick: p.tick, n: p.prov[a.key] } : b), { tick: a.to, n: 0 });
      story.push(`${name(a.key)} was the largest realm, peaking at ${peak.n} of ${REGION_COUNT} provinces ${fmtTick(peak.tick)}.`);
    }
    story.push(`${warsBegun} war${warsBegun === 1 ? '' : 's'} began.`);
    if (fell.length) story.push(`${listOf(fell.map((r) => r.name))} fell.`);
    if (born.length) story.push(`${listOf(born.map((r) => r.name))} ${born.length === 1 ? 'was' : 'were'} born.`);
    const perType = new Map();
    const great = history.events
      .filter((e) => inAge(e.tick) && GREAT.has(e.eventType) && e.salience >= 11)
      .sort((x, y) => y.salience - x.salience || x.tick - y.tick)
      .filter((e) => { const n = perType.get(e.eventType) ?? 0; perType.set(e.eventType, n + 1); return n < 1; })
      .slice(0, GREAT_PER_AGE)
      .sort((x, y) => x.tick - y.tick)
      .map((e) => ({
        tick: e.tick, when: fmtTick(e.tick), salience: e.salience, regionId: e.regionId,
        text: describeGreat(e, (f) => actor(f, e.tick), place),
      }));
    return { ...a, title, story, great, peak, fromDay: dayOf(a.from), toDay: dayOf(Math.max(a.from, a.to - 1)), ongoing: a.to === end };
  });

  // --- Records.
  const churn = provinceChurn(history);
  const records = [];
  const realmsAll = [...lineage.realms.values()];
  const living = realmsAll.filter((r) => r.diedTick === null);
  if (living.length) {
    const oldest = living.reduce((b, r) => (r.bornTick < b.bornTick || (r.bornTick === b.bornTick && provAt(r.key, end) > provAt(b.key, end)) ? r : b));
    const sameAge = living.filter((r) => r.bornTick === oldest.bornTick).length;
    records.push({ id: 'oldest', label: 'Oldest realm', key: oldest.key,
      text: `${oldest.name}, ${oldest.bornTick === 0 ? 'alive since the founding' : `born ${fmtTick(oldest.bornTick)}`}${sameAge > 1 ? ` (one of ${sameAge})` : ''}` });
  }
  const warLen = (w) => (w.end ?? end) - w.start;
  const longestWar = history.wars.reduce((b, w) => (!b || warLen(w) > warLen(b) ? w : b), null);
  if (longestWar) {
    records.push({ id: 'longest-war', label: 'Longest war', tick: longestWar.start,
      text: `${shortRealmName(longestWar.a)} v ${shortRealmName(longestWar.b)}, ${spanText(warLen(longestWar))}${longestWar.end === null ? ' and still going' : ''}, ${longestWar.captures} province${longestWar.captures === 1 ? '' : 's'} taken` });
  }
  // Greatest fall: the largest drop from a realm's peak to its end (or today).
  let fall = null, rise = null;
  for (const r of realmByKey.values()) {
    let lo = Infinity, loTick = 0, bestRise = null, pk = { n: 0, tick: 0 };
    for (const p of history.power) {
      const n = p.prov[r.key] ?? 0;
      if (p.tick < r.first) continue;
      if (n > pk.n) pk = { n, tick: p.tick };
      if (n < lo) { lo = n; loTick = p.tick; }
      if (!bestRise || n - lo > bestRise.gain) bestRise = { gain: n - lo, from: lo, fromTick: loTick, to: n, tick: p.tick };
    }
    const now = provAt(r.key, end);
    const drop = pk.n - now;
    if (!fall || drop > fall.drop) fall = { key: r.key, drop, peak: pk.n, peakTick: pk.tick, now };
    if (bestRise && (!rise || bestRise.gain > rise.gain)) rise = { key: r.key, ...bestRise };
  }
  if (fall && fall.drop > 0) {
    records.push({ id: 'greatest-fall', label: 'Greatest fall', key: fall.key, tick: fall.peakTick,
      text: `${name(fall.key)}, ${fall.peak} provinces ${fmtTick(fall.peakTick)} to ${fall.now === 0 ? 'none (fallen)' : fall.now}` });
  }
  if (rise && rise.gain > 0) {
    records.push({ id: 'greatest-rise', label: 'Greatest rise', key: rise.key, tick: rise.tick,
      text: `${name(rise.key)}, ${rise.from} to ${rise.to} provinces, ${fmtTick(rise.fromTick)} to ${fmtTick(rise.tick)}` });
  }
  const mostFought = churn.reduce((b, n, r) => (n > churn[b] ? r : b), 0);
  if (churn[mostFought] > 0) {
    records.push({ id: 'most-fought', label: 'Most fought over', regionId: mostFought,
      text: `${place(mostFought)}, changed hands ${churn[mostFought]} times` });
  }
  const never = churn.map((n, r) => (n === 0 ? r : -1)).filter((r) => r >= 0);
  records.push({ id: 'never-taken', label: 'Never changed hands', regions: never,
    text: never.length === 0 ? 'none: every province has changed hands'
      : `${never.length} province${never.length === 1 ? '' : 's'}${never.length <= 3 ? `: ${listOf(never.map(place))}` : `, among them ${listOf(never.slice(0, 2).map(place))}`}` });
  let reign = null;
  for (const r of realmsAll) for (const ru of r.rulers) if (!reign || ru.reignHours > reign.ru.reignHours) reign = { r, ru };
  if (reign) {
    records.push({ id: 'longest-reign', label: 'Longest reign', key: reign.r.key, tick: reign.ru.fromTick,
      text: `${reign.ru.name}, ${spanText(reign.ru.reignHours * TICKS_PER_HOUR)}${reign.ru.toTick === null && reign.r.diedTick === null ? ', still reigning' : ''}` });
  }

  // --- Since your last visit.
  let since = null;
  if (sinceTick !== null && sinceTick >= 0 && sinceTick < end) {
    const lines = [];
    const then = largestIn(sampleAt(history.power, sinceTick));
    const now = largestIn(sampleAt(history.power, end), then?.key);
    const curAge = ages[ages.length - 1];
    if (now && then && now.key === then.key) {
      const startOfLead = curAge && !curAge.turmoil && curAge.key === now.key ? curAge.from : null;
      lines.push(`${name(now.key)} still holds the most land (${now.n} provinces, ${then.n} then)${startOfLead !== null ? `, on top since ${fmtTick(startOfLead)}` : ''}.`);
    } else if (now) {
      lines.push(`${name(now.key)} is now the largest realm (${now.n} provinces), overtaking ${then ? `${name(then.key)} (${provAt(then.key, end)} now, ${then.n} then)` : 'no one'}.`);
    }
    const newAges = ages.filter((a) => a.from > sinceTick);
    if (newAges.length) lines.push(`${newAges.length === 1 ? 'A new age began' : `${newAges.length} new ages began`}: ${listOf(newAges.map((a) => `${a.title} (${fmtTick(a.from)})`))}.`);
    const fellSince = realmsAll.filter((r) => r.diedTick !== null && r.diedTick > sinceTick);
    const bornSince = realmsAll.filter((r) => r.bornTick > sinceTick);
    if (fellSince.length || bornSince.length) {
      const parts = [];
      if (fellSince.length) parts.push(`${listOf(fellSince.map((r) => r.name))} fell`);
      if (bornSince.length) parts.push(`${listOf(bornSince.map((r) => r.name))} ${bornSince.length === 1 ? 'was' : 'were'} born`);
      lines.push(`${parts.join('; ')}.`);
    } else {
      lines.push('No realm rose or fell.');
    }
    const warsSince = history.wars.filter((w) => w.start > sinceTick).length;
    const takenSince = history.events.filter((e) => e.tick > sinceTick && (e.eventType === EventType.PROVINCE_CAPTURED || e.eventType === EventType.CAPITAL_SACKED)).length;
    lines.push(`${warsSince} war${warsSince === 1 ? '' : 's'} began and ${takenSince} province${takenSince === 1 ? '' : 's'} were taken.`);
    since = { tick: sinceTick, when: fmtTick(sinceTick), lines };
  }

  // --- The followed realm, and who carries its thread if it fell.
  let follow = null;
  if (followKey && lineage.realms.has(followKey)) {
    const r = lineage.realms.get(followKey);
    const heir = r.diedTick === null ? null : heirOf(followKey, lineage, history, provAt);
    const lines = [];
    const nowN = provAt(followKey, end);
    if (r.diedTick === null) {
      const ruler = r.rulers[r.rulers.length - 1];
      lines.push(`${r.name} holds ${nowN} province${nowN === 1 ? '' : 's'} under ${ruler?.name ?? 'its ruler'}.`);
      if (since) {
        const thenN = provAt(followKey, since.tick);
        const newRulers = r.rulers.filter((x) => x.fromTick > since.tick).length;
        lines.push(`Since your visit: ${thenN} to ${nowN} provinces${newRulers ? `, ${newRulers} new ruler${newRulers === 1 ? '' : 's'}` : ''}.`);
      }
    } else {
      lines.push(`${r.name} fell ${fmtTick(r.diedTick)}${r.diedHow ? ` (${r.diedHow})` : ''}, after ${r.rulers.length} ruler${r.rulers.length === 1 ? '' : 's'}.`);
      if (heir) lines.push(`Its thread carries on in ${name(heir.key)}, ${heir.why}; it holds ${provAt(heir.key, end)} province${provAt(heir.key, end) === 1 ? '' : 's'}.`);
      else lines.push('Nothing of it carries on.');
    }
    follow = { key: followKey, name: r.name, alive: r.diedTick === null, heir, lines,
      series: history.power.map((p) => ({ tick: p.tick, n: p.prov[followKey] ?? 0 })) };
  }

  return {
    endTick: end, days: end / TICKS_PER_DAY, lookTicks: lookInterval(end),
    realmsAlive: living.length, realmsEver: realmsAll.length, wars: history.wars.length,
    ages, records, churn, since, follow,
  };
}

/**
 * Who carries a fallen realm's thread: its largest living offshoot (a rebellion or partition
 * born out of it, or of one of its offshoots), else the realm that took the most of its land,
 * followed on if that one fell too.
 */
export function heirOf(key, lineage, history, provAt = (k, t) => 0) {
  const end = history.tick;
  const seen = new Set();
  let cur = key;
  let why = null;
  for (let hop = 0; hop < 8 && cur && !seen.has(cur); hop++) {
    seen.add(cur);
    const r = lineage.realms.get(cur);
    if (!r) return null;
    if (r.diedTick === null && cur !== key) return { key: cur, why };
    // Offshoots, depth first; the living one holding the most land.
    const offspring = [];
    const walk = (k) => { for (const c of lineage.realms.get(k)?.children ?? []) { offspring.push(c); walk(c); } };
    walk(cur);
    const livingKids = offspring.filter((k) => lineage.realms.get(k)?.diedTick === null).sort((a, b) => provAt(b, end) - provAt(a, end));
    if (livingKids.length) {
      const kid = lineage.realms.get(livingKids[0]);
      return { key: kid.key, why: `born out of ${cur === key ? 'it' : r.name} in a ${kid.bornHow} ${kid.bornTick ? `on day ${dayOf(kid.bornTick)}` : ''}`.trim() };
    }
    // Who took its land while it lived.
    const takers = new Map();
    for (const e of history.events) {
      if (e.tick < r.bornTick || e.tick > (r.diedTick ?? end)) continue;
      if ((e.eventType === EventType.PROVINCE_CAPTURED || e.eventType === EventType.CAPITAL_SACKED) && e.actorB === r.slot && e.actorA < FACTION_COUNT) {
        const e2 = history.ledger.entryAt(e.actorA, e.tick);
        if (!e2) continue;
        const k = `${e.actorA}:${e2.nameSeed >>> 0}`;
        takers.set(k, (takers.get(k) ?? 0) + 1);
      }
    }
    const best = [...takers.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!best) return null;
    why = `which took ${best[1]} of ${cur === key ? 'its' : `${r.name}'s`} provinces`;
    cur = best[0];
  }
  return null;
}

/** One great event in a plain sentence. */
function describeGreat(e, who, place) {
  const A = who(e.actorA), B = who(e.actorB), at = e.regionId < REGION_COUNT ? place(e.regionId) : null;
  switch (e.eventType) {
    case EventType.CAPITAL_SACKED: return `${A} sacked ${at ?? 'the capital'}, capital of ${B}`;
    case EventType.PROVINCE_CAPTURED: return `${A} took ${at ?? 'a province'} from ${B}`;
    case EventType.DYNASTY_EXTINCT: return `${A} fell${at ? ` with ${at}` : ''}`;
    case EventType.CONFEDERATE_PARTITION: return `${B} split apart; ${A} broke away${at ? ` at ${at}` : ''}`;
    case EventType.REBELLION_ERUPTED: return `${at ?? 'A province'} rose against ${B}${e.actorA < FACTION_COUNT ? `, founding ${A}` : ''}`;
    case EventType.WAR_DECLARED: return `${A} declared war on ${B}`;
    case EventType.PEACE_SIGNED: return `${A} and ${B} made peace`;
    case EventType.HEGEMON_COALITION: return `A coalition rose against ${e.actorB < FACTION_COUNT ? B : A}`;
    case EventType.RELIC_FORGED: return `${A} forged a relic${at ? ` at ${at}` : ''}`;
    case EventType.LANDMARK_FOUNDED: return `${A} founded a landmark${at ? ` at ${at}` : ''}`;
    case EventType.LANDMARK_CHANGED_HANDS: return `${A} seized the landmark at ${at ?? 'a province'}${e.actorB < FACTION_COUNT ? ` from ${B}` : ''}`;
    case EventType.RELIGIOUS_SCHISM: return `A schism split the faith of ${A}${at ? ` at ${at}` : ''}`;
    case EventType.FOREIGN_FIRST_CONTACT: return `${A} met another island for the first time`;
    case EventType.TECH_REVERSE_ENGINEERED: return `${A} copied a foreign craft`;
    default: return `${getEventTypeName(e.eventType)}: ${A}${at ? ` at ${at}` : ''}`;
  }
}

function spanText(ticks) {
  const h = ticks / TICKS_PER_HOUR;
  if (h < 48) return `${Math.round(h)} hours`;
  return `${Math.round(h / 24)} days`;
}

function listOf(items) {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  if (items.length > 4) return `${items.slice(0, 3).join(', ')} and ${items.length - 3} others`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function ordinalWord(n) {
  return ['', 'First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth'][n] ?? `${n}th`;
}
