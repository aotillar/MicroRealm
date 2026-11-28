import { REGION_COUNT, FactionAliveFlags, EventType } from '../sim/constants.js';
import { SimEngine } from '../sim/engine.js';
import { TapeRecordType } from './cobs.js';
import { computeSimMetrics } from './archive.js';

/**
 * Reconstruct tick-by-tick map snapshots deterministically from worldSeed + downloaded tape inputs
 * (`NOISE` RF words and `TEMP` delta shifts) for the Pocket Day Timelapse scrubber.
 */
export function buildTimelapseFrames({
  worldSeed,
  boardId = 0x54430001,
  targetTick,
  tapeRecords = [],
  balanceConfig,
  maxFrames = 60,
}) {
  if (!balanceConfig) {
    throw new Error('buildTimelapseFrames requires balanceConfig');
  }
  const endTick = Math.max(0, targetTick | 0);
  const engine = new SimEngine(balanceConfig);
  engine.init(worldSeed >>> 0, boardId >>> 0);

  // Index recorded tape inputs by tick
  const inputsByTick = new Map();
  if (Array.isArray(tapeRecords)) {
    for (let i = 0; i < tapeRecords.length; i++) {
      const rec = tapeRecords[i];
      if (!rec) continue;
      const isLongNight =
        rec.type === TapeRecordType.EVENT && rec.event && rec.event.eventType === EventType.LONG_NIGHT;
      if (rec.type !== TapeRecordType.NOISE && rec.type !== TapeRecordType.TEMP && !isLongNight) {
        continue;
      }
      const t = rec.tick >>> 0;
      let list = inputsByTick.get(t);
      if (!list) {
        list = [];
        inputsByTick.set(t, list);
      }
      list.push(rec);
    }
  }

  // Also index significant events by tick window for frame captions
  const milestones = [];
  if (Array.isArray(tapeRecords)) {
    for (let i = 0; i < tapeRecords.length; i++) {
      const rec = tapeRecords[i];
      if (rec && rec.type === TapeRecordType.EVENT && rec.event && rec.event.salience >= 10) {
        milestones.push(rec.event);
      }
    }
  }

  const stride = Math.max(1, Math.ceil(Math.max(1, endTick) / Math.max(2, maxFrames - 1)));
  const frames = [];

  function captureFrame() {
    const owners = new Uint8Array(REGION_COUNT);
    for (let r = 0; r < REGION_COUNT; r++) {
      owners[r] = engine.state.getRegionOwnerId(r);
    }
    const factionColors = new Uint8Array(16);
    const factionFlags = new Uint8Array(16);
    for (let f = 0; f < 16; f++) {
      factionColors[f] = engine.state.getFactionColorHue(f);
      factionFlags[f] = engine.state.getFactionAliveFlags(f);
    }
    const m = computeSimMetrics(engine.state, engine.events);
    let hegemonFactionId = -1;
    for (let f = 0; f < 16; f++) {
      if ((factionFlags[f] & FactionAliveFlags.HEGEMON) !== 0) {
        hegemonFactionId = f;
        break;
      }
    }
    frames.push({
      tick: m.tick,
      day: m.day,
      eraId: m.eraId,
      seasonId: m.seasonId,
      activeFactions: m.activeFactions,
      warsActive: m.warsActive,
      hegemonSharePct: m.hegemonSharePct,
      hegemonFactionId,
      owners,
      factionColors,
      factionFlags,
    });
  }

  captureFrame();

  for (let t = 0; t < endTick; t++) {
    const recs = inputsByTick.get(t);
    if (recs) {
      for (let j = 0; j < recs.length; j++) {
        const rec = recs[j];
        if (rec.type === TapeRecordType.NOISE) {
          engine.mixEntropy(rec.rfWord >>> 0);
        } else if (rec.type === TapeRecordType.TEMP) {
          engine.setExternalTempDelta(rec.deltaC | 0);
        } else if (rec.type === TapeRecordType.EVENT) {
          engine.applyLongNight(rec.event.magA, rec.event.magB);
        }
      }
    }
    engine.step();
    const cur = engine.state.getTick();
    if (cur % stride === 0 || cur === endTick) {
      captureFrame();
    }
  }

  return {
    frames,
    finalState: engine.state,
    milestonesCount: milestones.length,
  };
}

/**
 * Lightweight WorldStateView-compatible wrapper for rendering a historical timelapse frame
 * through `renderIslandMap()` without mutating live driver state.
 */
export function createTimelapseStateProxy(baseStateView, frame) {
  return {
    getWorldSeed: () => baseStateView.getWorldSeed(),
    getTick: () => frame.tick,
    getEraId: () => frame.eraId,
    getGlobalSeason: () => frame.seasonId,
    getRegionOwnerId: (r) => frame.owners[r],
    getRegionBiomeFlags: (r) => baseStateView.getRegionBiomeFlags(r),
    getRegionCoordX: (r) => baseStateView.getRegionCoordX(r),
    getRegionCoordY: (r) => baseStateView.getRegionCoordY(r),
    getRegionPopulation: (r) => baseStateView.getRegionPopulation(r),
    getRegionPlagueLoad: (r) => baseStateView.getRegionPlagueLoad(r),
    getRegionResourceType: (r) => baseStateView.getRegionResourceType(r),
    getRegionUnrest: (r) => baseStateView.getRegionUnrest(r),
    getFactionAliveFlags: (f) => frame.factionFlags[f] ?? 0,
    getFactionColorHue: (f) => frame.factionColors[f] ?? 0,
    getFactionCapitalRegion: (f) => baseStateView.getFactionCapitalRegion(f),
    getFactionNameSeed: (f) => baseStateView.getFactionNameSeed(f),
    getFactionIdeology: (f) => baseStateView.getFactionIdeology(f),
  };
}
