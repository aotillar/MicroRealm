import {
  FACTION_COUNT,
  REGION_COUNT,
  FactionAliveFlags,
  DiplomacyTruceFlags,
} from '../sim/constants.js';
import {
  getEraName,
  getSeasonName,
  getFactionName,
  getRegionName,
  getEventTypeName,
  getCauseTagName,
} from '../chronicler/names.js';
import {
  extractEventsFromPool,
  extractAnnalsFromPool,
} from '../chronicler/sifter.js';

const TICKS_PER_DAY = 2880;
const INDEX_KEY = 'tinyciv:v1:index';
const MAX_INDEXED_WORLDS = 20;

export function formatHexU32(n) {
  return `0x${((n >>> 0).toString(16).toUpperCase()).padStart(8, '0')}`;
}

export function makeWorldKey(worldMeta) {
  const driverName = worldMeta?.driverName || 'LocalSimDriver';
  const seedHex = ((worldMeta?.worldSeed ?? 0) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const boardHex = ((worldMeta?.boardId ?? 0) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  if (driverName === 'WebSerialDriver') {
    return `tinyciv:v1:serial:${boardHex}:${seedHex}`;
  }
  return `tinyciv:v1:local:${seedHex}`;
}

export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
  };
}

function resolveDefaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Blocked localStorage in restricted contexts falls back to memory storage
  }
  return createMemoryStorage();
}

function eventSig(ev) {
  return `${ev.tick}:${ev.eventType}:${ev.actorA}:${ev.actorB}:${ev.regionId}:${ev.magA}:${ev.magB}`;
}

export function computeSimMetrics(stateView, eventPool) {
  if (!stateView) {
    return {
      tick: 0,
      day: 1,
      eraId: 0,
      seasonId: 0,
      activeFactions: 0,
      warsActive: 0,
      hegemonSharePct: 0,
      totalEvents: eventPool ? eventPool.totalWritten : 0,
      annalsCount: eventPool ? eventPool.annalsCount : 0,
    };
  }

  const tick = stateView.getTick();
  const day = Math.floor((tick >>> 0) / TICKS_PER_DAY) + 1;
  const eraId = stateView.getEraId();
  const seasonId = stateView.getGlobalSeason();
  const activeFactions = stateView.getActiveFactions();

  let maxRegs = 0;
  const alive = new Uint8Array(FACTION_COUNT);
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
      alive[f] = 1;
      const regs = stateView.getFactionNumRegions(f);
      if (regs > maxRegs) maxRegs = regs;
    }
  }

  let warsActive = 0;
  for (let f1 = 0; f1 < FACTION_COUNT; f1++) {
    if (!alive[f1]) continue;
    for (let f2 = f1 + 1; f2 < FACTION_COUNT; f2++) {
      if (!alive[f2]) continue;
      if ((stateView.getDiplomacyTruceFlags(f1, f2) & DiplomacyTruceFlags.AT_WAR) !== 0) {
        warsActive++;
      }
    }
  }

  return {
    tick,
    day,
    eraId,
    seasonId,
    activeFactions,
    warsActive,
    hegemonSharePct: Number(((maxRegs * 100) / REGION_COUNT).toFixed(1)),
    totalEvents: eventPool ? eventPool.totalWritten : 0,
    annalsCount: eventPool ? eventPool.annalsCount : 0,
  };
}

function normalizeWorldRecord(raw, worldKey, worldMeta) {
  const driverName = worldMeta?.driverName || raw?.meta?.driverName || 'LocalSimDriver';
  const boardId = (worldMeta?.boardId ?? raw?.meta?.boardId ?? 0) >>> 0;
  const worldSeed = (worldMeta?.worldSeed ?? raw?.meta?.worldSeed ?? 0) >>> 0;
  return {
    schemaVersion: 1,
    worldKey,
    meta: {
      driverName,
      boardId,
      boardHex: formatHexU32(boardId),
      worldSeed,
      seedHex: formatHexU32(worldSeed),
    },
    gazettes: Array.isArray(raw?.gazettes) ? raw.gazettes : [],
    telemetry: Array.isArray(raw?.telemetry) ? raw.telemetry : [],
    events: Array.isArray(raw?.events) ? raw.events : [],
    lastEventTick: Number.isFinite(raw?.lastEventTick) ? raw.lastEventTick : 0,
    updatedAtIso: typeof raw?.updatedAtIso === 'string' ? raw.updatedAtIso : null,
  };
}

