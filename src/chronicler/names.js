import {
  FACTION_COUNT,
  FACTION_NONE,
  REGION_COUNT,
  REGION_WORLDWIDE,
  WorldEra,
  GlobalSeason,
  CauseTag,
  EventType,
  LandmarkKind,
  BiomeType,
  ResourceType,
  TraitIndex,
  MacroAction,
  FactionAliveFlags,
} from '../sim/constants.js';

const FNV_OFFSET = 2166136261 >>> 0;
const FNV_PRIME = 16777619 >>> 0;

/**
 * Deterministic 32-bit SplitMix/Murmur-style integer hash.
 * Zero floating-point or Math.random() calls.
 * @param {number} x
 * @returns {number} Unsigned 32-bit integer
 */
export function hashU32(x) {
  let h = (x >>> 0) ^ 0x9E3779B9;
  h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Combine two 32-bit integer values using FNV-1a mixing.
 * @param {number} h
 * @param {number} x
 * @returns {number} Unsigned 32-bit integer
 */
export function hashCombine(h, x) {
  let acc = (h >>> 0) || FNV_OFFSET;
  const v = x >>> 0;
  acc = Math.imul(acc ^ (v & 0xFF), FNV_PRIME) >>> 0;
  acc = Math.imul(acc ^ ((v >>> 8) & 0xFF), FNV_PRIME) >>> 0;
  acc = Math.imul(acc ^ ((v >>> 16) & 0xFF), FNV_PRIME) >>> 0;
  acc = Math.imul(acc ^ ((v >>> 24) & 0xFF), FNV_PRIME) >>> 0;
  return hashU32(acc);
}

/**
 * Deterministic 32-bit FNV-1a hash of a string.
 * @param {string} str
 * @returns {number}
 */
export function hashString(str) {
  let h = FNV_OFFSET;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ (str.charCodeAt(i) & 0xFF), FNV_PRIME) >>> 0;
  }
  return hashU32(h);
}

/**
 * Deterministic pure-integer PRNG factory (Mulberry32).
 * @param {number} seed
 */
export function createDeterministicRng(seed) {
  let a = hashU32(seed) || 1;
  return {
    nextU32() {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a) >>> 0;
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    },
    nextBounded(bound) {
      if (bound <= 1) return 0;
      return (this.nextU32() % bound) >>> 0;
    },
    pick(arr) {
      if (!arr || arr.length === 0) return '';
      return arr[this.nextBounded(arr.length)];
    },
  };
}

// --- Canonical Label Maps ---
export const WORLD_ERA_NAMES = Object.freeze({
  [WorldEra.AGE_OF_LEGENDS]: 'Age of Legends',
  [WorldEra.GOLDEN_AGE]: 'Golden Age',
  [WorldEra.AGE_OF_ASH]: 'Age of Ash',
  [WorldEra.TWILIGHT]: 'Age of Twilight',
});

export const GLOBAL_SEASON_NAMES = Object.freeze({
  [GlobalSeason.PLENTY]: 'Season of Plenty',
  [GlobalSeason.SUN_DROUGHT]: 'Sun & Drought',
  [GlobalSeason.ASH_PLAGUE]: 'Ash & Plague',
  [GlobalSeason.ICE]: 'Deep Ice',
  [GlobalSeason.ZEAL]: 'Season of Zeal',
});

export const CAUSE_TAG_NAMES = Object.freeze({
  [CauseTag.NONE]: 'Fate',
  [CauseTag.GRUDGE]: 'Blood Grudge',
  [CauseTag.BORDER_FEAR]: 'Border Fear',
  [CauseTag.GOLD_GREED]: 'Gold Greed',
  [CauseTag.ZEAL_HERESY]: 'Zeal & Heresy',
  [CauseTag.HEGEMON_THREAT]: 'Hegemon Threat',
  [CauseTag.DECADENCE_ROT]: 'Decadence Rot',
  [CauseTag.FAMINE_DESPERATION]: 'Famine Desperation',
  [CauseTag.RECENT_WIN_BIAS]: 'Hubris of Victory',
  [CauseTag.PEACE_BOREDOM]: 'Restless Peace',
  [CauseTag.WAR_EXHAUSTION]: 'War Exhaustion',
  [CauseTag.SUCCESSION_CRISIS]: 'Succession Crisis',
  [CauseTag.FOREIGN_CONTACT]: 'Foreign Contact',
});

