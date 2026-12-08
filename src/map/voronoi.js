import {
  REGION_COUNT,
  FACTION_COUNT,
  REGION_UNOWNED,
  RegionBiomeFlags,
  FactionAliveFlags,
  BiomeType,
} from '../sim/constants.js';

const OCEAN_RING_COUNT = 20;
const EPS = 1e-7;

const BIOME_FILLS = Object.freeze({
  [BiomeType.PLAINS]: '#8d9973',
  [BiomeType.FOREST]: '#4d6b4c',
  [BiomeType.HILLS]: '#857c66',
  [BiomeType.DESERT]: '#b59d70',
  [BiomeType.TUNDRA]: '#85969c',
  [BiomeType.SWAMP]: '#53695d',
  [BiomeType.HIGHLANDS]: '#746f6a',
});

function orient2d(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/**
 * Exact 2D circumcircle test for a strictly CCW triangle (a, b, c).
 * Returns true if point p lies strictly inside the circumcircle of (a, b, c).
 */
function inCircumcircleCCW(ax, ay, bx, by, cx, cy, px, py) {
  const adx = ax - px;
  const ady = ay - py;
  const bdx = bx - px;
  const bdy = by - py;
  const cdx = cx - px;
  const cdy = cy - py;

  const abdet = adx * bdy - bdx * ady;
  const bcdet = bdx * cdy - cdx * bdy;
  const cadet = cdx * ady - adx * cdy;

  const alift = adx * adx + ady * ady;
  const blift = bdx * bdx + bdy * bdy;
  const clift = cdx * cdx + cdy * cdy;

  return alift * bcdet + blift * cadet + clift * abdet > EPS;
}

function buildOceanBoundaryRing() {
  // 20-point perimeter ring around [-80..1080] with slight deterministic radial offset
  // so no 3 boundary points are collinear and no 4 are cocircular.
  const pts = [];
  const perSide = OCEAN_RING_COUNT / 4; // 5 per side
  const minC = -80;
  const maxC = 1080;
  const span = maxC - minC;

  for (let i = 0; i < OCEAN_RING_COUNT; i++) {
    const side = (i / perSide) | 0;
    const t = (i % perSide) / perSide;
    const jitter = ((i % 2 === 0 ? 1 : -1) * (5 + ((i * 7) % 9)));
    let x = 0;
    let y = 0;
    if (side === 0) {
      x = minC + t * span;
      y = minC + jitter;
    } else if (side === 1) {
      x = maxC + jitter;
      y = minC + t * span;
    } else if (side === 2) {
      x = maxC - t * span;
      y = maxC + jitter;
    } else {
      x = minC + jitter;
      y = maxC - t * span;
    }
    pts.push({ x, y, isOcean: true, regionId: -1 });
  }
  return pts;
}

function triangulateBowyerWatson(points) {
  const n = points.length;
  // Super-triangle strictly containing [-500..1500]^2
  const st0 = n;
  const st1 = n + 1;
  const st2 = n + 2;
  const allPts = points.slice();
  allPts.push(
    { x: -3500, y: -3500, isOcean: true, regionId: -1 },
    { x: 4500, y: -3500, isOcean: true, regionId: -1 },
    { x: 500, y: 5500, isOcean: true, regionId: -1 }
  );

  // Ensure super-triangle is CCW in standard Cartesian coordinates
  if (
    orient2d(
      allPts[st0].x,
      allPts[st0].y,
      allPts[st1].x,
      allPts[st1].y,
      allPts[st2].x,
      allPts[st2].y
    ) < 0
  ) {
    const tmp = allPts[st1];
    allPts[st1] = allPts[st2];
    allPts[st2] = tmp;
  }

  let triangles = [{ a: st0, b: st1, c: st2 }];

  for (let pIdx = 0; pIdx < n; pIdx++) {
    const p = allPts[pIdx];
    const badIndices = [];

    for (let t = 0; t < triangles.length; t++) {
      const tri = triangles[t];
      const pa = allPts[tri.a];
      const pb = allPts[tri.b];
      const pc = allPts[tri.c];
      if (inCircumcircleCCW(pa.x, pa.y, pb.x, pb.y, pc.x, pc.y, p.x, p.y)) {
        badIndices.push(t);
      }
    }

    if (badIndices.length === 0) {
      continue;
    }

    const badSet = new Set(badIndices);
    const edgeCounts = new Map();
    const edgeDirs = new Map();

    for (let bi = 0; bi < badIndices.length; bi++) {
      const tri = triangles[badIndices[bi]];
      const edges = [
        [tri.a, tri.b],
        [tri.b, tri.c],
        [tri.c, tri.a],
      ];
      for (let e = 0; e < 3; e++) {
        const u = edges[e][0];
        const v = edges[e][1];
        const lo = u < v ? u : v;
        const hi = u < v ? v : u;
        const key = lo * (n + 3) + hi;
        edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
        edgeDirs.set(key, [u, v]);
      }
    }

    const nextTriangles = [];
    for (let t = 0; t < triangles.length; t++) {
      if (!badSet.has(t)) {
        nextTriangles.push(triangles[t]);
      }
    }

    for (const [key, count] of edgeCounts.entries()) {
      if (count !== 1) continue;
      const [u, v] = edgeDirs.get(key);
      const pu = allPts[u];
      const pv = allPts[v];
      const cross = orient2d(pu.x, pu.y, pv.x, pv.y, p.x, p.y);
      if (cross > EPS) {
        nextTriangles.push({ a: u, b: v, c: pIdx });
      } else if (cross < -EPS) {
        nextTriangles.push({ a: v, b: u, c: pIdx });
      }
    }

    triangles = nextTriangles;
  }

  // Strip triangles referencing super-triangle vertices
  const finalTriangles = [];
  for (let t = 0; t < triangles.length; t++) {
    const tri = triangles[t];
    if (tri.a >= n || tri.b >= n || tri.c >= n) continue;
    const pa = allPts[tri.a];
    const pb = allPts[tri.b];
    const pc = allPts[tri.c];
    finalTriangles.push({
      id: finalTriangles.length,
      a: tri.a,
      b: tri.b,
      c: tri.c,
      cx: (pa.x + pb.x + pc.x) / 3,
      cy: (pa.y + pb.y + pc.y) / 3,
    });
  }

  return finalTriangles;
}

/**
 * Ray-casting even-odd point-in-polygon test.
 * @param {number} x
 * @param {number} y
 * @param {Array<{x: number, y: number}>} polygon
 * @returns {boolean}
 */
export function pointInPolygon(x, y, polygon) {
  if (!polygon || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Pick the land province (0..47) at map coordinates (x, y), or -1 if outside/ocean.
 * @param {ReturnType<typeof buildIslandMesh>} mesh
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
export function pickRegionAt(mesh, x, y) {
  if (!mesh || !mesh.cells) return -1;
  for (let i = 0; i < mesh.cells.length; i++) {
    const cell = mesh.cells[i];
    if (pointInPolygon(x, y, cell.polygon)) {
      return cell.regionId;
    }
  }
  return -1;
}

/**
 * Compare a previous 48-byte owner_id Uint8Array snapshot against current stateView.
 * @param {Uint8Array} prevOwnersUint8
 * @param {import('../sim/state.js').WorldStateView} stateView
 */
export function computeMapDiff(prevOwnersUint8, stateView) {
  const changedMask = new Uint8Array(REGION_COUNT);
  const changes = [];
  let flippedCount = 0;

  for (let r = 0; r < REGION_COUNT; r++) {
    const prevOwner = prevOwnersUint8 ? prevOwnersUint8[r] : REGION_UNOWNED;
    const nextOwner = stateView.getRegionOwnerId(r);
    if (prevOwner !== nextOwner) {
      changedMask[r] = 1;
      flippedCount++;
      changes.push({ regionId: r, prevOwner, nextOwner });
    }
  }

  return { flippedCount, changes, changedMask };
}

/**
 * Build the 48-province barycentric centroid-dual mesh, dissolved border dualEdges,
 * and downhill drainage rivers strictly from WorldStateView getters.
 * @param {import('../sim/state.js').WorldStateView} stateView
 */
export function buildIslandMesh(stateView) {
  const points = [];
  const landMeta = [];

  for (let r = 0; r < REGION_COUNT; r++) {
    let x = stateView.getRegionCoordX(r);
    let y = stateView.getRegionCoordY(r);
    const biomeFlags = stateView.getRegionBiomeFlags(r);

    // Guard against exact duplicate coordinates in synthetic tests
    for (let prev = 0; prev < points.length; prev++) {
      const dx = x - points[prev].x;
      const dy = y - points[prev].y;
      if (dx * dx + dy * dy < 1e-4) {
        x += ((r % 3) - 1) * 0.5 + 0.25;
        y += (((r + 1) % 3) - 1) * 0.5 + 0.25;
      }
    }

    points.push({ x, y, isOcean: false, regionId: r });
    landMeta.push({
      regionId: r,
      x,
      y,
      biomeFlags,
      biome: biomeFlags & RegionBiomeFlags.BIOME_MASK,
      isCoast: (biomeFlags & RegionBiomeFlags.COAST) !== 0,
      isMountain: (biomeFlags & RegionBiomeFlags.MTN) !== 0,
      isRiver: (biomeFlags & RegionBiomeFlags.RIVER) !== 0,
      isPortal: (biomeFlags & RegionBiomeFlags.PORTAL) !== 0,
    });
  }

  const oceanPts = buildOceanBoundaryRing();
  for (let i = 0; i < oceanPts.length; i++) {
    points.push(oceanPts[i]);
  }

  const totalPoints = points.length;
  const triangles = triangulateBowyerWatson(points);

  // Map vertex -> incident triangles
  const incident = Array.from({ length: totalPoints }, () => []);
  for (let t = 0; t < triangles.length; t++) {
    const tri = triangles[t];
    incident[tri.a].push(tri);
    incident[tri.b].push(tri);
    incident[tri.c].push(tri);
  }

  // Construct closed centroid-dual polygon for each of the 48 land provinces
  const cells = [];
  for (let r = 0; r < REGION_COUNT; r++) {
    const seed = points[r];
    const tris = incident[r].slice();
    tris.sort((t1, t2) => {
      const a1 = Math.atan2(t1.cy - seed.y, t1.cx - seed.x);
      const a2 = Math.atan2(t2.cy - seed.y, t2.cx - seed.x);
      return a1 - a2;
    });

    const polygon = tris.map((tri) => ({ x: tri.cx, y: tri.cy }));
    const meta = landMeta[r];
    cells.push({
      regionId: r,
      x: meta.x,
      y: meta.y,
      polygon,
      biomeFlags: meta.biomeFlags,
      isCoast: meta.isCoast,
      isMountain: meta.isMountain,
      isRiver: meta.isRiver,
      isPortal: meta.isPortal,
    });
  }

  // Build dualEdges linking adjacent cells across shared Delaunay edges
  const edgeToTris = new Map();
  for (let t = 0; t < triangles.length; t++) {
    const tri = triangles[t];
    const pairs = [
      [tri.a, tri.b],
      [tri.b, tri.c],
      [tri.c, tri.a],
    ];
    for (let i = 0; i < 3; i++) {
      const u = pairs[i][0];
      const v = pairs[i][1];
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = lo * totalPoints + hi;
      let list = edgeToTris.get(key);
      if (!list) {
        list = [];
        edgeToTris.set(key, list);
      }
      list.push(tri.id);
    }
  }

  const dualEdges = [];
  const triAdj = Array.from({ length: triangles.length }, () => []);

  for (const [key, tList] of edgeToTris.entries()) {
    if (tList.length !== 2) continue;
    const a = (key / totalPoints) | 0;
    const b = key % totalPoints;
    if (a >= REGION_COUNT && b >= REGION_COUNT) continue;

    const tA = triangles[tList[0]];
    const tB = triangles[tList[1]];
    const isCoast = a >= REGION_COUNT || b >= REGION_COUNT;
    const isNeighborAdj =
      !isCoast && stateView.hasRegionNeighbor(a, b);

    const edgeIdx = dualEdges.length;
    dualEdges.push({
      a,
      b,
      tA: tA.id,
      tB: tB.id,
      x1: tA.cx,
      y1: tA.cy,
      x2: tB.cx,
      y2: tB.cy,
      isCoast,
      isNeighborAdj,
    });

    triAdj[tA.id].push({ to: tB.id, edgeIdx });
    triAdj[tB.id].push({ to: tA.id, edgeIdx });
  }

  // Compute vertex & triangle centroid elevations for downhill drainage rivers
  const ptElev = new Float64Array(totalPoints);
  for (let r = 0; r < REGION_COUNT; r++) {
    const m = landMeta[r];
    const dx = m.x - 500;
    const dy = m.y - 500;
    const centralness = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 620);
    let e = 1.2 + centralness * 2.2;
    if (m.isCoast) e -= 0.9;
    if (m.isMountain) e += 3.0;
    if (m.biome === BiomeType.HIGHLANDS) e += 1.2;
    else if (m.biome === BiomeType.HILLS) e += 0.6;
    if (m.isRiver) e -= 0.35;
    ptElev[r] = Math.max(0.2, e);
  }
  for (let i = REGION_COUNT; i < totalPoints; i++) {
    ptElev[i] = 0;
  }

  const triElev = new Float64Array(triangles.length);
  const triTouchesOcean = new Uint8Array(triangles.length);
  const triTouchesRiver = new Uint8Array(triangles.length);
  for (let t = 0; t < triangles.length; t++) {
    const tri = triangles[t];
    triElev[t] = (ptElev[tri.a] + ptElev[tri.b] + ptElev[tri.c]) / 3;
    if (tri.a >= REGION_COUNT || tri.b >= REGION_COUNT || tri.c >= REGION_COUNT) {
      triTouchesOcean[t] = 1;
    }
    if (
      (tri.a < REGION_COUNT && landMeta[tri.a].isRiver) ||
      (tri.b < REGION_COUNT && landMeta[tri.b].isRiver) ||
      (tri.c < REGION_COUNT && landMeta[tri.c].isRiver)
    ) {
      triTouchesRiver[t] = 1;
    }
  }

  // Trace drainage rivers along dual edges from MTN/RIVER interior provinces to COAST/ocean
  const rivers = [];
  const drainedTris = new Set();
  const sourceRegions = [];
  for (let r = 0; r < REGION_COUNT; r++) {
    const m = landMeta[r];
    if (!m.isCoast && (m.isMountain || m.isRiver)) {
      sourceRegions.push(r);
    }
  }
  // Prefer MTN+RIVER sources first, then MTN, then interior RIVER
  sourceRegions.sort((r1, r2) => {
    const m1 = landMeta[r1];
    const m2 = landMeta[r2];
    const s1 = (m1.isMountain ? 2 : 0) + (m1.isRiver ? 1 : 0);
    const s2 = (m2.isMountain ? 2 : 0) + (m2.isRiver ? 1 : 0);
    if (s2 !== s1) return s2 - s1;
    return ptElev[r2] - ptElev[r1];
  });

  for (let si = 0; si < sourceRegions.length && rivers.length < 6; si++) {
    const r = sourceRegions[si];
    const tris = incident[r];
    if (!tris || tris.length === 0) continue;

    // Start from highest-elevation incident triangle not already in a river
    let startTri = null;
    let bestE = -1;
    for (let i = 0; i < tris.length; i++) {
      const tri = tris[i];
      if (drainedTris.has(tri.id)) continue;
      if (triTouchesOcean[tri.id]) continue;
      if (triElev[tri.id] > bestE) {
        bestE = triElev[tri.id];
        startTri = tri;
      }
    }
    if (!startTri) continue;

    const pathTriIds = [startTri.id];
    const pathPts = [{ x: startTri.cx, y: startTri.cy }];
    const localVisited = new Set([startTri.id]);
    let curId = startTri.id;
    let reachedSea = false;

    for (let step = 0; step < 32; step++) {
      if (triTouchesOcean[curId]) {
        reachedSea = true;
        break;
      }
      const neighbors = triAdj[curId];
      let nextId = -1;
      let bestScore = Infinity;

      for (let ni = 0; ni < neighbors.length; ni++) {
        const nb = neighbors[ni];
        if (localVisited.has(nb.to)) continue;
        const edge = dualEdges[nb.edgeIdx];
        const eVal = triElev[nb.to];
        // Strongly prefer downhill, river-adjacent edges, and coastal edges
        let score = eVal;
        if (edge.isCoast) score -= 2.5;
        if (triTouchesOcean[nb.to]) score -= 2.0;
        if (triTouchesRiver[nb.to]) score -= 0.4;
        if (drainedTris.has(nb.to)) score -= 0.15; // allow tributary confluence
        if (score < bestScore) {
          bestScore = score;
          nextId = nb.to;
        }
      }

      if (nextId < 0) break;
      // Enforce net progress toward coast if stuck on a local plateau
      if (triElev[nextId] > triElev[curId] + 0.8 && !triTouchesOcean[nextId]) {
        break;
      }

      const nextTri = triangles[nextId];
      pathTriIds.push(nextId);
      pathPts.push({ x: nextTri.cx, y: nextTri.cy });
      localVisited.add(nextId);
      curId = nextId;

      if (drainedTris.has(nextId)) {
        reachedSea = true;
        break;
      }
      if (triTouchesOcean[nextId]) {
        reachedSea = true;
        break;
      }
    }

    if (pathPts.length >= 2 && reachedSea) {
      for (let k = 0; k < pathTriIds.length; k++) {
        drainedTris.add(pathTriIds[k]);
      }
      rivers.push({
        sourceRegionId: r,
        triangleIds: pathTriIds,
        points: pathPts,
      });
    }
  }

  return {
    cells,
    triangles,
    dualEdges,
    rivers,
    bounds: { width: 1000, height: 1000 },
  };
}

function tracePolygonPath(ctx, polygon) {
  ctx.beginPath();
  ctx.moveTo(polygon[0].x, polygon[0].y);
  for (let i = 1; i < polygon.length; i++) {
    ctx.lineTo(polygon[i].x, polygon[i].y);
  }
  ctx.closePath();
}

function getFactionFillColor(stateView, factionId, biome) {
  const hue = Math.round((stateView.getFactionColorHue(factionId) * 360) / 256);
  const aliveFlags = stateView.getFactionAliveFlags(factionId);
  let sat = 46;
  let light = 54;

  if ((aliveFlags & FactionAliveFlags.GOLDEN_AGE) !== 0) {
    sat = 56;
    light = 58;
  } else if ((aliveFlags & FactionAliveFlags.HEROIC_AGE) !== 0) {
    sat = 58;
    light = 54;
  } else if ((aliveFlags & FactionAliveFlags.DARK_AGE) !== 0) {
    sat = 32;
    light = 44;
  }

  if (biome === BiomeType.DESERT) light += 4;
  else if (biome === BiomeType.FOREST || biome === BiomeType.SWAMP) light -= 4;
  else if (biome === BiomeType.TUNDRA) sat -= 6;

  return `hsl(${hue}, ${sat}%, ${light}%)`;
}

function drawMountainGlyph(ctx, x, y, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.strokeStyle = 'rgba(34, 26, 20, 0.72)';
  ctx.fillStyle = 'rgba(236, 226, 204, 0.45)';
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';

  // Twin peaks
  ctx.beginPath();
  ctx.moveTo(-11, 6);
  ctx.lineTo(-3, -7);
  ctx.lineTo(3, 4);
  ctx.lineTo(8, -4);
  ctx.lineTo(13, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawCapitalStar(ctx, x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#f6d878';
  ctx.strokeStyle = '#241a10';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  const spikes = 5;
  const outer = 6.5;
  const inner = 2.8;
  for (let i = 0; i < spikes * 2; i++) {
    const rad = i % 2 === 0 ? outer : inner;
    const ang = (i * Math.PI) / spikes - Math.PI / 2;
    const px = Math.cos(ang) * rad;
    const py = Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawPortalRing(ctx, x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = '#f2cc6b';
  ctx.lineWidth = 1.8;
  ctx.setLineDash([3, 2]);
  ctx.beginPath();
  ctx.arc(0, 0, 11, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#18344a';
  ctx.beginPath();
  ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Render the 48-province Centroid-Dual island map onto a 2D Canvas context.
 * @param {CanvasRenderingContext2D} ctx
 * @param {ReturnType<typeof buildIslandMesh>} mesh
 * @param {import('../sim/state.js').WorldStateView} stateView
 * @param {object} [options]
 */
export function renderIslandMap(ctx, mesh, stateView, options = {}) {
  if (!ctx || !mesh || !stateView) return;

  const width = options.width ?? mesh.bounds?.width ?? 1000;
  const height = options.height ?? mesh.bounds?.height ?? 1000;
  const selectedRegionId = options.selectedRegionId ?? -1;
  const selectedFactionId = options.selectedFactionId ?? -1;
  const mapDiff = options.mapDiff ?? null;
  const showLabels = Boolean(options.showLabels);
  // A colour per province in place of its owner's (the long view's map of how often each changed hands, 2.18).
  const regionFill = typeof options.regionFill === 'function' ? options.regionFill : null;
  const showRivers = options.showRivers !== false;
  const showPortals = options.showPortals !== false;

  ctx.save();
  // Scale logical [0..1000]^2 coordinates to target canvas size
  const scaleX = width / 1000;
  const scaleY = height / 1000;
  ctx.scale(scaleX, scaleY);

  // 1. Ocean backdrop + bathymetric vignette. options.noOcean: leave it clear, so the island sits on
  // whatever is behind the canvas (the archipelago's shared sea, tasks.md 0.6 feedback).
  const noOcean = Boolean(options.noOcean);
  if (noOcean) ctx.clearRect(0, 0, 1000, 1000);
  else {
    ctx.fillStyle = '#0f1c2b';
    ctx.fillRect(0, 0, 1000, 1000);
    const grad = ctx.createRadialGradient(500, 500, 120, 500, 500, 680);
    grad.addColorStop(0, 'rgba(34, 72, 98, 0.42)');
    grad.addColorStop(0.65, 'rgba(18, 40, 62, 0.25)');
    grad.addColorStop(1, 'rgba(6, 13, 22, 0.72)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1000, 1000);
  }

  // Subtle cartographic lat/lon graticule on ocean
  ctx.strokeStyle = 'rgba(130, 175, 205, 0.08)';
  ctx.lineWidth = 1;
  for (let g = 100; g < 1000 && !noOcean; g += 150) {
    ctx.beginPath();
    ctx.moveTo(g, 0);
    ctx.lineTo(g, 1000);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, g);
    ctx.lineTo(1000, g);
    ctx.stroke();
  }

  // Coastal shelf glow behind land cells
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(84, 152, 178, 0.26)';
  ctx.lineWidth = 14;
  for (let i = 0; i < mesh.cells.length; i++) {
    const cell = mesh.cells[i];
    if (cell.polygon.length < 3) continue;
    tracePolygonPath(ctx, cell.polygon);
    ctx.stroke();
  }
  ctx.restore();

  // 2. Province fills (biome muted tones if unowned, faction HSL if owned)
  for (let i = 0; i < mesh.cells.length; i++) {
    const cell = mesh.cells[i];
    if (cell.polygon.length < 3) continue;
    const r = cell.regionId;
    const owner = stateView.getRegionOwnerId(r);
    const biome = cell.biomeFlags & RegionBiomeFlags.BIOME_MASK;

    tracePolygonPath(ctx, cell.polygon);
    const override = regionFill ? regionFill(r) : null;
    if (override) {
      ctx.fillStyle = override;
    } else if (owner < FACTION_COUNT) {
      ctx.fillStyle = getFactionFillColor(stateView, owner, biome);
    } else {
      ctx.fillStyle = BIOME_FILLS[biome] ?? '#7e8372';
    }
    ctx.fill();

    // Subtle plague miasma tint
    const plague = stateView.getRegionPlagueLoad(r);
    if (plague >= 20) {
      const alpha = Math.min(0.55, (plague / 255) * 0.72);
      ctx.fillStyle = `rgba(116, 172, 46, ${alpha.toFixed(3)})`;
      ctx.fill();
    }

    // Selected faction subtle highlight
    if (selectedFactionId >= 0 && selectedFactionId < FACTION_COUNT && owner === selectedFactionId) {
      ctx.fillStyle = 'rgba(255, 244, 196, 0.16)';
      ctx.fill();
    }

    // 24h Map Diff hatched/highlight fill
    if (mapDiff && mapDiff.changedMask && mapDiff.changedMask[r]) {
      ctx.save();
      tracePolygonPath(ctx, cell.polygon);
      ctx.clip();
      ctx.fillStyle = 'rgba(255, 196, 64, 0.22)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 224, 130, 0.55)';
      ctx.lineWidth = 1.6;
      for (let d = -120; d < 240; d += 12) {
        ctx.beginPath();
        ctx.moveTo(cell.x - 90 + d, cell.y - 90);
        ctx.lineTo(cell.x - 150 + d, cell.y + 90);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 3. Drainage rivers along dual edges
  if (showRivers && mesh.rivers) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < mesh.rivers.length; i++) {
      const rv = mesh.rivers[i];
      if (!rv.points || rv.points.length < 2) continue;

      // Outer dark bank
      ctx.strokeStyle = 'rgba(18, 48, 66, 0.55)';
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(rv.points[0].x, rv.points[0].y);
      for (let p = 1; p < rv.points.length; p++) {
        ctx.lineTo(rv.points[p].x, rv.points[p].y);
      }
      ctx.stroke();

      // Inner river water
      ctx.strokeStyle = '#5bb4cc';
      ctx.lineWidth = 2.3;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Dissolved internal borders vs. crisp faction & coastline borders
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Pass A: faint internal province seams only when both sides are unowned, or ultra-subtle hint
  for (let i = 0; i < mesh.dualEdges.length; i++) {
    const edge = mesh.dualEdges[i];
    if (edge.isCoast) continue;
    const ownerA = stateView.getRegionOwnerId(edge.a);
    const ownerB = stateView.getRegionOwnerId(edge.b);
    if (ownerA === ownerB) {
      // Dissolved border: faint hairline for unowned wilds, dissolved for owned empires
      ctx.strokeStyle =
        ownerA === REGION_UNOWNED
          ? 'rgba(32, 28, 22, 0.22)'
          : 'rgba(255, 250, 235, 0.12)';
      ctx.lineWidth = ownerA === REGION_UNOWNED ? 0.9 : 0.6;
      ctx.beginPath();
      ctx.moveTo(edge.x1, edge.y1);
      ctx.lineTo(edge.x2, edge.y2);
      ctx.stroke();
    }
  }

  // Pass B: crisp thick borders where ownerA !== ownerB
  for (let i = 0; i < mesh.dualEdges.length; i++) {
    const edge = mesh.dualEdges[i];
    if (edge.isCoast) continue;
    const ownerA = stateView.getRegionOwnerId(edge.a);
    const ownerB = stateView.getRegionOwnerId(edge.b);
    if (ownerA !== ownerB) {
      ctx.strokeStyle = 'rgba(22, 16, 12, 0.88)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(edge.x1, edge.y1);
      ctx.lineTo(edge.x2, edge.y2);
      ctx.stroke();
    }
  }

  // Pass C: coastline borders
  for (let i = 0; i < mesh.dualEdges.length; i++) {
    const edge = mesh.dualEdges[i];
    if (!edge.isCoast) continue;
    ctx.strokeStyle = '#dfd1ad';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(edge.x1, edge.y1);
    ctx.lineTo(edge.x2, edge.y2);
    ctx.stroke();

    ctx.strokeStyle = '#182430';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();

  // 5. Map Diff pulsed/dashed border highlight
  if (mapDiff && mapDiff.changedMask) {
    ctx.save();
    ctx.strokeStyle = '#ffb347';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 4]);
    for (let r = 0; r < REGION_COUNT; r++) {
      if (!mapDiff.changedMask[r]) continue;
      const cell = mesh.cells[r];
      if (!cell || cell.polygon.length < 3) continue;
      tracePolygonPath(ctx, cell.polygon);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 6. Selected region highlight
  if (selectedRegionId >= 0 && selectedRegionId < REGION_COUNT) {
    const sel = mesh.cells[selectedRegionId];
    if (sel && sel.polygon.length >= 3) {
      ctx.save();
      tracePolygonPath(ctx, sel.polygon);
      ctx.strokeStyle = '#fff5d6';
      ctx.lineWidth = 3.4;
      ctx.stroke();
      ctx.strokeStyle = '#8c2d23';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 7. Terrain glyphs, portals, capitals, and optional labels
  const capitals = new Set();
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
      capitals.add(stateView.getFactionCapitalRegion(f));
    }
  }

  for (let i = 0; i < mesh.cells.length; i++) {
    const cell = mesh.cells[i];
    const r = cell.regionId;
    if (cell.isMountain) {
      drawMountainGlyph(ctx, cell.x, cell.y - (capitals.has(r) ? 10 : 0), 0.95);
    }
    if (showPortals && cell.isPortal) {
      drawPortalRing(ctx, cell.x, cell.y);
    }
    if (capitals.has(r)) {
      drawCapitalStar(ctx, cell.x, cell.y);
    }
    if (stateView.getRegionPlagueLoad(r) >= 45) {
      ctx.save();
      ctx.fillStyle = '#c5e858';
      ctx.strokeStyle = '#1d2810';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cell.x + 11, cell.y - 11, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    if (mapDiff && mapDiff.changedMask && mapDiff.changedMask[r]) {
      ctx.save();
      ctx.fillStyle = '#ff9f1c';
      ctx.strokeStyle = '#241508';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cell.x - 12, cell.y - 12, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#1d1208';
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Δ', cell.x - 12, cell.y - 11.5);
      ctx.restore();
    }
    if (showLabels) {
      ctx.save();
      ctx.font = 'bold 10px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(20, 15, 10, 0.85)';
      ctx.fillText(String(r), cell.x, cell.y + 8);
      ctx.restore();
    }
  }

  ctx.restore();
}
