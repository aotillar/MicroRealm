// MOCK-UP (tasks.md Phase 0, 0.5): browse every realm's saga on the pulled worlds.
// Params: ?island=0..3, ?realm=NAME, ?since=DAY (the pretend last visit).
import { loadBalanceConfig, FACTION_COUNT } from '../../../src/sim/index.js';
import { readTapeFile } from '../../../src/ui/tape_file.js';
import { buildWorldHistory, realmColor } from '../../../src/ui/history.js';
import { buildLineage } from '../../../src/chronicler/lineage_tree.js';
import { buildClockMapper } from '../../../src/chronicler/chronicle.js';
import { buildIslandMesh, renderIslandMap } from '../../../src/map/voronoi.js';
import { createTimelapseStateProxy } from '../../../src/ui/timelapse.js';
import { islandName } from '../../../src/chronicler/abroad.js';
import { buildSaga } from './saga.js';

// The realm's choices, pulse by pulse, for the saga's "what they wanted" (mock-up only: the build adds
// this tally to src/chronicler/probe.js, which today keeps only the war decisions).
import { MechanicsProbe } from '../../../src/chronicler/probe.js';
const _onDecision = MechanicsProbe.prototype.onDecision;
MechanicsProbe.prototype.onDecision = function (d) {
  this.decLog ??= Array.from({ length: 16 }, () => []);
  if (d.arm >= 0) this.decLog[d.faction].push(d.tick * 8 + d.arm);
  return _onDecision.call(this, d);
};

const SOURCES = [
  { file: 'scripts/soak/archipelago_c5.json', label: 'C5' },
  { file: 'scripts/soak/archipelago_wroom3.json', label: 'WROOM 3' },
  { file: 'scripts/soak/archipelago_wroom2.json', label: 'WROOM 2' },
  { file: 'worlds/month-v33.json', label: 'a month (desktop)' },
];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const params = new URLSearchParams(location.search);
const S = { worlds: [], w: Number(params.get('island') ?? 0), key: null };
if (params.has('since')) $('sg-since').value = params.get('since');

const config = await loadBalanceConfig(new URL('../../../balance.json', import.meta.url));

async function load(i) {
  if (S.worlds[i]) return S.worlds[i];
  const src = SOURCES[i];
  $('sg-panel').innerHTML = `<p class="mono-meta">Replaying ${esc(src.label)}…</p>`;
  const res = await fetch(`../../../${src.file}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${src.file}: HTTP ${res.status}`);
  const tape = readTapeFile(await res.json());
  const nowMs = (tape.epochSec || Math.floor(Date.now() / 1000)) * 1000;
  const h = await buildWorldHistory({ config, seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, nowEpochMs: nowMs });
  const lineage = buildLineage({ ledger: h.ledger, events: h.events, stateView: h.state });
  const clock = buildClockMapper(tape.records, h.tick, nowMs, 30, h.catchUps);
  const w = { src, h, lineage, clock, mesh: buildIslandMesh(h.state), name: tape.boardId ? islandName(tape.boardId).replace(/^the /, '') : src.label };
  S.worlds[i] = w;
  return w;
}

function realmsOf(w) {
  const peak = (k) => Math.max(0, ...w.h.power.map((p) => p.prov[k] ?? 0));
  return [...w.lineage.realms.values()].map((r) => ({ r, peak: peak(r.key) })).sort((a, b) => (a.r.diedTick === null) - (b.r.diedTick === null) || b.peak - a.peak).reverse();
}

function drawTabs() {
  $('sg-tabs').innerHTML = SOURCES.map((s, i) => `<button type="button" class="btn${i === S.w ? ' active' : ''}" data-island="${i}">${S.worlds[i] ? `${esc(S.worlds[i].name)}<span class="mono-meta"> ${esc(s.label)}</span>` : esc(s.label)}</button>`).join('');
}

function drawMap(w) {
  const canvas = $('sg-map');
  const frame = w.h.frames[w.h.frames.length - 1];
  const slot = S.key ? Number(S.key.split(':')[0]) : -1;
  const alive = S.key && w.lineage.realms.get(S.key)?.diedTick === null;
  renderIslandMap(canvas.getContext('2d'), w.mesh, createTimelapseStateProxy(w.h.state, frame), { width: canvas.width, height: canvas.height, showLabels: false, selectedFactionId: alive ? slot : -1 });
}

