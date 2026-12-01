// Tiny Civilizations — why cards (tasks.md 2.6).
//
// Each big event explains itself in plain numbers, from the mechanics probe's records
// (probe.js) of the moment it happened: the AI's scores when a realm chose war, both
// sides' siege power and the roll when a province fell, the unrest behind a rising,
// the hours and exhaustion behind a peace. Without a probe, the event's own fields
// (armies, ages, damage) still give a shorter card.

import { EventType, FACTION_COUNT, REGION_COUNT, MacroAction, CauseTag } from '../sim/constants.js';
import { computeSoftmaxWeights } from '../sim/softmax.js';
import { getFactionName, getRegionName, getCauseTagName } from './names.js';
import { namesAt } from './lineage.js';
import { ACTION_NAMES, siegeWinChance } from './probe.js';

// A small chance that is not zero reads "<1%", never "0%" (it still happens).
const pct = (x) => (x > 0 && x < 0.005 ? '<1%' : `${Math.round(x * 100)}%`);
const TICKS_PER_HOUR = 120;

/** Probability of each action at a decision, exactly as sampleSoftmax weighs them. */
export function decisionOdds(d) {
  const w = new Uint32Array(d.scores.length);
  computeSoftmaxWeights(Int32Array.from(d.scores), d.vetoMask, d.temp, w);
  const total = w.reduce((a, x) => a + x, 0) || 1;
  return Array.from(w, (x) => x / total);
}

/**
 * @returns {{ eventType, tick, title, lines: string[] } | null}
 */