function snapshotHwTelemetry(hw) {
  if (!hw) return null;
  return {
    tick: hw.tick >>> 0,
    minFreeHeap: hw.minFreeHeap >>> 0,
    freeHeap: hw.freeHeap >>> 0,
    simStackHwm: hw.simStackHwm >>> 0,
    ioStackHwm: hw.ioStackHwm >>> 0,
    flashCheckpointSeq: hw.flashCheckpointSeq >>> 0,
    flashRecovered: Boolean(hw.flashRecovered),
    espnowTxOk: hw.espnowTxOk >>> 0,
    espnowTxDrops: hw.espnowTxDrops >>> 0,
    espnowRxOk: hw.espnowRxOk >>> 0,
    espnowRecoveries: hw.espnowRecoveries >>> 0,
    resetReason: hw.resetReason | 0,
  };
}

/**
 * Browser-persistent store for Morning Gazette editions, diagnostic telemetry logs,
 * and deduplicated HistEvent records, partitioned by world key.
 */
export class ChronicleArchiveStore {
  constructor(options = {}) {
    this._storage = options.storage ?? resolveDefaultStorage();
    this.maxGazettes = options.maxGazettes ?? 60;
    this.maxTelemetry = options.maxTelemetry ?? 3000;
    this.maxEvents = options.maxEvents ?? 1000;
    this._now = options.now ?? (() => Date.now());
    this._cache = new Map();
    this._eventSigSets = new Map();
    this._indexKey = INDEX_KEY;
  }