function drawList(w) {
  $('sg-list').innerHTML = realmsOf(w).map(({ r, peak }) => {
    const realm = w.h.realms.find((x) => x.key === r.key);
    return `<li><span class="ov-swatch" style="background:${realmColor(realm)}"></span><button type="button" class="lv-link${r.key === S.key ? ' is-on' : ''}" data-key="${esc(r.key)}">${esc(r.name)}</button>
      <span class="mono-meta">${r.rulers.length} rulers · peak ${peak}${r.diedTick !== null ? ' · fallen' : ''}</span></li>`;
  }).join('');
}

function drawPanel(w) {
  const since = $('sg-since').value ? (Number($('sg-since').value) - 1) * 2880 : null;
  const fmt = (t) => w.clock.formatTickTime(t);
  const saga = buildSaga({ history: w.h, lineage: w.lineage, key: S.key, fmtTick: fmt, sinceTick: since, decisions: w.h.probe.decLog });
  const realm = w.lineage.realms.get(S.key);
  const color = realmColor(w.h.realms.find((x) => x.key === S.key));
  const nNew = saga.chapters.filter((c) => c.isNew).length;
  const last = saga.chapters.length - 1;
  const chapters = saga.chapters.map((c, i) => {
    const open = c.isNew || i === last || (since === null && i >= last - 1);
    return `<details class="sg-ch${c.isNew ? ' is-new' : ''} ${c.dir > 0 ? 'dir-up' : c.dir < 0 ? 'dir-down' : ''}"${open ? ' open' : ''}>
      <summary><h3>${esc(c.n)}. ${esc(c.title)}</h3>${c.isNew ? '<span class="sg-new">new since your visit</span>' : ''}<span class="sg-sub">${esc(c.sub)}</span></summary>
      <p>${esc(c.text)}</p></details>`;
  }).join('');
  const rulers = saga.rulers.map((r) => `<li><span class="${r.dir > 0 ? 'up' : r.dir < 0 ? 'down' : ''}">${r.dir > 0 ? '▲' : r.dir < 0 ? '▼' : '─'}</span> ${esc(r.name.replace(/ of House .*/, ''))} <strong>${esc(r.epithet)}</strong>
    <span class="mono-meta">${r.reignHours} h${r.ageAtDeath !== null ? `, died at ${r.ageAtDeath}` : ''}${r.reigning ? ' · reigning' : ''}</span></li>`).join('');
  $('sg-panel').innerHTML = `<div class="ov-realm-head"><h2 class="realm-bio-name" style="color:${color}">${esc(realm.name)}${realm.diedTick !== null ? ' <span class="mono-meta">(fallen)</span>' : ''}</h2>
      <span class="mono-meta">${esc(w.name)}</span></div>
    <p class="sg-placeholder">Above the saga, unchanged: the realm's numbers at the scrubbed moment (provinces, ruler, treasury...), Follow, its family.</p>
    <h3 class="gazette-section-title sg-saga-title">${esc(saga.title)} <span class="mono-meta">${saga.chapters.length} chapters${nNew ? ` · ${nNew} new since your last visit` : ''}</span></h3>
    <p class="sg-line" style="font-style:italic;color:var(--ink-primary)">${esc(saga.portrait)}</p>
    ${chapters}
    <details class="ov-fold"><summary><h4 class="gazette-section-title" style="display:inline">The Line (folded)</h4></summary><ul class="sg-rulers">${rulers}</ul></details>
    <p class="sg-placeholder">Below, unchanged: its wars to this moment, its biggest moments with their chains of causes, Who Holds the Island with the realm lit. The one-paragraph story the panel shows today is replaced by the saga; the plain dynasty list by The Line.</p>`;
  $('sg-when').textContent = `${w.name} · ${fmt(w.h.tick)}`;
}

async function show() {
  const w = await load(S.w);
  if (!S.key || !w.lineage.realms.has(S.key)) {
    const q = params.get('realm')?.toLowerCase();
    S.key = (q && [...w.lineage.realms.values()].find((r) => r.name.toLowerCase().includes(q))?.key) ?? realmsOf(w)[0].r.key;
  }
  drawTabs();
  drawMap(w);
  drawList(w);
  drawPanel(w);
}

document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-island],[data-key]');
  if (!el) return;
  if (el.dataset.island !== undefined) { S.w = Number(el.dataset.island); S.key = null; }
  else S.key = el.dataset.key;
  await show();
});
$('sg-since').addEventListener('change', () => show());
show().catch((err) => { $('sg-panel').innerHTML = `<p>Failed: ${esc(err.message)}</p>`; console.error(err); });