export const CAUSE_TAG_PROSE = Object.freeze({
  [CauseTag.NONE]: 'the shifting tides of fortune',
  [CauseTag.GRUDGE]: 'a long-nurtured blood grudge',
  [CauseTag.BORDER_FEAR]: 'encroaching frontier garrisons and border fear',
  [CauseTag.GOLD_GREED]: 'coveted bullion, tolls, and mercantile greed',
  [CauseTag.ZEAL_HERESY]: 'militant piety and doctrinal heresy',
  [CauseTag.HEGEMON_THREAT]: 'alarm over an overmighty continental hegemon',
  [CauseTag.DECADENCE_ROT]: 'courtly decadence and administrative rot',
  [CauseTag.FAMINE_DESPERATION]: 'empty granaries and desperate scarcity',
  [CauseTag.RECENT_WIN_BIAS]: 'emboldened marshals riding recent victories',
  [CauseTag.PEACE_BOREDOM]: 'restless commanders chafing under prolonged peace',
  [CauseTag.WAR_EXHAUSTION]: 'depleted levies and war-weary coffers',
  [CauseTag.SUCCESSION_CRISIS]: 'a fractured claim upon the throne',
  [CauseTag.FOREIGN_CONTACT]: 'foreign sails and distant coastal rumors',
});

export const EVENT_TYPE_NAMES = Object.freeze({
  [EventType.WAR_DECLARED]: 'War Declared',
  [EventType.PEACE_SIGNED]: 'Peace Signed',
  [EventType.DECISIVE_BATTLE]: 'Decisive Battle',
  [EventType.PROVINCE_CAPTURED]: 'Province Captured',
  [EventType.CAPITAL_SACKED]: 'Capital Sacked',
  [EventType.REBELLION_ERUPTED]: 'Rebellion Erupted',
  [EventType.CONFEDERATE_PARTITION]: 'Confederate Partition',
  [EventType.RELIGIOUS_SCHISM]: 'Religious Schism',
  [EventType.MONARCH_CORONATION]: 'Monarch Coronation',
  [EventType.MONARCH_DEATH]: 'Monarch Death',
  [EventType.DYNASTY_EXTINCT]: 'Dynasty Extinct',
  [EventType.PLAGUE_OUTBREAK]: 'Plague Outbreak',
  [EventType.RESOURCE_BOOM]: 'Resource Boom',
  [EventType.RESOURCE_BUST]: 'Resource Bust',
  [EventType.ERA_SHIFT]: 'Era Shift',
  [EventType.SEASON_SHIFT]: 'Season Shift',
  [EventType.HEGEMON_COALITION]: 'Hegemon Coalition',
  [EventType.PHOENIX_TRIBE_BORN]: 'Phoenix Tribe Born',
  [EventType.RELIC_FORGED]: 'Relic Forged',
  [EventType.FOREIGN_FIRST_CONTACT]: 'First Contact',
  [EventType.FOREIGN_EXPEDITION]: 'Foreign Expedition',
  [EventType.TECH_REVERSE_ENGINEERED]: 'Tech Reverse-Engineered',
  [EventType.SEA_LANE_STORM]: 'Sea-Lane Storm',
  [EventType.LONG_NIGHT]: 'The Long Night',
  [EventType.REUNION]: 'Sea-Lane Reunion',
  [EventType.LANDMARK_FOUNDED]: 'Landmark Founded',
  [EventType.LANDMARK_CHANGED_HANDS]: 'Landmark Seized',
});

export const LANDMARK_KIND_NAMES = Object.freeze({
  [LandmarkKind.NONE]: 'None',
  [LandmarkKind.GRAND_CITADEL]: 'Grand Citadel',
  [LandmarkKind.SACRED_SANCTUARY]: 'Sacred Sanctuary',
  [LandmarkKind.RUINED_CAPITAL]: 'Ruined Capital',
  [LandmarkKind.TRADE_EMPORIUM]: 'Trade Emporium',
});

