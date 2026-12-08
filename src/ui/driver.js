import {
  REGION_COUNT,
  FACTION_COUNT,
  WORLD_STATE_SIZE,
  HIST_EVENT_SIZE,
  HIST_EVENT_OFFSETS,
  WireFrameType,
  FactionAliveFlags,
} from '../sim/constants.js';
import { loadBalanceConfig, validateBalanceConfig } from '../sim/config.js';
import { WorldStateView, HistEventPool, unpackSalience, unpackCause } from '../sim/state.js';
import { SimEngine } from '../sim/engine.js';
import { ArchipelagoNode } from '../sim/archipelago.js';
import { computeMapDiff } from '../map/voronoi.js';
import { VirtualEspNow } from './virtual_espnow.js';
import { TapeReplay } from './tape_file.js';
import { NameLedger } from '../chronicler/lineage.js';
import { MechanicsProbe } from '../chronicler/probe.js';
import {
  AckFlags,
  CobsStreamDecoder,
  TapeRecordType,
  buildAckPayload,
  encodeWireFrame,
  parseBaseIndexPayload,
  parseTapeChunkPayload,
  parseTelemetryPayload,
} from './cobs.js';

const TICKS_PER_DAY = 2880;
const HISTORY_RING_SLOTS = TICKS_PER_DAY + 1;
const MAX_TELEMETRY_SAMPLES = 240;
let _autoBoardCounter = 0;

const LIVE_NOISE_INTERVAL_TICKS = 12; // CONFIG_TINYCIV_RF_ENTROPY_INTERVAL_TICKS

function randomU32() {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    return c.getRandomValues(new Uint32Array(1))[0] >>> 0;
  }
  return (Math.random() * 0x100000000) >>> 0;
}

function allocateDefaultBoardId() {
  _autoBoardCounter = (_autoBoardCounter + 1) >>> 0;
  if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return ((0x54430000 | (arr[0] & 0xFFFF)) >>> 0) || 0x54430001;
  }
  const mixed = (Date.now() ^ Math.imul(_autoBoardCounter, 2654435761)) >>> 0;
  return ((0x54430000 | (mixed & 0xFFFF)) >>> 0) || 0x54430001;
}

