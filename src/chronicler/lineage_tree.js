// Tiny Civilizations — lineage trees (tasks.md 2.8).
//
// Two trees, both rebuilt from the name ledger (who held each faction slot when) and
// the world's events:
//   - realm families: a realm is born at the founding, or out of another realm (a
//     rebellion or a confederate partition), or from nothing (a phoenix tribe); it dies
//     when its dynasty dies out or its slot passes to another realm;
//   - dynasties: within a realm, every ruler in order, with generation, reign, and age
//     at death (the MONARCH_DEATH event carries it).
// A realm's key is `${slot}:${nameSeed}`, the same key the history charts use.

import { EventType, FACTION_COUNT, FactionAliveFlags, CauseTag } from '../sim/constants.js';
import { getFactionName, getMonarchTitleAndName } from './names.js';

const ALIVE = FactionAliveFlags.ALIVE;
const TICKS_PER_HOUR = 120;

export const realmKeyOf = (slot, nameSeed) => `${slot}:${nameSeed >>> 0}`;

/**
 * @param {object} o
 * @param {import('./lineage.js').NameLedger} o.ledger  observed through the whole replay
 * @param {Array} o.events  every event of the world, oldest first (history.events)
 * @param {object} o.stateView  the world now
 * @returns {{ realms: Map<string, object>, roots: string[] }}
 */
export function buildLineage({ ledger, events = [], stateView, endTick = stateView.getTick() }) {
  const realms = new Map();
  const viewAt = (t) => ledger.viewAt(stateView, t);

  // 1. Realms and their rulers, slot by slot, from the ledger's identity changes.
  for (let f = 0; f < FACTION_COUNT; f++) {
    const list = ledger.slots[f] ?? [];
    let realm = null;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const alive = (e.aliveFlags & ALIVE) !== 0;
      const key = realmKeyOf(f, e.nameSeed);
      if (!realm || realm.key !== key) {
        if (realm && realm.diedTick === null) realm.diedTick = e.fromTick;
        if (!alive) { realm = null; continue; }
        realm = realms.get(key) ?? {
          key, slot: f, nameSeed: e.nameSeed >>> 0, name: getFactionName(viewAt(e.fromTick), f),
          bornTick: e.fromTick, bornHow: e.fromTick === 0 ? 'founding' : 'unknown', parentKey: null,
          diedTick: null, diedHow: null, rulers: [], children: [],
        };
        realms.set(key, realm);
      }
      if (!alive) {
        if (realm.diedTick === null) realm.diedTick = e.fromTick;
        continue;
      }
      const last = realm.rulers[realm.rulers.length - 1];
      if (!last || last.rulerSeed !== e.rulerSeed || last.gen !== e.dynastyGen) {
        if (last && last.toTick === null) last.toTick = e.fromTick;
        realm.rulers.push({
          name: getMonarchTitleAndName(viewAt(e.fromTick), f), gen: e.dynastyGen, rulerSeed: e.rulerSeed,
          fromTick: e.fromTick, toTick: null, ageAtDeath: null,
        });
      }
    }
  }

  // 2. Births, deaths and successions from the events.
  const realmAt = (slot, tick) => {
    const e = ledger.entryAt(slot, tick);
    return e ? realms.get(realmKeyOf(slot, e.nameSeed)) ?? null : null;
  };
  for (const ev of events) {
    const t = ev.tick;
    if (ev.eventType === EventType.REBELLION_ERUPTED || ev.eventType === EventType.CONFEDERATE_PARTITION) {
      if (ev.actorA >= FACTION_COUNT || ev.actorB >= FACTION_COUNT) continue; // a razed province: no new realm
      const child = realmAt(ev.actorA, t);
      const parent = realmAt(ev.actorB, Math.max(0, t - 1)) ?? realmAt(ev.actorB, t);
      if (!child || child === parent || child.bornTick > t + 1 || child.bornTick < t - 1) continue;
      child.bornHow = ev.eventType === EventType.REBELLION_ERUPTED
        ? 'rebellion'
        : ev.causeTag === CauseTag.HEGEMON_THREAT ? 'partition of an overgrown realm' : 'partition at a succession';
      child.bornTick = t;
      if (parent) child.parentKey = parent.key;
    } else if (ev.eventType === EventType.PHOENIX_TRIBE_BORN && ev.actorA < FACTION_COUNT) {
      const child = realmAt(ev.actorA, t);
      if (child && child.bornHow === 'unknown') child.bornHow = 'a tribe risen from the wilds';
    } else if (ev.eventType === EventType.DYNASTY_EXTINCT && ev.actorA < FACTION_COUNT) {
      const r = realmAt(ev.actorA, Math.max(0, t - 1));
      if (r) { r.diedTick = t; r.diedHow = 'its last province fell'; }
    } else if (ev.eventType === EventType.MONARCH_DEATH && ev.actorA < FACTION_COUNT) {
      const r = realmAt(ev.actorA, Math.max(0, t - 1));
      const ruler = r?.rulers.find((x) => x.gen === ev.magB && (x.toTick === null || Math.abs(x.toTick - t) <= 1));
      if (ruler) { ruler.ageAtDeath = ev.magA; if (ruler.toTick === null) ruler.toTick = t; }
    }
  }

  // 3. Children, and the realms with no parent (the founders and phoenix tribes).
  for (const r of realms.values()) {
    if (r.parentKey && realms.has(r.parentKey)) realms.get(r.parentKey).children.push(r.key);
    if (r.diedTick === null && (stateView.getFactionAliveFlags(r.slot) & ALIVE) === 0) r.diedTick = endTick;
    // A realm can fall and its slot rise again under the same name (the same key): if that is
    // who holds the slot now, it lives, whatever an earlier fall said.
    if (r.diedTick !== null && (stateView.getFactionAliveFlags(r.slot) & ALIVE) !== 0 && stateView.getFactionNameSeed(r.slot) >>> 0 === r.nameSeed) {
      r.diedTick = null;
      r.diedHow = null;
    }
    for (const ru of r.rulers) ru.reignHours = Math.round((((ru.toTick ?? r.diedTick ?? endTick) - ru.fromTick) / TICKS_PER_HOUR) * 10) / 10;
  }
  const roots = [...realms.values()].filter((r) => !r.parentKey || !realms.has(r.parentKey)).map((r) => r.key);
  return { realms, roots };
}

