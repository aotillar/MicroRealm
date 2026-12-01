import {
  REGION_COUNT,
  FACTION_COUNT,
  REGION_UNOWNED,
  FACTION_NONE,
  REGION_WORLDWIDE,
  CauseTag,
  EventType,
  LandmarkKind,
  RegionBiomeFlags,
  FactionAliveFlags,
  DiplomacyTruceFlags,
  WorldEra,
  GlobalSeason,
  BiomeType,
  ResourceType,
  TraitIndex,
} from './constants.js';
import {
  clampInt,
  clampU8,
  clampU16,
  satAddU8,
  satSubU8,
  satAddU16,
  satSubU16,
  satAddI8,
  satAddI16,
  satSubI16,
} from './math.js';
import { WorldStateView, HistEventPool } from './state.js';
import { Xoshiro128PP } from './prng.js';
import { generateWorld } from './worldgen.js';
import { emitMilestoneEvent } from './events.js';
import { runFactionDecisionPulse } from './ai.js';

// War exhaustion a realm gains for each province it loses (tasks.md 1.14; engine.cpp mirrors it).
const LOST_PROVINCE_EXHAUSTION = 16;

/**
 * Staggered integer Simulation Engine (1 / 4 / 12 / 120 tick pulses).
 * Zero floating-point math and zero heap allocations inside step().
 */
export class SimEngine {
  constructor(config, options = {}) {
    // Mechanics probe (tasks.md 2.5): an optional observer the PC sets during a replay.
    // It only watches: it never writes state or draws from the PRNG, so a world plays out
    // identically with or without it (the C++ engine has no probe and needn't).
    this.probe = options.probe ?? null;
    this.config = config;
    this.state = options.state ?? new WorldStateView();
    this.events = options.events ?? new HistEventPool();
    this.prng = new Xoshiro128PP(1);

    // Preallocated scratch buffers (zero allocations during step())
    this._aiScores = new Int32Array(6);
    this._aiCauses = new Uint8Array(6);
    this._aiPeerBorder = new Uint8Array(FACTION_COUNT);
    this._aiPeerTargetRegion = new Uint8Array(FACTION_COUNT);
    this._lastFactionEvent = new Uint16Array(FACTION_COUNT);

    this._bfsQueue = new Uint8Array(REGION_COUNT);
    this._bfsVisited = new Uint8Array(REGION_COUNT);

    this._factionRegionCounts = new Uint8Array(FACTION_COUNT);
    this._factionPopTotals = new Uint32Array(FACTION_COUNT);
    this._factionProspTotals = new Uint32Array(FACTION_COUNT);
    this._factionFortTotals = new Uint16Array(FACTION_COUNT);
    this._factionAtWar = new Uint8Array(FACTION_COUNT);
    this._factionWarCount = new Uint8Array(FACTION_COUNT);

    this._plagueDeltas = new Int16Array(REGION_COUNT);
    this._plaguePeakEmitted = new Uint8Array(REGION_COUNT);
    this._borderPairs = new Uint8Array(FACTION_COUNT * FACTION_COUNT);
    this._candidateRegions = new Uint8Array(REGION_COUNT);
    this._siegeActed = new Uint8Array(FACTION_COUNT);

    this._globalPeaceTicks = 0;
    this._archipelago = null;
  }

  attachArchipelago(node) {
    this._archipelago = node ?? null;
  }

  detachArchipelago() {
    this._archipelago = null;
  }

  init(seed, boardId = 0x54430001) {
    this.events.reset();
    this._lastFactionEvent.fill(0);
    this._plaguePeakEmitted.fill(0);
    this._globalPeaceTicks = 0;
    generateWorld(this.state, this.prng, this.config, seed, boardId);
  }

  loadState(buffer) {
    if (buffer !== this.state.buffer) {
      this.state.bytes.set(new Uint8Array(buffer));
    }
    this.syncFromState();
  }

  syncFromState() {
    this.prng.loadFromWorldState(this.state);
    this._plaguePeakEmitted.fill(0);
    for (let r = 0; r < REGION_COUNT; r++) {
      if (this.state.getRegionPlagueLoad(r) >= 75) {
        this._plaguePeakEmitted[r] = 1;
      }
    }
    let anyWar = false;
    let minPeace = 0xFFFF;
    for (let a = 0; a < FACTION_COUNT; a++) {
      if ((this.state.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) === 0) continue;
      const pt = this.state.getFactionPeaceTicks(a);
      if (pt < minPeace) minPeace = pt;
      for (let b = a + 1; b < FACTION_COUNT; b++) {
        if ((this.state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;
        if ((this.state.getDiplomacyTruceFlags(a, b) & DiplomacyTruceFlags.AT_WAR) !== 0) {
          anyWar = true;
        }
      }
    }
    this._globalPeaceTicks = anyWar ? 0 : (minPeace === 0xFFFF ? 0 : minPeace);
  }

  _recomputeRegionCounts() {
    const state = this.state;
    this._factionRegionCounts.fill(0);
    for (let r = 0; r < REGION_COUNT; r++) {
      const owner = state.getRegionOwnerId(r);
      if (owner < FACTION_COUNT) {
        this._factionRegionCounts[owner]++;
      }
    }
    let active = 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      const flags = state.getFactionAliveFlags(f);
      if ((flags & FactionAliveFlags.ALIVE) !== 0) {
        state.setFactionNumRegions(f, this._factionRegionCounts[f]);
        if (this._factionRegionCounts[f] > 0) {
          active++;
        }
      } else {
        state.setFactionNumRegions(f, 0);
      }
    }
    state.setActiveFactions(active);
    return active;
  }

  _findFreeFactionSlot() {
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((this.state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) {
        return f;
      }
    }
    return FACTION_NONE;
  }

  _clearAllDiplomacyFor(f) {
    const state = this.state;
    for (let p = 0; p < FACTION_COUNT; p++) {
      state.setDiplomacyOpinion(f, p, 0);
      state.setDiplomacyOpinion(p, f, 0);
      state.setDiplomacyGrudge(f, p, 0);
      state.setDiplomacyGrudge(p, f, 0);
      state.setDiplomacyAeThreat(f, p, 0);
      state.setDiplomacyAeThreat(p, f, 0);
      state.setDiplomacyTruceFlags(f, p, 0);
      state.setDiplomacyTruceFlags(p, f, 0);
    }
  }

  _declareWarPair(a, b) {
    const state = this.state;
    const tfA = state.getDiplomacyTruceFlags(a, b);
    const tfB = state.getDiplomacyTruceFlags(b, a);
    state.setDiplomacyTruceFlags(
      a,
      b,
      (tfA & ~(DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.TRUCE_MASK)) | DiplomacyTruceFlags.AT_WAR
    );
    state.setDiplomacyTruceFlags(
      b,
      a,
      (tfB & ~(DiplomacyTruceFlags.ALLIED | DiplomacyTruceFlags.TRUCE_MASK)) | DiplomacyTruceFlags.AT_WAR
    );
    state.setFactionPeaceTicks(a, 0);
    state.setFactionPeaceTicks(b, 0);
  }

  setExternalTempDelta(deltaC) {
    this.state.setTempDeltaC(clampInt(deltaC | 0, -40, 40));
  }

  findLandmarkAt(regionId) {
    if (regionId >= REGION_COUNT) return -1;
    const state = this.state;
    for (let slot = 0; slot < 4; slot++) {
      if (state.getLandmarkKind(slot) !== 0 && state.getLandmarkRegion(slot) === regionId) {
        return slot;
      }
    }
    return -1;
  }

  tryFoundLandmark(regionId, kind, founderId) {
    if (regionId >= REGION_COUNT || kind === LandmarkKind.NONE) return false;
    if (this.findLandmarkAt(regionId) >= 0) return false;
    const state = this.state;
    for (let slot = 0; slot < 4; slot++) {
      if (state.getLandmarkKind(slot) === 0 || state.getLandmarkRegion(slot) >= REGION_COUNT) {
        state.setLandmarkRegion(slot, regionId);
        state.setLandmarkKind(slot, kind);
        state.setLandmarkFounder(slot, founderId);
        state.setLandmarkStreak(slot, 0);
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.LANDMARK_FOUNDED,
          12,
          CauseTag.NONE,
          founderId,
          FACTION_NONE,
          regionId,
          kind,
          slot
        );
        return true;
      }
    }
    return false;
  }

  _onLandmarkTransfer(regionId, newOwner, prevOwner) {
    const slot = this.findLandmarkAt(regionId);
    if (slot < 0) return;
    const state = this.state;
    const kind = state.getLandmarkKind(slot);
    const prevStreak = state.getLandmarkStreak(slot);
    state.setLandmarkStreak(slot, 0);
    emitMilestoneEvent(
      state,
      this.events,
      this._lastFactionEvent,
      EventType.LANDMARK_CHANGED_HANDS,
      11,
      CauseTag.RECENT_WIN_BIAS,
      newOwner,
      prevOwner,
      regionId,
      kind,
      prevStreak
    );
  }