export function getLandmarkKindName(kind) {
  return LANDMARK_KIND_NAMES[kind] ?? 'Historic Site';
}

const FACTION_MOTTO_VERBS = [
  'Endures', 'Remembers', 'Conquers', 'Watches', 'Builds', 'Reclaims', 'Prevails', 'Voyages',
];
const FACTION_MOTTO_NOUNS = [
  'Iron', 'Ash', 'Stone', 'Gold', 'Oaths', 'Tides', 'Lanterns', 'Banners',
];

export function getFactionIdentity(stateView, factionId) {
  if (!stateView || factionId < 0 || factionId >= FACTION_COUNT) {
    return { motto: 'Hold the Frontier', temperament: 'Uncharted Clans' };
  }
  const seed = stateView.getFactionNameSeed(factionId);
  const ideology = stateView.getFactionIdeology(factionId);
  const h = hashCombine(seed, ideology * 53 + factionId);
  const noun = FACTION_MOTTO_NOUNS[h % FACTION_MOTTO_NOUNS.length];
  const verb = FACTION_MOTTO_VERBS[(h >>> 5) % FACTION_MOTTO_VERBS.length];
  const motto = (h & 8) === 0 ? `${noun} ${verb}` : `By ${noun} and Crown`;

  const bold = stateView.getFactionTrait(factionId, TraitIndex.BOLDNESS);
  const greed = stateView.getFactionTrait(factionId, TraitIndex.GREED);
  const zeal = stateView.getFactionTrait(factionId, TraitIndex.ZEAL);
  const para = stateView.getFactionTrait(factionId, TraitIndex.PARANOIA);
  const rat = stateView.getFactionTrait(factionId, TraitIndex.RATIONALITY);
  const mercy = stateView.getFactionTrait(factionId, TraitIndex.MERCY);

  const candidates = [
    [bold, 'Fierce Expansionist'],
    [greed, 'Mercantile Pragmatist'],
    [zeal, 'Zealous Orthodoxy'],
    [para, 'Vigilant Bastion'],
    [rat, 'Calculating Statecraft'],
    [mercy, 'Conciliatory Court'],
  ];
  candidates.sort((a, b) => b[0] - a[0]);
  const temperament = candidates[0][1];
  return { motto, temperament };
}

export const BIOME_TYPE_NAMES = Object.freeze({
  [BiomeType.PLAINS]: 'Plains',
  [BiomeType.FOREST]: 'Forest',
  [BiomeType.HILLS]: 'Hills',
  [BiomeType.DESERT]: 'Desert',
  [BiomeType.TUNDRA]: 'Tundra',
  [BiomeType.SWAMP]: 'Swamp',
  [BiomeType.HIGHLANDS]: 'Highlands',
});

export const RESOURCE_TYPE_NAMES = Object.freeze({
  [ResourceType.GRAIN]: 'Grain',
  [ResourceType.IRON]: 'Iron',
  [ResourceType.GOLD]: 'Gold',
  [ResourceType.TIMBER]: 'Timber',
  [ResourceType.SPICE]: 'Spice',
  [ResourceType.FISH]: 'Fish',
  [ResourceType.STONE]: 'Stone',
});

export const TRAIT_NAMES = Object.freeze({
  [TraitIndex.BOLDNESS]: 'Boldness',
  [TraitIndex.GREED]: 'Greed',
  [TraitIndex.HONOR]: 'Honor',
  [TraitIndex.ZEAL]: 'Zeal',
  [TraitIndex.PARANOIA]: 'Paranoia',
  [TraitIndex.CURIOSITY]: 'Curiosity',
  [TraitIndex.RATIONALITY]: 'Rationality',
  [TraitIndex.MERCY]: 'Mercy',
});

