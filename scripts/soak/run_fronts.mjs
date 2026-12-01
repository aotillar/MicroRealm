// Tiny Civilizations — fronts and walls over a week (tasks.md 1.14).
//
// Runs seeds for several days and prints, per day: captures, how many retook a province
// from the side that had just taken it (within 4 h), the most-flipped province, the share
// of provinces walled to the top, wars, risings and living realms.
//
//   node scripts/soak/run_fronts.mjs [--seeds N] [--days D]
import { SimEngine, loadBalanceConfig, EventType, REGION_COUNT, FACTION_COUNT, FactionAliveFlags } from '../../src/sim/index.js';

const args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? Number(args[args.indexOf(k) + 1]) : d);
const seeds = arg('--seeds', 10);
const days = arg('--days', 6);
const DAY = 2880;
const RETAKE = 480;
const config = await loadBalanceConfig();

const per = Array.from({ length: days }, () => ({ core: 0, coreRetake: 0, cap: 0, retake: 0, topFlip: 0, walled: 0, walls: 0, wars: 0, rise: 0, alive: 0 }));
for (let s = 0; s < seeds; s++) {
  const engine = new SimEngine(config);
  engine.init((0x5eed0000 + s * 7919) >>> 0, 0xb0a7d000 + s);
  const caps = [];
  const orig = engine.events.pushEvent.bind(engine.events);
  engine.events.pushEvent = (...a) => {
    const [tick, type, , , actorA, actorB, regionId] = a;
    if (type === EventType.PROVINCE_CAPTURED || type === EventType.CAPITAL_SACKED) caps.push({ tick, actorA, actorB, regionId, home: engine.state.getRegionCoreOwnerId(regionId) === actorA });
    const d = Math.floor(tick / DAY);
    if (d < days) {
      if (type === EventType.WAR_DECLARED) per[d].wars++;
      if (type === EventType.REBELLION_ERUPTED) per[d].rise++;
    }
    return orig(...a);
  };
  for (let d = 0; d < days; d++) {
    const start = caps.length;
    for (let t = 0; t < DAY; t++) engine.step();
    const st = engine.state;
    const today = caps.slice(start);
    per[d].cap += today.length;
    const flips = {};
    for (let i = start; i < caps.length; i++) {
      const c = caps[i];
      flips[c.regionId] = (flips[c.regionId] ?? 0) + 1;
      if (c.home) per[d].core++;
      for (let j = i - 1; j >= 0 && c.tick - caps[j].tick < RETAKE; j--) {
        const p = caps[j];
        if (p.regionId === c.regionId && p.actorA === c.actorB && p.actorB === c.actorA) { per[d].retake++; if (c.home || p.home) per[d].coreRetake++; break; }
      }
    }
    per[d].topFlip += Math.max(0, ...Object.values(flips));
    let owned = 0, walls = 0, walled = 0;
    for (let r = 0; r < REGION_COUNT; r++) {
      if (st.getRegionOwnerId(r) >= FACTION_COUNT) continue;
      owned++;
      walls += st.getRegionFortification(r);
      if (st.getRegionFortification(r) >= 250) walled++;
    }
    per[d].walls += walls / owned;
    per[d].walled += walled / owned;
    for (let f = 0; f < FACTION_COUNT; f++) if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) per[d].alive++;
  }
}
console.log(`=== ${seeds} seeds x ${days} days (averages per seed) ===`);
console.log('day  captures  retaken<4h  top-flip  walls-avg  walled-255  wars  risings  realms  home-retake  retakes-w/home');
per.forEach((p, d) => {
  const n = seeds;
  console.log(
    `${String(d + 1).padStart(3)}  ${(p.cap / n).toFixed(1).padStart(8)}  ${(p.cap ? (100 * p.retake) / p.cap : 0).toFixed(0).padStart(9)}%  ${(p.topFlip / n).toFixed(1).padStart(8)}  ${(p.walls / n).toFixed(0).padStart(9)}  ${((100 * p.walled) / n).toFixed(0).padStart(9)}%  ${(p.wars / n).toFixed(1).padStart(4)}  ${(p.rise / n).toFixed(1).padStart(7)}  ${(p.alive / n).toFixed(1).padStart(6)}  ${(p.cap ? (100 * p.core) / p.cap : 0).toFixed(0).padStart(10)}%  ${(p.retake ? (100 * p.coreRetake) / p.retake : 0).toFixed(0).padStart(13)}%`,
  );
});
