import {
  FACTION_COUNT,
  FACTION_NONE,
  REGION_COUNT,
  REGION_WORLDWIDE,
  EventType,
  FactionAliveFlags,
} from '../sim/constants.js';
import {
  createDeterministicRng,
  hashCombine,
  hashU32,
  getFactionName,
  getActorName,
  getFactionIdentity,
  getMonarchTitleAndName,
  getRegionName,
  getRelicName,
  getLandmarkName,
  getLandmarkKindName,
  getEraName,
  getSeasonName,
  getCauseTagName,
  getCauseTagProse,
  getEventTypeName,
  getBiomeName,
  getResourceName,
} from './names.js';
import {
  StoryArchetype,
  extractEventsFromPool,
  extractAnnalsFromPool,
  siftMicrostories,
} from './sifter.js';
import { namesAt } from './lineage.js';
import { buildNewsFromAbroad, peerSlotsFromTape } from './abroad.js';
import { explainEvent } from './why.js';
import { computeOdds } from './odds.js';
import { gatherFacts, factSentences } from './facts.js';
import {
  buildClockMapper,
  buildRulerChronicle,
  collectWorldLandmarks,
  detectOngoingStorylines,
  buildFollowedSpotlight,
} from './chronicle.js';

const TICKS_PER_DAY = 2880;