  _spawnNewFactionAt(slot, regionId, parentFaction, techBase) {
    const state = this.state;
    const prng = this.prng;
    const anti = this.config.anti_stagnation;

    this._clearAllDiplomacyFor(slot);
    state.setRegionOwnerId(regionId, slot);
    state.setRegionCoreOwnerId(regionId, slot);
    state.setRegionGarrison(regionId, satAddU8(state.getRegionGarrison(regionId), 25));
    state.setRegionFortification(regionId, satAddU8(state.getRegionFortification(regionId), 10));
    state.setRegionUnrest(regionId, 0);
    state.setRegionSeparatism(regionId, 0);
    state.setRegionClimateMod(regionId, 0);

    state.setFactionAliveFlags(slot, FactionAliveFlags.ALIVE);
    state.setFactionCapitalRegion(slot, regionId);
    state.setFactionTreasury(slot, 380);
    state.setFactionManpower(slot, 650);
    state.setFactionRenown(slot, 25);
    state.setFactionPeaceTicks(slot, 0);
    state.setFactionWarTicks(slot, 0);
    state.setFactionNameSeed(slot, prng.nextU32() & 0xFFFF);
    state.setFactionRulerNameSeed(slot, prng.nextU32() & 0xFFFF);
    state.setFactionEraScore(slot, 0);
    state.setFactionTechLevel(slot, clampU8(techBase));
    state.setFactionDecadence(slot, 0);
    state.setFactionWarExhaustion(slot, 0);
    state.setFactionLegitimacy(slot, 185);
    state.setFactionRulerAge(slot, prng.nextRange(20, 34));
    state.setFactionRulerMaxAge(slot, prng.nextRange(58, 84));
    state.setFactionHegemonLives(slot, anti.hegemon_initial_lives);
    state.setFactionColorHue(slot, prng.nextBounded(256));
    state.setFactionIdeology(slot, prng.nextBounded(8));
    state.setFactionDynastyGen(
      slot,
      parentFaction < FACTION_COUNT ? satAddU8(state.getFactionDynastyGen(parentFaction), 1) : 1
    );
    state.setFactionActiveCoalitionTarget(slot, FACTION_NONE);
    state.setFactionRecentUprisingCd(slot, anti.recent_uprising_cooldown_ticks);

    for (let t = 0; t < 8; t++) {
      state.setFactionTrait(slot, t, prng.nextRange(-80, 80));
    }
    for (let a = 0; a < 6; a++) {
      state.setFactionBanditBias(slot, a, 0);
    }
    for (let cd = 0; cd < 8; cd++) {
      state.setFactionActionCd(slot, cd, 0);
    }
    for (let axis = 0; axis < 4; axis++) {
      const cVal = state.getRegionCulture(regionId, axis);
      state.setFactionCulture(slot, axis, cVal);
    }
    for (let p = 0; p < FACTION_COUNT; p++) {
      if (p !== slot && (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) !== 0) {
        const op = prng.nextRange(-15, 15);
        state.setDiplomacyOpinion(slot, p, op);
        state.setDiplomacyOpinion(p, slot, op);
      }
    }
    this._lastFactionEvent[slot] = 0;
  }

  _relocateCapital(f) {
    const state = this.state;
    let bestR = REGION_UNOWNED;
    let bestPop = -1;
    for (let r = 0; r < REGION_COUNT; r++) {
      if (state.getRegionOwnerId(r) === f) {
        const pop = state.getRegionPopulation(r);
        if (pop > bestPop) {
          bestPop = pop;
          bestR = r;
        }
      }
    }
    state.setFactionCapitalRegion(f, bestR);
    // The court rallies at its new seat.
    if (bestR !== REGION_UNOWNED && state.getRegionGarrison(bestR) < 50) {
      state.setRegionGarrison(bestR, 50);
    }
    return bestR;
  }

  _stepEconomyAndPlague(tick) {
    const state = this.state;
    const prng = this.prng;
    const season = state.getGlobalSeason();

    this._factionRegionCounts.fill(0);
    this._factionPopTotals.fill(0);
    this._factionProspTotals.fill(0);
    this._factionFortTotals.fill(0);
    this._plagueDeltas.fill(0);

    for (let r = 0; r < REGION_COUNT; r++) {
      const owner = state.getRegionOwnerId(r);
      const bf = state.getRegionBiomeFlags(r);
      const biome = bf & RegionBiomeFlags.BIOME_MASK;
      const resType = state.getRegionResourceType(r);
      let pop = state.getRegionPopulation(r);
      let prosp = state.getRegionProsperity(r);
      let depl = state.getRegionDepletion(r);
      const plague = state.getRegionPlagueLoad(r);

      let biomeBaseCap = 3600;
      if (biome === BiomeType.PLAINS) biomeBaseCap = 5600;
      else if (biome === BiomeType.FOREST) biomeBaseCap = 4200;
      else if (biome === BiomeType.HILLS) biomeBaseCap = 3800;
      else if (biome === BiomeType.HIGHLANDS) biomeBaseCap = 3200;
      else if (biome === BiomeType.SWAMP) biomeBaseCap = 3300;
      else if (biome === BiomeType.DESERT) biomeBaseCap = 2600;
      else if (biome === BiomeType.TUNDRA) biomeBaseCap = 2400;

      if ((bf & RegionBiomeFlags.RIVER) !== 0) biomeBaseCap += 900;
      if ((bf & RegionBiomeFlags.COAST) !== 0) biomeBaseCap += 500;

      if (season === GlobalSeason.PLENTY) {
        biomeBaseCap += 600;
      } else if (season === GlobalSeason.SUN_DROUGHT) {
        biomeBaseCap += biome === BiomeType.PLAINS || biome === BiomeType.DESERT ? -800 : 450;
      } else if (season === GlobalSeason.ASH_PLAGUE) {
        biomeBaseCap -= 500;
      } else if (season === GlobalSeason.ICE) {
        biomeBaseCap += biome === BiomeType.TUNDRA || biome === BiomeType.HIGHLANDS ? -600 : 650;
      } else if (season === GlobalSeason.ZEAL) {
        biomeBaseCap += 200;
      }

      const popCap = clampInt(biomeBaseCap + (prosp >> 1) - (depl << 3), 800, 32000);
      if (plague > 40) {
        const pLoss = clampInt((pop * plague) >> 12, 1, 80);
        pop = satSubU16(pop, pLoss);
      } else if (pop < popCap) {
        const growth = clampInt((popCap - pop) >> 7, 1, 20);
        pop = satAddU16(pop, growth);
      } else if (pop > popCap) {
        const shrink = clampInt((pop - popCap) >> 6, 1, 20);
        pop = satSubU16(pop, shrink);
      }
      if (owner < FACTION_COUNT && pop < 120) {
        pop = 120;
      } else if (pop < 50) {
        pop = 50;
      }
      state.setRegionPopulation(r, pop);

      let prospTarget =
        1500 +
        (pop >> 2) +
        ((bf & RegionBiomeFlags.RIVER) !== 0 ? 600 : 0) +
        ((bf & RegionBiomeFlags.COAST) !== 0 ? 300 : 0) -
        (depl << 3);
      if (resType === ResourceType.GOLD || resType === ResourceType.SPICE) {
        prospTarget += 600;
      } else if (resType === ResourceType.GRAIN || resType === ResourceType.FISH) {
        prospTarget += 350;
      }
      const prospCap = clampInt(prospTarget, 600, 18000);
      let deltaP = (prospCap - prosp) >> 6;
      if (deltaP === 0 && prosp < prospCap) deltaP = 1;
      prosp = clampU16(prosp + deltaP);
      if (prosp < 200) prosp = 200;
      state.setRegionProsperity(r, prosp);

      if (owner < FACTION_COUNT) {
        if (prosp > 3000 && prng.nextBounded(24) === 0) {
          depl = satAddU8(depl, 2);
        } else if (prng.nextBounded(16) === 0) {
          depl = satSubU8(depl, 1);
        }

        if (depl >= 220) {
          depl = 60;
          prosp = satSubU16(prosp, prosp >> 2);
          state.setRegionProsperity(r, prosp);
          emitMilestoneEvent(
            state,
            this.events,
            this._lastFactionEvent,
            EventType.RESOURCE_BUST,
            6,
            CauseTag.FAMINE_DESPERATION,
            owner,
            FACTION_NONE,
            r,
            220,
            prosp
          );
          const boomR = prng.nextBounded(REGION_COUNT);
          const boomOwner = state.getRegionOwnerId(boomR);
          state.setRegionDepletion(boomR, 0);
          const boomProsp = satAddU16(state.getRegionProsperity(boomR), 900);
          state.setRegionProsperity(boomR, boomProsp);
          if (boomOwner < FACTION_COUNT) {
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.RESOURCE_BOOM,
              6,
              CauseTag.GOLD_GREED,
              boomOwner,
              FACTION_NONE,
              boomR,
              900,
              boomProsp
            );
          }
        } else if (depl < 40 && prng.nextBounded(8192) === 0) {
          prosp = satAddU16(prosp, 700);
          state.setRegionProsperity(r, prosp);
          emitMilestoneEvent(
            state,
            this.events,
            this._lastFactionEvent,
            EventType.RESOURCE_BOOM,
            5,
            CauseTag.GOLD_GREED,
            owner,
            FACTION_NONE,
            r,
            700,
            prosp
          );
        }
        state.setRegionDepletion(r, depl);

        if ((tick & 3) === 0) {
          let ownerAtWar = false;
          for (let p = 0; p < FACTION_COUNT; p++) {
            if (p !== owner && (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) !== 0 &&
                (state.getDiplomacyTruceFlags(owner, p) & DiplomacyTruceFlags.AT_WAR) !== 0) {
              ownerAtWar = true;
              break;
            }
          }
          if (!ownerAtWar || (tick & 7) === 0) {
            const fort = state.getRegionFortification(r);
            const garTarget = 25 + (fort >> 1);
            const gar = state.getRegionGarrison(r);
            if (gar < garTarget) {
              state.setRegionGarrison(r, satAddU8(gar, 1));
            }
          }
        }

        this._factionRegionCounts[owner]++;
        this._factionPopTotals[owner] += pop;
        this._factionProspTotals[owner] += prosp;
        this._factionFortTotals[owner] += state.getRegionFortification(r);
      } else {
        if (depl > 0 && prng.nextBounded(8) === 0) {
          state.setRegionDepletion(r, satSubU8(depl, 1));
        }
      }

      // Epidemic diffusion & natural burnout
      if (plague > 0) {
        this._plagueDeltas[r] -= clampInt((plague >> 4) + 2, 2, 18);
        if (plague >= 30) {
          let lo = state.getRegionAdjMaskLo(r) >>> 0;
          while (lo !== 0) {
            const n = 31 - Math.clz32((lo & -lo) >>> 0);
            lo = (lo & (lo - 1)) >>> 0;
            if (state.getRegionPlagueLoad(n) < plague && prng.nextBounded(8) === 0) {
              this._plagueDeltas[n] += clampInt(plague >> 3, 4, 24);
            }
          }
          let hi = state.getRegionAdjMaskHi(r) >>> 0;
          while (hi !== 0) {
            const n = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
            hi = (hi & (hi - 1)) >>> 0;
            if (state.getRegionPlagueLoad(n) < plague && prng.nextBounded(8) === 0) {
              this._plagueDeltas[n] += clampInt(plague >> 3, 4, 24);
            }
          }
        }
      } else if (pop > 2800) {
        const outbreakRoll = season === GlobalSeason.ASH_PLAGUE ? 2400 : 10000;
        if (prng.nextBounded(outbreakRoll) === 0) {
          this._plagueDeltas[r] += 75 + prng.nextBounded(45);
        }
      }
    }

