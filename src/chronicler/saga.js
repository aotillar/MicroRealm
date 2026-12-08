// Tiny Civilizations — a realm's saga (tasks.md Phase 0, 0.5 approved 2026-12-07, built in 0.6). Pure (no
// DOM); shown in the realm panel of the one-island view and the archipelago view.
//
// The tree of realms shows when and what (its thickness, its stems, its falls); the saga tells why and
// who (the designer, 2026-12-07: "most great texts aren't walls of dates, they're stories"):
//   - the house's character is the spine: its eight traits, and how they drifted heir by heir;
//   - each remarkable ruler in two or three sentences: their temperament against the one before, what
//     their mind kept choosing, why their wars came (theirs and those brought against them), how the
//     reign ended;
//   - relations: rivals and why, parent and offshoots with their reasons, neighbours across the sea;
//   - dates only where they matter (an era of the house beginning or ending, its greatest wars);
//     quantities in words; province counts may appear but never carry the story.
// Built only from what the sim holds; nothing invented (no kinship the sim doesn't record: an heir is
// "the one after", never a son or daughter). Deterministic from seed + tape.

import { EventType, FACTION_COUNT, FactionAliveFlags, CauseTag, TraitIndex, MacroAction } from '../sim/constants.js';
import { getRegionName, createDeterministicRng, hashCombine, hashString } from './names.js';
import { shortRealmName, heirOf, buildLongView } from './long_view.js';
import { islandName } from './abroad.js';

const T_HOUR = 120;
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI', 'XXII', 'XXIII', 'XXIV', 'XXV', 'XXVI', 'XXVII', 'XXVIII', 'XXIX', 'XXX'];
const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const num = (n) => (n >= 0 && n < NUM.length ? NUM[n] : String(n));
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, w, pl = `${w}s`) => `${num(n)} ${n === 1 ? w : pl}`;
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// The second title of each pair in names.js (MONARCH_TITLES_BY_IDEOLOGY) is a woman's.
const QUEENLY = new Set(['Queen', 'Grand Factor', 'Arch-Prelate', 'Lady Marshal', 'Archduchess', 'Praetor', 'Warlord', 'Empress']);
const pron = (ru) => (QUEENLY.has(ru.title) ? { he: 'she', him: 'her', his: 'her' } : { he: 'he', him: 'him', his: 'his' });

// --- Words for the sim's numbers ------------------------------------------------------------------

// A trait's two ends: [high, low], as the house is (adjective) and as a ruler differs (comparative).
const TRAIT = {
  [TraitIndex.BOLDNESS]: { adj: ['bold', 'cautious'], more: ['bolder', 'more cautious'] },
  [TraitIndex.GREED]: { adj: ['grasping', 'open-handed'], more: ['greedier', 'more open-handed'] },
  [TraitIndex.HONOR]: { adj: ['honourable', 'faithless'], more: ['more honourable', 'less bound by honour'] },
  [TraitIndex.ZEAL]: { adj: ['zealous', 'worldly'], more: ['more zealous', 'more worldly'] },
  [TraitIndex.PARANOIA]: { adj: ['suspicious', 'trusting'], more: ['more suspicious', 'more trusting'] },
  [TraitIndex.CURIOSITY]: { adj: ['curious', 'incurious'], more: ['more curious', 'less curious'] },
  [TraitIndex.RATIONALITY]: { adj: ['calculating', 'headstrong'], more: ['more calculating', 'more headstrong'] },
  [TraitIndex.MERCY]: { adj: ['merciful', 'merciless'], more: ['more merciful', 'harder'] },
};
const traitWord = (i, v) => TRAIT[i].adj[v >= 0 ? 0 : 1];
const traitMore = (i, d) => TRAIT[i].more[d >= 0 ? 0 : 1];

// What a realm's mind chose, and how the chronicler says it.
const ARM = {
  [MacroAction.WAR_RAID]: ['reached for the sword at every turn', 'turned to war again and again', 'lived for the next campaign'],
  [MacroAction.FORTIFY_ISOLATE]: ['built walls and kept behind them', 'fortified the borders and waited', 'kept to the strongholds'],
  [MacroAction.TRADE_DIPLO]: ['traded and sent envoys', 'looked for friends abroad', 'worked through treaties and trade'],
  [MacroAction.EXPAND_SETTLE]: ['sent settlers into the empty lands', 'pushed outward into unclaimed country', 'settled the margins of the realm'],
  [MacroAction.SUBVERT_SPY]: ['worked through spies', 'sowed trouble among rivals', 'trusted intrigue over open war'],
  [MacroAction.FESTIVAL_REFORM]: ['spent on festivals and reforms', 'held court and remade the laws', 'kept the people feasting'],
};
const ARM_SHORT = { [MacroAction.WAR_RAID]: 'war', [MacroAction.FORTIFY_ISOLATE]: 'walls', [MacroAction.TRADE_DIPLO]: 'trade', [MacroAction.EXPAND_SETTLE]: 'settling', [MacroAction.SUBVERT_SPY]: 'intrigue', [MacroAction.FESTIVAL_REFORM]: 'festivals' };