function applyModifier(word, mod) {
  const s = String(word ?? '');
  if (!s) return s;
  if (mod === 'capitalize') {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  if (mod === 's') {
    if (/(s|x|z|ch|sh)$/i.test(s)) return `${s}es`;
    if (/[^aeiou]y$/i.test(s)) return `${s.slice(0, -1)}ies`;
    return `${s}s`;
  }
  return s;
}

function selectWithCooldown(options, rng, cooldownState, catKey) {
  if (!Array.isArray(options) || options.length === 0) {
    return { value: '', index: -1 };
  }
  if (options.length === 1) {
    return { value: options[0], index: 0 };
  }

  let history = null;
  if (cooldownState && catKey) {
    if (!cooldownState[catKey]) {
      cooldownState[catKey] = [];
    }
    history = cooldownState[catKey];
  }

  const maxRemember = Math.min(options.length - 1, 3);
  const recentSet = new Set(history ? history.slice(-maxRemember) : []);
  const eligible = [];
  for (let i = 0; i < options.length; i++) {
    if (!recentSet.has(i)) eligible.push(i);
  }

  const pool = eligible.length > 0 ? eligible : options.map((_, i) => i);
  const chosenIdx = pool[rng.nextBounded(pool.length)];

  if (history) {
    history.push(chosenIdx);
    if (history.length > 8) {
      history.splice(0, history.length - 8);
    }
  }

  return { value: options[chosenIdx], index: chosenIdx };
}

/**
 * Deterministic Tracery-style domain grammar expander.
 * Supports `#token#`, `.capitalize`, `.s`, and template index cooldowns.
 *
 * @param {Record<string, string[]>} grammar
 * @param {string} rootSymbol
 * @param {number} rngSeed
 * @param {Record<string, number[]>} [cooldownState]
 * @param {string} [cooldownCategory]
 * @returns {string}
 */
export function expandGrammar(
  grammar,
  rootSymbol,
  rngSeed,
  cooldownState = null,
  cooldownCategory = ''
) {
  const rng = createDeterministicRng(rngSeed);
  const usedTemplates = [];

  function resolveSymbol(symbolExpr, depth) {
    if (depth > 16) return '';
    const parts = symbolExpr.split('.');
    const sym = parts[0];
    const mods = parts.slice(1);

    const choices = grammar[sym];
    let raw = '';
    if (Array.isArray(choices) && choices.length > 0) {
      const catKey = cooldownCategory ? `${cooldownCategory}:${sym}` : sym;
      const picked = selectWithCooldown(choices, rng, cooldownState, catKey);
      raw = picked.value;
      usedTemplates.push(`${catKey}#${picked.index}`);
    } else if (typeof choices === 'string') {
      raw = choices;
    } else {
      raw = sym;
    }

    let expanded = raw.replace(/#([A-Za-z0-9_.-]+)#/g, (_, inner) =>
      resolveSymbol(inner, depth + 1)
    );

    for (let m = 0; m < mods.length; m++) {
      expanded = applyModifier(expanded, mods[m]);
    }
    return expanded;
  }

  const result = resolveSymbol(rootSymbol, 0)
    .replace(/#[^#]*#/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cooldownState && Array.isArray(cooldownState._lastUsed)) {
    cooldownState._lastUsed.push(...usedTemplates);
  }
  return result;
}

/**
 * Create persistent chronicler state across Gazette editions.
 */
export function createGazetteState() {
  return {
    editionNumber: 0,
    cooldowns: { _lastUsed: [] },
    relicsAndLandmarks: [],
    relicKeys: new Set(),
    // Every relic and landmark name given so far, so no two share one (tasks.md 0.4).
    relicNames: new Set(),
  };
}

/**
 * The lead story's chain of causes, oldest first, ending with the lead event itself
 * (tasks.md 2.4: "How it came to this"). Each step is named as of its own tick.
 */
function buildLeadChain(story, stateView, worldSeed, ledger, clockMapper) {
  if (!story) return [];
  const steps = [...(story.causalChain ?? [])].reverse();
  steps.push(story.event);
  return steps.map((e) => {
    const view = namesAt(ledger, stateView, e.tick);
    return {
      tick: e.tick,
      timeLabel: clockMapper ? clockMapper.formatTickTime(e.tick) : `Day ${tickToDay(e.tick)}`,
      eventType: e.eventType,
      typeName: getEventTypeName(e.eventType),
      actorA: getActorName(view, e.actorA, e.eventType),
      actorB: e.actorB < FACTION_COUNT ? getFactionName(view, e.actorB) : '',
      regionName: e.regionId < REGION_COUNT ? getRegionName(worldSeed, e.regionId) : '',
      causeName: getCauseTagName(e.causeTag),
    };
  });
}

function tickToDay(tick) {
  return Math.floor((tick >>> 0) / TICKS_PER_DAY) + 1;
}

// The lead's line of causes. `bodySaid` is the lead text before it: when that already names the
// cause (most lead templates say "Driven by <cause>"), the line doesn't say it again (tasks.md 0.1).
function formatCausalLine(story, stateView, worldSeed, ledger = null, bodySaid = '') {
  const causeProse = getCauseTagProse(story.causeTag);
  const said = bodySaid.includes(causeProse);
  const chain = story.causalChain ?? [];
  if (chain.length === 0) {
    if (story.event.eventType === EventType.ERA_SHIFT) {
      return `Chroniclers note the cumulative weight of continental campaigns, plagues, and harvests across the realm.`;
    }
    return said ? '' : `Chroniclers trace the upheaval to ${causeProse}.`;
  }
  const root = chain[chain.length - 1];
  const rootType = getEventTypeName(root.eventType).toLowerCase();
  const rootDay = tickToDay(root.tick);
  const rootRegion = getRegionName(worldSeed, root.regionId);
  const rootActor =
    root.actorA < FACTION_COUNT
      ? getFactionName(namesAt(ledger, stateView, root.tick), root.actorA)
      : 'regional forces';

  if (chain.length === 1) {
    return `${said ? 'The crisis' : `Driven by ${causeProse}, the crisis`} echoes an earlier ${rootType} involving ${rootActor} at ${rootRegion} (Day ${rootDay}).`;
  }
  const prev = chain[0];
  const prevType = getEventTypeName(prev.eventType).toLowerCase();
  return `${said ? 'This turn' : `Driven by ${causeProse}, this turn`} follows a ${prevType} in ${getRegionName(worldSeed, prev.regionId)} whose roots trace back ${chain.length} links to the ${rootType} at ${rootRegion} (Day ${rootDay}).`;
}

function buildLeadGrammar(story, stateView, worldSeed) {
  const ev = story.event;
  const actorA = getActorName(stateView, ev.actorA, ev.eventType);
  const actorB =
    ev.actorB !== FACTION_NONE
      ? getFactionName(stateView, ev.actorB)
      : 'the frontier';
  const monarchA =
    ev.actorA < FACTION_COUNT
      ? getMonarchTitleAndName(stateView, ev.actorA)
      : 'local commanders';
  const region = getRegionName(worldSeed, ev.regionId);
  const cause = getCauseTagProse(story.causeTag);
  const era = getEraName(ev.eraId);
  const day = String(tickToDay(ev.tick));

  const common = {
    actorA: [actorA],
    actorB: [actorB],
    monarchA: [monarchA],
    region: [region],
    cause: [cause],
    era: [era],
    day: [day],
    verbStrike: ['strikes', 'marches against', 'breaks faith with', 'descends upon'],
    nounConflict: ['reckoning', 'upheaval', 'campaign', 'confrontation'],
    adjStark: ['bitter', 'fateful', 'sudden', 'audacious', 'grim'],
  };

  switch (story.archetype) {
    case StoryArchetype.BETRAYAL:
      return {
        ...common,
        headline: [
          'Treachery at #region#: #actorA# Breaks Peace with #actorB#',
          'Broken Ink: #actorA# Turns #adjStark.capitalize# Steel on #actorB#',
          'Oaths Shattered as #actorA# #verbStrike# #actorB# near #region#',
          'The #region# Betrayal: #monarchA# Renounces Accord with #actorB#',
        ],
        leadBody: [
          'Scarcely had envoys dried the wax of earlier treaties when #monarchA# ordered banners raised against #actorB# across #region#. Shaped by #cause#, the sudden rupture on Day #day# has stunned courts throughout the #era#.',
          'What seemed a settled peace between #actorA# and #actorB# collapsed into open steel at #region#. Marshals cite #cause# behind the #adjStark# reversal, leaving border garrisons scrambling to hold the frontier.',
          'Diplomatic couriers rode through the night from #region# after #actorA# cast aside prior accords with #actorB#. Driven by #cause#, the #nounConflict# marks one of the sharpest turns of the #era#.',
        ],
      };

    case StoryArchetype.VENGEANCE:
      return {
        ...common,
        headline: [
          'Vengeance at #region#: #actorA# Settling Old Blood with #actorB#',
          'The Reckoning of #actorA#: Retribution Falls on #actorB#',
          'Memory of Iron: #actorA# Strikes Back at #actorB# in #region#',
          'An Old Wound Reopened as #actorA# Answers #actorB#',
        ],
        leadBody: [
          'Grievances left festering from earlier campaigns erupted on Day #day# as #monarchA# led #actorA# into #region# to repay #actorB# in kind. Fueled by #cause#, the retaliatory blow alters the balance of the #era#.',
          'Chroniclers note that #actorA# never forgot prior humiliations at the hands of #actorB#. Answering #cause# with swift columns at #region#, #monarchA# has turned yesterday\'s bitter defeat into today\'s #adjStark# reckoning.',
          'Along the marches of #region#, drums of vengeance beat for #actorA#. Determined to answer #actorB# for past losses, forces spurred by #cause# have seized the initiative.',
        ],
      };

    case StoryArchetype.PYRRHIC_VICTORY:
      return {
        ...common,
        headline: [
          'Pyrrhic Triumph at #region#: #actorA# Pays Dearly Against #actorB#',
          'Ashes and Laurels: #actorA# Bleeds White Holding #region#',
          'A Costly Crown at #region# as #actorA# Outlasts #actorB#',
          'Hollow Victory: #actorA# Exhausted After Clash with #actorB#',
        ],
        leadBody: [
          'Banners of #actorA# fly over #region# on Day #day#, yet the victory over #actorB# came at a staggering toll in levies and coin. Driven to the brink by #cause#, #monarchA# now faces empty musters even in triumph.',
          'Though #actorA# claimed the field at #region# against #actorB#, surgeons and quartermasters count the cost with dread. Born of #cause#, the #adjStark# engagement has left the victors scarcely stronger than the vanquished.',
          'Te Deums rang hollow in the halls of #actorA# following the grueling struggle with #actorB# at #region#. With reserves drained amid #cause#, neighbors already eye the battered victor.',
        ],
      };

    case StoryArchetype.GIANT_SLAYER:
      return {
        ...common,
        headline: [
          'Giant-Slayer of #region#: Upstart #actorA# Stuns #actorB#',
          'David on the March: #actorA# Defies Mighty #actorB#',
          'The #region# Shock: #actorA# Humbles Overmighty #actorB#',
          'Against All Odds, #actorA# Breaks #actorB# at #region#',
        ],
        leadBody: [
          'Few chancelleries gave #actorA# a season\'s survival against the vast domains of #actorB#, yet on Day #day# #monarchA# delivered a stunning upset at #region#. Spurred by #cause#, the underdog\'s feat reverberates across the #era#.',
          'Outnumbered in provinces and bullion, #actorA# nonetheless outmaneuvered #actorB# along the approaches of #region#. Driven by #cause#, the #adjStark# triumph proves even giants bleed.',
          'Couriers from #region# carry disbelief: #actorA# has struck a decisive blow against #actorB#. Born of #cause#, the upset shatters assumptions of continental supremacy.',
        ],
      };

    case StoryArchetype.ERA_SHIFT:
      return {
        ...common,
        headline: [
          'A New Epoch Dawns: The World Enters the #era#',
          'Turn of the Wheel: Chroniclers Proclaim the #era#',
          'From Shifting Fortunes, the #era# Begins',
        ],
        leadBody: [
          'Astrologers and magistrates alike marked Day #day# as the threshold of the #era#. Shaped across the continent by #cause#, old certainties have given way to a new political climate.',
          'Across all forty-eight provinces, the long tide of events has turned into the #era#. Courts from coast to highland brace for the altered fortunes ahead.',
        ],
      };

    case StoryArchetype.CAPITAL_SACK:
      return {
        ...common,
        headline: [
          'Citadel in Flames: #actorA# Sacks #actorB# Capital at #region#',
          '#region# Plundered as #actorA# Breaches #actorB#',
          'Fall of the Seat: #actorA# Carries #region# Treasury from #actorB#',
        ],
        leadBody: [
          'Smoke rose above the inner keep of #region# on Day #day# as #monarchA#\'s vanguard stormed the capital of #actorB#. Driven by #cause#, #actorA# seized bullion and forced the rival court to flee.',
          'The seat of #actorB# at #region# has fallen to #actorA#. Looted coffers and displaced archives mark a #adjStark# crisis for the vanquished realm.',
        ],
      };

    case StoryArchetype.PARTITION:
      return {
        ...common,
        headline: [
          'Crown Divided: #actorA# Carves Rival Realm from #actorB#',
          'Succession Splits #actorB# as #actorA# Rises at #region#',
          'Two Thrones from One: #actorA# Breaks Free of #actorB#',
        ],
        leadBody: [
          'Upon the passing of the old sovereign, overstretched #actorB# fractured into competing courts. Seated at #region#, #actorA# now claims an independent realm amid #cause#.',
          'Magnates in #region# refused obedience to a single heir, establishing #actorA# out of #actorB#\'s borderlands on Day #day#.',
        ],
      };

    case StoryArchetype.COALITION:
      return {
        ...common,
        headline: [
          'Coalition of Fear: #actorB# Rallies Allies Against #actorA#',
          'Alliance Against Empire: Neighbors Close Ranks on #actorA#',
          'Hegemon Challenged as #actorB# Leads #region# Coalition',
        ],
        leadBody: [
          'Alarmed by the expanding shadow of #actorA#, envoys led by #actorB# forged a defensive coalition on Day #day#. Driven by #cause#, rival states have set aside lesser quarrels to check the hegemon.',
          'War horns sounded simultaneously along multiple borders of #actorA# as #actorB# marshaled neighboring courts to contain continental dominance.',
        ],
      };

    case StoryArchetype.PLAGUE:
      return {
        ...common,
        headline: [
          'Pestilence at #region#: Pale Banners Hang Over #actorA#',
          'The #region# Fever: Quarantine Seals Roads of #actorA#',
          'Grim Harvest in #region# as Contagion Peaks',
        ],
        leadBody: [
          'Physicians in #region# report acute contagion sweeping through crowded wards under #actorA#. Markets stand shuttered on Day #day# as neighboring provinces brace against spread along caravan roads.',
          'Ash fires burn at the gates of #region# while #actorA# struggles to contain a severe outbreak born of #cause#.',
        ],
      };

    case StoryArchetype.PHOENIX:
      return {
        ...common,
        headline: [
          'From the Ashes: #actorA# Rises Anew at #region#',
          'Phoenix Banner Unfurled by #actorA# in #region#',
          'A New Realm Stirs: #actorA# Claims #region#',
        ],
        leadBody: [
          'Out of fractured frontier towns in #region#, #monarchA# has rallied scattered clans into #actorA# on Day #day#. Their emergence injects fresh rivalry into the #era#.',
          'Frontier watchfires in #region# herald the birth of #actorA#, a resilient new polity rising where older crowns faltered.',
        ],
      };

    case StoryArchetype.RELIC:
      return {
        ...common,
        headline: [
          'Masterwork Unveiled: #actorA# Celebrates Grand Relic at #region#',
          'Artisans of #region# Forge Timeless Emblem for #actorA#',
          'Pageantry in #region# Marks #actorA#\'s Golden Craft',
        ],
        leadBody: [
          'Amid civic festivals at #region#, #monarchA# unveiled a prized masterwork crafted to commemorate #actorA#\'s renown on Day #day#.',
          'Guildmasters of #region# presented a famed heirloom to the court of #actorA#, drawing envoys and chroniclers from afar.',
        ],
      };

    case StoryArchetype.EXTINCTION:
      return {
        ...common,
        headline: [
          'End of a Line: #actorA# Passes into History',
          'Empty Throne: The Last Banner of #actorA# Falls',
          'Silent Halls as #actorA# Vanishes from the Roll of Realms',
        ],
        leadBody: [
          'With its final province lost near #region#, #actorA# has been struck from the living roll of realms on Day #day#. Archivists seal its lineage with quiet ceremony.',
          'No hearth remains under the standard of #actorA#. Rival chroniclers already divide the memory of its fallen throne.',
        ],
      };

    case StoryArchetype.LONG_NIGHT:
      return {
        ...common,
        headline: [
          'The Long Night Ends: Realms Stir Beneath Returned Skies',
          'Dawn After Silence: Courts Reopen Their Ledgers on Day #day#',
          'Out of the Long Night, Watches Resume Across the Island',
        ],
        leadBody: [
          'Astronomers mark a Long Night when the stars halted and hearths slept. Upon waking on Day #day#, clerks and marshals resumed their posts across all frontiers of the #era#.',
          'Bells tolled across the provinces as the Long Night lifted, leaving every dynasty eager to reckon what passed before the hush.',
        ],
      };

    case StoryArchetype.REUNION:
      return {
        ...common,
        headline: [
          'Sails Through Clearing Storms: Reunion at #region#',
          'Sea Lanes Reopen as #actorA# Hails Distant Messengers',
          'Beyond the Tempest: Harbor Bells Ring at #region#',
        ],
        leadBody: [
          'After long silence beneath storm-wracked waters, foreign beacons broke through near #region# on Day #day#. Envoys of #actorA# hurried to the quays to greet the returning fleet.',
          'Storm-shrouded straits cleared for #actorA# at #region#, renewing perilous sea lanes and ancient rivalries alike.',
        ],
      };

    case StoryArchetype.LANDMARK:
      return {
        ...common,
        headline: [
          'A Monument of Memory at #region#: #actorA# Claims Historic Ground',
          'Stones That Remember: Crowns Contend Over #region#',
          'Banner Above the Stones: #actorA# Holds #region#',
        ],
        leadBody: [
          'Courts near and far turn their eyes toward #region# on Day #day#, where storied stone walls lend weight and renown to the house of #actorA#.',
          'Chroniclers enter #region# among the island\'s enduring seats of memory, drawing both pilgrims and rival banners.',
        ],
      };

    default:
      return {
        ...common,
        headline: [
          'Dispatches from #region#: #actorA# Marks #adjStark.capitalize# Turn',
          '#actorA# Moves at #region# Amid #era# Pressures',
          'Frontier Bulletin: #actorA# and #actorB# Shape #region#',
        ],
        leadBody: [
          'On Day #day#, significant tidings reached the press from #region#, where #monarchA# guided #actorA# through a #adjStark# turn shaped by #cause#.',
          'Observers across the #era# watch #region# closely after #actorA# shifted the regional balance involving #actorB#.',
        ],
      };
  }
}

function buildBriefGrammar(story, stateView, worldSeed) {
  const ev = story.event;
  const actorA =
    ev.actorA < FACTION_COUNT ? getFactionName(stateView, ev.actorA) : 'local magnates';
  const hasActorB = ev.actorB < FACTION_COUNT && ev.actorB !== ev.actorA;
  const actorB = hasActorB ? getFactionName(stateView, ev.actorB) : 'neighboring courts';
  const region = getRegionName(worldSeed, ev.regionId);
  const cause = getCauseTagProse(story.causeTag);
  const evName = getEventTypeName(ev.eventType);
  const day = String(tickToDay(ev.tick));

  return {
    actorA: [actorA],
    actorB: [actorB],
    region: [region],
    cause: [cause],
    evName: [evName],
    day: [day],
    // A brief opens with what happened, in plain words, then the cause (tasks.md 0.6: the old
    // frames, "Provincial Wire — X: Y drew notice ... (Province Captured)", said only the type).
    briefLine: briefOpenings(ev.eventType, hasActorB),
  };
}

function briefOpenings(eventType, hasActorB) {
  switch (eventType) {
    case EventType.PROVINCE_CAPTURED:
      return hasActorB
        ? ['#actorA# took #region# from #actorB#, spurred by #cause#.',
           '#region# fell to #actorA#, lost by #actorB# amid #cause#.',
           "At #region#, #actorA# broke #actorB#'s hold, driven by #cause#."]
        : ['#actorA# took #region#, spurred by #cause#.'];
    case EventType.CAPITAL_SACKED:
      return ['#actorA# sacked #region#, the capital of #actorB#, driven by #cause#.',
              'The capital of #actorB# at #region# was sacked by #actorA# amid #cause#.'];
    case EventType.WAR_DECLARED:
      return ['#actorA# went to war with #actorB# at #region#, spurred by #cause#.',
              'War between #actorA# and #actorB# broke out at #region#, driven by #cause#.'];
    case EventType.PEACE_SIGNED:
      return ['#actorA# and #actorB# made peace at #region#, spurred by #cause#.',
              'The war between #actorA# and #actorB# ended at #region# amid #cause#.'];
    case EventType.REBELLION_ERUPTED:
      return hasActorB
        ? ['#region# rose against #actorB# under #actorA#, driven by #cause#.',
           'In #region#, #actorA# broke away from #actorB# amid #cause#.']
        // No new realm: the province threw off its ruler (actorA) and went unclaimed.
        : ['#region# rose against #actorA# and threw off its rule, driven by #cause#.',
           "Rebels in #region# cast off #actorA#'s rule amid #cause#; no realm holds it now."];
    case EventType.RELIGIOUS_SCHISM:
      return ['The faith of #actorA# split at #region#, amid #cause#.'];
    case EventType.FOREIGN_FIRST_CONTACT:
      return ['Strange sails reached #region#, held by #actorA#: first contact with another island.'];
    case EventType.FOREIGN_EXPEDITION:
      return ['An expedition from another island landed at #region#, held by #actorA#.'];
    case EventType.REUNION:
      return ['After a long silence, ships from another island reached #region# again, held by #actorA#.'];
    case EventType.SEA_LANE_STORM:
      return ['Storms closed the sea lane off #region#, held by #actorA#.'];
    case EventType.DECISIVE_BATTLE:
      return ['#actorA# and #actorB# fought a decisive battle at #region#, spurred by #cause#.'];
    default:
      return hasActorB
        ? ['#evName# at #region#: #actorA# and #actorB#, amid #cause#.']
        : ['#evName# at #region#: #actorA#, amid #cause#.'];
  }
}

function buildSyntheticBrief(regionId, stateView, worldSeed, idx, rngSeed, cooldownState) {
  const name = getRegionName(worldSeed, regionId);
  const owner = stateView.getRegionOwnerId(regionId);
  const ownerName = getFactionName(stateView, owner);
  const biome = getBiomeName(stateView.getRegionBiomeFlags(regionId) & 0x0F);
  const res = getResourceName(stateView.getRegionResourceType(regionId));
  const pop = stateView.getRegionPopulation(regionId);
  const unrest = stateView.getRegionUnrest(regionId);
  const plague = stateView.getRegionPlagueLoad(regionId);

  const grammar = {
    region: [name],
    owner: [ownerName],
    biome: [biome],
    res: [res],
    pop: [String(pop)],
    condition: [
      plague >= 30
        ? `quarantine beacons burning (plague ${plague})`
        : unrest >= 45
          ? `restive guilds stirring (unrest ${unrest})`
          : `steady ${res.toLowerCase()} caravans`,
    ],
    dispatch: [
      '#region# (#biome#): Under #owner#, scribes tally #pop# souls sustained by #condition#.',
      'Survey of #region#: #owner# oversees #res.toLowerCase# stores amid #condition# across the #biome.toLowerCase#.',
      'Frontier Note — #region#: Travelers report #condition# under the watch of #owner#.',
    ],
  };

  const text = expandGrammar(
    grammar,
    'dispatch',
    hashCombine(rngSeed, idx * 97 + regionId),
    cooldownState,
    `brief_syn_${idx}`
  );

  return {
    regionId,
    regionName: name,
    factionId: owner,
    factionName: ownerName,
    archetype: 'Regional Survey',
    causeTagName: 'Survey',
    text,
  };
}

function collectRelicsAndLandmarks(gazetteState, stateView, eventPool, windowEvents, ledger = null) {
  const worldSeed = stateView.getWorldSeed();
  const annals = extractAnnalsFromPool(eventPool);
  const combined = [...annals, ...windowEvents];

  for (let i = 0; i < combined.length; i++) {
    const ev = combined[i];
    const key = `${ev.eventType}:${ev.tick}:${ev.regionId}:${ev.actorA}`;
    if (gazetteState.relicKeys.has(key)) continue;

    if (ev.eventType === EventType.RELIC_FORGED) {
      gazetteState.relicKeys.add(key);
      const relicName = getRelicName(hashCombine(worldSeed, ev.tick ^ (ev.magA << 4)), gazetteState.relicNames);
      gazetteState.relicsAndLandmarks.unshift({
        kind: 'Relic',
        name: relicName,
        regionId: ev.regionId,
        regionName: getRegionName(worldSeed, ev.regionId),
        holderName: getFactionName(namesAt(ledger, stateView, ev.tick), ev.actorA),
        day: tickToDay(ev.tick),
      });
    } else if (
      ev.eventType === EventType.CAPITAL_SACKED ||
      (ev.eventType === EventType.DECISIVE_BATTLE && ev.salience >= 8)
    ) {
      gazetteState.relicKeys.add(key);
      const landmarkName = getLandmarkName(worldSeed, ev.regionId, ev.tick ^ ev.actorA, gazetteState.relicNames);
      gazetteState.relicsAndLandmarks.unshift({
        kind: ev.eventType === EventType.CAPITAL_SACKED ? 'Ruined Monument' : 'Battlefield Landmark',
        name: landmarkName,
        regionId: ev.regionId,
        regionName: getRegionName(worldSeed, ev.regionId),
        holderName: getFactionName(namesAt(ledger, stateView, ev.tick), ev.actorA),
        day: tickToDay(ev.tick),
      });
    }
  }

  if (gazetteState.relicsAndLandmarks.length > 12) {
    gazetteState.relicsAndLandmarks.length = 12;
  }
  return gazetteState.relicsAndLandmarks.slice();
}

function buildPowerRankings(stateView, monarchsByFaction = null) {
  const rankings = [];
  for (let f = 0; f < FACTION_COUNT; f++) {
    const flags = stateView.getFactionAliveFlags(f);
    if ((flags & FactionAliveFlags.ALIVE) === 0) continue;
    const regions = stateView.getFactionNumRegions(f);
    const renown = stateView.getFactionRenown(f);
    const treasury = stateView.getFactionTreasury(f);
    const techLevel = stateView.getFactionTechLevel(f);
    const isHegemon = (flags & FactionAliveFlags.HEGEMON) !== 0;
    const identity = getFactionIdentity(stateView, f);
    const monarchInfo = monarchsByFaction?.get(f);
    rankings.push({
      factionId: f,
      name: getFactionName(stateView, f),
      nameSeed: stateView.getFactionNameSeed(f),
      motto: identity.motto,
      temperament: identity.temperament,
      monarchFull: monarchInfo ? monarchInfo.fullName : getMonarchTitleAndName(stateView, f),
      regions,
      renown,
      treasury,
      techLevel,
      isHegemon,
      _score: regions * 100 + renown + (treasury >> 4),
    });
  }
  rankings.sort((a, b) => b._score - a._score);
  return rankings.map(({ _score, ...rest }) => rest);
}

function summarizeMapDiff(mapDiff, stateView, worldSeed, prevView = stateView) {
  if (!mapDiff || !Array.isArray(mapDiff.changes) || mapDiff.flippedCount === 0) {
    return {
      flippedCount: 0,
      summaryLine: 'Borders held steady across all 48 provinces during the last 24 hours.',
      changes: [],
    };
  }
  const namedChanges = mapDiff.changes.slice(0, 6).map((c) => ({
    regionId: c.regionId,
    regionName: getRegionName(worldSeed, c.regionId),
    prevOwnerName: getFactionName(prevView, c.prevOwner),
    nextOwnerName: getFactionName(stateView, c.nextOwner),
  }));
  const shown = namedChanges.slice(0, 3);
  const sampleText = shown
    .map((c) => `${c.regionName} (${c.prevOwnerName} -> ${c.nextOwnerName})`)
    .join('; ');
  // A sample of a longer list says so, or "14 changed hands: A; B; C" reads as all of them (tasks.md 0.2).
  const n = mapDiff.flippedCount;
  const lead = `${n} province${n === 1 ? '' : 's'} changed hands`;
  return {
    flippedCount: n,
    summaryLine: n > shown.length ? `${lead}, among them ${sampleText}.` : `${lead}: ${sampleText}.`,
    changes: namedChanges,
  };
}

/**
 * Compile a complete Morning Gazette broadsheet edition from WorldStateView & HistEventPool.
 * @param {import('../sim/state.js').WorldStateView} stateView
 * @param {import('../sim/state.js').HistEventPool} eventPool
 * @param {object} [options]
 */
export function compileMorningGazette(stateView, eventPool, options = {}) {
  const gazetteState = options.gazetteState ?? createGazetteState();
  const windowTicks = options.windowTicks ?? TICKS_PER_DAY;
  const mapDiff = options.mapDiff ?? null;
  const tapeRecords = options.tapeRecords ?? [];
  const nowEpochMs = options.nowEpochMs ?? Date.now();
  const followTarget = options.followTarget ?? null;
  const tickSeconds = options.tickSeconds ?? 30;
  // Genesis catch-ups take no wall time (TapeReplay.catchUps, tasks.md 2.14).
  const catchUps = options.catchUps ?? [];
  // Who held each slot when (lineage.js); without it, names come from the live state.
  const nameLedger = options.nameLedger ?? null;
  const at = (t) => namesAt(nameLedger, stateView, t);

  gazetteState.editionNumber += 1;
  if (!gazetteState.cooldowns) gazetteState.cooldowns = {};
  gazetteState.cooldowns._lastUsed = [];

  const tick = stateView.getTick();
  const worldSeed = stateView.getWorldSeed();
  const dayNumber = tickToDay(tick);
  const eraName = getEraName(stateView.getEraId());
  const seasonName = getSeasonName(stateView.getGlobalSeason());

  const clockMapper = buildClockMapper(tapeRecords, tick, nowEpochMs, tickSeconds, catchUps);
  const allPoolEvents = extractEventsFromPool(eventPool, 0);
  const sinceTick = Math.max(0, tick - windowTicks);
  const windowEvents = allPoolEvents.filter((ev) => ev.tick >= sinceTick);
  // News from abroad (tasks.md 2.10): other islands' fleets, ideas, storms, reunions.
  const newsFromAbroad = buildNewsFromAbroad({
    events: windowEvents,
    records: tapeRecords,
    sinceTick,
    untilTick: tick,
    slotToBoard: options.slotToBoard ?? peerSlotsFromTape(tapeRecords, stateView.getBoardId()),
    labels: options.islandLabels ?? null,
    stateView,
    ledger: nameLedger,
    worldSeed,
    clockMapper,
  });
  const sifted = siftMicrostories(windowEvents, stateView, eventPool);
  const stories = sifted.stories;

  const editionSeed = hashCombine(
    hashCombine(worldSeed, tick + gazetteState.editionNumber * 17),
    gazetteState.editionNumber
  );

  let headline = '';
  let subhead = '';
  let leadStory = '';
  let leadStoryObj = null;

  if (stories.length > 0) {
    leadStoryObj = stories[0];
    const leadGrammar = buildLeadGrammar(leadStoryObj, at(leadStoryObj.event.tick), worldSeed);
    headline = expandGrammar(
      leadGrammar,
      'headline',
      editionSeed,
      gazetteState.cooldowns,
      `lead_hl_${leadStoryObj.archetype}`
    );
    const body = expandGrammar(
      leadGrammar,
      'leadBody',
      hashU32(editionSeed ^ 0xA5A5A5A5),
      gazetteState.cooldowns,
      `lead_body_${leadStoryObj.archetype}`
    );
    const causalNote = formatCausalLine(leadStoryObj, stateView, worldSeed, nameLedger, body);
    subhead = `${leadStoryObj.archetype} — ${getCauseTagName(leadStoryObj.causeTag)} (Salience ${leadStoryObj.salience}, Unexpectedness ${leadStoryObj.unexpectedness}x)`;
    // Hard facts about it, true by construction (tasks.md 2.11).
    const leadFacts = factSentences(
      gatherFacts(leadStoryObj.event, { probe: options.probe ?? null, stateView, ledger: nameLedger, worldSeed }),
      editionSeed,
      2
    );
    leadStory = [body, ...leadFacts, causalNote].filter(Boolean).join(' ');
  } else {
    const peacefulGrammar = {
      era: [eraName],
      season: [seasonName],
      day: [String(dayNumber)],
      headline: [
        'Quiet Horizons on Day #day# of the #era#',
        'Caravans and Watchfires: Calm Across the Island in #season#',
        'Chronicle of Order: Courts Keep Watch Under the #era#',
      ],
      body: [
        'No great battles or ruptures shook the forty-eight provinces over the past cycle. Under the #season#, magistrates tally harvests and watch coastal horizons.',
        'Scribes report steady roads and quiet borders throughout the #era#, though ambitious courts continue quiet preparations.',
      ],
    };
    headline = expandGrammar(
      peacefulGrammar,
      'headline',
      editionSeed,
      gazetteState.cooldowns,
      'lead_peace_hl'
    );
    subhead = `${eraName} — ${seasonName}`;
    leadStory = expandGrammar(
      peacefulGrammar,
      'body',
      hashU32(editionSeed ^ 0x5A5A5A5A),
      gazetteState.cooldowns,
      'lead_peace_body'
    );
  }

  // A-plot / B-plot rotation: pick 3 distinct regional briefs not duplicating lead region/event/archetype
  const regionalBriefs = [];
  const usedSlots = new Set();
  const usedRegions = new Set();
  const usedFactions = new Set();
  const usedArchetypes = new Set();

  if (leadStoryObj) {
    if (leadStoryObj.event.slot !== undefined) usedSlots.add(leadStoryObj.event.slot);
    if (leadStoryObj.event.regionId !== REGION_WORLDWIDE) {
      usedRegions.add(leadStoryObj.event.regionId);
    }
    if (leadStoryObj.event.actorA < FACTION_COUNT) {
      usedFactions.add(leadStoryObj.event.actorA);
    }
    if (leadStoryObj.archetype) {
      usedArchetypes.add(leadStoryObj.archetype);
    }
  }

  // Pass 1: prefer distinct province, distinct primary actor, distinct archetype, and skip RELIC (covered below)
  for (let i = 1; i < stories.length && regionalBriefs.length < 3; i++) {
    const st = stories[i];
    const r = st.event.regionId;
    const a = st.event.actorA;
    if (r === REGION_WORLDWIDE || r >= REGION_COUNT || a >= FACTION_COUNT) continue;
    if (usedRegions.has(r) || usedFactions.has(a)) continue;
    if (usedArchetypes.has(st.archetype) || st.archetype === StoryArchetype.RELIC) continue;

    const bIdx = regionalBriefs.length;
    const briefGrammar = buildBriefGrammar(st, at(st.event.tick), worldSeed);
    const briefText = expandGrammar(
      briefGrammar,
      'briefLine',
      hashCombine(editionSeed, (bIdx + 1) * 7919),
      gazetteState.cooldowns,
      `brief_slot_${bIdx}`
    );
    regionalBriefs.push({
      regionId: r,
      regionName: getRegionName(worldSeed, r),
      factionId: a,
      factionName: getFactionName(at(st.event.tick), a),
      archetype: st.archetype,
      causeTagName: getCauseTagName(st.causeTag),
      timeLabel: clockMapper.formatTickTime(st.event.tick),
      text: [briefText, ...factSentences(gatherFacts(st.event, { probe: options.probe ?? null, stateView, ledger: nameLedger, worldSeed }), hashCombine(editionSeed, st.event.tick), 1)].join(' '),
      event: st.event,
    });
    if (st.event.slot !== undefined) usedSlots.add(st.event.slot);
    usedRegions.add(r);
    usedFactions.add(a);
    usedArchetypes.add(st.archetype);
  }

  // Pass 2: allow shared faction if provincial region & archetype remain distinct
  for (let i = 1; i < stories.length && regionalBriefs.length < 3; i++) {
    const st = stories[i];
    if (st.event.slot !== undefined && usedSlots.has(st.event.slot)) continue;
    const r = st.event.regionId;
    const a = st.event.actorA;
    if (r === REGION_WORLDWIDE || r >= REGION_COUNT || a >= FACTION_COUNT) continue;
    if (usedRegions.has(r) || usedArchetypes.has(st.archetype)) continue;

    const bIdx = regionalBriefs.length;
    const briefGrammar = buildBriefGrammar(st, at(st.event.tick), worldSeed);
    const briefText = expandGrammar(
      briefGrammar,
      'briefLine',
      hashCombine(editionSeed, (bIdx + 1) * 104729),
      gazetteState.cooldowns,
      `brief_slot_${bIdx}`
    );
    regionalBriefs.push({
      regionId: r,
      regionName: getRegionName(worldSeed, r),
      factionId: a,
      factionName: getFactionName(at(st.event.tick), a),
      archetype: st.archetype,
      causeTagName: getCauseTagName(st.causeTag),
      timeLabel: clockMapper.formatTickTime(st.event.tick),
      text: [briefText, ...factSentences(gatherFacts(st.event, { probe: options.probe ?? null, stateView, ledger: nameLedger, worldSeed }), hashCombine(editionSeed, st.event.tick), 1)].join(' '),
      event: st.event,
    });
    if (st.event.slot !== undefined) usedSlots.add(st.event.slot);
    usedRegions.add(r);
    usedArchetypes.add(st.archetype);
  }

  // Pass 2b: fallback allowing shared archetype while keeping provincial region distinct
  for (let i = 1; i < stories.length && regionalBriefs.length < 3; i++) {
    const st = stories[i];
    if (st.event.slot !== undefined && usedSlots.has(st.event.slot)) continue;
    const r = st.event.regionId;
    const a = st.event.actorA;
    if (r === REGION_WORLDWIDE || r >= REGION_COUNT || a >= FACTION_COUNT) continue;
    if (usedRegions.has(r)) continue;

    const bIdx = regionalBriefs.length;
    const briefGrammar = buildBriefGrammar(st, at(st.event.tick), worldSeed);
    const briefText = expandGrammar(
      briefGrammar,
      'briefLine',
      hashCombine(editionSeed, (bIdx + 1) * 130019),
      gazetteState.cooldowns,
      `brief_slot_${bIdx}`
    );
    regionalBriefs.push({
      regionId: r,
      regionName: getRegionName(worldSeed, r),
      factionId: a,
      factionName: getFactionName(at(st.event.tick), a),
      archetype: st.archetype,
      causeTagName: getCauseTagName(st.causeTag),
      timeLabel: clockMapper.formatTickTime(st.event.tick),
      text: [briefText, ...factSentences(gatherFacts(st.event, { probe: options.probe ?? null, stateView, ledger: nameLedger, worldSeed }), hashCombine(editionSeed, st.event.tick), 1)].join(' '),
      event: st.event,
    });
    if (st.event.slot !== undefined) usedSlots.add(st.event.slot);
    usedRegions.add(r);
  }

  // Pass 3: guarantee exactly 3 regional briefs via deterministic province surveys
  for (let r = 0; r < REGION_COUNT && regionalBriefs.length < 3; r++) {
    const candidateR = (r * 7 + gazetteState.editionNumber * 5) % REGION_COUNT;
    if (usedRegions.has(candidateR)) continue;
    usedRegions.add(candidateR);
    regionalBriefs.push(
      buildSyntheticBrief(
        candidateR,
        stateView,
        worldSeed,
        regionalBriefs.length,
        editionSeed,
        gazetteState.cooldowns
      )
    );
  }

  const relicsAndLandmarks = collectRelicsAndLandmarks(
    gazetteState,
    stateView,
    eventPool,
    windowEvents,
    nameLedger
  );
  const rulerChronicle = buildRulerChronicle(
    stateView,
    windowEvents,
    allPoolEvents,
    worldSeed,
    clockMapper,
    nameLedger
  );
  const worldLandmarks = collectWorldLandmarks(stateView, worldSeed);
  const ongoingStorylines = detectOngoingStorylines(stateView, worldSeed, worldLandmarks);
  const followedSpotlight = buildFollowedSpotlight(
    followTarget,
    stateView,
    allPoolEvents,
    worldSeed,
    clockMapper,
    rulerChronicle.monarchsByFaction
  );
  const powerRankings = buildPowerRankings(stateView, rulerChronicle.monarchsByFaction);
  const mapDiffSummary = summarizeMapDiff(mapDiff, stateView, worldSeed, at(sinceTick));
  const leadTimeLabel = leadStoryObj
    ? clockMapper.formatTickTime(leadStoryObj.event.tick)
    : clockMapper.formatTickTime(tick);

  const usedTemplates = gazetteState.cooldowns._lastUsed
    ? gazetteState.cooldowns._lastUsed.slice()
    : [];

  return {
    editionNumber: gazetteState.editionNumber,
    dayNumber,
    tick,
    eraName,
    seasonName,
    headline,
    subhead,
    leadStory,
    leadTimeLabel,
    leadChain: buildLeadChain(leadStoryObj, stateView, worldSeed, nameLedger, clockMapper),
    newsFromAbroad,
    // Why cards (tasks.md 2.6): the lead and each brief explained from the mechanics probe.
    whyCards: [leadStoryObj?.event, ...regionalBriefs.map((b) => b.event)]
      .filter(Boolean)
      .map((ev) => explainEvent(ev, { probe: options.probe ?? null, stateView, ledger: nameLedger, worldSeed }))
      .filter(Boolean)
      .map((c) => ({ ...c, timeLabel: clockMapper.formatTickTime(c.tick) })),
    // Odds and stakes, Questions to Watch (tasks.md 2.7): needs the balance config.
    odds: options.config ? computeOdds(stateView, options.config, options.probe ?? null, { worldSeed }) : null,
    clockSummary: {
      sessionCount: clockMapper.sessionCount,
      hasWallClock: clockMapper.hasWallClock,
      datelineTime: clockMapper.formatTickTime(tick),
    },
    regionalBriefs,
    mapDiffSummary,
    relicsAndLandmarks,
    worldLandmarks,
    ongoingStorylines,
    obituaries: rulerChronicle.obituaries,
    followedSpotlight,
    powerRankings,
    usedTemplates,
  };
}

/**
 * Format a Morning Gazette object as readable broadsheet text.
 * @param {ReturnType<typeof compileMorningGazette>} gazette
 * @returns {string}
 */
export function formatGazetteText(gazette) {
  const lines = [
    `=== THE MORNING GAZETTE — EDITION #${gazette.editionNumber} (DAY ${gazette.dayNumber}, TICK ${gazette.tick}) ===`,
    `${gazette.eraName} | ${gazette.seasonName} | ${gazette.clockSummary?.datelineTime ?? `Day ${gazette.dayNumber}`}`,
    '',
    gazette.headline,
    `${gazette.subhead}${gazette.leadTimeLabel ? ` [${gazette.leadTimeLabel}]` : ''}`,
    '',
    gazette.leadStory,
  ];

  if (gazette.leadChain?.length > 1) {
    lines.push('', '--- HOW IT CAME TO THIS ---');
    for (const c of gazette.leadChain) {
      const who = `${c.actorA}${c.actorB ? ` vs ${c.actorB}` : ''}${c.regionName ? ` at ${c.regionName}` : ''}`;
      lines.push(`  [${c.timeLabel}] ${c.typeName}: ${who} (${c.causeName})`);
    }
  }

  if (gazette.followedSpotlight) {
    lines.push('', `--- FOLLOWED REALM: ${gazette.followedSpotlight.name} ---`);
    lines.push(gazette.followedSpotlight.summaryLine);
    for (let i = 0; i < (gazette.followedSpotlight.deeds?.length ?? 0); i++) {
      lines.push(`  * ${gazette.followedSpotlight.deeds[i]}`);
    }
  }

  if (gazette.ongoingStorylines?.length > 0) {
    lines.push('', '--- CONTINUING STORYLINES ---');
    for (let i = 0; i < gazette.ongoingStorylines.length; i++) {
      lines.push(`- ${gazette.ongoingStorylines[i].text}`);
    }
  }

  if (gazette.whyCards?.length > 0) {
    lines.push('', '--- WHY IT HAPPENED ---');
    for (const c of gazette.whyCards) {
      lines.push(`* ${c.title} [${c.timeLabel}]`);
      for (const l of c.lines) lines.push(`    ${l}`);
    }
  }

  if (gazette.newsFromAbroad?.islands?.length > 0) {
    lines.push('', '--- NEWS FROM ABROAD ---');
    for (const isl of gazette.newsFromAbroad.islands) lines.push(`* ${isl.summary}`);
    for (const it of gazette.newsFromAbroad.items.slice(-8)) lines.push(`  [${it.timeLabel}] ${it.text}`);
  }

  lines.push(
    '',
    '--- REGIONAL BRIEFS ---',
    ...gazette.regionalBriefs.map(
      (b, i) => `${i + 1}. ${b.timeLabel ? `[${b.timeLabel}] ` : ''}${b.text}`
    ),
    '',
    '--- 24H MAP DIFF ---',
    gazette.mapDiffSummary.summaryLine,
    '',
    '--- POWER RANKINGS ---',
    ...gazette.powerRankings
      .slice(0, 6)
      .map(
        (p, i) =>
          `${i + 1}. ${p.name} ("${p.motto ?? ''}") — ${p.monarchFull ?? ''}: ${p.regions} prov, ${p.renown} renown, ${p.treasury}g, tech ${p.techLevel}${p.isHegemon ? ' [HEGEMON]' : ''}`
      )
  );

  if (gazette.obituaries?.length > 0) {
    lines.push('', '--- RULER OBITUARIES ---');
    for (let i = 0; i < gazette.obituaries.length; i++) {
      lines.push(`- ${gazette.obituaries[i].text}`);
    }
  }

  if (gazette.worldLandmarks?.length > 0) {
    lines.push('', '--- WORLD LANDMARKS ---');
    for (let i = 0; i < gazette.worldLandmarks.length; i++) {
      const lm = gazette.worldLandmarks[i];
      lines.push(
        `- ${lm.landmarkName} (${lm.kindName} in ${lm.regionName}) — held by ${lm.ownerName} (${lm.streakHr}h)`
      );
    }
  }

  if (gazette.relicsAndLandmarks.length > 0) {
    lines.push('', '--- RELICS & CHRONICLES ---');
    for (let i = 0; i < Math.min(5, gazette.relicsAndLandmarks.length); i++) {
      const r = gazette.relicsAndLandmarks[i];
      lines.push(`- ${r.name} (${r.kind}, ${r.regionName}, Day ${r.day})`);
    }
  }

  if (gazette.odds?.questions?.length > 0) {
    lines.push('', '--- QUESTIONS TO WATCH ---');
    for (const q of gazette.odds.questions) lines.push(`? ${q}`);
  }

  return lines.join('\n');
}
