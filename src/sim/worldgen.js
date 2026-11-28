import {
  REGION_COUNT,
  FACTION_COUNT,
  REGION_UNOWNED,
  FACTION_NONE,
  PORTAL_UNPAIRED,
  RegionBiomeFlags,
  FactionAliveFlags,
  BiomeType,
  ResourceType,
  WorldEra,
  GlobalSeason,
} from './constants.js';

// Preallocated module-level scratch buffers so worldgen performs zero heap allocations.
const _xs = new Int16Array(REGION_COUNT);
const _ys = new Int16Array(REGION_COUNT);
const _flags = new Uint8Array(REGION_COUNT);
const _biomes = new Uint8Array(REGION_COUNT);
const _visited = new Uint8Array(REGION_COUNT);
const _queue = new Uint8Array(REGION_COUNT);
const _capitals = new Int16Array(FACTION_COUNT);
const _portals = new Int16Array(8);
const _coastList = new Uint8Array(REGION_COUNT);

function distSq(x1, y1, x2, y2) {
  const dx = (x1 | 0) - (x2 | 0);
  const dy = (y1 | 0) - (y2 | 0);
  return (Math.imul(dx, dx) + Math.imul(dy, dy)) | 0;
}

function bfsMarkConnected(stateView, startNode) {
  _visited.fill(0);
  let head = 0;
  let tail = 0;
  _visited[startNode] = 1;
  _queue[tail++] = startNode;

  while (head < tail) {
    const u = _queue[head++];
    let lo = stateView.getRegionAdjMaskLo(u) >>> 0;
    while (lo !== 0) {
      const bit = 31 - Math.clz32((lo & -lo) >>> 0);
      lo = (lo & (lo - 1)) >>> 0;
      if (_visited[bit] === 0) {
        _visited[bit] = 1;
        _queue[tail++] = bit;
      }
    }
    let hi = stateView.getRegionAdjMaskHi(u) >>> 0;
    while (hi !== 0) {
      const bit = 32 + (31 - Math.clz32((hi & -hi) >>> 0));
      hi = (hi & (hi - 1)) >>> 0;
      if (_visited[bit] === 0) {
        _visited[bit] = 1;
        _queue[tail++] = bit;
      }
    }
  }
  return tail;
}

/**
 * Generate a deterministic 48-province island continent and 6-10 starting factions.
 * Pure 32-bit integer arithmetic; zero floating-point math.
 */