export const MACRO_ACTION_NAMES = Object.freeze({
  [MacroAction.WAR_RAID]: 'War & Raid',
  [MacroAction.FORTIFY_ISOLATE]: 'Fortify',
  [MacroAction.TRADE_DIPLO]: 'Trade & Diplo',
  [MacroAction.EXPAND_SETTLE]: 'Expand & Settle',
  [MacroAction.SUBVERT_SPY]: 'Subvert & Spy',
  [MacroAction.FESTIVAL_REFORM]: 'Festival & Reform',
});

export function getEraName(eraId) {
  return WORLD_ERA_NAMES[eraId] ?? `Era ${eraId | 0}`;
}

export function getSeasonName(seasonId) {
  return GLOBAL_SEASON_NAMES[seasonId] ?? `Season ${seasonId | 0}`;
}

export function getCauseTagName(causeTag) {
  return CAUSE_TAG_NAMES[causeTag] ?? 'Fate';
}

export function getCauseTagProse(causeTag) {
  return CAUSE_TAG_PROSE[causeTag] ?? 'the shifting tides of fortune';
}

export function getEventTypeName(eventType) {
  return EVENT_TYPE_NAMES[eventType] ?? `Milestone #${eventType | 0}`;
}

export function getBiomeName(biomeId) {
  return BIOME_TYPE_NAMES[biomeId] ?? 'Wilds';
}

export function getResourceName(resId) {
  return RESOURCE_TYPE_NAMES[resId] ?? 'Timber';
}

export function getTraitName(traitIdx) {
  return TRAIT_NAMES[traitIdx] ?? `Trait ${traitIdx | 0}`;
}

export function getMacroActionName(actionIdx) {
  return MACRO_ACTION_NAMES[actionIdx] ?? `Action ${actionIdx | 0}`;
}

// --- Lexicons for Deterministic Procedural Naming ---
const FACTION_PREFIXES = [
  'Val', 'Kael', 'Aure', 'Vorn', 'Sol', 'Thal', 'Mor', 'Ost',
  'Drav', 'Cael', 'Bryn', 'Zan', 'Eld', 'Khor', 'Myr', 'Syr',
  'Hal', 'Nor', 'Riven', 'Oakh', 'Ash', 'Gild', 'Iron', 'Storm',
];

const FACTION_CORES = [
  'en', 'or', 'ar', 'ia', 'un', 'is', 'ak', 'el',
  'os', 'an', 'ul', 'eth', 'ir', 'on', 'as', 'em',
];

const FACTION_SUFFIXES = [
  'mere', 'gard', 'ia', 'reach', 'mark', 'heim', 'crest', 'vale',
  'hold', 'land', 'mont', 'ford', 'shore', 'spire', 'fall', 'wick',
];

const POLITY_TITLES_BY_IDEOLOGY = [
  ['Crown of', 'Kingdom of', 'Throne of'],
  ['League of', 'Free Ports of', 'Guild of'],
  ['Order of', 'Sanctum of', 'Covenant of'],
  ['Wardenate of', 'March of', 'Bastion of'],
  ['Principality of', 'Grand Duchy of', 'Dominion of'],
  ['Republic of', 'Concord of', 'Assembly of'],
  ['Khanate of', 'Clans of', 'Host of'],
  ['Empire of', 'Sovereignty of', 'Imperium of'],
];

const DYNASTY_ROOTS = [
  'Vaelor', 'Korvath', 'Ashmere', 'Solari', 'Draken', 'Theron', 'Mirell', 'Oster',
  'Caelum', 'Vorne', 'Brynjar', 'Kaldor', 'Sylvar', 'Haldane', 'Alden', 'Riven',
  'Zander', 'Tormund', 'Vesper', 'Orlov', 'Morvain', 'Lothar', 'Kestrel', 'Dorn',
];

const DYNASTY_TAILS = ['ian', 'id', 'os', 'en', 'ar', 'wyn', 'hardt', 'mont'];

const MONARCH_GIVEN_NAMES = [
  'Alaric', 'Mirella', 'Theron', 'Cassia', 'Voren', 'Seraphina', 'Kaelen', 'Isolde',
  'Dorian', 'Aurelia', 'Malakor', 'Freya', 'Beric', 'Valeria', 'Oswin', 'Lyra',
  'Cyrus', 'Astrid', 'Tiber', 'Elara', 'Garrick', 'Helena', 'Soren', 'Nadia',
  'Leander', 'Rowena', 'Torin', 'Sabine', 'Ulric', 'Beatrix', 'Caelum', 'Yara',
];