    // Apply accumulated plague deltas
    for (let r = 0; r < REGION_COUNT; r++) {
      const nextP = clampU8(state.getRegionPlagueLoad(r) + this._plagueDeltas[r]);
      state.setRegionPlagueLoad(r, nextP);
      if (nextP < 20) {
        this._plaguePeakEmitted[r] = 0;
      } else if (nextP >= 75 && this._plaguePeakEmitted[r] === 0) {
        this._plaguePeakEmitted[r] = 1;
        const owner = state.getRegionOwnerId(r);
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.PLAGUE_OUTBREAK,
          7,
          CauseTag.FAMINE_DESPERATION,
          owner < FACTION_COUNT ? owner : FACTION_NONE,
          FACTION_NONE,
          r,
          nextP,
          state.getRegionPopulation(r)
        );
      }
    }
  }

  _stepFactionEconomyAndClocks(tick) {
    const state = this.state;
    const anti = this.config.anti_stagnation;

    this._factionAtWar.fill(0);
    this._factionWarCount.fill(0);

    let anyWarActive = false;
    for (let a = 0; a < FACTION_COUNT; a++) {
      if ((state.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) === 0) continue;
      for (let b = a + 1; b < FACTION_COUNT; b++) {
        if ((state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;
        if ((state.getDiplomacyTruceFlags(a, b) & DiplomacyTruceFlags.AT_WAR) !== 0) {
          this._factionAtWar[a] = 1;
          this._factionAtWar[b] = 1;
          this._factionWarCount[a]++;
          this._factionWarCount[b]++;
          anyWarActive = true;
        }
      }
    }

    this._globalPeaceTicks = anyWarActive ? 0 : this._globalPeaceTicks + 1;

    let activeFactions = 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      const aliveFlags = state.getFactionAliveFlags(f);
      if ((aliveFlags & FactionAliveFlags.ALIVE) === 0) {
        state.setFactionNumRegions(f, 0);
        continue;
      }

      const numReg = this._factionRegionCounts[f];
      state.setFactionNumRegions(f, numReg);

      if (numReg === 0) {
        const cap = state.getFactionCapitalRegion(f);
        const renown = state.getFactionRenown(f);
        const dGen = state.getFactionDynastyGen(f);
        state.setFactionAliveFlags(f, 0);
        this._clearAllDiplomacyFor(f);
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.DYNASTY_EXTINCT,
          13,
          CauseTag.NONE,
          f,
          FACTION_NONE,
          cap,
          renown,
          dGen
        );
        continue;
      }

      activeFactions++;
      const decadence = state.getFactionDecadence(f);
      const econPenaltyPct = ((decadence * anti.decadence_max_econ_penalty_pct) / 255) | 0;
      const govCap =
        anti.governing_cap_base +
        clampInt((state.getFactionTrait(f, TraitIndex.RATIONALITY) + 80) >> 5, 0, 5);
      const overExt = numReg > govCap ? numReg - govCap : 0;

      let taxEffPct = clampInt(100 - econPenaltyPct - overExt * 4, 20, 115);
      if ((aliveFlags & FactionAliveFlags.GOLDEN_AGE) !== 0) taxEffPct += 20;
      if ((aliveFlags & FactionAliveFlags.DARK_AGE) !== 0) taxEffPct -= 15;

      const rawIncome =
        (this._factionProspTotals[f] >> 7) + (this._factionPopTotals[f] >> 10) + numReg * 5;
      const income = ((rawIncome * taxEffPct) / 100) | 0;

      const treasury = state.getFactionTreasury(f);
      const manpower = state.getFactionManpower(f);
      const atWar = this._factionAtWar[f] !== 0;

      const armyUpkeep = (manpower >> 7) + (atWar ? manpower >> 7 : 0);
      const fortUpkeep = numReg * 2 + (this._factionFortTotals[f] >> 5);
      const bureauSink = treasury >> 6;
      const netGold = income - (armyUpkeep + fortUpkeep + bureauSink);
      state.setFactionTreasury(f, clampInt(treasury + netGold, 15, 60000));

      const mpCap = clampInt(this._factionPopTotals[f] >> 2, 200, 18000);
      if (manpower < mpCap) {
        const mpGain = clampInt((mpCap - manpower) >> 5, 6, 90);
        state.setFactionManpower(f, satAddU16(manpower, mpGain));
      } else if (manpower > mpCap) {
        state.setFactionManpower(
          f,
          satSubU16(manpower, clampInt((manpower - mpCap) >> 5, 1, 50))
        );
      }

      if (atWar) {
        state.setFactionWarTicks(f, satAddU16(state.getFactionWarTicks(f), 1));
        state.setFactionPeaceTicks(f, 0);
        if ((tick & 15) === 0) {
          state.setFactionWarExhaustion(f, satAddU8(state.getFactionWarExhaustion(f), 1));
        }
      } else {
        state.setFactionPeaceTicks(f, satAddU16(state.getFactionPeaceTicks(f), 1));
        state.setFactionWarTicks(f, 0);
        if ((tick & 3) === 0) {
          state.setFactionWarExhaustion(f, satSubU8(state.getFactionWarExhaustion(f), 3));
        }
      }
    }

    state.setActiveFactions(activeFactions);
  }

  _stepWarSieges() {
    const state = this.state;
    const prng = this.prng;
    const anti = this.config.anti_stagnation;
    const asym = this.config.asymmetric_scaling;

    this._siegeActed.fill(0);

    for (let r = 0; r < REGION_COUNT; r++) {
      const atk = state.getRegionOwnerId(r);
      if (atk >= FACTION_COUNT || this._factionAtWar[atk] === 0 || this._siegeActed[atk] !== 0) {
        continue;
      }
      const atkManpower = state.getFactionManpower(atk);
      if (atkManpower < 80) continue;
      if (prng.nextBounded(24) !== 0) continue;

      let targetN = REGION_UNOWNED;
      let targetDef = FACTION_NONE;

      let lo = state.getRegionAdjMaskLo(r) >>> 0;
      while (lo !== 0) {
        const n = 31 - Math.clz32((lo & -lo) >>> 0);
        lo = (lo & (lo - 1)) >>> 0;
        const nOwner = state.getRegionOwnerId(n);
        if (
          nOwner < FACTION_COUNT &&
          nOwner !== atk &&
          (state.getDiplomacyTruceFlags(atk, nOwner) & DiplomacyTruceFlags.AT_WAR) !== 0
        ) {
          targetN = n;
          targetDef = nOwner;
          break;
        }
      }
      if (targetN === REGION_UNOWNED) {
        let hi = state.getRegionAdjMaskHi(r) >>> 0;
        while (hi !== 0) {
          const n = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
          hi = (hi & (hi - 1)) >>> 0;
          const nOwner = state.getRegionOwnerId(n);
          if (
            nOwner < FACTION_COUNT &&
            nOwner !== atk &&
            (state.getDiplomacyTruceFlags(atk, nOwner) & DiplomacyTruceFlags.AT_WAR) !== 0
          ) {
            targetN = n;
            targetDef = nOwner;
            break;
          }
        }
      }

      if (targetN === REGION_UNOWNED) continue;
      this._siegeActed[atk] = 1;

      const atkTech = state.getFactionTechLevel(atk);
      const defTech = state.getFactionTechLevel(targetDef);
      const atkPen =
        ((state.getFactionDecadence(atk) * anti.decadence_max_combat_penalty_pct) / 255) | 0;
      const defPen =
        ((state.getFactionDecadence(targetDef) * anti.decadence_max_combat_penalty_pct) / 255) | 0;

      let atkBase = 40 + clampInt(atkManpower >> 5, 0, 80) + (atkTech - defTech) * 3;
      if ((state.getFactionAliveFlags(atk) & FactionAliveFlags.HEROIC_AGE) !== 0) {
        atkBase += 20;
      }
      const atkPower = clampInt(((atkBase * (100 - atkPen)) / 100) | 0, 10, 200);

      const defBiome = state.getRegionBiomeFlags(targetN);
      const terrainBonus =
        ((defBiome & RegionBiomeFlags.MTN) !== 0 ? 28 : 0) +
        ((defBiome & RegionBiomeFlags.RIVER) !== 0 ? 10 : 0);
      const homeBonus =
        state.getRegionCoreOwnerId(targetN) === targetDef ? asym.home_turf_damage_bonus_pct : 0;
      const defGar = state.getRegionGarrison(targetN);
      const defFort = state.getRegionFortification(targetN);
      const lmSlot = this.findLandmarkAt(targetN);
      const landmarkBonus =
        lmSlot < 0 ? 0 : state.getLandmarkKind(lmSlot) === LandmarkKind.GRAND_CITADEL ? 60 : 45;
      // A capital is the realm's last redoubt: sacking it should be an event, not a habit.
      const capitalBonus = state.getFactionCapitalRegion(targetDef) === targetN ? 30 : 0;
      const defBase = 38 + (defGar >> 1) + (defFort >> 1) + terrainBonus + landmarkBonus + capitalBonus;
      const defPower = clampInt(((defBase * (100 - defPen + homeBonus)) / 100) | 0, 10, 250);

      // Guerrilla attrition in non-core mountains/forests
      if (state.getRegionCoreOwnerId(targetN) !== atk) {
        const isRough =
          (defBiome & RegionBiomeFlags.MTN) !== 0 ||
          (defBiome & RegionBiomeFlags.BIOME_MASK) === BiomeType.FOREST;
        if (isRough) {
          state.setFactionManpower(atk, satSubU16(atkManpower, 20));
        }
      }

      const atkRoll = atkPower + prng.nextBounded(55);
      const defRoll = defPower + prng.nextBounded(55);
      if (this.probe !== null) {
        this.probe.onSiege({
          tick: state.getTick(), atk, def: targetDef, region: targetN, atkPower, defPower, atkRoll, defRoll,
          garrison: defGar, fort: defFort, terrainBonus, landmarkBonus, capitalBonus, homeBonus,
          atkManpower, atkTech, defTech,
        });
      }

      if (atkRoll > defRoll) {
        const garDmg = clampInt(3 + ((atkRoll - defRoll) >> 3), 2, 10);
        const newGar = satSubU8(defGar, garDmg);
        state.setRegionGarrison(targetN, newGar);
        state.setRegionFortification(targetN, satSubU8(defFort, 3));
        state.setFactionManpower(
          atk,
          satSubU16(state.getFactionManpower(atk), 20 + (defPower >> 3))
        );
        state.setFactionManpower(
          targetDef,
          satSubU16(state.getFactionManpower(targetDef), 28 + (atkPower >> 3))
        );

        // A crushing assault (the largest blow, a roll won by 56 or more) on a real garrison.
        // Until 2026-12-01 this asked for a blow of 16, past the cap of 10, so it never ran.
        if (defGar >= 35 && garDmg >= 10 && prng.nextBounded(4) === 0) {
          emitMilestoneEvent(
            state,
            this.events,
            this._lastFactionEvent,
            EventType.DECISIVE_BATTLE,
            8,
            CauseTag.RECENT_WIN_BIAS,
            atk,
            targetDef,
            targetN,
            garDmg,
            newGar
          );
          state.setFactionRenown(atk, satAddU16(state.getFactionRenown(atk), 12));
          state.setFactionEraScore(atk, satAddI16(state.getFactionEraScore(atk), 8));
          state.setFactionEraScore(targetDef, satSubI16(state.getFactionEraScore(targetDef), 6));
        }

        if (newGar === 0) {
          const wasCap = state.getFactionCapitalRegion(targetDef) === targetN;
          state.setRegionOwnerId(targetN, atk);
          state.setRegionGarrison(targetN, 60);
          state.setRegionUnrest(targetN, satAddU8(state.getRegionUnrest(targetN), 25));
          state.setRegionSeparatism(
            targetN,
            state.getRegionCoreOwnerId(targetN) === atk ? 0 : 30
          );
          state.setRegionProsperity(
            targetN,
            satSubU16(state.getRegionProsperity(targetN), state.getRegionProsperity(targetN) >> 3)
          );
          this._factionRegionCounts[atk]++;
          if (this._factionRegionCounts[targetDef] > 0) {
            this._factionRegionCounts[targetDef]--;
          }

          state.setFactionRenown(atk, satAddU16(state.getFactionRenown(atk), 20));
          state.setFactionEraScore(atk, satAddI16(state.getFactionEraScore(atk), 15));
          state.setFactionEraScore(targetDef, satSubI16(state.getFactionEraScore(targetDef), 15));

          for (let p = 0; p < FACTION_COUNT; p++) {
            if (p !== atk && (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) !== 0) {
              state.setDiplomacyAeThreat(p, atk, satAddU8(state.getDiplomacyAeThreat(p, atk), 6));
            }
          }
          state.setDiplomacyGrudge(targetDef, atk, satAddU8(state.getDiplomacyGrudge(targetDef, atk), 18));
          // A lost province wears the loser down (tasks.md 1.14), so a war of captures ends sooner.
          state.setFactionWarExhaustion(targetDef, satAddU8(state.getFactionWarExhaustion(targetDef), LOST_PROVINCE_EXHAUSTION));

          if (wasCap) {
            const defTreas = state.getFactionTreasury(targetDef);
            const maxLoot = defTreas > 20 ? defTreas - 20 : 0;
            const loot = clampInt(defTreas >> 2, 0, maxLoot < 250 ? maxLoot : 250);
            state.setFactionTreasury(targetDef, satSubU16(defTreas, loot));
            state.setFactionTreasury(atk, satAddU16(state.getFactionTreasury(atk), loot));
            this._relocateCapital(targetDef);
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.CAPITAL_SACKED,
              13,
              CauseTag.GOLD_GREED,
              atk,
              targetDef,
              targetN,
              state.getRegionPopulation(targetN),
              loot
            );
          } else {
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.PROVINCE_CAPTURED,
              // Taking back one's own home province is a note, not a headline (tasks.md 1.14).
              state.getRegionCoreOwnerId(targetN) === atk ? 7 : 9,
              CauseTag.RECENT_WIN_BIAS,
              atk,
              targetDef,
              targetN,
              state.getRegionPopulation(targetN),
              this._factionRegionCounts[atk]
            );
          }
          this._onLandmarkTransfer(targetN, atk, targetDef);
          if (wasCap) {
            this.tryFoundLandmark(targetN, LandmarkKind.RUINED_CAPITAL, targetDef);
          }
        }
      } else {
        const atkLoss = clampInt(25 + ((defRoll - atkRoll) >> 1), 20, 85);
        state.setFactionManpower(atk, satSubU16(state.getFactionManpower(atk), atkLoss));
        state.setRegionGarrison(targetN, satSubU8(defGar, 3));
        if (atkLoss >= 70 && prng.nextBounded(24) === 0) {
          emitMilestoneEvent(
            state,
            this.events,
            this._lastFactionEvent,
            EventType.DECISIVE_BATTLE,
            7,
            CauseTag.BORDER_FEAR,
            targetDef,
            atk,
            targetN,
            atkLoss,
            defGar
          );
        }
      }
    }
  }

  _stepPoliticsPulse() {
    const state = this.state;
    const prng = this.prng;
    const anti = this.config.anti_stagnation;
    const pulseTicks = anti.politics_pulse_ticks;

    let activeFactions = this._recomputeRegionCounts();

    // 1. Cooldowns & Razed Lockouts
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
        state.setFactionRecentUprisingCd(f, satSubU8(state.getFactionRecentUprisingCd(f), pulseTicks));
      }
    }
    for (let r = 0; r < REGION_COUNT; r++) {
      const lock = state.getRegionClimateMod(r);
      if (lock > 0) {
        state.setRegionClimateMod(r, satSubU8(lock, pulseTicks));
      }
    }

    // 2. Governing Cap, Overextension, Separatism & Decadence
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      const govCap =
        anti.governing_cap_base +
        clampInt((state.getFactionTrait(f, TraitIndex.RATIONALITY) + 80) >> 5, 0, 5);
      const numReg = state.getFactionNumRegions(f);
      const overExt = numReg > govCap ? numReg - govCap : 0;
      if (overExt > 0) {
        state.setFactionDecadence(f, satAddU8(state.getFactionDecadence(f), clampInt(overExt, 1, 8)));
        state.setFactionLegitimacy(f, satSubU8(state.getFactionLegitimacy(f), clampInt(overExt, 1, 6)));
      } else {
        state.setFactionDecadence(f, satSubU8(state.getFactionDecadence(f), 2));
        state.setFactionLegitimacy(f, satAddU8(state.getFactionLegitimacy(f), 2));
      }
    }

    for (let r = 0; r < REGION_COUNT; r++) {
      const owner = state.getRegionOwnerId(r);
      if (owner >= FACTION_COUNT) continue;
      const core = state.getRegionCoreOwnerId(r);
      const govCap =
        anti.governing_cap_base +
        clampInt((state.getFactionTrait(owner, TraitIndex.RATIONALITY) + 80) >> 5, 0, 5);
      const numReg = state.getFactionNumRegions(owner);
      const overExt = numReg > govCap ? numReg - govCap : 0;

      let culturalDist = 0;
      for (let axis = 0; axis < 4; axis++) {
        const d = state.getRegionCulture(r, axis) - state.getFactionCulture(owner, axis);
        culturalDist += d < 0 ? -d : d;
      }

      if (core !== owner) {
        const sepDelta = 2 + (overExt > 0 ? 3 : 0) + (culturalDist > 6 ? 2 : 0);
        state.setRegionSeparatism(r, satAddU8(state.getRegionSeparatism(r), sepDelta));
      } else {
        state.setRegionSeparatism(r, satSubU8(state.getRegionSeparatism(r), 4));
      }

      const unrestDelta =
        (overExt > 0 ? (anti.excess_region_loyalty_penalty >> 3) + (overExt >> 1) : -4) +
        (culturalDist > 8 ? 3 : 0) +
        (state.getFactionWarExhaustion(owner) >> 6) -
        (state.getRegionGarrison(r) >> 5);
      state.setRegionUnrest(r, clampU8(state.getRegionUnrest(r) + unrestDelta));
    }

    // 3. Separatist Rebellions (keep headroom in 16 slots for Confederate Partition)
    for (let r = 0; r < REGION_COUNT; r++) {
      const owner = state.getRegionOwnerId(r);
      if (owner >= FACTION_COUNT) continue;
      if (state.getFactionCapitalRegion(owner) === r) continue;
      if (state.getFactionNumRegions(owner) < 3) continue;
      if (state.getFactionRecentUprisingCd(owner) !== 0) continue;

      const unrest = state.getRegionUnrest(r);
      const sep = state.getRegionSeparatism(r);
      // Separatism alone doesn't raise a content province: it also needs real unrest (tasks.md 1.3).
      if (unrest < 145 && (unrest < 100 || unrest + sep < 210)) continue;
      // A landmark's seat is held by its garrison: it only rises at the very edge of collapse.
      if (unrest < 230 && this.findLandmarkAt(r) >= 0) continue;
      if (prng.nextBounded(20) !== 0) continue;
      if (this.probe !== null) {
        this.probe.onRebellion({
          tick: state.getTick(), owner, region: r, unrest, separatism: sep,
          garrison: state.getRegionGarrison(r), ownerRegions: state.getFactionNumRegions(owner),
        });
      }

      const core = state.getRegionCoreOwnerId(r);
      let rebelSlot = FACTION_NONE;
      if (
        core < FACTION_COUNT &&
        (state.getFactionAliveFlags(core) & FactionAliveFlags.ALIVE) === 0 &&
        activeFactions < 9
      ) {
        rebelSlot = core;
      } else if (activeFactions < 8) {
        rebelSlot = this._findFreeFactionSlot();
      }

      state.setFactionRecentUprisingCd(owner, anti.recent_uprising_cooldown_ticks);

      if (rebelSlot !== FACTION_NONE) {
        const ownerTech = state.getFactionTechLevel(owner);
        this._spawnNewFactionAt(rebelSlot, r, owner, ownerTech);
        this._declareWarPair(rebelSlot, owner);
        this._onLandmarkTransfer(r, rebelSlot, owner);
        // Join up to 1 adjacent high-unrest region of the same owner
        let lo = state.getRegionAdjMaskLo(r) >>> 0;
        let joined = 0;
        while (lo !== 0 && joined < 1) {
          const n = 31 - Math.clz32((lo & -lo) >>> 0);
          lo = (lo & (lo - 1)) >>> 0;
          if (
            state.getRegionOwnerId(n) === owner &&
            state.getFactionCapitalRegion(owner) !== n &&
            state.getRegionUnrest(n) + state.getRegionSeparatism(n) >= 90
          ) {
            state.setRegionOwnerId(n, rebelSlot);
            state.setRegionUnrest(n, 10);
            state.setRegionGarrison(n, 30);
            this._onLandmarkTransfer(n, rebelSlot, owner);
            joined++;
          }
        }
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.REBELLION_ERUPTED,
          10,
          CauseTag.DECADENCE_ROT,
          rebelSlot,
          owner,
          r,
          unrest,
          sep
        );
      } else {
        state.setRegionOwnerId(r, REGION_UNOWNED);
        state.setRegionUnrest(r, 0);
        state.setRegionSeparatism(r, 0);
        state.setRegionClimateMod(r, anti.razed_resettlement_lockout_ticks);
        this._onLandmarkTransfer(r, FACTION_NONE, owner);
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.REBELLION_ERUPTED,
          9,
          CauseTag.DECADENCE_ROT,
          owner,
          FACTION_NONE,
          r,
          unrest,
          sep
        );
      }
      activeFactions = this._recomputeRegionCounts();
    }

    // 4. Ruler Aging, Logistic Mortality & Confederate Partition
    const ageTick = (state.getTick() % (pulseTicks * 2)) === 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      if (!ageTick) continue;
      const age = satAddU8(state.getFactionRulerAge(f), 1);
      const maxAge = state.getFactionRulerMaxAge(f);
      state.setFactionRulerAge(f, age);

      const shouldDie =
        age >= maxAge ||
        (age > maxAge - 14 && prng.nextBounded(clampInt(maxAge - age + 2, 2, 20)) === 0);
      if (!shouldDie) continue;

      const oldGen = state.getFactionDynastyGen(f);
      const numReg = state.getFactionNumRegions(f);
      const legit = state.getFactionLegitimacy(f);
      const cap = state.getFactionCapitalRegion(f);

      state.setFactionRulerAge(f, prng.nextRange(18, 32));
      state.setFactionRulerMaxAge(f, prng.nextRange(55, 85));
      state.setFactionRulerNameSeed(f, prng.nextU32() & 0xFFFF);
      state.setFactionDynastyGen(f, satAddU8(oldGen, 1));
      for (let k = 0; k < 2; k++) {
        const ti = prng.nextBounded(8);
        state.setFactionTrait(
          f,
          ti,
          clampInt(state.getFactionTrait(f, ti) + prng.nextRange(-15, 15), -100, 100)
        );
      }

      const doPartition =
        numReg >= anti.partition_min_regions &&
        (legit <= anti.partition_max_legitimacy || numReg >= 18) &&
        (activeFactions < 9 || numReg >= 16);

      if (doPartition) {
        const heirSlot = this._findFreeFactionSlot();
        if (heirSlot !== FACTION_NONE) {
          let candCount = 0;
          for (let r = 0; r < REGION_COUNT; r++) {
            if (state.getRegionOwnerId(r) === f && r !== cap) {
              this._candidateRegions[candCount++] = r;
            }
          }
          if (candCount >= 2) {
            const splitTarget = clampInt(numReg >> 1, 2, candCount);
            const heirCap = this._candidateRegions[candCount - 1];
            this._spawnNewFactionAt(heirSlot, heirCap, f, state.getFactionTechLevel(f));
            this._onLandmarkTransfer(heirCap, heirSlot, f);
            let moved = 1;
            for (let i = candCount - 2; i >= 0 && moved < splitTarget; i--) {
              const reg = this._candidateRegions[i];
              if (
                state.getRegionCoreOwnerId(reg) !== f ||
                moved < (splitTarget >> 1) + 1
              ) {
                state.setRegionOwnerId(reg, heirSlot);
                state.setRegionSeparatism(reg, 0);
                state.setRegionUnrest(reg, 5);
                this._onLandmarkTransfer(reg, heirSlot, f);
                moved++;
              }
            }
            state.setFactionLegitimacy(f, satAddU8(legit, 35));
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.CONFEDERATE_PARTITION,
              13,
              CauseTag.SUCCESSION_CRISIS,
              heirSlot,
              f,
              heirCap,
              numReg,
              moved
            );
            activeFactions = this._recomputeRegionCounts();
          }
        }
      }

      emitMilestoneEvent(
        state,
        this.events,
        this._lastFactionEvent,
        EventType.MONARCH_DEATH,
        6,
        CauseTag.SUCCESSION_CRISIS,
        f,
        FACTION_NONE,
        cap,
        age,
        oldGen
      );
    }

    // 5. 4-Byte Axelrod Cultural Diffusion & Rare Religious Schism
    for (let r = 0; r < REGION_COUNT; r++) {
      const owner = state.getRegionOwnerId(r);
      if (owner >= FACTION_COUNT) continue;
      const isMtn = (state.getRegionBiomeFlags(r) & RegionBiomeFlags.MTN) !== 0;

      // Pick first neighbor or random neighbor via bitscan
      let candN = REGION_UNOWNED;
      let nCount = 0;
      let lo = state.getRegionAdjMaskLo(r) >>> 0;
      while (lo !== 0) {
        const n = 31 - Math.clz32((lo & -lo) >>> 0);
        lo = (lo & (lo - 1)) >>> 0;
        nCount++;
        if (prng.nextBounded(nCount) === 0) candN = n;
      }
      let hi = state.getRegionAdjMaskHi(r) >>> 0;
      while (hi !== 0) {
        const n = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
        hi = (hi & (hi - 1)) >>> 0;
        nCount++;
        if (prng.nextBounded(nCount) === 0) candN = n;
      }

      if (candN !== REGION_UNOWNED) {
        let matches = 0;
        for (let axis = 0; axis < 4; axis++) {
          const d = state.getRegionCulture(r, axis) - state.getRegionCulture(candN, axis);
          if (d >= -1 && d <= 1) matches++;
        }
        const diffGate = isMtn || (state.getRegionBiomeFlags(candN) & RegionBiomeFlags.MTN) !== 0 ? 4 : 2;
        if (matches >= 2 && prng.nextBounded(diffGate) === 0) {
          const axis = prng.nextBounded(4);
          state.setRegionCulture(r, axis, state.getRegionCulture(candN, axis));
        }
      }

      if (prng.nextBounded(1000) < anti.axelrod_mutation_permille) {
        const axis = prng.nextBounded(4);
        state.setRegionCulture(r, axis, prng.nextBounded(8));
      }

      let culturalDist = 0;
      for (let axis = 0; axis < 4; axis++) {
        const d = state.getRegionCulture(r, axis) - state.getFactionCulture(owner, axis);
        culturalDist += d < 0 ? -d : d;
      }
      if (culturalDist >= 12 && prng.nextBounded(400) === 0) {
        const axis = prng.nextBounded(4);
        state.setRegionCulture(r, axis, (state.getRegionCulture(r, axis) + 4) & 7);
        state.setRegionUnrest(r, satAddU8(state.getRegionUnrest(r), 25));
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.RELIGIOUS_SCHISM,
          8,
          CauseTag.ZEAL_HERESY,
          owner,
          FACTION_NONE,
          r,
          culturalDist,
          state.getRegionUnrest(r)
        );
      }
    }

    // 6. Border Matrix, Grudge/AE Decay, Idle Alliance Decay & War Boredom White Peace
    this._borderPairs.fill(0);
    for (let r = 0; r < REGION_COUNT; r++) {
      const a = state.getRegionOwnerId(r);
      if (a >= FACTION_COUNT) continue;
      let lo = state.getRegionAdjMaskLo(r) >>> 0;
      while (lo !== 0) {
        const n = 31 - Math.clz32((lo & -lo) >>> 0);
        lo = (lo & (lo - 1)) >>> 0;
        const b = state.getRegionOwnerId(n);
        if (b < FACTION_COUNT && b !== a) {
          this._borderPairs[a * FACTION_COUNT + b] = 1;
          this._borderPairs[b * FACTION_COUNT + a] = 1;
        }
      }
      let hi = state.getRegionAdjMaskHi(r) >>> 0;
      while (hi !== 0) {
        const n = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
        hi = (hi & (hi - 1)) >>> 0;
        const b = state.getRegionOwnerId(n);
        if (b < FACTION_COUNT && b !== a) {
          this._borderPairs[a * FACTION_COUNT + b] = 1;
          this._borderPairs[b * FACTION_COUNT + a] = 1;
        }
      }
    }

    const truceQuarter = clampInt(anti.post_war_truce_ticks >> 2, 1, 63);
    for (let a = 0; a < FACTION_COUNT; a++) {
      if ((state.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) === 0) continue;
      for (let b = a + 1; b < FACTION_COUNT; b++) {
        if ((state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;

        state.setDiplomacyGrudge(a, b, satSubU8(state.getDiplomacyGrudge(a, b), 2));
        state.setDiplomacyGrudge(b, a, satSubU8(state.getDiplomacyGrudge(b, a), 2));
        state.setDiplomacyAeThreat(a, b, satSubU8(state.getDiplomacyAeThreat(a, b), 5));
        state.setDiplomacyAeThreat(b, a, satSubU8(state.getDiplomacyAeThreat(b, a), 5));

        const tfA = state.getDiplomacyTruceFlags(a, b);
        const tfB = state.getDiplomacyTruceFlags(b, a);
        const atWar = (tfA & DiplomacyTruceFlags.AT_WAR) !== 0;

        if (!atWar && this._borderPairs[a * FACTION_COUNT + b] !== 0) {
          state.setDiplomacyOpinion(a, b, satAddI8(state.getDiplomacyOpinion(a, b), -1));
          state.setDiplomacyOpinion(b, a, satAddI8(state.getDiplomacyOpinion(b, a), -1));
          if (
            (tfA & DiplomacyTruceFlags.ALLIED) !== 0 &&
            state.getFactionPeaceTicks(a) > 80 &&
            prng.nextBounded(6) === 0
          ) {
            state.setDiplomacyTruceFlags(a, b, tfA & ~DiplomacyTruceFlags.ALLIED);
            state.setDiplomacyTruceFlags(b, a, tfB & ~DiplomacyTruceFlags.ALLIED);
          }
        }

        if (atWar) {
          const pairHours = tfA & DiplomacyTruceFlags.TRUCE_MASK;
          const pairWarTicks = pairHours * 120;
          const weA = state.getFactionWarExhaustion(a);
          const weB = state.getFactionWarExhaustion(b);
          if (
            (pairWarTicks >= anti.war_boredom_ticks && prng.nextBounded(48) === 0) ||
            weA >= 160 ||
            weB >= 160
          ) {
            if (this.probe !== null) {
              this.probe.onPeace({
                tick: state.getTick(), a, b, pairWarTicks, exhaustionA: weA, exhaustionB: weB,
                byExhaustion: weA >= 160 || weB >= 160,
              });
            }
            state.setDiplomacyTruceFlags(
              a,
              b,
              (tfA & ~(DiplomacyTruceFlags.AT_WAR | DiplomacyTruceFlags.TRUCE_MASK)) | truceQuarter
            );
            state.setDiplomacyTruceFlags(
              b,
              a,
              (tfB & ~(DiplomacyTruceFlags.AT_WAR | DiplomacyTruceFlags.TRUCE_MASK)) | truceQuarter
            );
            state.setFactionWarExhaustion(a, satSubU8(weA, 40));
            state.setFactionWarExhaustion(b, satSubU8(weB, 40));
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.PEACE_SIGNED,
              7,
              CauseTag.WAR_EXHAUSTION,
              a,
              b,
              state.getFactionCapitalRegion(a),
              pairWarTicks,
              weA
            );
          }
        }
      }
    }

    // 7. Eternal Hugbox Guard (never exceed global peace cap)
    if (this._globalPeaceTicks >= 160) {
      let bestA = FACTION_NONE;
      let bestB = FACTION_NONE;
      let lowestOp = 999;
      for (let a = 0; a < FACTION_COUNT; a++) {
        if ((state.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) === 0) continue;
        for (let b = a + 1; b < FACTION_COUNT; b++) {
          if ((state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;
          if (this._borderPairs[a * FACTION_COUNT + b] === 0) continue;
          const op = state.getDiplomacyOpinion(a, b) + state.getDiplomacyOpinion(b, a);
          if (op < lowestOp) {
            lowestOp = op;
            bestA = a;
            bestB = b;
          }
        }
      }
      if (bestA !== FACTION_NONE && bestB !== FACTION_NONE) {
        this._declareWarPair(bestA, bestB);
        this._globalPeaceTicks = 0;
        emitMilestoneEvent(
          state,
          this.events,
          this._lastFactionEvent,
          EventType.WAR_DECLARED,
          8,
          CauseTag.PEACE_BOREDOM,
          bestA,
          bestB,
          state.getFactionCapitalRegion(bestB),
          state.getFactionManpower(bestA),
          state.getFactionManpower(bestB)
        );
      }
    }

    // 8. Hegemon 3-Lives Coalition & Imperial Fatigue Fracture
    const hegemonThresh = ((REGION_COUNT * anti.hegemon_region_share_pct + 99) / 100) | 0; // 19
    for (let f = 0; f < FACTION_COUNT; f++) {
      let flags = state.getFactionAliveFlags(f);
      if ((flags & FactionAliveFlags.ALIVE) === 0) continue;

      const numReg = state.getFactionNumRegions(f);
      let maxAe = 0;
      let coalitionWars = 0;
      for (let p = 0; p < FACTION_COUNT; p++) {
        if (p === f || (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) === 0) continue;
        const ae = state.getDiplomacyAeThreat(p, f);
        if (ae > maxAe) maxAe = ae;
        if ((state.getDiplomacyTruceFlags(p, f) & DiplomacyTruceFlags.AT_WAR) !== 0) {
          coalitionWars++;
        }
      }

      const isHegemon =
        numReg >= hegemonThresh || (maxAe > anti.hegemon_ae_threshold && numReg >= 8);
      if (isHegemon) {
        flags |= FactionAliveFlags.HEGEMON;
        state.setFactionAliveFlags(f, flags);

        const coalCd = state.getFactionActionCd(f, 6);
        if (coalitionWars === 0 && coalCd === 0) {
          let joined = 0;
          let leader = FACTION_NONE;
          for (let p = 0; p < FACTION_COUNT && joined < 3; p++) {
            if (p === f || (state.getFactionAliveFlags(p) & FactionAliveFlags.ALIVE) === 0) continue;
            const tf = state.getDiplomacyTruceFlags(p, f);
            if ((tf & DiplomacyTruceFlags.AT_WAR) !== 0) continue;
            if (
              this._borderPairs[p * FACTION_COUNT + f] !== 0 ||
              state.getDiplomacyAeThreat(p, f) >= 25 ||
              joined === 0
            ) {
              this._declareWarPair(p, f);
              state.setFactionActiveCoalitionTarget(p, f);
              if (leader === FACTION_NONE) leader = p;
              joined++;
            }
          }
          if (joined > 0) {
            const livesLeft = satSubU8(state.getFactionHegemonLives(f), 1);
            state.setFactionHegemonLives(f, livesLeft);
            state.setFactionActionCd(f, 6, 16);
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.HEGEMON_COALITION,
              12,
              CauseTag.HEGEMON_THREAT,
              f,
              leader,
              state.getFactionCapitalRegion(f),
              numReg,
              livesLeft
            );
          }
        }

        if (state.getFactionHegemonLives(f) === 0 || numReg >= 30) {
          const cap = state.getFactionCapitalRegion(f);
          let candCount = 0;
          for (let r = 0; r < REGION_COUNT; r++) {
            if (state.getRegionOwnerId(r) === f && r !== cap) {
              this._candidateRegions[candCount++] = r;
            }
          }
          const freeSlot = this._findFreeFactionSlot();
          if (freeSlot !== FACTION_NONE && candCount >= 2) {
            const splitN = clampInt(numReg >> 1, 2, candCount);
            const newCap = this._candidateRegions[candCount - 1];
            this._spawnNewFactionAt(freeSlot, newCap, f, state.getFactionTechLevel(f));
            this._onLandmarkTransfer(newCap, freeSlot, f);
            for (let i = candCount - 2; i >= candCount - splitN && i >= 0; i--) {
              const reg = this._candidateRegions[i];
              state.setRegionOwnerId(reg, freeSlot);
              state.setRegionSeparatism(reg, 0);
              state.setRegionUnrest(reg, 5);
              this._onLandmarkTransfer(reg, freeSlot, f);
            }
            state.setFactionHegemonLives(f, anti.hegemon_initial_lives);
            state.setFactionDecadence(f, satSubU8(state.getFactionDecadence(f), 40));
            emitMilestoneEvent(
              state,
              this.events,
              this._lastFactionEvent,
              EventType.CONFEDERATE_PARTITION,
              13,
              CauseTag.HEGEMON_THREAT,
              freeSlot,
              f,
              newCap,
              numReg,
              splitN
            );
            activeFactions = this._recomputeRegionCounts();
          }
        }
      } else {
        state.setFactionAliveFlags(f, flags & ~FactionAliveFlags.HEGEMON);
      }
    }

    // 9. Dark -> Heroic / Golden Age Rubber-Banding
    for (let f = 0; f < FACTION_COUNT; f++) {
      let flags = state.getFactionAliveFlags(f);
      if ((flags & FactionAliveFlags.ALIVE) === 0) continue;

      let eraScore = state.getFactionEraScore(f);
      const numReg = state.getFactionNumRegions(f);
      const goldenThresh = 35 + numReg * 2;

      if ((flags & FactionAliveFlags.DARK_AGE) !== 0) {
        if (eraScore >= 15) {
          flags = (flags & ~FactionAliveFlags.DARK_AGE) | FactionAliveFlags.HEROIC_AGE;
          state.setFactionAliveFlags(f, flags);
          eraScore = 0;
        }
      } else if (eraScore <= -25) {
        flags =
          (flags & ~(FactionAliveFlags.GOLDEN_AGE | FactionAliveFlags.HEROIC_AGE)) |
          FactionAliveFlags.DARK_AGE;
        state.setFactionAliveFlags(f, flags);
      } else if (eraScore >= goldenThresh) {
        flags =
          (flags & ~(FactionAliveFlags.DARK_AGE | FactionAliveFlags.HEROIC_AGE)) |
          FactionAliveFlags.GOLDEN_AGE;
        state.setFactionAliveFlags(f, flags);
      }

      if (eraScore > 0) eraScore--;
      else if (eraScore < 0) eraScore++;
      state.setFactionEraScore(f, eraScore);
    }

    // 10. Phoenix Spawner (keep active_factions >= phoenix_min_factions)
    activeFactions = this._recomputeRegionCounts();
    let avgTech = 12;
    if (activeFactions > 0) {
      let techSum = 0;
      for (let f = 0; f < FACTION_COUNT; f++) {
        if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
          techSum += state.getFactionTechLevel(f);
        }
      }
      avgTech = (techSum / activeFactions) | 0;
    }

    while (activeFactions < anti.phoenix_min_factions) {
      const slot = this._findFreeFactionSlot();
      if (slot === FACTION_NONE) break;

      let spawnR = REGION_UNOWNED;
      let candCount = 0;
      for (let r = 0; r < REGION_COUNT; r++) {
        if (state.getRegionOwnerId(r) === REGION_UNOWNED && state.getRegionClimateMod(r) === 0) {
          this._candidateRegions[candCount++] = r;
        }
      }

      if (candCount > 0) {
        spawnR = this._candidateRegions[prng.nextBounded(candCount)];
      } else {
        // Map full: liberate a non-capital region from the largest faction
        let largestF = FACTION_NONE;
        let largestCount = 1;
        for (let f = 0; f < FACTION_COUNT; f++) {
          if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
          const cnt = state.getFactionNumRegions(f);
          if (cnt > largestCount) {
            largestCount = cnt;
            largestF = f;
          }
        }
        if (largestF !== FACTION_NONE) {
          const cap = state.getFactionCapitalRegion(largestF);
          for (let r = 0; r < REGION_COUNT; r++) {
            if (state.getRegionOwnerId(r) === largestF && r !== cap) {
              spawnR = r;
              break;
            }
          }
        }
      }

      if (spawnR === REGION_UNOWNED) break;

      this._spawnNewFactionAt(slot, spawnR, FACTION_NONE, avgTech);
      // Claim up to 1 adjacent unowned unlocked province
      let lo = state.getRegionAdjMaskLo(spawnR) >>> 0;
      let claimed = 0;
      while (lo !== 0 && claimed < 1) {
        const n = 31 - Math.clz32((lo & -lo) >>> 0);
        lo = (lo & (lo - 1)) >>> 0;
        if (state.getRegionOwnerId(n) === REGION_UNOWNED && state.getRegionClimateMod(n) === 0) {
          state.setRegionOwnerId(n, slot);
          state.setRegionCoreOwnerId(n, slot);
          for (let axis = 0; axis < 4; axis++) {
            state.setRegionCulture(n, axis, state.getFactionCulture(slot, axis));
          }
          claimed++;
        }
      }

      activeFactions = this._recomputeRegionCounts();
      emitMilestoneEvent(
        state,
        this.events,
        this._lastFactionEvent,
        EventType.PHOENIX_TRIBE_BORN,
        9,
        CauseTag.NONE,
        slot,
        FACTION_NONE,
        spawnR,
        activeFactions,
        state.getTick() & 0x7FFF
      );
    }

    // 11. Lasting Landmark Passive Effects
    for (let slot = 0; slot < 4; slot++) {
      const reg = state.getLandmarkRegion(slot);
      const kind = state.getLandmarkKind(slot);
      if (reg >= REGION_COUNT || kind === LandmarkKind.NONE) continue;
      const owner = state.getRegionOwnerId(reg);
      if (owner >= FACTION_COUNT || (state.getFactionAliveFlags(owner) & FactionAliveFlags.ALIVE) === 0) {
        continue;
      }
      state.setFactionRenown(owner, satAddU16(state.getFactionRenown(owner), 2));
      state.setFactionEraScore(owner, satAddI16(state.getFactionEraScore(owner), 1));
      if (kind === LandmarkKind.TRADE_EMPORIUM) {
        state.setRegionProsperity(reg, satAddU16(state.getRegionProsperity(reg), 8));
      } else if (kind === LandmarkKind.SACRED_SANCTUARY) {
        state.setRegionUnrest(reg, satSubU8(state.getRegionUnrest(reg), 3));
      }
    }
  }

  _stepEraPulse() {
    const state = this.state;
    const eraPulse = this.config.anti_stagnation.era_pulse_ticks;
    state.setWorldAgeHr(satAddU16(state.getWorldAgeHr(), 1));

    // Advance active landmark holder streaks & check organic landmark founding
    for (let slot = 0; slot < 4; slot++) {
      const reg = state.getLandmarkRegion(slot);
      const kind = state.getLandmarkKind(slot);
      if (reg < REGION_COUNT && kind !== LandmarkKind.NONE) {
        const owner = state.getRegionOwnerId(reg);
        if (owner < FACTION_COUNT && (state.getFactionAliveFlags(owner) & FactionAliveFlags.ALIVE) !== 0) {
          state.setLandmarkStreak(slot, satAddU8(state.getLandmarkStreak(slot), 1));
        }
      }
    }
    const scanStart = (state.getTick() >> 7) % REGION_COUNT;
    for (let k = 0; k < REGION_COUNT; k++) {
      const r = (scanStart + k) % REGION_COUNT;
      const owner = state.getRegionOwnerId(r);
      if (owner >= FACTION_COUNT || this.findLandmarkAt(r) >= 0) continue;
      const prosp = state.getRegionProsperity(r);
      const fort = state.getRegionFortification(r);
      const bf = state.getRegionBiomeFlags(r);
      if (prosp >= 3200 && fort >= 55) {
        this.tryFoundLandmark(r, LandmarkKind.GRAND_CITADEL, owner);
        break;
      } else if (prosp >= 3100 && (bf & (RegionBiomeFlags.COAST | RegionBiomeFlags.RIVER)) !== 0) {
        this.tryFoundLandmark(r, LandmarkKind.TRADE_EMPORIUM, owner);
        break;
      }
    }

    const eraTicks = satAddU16(state.getEraTicks(), eraPulse);
    const curEra = state.getEraId();

    let totalPlague = 0;
    let totalProsp = 0;
    for (let r = 0; r < REGION_COUNT; r++) {
      totalPlague += state.getRegionPlagueLoad(r);
      totalProsp += state.getRegionProsperity(r);
    }

    let activeWars = 0;
    let totalDecadence = 0;
    let totalWarExhaustion = 0;
    let aliveCount = 0;
    for (let a = 0; a < FACTION_COUNT; a++) {
      if ((state.getFactionAliveFlags(a) & FactionAliveFlags.ALIVE) === 0) continue;
      aliveCount++;
      totalDecadence += state.getFactionDecadence(a);
      totalWarExhaustion += state.getFactionWarExhaustion(a);
      for (let b = a + 1; b < FACTION_COUNT; b++) {
        if ((state.getFactionAliveFlags(b) & FactionAliveFlags.ALIVE) === 0) continue;
        const tfA = state.getDiplomacyTruceFlags(a, b);
        if ((tfA & DiplomacyTruceFlags.AT_WAR) !== 0) {
          activeWars++;
          const warHours = tfA & DiplomacyTruceFlags.TRUCE_MASK;
          if (warHours < 63) {
            state.setDiplomacyTruceFlags(a, b, (tfA & ~DiplomacyTruceFlags.TRUCE_MASK) | (warHours + 1));
            const tfB = state.getDiplomacyTruceFlags(b, a);
            state.setDiplomacyTruceFlags(b, a, (tfB & ~DiplomacyTruceFlags.TRUCE_MASK) | (warHours + 1));
          }
        }
      }
    }

    const avgProsp = (totalProsp / REGION_COUNT) | 0;
    const avgDec = aliveCount > 0 ? ((totalDecadence / aliveCount) | 0) : 0;
    const avgWe = aliveCount > 0 ? ((totalWarExhaustion / aliveCount) | 0) : 0;

    const ashWarThresh = aliveCount >= 5 ? aliveCount : 4;
    let nextEra = WorldEra.AGE_OF_LEGENDS;
    if (totalPlague > 220 || activeWars >= ashWarThresh) {
      nextEra = WorldEra.AGE_OF_ASH;
    } else if (avgDec >= 1 || avgWe >= 12) {
      nextEra = WorldEra.TWILIGHT;
    } else if (avgProsp >= 2800 && activeWars * 3 <= aliveCount * 2) {
      nextEra = WorldEra.GOLDEN_AGE;
    }

    if (nextEra !== curEra && eraTicks >= eraPulse * 3) {
      state.setEraId(nextEra);
      state.setEraTicks(0);
      emitMilestoneEvent(
        state,
        this.events,
        this._lastFactionEvent,
        EventType.ERA_SHIFT,
        13,
        CauseTag.NONE,
        FACTION_NONE,
        FACTION_NONE,
        REGION_WORLDWIDE,
        nextEra,
        curEra
      );
    } else {
      state.setEraTicks(eraTicks);
    }
  }

  step() {
    const state = this.state;
    const cfg = this.config;
    const tick = (state.getTick() + 1) >>> 0;
    state.setTick(tick);

    this._stepEconomyAndPlague(tick);
    this._stepFactionEconomyAndClocks(tick);
    this._stepWarSieges();

    // Season rotation clock (biased by external relative die temperature delta when available)
    const anti = cfg.anti_stagnation;
    const nextSeasonTicks = state.getSeasonTicks() + 1;
    if (nextSeasonTicks >= anti.season_duration_ticks) {
      state.setSeasonTicks(0);
      const curSeason = state.getGlobalSeason();
      const tempDelta = state.getTempDeltaC();
      let nextSeason = (curSeason + 1) % 5;
      if (tempDelta >= 4 && curSeason !== GlobalSeason.SUN_DROUGHT) {
        nextSeason = GlobalSeason.SUN_DROUGHT;
      } else if (tempDelta <= -4 && curSeason !== GlobalSeason.ICE) {
        nextSeason = GlobalSeason.ICE;
      }
      state.setGlobalSeason(nextSeason);
      emitMilestoneEvent(
        state,
        this.events,
        this._lastFactionEvent,
        EventType.SEASON_SHIFT,
        5,
        CauseTag.NONE,
        FACTION_NONE,
        FACTION_NONE,
        REGION_WORLDWIDE,
        nextSeason,
        tick & 0x7FFF
      );
    } else {
      state.setSeasonTicks(nextSeasonTicks);
    }

    // Tick 4: Fuzzy AI Decision Pulse
    if (tick % cfg.ai.decision_pulse_ticks === 0) {
      for (let f = 0; f < FACTION_COUNT; f++) {
        if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
        for (let cd = 0; cd < 8; cd++) {
          const curCd = state.getFactionActionCd(f, cd);
          if (curCd > 0) {
            state.setFactionActionCd(f, cd, curCd - 1);
          }
        }
        for (let p = 0; p < FACTION_COUNT; p++) {
          const tf = state.getDiplomacyTruceFlags(f, p);
          const truce = tf & DiplomacyTruceFlags.TRUCE_MASK;
          if ((tf & DiplomacyTruceFlags.AT_WAR) === 0 && truce > 0) {
            state.setDiplomacyTruceFlags(f, p, (tf & ~DiplomacyTruceFlags.TRUCE_MASK) | (truce - 1));
          }
        }
        runFactionDecisionPulse(this, f);
      }
    }

    // Tick 12: Internal Politics, Culture & Anti-Stagnation
    if (tick % anti.politics_pulse_ticks === 0) {
      this._stepPoliticsPulse();
    }

    // Tick 120: Era & Age Pulse
    if (tick % anti.era_pulse_ticks === 0) {
      this._stepEraPulse();
    }

    this.prng.saveToWorldState(state);

    if (this._archipelago !== null && !this._archipelago.isCatchingUp) {
      this._archipelago.onTick();
    }
  }

  /**
   * A wake after power loss: longNightCount = max(current, count) plus a LONG_NIGHT
   * event. Mirrors SimEngine::apply_long_night; replays apply it for every
   * LONG_NIGHT event on the tape, so it is idempotent.
   */
  applyLongNight(count, resetReason = 0) {
    const c = count & 0xFF;
    if (c > this.state.getLongNightCount()) {
      this.state.setLongNightCount(c);
    }
    emitMilestoneEvent(
      this.state,
      this.events,
      this._lastFactionEvent,
      EventType.LONG_NIGHT,
      11,
      CauseTag.NONE,
      FACTION_NONE,
      FACTION_NONE,
      REGION_WORLDWIDE,
      c,
      resetReason | 0
    );
  }

  mixEntropy(wordU32) {
    this.prng.mixEntropy(wordU32 >>> 0);
    this.prng.saveToWorldState(this.state);
  }

  runTicks(n) {
    const count = n >>> 0;
    for (let i = 0; i < count; i++) {
      this.step();
    }
    return this.state.updateCrc32();
  }
}