export function generateWorld(stateView, prng, config, seed, boardId = 0x54430001) {
  const s = seed >>> 0;
  stateView.reset();
  stateView.setWorldSeed(s);
  stateView.setBoardId(boardId >>> 0);
  stateView.setTick(0);
  stateView.setEraId(WorldEra.AGE_OF_LEGENDS);
  stateView.setGlobalSeason(GlobalSeason.PLENTY);
  stateView.setEraTicks(0);
  stateView.setSeasonTicks(0);
  stateView.setStorytellerChaos(128);
  stateView.setWorldAgeHr(0);
  stateView.setTotalAnnals(0);

  prng.seedFromU32(s);

  _flags.fill(0);
  _biomes.fill(0);

  // 1. 48 Blue-Noise / Jittered 8x6 Grid Points inside [75..925] x [75..925]
  const minDistSq = 8100; // 90^2
  for (let gy = 0; gy < 6; gy++) {
    for (let gx = 0; gx < 8; gx++) {
      const r = gy * 8 + gx;
      const cellX = 75 + gx * 106;
      const cellY = 75 + gy * 141;
      let bestX = cellX + 53;
      let bestY = cellY + 70;
      let bestMinD2 = -1;
      let accepted = false;

      for (let attempt = 0; attempt < 32; attempt++) {
        const cx = cellX + 8 + prng.nextBounded(90);
        const cy = cellY + 10 + prng.nextBounded(121);

        let localMinD2 = 0x7FFFFFFF;
        for (let prev = 0; prev < r; prev++) {
          const d2 = distSq(cx, cy, _xs[prev], _ys[prev]);
          if (d2 < localMinD2) {
            localMinD2 = d2;
          }
        }

        if (r === 0 || localMinD2 >= minDistSq) {
          bestX = cx;
          bestY = cy;
          accepted = true;
          break;
        }
        if (localMinD2 > bestMinD2) {
          bestMinD2 = localMinD2;
          bestX = cx;
          bestY = cy;
        }
      }

      if (!accepted && bestMinD2 < 0) {
        bestX = cellX + 53;
        bestY = cellY + 70;
      }

      _xs[r] = bestX;
      _ys[r] = bestY;
      stateView.setRegionCoordX(r, bestX);
      stateView.setRegionCoordY(r, bestY);

      if (gx === 0 || gx === 7 || gy === 0 || gy === 5) {
        _flags[r] |= RegionBiomeFlags.COAST;
      }
    }
  }

  // 2. Planar Gabriel Graph Edges (symmetric, zero self-loops)
  for (let u = 0; u < REGION_COUNT; u++) {
    const ux = _xs[u];
    const uy = _ys[u];
    for (let v = u + 1; v < REGION_COUNT; v++) {
      const vx = _xs[v];
      const vy = _ys[v];
      let isGabriel = true;
      for (let w = 0; w < REGION_COUNT; w++) {
        if (w === u || w === v) {
          continue;
        }
        const wx = _xs[w];
        const wy = _ys[w];
        const dot = Math.imul(wx - ux, wx - vx) + Math.imul(wy - uy, wy - vy);
        if (dot < 0) {
          isGabriel = false;
          break;
        }
      }
      if (isGabriel) {
        stateView.setRegionNeighbor(u, v, true);
        stateView.setRegionNeighbor(v, u, true);
      }
    }
  }

  // Verify 100% single-component connectivity via integer BFS
  while (bfsMarkConnected(stateView, 0) < REGION_COUNT) {
    let bestU = 0;
    let bestV = 0;
    let bestD2 = 0x7FFFFFFF;
    for (let u = 0; u < REGION_COUNT; u++) {
      if (_visited[u] === 0) continue;
      for (let v = 0; v < REGION_COUNT; v++) {
        if (_visited[v] !== 0) continue;
        const d2 = distSq(_xs[u], _ys[u], _xs[v], _ys[v]);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestU = u;
          bestV = v;
        }
      }
    }
    stateView.setRegionNeighbor(bestU, bestV, true);
    stateView.setRegionNeighbor(bestV, bestU, true);
  }

  // 3. Coastal Portals (4..6 spaced coastal nodes)
  let coastCount = 0;
  for (let r = 0; r < REGION_COUNT; r++) {
    if ((_flags[r] & RegionBiomeFlags.COAST) !== 0) {
      _coastList[coastCount++] = r;
    }
  }
  const numPortals = 4 + prng.nextBounded(3); // 4..6
  const firstPortal = _coastList[prng.nextBounded(coastCount)];
  _portals[0] = firstPortal;
  _flags[firstPortal] |= RegionBiomeFlags.PORTAL;

  for (let p = 1; p < numPortals; p++) {
    let bestNode = -1;
    let bestScore = -1;
    for (let ci = 0; ci < coastCount; ci++) {
      const cand = _coastList[ci];
      if ((_flags[cand] & RegionBiomeFlags.PORTAL) !== 0) continue;
      let minD2 = 0x7FFFFFFF;
      for (let q = 0; q < p; q++) {
        const d2 = distSq(_xs[cand], _ys[cand], _xs[_portals[q]], _ys[_portals[q]]);
        if (d2 < minD2) minD2 = d2;
      }
      if (minD2 > bestScore) {
        bestScore = minD2;
        bestNode = cand;
      }
    }
    if (bestNode >= 0) {
      _portals[p] = bestNode;
      _flags[bestNode] |= RegionBiomeFlags.PORTAL;
    }
  }

  // 4. Mountain Clusters (2..3 interior seeds + 1..2 neighbors)
  const mtnSeeds = 2 + prng.nextBounded(2);
  for (let m = 0; m < mtnSeeds; m++) {
    const gx = 1 + prng.nextBounded(6);
    const gy = 1 + prng.nextBounded(4);
    const seedNode = gy * 8 + gx;
    _flags[seedNode] |= RegionBiomeFlags.MTN;
    let added = 0;
    for (let n = 0; n < REGION_COUNT && added < 2; n++) {
      if (stateView.hasRegionNeighbor(seedNode, n) && (_flags[n] & RegionBiomeFlags.COAST) === 0) {
        if (prng.nextBounded(2) === 0 || added === 0) {
          _flags[n] |= RegionBiomeFlags.MTN;
          added++;
        }
      }
    }
  }

  // 5. Interior-to-Coast River Chains (2..3 rivers)
  const numRivers = 2 + prng.nextBounded(2);
  for (let rv = 0; rv < numRivers; rv++) {
    let cur = (1 + prng.nextBounded(4)) * 8 + (1 + prng.nextBounded(6));
    // Prefer starting from a mountain node if found
    for (let probe = 0; probe < 12; probe++) {
      const cand = (1 + prng.nextBounded(4)) * 8 + (1 + prng.nextBounded(6));
      if ((_flags[cand] & RegionBiomeFlags.MTN) !== 0) {
        cur = cand;
        break;
      }
    }
    _flags[cur] |= RegionBiomeFlags.RIVER;
    for (let step = 0; step < 6; step++) {
      if ((_flags[cur] & RegionBiomeFlags.COAST) !== 0) {
        break;
      }
      let nextBest = -1;
      let bestDistFromCenter = distSq(_xs[cur], _ys[cur], 500, 500);
      for (let n = 0; n < REGION_COUNT; n++) {
        if (!stateView.hasRegionNeighbor(cur, n)) continue;
        const d2 = distSq(_xs[n], _ys[n], 500, 500);
        if (d2 > bestDistFromCenter) {
          bestDistFromCenter = d2;
          nextBest = n;
        }
      }
      if (nextBest < 0) break;
      cur = nextBest;
      _flags[cur] |= RegionBiomeFlags.RIVER;
    }
  }

  // 6. Biomes, Resources & Region Base Stats
  for (let r = 0; r < REGION_COUNT; r++) {
    const f = _flags[r];
    const x = _xs[r];
    const y = _ys[r];
    let biome;
    if ((f & RegionBiomeFlags.MTN) !== 0) {
      biome = prng.nextBounded(2) === 0 ? BiomeType.HIGHLANDS : BiomeType.HILLS;
    } else if (y < 230) {
      biome = prng.nextBounded(3) === 0 ? BiomeType.FOREST : BiomeType.TUNDRA;
    } else if (y > 760 && (f & RegionBiomeFlags.RIVER) === 0) {
      biome = prng.nextBounded(3) === 0 ? BiomeType.PLAINS : BiomeType.DESERT;
    } else if ((f & RegionBiomeFlags.RIVER) !== 0 && x > 280 && x < 720 && prng.nextBounded(3) === 0) {
      biome = BiomeType.SWAMP;
    } else {
      const roll = prng.nextBounded(10);
      biome = roll < 4 ? BiomeType.PLAINS : roll < 8 ? BiomeType.FOREST : BiomeType.HILLS;
    }
    _biomes[r] = biome;

    let res;
    const rRoll = prng.nextBounded(10);
    if ((f & RegionBiomeFlags.COAST) !== 0 && rRoll < 4) {
      res = ResourceType.FISH;
    } else if ((f & RegionBiomeFlags.MTN) !== 0) {
      res = rRoll < 4 ? ResourceType.IRON : rRoll < 7 ? ResourceType.GOLD : ResourceType.STONE;
    } else if (biome === BiomeType.FOREST) {
      res = rRoll < 5 ? ResourceType.TIMBER : rRoll < 8 ? ResourceType.SPICE : ResourceType.GRAIN;
    } else if (biome === BiomeType.DESERT) {
      res = rRoll < 4 ? ResourceType.SPICE : rRoll < 7 ? ResourceType.GOLD : ResourceType.STONE;
    } else {
      res = rRoll < 5 ? ResourceType.GRAIN : rRoll < 7 ? ResourceType.TIMBER : rRoll < 9 ? ResourceType.IRON : ResourceType.GOLD;
    }

    const pop = prng.nextRange(1500, 4500);
    const prosp = prng.nextRange(1000, 3000);
    const fortBase = (f & RegionBiomeFlags.MTN) !== 0 ? 25 : 10;
    const fort = fortBase + prng.nextBounded(21);
    const garrison = prng.nextRange(20, 60);

    stateView.setRegionBiomeFlags(r, (biome & RegionBiomeFlags.BIOME_MASK) | (f & 0xF0));
    stateView.setRegionResourceType(r, res);
    stateView.setRegionPopulation(r, pop);
    stateView.setRegionProsperity(r, prosp);
    stateView.setRegionFortification(r, fort);
    stateView.setRegionGarrison(r, garrison);
    stateView.setRegionDepletion(r, 0);
    stateView.setRegionPlagueLoad(r, 0);
    stateView.setRegionUnrest(r, 0);
    stateView.setRegionSeparatism(r, 0);
    stateView.setRegionClimateMod(r, 0);
    stateView.setRegionOwnerId(r, REGION_UNOWNED);
    stateView.setRegionCoreOwnerId(r, REGION_UNOWNED);
    stateView.setRegionPortalPeerIdx(r, PORTAL_UNPAIRED);
    for (let axis = 0; axis < 4; axis++) {
      stateView.setRegionCulture(r, axis, prng.nextBounded(8));
    }
  }

  // 7. Initial 6..8 Factions via greedy farthest-point capital placement
  for (let slot = 0; slot < 4; slot++) {
    stateView.setLandmarkRegion(slot, REGION_UNOWNED);
    stateView.setLandmarkKind(slot, 0);
    stateView.setLandmarkFounder(slot, FACTION_NONE);
    stateView.setLandmarkStreak(slot, 0);
  }
  stateView.setTempDeltaC(0);
  stateView.setLongNightCount(0);

  const numInit = 6 + prng.nextBounded(3);
  const firstCap = prng.nextBounded(REGION_COUNT);
  _capitals[0] = firstCap;

  for (let f = 1; f < numInit; f++) {
    let bestR = -1;
    let bestMinD2 = -1;
    for (let r = 0; r < REGION_COUNT; r++) {
      let taken = false;
      for (let q = 0; q < f; q++) {
        if (_capitals[q] === r) {
          taken = true;
          break;
        }
      }
      if (taken) continue;

      let minD2 = 0x7FFFFFFF;
      for (let q = 0; q < f; q++) {
        const c = _capitals[q];
        const d2 = distSq(_xs[r], _ys[r], _xs[c], _ys[c]);
        if (d2 < minD2) minD2 = d2;
      }
      if (minD2 > bestMinD2) {
        bestMinD2 = minD2;
        bestR = r;
      }
    }
    _capitals[f] = bestR;
  }

  const hegemonLives = config.anti_stagnation.hegemon_initial_lives;

  for (let f = 0; f < numInit; f++) {
    const cap = _capitals[f];
    stateView.setRegionOwnerId(cap, f);
    stateView.setRegionCoreOwnerId(cap, f);
    stateView.setRegionFortification(cap, stateView.getRegionFortification(cap) + 15);
    stateView.setRegionGarrison(cap, stateView.getRegionGarrison(cap) + 25);

    stateView.setFactionAliveFlags(f, FactionAliveFlags.ALIVE);
    stateView.setFactionCapitalRegion(f, cap);
    stateView.setFactionTreasury(f, prng.nextRange(400, 1200));
    stateView.setFactionManpower(f, prng.nextRange(500, 1500));
    stateView.setFactionRenown(f, prng.nextRange(15, 60));
    stateView.setFactionPeaceTicks(f, 0);
    stateView.setFactionWarTicks(f, 0);
    stateView.setFactionNameSeed(f, prng.nextU32() & 0xFFFF);
    stateView.setFactionRulerNameSeed(f, prng.nextU32() & 0xFFFF);
    stateView.setFactionEraScore(f, 0);
    stateView.setFactionTechLevel(f, prng.nextRange(8, 20));
    stateView.setFactionDecadence(f, prng.nextRange(0, 15));
    stateView.setFactionWarExhaustion(f, 0);
    stateView.setFactionLegitimacy(f, prng.nextRange(160, 220));
    stateView.setFactionRulerAge(f, prng.nextRange(18, 38));
    stateView.setFactionRulerMaxAge(f, prng.nextRange(55, 85));
    stateView.setFactionHegemonLives(f, hegemonLives);
    stateView.setFactionColorHue(f, (((f * 256) / numInit) | 0) & 0xFF);
    stateView.setFactionIdeology(f, prng.nextBounded(8));
    stateView.setFactionDynastyGen(f, 1);
    stateView.setFactionActiveCoalitionTarget(f, FACTION_NONE);
    stateView.setFactionRecentUprisingCd(f, 0);

    for (let t = 0; t < 8; t++) {
      stateView.setFactionTrait(f, t, prng.nextRange(-80, 80));
    }
    for (let a = 0; a < 6; a++) {
      stateView.setFactionBanditBias(f, a, 0);
    }
    for (let cd = 0; cd < 8; cd++) {
      stateView.setFactionActionCd(f, cd, 0);
    }
    for (let axis = 0; axis < 4; axis++) {
      const cVal = prng.nextBounded(8);
      stateView.setFactionCulture(f, axis, cVal);
      stateView.setRegionCulture(cap, axis, cVal);
    }
  }

  // Assign 1-2 adjacent unowned provinces to each faction
  for (let f = 0; f < numInit; f++) {
    const cap = _capitals[f];
    const targetExtra = 1 + prng.nextBounded(2);
    let granted = 0;
    for (let n = 0; n < REGION_COUNT && granted < targetExtra; n++) {
      if (!stateView.hasRegionNeighbor(cap, n)) continue;
      if (stateView.getRegionOwnerId(n) !== REGION_UNOWNED) continue;
      // Leave at least one hop gap between rival capitals when possible
      let nearOtherCap = false;
      for (let q = 0; q < numInit; q++) {
        if (q !== f && _capitals[q] === n) {
          nearOtherCap = true;
          break;
        }
      }
      if (nearOtherCap) continue;
      stateView.setRegionOwnerId(n, f);
      stateView.setRegionCoreOwnerId(n, f);
      for (let axis = 0; axis < 4; axis++) {
        stateView.setRegionCulture(n, axis, stateView.getFactionCulture(f, axis));
      }
      granted++;
    }
  }

  // Initialize bilateral opinions (-15..+15) and zero diplomacy slots
  for (let f = 0; f < FACTION_COUNT; f++) {
    for (let peer = 0; peer < FACTION_COUNT; peer++) {
      stateView.setDiplomacyGrudge(f, peer, 0);
      stateView.setDiplomacyAeThreat(f, peer, 0);
      stateView.setDiplomacyTruceFlags(f, peer, 0);
      if (f === peer || f >= numInit || peer >= numInit) {
        stateView.setDiplomacyOpinion(f, peer, 0);
      } else {
        stateView.setDiplomacyOpinion(f, peer, prng.nextRange(-15, 15));
      }
    }
  }

  // Count owned regions per faction
  for (let f = 0; f < FACTION_COUNT; f++) {
    let count = 0;
    if (f < numInit) {
      for (let r = 0; r < REGION_COUNT; r++) {
        if (stateView.getRegionOwnerId(r) === f) count++;
      }
    }
    stateView.setFactionNumRegions(f, count);
  }
  stateView.setActiveFactions(numInit);

  prng.saveToWorldState(stateView);
  stateView.updateCrc32();
}