/** The realm-family tree and each realm's dynasty as indented text. */
export function formatLineageText(lineage, fmtTick = (t) => `tick ${t}`, { maxRulers = 6 } = {}) {
  const out = [];
  const walk = (key, depth) => {
    const r = lineage.realms.get(key);
    if (!r) return;
    const pad = '  '.repeat(depth);
    const born = r.bornHow === 'founding' ? 'at the founding' : `${r.bornHow}, ${fmtTick(r.bornTick)}`;
    const end = r.diedTick !== null ? `; fell ${fmtTick(r.diedTick)}` : '; still standing';
    out.push(`${pad}${depth ? '└ ' : ''}${r.name} (${born}${end})`);
    const rulers = r.rulers;
    const shown = rulers.length > maxRulers ? [...rulers.slice(0, 2), null, ...rulers.slice(-(maxRulers - 3))] : rulers;
    for (const ru of shown) {
      if (!ru) { out.push(`${pad}    … ${rulers.length - maxRulers + 1} more rulers`); continue; }
      const death = ru.ageAtDeath !== null ? `, died at ${ru.ageAtDeath}` : ru.toTick === null && r.diedTick === null ? ', reigning' : '';
      out.push(`${pad}    ${ru.name}: ${fmtTick(ru.fromTick)}, ${ru.reignHours} h${death}`);
    }
    for (const c of r.children) walk(c, depth + 1);
  };
  for (const k of lineage.roots) walk(k, 0);
  return out.join('\n');
}