export function explainEvent(ev, { probe = null, stateView, ledger = null, worldSeed = 0, fallbackBrain = null } = {}) {
  if (!ev) return null;
  const view = namesAt(ledger, stateView, ev.tick);
  const name = (f) => (f < FACTION_COUNT ? getFactionName(view, f) : 'rebels');
  const place = (r) => (r < REGION_COUNT ? getRegionName(worldSeed, r) : 'the open sea');
  const lines = [];
  let title = '';

  switch (ev.eventType) {
    case EventType.WAR_DECLARED: {
      title = `Why ${name(ev.actorA)} went to war with ${name(ev.actorB)}`;
      const d = probe ? probe.decisionFor(ev.actorA, ev.tick) : null;
      if (d) {
        const odds = decisionOdds(d);
        const ranked = d.scores
          .map((s, i) => ({ i, s, p: odds[i], vetoed: (d.vetoMask & (1 << i)) !== 0 }))
          .filter((x) => !x.vetoed)
          .sort((a, b) => b.s - a.s);
        const war = ranked.find((x) => x.i === MacroAction.WAR_RAID);
        const rival = ranked.find((x) => x.i !== MacroAction.WAR_RAID);
        lines.push(
          `War scored ${war?.s ?? d.scores[MacroAction.WAR_RAID]}` +
            (rival ? ` against ${ACTION_NAMES[rival.i]} at ${rival.s}` : '') +
            `: a ${pct(war?.p ?? 0)} chance this turn, and the dice chose war.`
        );
        lines.push(`The loudest reason: ${getCauseTagName(d.causes[MacroAction.WAR_RAID]).toLowerCase()} (boldness ${d.boldness}, greed ${d.greed}).`);
        if (d.peaceTicks > 0) lines.push(`It had been at peace ${Math.round(d.peaceTicks / TICKS_PER_HOUR)} h; ${d.concurrentWars} other war${d.concurrentWars === 1 ? '' : 's'} on.`);
      } else if (ev.causeTag === CauseTag.PEACE_BOREDOM) {
        lines.push('The island had gone too long without a war; the two least friendly neighbors were pushed into one.');
      } else {
        lines.push(`It answered an ally's call to arms (${getCauseTagName(ev.causeTag).toLowerCase()}).`);
      }
      lines.push(`Armies when it began: ${ev.magA} against ${ev.magB} men.`);
      break;
    }
    case EventType.PROVINCE_CAPTURED:
    case EventType.CAPITAL_SACKED: {
      const sacked = ev.eventType === EventType.CAPITAL_SACKED;
      title = `How ${place(ev.regionId)} fell to ${name(ev.actorA)}`;
      const s = probe ? probe.siegeAt(ev.tick, ev.regionId, ev.actorA) : null;
      if (s) {
        const defense = [`garrison ${s.garrison}`, `walls ${s.fort}`];
        if (s.terrainBonus) defense.push(`terrain +${s.terrainBonus}`);
        if (s.landmarkBonus) defense.push(`landmark +${s.landmarkBonus}`);
        if (s.capitalBonus) defense.push(`capital +${s.capitalBonus}`);
        lines.push(`Siege power ${s.atkPower} against a defense of ${s.defPower} (${defense.join(', ')}).`);
        const chance = pct(siegeWinChance(s.atkPower, s.defPower));
        lines.push(s.garrison === 0
          ? `Each assault had a ${chance} chance; the garrison was already spent, and this roll (${s.atkRoll} to ${s.defRoll}) carried the walls.`
          : `Each assault had a ${chance} chance; this one rolled ${s.atkRoll} to ${s.defRoll} and took the last ${s.garrison} defenders.`);
        const history = probe.siegesOn(ev.regionId, 0, ev.tick).filter((x) => x.atk === s.atk);
        if (history.length > 1) {
          const wins = history.filter((x) => x.won).length;
          const hours = Math.max(1, Math.round((ev.tick - history[0].tick) / TICKS_PER_HOUR));
          lines.push(`It took ${history.length} assaults over ${hours} h (${wins} won) to wear the walls down.`);
        }
      }
      if (sacked) lines.push(`The capital's treasury paid ${ev.magB} gold in loot, and the court fled to a new seat.`);
      break;
    }
    case EventType.REBELLION_ERUPTED: {
      title = `Why ${place(ev.regionId)} rose against ${name(ev.actorB < FACTION_COUNT ? ev.actorB : ev.actorA)}`;
      const r = probe ? probe.rebellionAt(ev.tick, ev.regionId) : null;
      if (r) {
        const why = r.unrest >= 145
          ? `unrest ${r.unrest}, past the 145 where provinces start to rise`
          : `unrest ${r.unrest} (past 100) plus separatism ${r.separatism} = ${r.unrest + r.separatism}, past 210`;
        lines.push(`Its ${why}; a garrison of ${r.garrison} could not hold it.`);
        lines.push(`A restless province rises on 1 in 20 politics pulses (every 6 min); its realm held ${r.ownerRegions} provinces.`);
      }
      break;
    }
    case EventType.PEACE_SIGNED: {
      title = `Why ${name(ev.actorA)} and ${name(ev.actorB)} made peace`;
      const p = probe ? probe.peaceAt(ev.tick, ev.actorA, ev.actorB) : null;
      if (p) {
        lines.push(p.byExhaustion
          ? `Exhaustion broke one side: ${name(p.a)} at ${p.exhaustionA}, ${name(p.b)} at ${p.exhaustionB} (peace is forced at 160).`
          : `After ${Math.round(p.pairWarTicks / TICKS_PER_HOUR)} h of fighting, war-weariness won: past 12 h a war ends on 1 in 48 pulses. Exhaustion ${p.exhaustionA} and ${p.exhaustionB} of 160.`);
      }
      break;
    }
    case EventType.DECISIVE_BATTLE:
      title = `The battle at ${place(ev.regionId)}`;
      // Two kinds (engine.js _stepWarSieges): an assault that broke the garrison, or a
      // defense that broke the assault (actors reversed: the defender comes first).
      lines.push(ev.causeTag === CauseTag.BORDER_FEAR
        ? `${name(ev.actorA)}'s defenders threw back ${name(ev.actorB)}: ${ev.magA} attackers fell, and ${ev.magB} defenders still hold.`
        : `${name(ev.actorA)} broke ${ev.magA} of ${name(ev.actorB)}'s garrison in one assault; ${ev.magB} remain.`);
      break;
    case EventType.MONARCH_DEATH:
      title = `The death of ${name(ev.actorA)}'s ruler`;
      lines.push(`Age ${ev.magA}, ending generation ${ev.magB}. Rulers age a year every 12 minutes and die near a hidden lifespan of 55 to 85.`);
      break;
    default:
      return null;
  }
  if (lines.length === 0) return null;
  return { eventType: ev.eventType, tick: ev.tick, title, lines };
}