const MONARCH_TITLES_BY_IDEOLOGY = [
  ['King', 'Queen'],
  ['Syndic', 'Grand Factor'],
  ['Hierophant', 'Arch-Prelate'],
  ['Lord Warden', 'Lady Marshal'],
  ['Archduke', 'Archduchess'],
  ['Consul', 'Praetor'],
  ['Khagan', 'Warlord'],
  ['Imperator', 'Empress'],
];


const REGION_ONSETS = [
  'Red', 'Oak', 'Mist', 'Grey', 'Gold', 'Black', 'White', 'Salt',
  'Sun', 'Frost', 'Crow', 'Wolf', 'Moss', 'Stone', 'Wind', 'Amber',
  'Silt', 'High', 'Deep', 'Fern', 'Gale', 'Dawn', 'Dusk', 'Silver',
];

const REGION_TOPO = [
  'ford', 'reach', 'hold', 'hollow', 'watch', 'haven', 'barrow', 'mere',
  'wood', 'crag', 'vale', 'moor', 'cliff', 'bend', 'crossing', 'stead',
  'gate', 'fen', 'ridge', 'mouth', 'crest', 'field', 'cairn', 'port',
];

const RELIC_ADJECTIVES = [
  'Ashen', 'Gilded', 'Obsidian', 'Sunken', 'Star-Forged', 'Weeping',
  'Verdant', 'Ironbound', 'Radiant', 'Crimson', 'Ivory', 'Tempest',
];

const RELIC_NOUNS = [
  'Astrolabe', 'Crown', 'Ledger', 'Scepter', 'Chalice', 'Compass',
  'Banner', 'Lantern', 'Signet', 'Chronicle', 'Aegis', 'Bell',
];

const RELIC_EPITHETS = [
  'of Dawn', 'of the First Tide', 'of Concord', 'of Reckoning',
  'of the Seven Coasts', 'of Winter\'s End', 'of Sovereignty', 'of Ash',
];

const LANDMARK_TYPES = [
  'Citadel', 'Causeway', 'Lighthouse', 'Monolith', 'Observatory',
  'Viaduct', 'Sanctuary', 'Granary', 'Watchtower', 'Amphitheater',
];

const LANDMARK_MODIFIERS = [
  'Broken', 'Silver', 'High', 'Old', 'Eastern', 'Sunken',
  'Iron', 'Red', 'Starlit', 'Sovereign',
];