// Why a war was declared (its cause tag), told from the side that declared it.
const MOTIVE = {
  [CauseTag.GRUDGE]: 'to settle an old blood grudge',
  [CauseTag.BORDER_FEAR]: 'out of fear for its borders',
  [CauseTag.GOLD_GREED]: 'for gold and tolls',
  [CauseTag.ZEAL_HERESY]: 'for the faith',
  [CauseTag.HEGEMON_THREAT]: 'to cut an overmighty power down',
  [CauseTag.DECADENCE_ROT]: 'out of a rotten court\'s restlessness',
  [CauseTag.FAMINE_DESPERATION]: 'out of hunger',
  [CauseTag.RECENT_WIN_BIAS]: 'emboldened by victory',
  [CauseTag.PEACE_BOREDOM]: 'out of boredom with peace',
  [CauseTag.WAR_EXHAUSTION]: 'out of desperation',
  [CauseTag.SUCCESSION_CRISIS]: 'over a broken succession',
  [CauseTag.FOREIGN_CONTACT]: 'stirred by foreign sails',
  [CauseTag.NONE]: 'for reasons no one wrote down',
};
// The same, said of the side that attacked ("came for them ...").
const MOTIVE_AT = {
  [CauseTag.GRUDGE]: 'over an old grudge',
  [CauseTag.BORDER_FEAR]: 'fearing for its own borders',
  [CauseTag.GOLD_GREED]: 'for the house\'s gold',
  [CauseTag.ZEAL_HERESY]: 'calling the house\'s faith heresy',
  [CauseTag.HEGEMON_THREAT]: 'to cut the house down to size',
  [CauseTag.DECADENCE_ROT]: 'sensing a rotten court',
  [CauseTag.FAMINE_DESPERATION]: 'out of hunger',
  [CauseTag.RECENT_WIN_BIAS]: 'emboldened by victory',
  [CauseTag.PEACE_BOREDOM]: 'bored with peace',
  [CauseTag.WAR_EXHAUSTION]: 'out of desperation',
  [CauseTag.SUCCESSION_CRISIS]: 'over a broken succession',
  [CauseTag.FOREIGN_CONTACT]: 'stirred by foreign sails',
  [CauseTag.NONE]: '',
};
const REBEL_WHY = {
  [CauseTag.DECADENCE_ROT]: 'sick of a rotten court',
  [CauseTag.SUCCESSION_CRISIS]: 'when the succession broke',
  [CauseTag.ZEAL_HERESY]: 'over the faith',
  [CauseTag.FAMINE_DESPERATION]: 'out of hunger',
  [CauseTag.WAR_EXHAUSTION]: 'worn out by war',
  [CauseTag.HEGEMON_THREAT]: 'because the realm had grown too big to hold',
  [CauseTag.GRUDGE]: 'over an old grievance',
  [CauseTag.FOREIGN_CONTACT]: 'stirred by foreign ideas',
};

/** "Queen Beatrix I of House Morvhardt" -> { title, name, house, given }. */
export function splitRulerName(full) {
  const m = /^((?:Lady Marshal|Lord Warden|Grand Factor)|\S+)\s+(.+?)\s+of House\s+(.+)$/.exec(full ?? '');
  if (!m) return { title: '', name: full ?? '', house: null, given: (full ?? '').split(' ')[0] };
  return { title: m[1], name: m[2], house: m[3], given: m[2].split(' ')[0] };
}

// --- Epithets (as round 1: named for the deed of the reign the chroniclers make most of) ------------

const DEED_EPITHETS = [
  ['sacked', 6, ['the Sacker', 'the Scourge', 'the Burner']],
  ['sackedBy', 5, ['the Unhoused', 'the Besieged', 'the Homeless']],
  ['split', 5, ['the Sundered', 'the Divided', 'the Breaker of the Realm']],
  ['hegemon', 5, ['the Great', 'the Overlord', 'the Mighty']],
  ['builder', 4, ['the Builder', 'the Patron', 'the Magnificent']],
  ['coalition', 4, ['the Feared', 'the Encircled', 'the Dreaded']],
  ['battles', 3, ['the Victorious', 'the Hammer', 'the Lionheart']],
  ['golden', 3, ['the Golden', 'the Lawgiver', 'the Fortunate']],
  ['conquest', 2, ['the Conqueror', 'the Wolf', 'the Annexer']],
  ['losses', 2, ['the Unlucky', 'the Diminished', 'the Ill-Starred']],
  ['raided', 2, ['the Sea-Harried', 'the Shore-Warden', 'the Watcher of the Coast']],
  ['zeal', 1, ['the Zealot', 'the Reformer', 'the Heretic']],
  ['peace', 1, ['the Peacemaker', 'the Just', 'the Mediator']],
  ['plague', 1, ['the Pale', 'the Afflicted', 'the Plague-Touched']],
];
const QUIET_EPITHETS = ['the Quiet', 'the Patient', 'the Watchful', 'the Steady', 'the Unremarked'];
// Why an epithet: a few words the chronicler adds ("the Sacker, for Duskford").
function epithetReason(k, d, place) {
  switch (k) {
    case 'sacked': return `for ${place(d.sacked[0].r)}`;
    case 'sackedBy': return `for the loss of ${place(d.sackedBy[0].r)}`;
    case 'split': return 'for the realm that broke';
    case 'builder': return d.founded.length ? `for ${place(d.founded[0].r)}` : 'for the relics';
    case 'raided': return 'for the ships that kept coming';
    default: return '';
  }
}

