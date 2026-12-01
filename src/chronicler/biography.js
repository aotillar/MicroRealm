// Tiny Civilizations — realm biographies (tasks.md 2.9).
//
// A page per realm, from the world history (history.js) and its lineage (2.8): how it
// was born, how far it grew and when, its rulers, its wars won and lost, the landmarks
// and relics it held, its biggest moments, and for each of those the chain of causes
// behind it (aux_ref, resolved against every event of the world) and its why card (2.6).

import { EventType, FACTION_COUNT, REGION_COUNT } from '../sim/constants.js';
import { getFactionName, getRegionName, getEventTypeName, getCauseTagName } from './names.js';
import { namesAt } from './lineage.js';
import { explainEvent } from './why.js';
import { realmKeyOf } from './lineage_tree.js';

const TICKS_PER_HOUR = 120;
const BIG = new Set([
  EventType.WAR_DECLARED, EventType.PEACE_SIGNED, EventType.CAPITAL_SACKED, EventType.CONFEDERATE_PARTITION,
  EventType.DYNASTY_EXTINCT, EventType.RELIGIOUS_SCHISM, EventType.HEGEMON_COALITION, EventType.RELIC_FORGED,
  EventType.LANDMARK_FOUNDED, EventType.LANDMARK_CHANGED_HANDS, EventType.REBELLION_ERUPTED,
  EventType.FOREIGN_FIRST_CONTACT, EventType.TECH_REVERSE_ENGINEERED, EventType.PROVINCE_CAPTURED,
]);

/** The chain of causes behind one event, oldest first, from every event of the world. */
function sharesActorOrPlace(parent, cur) {
  const actor = (x) => x < FACTION_COUNT && (x === cur.actorA || x === cur.actorB);
  return actor(parent.actorA) || actor(parent.actorB) || (cur.regionId !== 0xFF && parent.regionId === cur.regionId);
}

export function chainOf(ev, allEvents, maxDepth = 5) {
  const chain = [];
  let cur = ev;
  for (let d = 0; d < maxDepth && cur; d++) {
    if (cur.auxRef === undefined || cur.actorA >= FACTION_COUNT) break;
    // aux_ref is a ring slot: the parent is the latest event in that slot before this one.
    let parent = null;
    for (let i = allEvents.indexOf(cur) - 1; i >= 0; i--) {
      if (allEvents[i].slot === cur.auxRef) { parent = allEvents[i]; break; }
    }
    if (!parent || parent.tick > cur.tick) break;
    // Slot 0 is also "no cause yet" (the engine's initial last-event table), so a link to it
    // only counts if the two share a realm or a place, as in sifter.js buildCausalChain.
    if (cur.auxRef === 0 && !sharesActorOrPlace(parent, cur)) break;
    chain.unshift(parent);
    cur = parent;
  }
  return chain;
}

/**
 * @param {string} realmKey  `${slot}:${nameSeed}` (lineage and history use the same key)
 * @param {object} history   buildWorldHistory()
 * @param {object} lineage   buildLineage()
 */