  _safeReadJson(key) {
    try {
      const raw = this._storage.getItem(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  _safeWriteRaw(key, jsonText) {
    try {
      this._storage.setItem(key, jsonText);
      return true;
    } catch {
      return false;
    }
  }

  _rebuildSigSet(record) {
    const set = new Set();
    for (let i = 0; i < record.events.length; i++) {
      set.add(eventSig(record.events[i]));
    }
    this._eventSigSets.set(record.worldKey, set);
    return set;
  }

  getWorldRecord(worldMeta) {
    const worldKey = makeWorldKey(worldMeta);
    let record = this._cache.get(worldKey);
    if (record) {
      if (worldMeta) {
        const boardId = (worldMeta.boardId ?? record.meta.boardId ?? 0) >>> 0;
        const worldSeed = (worldMeta.worldSeed ?? record.meta.worldSeed ?? 0) >>> 0;
        record.meta.driverName = worldMeta.driverName || record.meta.driverName;
        record.meta.boardId = boardId;
        record.meta.boardHex = formatHexU32(boardId);
        record.meta.worldSeed = worldSeed;
        record.meta.seedHex = formatHexU32(worldSeed);
      }
      return record;
    }

    const parsed = this._safeReadJson(worldKey);
    record = normalizeWorldRecord(parsed, worldKey, worldMeta);
    this._cache.set(worldKey, record);
    this._rebuildSigSet(record);
    return record;
  }

  listWorlds() {
    const list = this._safeReadJson(this._indexKey);
    return Array.isArray(list) ? list : [];
  }

  _writeWorldIndex(record) {
    const existing = this.listWorlds().filter((w) => w && w.worldKey !== record.worldKey);
    const latestTel = record.telemetry[record.telemetry.length - 1];
    const latestGaz = record.gazettes[record.gazettes.length - 1];
    const latestTick = Math.max(latestTel?.tick ?? 0, latestGaz?.tick ?? 0);

    const entry = {
      worldKey: record.worldKey,
      driverName: record.meta.driverName,
      boardId: record.meta.boardId,
      boardHex: record.meta.boardHex,
      worldSeed: record.meta.worldSeed,
      seedHex: record.meta.seedHex,
      updatedAtIso: record.updatedAtIso,
      latestTick,
      gazetteCount: record.gazettes.length,
      telemetryCount: record.telemetry.length,
      eventCount: record.events.length,
    };

    const next = [entry, ...existing]
      .sort((a, b) => String(b.updatedAtIso || '').localeCompare(String(a.updatedAtIso || '')))
      .slice(0, MAX_INDEXED_WORLDS);

    this._safeWriteRaw(this._indexKey, JSON.stringify(next));
  }

  _writeJsonWithQuotaRecovery(record) {
    if (this._safeWriteRaw(record.worldKey, JSON.stringify(record))) {
      return true;
    }

    for (let pass = 0; pass < 4; pass++) {
      let trimmed = false;
      if (record.telemetry.length > 10) {
        const drop = Math.max(1, Math.floor(record.telemetry.length * 0.25));
        record.telemetry.splice(0, Math.min(drop, record.telemetry.length - 10));
        trimmed = true;
      }
      if (record.events.length > 10) {
        const drop = Math.max(1, Math.floor(record.events.length * 0.25));
        record.events.splice(0, Math.min(drop, record.events.length - 10));
        this._rebuildSigSet(record);
        trimmed = true;
      }
      if (record.gazettes.length > 5) {
        const drop = Math.max(1, Math.floor(record.gazettes.length * 0.25));
        record.gazettes.splice(0, Math.min(drop, record.gazettes.length - 5));
        trimmed = true;
      }

      if (trimmed && this._safeWriteRaw(record.worldKey, JSON.stringify(record))) {
        return true;
      }
    }

    // Still over quota: evict oldest unrelated world entries and retry
    const others = this.listWorlds()
      .filter((w) => w && w.worldKey && w.worldKey !== record.worldKey)
      .reverse();
    for (let i = 0; i < others.length; i++) {
      const victimKey = others[i].worldKey;
      try {
        this._storage.removeItem(victimKey);
      } catch {
        // ignore storage remove errors
      }
      this._cache.delete(victimKey);
      this._eventSigSets.delete(victimKey);
      const prunedIndex = this.listWorlds().filter((w) => w && w.worldKey !== victimKey);
      this._safeWriteRaw(this._indexKey, JSON.stringify(prunedIndex));
      if (this._safeWriteRaw(record.worldKey, JSON.stringify(record))) {
        return true;
      }
    }

    return false;
  }

  _persistWorld(record) {
    record.updatedAtIso = new Date(this._now()).toISOString();
    const ok = this._writeJsonWithQuotaRecovery(record);
    this._writeWorldIndex(record);
    return ok;
  }

  saveGazette(worldMeta, gazette, { force = false } = {}) {
    if (!worldMeta || !gazette) {
      return { saved: false, record: null, edition: null };
    }
    const record = this.getWorldRecord(worldMeta);
    const entry = JSON.parse(JSON.stringify(gazette));
    entry.savedAtIso = new Date(this._now()).toISOString();

    const last = record.gazettes[record.gazettes.length - 1];
    if (!force && last && last.tick === entry.tick) {
      record.gazettes[record.gazettes.length - 1] = entry;
    } else if (
      last &&
      last.tick === entry.tick &&
      last.editionNumber === entry.editionNumber &&
      last.headline === entry.headline
    ) {
      return { saved: false, record, edition: last };
    } else {
      record.gazettes.push(entry);
      if (record.gazettes.length > this.maxGazettes) {
        record.gazettes.splice(0, record.gazettes.length - this.maxGazettes);
      }
    }

    this._persistWorld(record);
    return { saved: true, record, edition: entry };
  }

  listGazettes(worldMeta) {
    return this.getWorldRecord(worldMeta).gazettes.slice();
  }

  getHighestEditionNumber(worldMeta) {
    const gazettes = this.getWorldRecord(worldMeta).gazettes;
    let maxEd = 0;
    for (let i = 0; i < gazettes.length; i++) {
      const ed = gazettes[i]?.editionNumber | 0;
      if (ed > maxEd) maxEd = ed;
    }
    return maxEd;
  }

  recordTelemetrySample(
    worldMeta,
    stateView,
    eventPool,
    hwTelemetry = null,
    { minTickDelta = 1, minWallMs = 0, force = false } = {}
  ) {
    if (!worldMeta || !stateView) {
      return { saved: false, sample: null };
    }
    const record = this.getWorldRecord(worldMeta);
    const metrics = computeSimMetrics(stateView, eventPool);
    const nowMs = this._now();
    const prev = record.telemetry[record.telemetry.length - 1];

    if (!force && prev) {
      if (metrics.tick === prev.tick) {
        const hwSeqChanged =
          hwTelemetry != null && hwTelemetry.flashCheckpointSeq !== prev.hw?.flashCheckpointSeq;
        const wallElapsed = minWallMs > 0 && nowMs - (prev.tsMs ?? 0) >= minWallMs;
        if (!hwSeqChanged && !wallElapsed) {
          return { saved: false, sample: prev };
        }
      } else if (metrics.tick > prev.tick && metrics.tick - prev.tick < minTickDelta) {
        return { saved: false, sample: prev };
      }
    }

    let eventsPerTick = 0;
    if (prev && metrics.tick > prev.tick && metrics.totalEvents >= prev.totalEvents) {
      eventsPerTick = Number(
        ((metrics.totalEvents - prev.totalEvents) / (metrics.tick - prev.tick)).toFixed(3)
      );
    }

    const sample = {
      tsMs: nowMs,
      tsIso: new Date(nowMs).toISOString(),
      tick: metrics.tick,
      day: metrics.day,
      eraId: metrics.eraId,
      seasonId: metrics.seasonId,
      activeFactions: metrics.activeFactions,
      warsActive: metrics.warsActive,
      hegemonSharePct: metrics.hegemonSharePct,
      eventsPerTick,
      totalEvents: metrics.totalEvents,
      annalsCount: metrics.annalsCount,
      hw: snapshotHwTelemetry(hwTelemetry),
    };

    record.telemetry.push(sample);
    if (record.telemetry.length > this.maxTelemetry) {
      record.telemetry.splice(0, record.telemetry.length - this.maxTelemetry);
    }

    this._persistWorld(record);
    return { saved: true, sample };
  }

  recordEventsFromPool(worldMeta, eventPool) {
    if (!worldMeta || !eventPool) {
      return { added: 0 };
    }
    const record = this.getWorldRecord(worldMeta);
    const sigSet = this._eventSigSets.get(record.worldKey) ?? this._rebuildSigSet(record);
    const poolEvents = extractEventsFromPool(eventPool, 0);
    if (poolEvents.length === 0) {
      return { added: 0 };
    }

    const latestPoolTick = poolEvents[poolEvents.length - 1].tick;
    let watermarkTick = record.lastEventTick ?? 0;
    if (latestPoolTick < watermarkTick) {
      watermarkTick = 0;
    }

    let added = 0;
    for (let i = 0; i < poolEvents.length; i++) {
      const ev = poolEvents[i];
      if (ev.tick < watermarkTick) continue;
      const sig = eventSig(ev);
      if (sigSet.has(sig)) continue;
      sigSet.add(sig);
      record.events.push({
        tick: ev.tick,
        eventType: ev.eventType,
        salience: ev.salience,
        causeTag: ev.causeTag,
        actorA: ev.actorA,
        actorB: ev.actorB,
        regionId: ev.regionId,
        eraId: ev.eraId,
        magA: ev.magA,
        magB: ev.magB,
        auxRef: ev.auxRef,
      });
      added++;
    }

    if (added > 0) {
      record.lastEventTick = Math.max(watermarkTick, latestPoolTick);
      if (record.events.length > this.maxEvents) {
        record.events.splice(0, record.events.length - this.maxEvents);
        this._rebuildSigSet(record);
      }
      this._persistWorld(record);
    }

    return { added };
  }

  getStats(worldMeta) {
    if (!worldMeta) {
      return { worldKey: null, gazetteCount: 0, telemetryCount: 0, eventCount: 0, latestTick: 0 };
    }
    const record = this.getWorldRecord(worldMeta);
    const latestTel = record.telemetry[record.telemetry.length - 1];
    const latestGaz = record.gazettes[record.gazettes.length - 1];
    return {
      worldKey: record.worldKey,
      gazetteCount: record.gazettes.length,
      telemetryCount: record.telemetry.length,
      eventCount: record.events.length,
      latestTick: Math.max(latestTel?.tick ?? 0, latestGaz?.tick ?? 0),
    };
  }

  clearWorld(worldMeta) {
    const worldKey = makeWorldKey(worldMeta);
    this._cache.delete(worldKey);
    this._eventSigSets.delete(worldKey);
    try {
      this._storage.removeItem(worldKey);
    } catch {
      // ignore storage errors
    }
    const remaining = this.listWorlds().filter((w) => w && w.worldKey !== worldKey);
    this._safeWriteRaw(this._indexKey, JSON.stringify(remaining));
  }
}

function summarizeHardwareSamples(telemetryLog, liveHw) {
  const hwSamples = [];
  for (let i = 0; i < telemetryLog.length; i++) {
    if (telemetryLog[i]?.hw) {
      hwSamples.push(telemetryLog[i].hw);
    }
  }
  if (liveHw) {
    const last = hwSamples[hwSamples.length - 1];
    if (
      !last ||
      last.tick !== liveHw.tick ||
      last.flashCheckpointSeq !== liveHw.flashCheckpointSeq ||
      last.freeHeap !== liveHw.freeHeap
    ) {
      hwSamples.push(snapshotHwTelemetry(liveHw));
    }
  }
  if (hwSamples.length === 0) return null;

  let minFreeHeapEver = hwSamples[0].minFreeHeap;
  let minSimStackHwm = hwSamples[0].simStackHwm;
  let minIoStackHwm = hwSamples[0].minIoStackHwm ?? hwSamples[0].ioStackHwm;
  let maxFlashCheckpointSeq = hwSamples[0].flashCheckpointSeq;
  let anyFlashRecovered = false;
  const resetReasonSet = new Set();

  for (let i = 0; i < hwSamples.length; i++) {
    const h = hwSamples[i];
    if (h.minFreeHeap < minFreeHeapEver) minFreeHeapEver = h.minFreeHeap;
    if (h.simStackHwm < minSimStackHwm) minSimStackHwm = h.simStackHwm;
    if (h.ioStackHwm < minIoStackHwm) minIoStackHwm = h.ioStackHwm;
    if (h.flashCheckpointSeq > maxFlashCheckpointSeq) {
      maxFlashCheckpointSeq = h.flashCheckpointSeq;
    }
    if (h.flashRecovered) anyFlashRecovered = true;
    resetReasonSet.add(h.resetReason);
  }

  const latest = hwSamples[hwSamples.length - 1];
  return {
    sampleCount: hwSamples.length,
    minFreeHeapEver,
    latestFreeHeap: latest.freeHeap,
    minSimStackHwm,
    minIoStackHwm,
    maxFlashCheckpointSeq,
    anyFlashRecovered,
    totalEspnowTxOk: latest.espnowTxOk,
    totalEspnowTxDrops: latest.espnowTxDrops,
    totalEspnowRxOk: latest.espnowRxOk,
    totalEspnowRecoveries: latest.espnowRecoveries,
    resetReasons: Array.from(resetReasonSet).sort((a, b) => a - b),
  };
}

function enrichEvent(ev, stateView, worldSeed) {
  return {
    tick: ev.tick,
    eventType: ev.eventType,
    eventTypeName: getEventTypeName(ev.eventType),
    salience: ev.salience,
    causeTag: ev.causeTag,
    causeTagName: getCauseTagName(ev.causeTag),
    actorA: ev.actorA,
    actorAName: getFactionName(stateView, ev.actorA),
    actorB: ev.actorB,
    actorBName: getFactionName(stateView, ev.actorB),
    regionId: ev.regionId,
    regionName: getRegionName(worldSeed, ev.regionId),
    eraId: ev.eraId,
    magA: ev.magA,
    magB: ev.magB,
    auxRef: ev.auxRef,
  };
}

/**
 * Compile a self-contained diagnostic export object combining live state, hardware
 * telemetry summary, archived Morning Gazettes, Annals, and HistEvents.
 */
export function buildDiagnosticExport({
  worldMeta,
  stateView,
  eventPool,
  hwTelemetry = null,
  archiveStore = null,
  driverStatus = '',
}) {
  const record = archiveStore
    ? archiveStore.getWorldRecord(worldMeta)
    : {
        worldKey: makeWorldKey(worldMeta),
        gazettes: [],
        telemetry: [],
        events: [],
      };

  const simMetrics = computeSimMetrics(stateView, eventPool);
  const worldSeed = (worldMeta?.worldSeed ?? stateView?.getWorldSeed?.() ?? 0) >>> 0;
  const boardId = (worldMeta?.boardId ?? stateView?.getBoardId?.() ?? 0) >>> 0;

  const factions = [];
  if (stateView) {
    for (let f = 0; f < FACTION_COUNT; f++) {
      const flags = stateView.getFactionAliveFlags(f);
      if ((flags & FactionAliveFlags.ALIVE) === 0) continue;
      factions.push({
        id: f,
        name: getFactionName(stateView, f),
        regions: stateView.getFactionNumRegions(f),
        treasury: stateView.getFactionTreasury(f),
        manpower: stateView.getFactionManpower(f),
        techLevel: stateView.getFactionTechLevel(f),
        renown: stateView.getFactionRenown(f),
        legitimacy: stateView.getFactionLegitimacy(f),
        decadence: stateView.getFactionDecadence(f),
        warExhaustion: stateView.getFactionWarExhaustion(f),
        eraScore: stateView.getFactionEraScore(f),
        isHegemon: (flags & FactionAliveFlags.HEGEMON) !== 0,
      });
    }
  }

  const rawAnnals = eventPool ? extractAnnalsFromPool(eventPool) : [];
  const rawEvents =
    record.events.length > 0
      ? record.events
      : eventPool
        ? extractEventsFromPool(eventPool, 0)
        : [];

  const annals = rawAnnals.map((ev) => enrichEvent(ev, stateView, worldSeed));
  const events = rawEvents.map((ev) => enrichEvent(ev, stateView, worldSeed));
  const hardwareSummary = summarizeHardwareSamples(record.telemetry, hwTelemetry);

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    world: {
      worldKey: record.worldKey,
      driverName: worldMeta?.driverName || 'LocalSimDriver',
      status: driverStatus,
      boardId,
      boardHex: formatHexU32(boardId),
      worldSeed,
      seedHex: formatHexU32(worldSeed),
      tick: simMetrics.tick,
      day: simMetrics.day,
      eraId: simMetrics.eraId,
      eraName: getEraName(simMetrics.eraId),
      seasonId: simMetrics.seasonId,
      seasonName: getSeasonName(simMetrics.seasonId),
      activeFactions: simMetrics.activeFactions,
      warsActive: simMetrics.warsActive,
      hegemonSharePct: simMetrics.hegemonSharePct,
      factions,
    },
    hardwareSummary,
    archiveCounts: {
      gazettes: record.gazettes.length,
      telemetrySamples: record.telemetry.length,
      events: events.length,
      annals: annals.length,
    },
    telemetryLog: record.telemetry,
    gazetteArchive: record.gazettes,
    annals,
    events,
  };
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_HEADER = [
  'tsIso',
  'tick',
  'day',
  'eraId',
  'seasonId',
  'activeFactions',
  'warsActive',
  'hegemonSharePct',
  'eventsPerTick',
  'totalEvents',
  'annalsCount',
  'minFreeHeap',
  'freeHeap',
  'simStackHwm',
  'ioStackHwm',
  'flashCheckpointSeq',
  'flashRecovered',
  'espnowTxOk',
  'espnowTxDrops',
  'espnowRxOk',
  'espnowRecoveries',
  'resetReason',
].join(',');

/**
 * Format telemetry time-series samples as RFC-4180 CSV.
 */
export function formatTelemetryCsv(telemetryLog = []) {
  const lines = [CSV_HEADER];
  for (let i = 0; i < telemetryLog.length; i++) {
    const s = telemetryLog[i];
    if (!s) continue;
    const hw = s.hw;
    lines.push(
      [
        s.tsIso,
        s.tick,
        s.day,
        s.eraId,
        s.seasonId,
        s.activeFactions,
        s.warsActive,
        s.hegemonSharePct,
        s.eventsPerTick,
        s.totalEvents,
        s.annalsCount,
        hw ? hw.minFreeHeap : '',
        hw ? hw.freeHeap : '',
        hw ? hw.simStackHwm : '',
        hw ? hw.ioStackHwm : '',
        hw ? hw.flashCheckpointSeq : '',
        hw ? hw.flashRecovered : '',
        hw ? hw.espnowTxOk : '',
        hw ? hw.espnowTxDrops : '',
        hw ? hw.espnowRxOk : '',
        hw ? hw.espnowRecoveries : '',
        hw ? hw.resetReason : '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Trigger a browser file download without requiring server round-trips.
 */
export function triggerTextDownload(filename, textContent, mimeType = 'application/json') {
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  const blob = new Blob([textContent], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