function reignDeeds(h, key, from, to, keyAt, provAt) {
  const slot = Number(key.split(':')[0]);
  const mine = (f, t) => f === slot && keyAt(f, t) === key;
  const d = {
    took: [], lost: [], sacked: [], sackedBy: [], warsBegun: [], warsOn: [], peace: [], battlesWon: 0,
    relics: [], founded: [], rebels: [], partitions: [], schisms: 0, plagues: 0, coalitions: [], landings: [], flags: 0,
  };
  for (const e of h.events) {
    if (e.tick < from || e.tick >= to) continue;
    const other = (f) => (f < FACTION_COUNT ? keyAt(f, e.tick) : null);
    if (e.eventType === EventType.FOREIGN_EXPEDITION) {
      if (e.actorB < FACTION_COUNT && mine(e.actorB, e.tick)) d.landings.push({ t: e.tick, r: e.regionId, broke: e.magA > e.magB, slot: e.actorA & 0x0F });
      continue;
    }
    const A = e.actorA < FACTION_COUNT && mine(e.actorA, e.tick);
    const B = e.actorB < FACTION_COUNT && mine(e.actorB, e.tick);
    if (!A && !B) continue;
    switch (e.eventType) {
      case EventType.PROVINCE_CAPTURED: (A ? d.took : d.lost).push({ t: e.tick, r: e.regionId, foe: other(A ? e.actorB : e.actorA) }); break;
      case EventType.CAPITAL_SACKED:
        if (A) { d.sacked.push({ t: e.tick, r: e.regionId, foe: other(e.actorB) }); d.took.push({ t: e.tick, r: e.regionId, foe: other(e.actorB) }); }
        else { d.sackedBy.push({ t: e.tick, r: e.regionId, foe: other(e.actorA) }); d.lost.push({ t: e.tick, r: e.regionId, foe: other(e.actorA) }); }
        break;
      case EventType.WAR_DECLARED: (A ? d.warsBegun : d.warsOn).push({ t: e.tick, foe: other(A ? e.actorB : e.actorA), cause: e.causeTag }); break;
      case EventType.PEACE_SIGNED: d.peace.push({ t: e.tick, foe: other(A ? e.actorB : e.actorA) }); break;
      case EventType.DECISIVE_BATTLE: if (A) d.battlesWon++; break;
      case EventType.RELIC_FORGED: if (A) d.relics.push({ t: e.tick, r: e.regionId }); break;
      case EventType.LANDMARK_FOUNDED: if (A) d.founded.push({ t: e.tick, r: e.regionId }); break;
      case EventType.REBELLION_ERUPTED: if (B) d.rebels.push({ t: e.tick, r: e.regionId, child: other(e.actorA), cause: e.causeTag }); break;
      case EventType.CONFEDERATE_PARTITION: if (B) d.partitions.push({ t: e.tick, r: e.regionId, child: other(e.actorA), cause: e.causeTag }); break;
      case EventType.RELIGIOUS_SCHISM: if (A) d.schisms++; break;
      case EventType.PLAGUE_OUTBREAK: if (A) d.plagues++; break;
      case EventType.HEGEMON_COALITION: if (B) d.coalitions.push({ t: e.tick, foe: other(e.actorA) }); break;
      default: break;
    }
  }
  for (const fr of h.frames) if (fr.tick >= from && fr.tick < to) d.flags |= fr.realmStats?.[key]?.flags ?? 0;
  d.provStart = provAt(key, from);
  d.provEnd = provAt(key, to);
  return d;
}

function rememberedFor(d, ruler, backdrop = null) {
  const net = d.took.length - d.lost.length;
  const counts = {
    sacked: d.sacked.length, sackedBy: d.sackedBy.length, split: d.rebels.length + d.partitions.length,
    hegemon: d.flags & FactionAliveFlags.HEGEMON ? 1 : 0, builder: d.relics.length + d.founded.length,
    conquest: net > 0 ? net : 0, losses: net < 0 ? -net : 0, battles: d.battlesWon,
    golden: d.flags & FactionAliveFlags.GOLDEN_AGE ? 1 : 0, coalition: d.coalitions.length,
    raided: d.landings.length >= 4 ? 1 : 0, zeal: d.schisms,
    peace: d.warsBegun.length === 0 && d.peace.length >= 2 ? 1 : 0, plague: d.plagues,
  };
  const ranked = DEED_EPITHETS.map(([k, w, names], i) => ({ k, names, score: counts[k] * w, i }))
    .filter((x) => x.score > 0 && !backdrop?.has(x.k)).sort((a, b) => b.score - a.score || a.i - b.i);
  return { ranked, seed: ruler.rulerSeed >>> 0, score: ranked[0]?.score ?? 0 };
}

