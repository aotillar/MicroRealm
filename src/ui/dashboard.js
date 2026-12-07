import {
  FACTION_COUNT,
  REGION_COUNT,
  REGION_UNOWNED,
  RegionBiomeFlags,
  FactionAliveFlags,
} from '../sim/constants.js';
import {
  buildIslandMesh,
  pickRegionAt,
  renderIslandMap,
} from '../map/voronoi.js';
import {
  getFactionName,
  getMonarchTitleAndName,
  getRegionName,
  getEraName,
  getSeasonName,
  getBiomeName,
  getResourceName,
  getTraitName,
  getMacroActionName,
  getEventTypeName,
  getCauseTagName,
} from '../chronicler/names.js';
import { extractEventsFromPool } from '../chronicler/sifter.js';
import {
  createGazetteState,
  compileMorningGazette,
} from '../chronicler/gazette.js';
import { loadBalanceConfig } from '../sim/config.js';
import { LocalSimDriver, WebSerialDriver } from './driver.js';
import { readTapeFile } from './tape_file.js';
import { buildWorldHistory, renderPowerSvg, renderWarsSvg, realmColor } from './history.js';
import { buildLineage } from '../chronicler/lineage_tree.js';
import { buildBiography } from '../chronicler/biography.js';
import { buildClockMapper } from '../chronicler/chronicle.js';
import { describeBaseIsland } from '../chronicler/abroad.js';
import { buildTimelapseFrames, createTimelapseStateProxy } from './timelapse.js';
import { buildLongView } from '../chronicler/long_view.js';
import { renderLongViewHtml, drawLongViewMap } from './long_view.js';
import { renderDashboardSparklines } from './sparklines.js';
import {
  ChronicleArchiveStore,
  buildDiagnosticExport,
  formatTelemetryCsv,
  formatHexU32,
  triggerTextDownload,
} from './archive.js';

const TWEAKPANE_CDN =
  'https://cdn.jsdelivr.net/npm/tweakpane@4.0.5/dist/tweakpane.min.js';