export function buildBiography(realmKey, history, lineage, { fmtTick = (t) => `tick ${t}`, config = null } = {}) {
  const realm = lineage.realms.get(realmKey);
  if (!realm) return null;
  const st = history.state;
  const worldSeed = st.getWorldSeed();
  const ledger = history.ledger;
  const view = (t) => namesAt(ledger, st, t);
  const place = (r) => (r < REGION_COUNT ? getRegionName(worldSeed, r) : 'the open sea');
  const nameOf = (f, t) => (f < FACTION_COUNT ? getFactionName(view(t), f) : f >= 0xF0 && f !== 0xFF ? 'a foreign island' : 'rebels');
  const end = realm.diedTick ?? history.tick;
  const mine = (e) => e.tick >= realm.bornTick && e.tick <= end && (e.actorA === realm.slot || e.actorB === realm.slot);
  const events = history.events.filter(mine);

  // Provinces over time, from the history's hourly samples.
  const series = history.power.filter((p) => p.tick >= realm.bornTick && p.tick <= end).map((p) => ({ tick: p.tick, n: p.prov[realmKey] ?? 0 }));
  const peak = series.reduce((best, p) => (p.n > best.n ? p : best), { tick: realm.bornTick, n: 0 });
  const start = series[0]?.n ?? 0;
  const now = realm.diedTick === null ? series[series.length - 1]?.n ?? 0 : 0;

  const count = (pred) => events.filter(pred).length;
  const took = count((e) => (e.eventType === EventType.PROVINCE_CAPTURED || e.eventType === EventType.CAPITAL_SACKED) && e.actorA === realm.slot);
  const lost = count((e) => (e.eventType === EventType.PROVINCE_CAPTURED || e.eventType === EventType.CAPITAL_SACKED) && e.actorB === realm.slot);
  const sacked = count((e) => e.eventType === EventType.CAPITAL_SACKED && e.actorB === realm.slot);
  const sacks = count((e) => e.eventType === EventType.CAPITAL_SACKED && e.actorA === realm.slot);
  const relics = events.filter((e) => e.eventType === EventType.RELIC_FORGED && e.actorA === realm.slot);
  const landmarks = events.filter((e) => (e.eventType === EventType.LANDMARK_FOUNDED || e.eventType === EventType.LANDMARK_CHANGED_HANDS) && e.actorA === realm.slot);
  const wars = history.wars.filter((w) => w.aKey === realmKey || w.bKey === realmKey);
  const longest = wars.reduce((b, w) => (((w.end ?? history.tick) - w.start) > ((b?.end ?? history.tick) - (b?.start ?? 0)) ? w : b), null);
  const risings = count((e) => e.eventType === EventType.REBELLION_ERUPTED && e.actorB === realm.slot);

  // The story, in a few plain sentences built from those numbers.
  const parent = realm.parentKey ? lineage.realms.get(realm.parentKey) : null;
  const first = realm.rulers[0];
  const last = realm.rulers[realm.rulers.length - 1];
  const story = [];
  story.push(realm.bornHow === 'founding'
    ? `${realm.name} was one of the island's first realms, ${start} province${start === 1 ? '' : 's'} at the founding under ${first?.name ?? 'its first ruler'}.`
    : `${realm.name} was born ${fmtTick(realm.bornTick)} in a ${realm.bornHow}${parent ? ` out of ${parent.name}` : ''}, under ${first?.name ?? 'its first ruler'}.`);
  if (peak.n > start) story.push(`It grew to ${peak.n} provinces by ${fmtTick(peak.tick)}.`);
  if (wars.length) {
    story.push(`It fought ${wars.length} war${wars.length === 1 ? '' : 's'}, taking ${took} province${took === 1 ? '' : 's'} and losing ${lost}` +
      (sacks ? `; it sacked ${sacks} capital${sacks === 1 ? '' : 's'}` : '') + (sacked ? `, and its own capital fell ${sacked} time${sacked === 1 ? '' : 's'}` : '') + '.');
    if (longest) {
      const enemy = longest.aKey === realmKey ? longest.b : longest.a;
      story.push(`Its longest war, against ${enemy}, lasted ${Math.round(((longest.end ?? history.tick) - longest.start) / TICKS_PER_HOUR)} h${longest.end === null ? ' and is still going' : ''}.`);
    }
  }
  if (risings) story.push(`${risings} of its provinces rose against it.`);
  if (relics.length || landmarks.length) story.push(`It forged ${relics.length} relic${relics.length === 1 ? '' : 's'} and founded or seized ${landmarks.length} landmark${landmarks.length === 1 ? '' : 's'}.`);
  if (realm.children.length) {
    const kids = realm.children.map((k) => lineage.realms.get(k)?.name).filter(Boolean);
    story.push(`${kids.join(', ')} ${kids.length === 1 ? 'was' : 'were'} born out of it.`);
  }
  story.push(realm.diedTick !== null
    ? `It fell ${fmtTick(realm.diedTick)}${realm.diedHow ? `: ${realm.diedHow}` : ''}, after ${realm.rulers.length} ruler${realm.rulers.length === 1 ? '' : 's'}.`
    : `Today it holds ${now} province${now === 1 ? '' : 's'} under ${last?.name ?? 'its ruler'}, the ${ordinal(realm.rulers.length)} of its line.`);

  // Biggest moments, each with its chain of causes and its why card.
  // At most two of a kind, so a realm that forges relics daily still shows its wars.
  const perType = new Map();
  const moments = events
    .filter((e) => BIG.has(e.eventType) && e.salience >= 9)
    .sort((a, b) => b.salience - a.salience || b.tick - a.tick)
    .filter((e) => {
      const n = perType.get(e.eventType) ?? 0;
      perType.set(e.eventType, n + 1);
      return n < 2;
    })
    .slice(0, 6)
    .sort((a, b) => a.tick - b.tick)
    .map((e) => ({
      tick: e.tick, when: fmtTick(e.tick), typeName: getEventTypeName(e.eventType),
      text: `${getEventTypeName(e.eventType)}: ${nameOf(e.actorA, e.tick)}${e.actorB < FACTION_COUNT ? ` vs ${nameOf(e.actorB, e.tick)}` : ''}${e.regionId < REGION_COUNT ? ` at ${place(e.regionId)}` : ''}`,
      chain: chainOf(e, history.events).map((c) => ({
        when: fmtTick(c.tick), text: `${getEventTypeName(c.eventType)}: ${nameOf(c.actorA, c.tick)}${c.regionId < REGION_COUNT ? ` at ${place(c.regionId)}` : ''} (${getCauseTagName(c.causeTag)})`,
      })),
      why: explainEvent(e, { probe: history.probe, stateView: st, ledger, worldSeed }),
    }));

  return {
    key: realmKey, name: realm.name, slot: realm.slot, bornTick: realm.bornTick, bornHow: realm.bornHow,
    diedTick: realm.diedTick, parent: parent?.name ?? null, children: realm.children.map((k) => lineage.realms.get(k)?.name),
    rulers: realm.rulers, series, story,
    stats: { startProvinces: start, peakProvinces: peak.n, peakTick: peak.tick, provincesNow: now, wars: wars.length, took, lost, sacks, sacked, risings, relics: relics.length, landmarks: landmarks.length },
    moments,
  };
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** A biography as plain text (for the terminal). */
export function formatBiographyText(b) {
  if (!b) return '';
  const out = [`=== ${b.name.toUpperCase()} ===`, '', b.story.join(' '), ''];
  out.push(`Rulers (${b.rulers.length}): ${b.rulers.map((r) => r.name.split(' of ')[0]).join(' · ')}`);
  for (const m of b.moments) {
    out.push('', `[${m.when}] ${m.text}`);
    if (m.chain.length) out.push('    how it came to this:');
    for (const c of m.chain) out.push(`      · [${c.when}] ${c.text}`);
    if (m.why) for (const l of m.why.lines) out.push(`    why: ${l}`);
  }
  return out.join('\n');
}

export { realmKeyOf };