// --- The saga --------------------------------------------------------------------------------------

/**
 * @param {object} o
 * @param {object} o.history   buildWorldHistory()
 * @param {object} o.lineage   buildLineage()
 * @param {string} o.key       the realm
 * @param {(tick:number)=>string} o.fmtTick
 * @param {number|null} [o.sinceTick]  the reader's last visit: chapters written since are new
 * @param {object} [o.view]  buildLongView(history, lineage) if already built (its ages give the eras)
 * The realm's choices come from the history's mechanics probe (probe.js decisionTally).
 */
export function buildSaga({ history: h, lineage, key, fmtTick, sinceTick = null, view = null }) {
  const realm = lineage.realms.get(key);
  if (!realm) return null;
  const worldSeed = h.state.getWorldSeed();
  const end = h.tick;
  const keyAt = (slot, t) => { const e = h.ledger.entryAt(slot, t); return e ? `${slot}:${e.nameSeed >>> 0}` : null; };
  const frameAt = (t) => { let lo = 0, hi = h.frames.length - 1, ans = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (h.frames[m].tick <= t) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; };
  const provAt = (k, t) => h.power[frameAt(t)]?.prov?.[k] ?? 0;
  const statAt = (t) => h.frames[frameAt(t)]?.realmStats?.[key] ?? null;
  const realmName = (k) => lineage.realms.get(k)?.name ?? h.realms.find((r) => r.key === k)?.name ?? 'a realm long gone';
  const short = (k) => shortRealmName(realmName(k));
  const place = (r) => getRegionName(worldSeed, r);
  const islandOf = (slot) => { const b = h.slotToBoard?.get(slot); return b ? islandName(b).replace(/^the /, '') : 'a distant island'; };
  const rng = createDeterministicRng(hashCombine(hashString(key), worldSeed));
  const used = new Set();
  const pick = (group, options) => {
    const fresh = options.map((o, i) => i).filter((i) => !used.has(`${group}:${i}`));
    const pool = fresh.length ? fresh : options.map((o, i) => i);
    const i = pool[rng.nextBounded(pool.length)];
    used.add(`${group}:${i}`);
    return options[i];
  };
  const slot = realm.slot;

  // Rulers: deeds, temperament (traits an hour into the reign), choices.
  const rulers = realm.rulers.map((ru, i) => {
    const to = ru.toTick ?? realm.diedTick ?? end;
    const d = reignDeeds(h, key, ru.fromTick, to, keyAt, provAt);
    const st = statAt(Math.min(to, ru.fromTick + T_HOUR)) ?? statAt(ru.fromTick);
    // Within a reign the slot is this realm's, so its pulses are this ruler's.
    const arms = h.probe?.decisionTally ? h.probe.decisionTally(slot, ru.fromTick, to) : new Array(6).fill(0);
    return { ...ru, ...splitRulerName(ru.name), idx: i, to, d, traits: st?.traits ?? null, legit: st?.legitimacy ?? null, arms, reigning: ru.toTick === null && realm.diedTick === null };
  });
  const house = rulers[0]?.house ?? shortRealmName(realm.name);
  // What a ruler chose more than the line as a whole did (every realm trades most; that says nothing).
  const lineArms = new Array(6).fill(0);
  for (const ru of rulers) ru.arms.forEach((n, a) => { lineArms[a] += n; });
  const lineTotal = lineArms.reduce((a, b) => a + b, 0);
  for (const ru of rulers) {
    ru.dir = Math.sign(ru.d.provEnd - ru.d.provStart);
    ru.blow = ru.d.sackedBy.length > 0 || ru.d.rebels.length > 0 || ru.d.partitions.length > 0;
    const total = ru.arms.reduce((a, b) => a + b, 0);
    ru.topArm = -1;
    if (total && lineTotal) {
      let best = 0;
      ru.arms.forEach((n, a) => {
        if (!n || !lineArms[a]) return;
        const lift = (n / total) / (lineArms[a] / lineTotal);
        if (lift > best) { best = lift; ru.topArm = a; }
      });
      if (best <= 1) ru.topArm = -1;
    }
  }

  // Chapters at turning points (as round 1).
  const chapters = [];
  let cur = null;
  for (const ru of rulers) {
    const turn = cur && ru.dir !== 0 && cur.dir !== 0 && ru.dir !== cur.dir;
    const afterBlow = cur && cur.rulers[cur.rulers.length - 1].blow;
    if (!cur || turn || afterBlow) { cur = { dir: ru.dir, rulers: [] }; chapters.push(cur); }
    if (cur.dir === 0 && ru.dir !== 0) cur.dir = ru.dir;
    cur.rulers.push(ru);
  }
  for (const ch of chapters) {
    ch.backdrop = new Set();
    if (ch.rulers.length >= 4) {
      const share = new Map();
      for (const ru of ch.rulers) for (const c of rememberedFor(ru.d, ru).ranked.slice(0, 2)) share.set(c.k, (share.get(c.k) ?? 0) + 1);
      const weight = new Map(DEED_EPITHETS.map(([k, w]) => [k, w]));
      [...share].filter(([, n]) => n * 2 > ch.rulers.length).sort((a, b) => weight.get(b[0]) - weight.get(a[0]) || b[1] - a[1]).slice(0, 2).forEach(([k]) => ch.backdrop.add(k));
    }
  }
  // Epithets, distinct within a chapter and the one before.
  let prevEps = [];
  for (const ch of chapters) {
    const usedEp = new Set(prevEps);
    for (const ru of ch.rulers) {
      let r = rememberedFor(ru.d, ru, ch.backdrop);
      ru.score = r.score;
      const onlyBackdrop = r.ranked.length === 0 && rememberedFor(ru.d, ru).ranked.length > 0;
      if (onlyBackdrop) r = rememberedFor(ru.d, ru);
      ru.deedKey = null;
      ru.epKey = null;
      let ep = null;
      for (const c of r.ranked) {
        for (let k = 0; k < c.names.length && !ep; k++) { const cand = c.names[(r.seed + k) % c.names.length]; if (!usedEp.has(cand)) ep = cand; }
        if (ep) { ru.deedKey = onlyBackdrop ? null : c.k; ru.epKey = c.k; break; }
      }
      if (!ep) {
        const fall = [];
        if ((ru.to - ru.fromTick) / T_HOUR < 3) fall.push('the Brief');
        if (ru.ageAtDeath !== null && ru.ageAtDeath >= 64) fall.push('the Elder');
        if (ru.ageAtDeath !== null && ru.ageAtDeath <= 24) fall.push('the Young');
        fall.push(...QUIET_EPITHETS);
        ep = fall.find((x) => !usedEp.has(x)) ?? fall[0];
      }
      usedEp.add(ep);
      ru.epithet = ep;
    }
    prevEps = ch.rulers.map((r) => r.epithet);
  }
  const called = (ru) => `${ru.given} ${ru.epithet}`;

  // --- The house's character: its strongest traits, and the one that drifted most --------------
  const first = rulers[0];
  const last = rulers[rulers.length - 1];
  const portrait = [];
  if (realm.parentKey) {
    portrait.push(realm.bornHow === 'rebellion'
      ? `${realm.name} broke away from ${realmName(realm.parentKey)} in rebellion.`
      : `${realm.name} was cut from ${realmName(realm.parentKey)} in a partition.`);
  }
  if (first?.traits && last?.traits) {
    const strong = last.traits.map((v, i) => ({ i, v })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 3);
    const drift = first.traits.map((v, i) => ({ i, d: last.traits[i] - v })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
    let line = `House ${house} was ${listOf(strong.map((x) => traitWord(x.i, x.v)))}`;
    if (rulers.length > 1 && drift && drift.d !== 0) {
      const steady = rulers.every((ru, k) => k === 0 || !ru.traits || !rulers[k - 1].traits || Math.sign(ru.traits[drift.i] - rulers[k - 1].traits[drift.i]) !== -Math.sign(drift.d));
      line += steady ? `, and grew ${traitMore(drift.i, drift.d)} with every heir` : `, and over ${plural(rulers.length, 'reign')} it grew ${traitMore(drift.i, drift.d)}`;
    }
    portrait.push(`${line}.`);
  }
  // Rivals: the realm it fought most, and why those wars began.
  const wars = h.wars.filter((w) => w.aKey === key || w.bKey === key);
  const foes = new Map();
  for (const w of wars) { const f = w.aKey === key ? w.bKey : w.aKey; foes.set(f, (foes.get(f) ?? 0) + 1); }
  const rivals = [...foes.entries()].sort((a, b) => b[1] - a[1]);
  const declared = h.events.filter((e) => e.eventType === EventType.WAR_DECLARED && e.actorA < FACTION_COUNT && e.actorB < FACTION_COUNT);
  const motiveWith = (foe) => {
    const m = new Map();
    for (const e of declared) {
      const a = keyAt(e.actorA, e.tick), b = keyAt(e.actorB, e.tick);
      if ((a === key && b === foe) || (b === key && a === foe)) { const k2 = `${a === key ? 'us' : 'them'}:${e.causeTag}`; m.set(k2, (m.get(k2) ?? 0) + 1); }
    }
    return [...m.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
  };
  let rival = null; // { foe, cause }: the standing rivalry, told once here, not in every reign
  if (rivals.length && rivals[0][1] >= 2) {
    const [foe, n] = rivals[0];
    const mo = motiveWith(foe);
    const [who, c] = mo ? mo.split(':') : [null, null];
    if (who === 'them') rival = { foe, cause: Number(c) };
    const why = mo ? (who === 'us' ? `, most of those wars begun by the house ${MOTIVE[c]}` : `; ${short(foe)} kept coming, ${MOTIVE_AT[c] || 'for reasons of its own'}`) : '';
    portrait.push(`Its great rival was ${short(foe)}, fought ${num(n)} times${why}.`);
  }
  // The house's own reason for war, if most of its wars share one (told once).
  const ownWars = rulers.flatMap((r) => r.d.warsBegun.filter((w) => w.foe));
  const houseMotive = (() => {
    const m = new Map();
    for (const w of ownWars) m.set(w.cause, (m.get(w.cause) ?? 0) + 1);
    const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
    return top && ownWars.length >= 3 && top[1] * 2 > ownWars.length ? top[0] : null;
  })();
  if (houseMotive !== null) portrait.push(pick('hmotive', [`When it went to war, it was nearly always ${MOTIVE[houseMotive]}.`, `Its own wars were mostly made ${MOTIVE[houseMotive]}.`]));

  // Dates that matter: the house's eras (ages it led) and its greatest wars.
  const ages = (view ?? buildLongView(h, lineage, { fmtTick })).ages.filter((a) => a.key === key);
  const great = [...wars].sort((a, b) => b.captures - a.captures).slice(0, 2).filter((w) => w.captures > 0);
  const datesIn = (from, to) => {
    const outD = [];
    for (const a of ages) {
      if (a.from >= from && a.from < to) outD.push({ t: a.from, text: `${a.title} began ${fmtTick(a.from)}.` });
      if (!a.ongoing && a.to >= from && a.to < to) outD.push({ t: a.to, text: `${a.title} ended ${fmtTick(a.to)}.` });
    }
    for (const w of great) {
      if (w.start < from || w.start >= to) continue;
      const foe = w.aKey === key ? w.b : w.a;
      const tail = w.end === null ? 'and it is not over' : w.endedByFall ? 'before one side fell' : `before peace came ${fmtTick(w.end)}`;
      outD.push({ t: w.start, text: `The great war with ${shortRealmName(foe)} began ${fmtTick(w.start)}; ${plural(w.captures, 'province')} changed hands ${tail}.` });
    }
    return outD.sort((x, y) => x.t - y.t).map((x) => x.text);
  };

  // --- A ruler in two or three sentences ------------------------------------------------------
  function temperament(ru, prev) {
    if (!prev || !ru.traits || !prev.traits) return null;
    const diffs = ru.traits.map((v, i) => ({ i, d: v - prev.traits[i] })).filter((x) => x.d !== 0).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 2);
    if (!diffs.length) return { text: `as ${prev.given} had been`, same: true };
    return { text: listOf(diffs.map((x) => traitMore(x.i, x.d))), same: false };
  }
  function wanted(ru, prev) {
    if (ru.topArm < 0) return null;
    const what = pick(`arm${ru.topArm}`, ARM[ru.topArm]);
    const he = pron(ru).he;
    const frames = [`More than most of the line, ${he} ${what}`, `${cap(he)} ${what}, more than those before`, `${cap(he)} ${what}`];
    if (prev && prev.topArm >= 0 && prev.topArm !== ru.topArm) frames.push(`Where ${prev.given} had leaned to ${ARM_SHORT[prev.topArm]}, ${he} ${what}`, `Unlike ${prev.given}, ${he} ${what}`);
    return pick('wantframe', frames);
  }
  function warsWhy(ru) {
    const p = pron(ru);
    const outW = [];
    const begun = ru.d.warsBegun.filter((w) => w.foe);
    if (begun.length) {
      const m = new Map();
      for (const w of begun) m.set(w.cause, (m.get(w.cause) ?? 0) + 1);
      const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const targets = [...new Set(begun.map((w) => short(w.foe)))].slice(0, 2);
      const why = top === houseMotive ? '' : ` ${MOTIVE[top]}`;
      outW.push(begun.length === 1
        ? `${p.he} made one war, on ${targets[0]}${why}`
        : `${p.he} made war on ${listOf(targets)}${begun.length > targets.length ? ' and others' : ''}${why}`);
    }
    // Attacks on the house, unless it's the standing rivalry already told.
    const on = ru.d.warsOn.filter((w) => w.foe && !(rival && w.foe === rival.foe && w.cause === rival.cause));
    if (on.length) {
      const m = new Map();
      for (const w of on) m.set(`${w.foe}|${w.cause}`, (m.get(`${w.foe}|${w.cause}`) ?? 0) + 1);
      const [fk, cause] = [...m.entries()].sort((a, b) => b[1] - a[1])[0][0].split('|');
      const why = MOTIVE_AT[cause];
      outW.push(`${short(fk)} came for ${p.him}${why ? `, ${why}` : ''}`);
    }
    return outW;
  }
  function ending(ru, nextRu) {
    if (ru.reigning) return '';
    const p = pron(ru);
    const splitAtDeath = nextRu && [...ru.d.partitions, ...nextRu.d.partitions].some((x) => Math.abs(x.t - ru.to) <= T_HOUR);
    if (splitAtDeath) return pick('esplit', [`The realm split when ${p.he} died.`, `At ${p.his} death the succession broke, and the realm with it.`]);
    if (ru.ageAtDeath !== null && ru.ageAtDeath >= 80) return pick('eold', [`${cap(p.he)} lived to a great age.`, `${cap(p.he)} died old.`]);
    if (ru.ageAtDeath !== null && ru.ageAtDeath <= 30) return pick('eyoung', [`${cap(p.he)} died young.`, `${cap(p.he)} did not live long.`]);
    if (ru.legit !== null && ru.legit < 80) return pick('elegit', [`${cap(p.he)} left a throne few believed in.`, `By the end, few believed in ${p.his} claim.`]);
    return '';
  }
  function rulerSentences(ru, prev, nextRu) {
    const who = `${ru.title} ${ru.name}`;
    const reason = ru.epKey ? epithetReason(ru.epKey, ru.d, place) : '';
    const known = `${ru.epithet}${reason ? `, ${reason}` : ''}`;
    const s = [];
    const temp = temperament(ru, prev);
    if (temp && !temp.same) {
      s.push(pick('tmp', [
        `${who}, ${temp.text} than ${prev.given}, is remembered as ${known}.`,
        `${cap(temp.text)} than ${prev.given}, ${who} came to be called ${known}.`,
        `Then came ${who}, ${known}: ${temp.text} than ${prev.given} had been.`,
      ]));
    } else {
      s.push(prev ? `Then came ${who}, ${known}${temp?.same ? `, ${temp.text}` : ''}.` : `The first was ${who}, ${known}.`);
    }
    const w = wanted(ru, prev);
    const why = warsWhy(ru);
    if (w && why.length) s.push(`${w}; ${why.shift()}.`);
    else if (w) s.push(`${w}.`);
    if (why.length) s.push(`${cap(why.join('; and '))}.`);
    const e = ending(ru, nextRu);
    if (e) s.push(e);
    return s;
  }

  function chapterTitle(ch, i) {
    const d = ch.dir;
    const lead = ch.rulers.find((r) => r.deedKey) ?? ch.rulers[0];
    const blow = ch.rulers[ch.rulers.length - 1].blow;
    if (i === 0 && realm.bornHow === 'rebellion') return 'Born in Rebellion';
    if (i === 0 && realm.bornHow.startsWith('partition')) return 'Carved from Another';
    if (i === 0) return d > 0 ? 'The Founding and the First Gains' : d < 0 ? 'A Hard Beginning' : 'The Founding';
    if (ch.rulers.length === 1) return `The Reign of ${called(ch.rulers[0])}`;
    if (blow && d < 0) return pick('tblow', ['The Broken Years', 'The House Humbled', 'Fire at the Gates']);
    if (d > 0) return pick('tup', [`The Rise under ${called(lead)}`, ch.rulers.length >= 3 ? 'The Years of Conquest' : 'Years of Gain', 'The House Ascendant', 'Recovery and Gain']);
    if (d < 0) return pick('tdown', [ch.rulers.length >= 3 ? 'The Long Slide' : 'Years of Loss', `The Losses under ${called(lead)}`, 'The Shrinking Realm', 'Hard Years']);
    return pick('thold', ['The Holding Years', 'An Uneasy Calm', 'The Quiet Reigns']);
  }

  // --- The chapters -------------------------------------------------------------------------------
  const out = [];
  let lastMet = null; // the last ruler the reader has met: a ruler is measured against them
  chapters.forEach((ch, i) => {
    const firstR = ch.rulers[0];
    const lastR = ch.rulers[ch.rulers.length - 1];
    const from = i === 0 ? realm.bornTick : firstR.fromTick;
    const to = lastR.to;
    const sentences = [];
    const begun = ch.rulers.flatMap((r) => r.d.warsBegun.filter((w) => w.foe));
    const on = ch.rulers.flatMap((r) => r.d.warsOn.filter((w) => w.foe));
    const rebels = ch.rulers.flatMap((r) => [...r.d.rebels.map((x) => ({ ...x, kind: 'rebellion' })), ...r.d.partitions.map((x) => ({ ...x, kind: 'partition' }))]);
    const topCause = (list) => { const m = new Map(); for (const w of list) m.set(w.cause, (m.get(w.cause) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; };
    const topFoe = (list) => { const m = new Map(); for (const w of list) m.set(w.foe, (m.get(w.foe) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; };
    // Why the course turned.
    const chMotive = (list) => { const c = topCause(list); return c === houseMotive ? '' : ` ${MOTIVE[c]}`; };
    if (ch.dir > 0 && begun.length) sentences.push(pick('whyup', [`These were years of the house going out to war${chMotive(begun)}, most often against ${short(topFoe(begun))}.`, `The house went looking for war${chMotive(begun)} and found it in ${short(topFoe(begun))}.`]));
    else if (ch.dir > 0 && i > 0) sentences.push(pick('whyup2', ['The house grew without seeking war.', 'The house grew, though it started few wars.']));
    else if (ch.dir < 0 && on.length) {
      const f = topFoe(on);
      const why = rival && f === rival.foe ? '' : `, ${MOTIVE_AT[topCause(on)] || 'for reasons of its own'}`;
      sentences.push(pick('whydown', [`Its neighbours turned on it, ${short(f)} above all${why}.`, `The wars came to the house now, ${short(f)} leading them${why}.`]));
    }
    else if (ch.dir < 0 && rebels.length) sentences.push('The trouble came from within.');
    else if (ch.dir < 0) sentences.push(pick('whydown2', ['The house lost ground, though no one enemy took it.', 'The realm frayed at its edges.']));
    for (const d of datesIn(from, to)) sentences.push(d);
    // The rulers worth the chronicler's time (at most five a chapter, the rest folded).
    const remarkable = ch.rulers.filter((r) => r.deedKey || r.d.warsBegun.length || r.d.warsOn.length || r.d.rebels.length || r.d.partitions.length)
      .sort((a, b) => (b.score + b.d.warsBegun.length) - (a.score + a.d.warsBegun.length) || a.idx - b.idx).slice(0, 5);
    const told = ch.rulers.filter((r) => remarkable.includes(r) || ch.rulers.length <= 2);
    for (const ru of ch.rulers) {
      if (!told.includes(ru)) continue;
      sentences.push(...rulerSentences(ru, lastMet, rulers[ru.idx + 1] ?? null));
      lastMet = ru;
    }
    const quiet = ch.rulers.filter((r) => !told.includes(r));
    if (quiet.length > 3) sentences.push(`Of the other ${num(quiet.length)} reigns, from ${quiet[0].title} ${quiet[0].name} to ${quiet[quiet.length - 1].title} ${quiet[quiet.length - 1].name}, the chroniclers have less to tell.`);
    else if (quiet.length) sentences.push(`${listOf(quiet.map((r) => `${r.title} ${r.name}`))} reigned between, and left little behind.`);
    // Offshoots, with their reasons.
    for (const x of rebels) {
      if (!x.child) continue;
      const why = REBEL_WHY[x.cause];
      sentences.push(x.kind === 'rebellion'
        ? `${short(x.child)} rose against the house at ${place(x.r)}${why ? `, ${why}` : ''}.`
        : `${short(x.child)} was cut away from the realm${why ? `, ${why}` : ''}.`);
    }
    // Across the sea.
    const landings = ch.rulers.flatMap((r) => r.d.landings);
    if (landings.length >= 2) {
      const broke = landings.filter((l) => l.broke).length;
      const isl = islandOf(landings[0].slot);
      sentences.push(broke ? `Ships from the ${isl} kept landing on its shores, and ${broke === landings.length ? 'every one broke through' : broke * 2 > landings.length ? 'most broke through' : 'a few broke through'}.` : `Ships from the ${isl} kept landing on its shores; the coast held.`);
    }
    const isLast = i === chapters.length - 1;
    if (isLast && realm.diedTick !== null) {
      const heir = heirOf(key, lineage, h, provAt);
      sentences.push(`${realm.name} fell ${fmtTick(realm.diedTick)}.${heir ? ` What it was carries on in ${realmName(heir.key)}.` : ''}`);
    } else if (isLast) {
      sentences.push(`Today ${lastR.title} ${lastR.name} holds ${plural(provAt(key, end), 'province')}, the ${ordinal(rulers.length)} of the line.`);
    }
    out.push({
      n: ROMAN[i] ?? String(i + 1),
      title: chapterTitle(ch, i),
      sub: `${firstR.title} ${firstR.name}${ch.rulers.length > 1 ? ` to ${lastR.title} ${lastR.name}` : ''} · ${fmtTick(from)} to ${isLast && realm.diedTick === null ? 'now' : fmtTick(to)}`,
      text: sentences.join(' '),
      fromTick: from, toTick: to, dir: ch.dir,
      isNew: sinceTick !== null && to > sinceTick,
      rulers: ch.rulers.map((r) => r.idx),
    });
  });

  return {
    title: `The Saga of House ${house}`,
    portrait: portrait.join(' '),
    line: portrait.join(' '),
    chapters: out,
    rulers: rulers.map((r) => ({ name: `${r.title} ${r.name}`, epithet: r.epithet, fromTick: r.fromTick, toTick: r.to, reignHours: r.reignHours, ageAtDeath: r.ageAtDeath, reigning: r.reigning, dir: r.dir })),
  };
}

function ordinal(n) {
  const w = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
  return w[n] ?? `${n}th`;
}

/**
 * Every realm's saga in one world, and the epithets the tree of realms shows on its rulers' ticks
 * ("realmKey:gen" -> epithet). Built once per history (and per last visit, which marks new chapters).
 */
export function buildAllSagas({ history, lineage, fmtTick, sinceTick = null, view = null }) {
  const v = view ?? buildLongView(history, lineage, { fmtTick });
  const sagas = new Map();
  const epithets = new Map();
  for (const r of lineage.realms.values()) {
    const s = buildSaga({ history, lineage, key: r.key, fmtTick, sinceTick, view: v });
    if (!s) continue;
    sagas.set(r.key, s);
    s.rulers.forEach((ru, k) => epithets.set(`${r.key}:${r.rulers[k].gen}`, ru.epithet));
  }
  return { sagas, epithets };
}