const TUNING_PARAMS = [
  { folder: 'Fuzzy AI', section: 'ai', key: 'softmax_temp_base', label: 'Softmax Temp', min: 15, max: 30, step: 1 },
  { folder: 'Fuzzy AI', section: 'ai', key: 'bandit_ewma_alpha_q8', label: 'Bandit Alpha (Q8)', min: 10, max: 180, step: 1 },
  { folder: 'Anti-Stagnation', section: 'anti_stagnation', key: 'hegemon_region_share_pct', label: 'Hegemon Share %', min: 20, max: 70, step: 1 },
  { folder: 'Anti-Stagnation', section: 'anti_stagnation', key: 'partition_min_regions', label: 'Partition Min Reg', min: 4, max: 20, step: 1 },
  { folder: 'Anti-Stagnation', section: 'anti_stagnation', key: 'partition_max_legitimacy', label: 'Partition Max Legit', min: 40, max: 200, step: 5 },
  { folder: 'Anti-Stagnation', section: 'anti_stagnation', key: 'phoenix_min_factions', label: 'Phoenix Min Factions', min: 2, max: 8, step: 1 },
  { folder: 'Anti-Stagnation', section: 'anti_stagnation', key: 'axelrod_mutation_permille', label: 'Cultural Mutation ‰', min: 0, max: 100, step: 2 },
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getEl(id) {
  return typeof document !== 'undefined' ? document.getElementById(id) : null;
}

async function mountTuningPanel(container, driver) {
  if (!container) return;
  container.innerHTML = '';
  const cfg = driver.getBalanceConfig();
  if (!cfg) {
    container.innerHTML = '<div class="mono-meta">Driver does not expose runtime balance parameters.</div>';
    return;
  }

  // Attempt dynamic CDN import of Tweakpane v4, with automatic native slider fallback
  try {
    const mod = await import(TWEAKPANE_CDN);
    const Pane = mod.Pane ?? mod.default?.Pane;
    if (!Pane) throw new Error('Tweakpane Pane export unavailable');

    const pane = new Pane({ container, title: 'Runtime Balance (Cloned from balance.json)' });
    const folders = new Map();

    for (const spec of TUNING_PARAMS) {
      let folder = folders.get(spec.folder);
      if (!folder) {
        folder = pane.addFolder({ title: spec.folder, expanded: true });
        folders.set(spec.folder, folder);
      }
      const targetObj = cfg[spec.section];
      const binding = folder.addBinding(targetObj, spec.key, {
        label: spec.label,
        min: spec.min,
        max: spec.max,
        step: spec.step,
      });
      binding.on('change', (ev) => {
        try {
          driver.updateBalanceParam(`${spec.section}.${spec.key}`, ev.value);
        } catch (err) {
          // Keep UI resilient if validation rejects an intermediate value
          console.warn(err);
        }
      });
    }
    return { mode: 'tweakpane', pane };
  } catch {
    const grid = document.createElement('div');
    grid.className = 'fallback-tuning-grid';

    for (const spec of TUNING_PARAMS) {
      const row = document.createElement('label');
      row.className = 'slider-row';

      const head = document.createElement('div');
      head.className = 'slider-row-head';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = spec.label;
      const valSpan = document.createElement('span');
      valSpan.textContent = String(cfg[spec.section][spec.key]);
      head.append(titleSpan, valSpan);

      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = String(cfg[spec.section][spec.key]);

      input.addEventListener('input', () => {
        const nextVal = Number(input.value);
        try {
          const applied = driver.updateBalanceParam(`${spec.section}.${spec.key}`, nextVal);
          valSpan.textContent = String(applied);
        } catch {
          input.value = String(cfg[spec.section][spec.key]);
          valSpan.textContent = String(cfg[spec.section][spec.key]);
        }
      });

      row.append(head, input);
      grid.appendChild(row);
    }

    const note = document.createElement('div');
    note.className = 'mono-meta';
    note.style.marginBottom = '8px';
    note.textContent = 'Built-in Range Tuning Fallback active (Tweakpane CDN unavailable offline).';
    container.append(note, grid);
    return { mode: 'fallback' };
  }
}

/**
 * The wall-clock "now" for Gazette stamps. A world loaded from a tape keeps the clock of
 * the day it was lived (its dock time sits at its last tick); a fresh world uses the PC clock.
 */
function gazetteNowMs(stateView, driver) {
  const anchor = driver?.clockAnchor;
  if (anchor && stateView) {
    return anchor.epochMs + (stateView.getTick() - anchor.tick) * 30000;
  }
  return Date.now();
}

/**
 * Initialize the browser Chronicler & Cartographer Dashboard.
 */
export async function initDashboard() {
  if (typeof document === 'undefined') return null;

  // Open a specific world from a link, e.g. one printed by `npm run world`:
  //   index.html?world=worlds/penguins.json        a tape: a desktop world or a board dock
  //   index.html?seed=42&board=54430001&hours=8    a pure seed, no noise
  // seed + board pick the world (the board id changes the world, and without
  // ?board= each tab gets a random one); hours fast-forwards it on load.
  // Like a board, the live world stirs in random noise every 12 ticks ("Live noise");
  // a ?seed= link turns it off so the world matches the command line exactly.
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const urlWorld = params.get('world');
  const urlSeed = params.has('seed') ? (Number(params.get('seed')) >>> 0) || 1337 : 1337;
  const urlBoard = params.has('board') ? parseInt(params.get('board'), 16) >>> 0 : undefined;
  const urlHours = Math.max(0, Number(params.get('hours') ?? 0) || 0);

  let localDriver;
  try {
    localDriver = await LocalSimDriver.create({
      balanceUrl: new URL('../../balance.json', import.meta.url),
      seed: urlSeed,
      boardId: urlBoard,
      liveNoise: !params.has('seed'),
    });
  } catch {
    localDriver = new LocalSimDriver({ seed: urlSeed, boardId: urlBoard, liveNoise: !params.has('seed') });
  }

  const serialDriver = new WebSerialDriver();
  let activeDriver = localDriver;

  const archiveStore = new ChronicleArchiveStore();
  let mesh = buildIslandMesh(localDriver.getStateView());
  let gazetteState = createGazetteState();
  let currentGazette = null;
  // Back issues and charts rebuilt from seed + tape (tasks.md 2.2, 2.3); null until built.
  let worldHistory = null;
  let worldLineage = null; // realm families and dynasties (tasks.md 2.8)
  let selectedRealmKey = null;
  // The long view (tasks.md 2.18): the selected age, the map's hour and mode, and each world's
  // last visit as it stood when this page first saw the world (so a rebuild keeps it).
  const lvState = { view: null, selectedAge: -1, frameIndex: 0, mapMode: 'owners', sinceByWorld: new Map() };
  // Your own names for other islands (islands.json next to index.html, optional; tasks.md 2.10).
  let islandLabels = null;
  fetch(new URL('../../islands.json', import.meta.url)).then((r) => (r.ok ? r.json() : null)).then((j) => { islandLabels = j; }).catch(() => {});
  let historyBusy = false;

  const uiState = {
    selectedRegionId: 0,
    selectedFactionId: 0,
    show24hDiff: true,
    showLabels: false,
    speedMultiplier: 1,
    fastForwardBusy: false,
    selectedArchiveIndex: -1,
    backIssue: -1,
    lastCompiledDay: -1,
    followTarget: null,
    followWorldKey: null,
    timelapse: {
      active: false,
      frames: [],
      index: 0,
      playing: false,
      timerId: null,
    },
  };

  // Pick initial owned region/faction
  {
    const st = localDriver.getStateView();
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((st.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
        uiState.selectedFactionId = f;
        uiState.selectedRegionId = st.getFactionCapitalRegion(f);
        break;
      }
    }
  }

  // DOM References
  const mapCanvas = getEl('island-map-canvas');
  const mapCtx = mapCanvas ? mapCanvas.getContext('2d') : null;
  const sparkCanvases = {
    activeFactions: getEl('spark-factions'),
    hegemonSharePct: getEl('spark-hegemon'),
    eventsPerTick: getEl('spark-events'),
  };

  const btnPlayPause = getEl('btn-play-pause');
  const speedBtns = Array.from(document.querySelectorAll('[data-speed]'));
  const btnFastForward = getEl('btn-ff-24h');
  const seedInput = getEl('seed-input');
  const btnReset = getEl('btn-reset');
  const chkDiff = getEl('chk-diff');
  const chkLabels = getEl('chk-labels');
  const driverSelect = getEl('driver-select');
  const btnSerialConnect = getEl('btn-serial-connect');
  const baseIslandSelect = getEl('base-island-select');
  const driverBanner = getEl('driver-banner');
  const btnCompileGazette = getEl('btn-compile-gazette');
  const gazetteArchiveSelect = getEl('gazette-archive-select');
  const archiveStatsEl = getEl('archive-stats');
  const btnExportDiagnostics = getEl('btn-export-diagnostics');
  const btnExportCsv = getEl('btn-export-csv');
  const btnClearArchive = getEl('btn-clear-archive');
  const factionSelect = getEl('faction-select');
  const followFactionSelect = getEl('follow-faction-select');
  const btnArchipelagoToggle = getEl('btn-archipelago-toggle');
  const btnBuildTimelapse = getEl('btn-build-timelapse');
  const btnTimelapsePlay = getEl('btn-timelapse-play');
  const timelapseScrubber = getEl('timelapse-scrubber');
  const btnTimelapseExit = getEl('btn-timelapse-exit');
  const timelapseCaption = getEl('timelapse-caption');

  function getFollowStorageKey(meta) {
    if (!meta) return null;
    return `tinyciv_follow_${meta.driverName}_${formatHexU32(meta.boardId)}_${formatHexU32(meta.worldSeed)}`;
  }

  function loadFollowTarget(meta) {
    if (typeof localStorage === 'undefined' || !meta) return null;
    try {
      const raw = localStorage.getItem(getFollowStorageKey(meta));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Number.isInteger(parsed.slot)) return parsed;
    } catch (_) {}
    return null;
  }

  function saveFollowTarget(meta, target) {
    if (typeof localStorage === 'undefined' || !meta) return;
    try {
      const key = getFollowStorageKey(meta);
      if (!target) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(target));
    } catch (_) {}
  }

  function syncFollowSelect(stateView) {
    if (!followFactionSelect || !stateView) return;
    const opts = ['<option value="">Follow Realm: None</option>'];
    let selectedVal = '';
    const target = uiState.followTarget;
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      const nameSeed = stateView.getFactionNameSeed(f);
      const val = `${f}:${nameSeed}`;
      const isMatch =
        target &&
        ((target.nameSeed !== undefined && target.nameSeed === nameSeed) ||
          (target.nameSeed === undefined && target.slot === f));
      if (isMatch) selectedVal = val;
      opts.push(
        `<option value="${val}" ${isMatch ? 'selected' : ''}>Follow: ${escapeHtml(getFactionName(stateView, f))}</option>`
      );
    }
    followFactionSelect.innerHTML = opts.join('');
    followFactionSelect.value = selectedVal;
  }

  function stopTimelapsePlayback() {
    if (uiState.timelapse.timerId) {
      clearInterval(uiState.timelapse.timerId);
      uiState.timelapse.timerId = null;
    }
    uiState.timelapse.playing = false;
  }

  function syncTimelapseControls() {
    const tl = uiState.timelapse;
    const active = tl.active && tl.frames.length > 0;
    if (btnTimelapsePlay) {
      btnTimelapsePlay.classList.toggle('hidden', !active);
      btnTimelapsePlay.textContent = tl.playing ? 'Pause' : 'Play';
    }
    if (timelapseScrubber) {
      timelapseScrubber.classList.toggle('hidden', !active);
      timelapseScrubber.max = String(Math.max(0, tl.frames.length - 1));
      timelapseScrubber.value = String(tl.index);
    }
    if (btnTimelapseExit) {
      btnTimelapseExit.classList.toggle('hidden', !active);
    }
    if (timelapseCaption) {
      if (!active) {
        timelapseCaption.textContent = 'Pocket Day Replay idle';
      } else {
        const f = tl.frames[tl.index];
        timelapseCaption.textContent = `Frame ${tl.index + 1}/${tl.frames.length} · Day ${f.day} (Tick ${f.tick}) · ${f.activeFactions} realms · ${f.warsActive} wars`;
      }
    }
  }

  function exitTimelapse() {
    stopTimelapsePlayback();
    uiState.timelapse.active = false;
    uiState.timelapse.frames = [];
    uiState.timelapse.index = 0;
    syncTimelapseControls();
    renderMap();
  }

  function ensureValidSelectedFaction(stateView) {
    if (!stateView) return;
    if (
      uiState.selectedFactionId >= 0 &&
      uiState.selectedFactionId < FACTION_COUNT &&
      (stateView.getFactionAliveFlags(uiState.selectedFactionId) & FactionAliveFlags.ALIVE) !== 0
    ) {
      return;
    }
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
        uiState.selectedFactionId = f;
        return;
      }
    }
  }

  // A base station archives several islands; pick which one to show (tasks.md 3.12).
  function renderBaseIslandPicker(isSerial) {
    if (!baseIslandSelect) return;
    const index = isSerial && serialDriver.connected ? serialDriver.baseIndex : null;
    baseIslandSelect.classList.toggle('hidden', !index || index.length === 0);
    if (!index) return;
    const now = Date.now();
    const opts = index.map((e) => `<option value="${e.boardIndex}">${escapeHtml(describeBaseIsland(e, islandLabels, now))}</option>`).join('');
    if (baseIslandSelect.dataset.opts !== opts) {
      baseIslandSelect.innerHTML = opts;
      baseIslandSelect.dataset.opts = opts;
    }
    baseIslandSelect.value = String(serialDriver.boardIndex);
  }

  function renderTopBar() {
    const stateView = activeDriver.getStateView();
    const isSerial = activeDriver === serialDriver;
    if (btnPlayPause) {
      btnPlayPause.textContent = activeDriver.isRunning ? 'Pause' : 'Play';
      btnPlayPause.classList.toggle('active', activeDriver.isRunning);
      btnPlayPause.disabled = isSerial;
    }
    if (btnSerialConnect) {
      btnSerialConnect.classList.toggle('hidden', !isSerial);
      btnSerialConnect.textContent = serialDriver.connected ? 'Disconnect ESP32' : 'Connect ESP32';
      btnSerialConnect.classList.toggle('active', serialDriver.connected);
    }
    renderBaseIslandPicker(isSerial);
    if (driverBanner) {
      driverBanner.textContent = activeDriver.status;
      driverBanner.classList.toggle('visible', isSerial);
    }
    if (!stateView) return;

    const tick = stateView.getTick();
    const day = Math.floor(tick / 2880) + 1;
    const eraEl = getEl('readout-era');
    const seasonEl = getEl('readout-season');
    const dayEl = getEl('readout-day');
    const tickEl = getEl('readout-tick');

    if (eraEl) eraEl.textContent = getEraName(stateView.getEraId());
    if (seasonEl) seasonEl.textContent = getSeasonName(stateView.getGlobalSeason());
    if (dayEl) dayEl.textContent = `Day ${day}`;
    if (tickEl) tickEl.textContent = `Tick ${tick}`;
  }

  function renderMap() {
    const stateView = activeDriver.getStateView();
    if (!mapCtx || !mapCanvas || !stateView) return;

    const tl = uiState.timelapse;
    const isTimelapse = tl.active && tl.frames.length > 0;
    const frame = isTimelapse ? tl.frames[Math.min(tl.index, tl.frames.length - 1)] : null;
    const drawView = frame ? createTimelapseStateProxy(stateView, frame) : stateView;
    const mapDiff = !isTimelapse && uiState.show24hDiff ? activeDriver.get24hMapDiff() : null;

    renderIslandMap(mapCtx, mesh, drawView, {
      width: mapCanvas.width,
      height: mapCanvas.height,
      selectedRegionId: uiState.selectedRegionId,
      selectedFactionId: uiState.selectedFactionId,
      mapDiff,
      showLabels: uiState.showLabels,
    });

    if (isTimelapse) {
      syncTimelapseControls();
    }

    const diffMeta = getEl('map-diff-counter');
    if (diffMeta) {
      if (isTimelapse && frame) {
        diffMeta.textContent = `Timelapse: Day ${frame.day} · Tick ${frame.tick}`;
      } else {
        const d = mapDiff ?? activeDriver.get24hMapDiff();
        diffMeta.textContent = `24h Flips: ${d.flippedCount}`;
      }
    }
  }

  function renderProvinceInspector() {
    const stateView = activeDriver.getStateView();
    const el = getEl('province-inspector-body');
    const titleEl = getEl('province-title');
    if (!el || !stateView) return;

    const r = uiState.selectedRegionId;
    if (r < 0 || r >= REGION_COUNT) {
      if (titleEl) titleEl.textContent = 'Open Sea';
      el.innerHTML = '<div class="mono-meta">Click any land province on the island map to inspect terrain and demography.</div>';
      return;
    }

    const seed = stateView.getWorldSeed();
    const rName = getRegionName(seed, r);
    const owner = stateView.getRegionOwnerId(r);
    const ownerName = owner < FACTION_COUNT ? getFactionName(stateView, owner) : 'Unclaimed Wilds';
    const bf = stateView.getRegionBiomeFlags(r);
    const biome = getBiomeName(bf & RegionBiomeFlags.BIOME_MASK);
    const res = getResourceName(stateView.getRegionResourceType(r));

    const tags = [];
    if (bf & RegionBiomeFlags.COAST) tags.push('Coast');
    if (bf & RegionBiomeFlags.MTN) tags.push('Mountain');
    if (bf & RegionBiomeFlags.RIVER) tags.push('River');
    if (bf & RegionBiomeFlags.PORTAL) tags.push('Portal');
    if (tags.length === 0) tags.push('Interior');

    if (titleEl) {
      titleEl.textContent = `${rName} (#${r}) — ${ownerName}`;
    }

    el.innerHTML = `
      <div class="kv-grid">
        <div class="kv-item"><span class="kv-label">Biome / Tags</span><span class="kv-val">${escapeHtml(biome)} · ${escapeHtml(tags.join('/'))}</span></div>
        <div class="kv-item"><span class="kv-label">Resource</span><span class="kv-val">${escapeHtml(res)}</span></div>
        <div class="kv-item"><span class="kv-label">Population</span><span class="kv-val">${stateView.getRegionPopulation(r)}</span></div>
        <div class="kv-item"><span class="kv-label">Prosperity</span><span class="kv-val">${stateView.getRegionProsperity(r)}</span></div>
        <div class="kv-item"><span class="kv-label">Garrison / Fort</span><span class="kv-val">${stateView.getRegionGarrison(r)} / ${stateView.getRegionFortification(r)}</span></div>
        <div class="kv-item"><span class="kv-label">Unrest / Sep.</span><span class="kv-val">${stateView.getRegionUnrest(r)} / ${stateView.getRegionSeparatism(r)}</span></div>
        <div class="kv-item"><span class="kv-label">Plague Load</span><span class="kv-val">${stateView.getRegionPlagueLoad(r)}</span></div>
        <div class="kv-item"><span class="kv-label">Depletion</span><span class="kv-val">${stateView.getRegionDepletion(r)}</span></div>
      </div>
    `;
  }

  function getWorldMeta(driver = activeDriver) {
    const st = driver?.getStateView?.();
    if (!st) return null;
    return {
      driverName: driver.driverName,
      boardId: st.getBoardId(),
      worldSeed: st.getWorldSeed(),
    };
  }

  function restoreGazetteCounter(meta) {
    if (!meta) return;
    const maxEd = archiveStore.getHighestEditionNumber(meta);
    if (maxEd > gazetteState.editionNumber) {
      gazetteState.editionNumber = maxEd;
    }
  }

  function syncArchiveControls() {
    const meta = getWorldMeta();
    const editions = meta ? archiveStore.listGazettes(meta) : [];
    const stats = archiveStore.getStats(meta);

    if (uiState.selectedArchiveIndex >= editions.length) {
      uiState.selectedArchiveIndex = -1;
    }

    if (gazetteArchiveSelect) {
      const opts = ['<option value="live">Live (Latest)</option>'];
      for (let i = editions.length - 1; i >= 0; i--) {
        const ed = editions[i];
        const rawHead = String(ed.headline || '');
        const shortHead = rawHead.length > 36 ? `${rawHead.slice(0, 35)}…` : rawHead;
        const selected = i === uiState.selectedArchiveIndex ? 'selected' : '';
        opts.push(
          `<option value="${i}" ${selected}>Ed #${ed.editionNumber} · Day ${ed.dayNumber} · t=${ed.tick}${shortHead ? ` — ${escapeHtml(shortHead)}` : ''}</option>`
        );
      }
      if (worldHistory && worldHistory.editions.length > 0) {
        opts.push('<optgroup label="Back issues, rebuilt from the tape">');
        for (let i = worldHistory.editions.length - 1; i >= 0; i--) {
          const bi = worldHistory.editions[i];
          const head = String(bi.gazette.headline || '');
          const short = head.length > 36 ? `${head.slice(0, 35)}…` : head;
          opts.push(`<option value="tape:${i}">Day ${bi.day} · ${escapeHtml(bi.gazette.clockSummary?.datelineTime || `t=${bi.tick}`)} — ${escapeHtml(short)}</option>`);
        }
        opts.push('</optgroup>');
      }
      gazetteArchiveSelect.innerHTML = opts.join('');
      gazetteArchiveSelect.value =
        uiState.backIssue >= 0 ? `tape:${uiState.backIssue}`
          : uiState.selectedArchiveIndex >= 0 ? String(uiState.selectedArchiveIndex) : 'live';
    }

    if (archiveStatsEl) {
      archiveStatsEl.textContent = meta
        ? `Saved: ${stats.gazetteCount} ed · ${stats.telemetryCount} tel · ${stats.eventCount} ev`
        : 'Saved: —';
    }

    const disabled = !meta;
    if (btnExportDiagnostics) btnExportDiagnostics.disabled = disabled;
    if (btnExportCsv) btnExportCsv.disabled = disabled;
    if (btnClearArchive) btnClearArchive.disabled = disabled;
  }

  function archiveDriverTick(
    driver,
    { forceTelemetry = false, minTickDelta = 24, minWallMs = 0, includeEvents = true } = {}
  ) {
    const st = driver?.getStateView?.();
    const pool = driver?.getEventPool?.();
    const meta = getWorldMeta(driver);
    if (!st || !meta) return;

    const hw = typeof driver.getHwTelemetry === 'function' ? driver.getHwTelemetry() : null;
    archiveStore.recordTelemetrySample(meta, st, pool, hw, {
      force: forceTelemetry,
      minTickDelta,
      minWallMs,
    });
    if (includeEvents && pool) {
      archiveStore.recordEventsFromPool(meta, pool);
    }
    if (driver === activeDriver) {
      syncArchiveControls();
    }
  }

  function clearHistory() {
    worldHistory = null;
    worldLineage = null;
    selectedRealmKey = null;
    const rs = getEl('realm-bio-select');
    if (rs) rs.innerHTML = '';
    const rb = getEl('realm-bio-body');
    if (rb) rb.innerHTML = '<span class="mono-meta">Build from the tape (Across the Days) to read every realm\'s story, its rulers and its family tree.</span>';
    uiState.backIssue = -1;
    lvState.view = null;
    const lvb = getEl('lv-body');
    if (lvb) lvb.innerHTML = '<span class="mono-meta">Build from the tape (Across the Days) to see this world\'s ages, its records and its map on any day.</span>';
    const lvs = getEl('lv-status');
    if (lvs) lvs.textContent = 'The whole life of this world at a glance';
    const st = getEl('history-status');
    if (st) st.textContent = 'Rebuilt from seed + tape, the way the board lived it';
    const pw = getEl('history-power');
    if (pw) pw.innerHTML = '<span class="mono-meta">Build from the tape to see each realm\'s provinces, hour by hour.</span>';
    const wr = getEl('history-wars');
    if (wr) wr.innerHTML = '<span class="mono-meta">Every war as a bar in both sides\' colors.</span>';
  }

  // Realms & Dynasties (tasks.md 2.8, 2.9): a picker over every realm the world has known.
  function renderRealmPicker() {
    const sel = getEl('realm-bio-select');
    if (!sel || !worldLineage) return;
    const opts = [];
    const walk = (key, depth) => {
      const r = worldLineage.realms.get(key);
      if (!r) return;
      opts.push(`<option value="${escapeHtml(key)}">${'\u00a0\u00a0'.repeat(depth)}${depth ? '└ ' : ''}${escapeHtml(r.name)}${r.diedTick !== null ? ' †' : ''}</option>`);
      for (const c of r.children) walk(c, depth + 1);
    };
    for (const k of worldLineage.roots) walk(k, 0);
    sel.innerHTML = opts.join('');
    if (!selectedRealmKey || !worldLineage.realms.has(selectedRealmKey)) {
      const living = [...worldLineage.realms.values()].filter((r) => r.diedTick === null);
      selectedRealmKey = (living[0] ?? [...worldLineage.realms.values()][0])?.key ?? null;
    }
    if (selectedRealmKey) sel.value = selectedRealmKey;
    renderRealmBio();
  }

  function renderRealmBio() {
    const body = getEl('realm-bio-body');
    if (!body || !worldHistory || !worldLineage || !selectedRealmKey) return;
    const clock = buildClockMapper(
      typeof activeDriver.getTapeRecords === 'function' ? activeDriver.getTapeRecords() ?? [] : [],
      worldHistory.tick,
      worldHistory.nowEpochMs,
      30,
      worldHistory.catchUps
    );
    const fmt = (t) => clock.formatTickTime(t);
    const b = buildBiography(selectedRealmKey, worldHistory, worldLineage, { fmtTick: fmt });
    if (!b) return;
    const realm = worldHistory.realms.find((r) => r.key === b.key);
    const color = realmColor(realm);
    const W = 260, Hh = 40, n = Math.max(1, b.series.length - 1), top = Math.max(1, b.stats.peakProvinces);
    const pts = b.series.map((p, i) => `${((i * W) / n).toFixed(1)},${(Hh - 2 - (p.n / top) * (Hh - 6)).toFixed(1)}`).join(' ');
    const spark = b.series.length > 1
      ? `<svg class="realm-spark" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Provinces over time"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/></svg>`
      : '';
    const s = b.stats;
    const rulers = b.rulers
      .map((r) => `<li>${escapeHtml(r.name)} <span class="mono-meta">${escapeHtml(fmt(r.fromTick))}, ${r.reignHours} h${r.ageAtDeath !== null ? `, died at ${r.ageAtDeath}` : r.toTick === null && b.diedTick === null ? ', reigning' : ''}</span></li>`)
      .join('');
    const moments = b.moments
      .map(
        (m) => `<li><span class="mono-meta">[${escapeHtml(m.when)}]</span> <strong>${escapeHtml(m.text)}</strong>${
          m.chain.length
            ? `<details class="realm-chain"><summary>How it came to this (${m.chain.length})</summary><ol class="chain-list">${m.chain
                .map((c) => `<li><span class="mono-meta">[${escapeHtml(c.when)}]</span> ${escapeHtml(c.text)}</li>`)
                .join('')}</ol></details>`
            : ''
        }${m.why ? `<div class="why-card"><ul class="brief-list">${m.why.lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul></div>` : ''}</li>`
      )
      .join('');
    const family = [b.parent ? `born out of <strong>${escapeHtml(b.parent)}</strong>` : '', b.children?.length ? `parent of <strong>${b.children.map(escapeHtml).join('</strong>, <strong>')}</strong>` : '']
      .filter(Boolean)
      .join(' · ');
    body.innerHTML = `
      <h3 class="realm-bio-name" style="color:${color}">${escapeHtml(b.name)}${b.diedTick !== null ? ' <span class="mono-meta">(fallen)</span>' : ''}</h3>
      ${family ? `<div class="mono-meta">${family}</div>` : ''}
      ${spark}
      <p class="gazette-lead">${escapeHtml(b.story.join(' '))}</p>
      <div class="realm-stats mono-meta">peak ${s.peakProvinces} prov · now ${s.provincesNow} · ${s.wars} wars · took ${s.took} · lost ${s.lost} · ${s.risings} risings · ${s.relics} relics · ${s.landmarks} landmarks</div>
      <h4 class="gazette-section-title">The Dynasty (${b.rulers.length} rulers)</h4>
      <ol class="ranking-list">${rulers}</ol>
      <h4 class="gazette-section-title">Its Biggest Moments</h4>
      <ul class="brief-list">${moments || '<li class="mono-meta">Nothing yet the chroniclers would call big.</li>'}</ul>
    `;
  }

  // --- The long view (tasks.md 2.18) ---
  const visitStorageKey = (h) => `microrealm_visit_${formatHexU32(h.state.getBoardId())}_${formatHexU32(h.seed)}`;

  // The last visit to this world, kept in the browser; this page's first look at the world
  // becomes the next visit's "since".
  function noteVisit(h) {
    const key = visitStorageKey(h);
    if (!lvState.sinceByWorld.has(key)) {
      let prev = null;
      try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && Number.isInteger(parsed.tick)) prev = parsed.tick;
      } catch (_) {}
      // ?since=DAY pretends the last visit was that morning (to see the panel without waiting).
      const sinceDay = Number(new URLSearchParams(location.search).get('since'));
      if (sinceDay > 0) prev = (sinceDay - 1) * 2880;
      lvState.sinceByWorld.set(key, prev);
    }
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify({ tick: h.tick, at: Date.now() }));
    } catch (_) {}
  }

  function historyClock() {
    return buildClockMapper(
      typeof activeDriver.getTapeRecords === 'function' ? activeDriver.getTapeRecords() ?? [] : [],
      worldHistory.tick,
      worldHistory.nowEpochMs,
      30,
      worldHistory.catchUps
    );
  }

  // The history map's caption: world day and clock time. Hours lived inside a Genesis catch-up
  // all share the clock minute it ran, so they say so instead of repeating it (tasks.md 0.3).
  function longViewTickLabel(clock) {
    const spans = worldHistory?.catchUps ?? [];
    return (t) => {
      const day = `Day ${Math.floor(Math.max(0, t - 1) / 2880) + 1}`;
      const inCatchUp = spans.some((c) => t > c.tick && t <= c.tick + c.ticks);
      return `${day} · ${inCatchUp ? 'caught up at ' : ''}${clock.formatTickTime(t)}`;
    };
  }

  function followKeyNow() {
    const t = uiState.followTarget;
    return t && Number.isInteger(t.slot) && t.nameSeed !== undefined ? `${t.slot}:${t.nameSeed >>> 0}` : null;
  }

  function renderLongView() {
    const body = getEl('lv-body');
    if (!body || !worldHistory || !worldLineage) return;
    const h = worldHistory;
    const sinceTick = lvState.sinceByWorld.get(visitStorageKey(h)) ?? null;
    const followKey = followKeyNow();
    const view = buildLongView(h, worldLineage, { sinceTick, followKey });
    lvState.view = view;
    const clock = historyClock();
    const fmtMap = longViewTickLabel(clock);
    body.innerHTML = renderLongViewHtml(view, h, { selectedAge: lvState.selectedAge, followKey, frameIndex: lvState.frameIndex, mapMode: lvState.mapMode });
    const lvs = getEl('lv-status');
    if (lvs) lvs.textContent = `Day ${Math.floor(Math.max(0, h.tick - 1) / 2880) + 1} of this world · ${view.realmsAlive} realms · ${view.wars} wars in all`;
    drawLongViewMap(getEl('lv-map-canvas'), mesh, h.state, h, view, { frameIndex: lvState.frameIndex, mapMode: lvState.mapMode, fmtTick: fmtMap, captionEl: getEl('lv-map-caption') });
  }

  function redrawLongViewMap() {
    if (!worldHistory || !lvState.view) return;
    const clock = historyClock();
    drawLongViewMap(getEl('lv-map-canvas'), mesh, worldHistory.state, worldHistory, lvState.view, {
      frameIndex: lvState.frameIndex, mapMode: lvState.mapMode,
      fmtTick: longViewTickLabel(clock), captionEl: getEl('lv-map-caption'),
    });
  }

  function frameIndexAt(tick) {
    const frames = worldHistory?.frames ?? [];
    let best = 0;
    for (let i = 0; i < frames.length; i++) { if (frames[i].tick <= tick) best = i; else break; }
    return best;
  }

  function followRealmKey(key) {
    const realm = worldLineage?.realms.get(key);
    const meta = getWorldMeta();
    if (!realm) return;
    uiState.followTarget = { slot: realm.slot, nameSeed: realm.nameSeed >>> 0, name: realm.name };
    if (meta) {
      uiState.followWorldKey = getFollowStorageKey(meta);
      saveFollowTarget(meta, uiState.followTarget);
    }
    syncFollowSelect(activeDriver.getStateView());
    renderGazette(true);
    renderLongView();
  }

  function renderHistoryCharts() {
    if (!worldHistory) return;
    const sel = uiState.backIssue >= 0 ? worldHistory.editions[uiState.backIssue] : null;
    const markTick = sel ? sel.tick : worldHistory.tick;
    const pw = getEl('history-power');
    if (pw) pw.innerHTML = renderPowerSvg(worldHistory, { markTick });
    const wr = getEl('history-wars');
    if (wr) wr.innerHTML = renderWarsSvg(worldHistory, { markTick });
  }

  // One replay of seed + tape (as the board lived it): every day's morning paper and the charts.
  async function buildHistoryFromTape() {
    if (historyBusy) return;
    const driver = activeDriver;
    const sv = driver.getStateView();
    const config = localDriver.engine?.config;
    if (!sv || !config) return;
    const records = typeof driver.getTapeRecords === 'function' ? driver.getTapeRecords() ?? [] : [];
    const st = getEl('history-status');
    const btn = getEl('btn-build-history');
    historyBusy = true;
    if (btn) btn.disabled = true;
    try {
      const target = sv.getTick();
      const h = await buildWorldHistory({
        config,
        seed: sv.getWorldSeed(),
        boardId: sv.getBoardId(),
        records,
        targetTick: target,
        nowEpochMs: gazetteNowMs(sv, driver),
        islandLabels,
        onProgress: (f) => { if (st) st.textContent = `Replaying the tape… ${Math.round(f * 100)}%`; },
      });
      if (driver !== activeDriver) return;
      worldHistory = h;
      uiState.backIssue = -1;
      if (st) {
        st.textContent = `${h.editions.length} back issue${h.editions.length === 1 ? '' : 's'} · ${h.wars.length} wars · ${h.realms.length} realms · replayed to tick ${h.tick}${h.tick === target ? '' : ` (board at ${target})`}`;
      }
      renderHistoryCharts();
      syncArchiveControls();
      worldLineage = buildLineage({ ledger: h.ledger, events: h.events, stateView: h.state });
      renderRealmPicker();
      noteVisit(h);
      lvState.selectedAge = -1;
      lvState.frameIndex = Math.max(0, (h.frames?.length ?? 1) - 1);
      // ?lvmap=churn opens the long view's map on how often each province changed hands, and
      // ?follow=NAME follows the first realm whose name contains NAME (for screenshots).
      const qs = new URLSearchParams(location.search);
      if (qs.get('lvmap') === 'churn') lvState.mapMode = 'churn';
      const fq = qs.get('follow')?.toLowerCase();
      const fr = fq ? [...worldLineage.realms.values()].find((r) => r.name.toLowerCase().includes(fq)) : null;
      if (fr && followKeyNow() !== fr.key) followRealmKey(fr.key);
      else renderLongView();
    } catch (err) {
      if (st) st.textContent = `Could not rebuild the history: ${err?.message || err}`;
      console.error('[TinyCiv] history build failed', err);
    } finally {
      historyBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  // Genesis catch-ups take no wall time (tasks.md 2.14). A tape loaded on this PC knows its own;
  // a board on USB isn't replayed here, so use the rebuilt history of the same world if there is one.
  function catchUpsFor(driver) {
    const own = typeof driver?.getCatchUps === 'function' ? driver.getCatchUps() ?? [] : [];
    if (own.length > 0) return own;
    const sv = driver?.getStateView?.();
    return worldHistory && sv && worldHistory.seed === sv.getWorldSeed() >>> 0 ? worldHistory.catchUps ?? [] : [];
  }

  function renderGazette(forceCompile = false, { manual = false } = {}) {
    const stateView = activeDriver.getStateView();
    const eventPool = activeDriver.getEventPool();
    const container = getEl('gazette-body');
    const meta = getWorldMeta();
    if (!container || !stateView || !eventPool) {
      syncArchiveControls();
      return;
    }

    const worldKey = getFollowStorageKey(meta);
    if (worldKey !== uiState.followWorldKey) {
      uiState.followWorldKey = worldKey;
      uiState.followTarget = loadFollowTarget(meta);
    }
    syncFollowSelect(stateView);

    if (!currentGazette || forceCompile) {
      if (!currentGazette) restoreGazetteCounter(meta);
      currentGazette = compileMorningGazette(stateView, eventPool, {
        gazetteState,
        mapDiff: activeDriver.get24hMapDiff(),
        windowTicks: 2880,
        tapeRecords: typeof activeDriver.getTapeRecords === 'function' ? activeDriver.getTapeRecords() : [],
        catchUps: catchUpsFor(activeDriver),
        nowEpochMs: gazetteNowMs(stateView, activeDriver),
        followTarget: uiState.followTarget,
        nameLedger: typeof activeDriver.getNameLedger === 'function' ? activeDriver.getNameLedger() : null,
        islandLabels,
        probe: activeDriver === localDriver ? localDriver.engine?.probe ?? null : null,
        config: localDriver.engine?.config ?? null,
      });
      uiState.lastCompiledDay = currentGazette.dayNumber;
      if (meta) {
        archiveStore.saveGazette(meta, currentGazette, { force: manual });
      }
      if (manual) {
        uiState.selectedArchiveIndex = -1;
      }
    }

    syncArchiveControls();

    const archived = meta ? archiveStore.listGazettes(meta) : [];
    const backIssue =
      worldHistory && uiState.backIssue >= 0 ? worldHistory.editions[uiState.backIssue] ?? null : null;
    const isViewingArchive =
      backIssue !== null ||
      (uiState.selectedArchiveIndex >= 0 && uiState.selectedArchiveIndex < archived.length);
    const g = backIssue ? backIssue.gazette : isViewingArchive ? archived[uiState.selectedArchiveIndex] : currentGazette;

    const archiveBannerHtml = backIssue
      ? `
      <div class="archive-viewing-banner">
        <span>Back issue: the morning paper of Day ${backIssue.day}${g.clockSummary?.datelineTime ? ` (${escapeHtml(g.clockSummary.datelineTime)})` : ''}, rebuilt from the tape</span>
        <button id="btn-return-live" class="btn btn-parchment" type="button">Return to Live</button>
      </div>
    `
      : isViewingArchive
      ? `
      <div class="archive-viewing-banner">
        <span>Viewing Archived Edition #${g.editionNumber} (Day ${g.dayNumber}, Tick ${g.tick}${g.savedAtIso ? ` · saved ${escapeHtml(g.savedAtIso.slice(11, 19))}Z` : ''})</span>
        <button id="btn-return-live" class="btn btn-parchment" type="button">Return to Live</button>
      </div>
    `
      : '';

    const spotlightHtml = g.followedSpotlight
      ? `
      <div class="spotlight-box">
        <strong>Followed Realm — ${escapeHtml(g.followedSpotlight.name)}</strong>
        <div>${escapeHtml(g.followedSpotlight.summaryLine)}</div>
        ${
          g.followedSpotlight.deeds?.length > 0
            ? `<ul class="brief-list" style="margin-top:4px">${g.followedSpotlight.deeds.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
            : ''
        }
      </div>
    `
      : '';

    const briefsHtml = g.regionalBriefs
      .map(
        (b) =>
          `<li>${b.timeLabel ? `<span class="mono-meta">[${escapeHtml(b.timeLabel)}]</span> ` : ''}<strong>${escapeHtml(b.regionName)}:</strong> ${escapeHtml(b.text)}</li>`
      )
      .join('');

    const rankingsHtml = g.powerRankings
      .slice(0, 6)
      .map(
        (p) =>
          `<li><strong>${escapeHtml(p.name)}</strong> — ${p.regions} prov, ${p.renown} renown, ${p.treasury}g${p.isHegemon ? ' <span class="era-pill hegemon">HEGEMON</span>' : ''}${p.monarchFull ? ` <span class="mono-meta">(${escapeHtml(p.monarchFull)})</span>` : ''}${p.motto ? ` <span class="mono-meta">· "${escapeHtml(p.motto)}"</span>` : ''}</li>`
      )
      .join('');

    const landmarkItems = [];
    if (Array.isArray(g.worldLandmarks)) {
      for (const lm of g.worldLandmarks) {
        landmarkItems.push(
          `<li><strong>${escapeHtml(lm.landmarkName)}</strong> <span class="mono-meta">(${escapeHtml(lm.kindName)} · ${escapeHtml(lm.regionName)} · held by ${escapeHtml(lm.ownerName)}, ${lm.streakHr}h)</span></li>`
        );
      }
    }
    if (Array.isArray(g.relicsAndLandmarks)) {
      for (const r of g.relicsAndLandmarks.slice(0, 5)) {
        landmarkItems.push(
          `<li><strong>${escapeHtml(r.name)}</strong> <span class="mono-meta">(${escapeHtml(r.kind)} · ${escapeHtml(r.regionName)}, Day ${r.day})</span></li>`
        );
      }
    }
    const relicsHtml =
      landmarkItems.length > 0
        ? landmarkItems.join('')
        : '<li class="mono-meta">No relics forged or grand monuments recorded yet.</li>';

    const storylinesHtml =
      g.ongoingStorylines?.length > 0
        ? `<h4 class="gazette-section-title">Continuing Storylines</h4><ul class="brief-list">${g.ongoingStorylines.map((s) => `<li><strong>${escapeHtml(s.kind)}:</strong> ${escapeHtml(s.text)}</li>`).join('')}</ul>`
        : '';

    const obituariesHtml =
      g.obituaries?.length > 0
        ? `<h4 class="gazette-section-title">Dynastic Obituaries</h4><ul class="brief-list">${g.obituaries.map((o) => `<li><strong>${escapeHtml(o.kind)}:</strong> ${escapeHtml(o.text)}</li>`).join('')}</ul>`
        : '';

    const clockDateline = g.clockSummary?.datelineTime ? ` · ${escapeHtml(g.clockSummary.datelineTime)}` : '';
    // Why it happened (2.6) and Questions to Watch (2.7), from the mechanics probe.
    const whyHtml =
      g.whyCards?.length > 0
        ? `<h4 class="gazette-section-title">Why It Happened</h4>${g.whyCards
            .map(
              (c) =>
                `<div class="why-card"><strong>${escapeHtml(c.title)}</strong> <span class="mono-meta">[${escapeHtml(c.timeLabel)}]</span><ul class="brief-list">${c.lines
                  .map((l) => `<li>${escapeHtml(l)}</li>`)
                  .join('')}</ul></div>`
            )
            .join('')}`
        : '';
    const questionsHtml =
      g.odds?.questions?.length > 0
        ? `<h4 class="gazette-section-title">Questions to Watch</h4><ul class="question-list">${g.odds.questions
            .map((q) => `<li>${escapeHtml(q)}</li>`)
            .join('')}</ul>`
        : '';
    // News from abroad (tasks.md 2.10): what other islands' ships and ideas did here.
    const abroad = g.newsFromAbroad;
    const abroadHtml =
      abroad?.islands?.length > 0
        ? `<h4 class="gazette-section-title">News from Abroad</h4><ul class="brief-list">${abroad.islands
            .map((i) => `<li><strong>${escapeHtml(i.name)}</strong> <span class="mono-meta">board ${escapeHtml(i.id)}</span>: ${escapeHtml(i.summary.slice(i.summary.indexOf(':') + 2))}</li>`)
            .join('')}${abroad.items
            .slice(-6)
            .map((it) => `<li><span class="mono-meta">[${escapeHtml(it.timeLabel)}]</span> ${escapeHtml(it.text)}</li>`)
            .join('')}</ul>`
        : '';
    // How it came to this (tasks.md 2.4): the lead's chain of causes, oldest first.
    const chainHtml =
      g.leadChain?.length > 1
        ? `<h4 class="gazette-section-title">How It Came to This</h4><ol class="chain-list">${g.leadChain
            .map(
              (c) =>
                `<li><span class="mono-meta">[${escapeHtml(c.timeLabel)}]</span> <strong>${escapeHtml(c.typeName)}</strong> · ${escapeHtml(c.actorA)}${c.actorB ? ` vs ${escapeHtml(c.actorB)}` : ''}${c.regionName ? ` at ${escapeHtml(c.regionName)}` : ''} <span class="chain-cause">${escapeHtml(c.causeName)}</span></li>`
            )
            .join('')}</ol>`
        : '';
    const leadPrefix = g.leadTimeLabel ? `<span class="mono-meta">[${escapeHtml(g.leadTimeLabel)}]</span> ` : '';

    container.innerHTML = `
      ${archiveBannerHtml}
      <div class="gazette-masthead">
        <h2>The Morning Gazette</h2>
        <div class="gazette-dateline">Edition #${g.editionNumber} · Day ${g.dayNumber} (Tick ${g.tick})${clockDateline} · ${escapeHtml(g.eraName)} · ${escapeHtml(g.seasonName)}</div>
      </div>
      ${spotlightHtml}
      <h3 class="gazette-headline">${escapeHtml(g.headline)}</h3>
      <div class="gazette-subhead">${escapeHtml(g.subhead)}</div>
      <p class="gazette-lead">${leadPrefix}${escapeHtml(g.leadStory)}</p>
      ${chainHtml}
      ${whyHtml}
      <div class="gazette-columns">
        <div>
          <h4 class="gazette-section-title">Regional Briefs</h4>
          <ul class="brief-list">${briefsHtml}</ul>
          ${storylinesHtml}
          ${abroadHtml}
          <h4 class="gazette-section-title">24-Hour Cartographic Diff</h4>
          <div class="diff-box">${escapeHtml(g.mapDiffSummary.summaryLine)}</div>
        </div>
        <div>
          <h4 class="gazette-section-title">Continental Power Rankings</h4>
          <ol class="ranking-list">${rankingsHtml}</ol>
          <h4 class="gazette-section-title">Relics &amp; Landmarks</h4>
          <ul class="relic-list">${relicsHtml}</ul>
          ${obituariesHtml}
        </div>
      </div>
      ${questionsHtml}
    `;

    if (isViewingArchive) {
      const btnReturnLive = getEl('btn-return-live');
      if (btnReturnLive) {
        btnReturnLive.addEventListener('click', () => {
          uiState.selectedArchiveIndex = -1;
          uiState.backIssue = -1;
          renderHistoryCharts();
          renderGazette(false);
        });
      }
    }
  }

  function renderSignedBar(label, val, maxAbs) {
    const pct = Math.min(50, Math.round((Math.abs(val) / maxAbs) * 50));
    const isNeg = val < 0;
    const leftPct = isNeg ? 50 - pct : 50;
    return `
      <div class="bar-row">
        <span>${escapeHtml(label)}</span>
        <div class="bar-track">
          <div class="bar-midline"></div>
          <div class="bar-fill ${isNeg ? 'negative' : ''}" style="left:${leftPct}%;width:${pct}%"></div>
        </div>
        <span style="text-align:right">${val > 0 ? `+${val}` : val}</span>
      </div>
    `;
  }

  function renderFactionBrain() {
    const stateView = activeDriver.getStateView();
    const eventPool = activeDriver.getEventPool();
    const container = getEl('brain-inspector-body');
    if (!container || !stateView || !eventPool) return;

    ensureValidSelectedFaction(stateView);

    if (factionSelect) {
      const aliveOpts = [];
      for (let f = 0; f < FACTION_COUNT; f++) {
        if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
          aliveOpts.push(
            `<option value="${f}" ${f === uiState.selectedFactionId ? 'selected' : ''}>#${f} ${escapeHtml(getFactionName(stateView, f))} (${stateView.getFactionNumRegions(f)}p)</option>`
          );
        }
      }
      factionSelect.innerHTML = aliveOpts.join('');
    }

    const f = uiState.selectedFactionId;
    if ((stateView.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) {
      container.innerHTML = '<div class="mono-meta">No active factions selected.</div>';
      return;
    }

    const flags = stateView.getFactionAliveFlags(f);
    const pills = [];
    if (flags & FactionAliveFlags.HEGEMON) pills.push('<span class="era-pill hegemon">HEGEMON</span>');
    if (flags & FactionAliveFlags.GOLDEN_AGE) pills.push('<span class="era-pill golden">GOLDEN AGE</span>');
    if (flags & FactionAliveFlags.HEROIC_AGE) pills.push('<span class="era-pill heroic">HEROIC AGE</span>');
    if (flags & FactionAliveFlags.DARK_AGE) pills.push('<span class="era-pill dark">DARK AGE</span>');

    const monarch = getMonarchTitleAndName(stateView, f);
    const age = stateView.getFactionRulerAge(f);
    const maxAge = stateView.getFactionRulerMaxAge(f);

    let traitsHtml = '';
    for (let t = 0; t < 8; t++) {
      traitsHtml += renderSignedBar(getTraitName(t), stateView.getFactionTrait(f, t), 100);
    }

    let banditHtml = '';
    for (let a = 0; a < 6; a++) {
      const bias = stateView.getFactionBanditBias(f, a);
      const cd = stateView.getFactionActionCd(f, a);
      banditHtml += renderSignedBar(`${getMacroActionName(a).slice(0, 9)} (${cd})`, bias, 1500);
    }

    const worldSeed = stateView.getWorldSeed();
    const recentEvents = extractEventsFromPool(eventPool, 0)
      .filter((ev) => ev.actorA === f || ev.actorB === f)
      .slice(-8)
      .reverse();

    const eventsHtml =
      recentEvents.length > 0
        ? recentEvents
            .map(
              (ev) => `
              <div class="event-row">
                <span class="mono-meta">t=${ev.tick}</span>
                <strong>${escapeHtml(getEventTypeName(ev.eventType))}</strong>
                <span class="cause-pill">${escapeHtml(getCauseTagName(ev.causeTag))}</span>
                <span>${escapeHtml(getRegionName(worldSeed, ev.regionId))}</span>
              </div>
            `
            )
            .join('')
        : '<div class="mono-meta">No recorded milestones for this realm yet.</div>';

    container.innerHTML = `
      <div class="brain-header-row">
        <div>
          <strong>${escapeHtml(monarch)}</strong>
          <span class="mono-meta">(Age ${age}/${maxAge}, Gen ${stateView.getFactionDynastyGen(f)})</span>
        </div>
        <div>${pills.join(' ')}</div>
      </div>
      <div class="kv-grid">
        <div class="kv-item"><span class="kv-label">Provinces</span><span class="kv-val">${stateView.getFactionNumRegions(f)}</span></div>
        <div class="kv-item"><span class="kv-label">Treasury</span><span class="kv-val">${stateView.getFactionTreasury(f)}g</span></div>
        <div class="kv-item"><span class="kv-label">Manpower</span><span class="kv-val">${stateView.getFactionManpower(f)}</span></div>
        <div class="kv-item"><span class="kv-label">Tech / Renown</span><span class="kv-val">T${stateView.getFactionTechLevel(f)} / ${stateView.getFactionRenown(f)}</span></div>
        <div class="kv-item"><span class="kv-label">Legitimacy</span><span class="kv-val">${stateView.getFactionLegitimacy(f)}</span></div>
        <div class="kv-item"><span class="kv-label">Decadence</span><span class="kv-val">${stateView.getFactionDecadence(f)}</span></div>
        <div class="kv-item"><span class="kv-label">War Exhaustion</span><span class="kv-val">${stateView.getFactionWarExhaustion(f)}</span></div>
        <div class="kv-item"><span class="kv-label">Era Score</span><span class="kv-val">${stateView.getFactionEraScore(f)}</span></div>
      </div>
      <div class="bars-split">
        <div>
          <h4 class="gazette-section-title">Personality Traits (-100..+100)</h4>
          ${traitsHtml}
        </div>
        <div>
          <h4 class="gazette-section-title">Bandit EWMA Bias (Action CD)</h4>
          ${banditHtml}
        </div>
      </div>
      <h4 class="gazette-section-title" style="margin-top:10px">Recent Milestones &amp; CauseTags</h4>
      <div class="events-feed">${eventsHtml}</div>
    `;
  }

  function formatHexBoardId(id) {
    return `0x${((id >>> 0).toString(16).toUpperCase()).padStart(8, '0')}`;
  }

  function renderArchipelagoPanel() {
    const boardLabel = getEl('archipelago-board-id');
    const body = getEl('archipelago-body');
    const status = activeDriver.getArchipelagoStatus();

    if (boardLabel) {
      boardLabel.textContent = `Board ${formatHexBoardId(status.boardId)}`;
    }
    if (btnArchipelagoToggle) {
      btnArchipelagoToggle.disabled = activeDriver !== localDriver;
      btnArchipelagoToggle.textContent = status.enabled
        ? 'Disconnect Archipelago'
        : 'Connect BroadcastChannel';
      btnArchipelagoToggle.classList.toggle('active', status.enabled);
    }
    if (!body) return;

    if (!status.enabled) {
      body.innerHTML =
        '<div class="mono-meta">Disconnected. Click "Connect BroadcastChannel" and open a second tab to link island boards via VirtualEspNow (250 B cap, 3% loss, 50–300 ms jitter).</div>';
      return;
    }

    const link = status.linkStats ?? { txSent: 0, rxDelivered: 0, txDropped: 0, crcErrors: 0 };
    const sim = status.simStats ?? { catchUpTicksApplied: 0 };

    const peersHtml =
      status.peers.length > 0
        ? `
          <table class="peer-table">
            <thead>
              <tr>
                <th>Peer Board</th>
                <th>World Age</th>
                <th>Status</th>
                <th>Missed Beacons</th>
                <th>Catch-Up</th>
              </tr>
            </thead>
            <tbody>
              ${status.peers
                .map(
                  (p) => `
                <tr>
                  <td>${formatHexBoardId(p.boardId)}</td>
                  <td>${p.worldAgeHr} hr</td>
                  <td><span class="peer-pill ${p.shrouded ? 'storm' : 'paired'}">${p.shrouded ? 'Shrouded in Storm' : 'Paired'}</span></td>
                  <td>${p.missedBeacons}</td>
                  <td>${p.catchUpDone ? `${sim.catchUpTicksApplied}t` : 'Synced'}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : '<div class="mono-meta">Listening for peer BEACON frames on espciv-archipelago-v1…</div>';

    body.innerHTML = `
      <div class="link-telemetry-row">
        <div class="kv-item"><span class="kv-label">TX</span><span class="kv-val">${link.txSent}</span></div>
        <div class="kv-item"><span class="kv-label">RX</span><span class="kv-val">${link.rxDelivered}</span></div>
        <div class="kv-item"><span class="kv-label">Drops</span><span class="kv-val">${link.txDropped}</span></div>
        <div class="kv-item"><span class="kv-label">CRC Err</span><span class="kv-val">${link.crcErrors}</span></div>
      </div>
      ${peersHtml}
    `;
  }

  function renderAll(forceGazette = false) {
    renderTopBar();
    renderMap();
    renderDashboardSparklines(sparkCanvases, activeDriver.getTelemetryHistory());
    renderProvinceInspector();
    renderFactionBrain();
    renderArchipelagoPanel();
    renderGazette(forceGazette);
  }

  localDriver.subscribe((_, reason) => {
    if (activeDriver !== localDriver) return;
    if (reason === 'reset') {
      exitTimelapse();
      mesh = buildIslandMesh(localDriver.getStateView());
      uiState.selectedArchiveIndex = -1;
      uiState.lastCompiledDay = -1;
      uiState.followWorldKey = null;
      gazetteState = createGazetteState();
      clearHistory();
      currentGazette = null;
      restoreGazetteCounter(getWorldMeta(localDriver));
      archiveDriverTick(localDriver, { forceTelemetry: true });
      renderAll(true);
    } else if (reason === 'fastForward') {
      archiveDriverTick(localDriver, { forceTelemetry: true });
      renderAll(true);
    } else if (reason === 'archipelago' || reason === 'archipelago_rx') {
      renderArchipelagoPanel();
    } else {
      const tick = localDriver.getStateView().getTick();
      const day = Math.floor(tick / 2880) + 1;
      archiveDriverTick(localDriver, {
        minTickDelta: 24,
        includeEvents: tick % 24 === 0,
      });
      renderTopBar();
      renderMap();
      renderDashboardSparklines(sparkCanvases, activeDriver.getTelemetryHistory());
      renderProvinceInspector();
      renderFactionBrain();
      renderArchipelagoPanel();
      if (!currentGazette || day > uiState.lastCompiledDay) {
        renderGazette(true);
      }
    }
  });

  serialDriver.subscribe((_, reason) => {
    if (activeDriver !== serialDriver) return;
    if (reason === 'reset') {
      const st = serialDriver.getStateView();
      if (st) {
        exitTimelapse();
        mesh = buildIslandMesh(st);
        uiState.selectedArchiveIndex = -1;
        uiState.lastCompiledDay = -1;
        uiState.followWorldKey = null;
        gazetteState = createGazetteState();
        clearHistory();
        currentGazette = null;
        ensureValidSelectedFaction(st);
        restoreGazetteCounter(getWorldMeta(serialDriver));
        archiveDriverTick(serialDriver, { forceTelemetry: true });
        renderAll(true);
      }
    } else if (reason === 'snapshot' || reason === 'events' || reason === 'tape') {
      const st = serialDriver.getStateView();
      archiveDriverTick(serialDriver, {
        minTickDelta: 1,
        includeEvents: true,
      });
      renderTopBar();
      renderMap();
      renderDashboardSparklines(sparkCanvases, serialDriver.getTelemetryHistory());
      renderProvinceInspector();
      renderFactionBrain();
      renderArchipelagoPanel();
      const day = st ? Math.floor(st.getTick() / 2880) + 1 : 1;
      if (!currentGazette || reason === 'events' || reason === 'tape' || day > uiState.lastCompiledDay) {
        renderGazette(true);
      }
    } else if (reason === 'telemetry') {
      archiveDriverTick(serialDriver, {
        minTickDelta: 1,
        minWallMs: 15000,
        includeEvents: false,
      });
      renderTopBar();
      renderArchipelagoPanel();
    } else {
      renderTopBar();
      renderArchipelagoPanel();
    }
  });

  // Wire Interactive Controls
  if (btnPlayPause) {
    btnPlayPause.addEventListener('click', () => {
      if (activeDriver !== localDriver) return;
      if (localDriver.isRunning) localDriver.pause();
      else localDriver.start();
    });
  }

  for (const btn of speedBtns) {
    btn.addEventListener('click', () => {
      const mult = Number(btn.dataset.speed) || 1;
      uiState.speedMultiplier = mult;
      for (const b of speedBtns) {
        b.classList.toggle('active', b === btn);
      }
      localDriver.setTicksPerSec(mult * 4);
    });
  }

  if (btnFastForward) {
    btnFastForward.addEventListener('click', async () => {
      if (activeDriver !== localDriver || uiState.fastForwardBusy) return;
      uiState.fastForwardBusy = true;
      btnFastForward.disabled = true;
      btnFastForward.textContent = 'Advancing...';
      try {
        await localDriver.fastForward24h({ chunked: true, chunkSize: 180 });
      } finally {
        uiState.fastForwardBusy = false;
        btnFastForward.disabled = false;
        btnFastForward.textContent = '+24h';
      }
    });
  }

  if (btnReset && seedInput) {
    btnReset.addEventListener('click', () => {
      const nextSeed = (parseInt(seedInput.value, 10) >>> 0) || 1337;
      seedInput.value = String(nextSeed);
      localDriver.reset(nextSeed);
    });
  }

  if (chkDiff) {
    chkDiff.addEventListener('change', () => {
      uiState.show24hDiff = chkDiff.checked;
      renderMap();
    });
  }

  if (chkLabels) {
    chkLabels.addEventListener('change', () => {
      uiState.showLabels = chkLabels.checked;
      renderMap();
    });
  }

  if (driverSelect) {
    driverSelect.addEventListener('change', () => {
      exitTimelapse();
      uiState.selectedArchiveIndex = -1;
      uiState.lastCompiledDay = -1;
      uiState.followWorldKey = null;
      gazetteState = createGazetteState();
      clearHistory();
      currentGazette = null;
      if (driverSelect.value === 'serial') {
        localDriver.pause();
        activeDriver = serialDriver;
        const st = serialDriver.getStateView();
        restoreGazetteCounter(getWorldMeta(serialDriver));
        if (st) {
          mesh = buildIslandMesh(st);
          renderAll(true);
        } else {
          renderTopBar();
          renderArchipelagoPanel();
          syncArchiveControls();
        }
      } else {
        activeDriver = localDriver;
        restoreGazetteCounter(getWorldMeta(localDriver));
        mesh = buildIslandMesh(localDriver.getStateView());
        renderAll(true);
      }
    });
  }

  if (baseIslandSelect) {
    baseIslandSelect.addEventListener('change', () => {
      if (activeDriver !== serialDriver) return;
      serialDriver.selectIsland(Number(baseIslandSelect.value)).catch((err) => {
        serialDriver.status = `WebSerial error: ${err?.message || err}`;
        renderTopBar();
      });
    });
  }

  if (btnSerialConnect) {
    btnSerialConnect.addEventListener('click', async () => {
      if (serialDriver.connected) {
        await serialDriver.disconnect();
        renderTopBar();
        return;
      }
      try {
        await serialDriver.connect();
      } catch (err) {
        serialDriver.status = `WebSerial error: ${err?.message || err}`;
        renderTopBar();
      }
    });
  }

  if (btnArchipelagoToggle) {
    btnArchipelagoToggle.addEventListener('click', () => {
      if (activeDriver !== localDriver) return;
      const st = localDriver.getArchipelagoStatus();
      if (st.enabled) {
        localDriver.disableArchipelago();
      } else {
        localDriver.enableArchipelago();
      }
      renderArchipelagoPanel();
    });
  }

  if (btnCompileGazette) {
    btnCompileGazette.addEventListener('click', () => {
      uiState.selectedArchiveIndex = -1;
      renderGazette(true, { manual: true });
    });
  }

  getEl('btn-build-history')?.addEventListener('click', () => buildHistoryFromTape());
  getEl('realm-bio-select')?.addEventListener('change', (ev) => {
    selectedRealmKey = ev.target.value;
    renderRealmBio();
  });

  if (gazetteArchiveSelect) {
    gazetteArchiveSelect.addEventListener('change', () => {
      const val = gazetteArchiveSelect.value;
      if (val.startsWith('tape:')) {
        uiState.backIssue = parseInt(val.slice(5), 10);
        uiState.selectedArchiveIndex = -1;
        renderHistoryCharts();
        renderGazette(false);
        return;
      }
      uiState.backIssue = -1;
      uiState.selectedArchiveIndex = val === 'live' ? -1 : parseInt(val, 10);
      if (Number.isNaN(uiState.selectedArchiveIndex)) {
        uiState.selectedArchiveIndex = -1;
      }
      renderGazette(false);
    });
  }

  if (btnExportDiagnostics) {
    btnExportDiagnostics.addEventListener('click', () => {
      const st = activeDriver.getStateView();
      const meta = getWorldMeta();
      if (!st || !meta) return;
      archiveDriverTick(activeDriver, { forceTelemetry: true });
      const report = buildDiagnosticExport({
        worldMeta: meta,
        stateView: st,
        eventPool: activeDriver.getEventPool(),
        hwTelemetry: typeof activeDriver.getHwTelemetry === 'function' ? activeDriver.getHwTelemetry() : null,
        archiveStore,
        driverStatus: activeDriver.status,
      });
      const filename = `tinyciv-diagnostics-${formatHexU32(meta.boardId)}-${formatHexU32(meta.worldSeed)}-t${st.getTick()}.json`;
      triggerTextDownload(filename, JSON.stringify(report, null, 2), 'application/json');
    });
  }

  if (btnExportCsv) {
    btnExportCsv.addEventListener('click', () => {
      const st = activeDriver.getStateView();
      const meta = getWorldMeta();
      if (!st || !meta) return;
      archiveDriverTick(activeDriver, { forceTelemetry: true, includeEvents: false });
      const record = archiveStore.getWorldRecord(meta);
      const csv = formatTelemetryCsv(record.telemetry);
      const filename = `tinyciv-telemetry-${formatHexU32(meta.boardId)}-${formatHexU32(meta.worldSeed)}-t${st.getTick()}.csv`;
      triggerTextDownload(filename, csv, 'text/csv');
    });
  }

  if (btnClearArchive) {
    btnClearArchive.addEventListener('click', () => {
      const meta = getWorldMeta();
      if (!meta) return;
      archiveStore.clearWorld(meta);
      uiState.selectedArchiveIndex = -1;
      syncArchiveControls();
      renderGazette(false);
    });
  }

  if (factionSelect) {
    factionSelect.addEventListener('change', () => {
      uiState.selectedFactionId = parseInt(factionSelect.value, 10) || 0;
      renderMap();
      renderFactionBrain();
    });
  }

  if (followFactionSelect) {
    followFactionSelect.addEventListener('change', () => {
      const st = activeDriver.getStateView();
      const meta = getWorldMeta();
      const val = followFactionSelect.value;
      if (!val || !st) {
        uiState.followTarget = null;
      } else {
        const parts = val.split(':');
        const slot = parseInt(parts[0], 10);
        const nameSeed = parts[1] !== undefined ? parseInt(parts[1], 10) >>> 0 : st.getFactionNameSeed(slot);
        uiState.followTarget = {
          slot,
          nameSeed,
          name: getFactionName(st, slot),
        };
      }
      if (meta) {
        uiState.followWorldKey = getFollowStorageKey(meta);
        saveFollowTarget(meta, uiState.followTarget);
      }
      renderGazette(true);
      renderLongView();
    });
  }

  // The long view's clicks: an age, a great event or record (the map at that hour), the map's
  // mode, following a realm; the scrubber redraws only the map.
  const lvBody = getEl('lv-body');
  if (lvBody) {
    lvBody.addEventListener('click', (e) => {
      const t = e.target;
      const ageEl = t.closest?.('[data-age]');
      const tickEl = t.closest?.('[data-tick]');
      const modeEl = t.closest?.('[data-mode]');
      const followEl = t.closest?.('.lv-follow');
      if (followEl) return followRealmKey(followEl.dataset.key);
      if (modeEl) { lvState.mapMode = modeEl.dataset.mode; return renderLongView(); }
      if (tickEl) {
        lvState.mapMode = 'owners';
        lvState.frameIndex = frameIndexAt(Number(tickEl.dataset.tick));
        const ai = lvState.view?.ages.findIndex((a) => Number(tickEl.dataset.tick) > a.from && Number(tickEl.dataset.tick) <= a.to) ?? -1;
        if (ai >= 0) lvState.selectedAge = ai;
        return renderLongView();
      }
      if (ageEl) {
        lvState.selectedAge = Number(ageEl.dataset.age);
        const a = lvState.view?.ages[lvState.selectedAge];
        if (a) { lvState.mapMode = 'owners'; lvState.frameIndex = frameIndexAt(a.peak?.tick ?? a.to); }
        return renderLongView();
      }
    });
    lvBody.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('[data-age]')) { e.preventDefault(); e.target.closest('[data-age]').dispatchEvent(new MouseEvent('click', { bubbles: true })); }
    });
    lvBody.addEventListener('input', (e) => {
      if (e.target.id !== 'lv-map-scrubber') return;
      lvState.frameIndex = Number(e.target.value);
      redrawLongViewMap();
    });
  }
  const lvToggle = getEl('lv-toggle');
  const lvCard = getEl('long-view');
  const setLvCollapsed = (c) => {
    lvCard?.classList.toggle('is-collapsed', c);
    if (lvToggle) { lvToggle.textContent = c ? 'Show' : 'Hide'; lvToggle.setAttribute('aria-expanded', String(!c)); }
  };
  try { setLvCollapsed(localStorage.getItem('microrealm_longview_hidden') === '1'); } catch (_) {}
  lvToggle?.addEventListener('click', () => {
    const c = !lvCard?.classList.contains('is-collapsed');
    setLvCollapsed(c);
    try { localStorage.setItem('microrealm_longview_hidden', c ? '1' : '0'); } catch (_) {}
  });

  if (btnBuildTimelapse) {
    btnBuildTimelapse.addEventListener('click', async () => {
      const st = activeDriver.getStateView();
      if (!st) return;
      stopTimelapsePlayback();
      const cfg =
        (typeof activeDriver.getBalanceConfig === 'function' ? activeDriver.getBalanceConfig() : null) ||
        (await loadBalanceConfig());
      const tapeRecords =
        typeof activeDriver.getTapeRecords === 'function' ? activeDriver.getTapeRecords() : [];
      const built = buildTimelapseFrames({
        worldSeed: st.getWorldSeed(),
        boardId: st.getBoardId(),
        targetTick: st.getTick(),
        tapeRecords,
        balanceConfig: cfg,
        maxFrames: 60,
      });
      uiState.timelapse.frames = built.frames;
      uiState.timelapse.index = 0;
      uiState.timelapse.active = built.frames.length > 0;
      uiState.timelapse.playing = uiState.timelapse.active;
      if (uiState.timelapse.active) {
        uiState.timelapse.timerId = setInterval(() => {
          const tl = uiState.timelapse;
          if (!tl.active || !tl.playing || tl.frames.length === 0) return;
          if (tl.index < tl.frames.length - 1) {
            tl.index++;
            renderMap();
          } else {
            stopTimelapsePlayback();
            syncTimelapseControls();
          }
        }, 180);
      }
      syncTimelapseControls();
      renderMap();
    });
  }

  if (btnTimelapsePlay) {
    btnTimelapsePlay.addEventListener('click', () => {
      const tl = uiState.timelapse;
      if (!tl.active || tl.frames.length === 0) return;
      if (tl.playing) {
        stopTimelapsePlayback();
        syncTimelapseControls();
      } else {
        if (tl.index >= tl.frames.length - 1) tl.index = 0;
        tl.playing = true;
        tl.timerId = setInterval(() => {
          if (!tl.active || !tl.playing || tl.frames.length === 0) return;
          if (tl.index < tl.frames.length - 1) {
            tl.index++;
            renderMap();
          } else {
            stopTimelapsePlayback();
            syncTimelapseControls();
          }
        }, 180);
        syncTimelapseControls();
        renderMap();
      }
    });
  }

  if (timelapseScrubber) {
    timelapseScrubber.addEventListener('input', () => {
      stopTimelapsePlayback();
      const idx = parseInt(timelapseScrubber.value, 10) || 0;
      uiState.timelapse.index = Math.max(
        0,
        Math.min(idx, Math.max(0, uiState.timelapse.frames.length - 1))
      );
      syncTimelapseControls();
      renderMap();
    });
  }

  if (btnTimelapseExit) {
    btnTimelapseExit.addEventListener('click', () => {
      exitTimelapse();
    });
  }

  if (mapCanvas) {
    mapCanvas.addEventListener('click', (ev) => {
      const rect = mapCanvas.getBoundingClientRect();
      const mapX = ((ev.clientX - rect.left) / rect.width) * 1000;
      const mapY = ((ev.clientY - rect.top) / rect.height) * 1000;
      const r = pickRegionAt(mesh, mapX, mapY);
      uiState.selectedRegionId = r;
      if (r >= 0) {
        const owner = activeDriver.getStateView().getRegionOwnerId(r);
        if (owner < FACTION_COUNT && owner !== REGION_UNOWNED) {
          uiState.selectedFactionId = owner;
        }
      }
      renderMap();
      renderProvinceInspector();
      renderFactionBrain();
    });
  }

  await mountTuningPanel(getEl('tuning-container'), localDriver);
  restoreGazetteCounter(getWorldMeta(localDriver));
  archiveDriverTick(localDriver, { forceTelemetry: true });
  renderAll(true);

  if (seedInput) seedInput.value = String(urlSeed);
  const chkNoise = getEl('chk-noise');
  if (chkNoise) {
    chkNoise.checked = localDriver.liveNoise;
    chkNoise.addEventListener('change', () => localDriver.setLiveNoise(chkNoise.checked));
  }

  if (urlWorld) {
    try {
      const res = await fetch(new URL(urlWorld, globalThis.location.href));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const tape = readTapeFile(await res.json());
      if (seedInput) seedInput.value = String(tape.seed);
      uiState.fastForwardBusy = true;
      if (btnFastForward) btnFastForward.disabled = true;
      await localDriver.loadTapeWorld({
        seed: tape.seed,
        boardId: tape.boardId,
        records: tape.records,
        targetTick: tape.tick,
        epochSec: tape.epochSec,
      });
      const exact = localDriver.getStateView().computeCrc32() === tape.worldState.computeCrc32();
      localDriver.status = `Loaded ${urlWorld}: tick ${tape.tick}, ${tape.records.length} tape records, replay ${exact ? 'exact' : 'MISMATCH'}`;
      if (!exact) console.warn('[TinyCiv] tape replay does not match its snapshot', urlWorld);
    } catch (err) {
      localDriver.status = `Could not load ${urlWorld}: ${err?.message || err}`;
      console.error('[TinyCiv] world load failed', err);
    } finally {
      uiState.fastForwardBusy = false;
      if (btnFastForward) btnFastForward.disabled = false;
    }
    renderAll(true);
    getEl('btn-compile-gazette')?.click();
    buildHistoryFromTape();
  } else if (urlHours > 0) {
    uiState.fastForwardBusy = true;
    if (btnFastForward) btnFastForward.disabled = true;
    await localDriver.fastForward24h({ ticks: Math.round(urlHours * 120), chunked: true, chunkSize: 240 });
    uiState.fastForwardBusy = false;
    if (btnFastForward) btnFastForward.disabled = false;
    getEl('btn-compile-gazette')?.click();
  }

  return {
    localDriver,
    serialDriver,
    archiveStore,
    getMesh: () => mesh,
    getGazette: () => currentGazette,
  };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initDashboard();
    });
  } else {
    initDashboard();
  }
}
