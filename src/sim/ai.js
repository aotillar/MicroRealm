import {
  REGION_COUNT,
  FACTION_COUNT,
  REGION_UNOWNED,
  FACTION_NONE,
  CauseTag,
  EventType,
  LandmarkKind,
  MacroAction,
  RegionBiomeFlags,
  FactionAliveFlags,
  DiplomacyTruceFlags,
  TraitIndex,
  GlobalSeason,
} from './constants.js';
import {
  clampInt,
  clampI16,
  satAddU8,
  satSubU8,
  satAddU16,
  satSubU16,
  satAddI8,
  satAddI16,
} from './math.js';

// Fortify builds walls this high and no higher (tasks.md 1.14; ai.cpp mirrors it).
export const FORTIFY_WALL_CAP = 120;
import { sampleSoftmax } from './softmax.js';
import { emitMilestoneEvent } from './events.js';

/**
 * Execute Tick-4 Fuzzy Utility AI Decision Pulse for a single alive faction.
 * Uses preallocated scratch arrays on `engine` — zero heap allocations.
 */

export function runFactionDecisionPulse(engine, factionId) {
  const state = engine.state;
  const prng = engine.prng;
  const cfg = engine.config;
  const anti = cfg.anti_stagnation;
  const aiCfg = cfg.ai;

  const scores = engine._aiScores;
  const causes = engine._aiCauses;
  const peerBorder = engine._aiPeerBorder;
  const peerTargetRegion = engine._aiPeerTargetRegion;

  peerBorder.fill(0);
  peerTargetRegion.fill(REGION_UNOWNED);

  const treasury = state.getFactionTreasury(factionId);
  const manpower = state.getFactionManpower(factionId);
  const numRegions = state.getFactionNumRegions(factionId);
  const decadence = state.getFactionDecadence(factionId);
  const warExhaustion = state.getFactionWarExhaustion(factionId);
  const legitimacy = state.getFactionLegitimacy(factionId);
  const peaceTicks = state.getFactionPeaceTicks(factionId);
  const warTicks = state.getFactionWarTicks(factionId);
  const techLevel = state.getFactionTechLevel(factionId);
  const capRegion = state.getFactionCapitalRegion(factionId);
  const aliveFlags = state.getFactionAliveFlags(factionId);

  const boldness = state.getFactionTrait(factionId, TraitIndex.BOLDNESS);
  const greed = state.getFactionTrait(factionId, TraitIndex.GREED);
  const honor = state.getFactionTrait(factionId, TraitIndex.HONOR);
  const zeal = state.getFactionTrait(factionId, TraitIndex.ZEAL);
  const paranoia = state.getFactionTrait(factionId, TraitIndex.PARANOIA);
  const curiosity = state.getFactionTrait(factionId, TraitIndex.CURIOSITY);
  const rationality = state.getFactionTrait(factionId, TraitIndex.RATIONALITY);
  const mercy = state.getFactionTrait(factionId, TraitIndex.MERCY);

  const govCap = anti.governing_cap_base + clampInt((rationality + 80) >> 5, 0, 5);

  // Scan owned regions to gather border intelligence, unrest, forts, coastal/portal counts, and expansion slots.
  let expandRegion = REGION_UNOWNED;
  let expandScore = -1;
  let lowestFortRegion = REGION_UNOWNED;
  let lowestFortVal = 256;
  let totalUnrest = 0;
  let numCoastal = 0;
  let hasPortal = false;
  let avgBorderFort = 0;
  let borderOwnedCount = 0;

  for (let r = 0; r < REGION_COUNT; r++) {
    if (state.getRegionOwnerId(r) !== factionId) continue;

    totalUnrest += state.getRegionUnrest(r);
    const bf = state.getRegionBiomeFlags(r);
    if ((bf & RegionBiomeFlags.COAST) !== 0) numCoastal++;
    if ((bf & RegionBiomeFlags.PORTAL) !== 0) hasPortal = true;

    const fort = state.getRegionFortification(r);
    if (fort < lowestFortVal) {
      lowestFortVal = fort;
      lowestFortRegion = r;
    }

    let isBorderOwned = false;
    let lo = state.getRegionAdjMaskLo(r) >>> 0;
    while (lo !== 0) {
      const n = 31 - Math.clz32((lo & -lo) >>> 0);
      lo = (lo & (lo - 1)) >>> 0;
      const nOwner = state.getRegionOwnerId(n);
      if (nOwner === REGION_UNOWNED) {
        if (state.getRegionClimateMod(n) === 0) {
          const pScore = state.getRegionProsperity(n) + (state.getRegionPopulation(n) >> 1);
          if (pScore > expandScore) {
            expandScore = pScore;
            expandRegion = n;
          }
        }
      } else if (nOwner !== factionId && nOwner < FACTION_COUNT) {
        isBorderOwned = true;
        peerBorder[nOwner] = 1;
        if (peerTargetRegion[nOwner] === REGION_UNOWNED) {
          peerTargetRegion[nOwner] = n;
        }
      }
    }
    let hi = state.getRegionAdjMaskHi(r) >>> 0;
    while (hi !== 0) {
      const n = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
      hi = (hi & (hi - 1)) >>> 0;
      const nOwner = state.getRegionOwnerId(n);
      if (nOwner === REGION_UNOWNED) {
        if (state.getRegionClimateMod(n) === 0) {
          const pScore = state.getRegionProsperity(n) + (state.getRegionPopulation(n) >> 1);
          if (pScore > expandScore) {
            expandScore = pScore;
            expandRegion = n;
          }
        }
      } else if (nOwner !== factionId && nOwner < FACTION_COUNT) {
        isBorderOwned = true;
        peerBorder[nOwner] = 1;
        if (peerTargetRegion[nOwner] === REGION_UNOWNED) {
          peerTargetRegion[nOwner] = n;
        }
      }
    }

    if (isBorderOwned) {
      borderOwnedCount++;
      avgBorderFort += fort;
    }
  }

  if (borderOwnedCount > 0) {
    avgBorderFort = (avgBorderFort / borderOwnedCount) | 0;
  } else {
    avgBorderFort = 40;
  }
  const avgUnrest = numRegions > 0 ? ((totalUnrest / numRegions) | 0) : 0;

  // Evaluate peer factions for war, diplomacy, and espionage targets.
  let concurrentWars = 0;
  let hasBorderPeer = false;
  let hasAnyPeer = false;
  let hasHegemonNeighbor = false;
  let hasStrongHostileNeighbor = false;

  let bestWarTarget = FACTION_NONE;
  let bestWarTargetScore = -99999;
  let bestWarCause = CauseTag.BORDER_FEAR;

  let bestDiploTarget = FACTION_NONE;
  let bestDiploScore = -99999;

  let bestSpyTarget = FACTION_NONE;
  let bestSpyScore = -99999;

  let maxTargetGrudge = 0;
  let maxTargetAe = 0;

  for (let p = 0; p < FACTION_COUNT; p++) {
    if (p === factionId) continue;
    const pFlags = state.getFactionAliveFlags(p);
    if ((pFlags & FactionAliveFlags.ALIVE) === 0) continue;

    hasAnyPeer = true;
    const tf = state.getDiplomacyTruceFlags(factionId, p);
    const atWar = (tf & DiplomacyTruceFlags.AT_WAR) !== 0;
    const allied = (tf & DiplomacyTruceFlags.ALLIED) !== 0;
    const truce = tf & DiplomacyTruceFlags.TRUCE_MASK;
    const opinion = state.getDiplomacyOpinion(factionId, p);
    const grudge = state.getDiplomacyGrudge(factionId, p);
    const ae = state.getDiplomacyAeThreat(factionId, p);
    const isNeighbor = peerBorder[p] !== 0;
    const pIsHegemon = (pFlags & FactionAliveFlags.HEGEMON) !== 0;
    const pRegs = state.getFactionNumRegions(p);

    if (atWar) {
      concurrentWars++;
    }

    if (isNeighbor) {
      hasBorderPeer = true;
      if (pIsHegemon) hasHegemonNeighbor = true;
      if (opinion < -20 && pRegs >= numRegions) hasStrongHostileNeighbor = true;
      if (grudge > maxTargetGrudge) maxTargetGrudge = grudge;
      if (ae > maxTargetAe) maxTargetAe = ae;

      // Evaluate War Target
      if (atWar || (truce === 0 && !allied)) {
        let wScore = (grudge >> 1) + (ae >> 1) - opinion;
        let wCause = CauseTag.BORDER_FEAR;
        if (grudge > 20 && (grudge >> 1) >= (ae >> 1)) wCause = CauseTag.GRUDGE;
        if (pIsHegemon) {
          wScore += 75;
          wCause = CauseTag.HEGEMON_THREAT;
        }
        if (atWar) {
          wScore += 45;
          if (wCause === CauseTag.BORDER_FEAR) wCause = CauseTag.RECENT_WIN_BIAS;
        }
        if (pRegs <= numRegions) wScore += 20;
        for (let l = 0; l < 4; l++) {
          const lmReg = state.getLandmarkRegion(l);
          if (state.getLandmarkKind(l) !== 0 && lmReg < REGION_COUNT && state.getRegionOwnerId(lmReg) === p) {
            wScore += 25;
            break;
          }
        }
        if (wScore > bestWarTargetScore) {
          bestWarTargetScore = wScore;
          bestWarTarget = p;
          bestWarCause = wCause;
        }
      }

      // Evaluate Spy Target
      if (!allied) {
        const sScore = (pIsHegemon ? 60 : 0) + grudge - opinion + (state.getFactionTechLevel(p) > techLevel ? 25 : 0);
        if (sScore > bestSpyScore) {
          bestSpyScore = sScore;
          bestSpyTarget = p;
        }
      }
    }

    // Evaluate Diplo Target (prefer peaceful neighbors or tech leaders)
    if (!atWar) {
      const dScore = opinion + (isNeighbor ? 25 : 0) + (state.getFactionTechLevel(p) > techLevel ? 20 : 0) - grudge;
      if (dScore > bestDiploScore) {
        bestDiploScore = dScore;
        bestDiploTarget = p;
      }
    }
  }

  // --- Score 6 Macro Actions + 4-bit Causal Bookkeeping (argmax consideration) ---
  // 0: WAR_RAID
  {
    let bestTerm = -999;
    let bestCause = bestWarCause;
    let s = 0;

    const cBold = boldness >> 2;
    if (cBold > bestTerm) {
      bestTerm = cBold;
      bestCause = bestWarCause;
    }
    s += cBold;

    const cPeace =
      peaceTicks >= anti.peace_boredom_ticks
        ? 45 + clampInt((peaceTicks - anti.peace_boredom_ticks) >> 1, 0, 75)
        : 0;
    if (cPeace > bestTerm) {
      bestTerm = cPeace;
      bestCause = CauseTag.PEACE_BOREDOM;
    }
    s += cPeace;

    const cGrudge = maxTargetGrudge >> 1;
    if (cGrudge > bestTerm) {
      bestTerm = cGrudge;
      bestCause = bestWarCause;
    }
    s += cGrudge;

    const cHeg = hasHegemonNeighbor ? 75 : 0;
    if (cHeg > bestTerm) {
      bestTerm = cHeg;
      bestCause = CauseTag.HEGEMON_THREAT;
    }
    s += cHeg;

    const cGreed = greed > 0 ? (greed >> 1) : 0;
    if (cGreed > bestTerm) {
      bestTerm = cGreed;
      bestCause = CauseTag.GOLD_GREED;
    }
    s += cGreed;

    const cZeal = zeal > 20 ? (zeal >> 1) : 0;
    if (cZeal > bestTerm) {
      bestTerm = cZeal;
      bestCause = CauseTag.ZEAL_HERESY;
    }
    s += cZeal;

    const cBias = state.getFactionBanditBias(factionId, MacroAction.WAR_RAID) >> 4;
    if (cBias >= 12 && cBias > bestTerm) {
      bestTerm = cBias;
      bestCause = CauseTag.RECENT_WIN_BIAS;
    }
    s += cBias;

    s -= warExhaustion >> 1;
    if (warTicks > anti.war_boredom_ticks) s -= 45;
    if ((aliveFlags & FactionAliveFlags.HEROIC_AGE) !== 0) s += 30;
    if ((aliveFlags & FactionAliveFlags.DARK_AGE) !== 0) s -= 25;
    s -= state.getFactionActionCd(factionId, MacroAction.WAR_RAID) * 18;
    if (concurrentWars >= 1) s -= 45;
    if (concurrentWars === 0) {
      s -= state.getFactionActionCd(factionId, 7) * 8;
    }

    scores[MacroAction.WAR_RAID] = s;
    causes[MacroAction.WAR_RAID] = bestCause;
  }

  // 1: FORTIFY_ISOLATE
  {
    let bestTerm = -999;
    let bestCause = CauseTag.BORDER_FEAR;
    let s = 18;

    const cPara = (paranoia >> 1) + (hasStrongHostileNeighbor ? 45 : 0) + (avgBorderFort < 40 ? 25 : 0);
    if (cPara > bestTerm) {
      bestTerm = cPara;
      bestCause = CauseTag.BORDER_FEAR;
    }
    s += cPara;

    // A tired realm leans toward its walls, but not so hard it stops fighting at all (1.12).
    const cWe = warExhaustion >> 2;
    if (cWe > bestTerm) {
      bestTerm = cWe;
      bestCause = CauseTag.WAR_EXHAUSTION;
    }
    s += cWe;

    const cHeg = hasHegemonNeighbor ? 40 : 0;
    if (cHeg > bestTerm) {
      bestTerm = cHeg;
      bestCause = CauseTag.HEGEMON_THREAT;
    }
    s += cHeg;

    const cBias = state.getFactionBanditBias(factionId, MacroAction.FORTIFY_ISOLATE) >> 4;
    if (cBias >= 18 && cBias > bestTerm) {
      bestTerm = cBias;
      bestCause = CauseTag.RECENT_WIN_BIAS;
    }
    s += cBias;
    s -= state.getFactionActionCd(factionId, MacroAction.FORTIFY_ISOLATE) * 18;

    scores[MacroAction.FORTIFY_ISOLATE] = s;
    causes[MacroAction.FORTIFY_ISOLATE] = bestCause;
  }

  // 2: TRADE_DIPLO
  {
    let bestTerm = -999;
    let bestCause = CauseTag.GOLD_GREED;
    let s = 40;

    const cGreed = (greed >> 1) + (treasury < 300 ? 45 : 15);
    if (cGreed > bestTerm) {
      bestTerm = cGreed;
      bestCause = CauseTag.GOLD_GREED;
    }
    s += cGreed;

    const cForeign = (curiosity >> 1) + (hasPortal ? 35 : numCoastal * 6);
    if (cForeign > bestTerm) {
      bestTerm = cForeign;
      bestCause = CauseTag.FOREIGN_CONTACT;
    }
    s += cForeign;

    const cWe = (warExhaustion >> 1) + (mercy > 0 ? (mercy >> 2) : 0);
    if (cWe > bestTerm) {
      bestTerm = cWe;
      bestCause = CauseTag.WAR_EXHAUSTION;
    }
    s += cWe;

    const cBias = state.getFactionBanditBias(factionId, MacroAction.TRADE_DIPLO) >> 4;
    if (cBias >= 18 && cBias > bestTerm) {
      bestTerm = cBias;
      bestCause = CauseTag.RECENT_WIN_BIAS;
    }
    s += cBias;
    s -= state.getFactionActionCd(factionId, MacroAction.TRADE_DIPLO) * 18;

    scores[MacroAction.TRADE_DIPLO] = s;
    causes[MacroAction.TRADE_DIPLO] = bestCause;
  }

  // 3: EXPAND_SETTLE
  {
    let bestTerm = -999;
    let bestCause = CauseTag.GOLD_GREED;
    let s = 35;

    const cExp = expandRegion !== REGION_UNOWNED ? (numRegions < govCap ? 90 : 30) : 0;
    if (cExp > bestTerm) {
      bestTerm = cExp;
      bestCause = CauseTag.GOLD_GREED;
    }
    s += cExp;

    const cSeason = state.getGlobalSeason() === GlobalSeason.PLENTY ? 25 : 0;
    if (cSeason > bestTerm) {
      bestTerm = cSeason;
      bestCause = CauseTag.FAMINE_DESPERATION;
    }
    s += cSeason;

    const cCur = curiosity >> 1;
    if (cCur > bestTerm) {
      bestTerm = cCur;
      bestCause = CauseTag.FOREIGN_CONTACT;
    }
    s += cCur;

    const cBias = state.getFactionBanditBias(factionId, MacroAction.EXPAND_SETTLE) >> 4;
    if (cBias >= 18 && cBias > bestTerm) {
      bestTerm = cBias;
      bestCause = CauseTag.RECENT_WIN_BIAS;
    }
    s += cBias;
    if (numRegions >= govCap + 3) s -= 40;
    s -= state.getFactionActionCd(factionId, MacroAction.EXPAND_SETTLE) * 18;

    scores[MacroAction.EXPAND_SETTLE] = s;
    causes[MacroAction.EXPAND_SETTLE] = bestCause;
  }

  // 4: SUBVERT_SPY
  {
    let bestTerm = -999;
    let bestCause = CauseTag.BORDER_FEAR;
    let s = 25;

    const cPara = (paranoia >> 1) + ((80 - honor) >> 2);
    if (cPara > bestTerm) {
      bestTerm = cPara;
      bestCause = CauseTag.BORDER_FEAR;
    }
    s += cPara;

    const cHeg = hasHegemonNeighbor ? 55 : 0;
    if (cHeg > bestTerm) {
      bestTerm = cHeg;
      bestCause = CauseTag.HEGEMON_THREAT;
    }
    s += cHeg;

    const cGrudge = maxTargetGrudge >> 2;
    if (cGrudge > bestTerm) {
      bestTerm = cGrudge;
      bestCause = CauseTag.GRUDGE;
    }
    s += cGrudge;

    const cBias = state.getFactionBanditBias(factionId, MacroAction.SUBVERT_SPY) >> 4;
    if (cBias >= 18 && cBias > bestTerm) {
      bestTerm = cBias;
      bestCause = CauseTag.RECENT_WIN_BIAS;
    }
    s += cBias;
    s -= state.getFactionActionCd(factionId, MacroAction.SUBVERT_SPY) * 18;

    scores[MacroAction.SUBVERT_SPY] = s;
    causes[MacroAction.SUBVERT_SPY] = bestCause;
  }

  // 5: FESTIVAL_REFORM
  {
    let bestTerm = -999;
    let bestCause = CauseTag.DECADENCE_ROT;
    let s = 25;

    const cDec = (decadence >> 1) + avgUnrest;
    if (cDec > bestTerm) {
      bestTerm = cDec;
      bestCause = CauseTag.DECADENCE_ROT;
    }
    s += cDec;

    const cLegit = legitimacy < 180 ? ((180 - legitimacy) >> 1) : 0;
    if (cLegit > bestTerm) {
      bestTerm = cLegit;
      bestCause = CauseTag.SUCCESSION_CRISIS;
    }
    s += cLegit;

    const cZeal = zeal > 0 ? (zeal >> 1) : 0;
    if (cZeal > bestTerm) {
      bestTerm = cZeal;
      bestCause = CauseTag.ZEAL_HERESY;
    }
    s += cZeal;

    const cBias = state.getFactionBanditBias(factionId, MacroAction.FESTIVAL_REFORM) >> 4;
    if (cBias >= 18 && cBias > bestTerm) {
      bestTerm = cBias;
      bestCause = CauseTag.RECENT_WIN_BIAS;
    }
    s += cBias;
    s -= state.getFactionActionCd(factionId, MacroAction.FESTIVAL_REFORM) * 18;

    scores[MacroAction.FESTIVAL_REFORM] = s;
    causes[MacroAction.FESTIVAL_REFORM] = bestCause;
  }

  // --- Binary Veto Mask ---
  let vetoMask = 0;
  const targetAtWar =
    bestWarTarget !== FACTION_NONE &&
    (state.getDiplomacyTruceFlags(factionId, bestWarTarget) & DiplomacyTruceFlags.AT_WAR) !== 0;
  if (
    !hasBorderPeer ||
    bestWarTarget === FACTION_NONE ||
    manpower < 140 ||
    (!targetAtWar && (concurrentWars >= 2 || state.getFactionActionCd(factionId, 7) > 0))
  ) {
    vetoMask |= 1 << MacroAction.WAR_RAID;
  }
  if (treasury < 45 || lowestFortRegion === REGION_UNOWNED) {
    vetoMask |= 1 << MacroAction.FORTIFY_ISOLATE;
  }
  if (!hasAnyPeer || bestDiploTarget === FACTION_NONE) {
    vetoMask |= 1 << MacroAction.TRADE_DIPLO;
  }
  if (expandRegion === REGION_UNOWNED || treasury < 55 || manpower < 100) {
    vetoMask |= 1 << MacroAction.EXPAND_SETTLE;
  }
  if (treasury < 50 || !hasBorderPeer || bestSpyTarget === FACTION_NONE) {
    vetoMask |= 1 << MacroAction.SUBVERT_SPY;
  }
  if (treasury < 60) {
    vetoMask |= 1 << MacroAction.FESTIVAL_REFORM;
  }

  if (vetoMask === 0b111111) {
    // Fallback if completely isolated/broke
    vetoMask &= ~(1 << MacroAction.TRADE_DIPLO);
  }

  // --- Temperature Modulation & Boltzmann Sampling ---
  const stress = (warExhaustion >> 4) + (avgUnrest >> 5);
  const temp = clampInt(
    aiCfg.softmax_temp_base - (rationality >> 4) + (stress >> 1),
    aiCfg.softmax_temp_min,
    aiCfg.softmax_temp_max
  );

  const arm = sampleSoftmax(scores, vetoMask, temp, prng);
  if (engine.probe !== null) {
    // Mechanics probe (tasks.md 2.5): watch only; copies, never writes.
    engine.probe.onDecision({
      tick: state.getTick(), faction: factionId, scores: Array.from(scores), causes: Array.from(causes),
      vetoMask, temp, arm, treasury, manpower, numRegions, warExhaustion, peaceTicks, warTicks,
      concurrentWars, boldness, greed, paranoia,
    });
  }
  if (arm < 0) {
    return;
  }

  const chosenCause = causes[arm];
  state.setFactionActionCd(factionId, arm, aiCfg.action_cooldown_base);

  // --- Execute Chosen Action & Compute Integer Payoff ---
  let reward = 0;

  if (arm === MacroAction.WAR_RAID) {
    const target = bestWarTarget;
    const tfA = state.getDiplomacyTruceFlags(factionId, target);
    const tfB = state.getDiplomacyTruceFlags(target, factionId);
    const alreadyWar = (tfA & DiplomacyTruceFlags.AT_WAR) !== 0;

    if (!alreadyWar) {
      state.setDiplomacyTruceFlags(factionId, target, (tfA & ~(DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.TRUCE_MASK)) | DiplomacyTruceFlags.AT_WAR);
      state.setDiplomacyTruceFlags(target, factionId, (tfB & ~(DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.TRUCE_MASK)) | DiplomacyTruceFlags.AT_WAR);
      state.setFactionPeaceTicks(factionId, 0);
      state.setFactionPeaceTicks(target, 0);
      state.setFactionActionCd(factionId, 7, 36);
      state.setDiplomacyOpinion(factionId, target, satAddI8(state.getDiplomacyOpinion(factionId, target), -35));
      state.setDiplomacyOpinion(target, factionId, satAddI8(state.getDiplomacyOpinion(target, factionId), -45));
      state.setDiplomacyGrudge(target, factionId, satAddU8(state.getDiplomacyGrudge(target, factionId), 20));

      for (let p = 0; p < FACTION_COUNT; p++) {
        if (p !== factionId && (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) !== 0) {
          const aeGain = peerBorder[p] !== 0 ? 7 : 3;
          state.setDiplomacyAeThreat(p, factionId, satAddU8(state.getDiplomacyAeThreat(p, factionId), aeGain));
        }
      }

      const targetReg = peerTargetRegion[target] !== REGION_UNOWNED ? peerTargetRegion[target] : state.getFactionCapitalRegion(target);
      emitMilestoneEvent(
        state,
        engine.events,
        engine._lastFactionEvent,
        EventType.WAR_DECLARED,
        8,
        chosenCause,
        factionId,
        target,
        targetReg,
        manpower,
        state.getFactionManpower(target)
      );

      // Defensive Alliance Call-to-Arms: up to 2 bordering allies of target join against aggressor
      let alliesJoined = 0;
      for (let p = 0; p < FACTION_COUNT && alliesJoined < 2; p++) {
        if (p === factionId || p === target) continue;
        if ((state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) === 0) continue;
        if (peerBorder[p] === 0) continue;
        const tAlly = state.getDiplomacyTruceFlags(target, p);
        if ((tAlly & DiplomacyTruceFlags.ALLIED) === 0) continue;
        const pVsAtk = state.getDiplomacyTruceFlags(p, factionId);
        if ((pVsAtk & (DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.AT_WAR)) !== 0) continue;
        if (state.getFactionWarExhaustion(p) >= 90 || state.getFactionManpower(p) < 180) continue;

        const atkVsP = state.getDiplomacyTruceFlags(factionId, p);
        state.setDiplomacyTruceFlags(
          p,
          factionId,
          (pVsAtk & ~(DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.TRUCE_MASK)) | DiplomacyTruceFlags.AT_WAR
        );
        state.setDiplomacyTruceFlags(
          factionId,
          p,
          (atkVsP & ~(DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.TRUCE_MASK)) | DiplomacyTruceFlags.AT_WAR
        );
        state.setFactionPeaceTicks(p, 0);
        state.setDiplomacyOpinion(p, factionId, satAddI8(state.getDiplomacyOpinion(p, factionId), -25));
        const allyCause = state.getDiplomacyGrudge(p, factionId) > 20 ? CauseTag.GRUDGE : CauseTag.BORDER_FEAR;
        emitMilestoneEvent(
          state,
          engine.events,
          engine._lastFactionEvent,
          EventType.WAR_DECLARED,
          8,
          allyCause,
          p,
          factionId,
          state.getFactionCapitalRegion(factionId),
          state.getFactionManpower(p),
          manpower
        );
        alliesJoined++;
      }

      reward = 55;
    } else {
      // Tactical border raid on active enemy
      const raidCost = 35;
      state.setFactionManpower(factionId, satSubU16(manpower, raidCost));
      const tReg = peerTargetRegion[target];
      if (tReg !== REGION_UNOWNED) {
        const loot = clampInt(state.getRegionProsperity(tReg) >> 5, 10, 45);
        state.setFactionTreasury(factionId, satAddU16(treasury, loot));
        state.setRegionGarrison(tReg, satSubU8(state.getRegionGarrison(tReg), 4));
        reward = 45 + (loot >> 1);
      } else {
        reward = 20;
      }
    }
  } else if (arm === MacroAction.FORTIFY_ISOLATE) {
    state.setFactionTreasury(factionId, satSubU16(treasury, 30));
    // Walls are built up to FORTIFY_WALL_CAP, not to 255 (tasks.md 1.14): before, every
    // province ended walled to the top by day 3 and the map froze.
    const fort = state.getRegionFortification(lowestFortRegion);
    if (fort < FORTIFY_WALL_CAP) {
      state.setRegionFortification(lowestFortRegion, fort + 8 > FORTIFY_WALL_CAP ? FORTIFY_WALL_CAP : fort + 8);
    }
    state.setRegionGarrison(lowestFortRegion, satAddU8(state.getRegionGarrison(lowestFortRegion), 10));
    // Rest only recovers exhaustion in peace (tasks.md 1.12): at war it keeps building, so long wars wear a realm down.
    if (warTicks === 0) state.setFactionWarExhaustion(factionId, satSubU8(warExhaustion, 5));
    reward = 40;
  } else if (arm === MacroAction.TRADE_DIPLO) {
    const tradeGain = 35 + numCoastal * 7 + (hasPortal ? 15 : 0);
    state.setFactionTreasury(factionId, satAddU16(treasury, tradeGain));
    const peer = bestDiploTarget;
    if (peer !== FACTION_NONE) {
      const nextOp = satAddI8(state.getDiplomacyOpinion(factionId, peer), 8);
      state.setDiplomacyOpinion(factionId, peer, nextOp);
      state.setDiplomacyOpinion(peer, factionId, satAddI8(state.getDiplomacyOpinion(peer, factionId), 6));
      state.setDiplomacyGrudge(factionId, peer, satSubU8(state.getDiplomacyGrudge(factionId, peer), 5));

      const tfA = state.getDiplomacyTruceFlags(factionId, peer);
      if (nextOp >= 55 && (tfA & (DiplomacyTruceFlags.AT_WAR | DiplomacyTruceFlags.ALLIED)) === 0) {
        const tfB = state.getDiplomacyTruceFlags(peer, factionId);
        state.setDiplomacyTruceFlags(factionId, peer, tfA | DiplomacyTruceFlags.ALLIED);
        state.setDiplomacyTruceFlags(peer, factionId, tfB | DiplomacyTruceFlags.ALLIED);
      }

      const peerTech = state.getFactionTechLevel(peer);
      if (peerTech > techLevel + 2 && prng.nextBounded(4) === 0) {
        const nextTech = satAddU8(techLevel, 1);
        state.setFactionTechLevel(factionId, nextTech);
        if (peerTech - techLevel >= 4) {
          emitMilestoneEvent(
            state,
            engine.events,
            engine._lastFactionEvent,
            EventType.TECH_REVERSE_ENGINEERED,
            7,
            chosenCause,
            factionId,
            peer,
            capRegion,
            nextTech,
            peerTech
          );
        }
      }
    }
    reward = 50;
  } else if (arm === MacroAction.EXPAND_SETTLE) {
    state.setFactionTreasury(factionId, satSubU16(treasury, 40));
    state.setFactionManpower(factionId, satSubU16(manpower, 80));
    state.setRegionOwnerId(expandRegion, factionId);
    if (state.getRegionCoreOwnerId(expandRegion) === REGION_UNOWNED) {
      state.setRegionCoreOwnerId(expandRegion, factionId);
    }
    state.setRegionGarrison(expandRegion, 25);
    state.setRegionSeparatism(expandRegion, 15);
    state.setRegionUnrest(expandRegion, 5);
    for (let axis = 0; axis < 4; axis++) {
      state.setRegionCulture(expandRegion, axis, state.getFactionCulture(factionId, axis));
    }
    state.setFactionNumRegions(factionId, satAddU8(numRegions, 1));
    state.setFactionEraScore(factionId, satAddI16(state.getFactionEraScore(factionId), 6));
    reward = 75;
  } else if (arm === MacroAction.SUBVERT_SPY) {
    state.setFactionTreasury(factionId, satSubU16(treasury, 35));
    const target = bestSpyTarget;
    const tReg = peerTargetRegion[target];
    if (tReg !== REGION_UNOWNED) {
      state.setRegionUnrest(tReg, satAddU8(state.getRegionUnrest(tReg), 18));
      state.setRegionGarrison(tReg, satSubU8(state.getRegionGarrison(tReg), 10));
      state.setFactionLegitimacy(target, satSubU8(state.getFactionLegitimacy(target), 4));
      state.setDiplomacyOpinion(target, factionId, satAddI8(state.getDiplomacyOpinion(target, factionId), -10));

      const targetTech = state.getFactionTechLevel(target);
      if (targetTech > techLevel + 2 && prng.nextBounded(4) === 0) {
        const nextTech = satAddU8(techLevel, 1);
        state.setFactionTechLevel(factionId, nextTech);
        emitMilestoneEvent(
          state,
          engine.events,
          engine._lastFactionEvent,
          EventType.TECH_REVERSE_ENGINEERED,
          7,
          chosenCause,
          factionId,
          target,
          tReg,
          nextTech,
          targetTech
        );
      }
      reward = 45;
    } else {
      reward = -10;
    }
  } else {
    // MacroAction.FESTIVAL_REFORM
    state.setFactionTreasury(factionId, satSubU16(treasury, 45));
    state.setFactionDecadence(factionId, satSubU8(decadence, 8));
    state.setFactionLegitimacy(factionId, satAddU8(legitimacy, 10));
    if (warTicks === 0) state.setFactionWarExhaustion(factionId, satSubU8(warExhaustion, 8));
    const nextRenown = satAddU16(state.getFactionRenown(factionId), 10);
    state.setFactionRenown(factionId, nextRenown);
    const nextEraScore = satAddI16(state.getFactionEraScore(factionId), 8);
    state.setFactionEraScore(factionId, nextEraScore);

    for (let r = 0; r < REGION_COUNT; r++) {
      if (state.getRegionOwnerId(r) === factionId) {
        state.setRegionUnrest(r, satSubU8(state.getRegionUnrest(r), 8));
      }
    }

    if (prng.nextBounded(140) === 0) {
      const isGoldenOrHeroic =
        (aliveFlags & (FactionAliveFlags.GOLDEN_AGE | FactionAliveFlags.HEROIC_AGE)) !== 0;
      emitMilestoneEvent(
        state,
        engine.events,
        engine._lastFactionEvent,
        EventType.RELIC_FORGED,
        isGoldenOrHeroic ? 12 : 8,
        chosenCause,
        factionId,
        FACTION_NONE,
        capRegion,
        nextRenown,
        nextEraScore
      );
      engine.tryFoundLandmark(capRegion, LandmarkKind.SACRED_SANCTUARY, factionId);
      reward = 85;
    } else {
      reward = 55;
    }
  }

  // --- Q8.8 EWMA Bandit Bias Update (centered around neutral baseline 50) ---
  const alpha = aiCfg.bandit_ewma_alpha_q8;
  const centeredReward = reward - 50;
  const oldBias = state.getFactionBanditBias(factionId, arm);
  const newBias = ((oldBias * (256 - alpha) + (centeredReward << 4) * alpha) >> 8) | 0;
  state.setFactionBanditBias(factionId, arm, clampI16(newBias));
}