function deepCloneMutable(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function defaultBalanceFallback() {
  // Mirrors balance.json, for when it can't be fetched.
  return {
    meta: {
      schema_version: 1,
      default_tick_seconds: 30,
      ticks_per_day: 2880,
      num_regions: 48,
      max_factions: 16,
    },
    ai: {
      decision_pulse_ticks: 4,
      softmax_temp_min: 15,
      softmax_temp_base: 20,
      softmax_temp_max: 30,
      bandit_ewma_alpha_q8: 51,
    },
    anti_stagnation: {
      politics_pulse_ticks: 12,
      era_pulse_ticks: 120,
      hegemon_region_share_pct: 38,
      hegemon_ae_threshold: 55,
      partition_min_regions: 10,
      partition_max_legitimacy: 165,
      decadence_max_econ_penalty_pct: 66,
      decadence_max_combat_penalty_pct: 25,
      phoenix_min_factions: 3,
      axelrod_mutation_permille: 12,
    },
    asymmetric_scaling: {
      home_turf_damage_bonus_pct: 10,
      reverse_engineering_quad_scale: 4,
      ocean_attrition_pct: 25,
      missed_beacons_for_storm: 3,
    },
    soak_invariants: {
      seeds: 100,
      ticks_per_seed: 20000,
      min_factions_95pct_floor: 3,
      max_global_peace_consecutive_ticks: 300,
      min_events_per_tick: 0.045,
      max_events_per_tick: 0.5,
    },
  };
}

/**
 * Abstract SimDriver interface shared by LocalSimDriver (Phase 2) and WebSerialDriver (Phase 4).
 */
export class SimDriver {
  constructor() {
    this._listeners = new Set();
    this.isRunning = false;
    this.speedMultiplier = 1;
    this.driverName = 'SimDriver';
    this.status = 'Uninitialized';
    this._catchUps = [];
  }

  /** Genesis catch-ups found by the last tape replay (`TapeReplay.catchUps`, tasks.md 2.14). */
  getCatchUps() {
    return this._catchUps;
  }

  start() {
    throw new Error('SimDriver.start() must be implemented by subclass');
  }

  pause() {
    this.isRunning = false;
  }

  step(_ticks = 1) {
    throw new Error('SimDriver.step() must be implemented by subclass');
  }

  reset(_seed) {
    throw new Error('SimDriver.reset() must be implemented by subclass');
  }

  getStateView() {
    throw new Error('SimDriver.getStateView() must be implemented by subclass');
  }

  getEventPool() {
    throw new Error('SimDriver.getEventPool() must be implemented by subclass');
  }

  getBalanceConfig() {
    throw new Error('SimDriver.getBalanceConfig() must be implemented by subclass');
  }

  updateBalanceParam(_path, _value) {
    throw new Error('SimDriver.updateBalanceParam() must be implemented by subclass');
  }

  get24hMapDiff() {
    throw new Error('SimDriver.get24hMapDiff() must be implemented by subclass');
  }

  /** Who held each faction slot when, for naming old events (chronicler/lineage.js). */
  getNameLedger() {
    return this.nameLedger ?? null;
  }

  getTelemetryHistory() {
    throw new Error('SimDriver.getTelemetryHistory() must be implemented by subclass');
  }

  getArchipelagoStatus() {
    return {
      enabled: false,
      boardId: 0,
      peers: [],
      simStats: null,
      linkStats: null,
    };
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  _notify(reason = 'update') {
    for (const fn of this._listeners) {
      fn(this, reason);
    }
  }
}

/**
 * In-browser / Node.js local simulation driver wrapping SimEngine with a deep-cloned
 * balance config, 24h (2,880-tick) owner history ring, and live sparkline telemetry.
 */
export class LocalSimDriver extends SimDriver {
  constructor(options = {}) {
    super();
    this.driverName = 'LocalSimDriver';
    this.seed = (options.seed ?? 1337) >>> 0;
    this.boardId =
      options.boardId !== undefined
        ? (options.boardId >>> 0) || 0x54430001
        : allocateDefaultBoardId();
    this.ticksPerSec = options.ticksPerSec ?? 4;
    // Like a board with CONFIG_TINYCIV_LIVE_RF_ENTROPY: stir a truly random word into
    // the world's dice every 12 ticks and record it on the tape. Off by default so
    // tests and seed links stay reproducible; the dashboard turns it on.
    this.liveNoise = Boolean(options.liveNoise);

    const baseCfg = options.config ?? defaultBalanceFallback();
    this._config = deepCloneMutable(baseCfg);
    this.engine = new SimEngine(this._config);

    // 24h circular owner_id snapshot ring (2881 slots x 48 bytes)
    this._ownerRing = new Uint8Array(HISTORY_RING_SLOTS * REGION_COUNT);
    this._prevOwnersScratch = new Uint8Array(REGION_COUNT);
    this._telemetry = {
      ticks: [],
      activeFactions: [],
      hegemonSharePct: [],
      eventsPerTick: [],
    };
    this._lastSampleTick = 0;
    this._lastSampleWritten = 0;
    this._timerId = null;

    this._archipelagoEnabled = false;
    this._archipelagoOptions = null;
    this._archipelagoTransport = null;
    this._archipelagoNode = null;
    this._archipelagoUnsub = null;
    this._tapeRecords = [];
    this.nameLedger = new NameLedger();

    if (options.autoInit !== false) {
      this.reset(this.seed);
    }
    this.status = 'Local simulation active';
  }

  /**
   * Async factory that loads balance.json, deep-clones it, and initializes the simulation.
   */
  static async create(options = {}) {
    let loadedConfig = options.config;
    if (!loadedConfig) {
      loadedConfig = await loadBalanceConfig(options.balanceUrl);
    }
    return new LocalSimDriver({ ...options, config: loadedConfig });
  }

  async loadRuntimeBalance(balanceUrl) {
    const frozenCfg = await loadBalanceConfig(balanceUrl);
    this._config = deepCloneMutable(frozenCfg);
    this.engine.config = this._config;
    this._notify('config');
    return this._config;
  }

  _recordOwnerSnapshot(tick) {
    const slot = tick % HISTORY_RING_SLOTS;
    const base = slot * REGION_COUNT;
    const state = this.engine.state;
    for (let r = 0; r < REGION_COUNT; r++) {
      this._ownerRing[base + r] = state.getRegionOwnerId(r);
    }
  }

  _recordTelemetrySample(force = false) {
    const state = this.engine.state;
    const events = this.engine.events;
    const tick = state.getTick();
    const dt = tick - this._lastSampleTick;
    if (!force && dt < 4) return;

    const activeFactions = state.getActiveFactions();
    let maxRegs = 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      const n = state.getFactionNumRegions(f);
      if (n > maxRegs) maxRegs = n;
    }
    const hegemonSharePct = Number(((maxRegs * 100) / REGION_COUNT).toFixed(1));
    const deltaEv = events.totalWritten - this._lastSampleWritten;
    const eventsPerTick = dt > 0 ? Number((deltaEv / dt).toFixed(3)) : 0;

    this._lastSampleTick = tick;
    this._lastSampleWritten = events.totalWritten;

    const t = this._telemetry;
    t.ticks.push(tick);
    t.activeFactions.push(activeFactions);
    t.hegemonSharePct.push(hegemonSharePct);
    t.eventsPerTick.push(eventsPerTick);

    if (t.ticks.length > MAX_TELEMETRY_SAMPLES) {
      t.ticks.shift();
      t.activeFactions.shift();
      t.hegemonSharePct.shift();
      t.eventsPerTick.shift();
    }
  }

  reset(seed = this.seed) {
    this.pause();
    this.seed = (seed >>> 0) || 1;
    this.clockAnchor = null; // { tick, epochMs } for a world loaded from a tape
    this.engine.init(this.seed, this.boardId);
    // Watch the mechanics for the live edition's why cards and odds (tasks.md 2.5-2.7).
    this.engine.probe = new MechanicsProbe();
    this.nameLedger.reset();
    this.nameLedger.observe(this.engine.state);
    this._ownerRing.fill(0xFF);
    this._recordOwnerSnapshot(0);
    this._catchUps = [];
    this._tapeRecords = [
      {
        type: TapeRecordType.SESSION,
        tick: 0,
        reasonBoot: 1,
        flags: 0x01,
        unixEpochSec: Math.floor(Date.now() / 1000),
        sessionIndex: 1,
      },
    ];

    this._telemetry.ticks.length = 0;
    this._telemetry.activeFactions.length = 0;
    this._telemetry.hegemonSharePct.length = 0;
    this._telemetry.eventsPerTick.length = 0;
    this._lastSampleTick = 0;
    this._lastSampleWritten = this.engine.events.totalWritten;
    this._recordTelemetrySample(true);

    if (this._archipelagoEnabled && this._archipelagoTransport) {
      const opts = this._archipelagoOptions ?? {};
      const node = new ArchipelagoNode(this.engine, {
        transport: this._archipelagoTransport,
        beaconInterval: opts.beaconInterval,
        missionInterval: opts.missionInterval,
        allowCatchUp: opts.allowCatchUp,
        maxCatchUpTicks: opts.maxCatchUpTicks,
        portsOpen: opts.portsOpen,
      });
      if (this._archipelagoUnsub) {
        this._archipelagoUnsub();
      }
      this._archipelagoNode = node;
      this._archipelagoUnsub = this._archipelagoTransport.onReceive((bytes) => {
        node.receivePacket(bytes);
        this._notify('archipelago_rx');
      });
      this.engine.attachArchipelago(node);
      node.sendBeacon();
    }

    this._notify('reset');
  }

  /** One tick in the board's live order: noise (if due) -> step (schemas.md §5.4). */
  _advanceOne() {
    if (this.liveNoise && this.engine.state.getTick() % LIVE_NOISE_INTERVAL_TICKS === 0) {
      this.injectSimulatedNoise(randomU32());
    }
    this.engine.step();
    this.nameLedger.observe(this.engine.state);
    const tick = this.engine.state.getTick();
    this._recordOwnerSnapshot(tick);
    return tick;
  }

  setLiveNoise(enabled) {
    this.liveNoise = Boolean(enabled);
    this._notify('config');
  }

  /**
   * Rebuild a world from a tape (a board dock or a desktop `npm run world` file):
   * seed + board, then every recorded input at its tick, exactly as boot recovery does.
   */
  async loadTapeWorld({ seed, boardId, records, targetTick, epochSec = 0, chunkSize = 240, onProgress } = {}) {
    this.pause();
    if (boardId !== undefined) this.boardId = (boardId >>> 0) || 0x54430001;
    const live = this.liveNoise;
    this.liveNoise = false;
    this.reset(seed);
    // The board's sea-lanes node (TX muted) replaces any virtual-archipelago node,
    // so recorded packets and Genesis catch-up replay as they were lived.
    const replay = new TapeReplay(this.engine, records ?? []);
    const end = targetTick >>> 0;
    await new Promise((resolve) => {
      const pump = () => {
        for (let n = 0; n < chunkSize && this.engine.state.getTick() < end; n++) {
          replay.advanceOne();
          this.nameLedger.observe(this.engine.state);
          const tick = this.engine.state.getTick();
          this._recordOwnerSnapshot(tick);
          if (tick % 24 === 0) this._recordTelemetrySample(true);
        }
        if (this.engine.state.getTick() < end) {
          if (typeof onProgress === 'function') onProgress(this.engine.state.getTick() / end);
          setTimeout(pump, 0);
        } else {
          resolve();
        }
      };
      pump();
    });
    replay.applyDue(); // inputs stamped with the final tick (e.g. a Long Night at dock time)
    this._tapeRecords = (records ?? []).slice();
    this._catchUps = replay.catchUps.slice();
    // The tape's dock time belongs to its last tick, so clock stamps match the day it was lived.
    this.clockAnchor = epochSec > 0 ? { tick: this.engine.state.getTick(), epochMs: epochSec * 1000 } : null;
    this.liveNoise = live;
    this._recordTelemetrySample(true);
    this._notify('fastForward');
    return this.engine.state.getTick();
  }

  step(ticks = 1) {
    const count = Math.max(0, ticks | 0);
    for (let i = 0; i < count; i++) {
      const tick = this._advanceOne();
      if (tick % 12 === 0 || count <= 4) {
        this._recordTelemetrySample(count === 1);
      }
    }
    if (count > 0) {
      this._notify('step');
    }
    return this.engine.state.getTick();
  }

  setExternalTempDelta(deltaC) {
    const tick = this.engine.state.getTick();
    this.engine.setExternalTempDelta(deltaC);
    this._tapeRecords.push({
      type: TapeRecordType.TEMP,
      tick,
      tempC: (28 + (deltaC | 0)),
      baselineC: 28,
      deltaC: deltaC | 0,
    });
    this._notify('temp');
  }

  fastForward24h(options = {}) {
    const total = options.ticks ?? TICKS_PER_DAY;
    if (!options.chunked) {
      this.step(total);
      this._recordTelemetrySample(true);
      this._notify('fastForward');
      return {
        tick: this.engine.state.getTick(),
        mapDiff: this.get24hMapDiff(),
      };
    }

    const chunkSize = options.chunkSize ?? 120;
    let remaining = total;
    return new Promise((resolve) => {
      const pump = () => {
        const n = Math.min(chunkSize, remaining);
        for (let i = 0; i < n; i++) {
          const tick = this._advanceOne();
          if (tick % 24 === 0) {
            this._recordTelemetrySample(true);
          }
        }
        remaining -= n;
        if (remaining > 0) {
          if (typeof options.onProgress === 'function') {
            options.onProgress((total - remaining) / total);
          }
          setTimeout(pump, 0);
        } else {
          this._recordTelemetrySample(true);
          this._notify('fastForward');
          resolve({
            tick: this.engine.state.getTick(),
            mapDiff: this.get24hMapDiff(),
          });
        }
      };
      setTimeout(pump, 0);
    });
  }

  setTicksPerSec(tps) {
    this.ticksPerSec = Math.max(1, Number(tps) || 1);
    if (this.isRunning) {
      this.pause();
      this.start();
    }
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.status = `Running (${this.ticksPerSec} ticks/s)`;

    const intervalMs = Math.max(16, Math.round(1000 / Math.min(this.ticksPerSec, 60)));
    const stepsPerInterval = Math.max(1, Math.round((this.ticksPerSec * intervalMs) / 1000));

    this._timerId = setInterval(() => {
      if (!this.isRunning) return;
      this.step(stepsPerInterval);
    }, intervalMs);

    this._notify('start');
  }

  pause() {
    super.pause();
    if (this._timerId !== null) {
      clearInterval(this._timerId);
      this._timerId = null;
    }
    this.status = 'Paused';
    this._notify('pause');
  }

  getStateView() {
    return this.engine.state;
  }

  getEventPool() {
    return this.engine.events;
  }

  getBalanceConfig() {
    return this._config;
  }

  /**
   * Mutate a runtime balance parameter by dot-path (e.g. 'ai.softmax_temp_base')
   * without ever touching balance.json on disk.
   */
  updateBalanceParam(path, value) {
    const parts = String(path).split('.');
    if (parts.length !== 2) {
      throw new Error(`Expected "section.key" path, got "${path}"`);
    }
    const [sec, key] = parts;
    if (!this._config[sec] || !(key in this._config[sec])) {
      throw new Error(`Unknown balance parameter "${path}"`);
    }

    const prev = this._config[sec][key];
    const nextVal = typeof prev === 'number' && Number.isInteger(prev) ? Math.round(value) : Number(value);
    this._config[sec][key] = nextVal;

    // Keep softmax_temp_min <= base <= max valid if adjusted via slider
    if (sec === 'ai') {
      if (key === 'softmax_temp_min' && this._config.ai.softmax_temp_base < nextVal) {
        this._config.ai.softmax_temp_base = nextVal;
      }
      if (key === 'softmax_temp_max' && this._config.ai.softmax_temp_base > nextVal) {
        this._config.ai.softmax_temp_base = nextVal;
      }
      if (key === 'softmax_temp_base') {
        if (nextVal < this._config.ai.softmax_temp_min) {
          this._config.ai.softmax_temp_min = nextVal;
        }
        if (nextVal > this._config.ai.softmax_temp_max) {
          this._config.ai.softmax_temp_max = nextVal;
        }
      }
    }

    const check = validateBalanceConfig(this._config);
    if (!check.valid) {
      this._config[sec][key] = prev;
      throw new Error(`Invalid value for ${path}: ${check.errors.join('; ')}`);
    }

    this._notify('config');
    return this._config[sec][key];
  }

  get24hMapDiff() {
    const tick = this.engine.state.getTick();
    const refTick = tick >= TICKS_PER_DAY ? tick - TICKS_PER_DAY : 0;
    const slot = refTick % HISTORY_RING_SLOTS;
    const base = slot * REGION_COUNT;
    this._prevOwnersScratch.set(this._ownerRing.subarray(base, base + REGION_COUNT));
    return computeMapDiff(this._prevOwnersScratch, this.engine.state);
  }

  getTelemetryHistory() {
    return this._telemetry;
  }

  getTapeRecords() {
    return this._tapeRecords;
  }

  injectSimulatedNoise(rfWord) {
    const tick = this.engine.state.getTick();
    this.engine.mixEntropy(rfWord >>> 0);
    this._tapeRecords.push({ type: TapeRecordType.NOISE, tick, rfWord: rfWord >>> 0 });
  }

  setExternalTempDelta(deltaC) {
    const tick = this.engine.state.getTick();
    this.engine.setExternalTempDelta(deltaC | 0);
    this._tapeRecords.push({
      type: TapeRecordType.TEMP,
      tick,
      tempC: 25 + (deltaC | 0),
      baselineC: 25,
      deltaC: deltaC | 0,
    });
  }

  enableArchipelago(options = {}) {
    if (this._archipelagoEnabled) {
      this.disableArchipelago();
    }

    const transport = new VirtualEspNow({
      bus: options.bus ?? null,
      channelName: options.channelName ?? 'espciv-archipelago-v1',
      boardId: this.boardId,
      dropRate: options.dropRate ?? 0.03,
      minLatencyMs: options.minLatencyMs ?? 50,
      maxLatencyMs: options.maxLatencyMs ?? 300,
      rngSeed:
        options.rngSeed !== undefined
          ? options.rngSeed
          : ((this.seed ^ this.boardId) >>> 0) || 1,
      useBroadcastChannel: options.useBroadcastChannel ?? !options.bus,
    });

    const node = new ArchipelagoNode(this.engine, {
      transport,
      beaconInterval: options.beaconInterval,
      missionInterval: options.missionInterval,
      allowCatchUp: options.allowCatchUp,
      maxCatchUpTicks: options.maxCatchUpTicks,
      portsOpen: options.portsOpen,
    });

    this._archipelagoEnabled = true;
    this._archipelagoOptions = { ...options };
    this._archipelagoTransport = transport;
    this._archipelagoNode = node;
    this._archipelagoUnsub = transport.onReceive((bytes) => {
      node.receivePacket(bytes);
      this._notify('archipelago_rx');
    });

    this.engine.attachArchipelago(node);
    node.sendBeacon();
    this._notify('archipelago');
    return this.getArchipelagoStatus();
  }

  disableArchipelago() {
    this.engine.detachArchipelago();
    if (this._archipelagoUnsub) {
      this._archipelagoUnsub();
      this._archipelagoUnsub = null;
    }
    if (this._archipelagoTransport) {
      this._archipelagoTransport.close();
      this._archipelagoTransport = null;
    }
    this._archipelagoNode = null;
    this._archipelagoEnabled = false;
    this._archipelagoOptions = null;
    this._notify('archipelago');
  }

  getArchipelagoStatus() {
    if (!this._archipelagoEnabled || !this._archipelagoNode || !this._archipelagoTransport) {
      return {
        enabled: false,
        boardId: this.boardId,
        peers: [],
        simStats: null,
        linkStats: null,
      };
    }
    const interval = this._archipelagoNode.beaconInterval || 24;
    const peers = this._archipelagoNode.getPeers().map((p) => ({
      ...p,
      missedBeacons: Math.floor(p.ticksSinceLastRx / interval),
    }));
    return {
      enabled: true,
      boardId: this.boardId,
      peers,
      simStats: this._archipelagoNode.getStats(),
      linkStats: this._archipelagoTransport.getStats(),
    };
  }
}

/**
 * Phase 4 WebSerial COBS + CRC-16 Driver (T4.3).
 * Connects to ESP32 USB-Serial-JTAG using the exact same WorldStateView / HistEventPool contract.
 */
export class WebSerialDriver extends SimDriver {
  constructor() {
    super();
    this.nameLedger = new NameLedger();
    this.driverName = 'WebSerialDriver';
    this.status = 'WebSerial disconnected — click "Connect ESP32"';
    this.connected = false;

    this._state = new WorldStateView();
    this._scratchState = new WorldStateView();
    this._events = new HistEventPool();
    this._hasSnapshot = false;
    this._currentSeed = 0;

    this._ownerRing = new Uint8Array(HISTORY_RING_SLOTS * REGION_COUNT);
    this._ownerRing.fill(0xFF);
    this._prevOwnersScratch = new Uint8Array(REGION_COUNT);
    this._telemetry = {
      ticks: [],
      activeFactions: [],
      hegemonSharePct: [],
      eventsPerTick: [],
    };
    this._lastSampleTick = 0;
    this._lastSampleWritten = 0;
    this._hwTelemetry = null;
    this._lastSyncTime = 0;
    this._tapeRecords = [];
    this._tapeSynced = false;
    this._tapeEventSigs = new Set();
    // A base station lists the islands it archives (BASE_INDEX, tasks.md 3.12); `_boardIndex`
    // picks the one it serves. An island never sends the index, so `baseIndex` stays null.
    this._baseIndex = null;
    this._boardIndex = 0;
    // Asking again (0.6 feedback, 2026-12-08): the last request that loads an island (it asks for the
    // tape), when it went out, and when anything of the island last came back. A request can be lost on
    // the wire; the base's index, which it sends every 5 s unasked, is the cue to ask again.
    this._askFlags = 0;
    this._askAtMs = 0;
    this._islandRxAtMs = 0;
    this.askAgainAfterMs = 4000;
    this.askedAgain = 0;
    this._dropTapeUntilStart = false;
    this.clockAnchor = null;

    this._port = null;
    this._reader = null;
    this._writer = null;
    this._readLoopPromise = null;
    this._closing = false;

    this._decoder = new CobsStreamDecoder((frame) => this._handleFrame(frame));
  }

  isSupported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect(options = {}) {
    if (!this.isSupported()) {
      throw new Error('WebSerial API unavailable in this browser (use Chrome/Edge)');
    }
    if (this.connected) {
      await this.disconnect();
    }

    let port = options.port ?? null;
    if (!port) {
      try {
        port = await navigator.serial.requestPort({
          // Espressif native USB (C3/C5/C6/S3), Silicon Labs CP210x and WCH CH340
          // bridges (classic ESP32 boards such as the WROOM).
          filters: [{ usbVendorId: 0x303A }, { usbVendorId: 0x10C4 }, { usbVendorId: 0x1A86 }],
        });
      } catch (err) {
        if (options.strictFilter) throw err;
        port = await navigator.serial.requestPort();
      }
    }

    // 460800 = HOST_LINK_UART_BAUD in firmware (UART-bridge boards); native-USB boards ignore it.
    await port.open({ baudRate: options.baudRate ?? 460800 });
    // Chrome raises DTR and RTS on open. Changing those lines resets an ESP32
    // (USB-Serial-JTAG reset logic, or the auto-reset transistors on a bridge
    // board), so drop both together now and keep them low; a docked board must
    // never get a Long Night (`history.md` 0.3, same as tape_dump.py).
    await this._holdLinesLow(port);
    return this.connectStream(port.readable, port.writable, port);
  }

  async _holdLinesLow(port) {
    // RTS first, then DTR: an ESP32 resets while RTS is high and DTR low
    // (esptool's reset step), so never pass through that state on the way down.
    try {
      if (port && typeof port.setSignals === 'function') {
        await port.setSignals({ requestToSend: false });
        await port.setSignals({ dataTerminalReady: false });
      }
    } catch {
      // some bridges reject control lines; nothing to hold then
    }
  }

  async connectStream(readable, writable, port = null) {
    if (this.connected) {
      await this.disconnect();
    }
    this._port = port;
    this._closing = false;
    this._decoder.reset();
    this._reader = readable ? readable.getReader() : null;
    this._writer = writable ? writable.getWriter() : null;
    this.connected = true;
    this.isRunning = true;
    this.status = 'ESP32 connected — awaiting WorldState snapshot…';
    this._notify('status');

    this._readLoopPromise = this._runReadLoop();

    // Request full snapshot, annals, telemetry, and chronicle tape, and set wall clock
    this._baseIndex = null;
    this._boardIndex = 0;
    this._dropTapeUntilStart = false;
    this.clockAnchor = null;
    this._tapeRecords = [];
    this._tapeSynced = false;
    this._tapeEventSigs.clear();
    await this.requestSync(
      AckFlags.REQ_SNAPSHOT |
        AckFlags.REQ_ANNALS |
        AckFlags.REQ_TELEMETRY |
        AckFlags.REQ_TAPE |
        AckFlags.SET_CLOCK,
      0,
      Math.floor(Date.now() / 1000)
    );
    return true;
  }

  async disconnect() {
    this._closing = true;
    this.isRunning = false;
    this.connected = false;

    try {
      if (this._reader) {
        await this._reader.cancel();
      }
    } catch {
      // ignore cancel error
    }
    if (this._readLoopPromise) {
      try {
        await this._readLoopPromise;
      } catch {
        // ignore read loop teardown error
      }
      this._readLoopPromise = null;
    }
    try {
      if (this._reader) {
        this._reader.releaseLock();
        this._reader = null;
      }
    } catch {
      // ignore
    }
    try {
      if (this._writer) {
        this._writer.releaseLock();
        this._writer = null;
      }
    } catch {
      // ignore
    }
    try {
      if (this._port) {
        await this._holdLinesLow(this._port);
        await this._port.close();
        this._port = null;
      }
    } catch {
      // ignore
    }

    this.status = 'WebSerial disconnected';
    this._notify('status');
  }

  async _runReadLoop() {
    if (!this._reader) return;
    try {
      while (!this._closing) {
        const { value, done } = await this._reader.read();
        if (done) break;
        if (value && value.length > 0) {
          this._decoder.push(value);
        }
      }
    } catch (err) {
      if (!this._closing) {
        this.status = `Serial read error: ${err?.message || err}`;
        this.connected = false;
        this.isRunning = false;
        this._notify('status');
      }
    }
  }

  async sendFrame(frameType, payloadBytes = new Uint8Array(0)) {
    if (!this._writer) return false;
    // A delimiter first: bytes the board kept from before (an earlier session, noise as the port opened)
    // end there as a bad frame of their own instead of spoiling this one. A lone 0x00 is ignored.
    const framed = encodeWireFrame(frameType, payloadBytes);
    const out = new Uint8Array(framed.length + 1);
    out.set(framed, 1);
    await this._writer.write(out);
    return true;
  }

  async requestSync(
    flags = AckFlags.REQ_SNAPSHOT | AckFlags.REQ_ANNALS | AckFlags.REQ_TELEMETRY,
    tickMsOverride = 0,
    unixEpochSec = 0
  ) {
    const payload = buildAckPayload(0, flags, tickMsOverride, unixEpochSec, this._boardIndex);
    if (flags & AckFlags.REQ_TAPE) {
      this._askFlags = flags;
      this._askAtMs = Date.now();
    }
    return this.sendFrame(WireFrameType.ACK, payload);
  }

  /**
   * The island asked for hasn't come (or stopped coming) and the base is still talking: ask again,
   * from its snapshot, with the same flags (the clock too, if the lost request set it).
   */
  _maybeAskAgain() {
    if (!this.connected || !this._askFlags || this.islandReady) return false;
    const now = Date.now();
    if (now - Math.max(this._askAtMs, this._islandRxAtMs) < this.askAgainAfterMs) return false;
    this._tapeRecords = [];
    this._tapeSynced = false;
    this._lastTapeChunkSeq = undefined;
    this._dropTapeUntilStart = true; // a stalled tape's late chunks are dropped; this one starts at 0
    this.askedAgain++;
    const n = this._baseIndex?.length ?? 0;
    this.status = n ? `Base station — no answer yet for island ${this._boardIndex + 1} of ${n}; asking again…` : 'ESP32 — no answer yet; asking again…';
    this._notify('status');
    const flags = this._askFlags;
    this.requestSync(flags, 0, flags & AckFlags.SET_CLOCK ? Math.floor(now / 1000) : 0).catch(() => {});
    return true;
  }

  /** The base station's archived islands (`parseBaseIndexPayload` entries), or null on an island. */
  get baseIndex() {
    return this._baseIndex;
  }

  /** Which of the base's islands this driver shows (`board_index`). */
  get boardIndex() {
    return this._boardIndex;
  }

  /** The current island's snapshot and its whole tape are here (the tape's last chunk came). */
  get islandReady() {
    return this._hasSnapshot && this._tapeSynced;
  }

  /**
   * Show another island archived on the base (tasks.md 3.12): forget the current world and
   * ask the base for that island's snapshot, telemetry and tape. The clock isn't set again.
   */
  async selectIsland(index) {
    const i = index | 0;
    if (!this.connected || !this._baseIndex || i < 0 || i >= this._baseIndex.length || i === this._boardIndex) return false;
    this._boardIndex = i;
    this._hasSnapshot = false;
    this._events = new HistEventPool();
    this._tapeRecords = [];
    this._tapeSynced = false;
    this._tapeEventSigs.clear();
    this._lastTapeChunkSeq = undefined;
    this._hwTelemetry = null;
    // Chunks of the last island's tape may still be on the wire: wait for this one's chunk 0.
    this._dropTapeUntilStart = true;
    this._applyBaseClock();
    this.status = `Base station — loading island ${i + 1} of ${this._baseIndex.length}…`;
    this._notify('status');
    return this.requestSync(AckFlags.REQ_SNAPSHOT | AckFlags.REQ_ANNALS | AckFlags.REQ_TELEMETRY | AckFlags.REQ_TAPE);
  }

  // From a base, "now" for the island is when the base last got its snapshot, not this
  // moment (same as `espciv pull`, which saves `snapshot_unix` as the pull time).
  _applyBaseClock() {
    const e = this._baseIndex?.[this._boardIndex];
    this.clockAnchor = e && e.snapshotUnix > 0 ? { tick: e.snapshotTick, epochMs: e.snapshotUnix * 1000 } : null;
  }

  async requestTapeSync() {
    this._tapeRecords = [];
    this._tapeSynced = false;
    return this.requestSync(AckFlags.REQ_TAPE);
  }

  async clearBoardTape() {
    this._tapeRecords = [];
    this._tapeSynced = false;
    this._tapeEventSigs.clear();
    const ok = await this.requestSync(AckFlags.CLEAR_TAPE);
    this._notify('tape');
    return ok;
  }

  _recordOwnerSnapshot(tick) {
    const slot = tick % HISTORY_RING_SLOTS;
    const base = slot * REGION_COUNT;
    for (let r = 0; r < REGION_COUNT; r++) {
      this._ownerRing[base + r] = this._state.getRegionOwnerId(r);
    }
  }

  _recordTelemetrySample(force = false) {
    if (!this._hasSnapshot) return;
    const tick = this._state.getTick();
    const dt = tick - this._lastSampleTick;
    if (!force && dt < 4) return;

    const activeFactions = this._state.getActiveFactions();
    let maxRegs = 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((this._state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      const n = this._state.getFactionNumRegions(f);
      if (n > maxRegs) maxRegs = n;
    }
    const hegemonSharePct = Number(((maxRegs * 100) / REGION_COUNT).toFixed(1));
    const deltaEv = this._events.totalWritten - this._lastSampleWritten;
    const eventsPerTick = dt > 0 ? Number((deltaEv / dt).toFixed(3)) : 0;

    this._lastSampleTick = tick;
    this._lastSampleWritten = this._events.totalWritten;

    const t = this._telemetry;
    t.ticks.push(tick);
    t.activeFactions.push(activeFactions);
    t.hegemonSharePct.push(hegemonSharePct);
    t.eventsPerTick.push(eventsPerTick);

    if (t.ticks.length > MAX_TELEMETRY_SAMPLES) {
      t.ticks.shift();
      t.activeFactions.shift();
      t.hegemonSharePct.shift();
      t.eventsPerTick.shift();
    }
  }

  _handleFrame(frame) {
    if (frame.frameType === WireFrameType.WORLD_STATE) {
      if (frame.payload.byteLength !== WORLD_STATE_SIZE) {
        this._decoder.framingErrors++;
        return;
      }
      this._scratchState.bytes.set(frame.payload);
      if (!this._scratchState.verifyCrc32()) {
        this._decoder.crcErrors++;
        return;
      }
      // After picking another island on a base, a snapshot of the last one may still arrive.
      const want = this._baseIndex?.[this._boardIndex];
      if (want && this._scratchState.getBoardId() >>> 0 !== want.boardId >>> 0) return;

      const incomingSeed = this._scratchState.getWorldSeed();
      const seedChanged = !this._hasSnapshot || incomingSeed !== this._currentSeed;

      this._state.bytes.set(frame.payload);
      this._hasSnapshot = true;
      this._islandRxAtMs = Date.now();
      if (seedChanged) this.nameLedger.reset();
      this.nameLedger.observe(this._state);
      this._currentSeed = incomingSeed;
      this._lastSyncTime = Date.now();

      if (seedChanged) {
        this._ownerRing.fill(0xFF);
        this._telemetry.ticks.length = 0;
        this._telemetry.activeFactions.length = 0;
        this._telemetry.hegemonSharePct.length = 0;
        this._telemetry.eventsPerTick.length = 0;
        this._lastSampleTick = this._state.getTick();
        this._lastSampleWritten = this._events.totalWritten;
        this._recordOwnerSnapshot(this._state.getTick());
        this._recordTelemetrySample(true);
        this._updateStatusLine();
        this._notify('reset');
      } else {
        this._recordOwnerSnapshot(this._state.getTick());
        this._recordTelemetrySample(true);
        this._updateStatusLine();
        this._notify('snapshot');
      }
      return;
    }

    if (frame.frameType === WireFrameType.HIST_EVENT_BATCH) {
      const len = frame.payload.byteLength;
      if (len === 0 || len % HIST_EVENT_SIZE !== 0) {
        this._decoder.framingErrors++;
        return;
      }
      const count = len / HIST_EVENT_SIZE;
      const view = new DataView(
        frame.payload.buffer,
        frame.payload.byteOffset,
        frame.payload.byteLength
      );
      for (let i = 0; i < count; i++) {
        const off = i * HIST_EVENT_SIZE;
        const sc = view.getUint8(off + HIST_EVENT_OFFSETS.salience_cause);
        this._events.pushEvent(
          view.getUint32(off + HIST_EVENT_OFFSETS.tick, true),
          view.getUint8(off + HIST_EVENT_OFFSETS.event_type),
          unpackSalience(sc),
          unpackCause(sc),
          view.getUint8(off + HIST_EVENT_OFFSETS.actor_a),
          view.getUint8(off + HIST_EVENT_OFFSETS.actor_b),
          view.getUint8(off + HIST_EVENT_OFFSETS.region_id),
          view.getUint8(off + HIST_EVENT_OFFSETS.era_id),
          view.getInt16(off + HIST_EVENT_OFFSETS.mag_a, true),
          view.getInt16(off + HIST_EVENT_OFFSETS.mag_b, true),
          view.getUint16(off + HIST_EVENT_OFFSETS.aux_ref, true)
        );
      }
      // Acknowledge batch so firmware advances its rolling read pointer
      this.sendFrame(WireFrameType.ACK, buildAckPayload(count, 0, 0)).catch(() => {});
      this._notify('events');
      return;
    }

    if (frame.frameType === WireFrameType.ANNALS_DUMP) {
      const len = frame.payload.byteLength;
      if (len % HIST_EVENT_SIZE !== 0) {
        this._decoder.framingErrors++;
        return;
      }
      const count = Math.min(len / HIST_EVENT_SIZE, this._events.annalsCapacity);
      const base = this._events.rollingCapacity * HIST_EVENT_SIZE;
      this._events.bytes.set(
        frame.payload.subarray(0, count * HIST_EVENT_SIZE),
        base
      );
      this._events.annalsCount = count;
      this._notify('events');
      return;
    }

    if (frame.frameType === WireFrameType.TELEMETRY) {
      const parsed = parseTelemetryPayload(frame.payload);
      if (!parsed) {
        this._decoder.framingErrors++;
        return;
      }
      this._hwTelemetry = parsed;
      this._updateStatusLine();
      this._notify('telemetry');
      return;
    }

    if (frame.frameType === WireFrameType.BASE_INDEX) {
      const parsed = parseBaseIndexPayload(frame.payload);
      if (!parsed) {
        this._decoder.framingErrors++;
        return;
      }
      const changed = JSON.stringify(parsed) !== JSON.stringify(this._baseIndex);
      this._baseIndex = parsed;
      if (this._boardIndex >= parsed.length) this._boardIndex = 0;
      this._applyBaseClock();
      if (changed) this._notify('baseIndex');
      this._maybeAskAgain();
      return;
    }

    if (frame.frameType === WireFrameType.TAPE_CHUNK) {
      const parsed = parseTapeChunkPayload(frame.payload);
      if (!parsed) {
        this._decoder.framingErrors++;
        return;
      }
      if (this._dropTapeUntilStart) {
        // The base answers in order (snapshot, then tape), so this island's chunk 0 comes
        // after its snapshot; anything before that is the last island's.
        if (parsed.chunkSeq !== 0 || !this._hasSnapshot) return;
        this._dropTapeUntilStart = false;
      }
      // Each tape request restarts at chunk 0; a repeat of the last chunk's
      // number is a resend after a failed USB write and is already applied.
      if (parsed.chunkSeq !== 0 && parsed.chunkSeq === this._lastTapeChunkSeq) return;
      this._lastTapeChunkSeq = parsed.chunkSeq;
      this._islandRxAtMs = Date.now();
      for (let i = 0; i < parsed.records.length; i++) {
        const rec = parsed.records[i];
        this._tapeRecords.push(rec);
        if (rec.type === TapeRecordType.EVENT && rec.event) {
          const ev = rec.event;
          const sig = `${ev.tick}:${ev.eventType}:${ev.actorA}:${ev.actorB}:${ev.regionId}`;
          if (!this._tapeEventSigs.has(sig)) {
            this._tapeEventSigs.add(sig);
            this._events.pushEvent(
              ev.tick,
              ev.eventType,
              ev.salience,
              ev.causeTag,
              ev.actorA,
              ev.actorB,
              ev.regionId,
              ev.eraId,
              ev.magA,
              ev.magB,
              ev.auxRef
            );
          }
        }
      }
      if (parsed.isEof) {
        this._tapeSynced = true;
      }
      this._updateStatusLine();
      this._notify('tape');
    }
  }

  _updateStatusLine() {
    if (!this.connected) return;
    const t = this._hwTelemetry;
    const seedHex = this._hasSnapshot
      ? `0x${(this._currentSeed >>> 0).toString(16).toUpperCase()}`
      : '—';
    const boardHex = this._hasSnapshot
      ? `0x${(this._state.getBoardId() >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
      : '—';
    if (t) {
      this.status =
        `ESP32 ${boardHex} (Seed ${seedHex}) · Tick ${t.tick} · MinHeap ${Math.round(t.minFreeHeap / 1024)} KB · ` +
        `StackHWM ${t.simStackHwm}/${t.ioStackHwm} B · FlashSeq #${t.flashCheckpointSeq}` +
        `${t.flashRecovered ? ' (Recovered)' : ''} · ESP-NOW TX/RX/Drop ${t.espnowTxOk}/${t.espnowRxOk}/${t.espnowTxDrops}`;
    } else if (this._hasSnapshot) {
      this.status = `ESP32 ${boardHex} (Seed ${seedHex}) · Tick ${this._state.getTick()} · Connected`;
    }
  }

  start() {
    if (this.connected) {
      this.requestSync(AckFlags.REQ_SNAPSHOT | AckFlags.REQ_TELEMETRY).catch(() => {});
    }
    return this.connected;
  }

  pause() {
    super.pause();
  }

  step() {
    if (this.connected) {
      this.requestSync(AckFlags.REQ_SNAPSHOT | AckFlags.REQ_TELEMETRY).catch(() => {});
    }
    return this._hasSnapshot ? this._state.getTick() : 0;
  }

  reset() {
    if (this.connected) {
      this.requestSync(
        AckFlags.REQ_SNAPSHOT | AckFlags.REQ_ANNALS | AckFlags.REQ_TELEMETRY
      ).catch(() => {});
    }
  }

  getStateView() {
    return this._hasSnapshot ? this._state : null;
  }

  getEventPool() {
    return this._hasSnapshot ? this._events : null;
  }

  getBalanceConfig() {
    return null;
  }

  updateBalanceParam() {
    throw new Error('Runtime balance sliders apply to LocalSimDriver only');
  }

  get24hMapDiff() {
    if (!this._hasSnapshot) {
      return {
        flippedCount: 0,
        changes: [],
        changedMask: new Uint8Array(REGION_COUNT),
      };
    }
    const tick = this._state.getTick();
    const refTick = tick >= TICKS_PER_DAY ? tick - TICKS_PER_DAY : 0;
    const slot = refTick % HISTORY_RING_SLOTS;
    const base = slot * REGION_COUNT;
    this._prevOwnersScratch.set(this._ownerRing.subarray(base, base + REGION_COUNT));
    return computeMapDiff(this._prevOwnersScratch, this._state);
  }

  getTelemetryHistory() {
    return this._telemetry;
  }

  getTapeRecords() {
    return this._tapeRecords;
  }

  getHwTelemetry() {
    return this._hwTelemetry;
  }

  isTapeSynced() {
    return this._tapeSynced;
  }

  getArchipelagoStatus() {
    return {
      enabled: this.connected,
      boardId: this._hasSnapshot ? this._state.getBoardId() : 0,
      peers: [],
      simStats: null,
      linkStats: this._hwTelemetry
        ? {
            txSent: this._hwTelemetry.espnowTxOk,
            rxDelivered: this._hwTelemetry.espnowRxOk,
            txDropped: this._hwTelemetry.espnowTxDrops,
            crcErrors: this._decoder.crcErrors,
          }
        : null,
    };
  }
}