const ROMAN_STEPS = [
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
  [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
];

export function romanNumeral(n) {
  let v = Math.max(1, n | 0);
  let out = '';
  for (const [value, glyphs] of ROMAN_STEPS) {
    while (v >= value) { out += glyphs; v -= value; }
  }
  return out;
}

// A ruler's given name comes from the realm's own seed and their place in the line, so every
// earlier ruler of the line can be named from the WorldState alone (rulerNameSeed is re-rolled
// at each succession). Even indices of MONARCH_GIVEN_NAMES are men's names, odd are women's.
function givenNameIndex(nameSeed, gen) {
  return hashCombine((nameSeed >>> 0) ^ 0x7E6A1D5B, gen) % MONARCH_GIVEN_NAMES.length;
}

/**
 * Regnal number the way real lines count: how many rulers of this line, up to and including
 * this one, have borne the same given name (Isolde I, Nadia I, Isolde II). Before 2026-12-02
 * it was the generation itself, capped at XVI. The line's count stops at 255 (dynasty_gen is
 * a byte), so rulers past the 255th keep the 255th's name and number.
 */
export function regnalNumber(nameSeed, gen) {
  const g = Math.max(1, Math.min(255, gen | 0));
  const mine = givenNameIndex(nameSeed, g);
  let n = 0;
  for (let k = 1; k <= g; k++) if (givenNameIndex(nameSeed, k) === mine) n++;
  return n;
}

/**
 * Deterministically generate a dynasty name from name_seed.
 * @param {number} nameSeed
 * @returns {string}
 */
export function getDynastyName(nameSeed) {
  const h = hashU32(nameSeed);
  const root = DYNASTY_ROOTS[h % DYNASTY_ROOTS.length];
  const tail = DYNASTY_TAILS[(h >>> 8) % DYNASTY_TAILS.length];
  const useTail = (h >>> 16) % 3 === 0;
  return `House ${useTail ? root.slice(0, 4) + tail : root}`;
}

/**
 * Deterministically generate a faction's full realm name.
 * @param {import('../sim/state.js').WorldStateView} stateView
 * @param {number} factionId
 * @returns {string}
 */
export function getFactionName(stateView, factionId) {
  if (factionId === FACTION_NONE || factionId === 0xFF) {
    return 'the Unclaimed Wilds';
  }
  if (factionId >= 0xF0 && factionId <= 0xFE) {
    return `Overseas Armada #${(factionId - 0xF0 + 1) | 0}`;
  }
  if (!stateView || factionId < 0 || factionId >= FACTION_COUNT) {
    return `Realm ${factionId | 0}`;
  }

  const seed = stateView.getFactionNameSeed(factionId);
  const ideology = stateView.getFactionIdeology(factionId) % POLITY_TITLES_BY_IDEOLOGY.length;
  const h = hashCombine(seed, factionId + 17);

  const pre = FACTION_PREFIXES[h % FACTION_PREFIXES.length];
  const core = FACTION_CORES[(h >>> 6) % FACTION_CORES.length];
  const suf = FACTION_SUFFIXES[(h >>> 12) % FACTION_SUFFIXES.length];
  const root = `${pre}${core}${suf}`;
  const titled = root.charAt(0).toUpperCase() + root.slice(1).toLowerCase();

  const titles = POLITY_TITLES_BY_IDEOLOGY[ideology];
  const title = titles[(h >>> 18) % titles.length];

  const aliveFlags = stateView.getFactionAliveFlags(factionId);
  if ((aliveFlags & FactionAliveFlags.HEGEMON) !== 0 && ideology !== 7) {
    return `Hegemony of ${titled}`;
  }
  return `${title} ${titled}`;
}

// Events where an actor with no slot means a rising, not an empty map.
const SEIZURE_EVENT_TYPES = new Set([
  EventType.LANDMARK_CHANGED_HANDS,
  EventType.PROVINCE_CAPTURED,
  EventType.CAPITAL_SACKED,
  EventType.REBELLION_ERUPTED,
]);

/**
 * A name for an event's actor that is never empty (tasks.md 1.7). Rebels and the
 * unclaimed have no faction slot; armadas keep their own names.
 * @param {import('../sim/state.js').WorldStateView} stateView
 * @param {number} factionId
 * @param {number} eventType
 */
export function getActorName(stateView, factionId, eventType) {
  if (factionId === FACTION_NONE || (factionId >= FACTION_COUNT && factionId < 0xF0)) {
    return SEIZURE_EVENT_TYPES.has(eventType) ? 'rebels' : 'the Unclaimed Wilds';
  }
  return getFactionName(stateView, factionId);
}

/**
 * Deterministically generate the current monarch's title and name.
 * @param {import('../sim/state.js').WorldStateView} stateView
 * @param {number} factionId
 * @returns {string}
 */
export function getMonarchTitleAndName(stateView, factionId) {
  if (!stateView || factionId < 0 || factionId >= FACTION_COUNT) {
    return 'Unknown Sovereign';
  }
  const nameSeed = stateView.getFactionNameSeed(factionId);
  const ideology = stateView.getFactionIdeology(factionId) % MONARCH_TITLES_BY_IDEOLOGY.length;
  const gen = Math.max(1, stateView.getFactionDynastyGen(factionId));

  const titles = MONARCH_TITLES_BY_IDEOLOGY[ideology];
  const gi = givenNameIndex(nameSeed, Math.min(255, gen));
  const title = titles[gi & 1];
  const given = MONARCH_GIVEN_NAMES[gi];
  const dynasty = getDynastyName(nameSeed);
  return `${title} ${given} ${romanNumeral(regnalNumber(nameSeed, gen))} of ${dynasty}`;
}

/**
 * Deterministically generate a unique province name from worldSeed + regionId.
 * @param {number} worldSeed
 * @param {number} regionId
 * @returns {string}
 */
export function getRegionName(worldSeed, regionId) {
  if (regionId === REGION_WORLDWIDE || regionId === 0xFF) {
    return 'the Known World';
  }
  if (regionId < 0 || regionId >= REGION_COUNT) {
    return `Frontier ${regionId | 0}`;
  }
  return regionNamesFor(worldSeed)[regionId];
}

// Every province's name on one island, each used once (tasks.md 2.16). Provinces are
// named in id order; one whose name is already taken by a lower id steps through the
// next endings, then the next beginnings, until it finds a free one. A province that
// never collided keeps the name it always had. PC-only: names aren't in the sim state.
const regionNameCache = new Map();
function regionNamesFor(worldSeed) {
  const key = worldSeed >>> 0;
  let names = regionNameCache.get(key);
  if (names) return names;
  names = [];
  const used = new Set();
  for (let r = 0; r < REGION_COUNT; r++) {
    const h = hashCombine(key, r * 131 + 7);
    const o0 = (h + r) % REGION_ONSETS.length;
    const t0 = ((h >>> 7) + r * 3) % REGION_TOPO.length;
    let name = null;
    for (let i = 0; i < REGION_ONSETS.length * REGION_TOPO.length && name === null; i++) {
      const o = (o0 + Math.floor(i / REGION_TOPO.length)) % REGION_ONSETS.length;
      const t = (t0 + i) % REGION_TOPO.length;
      const candidate = `${REGION_ONSETS[o]}${REGION_TOPO[t]}`;
      if (!used.has(candidate)) name = candidate;
    }
    used.add(name);
    names.push(name);
  }
  if (regionNameCache.size >= 16) regionNameCache.delete(regionNameCache.keys().next().value);
  regionNameCache.set(key, names);
  return names;
}

/**
 * Deterministically generate a relic name from a seed.
 * @param {number} seed
 * @returns {string}
 */
export function getRelicName(seed, taken = null) {
  const h = hashU32(seed);
  return firstFree(taken, RELIC_ADJECTIVES, RELIC_NOUNS, RELIC_EPITHETS, h % RELIC_ADJECTIVES.length,
    (h >>> 8) % RELIC_NOUNS.length, (h >>> 16) % RELIC_EPITHETS.length, (a, n, e) => `The ${a} ${n} ${e}`);
}

// The seed's own name, or, when `taken` (a Set) already holds it, the next free one: the last
// part steps first, then the middle, then the first, so the name stays close to the seed's and
// always comes out the same for the same names before it (tasks.md 0.4). Adds the name to `taken`.
function firstFree(taken, A, B, C, a0, b0, c0, fmt) {
  const total = A.length * B.length * C.length;
  for (let i = 0; i < total; i++) {
    const c = (c0 + i) % C.length;
    const b = (b0 + Math.floor(i / C.length)) % B.length;
    const a = (a0 + Math.floor(i / (C.length * B.length))) % A.length;
    const name = fmt(A[a], B[b], C[c]);
    if (!taken || !taken.has(name)) { taken?.add(name); return name; }
  }
  return fmt(A[a0], B[b0], C[c0]);
}

/**
 * Deterministically generate a named landmark anchored to a province.
 * @param {number} worldSeed
 * @param {number} regionId
 * @param {number} seed
 * @returns {string}
 */
export function getLandmarkName(worldSeed, regionId, seed, taken = null) {
  const h = hashCombine(hashCombine(worldSeed, regionId), seed);
  const regionName = getRegionName(worldSeed, regionId);
  return firstFree(taken, LANDMARK_MODIFIERS, LANDMARK_TYPES, [regionName], h % LANDMARK_MODIFIERS.length,
    (h >>> 8) % LANDMARK_TYPES.length, 0, (m, t, r) => `The ${m} ${t} of ${r}`);
}
