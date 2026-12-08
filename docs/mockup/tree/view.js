// MOCK-UP (tasks.md Phase 0, 0.5): the tree of realms on the pulled worlds, and the archipelago's trees.
// Params: ?island=0..4 (4: the archipelago), ?realm=NAME, ?at=HOUR.
import { loadBalanceConfig } from '../../../src/sim/index.js';
import { readTapeFile } from '../../../src/ui/tape_file.js';
import { buildWorldHistory, renderWarsSvg } from '../../../src/ui/history.js';
import { buildLineage } from '../../../src/chronicler/lineage_tree.js';
import { buildClockMapper } from '../../../src/chronicler/chronicle.js';
import { buildIslandMesh, renderIslandMap } from '../../../src/map/voronoi.js';
import { createTimelapseStateProxy } from '../../../src/ui/timelapse.js';
import { islandName } from '../../../src/chronicler/abroad.js';
import { buildArchipelago, frameAtMs, fmtMs, HOUR_MS } from '../../../src/chronicler/sea_lanes.js';
import { buildSaga } from '../saga/saga.js';

// The realm's choices, pulse by pulse, for the saga's "what they wanted" (mock-up only: the build adds
// this tally to src/chronicler/probe.js, which today keeps only the war decisions).
import { MechanicsProbe } from '../../../src/chronicler/probe.js';
const _onDecision = MechanicsProbe.prototype.onDecision;
MechanicsProbe.prototype.onDecision = function (d) {
  this.decLog ??= Array.from({ length: 16 }, () => []);
  if (d.arm >= 0) this.decLog[d.faction].push(d.tick * 8 + d.arm);
  return _onDecision.call(this, d);
};
import { layoutRealmTree, renderRealmTreeSvg, renderRealmTreeKey } from './tree.js';

const SOURCES = [
  { file: 'scripts/soak/archipelago_c5.json', label: 'C5' },
  { file: 'scripts/soak/archipelago_wroom3.json', label: 'WROOM 3' },
  { file: 'scripts/soak/archipelago_wroom2.json', label: 'WROOM 2' },
  { file: 'worlds/month-v33.json', label: 'a month (desktop)' },
];
const ARCH = 4;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const params = new URLSearchParams(location.search);
const S = { worlds: [], w: Number(params.get('island') ?? 0), key: null, keyWorld: null, fi: null, arch: null, ms: null, span: null };
const config = await loadBalanceConfig(new URL('../../../balance.json', import.meta.url));

async function load(i) {
  if (S.worlds[i]) return S.worlds[i];
  const src = SOURCES[i];
  $('rt-tree').innerHTML = `<p class="mono-meta">Replaying ${esc(src.label)}…</p>`;
  const tape = readTapeFile(await (await fetch(`../../../${src.file}`, { cache: 'no-store' })).json());
  const nowMs = (tape.epochSec || Math.floor(Date.now() / 1000)) * 1000;
  const h = await buildWorldHistory({ config, seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, nowEpochMs: nowMs });
  const lineage = buildLineage({ ledger: h.ledger, events: h.events, stateView: h.state });
  const clock = buildClockMapper(tape.records, h.tick, nowMs, 30, h.catchUps);
  const fmt = (t) => clock.formatTickTime(t);
  const epithets = new Map();
  const sagas = new Map();
  for (const r of lineage.realms.values()) {
    const s = buildSaga({ history: h, lineage, key: r.key, fmtTick: fmt, decisions: h.probe.decLog });
    sagas.set(r.key, s);
    s.rulers.forEach((ru, k) => epithets.set(`${r.key}:${r.rulers[k].gen}`, ru.epithet));
  }
  const w = { i, src, tape, nowMs, h, lineage, clock, fmt, epithets, sagas, layout: layoutRealmTree(h, lineage), mesh: buildIslandMesh(h.state), name: tape.boardId ? islandName(tape.boardId).replace(/^the /, '') : src.label };
  S.worlds[i] = w;
  return w;
}

async function loadArch() {
  if (S.arch) return S.arch;
  const ws = [];
  for (let i = 0; i < 3; i++) ws.push(await load(i));
  const arch = buildArchipelago(ws.map((w) => ({ boardId: w.tape.boardId, records: w.tape.records, history: w.h, lineage: w.lineage, nowMs: w.nowMs, source: w.i })));
  S.arch = arch;
  return arch;
}

const frameAt = (frames, tick) => { let a = 0; for (let k = 0; k < frames.length; k++) if (frames[k].tick <= tick) a = k; return a; };

function drawTabs() {
  const tabs = SOURCES.map((s, i) => `<button type="button" class="btn${i === S.w ? ' active' : ''}" data-island="${i}">${S.worlds[i] ? esc(S.worlds[i].name) : esc(s.label)}</button>`);
  tabs.push(`<button type="button" class="btn${S.w === ARCH ? ' active' : ''}" data-island="${ARCH}">The archipelago</button>`);
  $('rt-tabs').innerHTML = tabs.join('');
}

function drawIsland() {
  const w = S.worlds[S.w];
  const frames = w.h.frames;
  const fi = S.fi ?? frames.length - 1;
  const t = frames[fi].tick;
  $('rt-mapwrap').hidden = false;
  $('rt-archnote').hidden = true;
  const key = S.keyWorld === S.w ? S.key : null;
  const slot = key ? Number(key.split(':')[0]) : -1;
  const frame = frames[fi];
  const aliveThere = key && (frame.nameSeeds[slot] >>> 0) === Number(key.split(':')[1]) && (w.h.power[fi]?.prov?.[key] ?? 0) > 0;
  const canvas = $('rt-map');
  renderIslandMap(canvas.getContext('2d'), w.mesh, createTimelapseStateProxy(w.h.state, frame), { width: canvas.width, height: canvas.height, showLabels: false, selectedFactionId: aliveThere ? slot : -1 });
  const scrub = $('rt-scrub');
  scrub.max = String(frames.length - 1);
  scrub.value = String(fi);
  $('rt-when').textContent = `${w.name} · ${w.fmt(t)}`;
  $('rt-time').textContent = w.fmt(t);
  $('rt-legend').innerHTML = renderRealmTreeKey({ maxN: w.layout.maxN });
  $('rt-tree').innerHTML = `<div data-world="${S.w}">${renderRealmTreeSvg(w.layout, { markTick: t, selectedKey: key, epithets: w.epithets, fmtTick: w.fmt, width: 1600, span: S.span && S.span.world === S.w ? S.span : null })}</div>`;
  const founders = w.layout.rows.filter((r) => !r.parentKey).length;
  $('rt-meta').textContent = `${w.layout.rows.length} realms · ${founders} founders, ${w.layout.rows.length - founders} born of another · ${w.layout.rows.filter((r) => r.diedTick !== null).length} fell`;
  $('rt-wars').innerHTML = renderWarsSvg(w.h, { markTick: t, width: 1600, packed: true });
  $('rt-wars').parentElement.style.display = 'block';
}

function drawArch() {
  const A = S.arch;
  const ms = S.ms ?? A.endMs;
  $('rt-mapwrap').hidden = true;
  $('rt-archnote').hidden = false;
  const scrub = $('rt-scrub');
  scrub.max = String(Math.ceil((A.endMs - A.startMs) / HOUR_MS));
  scrub.value = String(Math.round((ms - A.startMs) / HOUR_MS));
  $('rt-when').textContent = `The archipelago · ${fmtMs(ms)}`;
  // Midnights on the shared clock.
  const ticks = [];
  const d0 = new Date(A.startMs); d0.setHours(24, 0, 0, 0);
  for (let t = d0.getTime(); t <= A.endMs; t += 24 * HOUR_MS) ticks.push({ at: t, label: new Date(t).toLocaleDateString([], { weekday: 'short' }) });
  const maxN = Math.max(...A.islands.map((isl) => S.worlds[isl.source].layout.maxN));
  const trees = A.islands.map((isl) => {
    const w = S.worlds[isl.source];
    const key = S.keyWorld === w.i ? S.key : null;
    const markTick = w.h.frames[frameAtMs(isl, ms)].tick;
    const axis = { from: A.startMs, to: A.endMs, of: (t) => isl.clock.msAt(t), ticks };
    const title = `<tspan fill="${isl.color}">■</tspan> ${esc(isl.name)}`;
    return `<div data-world="${w.i}">${renderRealmTreeSvg(w.layout, { markTick, selectedKey: key, epithets: w.epithets, fmtTick: w.fmt, width: 1600, axis, maxN, title, span: S.span && S.span.world === w.i ? S.span : null })}</div>`;
  }).join('');
  $('rt-tree').innerHTML = trees;
  $('rt-legend').innerHTML = renderRealmTreeKey({ maxN });
  $('rt-time').textContent = fmtMs(ms);
  const n = A.islands.reduce((s, isl) => s + S.worlds[isl.source].layout.rows.length, 0);
  $('rt-meta').textContent = `${A.islands.length} islands, ${n} realms, one clock · same thickness scale on every island · unplugged stretches run on the clock as the island caught up`;
  $('rt-wars').parentElement.style.display = 'none';
}

function drawSide() {
  if (S.key === null) {
    $('rt-side').innerHTML = `<p class="rt-placeholder">The side panel as it is today (since your last visit, records, the island chart). Click a realm, a stem, a fall or a thread in the tree to open that realm here.</p>`;
    return;
  }
  const w = S.worlds[S.keyWorld];
  const r = w.layout.rows.find((x) => x.key === S.key);
  const saga = w.sagas.get(S.key);
  const parent = r.parentKey ? w.layout.rows.find((x) => x.key === r.parentKey) : null;
  const kids = w.layout.rows.filter((x) => x.parentKey === r.key);
  const heir = r.heir ? w.layout.rows.find((x) => x.key === r.heir.key) : null;
  const link = (row) => `<button type="button" class="lv-link" data-rt-key="${esc(row.key)}" data-world="${w.i}">${esc(row.short)}</button>`;
  const line = saga.rulers.map((ru) => `<li>${esc(ru.name.replace(/ of House .*/, ''))} <strong>${esc(ru.epithet)}</strong> <span class="mono-meta">${ru.reignHours} h${ru.reigning ? ' · reigning' : ''}</span></li>`).join('');
  const born = r.kind === 'founder' ? 'A founder of the island' : r.kind === 'wilds' ? 'Risen from the wilds' : `Born of ${esc(r.bornHow)}`;
  $('rt-side').innerHTML = `<section class="card"><div class="ov-realm-head"><h2 class="realm-bio-name" style="color:${r.color}">${esc(r.name)}${r.diedTick !== null ? ' <span class="mono-meta">(fallen)</span>' : ''}</h2>
      <button type="button" class="lv-link" data-rt-close="1">close</button></div>
    <p class="mono-meta">${esc(w.name)}</p>
    <p>${born}${parent ? ` from ${link(parent)}` : ''}, ${esc(w.fmt(r.bornTick))}. Peak ${r.peak} provinces.</p>
    ${kids.length ? `<p>Its offshoots: ${kids.map(link).join(', ')}.</p>` : ''}
    ${r.diedTick !== null ? `<p>Fell ${esc(w.fmt(r.diedTick))}${heir ? `; its thread carries on in ${link(heir)}` : ''}.</p>` : ''}
    <p class="rt-placeholder">Here, unchanged: the realm's numbers at the moment, Follow.</p>
    <h3 class="gazette-section-title rt-saga-title">${esc(saga.title)}</h3>
    <p class="rt-portrait">${esc(saga.portrait)}</p>
    ${saga.chapters.map((c, i) => `<details class="rt-ch ${c.dir > 0 ? 'dir-up' : c.dir < 0 ? 'dir-down' : ''}"${i >= saga.chapters.length - 2 ? ' open' : ''}>
      <summary><h4>${esc(c.n)}. ${esc(c.title)}</h4><button type="button" class="lv-link rt-sub rt-chap" data-chap-from="${c.fromTick}" data-chap-to="${c.toTick}" data-chap-label="${esc(`${c.n}. ${c.title}`)}" title="Show this chapter on the map and the tree">${esc(c.sub)} ▸ on the map</button></summary><p>${esc(c.text)}</p></details>`).join('')}
    <details class="ov-fold"><summary><h4 class="gazette-section-title">The Line (${saga.rulers.length} rulers)</h4></summary><ul class="rt-line">${line}</ul></details></section>`;
}

function draw() {
  drawTabs();
  if (S.w === ARCH) drawArch(); else drawIsland();
  drawSide();
}

async function show() {
  if (S.w === ARCH) await loadArch(); else await load(S.w);
  if (S.key === null && params.get('realm') && S.w !== ARCH) {
    const w = S.worlds[S.w];
    S.key = [...w.lineage.realms.values()].find((r) => r.name.toLowerCase().includes(params.get('realm').toLowerCase()))?.key ?? null;
    S.keyWorld = S.w;
  }
  if (S.fi === null && params.has('at') && S.w !== ARCH) S.fi = Math.min(S.worlds[S.w].h.frames.length - 1, Number(params.get('at')));
  draw();
}

document.addEventListener('click', async (ev) => {
  if (ev.target.closest('[data-rt-close]')) { S.key = null; S.span = null; draw(); return; }
  // A chapter: the map and the tree go to its end, its stretch shaded on the tree.
  const chap = ev.target.closest('[data-chap-from]');
  if (chap) {
    ev.preventDefault();
    const from = Number(chap.dataset.chapFrom), to = Number(chap.dataset.chapTo);
    S.span = { key: S.key, world: S.keyWorld, from, to, label: chap.dataset.chapLabel };
    if (S.w === ARCH) S.ms = S.arch.islands.find((x) => x.source === S.keyWorld).clock.msAt(to);
    else S.fi = frameAt(S.worlds[S.w].h.frames, to);
    const open = [...document.querySelectorAll('.rt-ch')].map((d) => d.open);
    draw();
    document.querySelectorAll('.rt-ch').forEach((d, i) => { d.open = open[i] ?? d.open; });
    return;
  }
  const tab = ev.target.closest('[data-island]');
  if (tab) { S.w = Number(tab.dataset.island); S.key = null; S.fi = null; S.ms = null; await show(); return; }
  const el = ev.target.closest('[data-rt-key]');
  if (!el) return;
  const world = Number(el.closest('[data-world]')?.dataset.world ?? el.dataset.world ?? S.w);
  if (S.key !== el.dataset.rtKey) S.span = null;
  S.key = el.dataset.rtKey;
  S.keyWorld = world;
  // A stem, a fall or a thread also moves the moment there.
  if (el.dataset.rtTick !== undefined) {
    const t = Number(el.dataset.rtTick);
    if (S.w === ARCH) {
      const isl = S.arch.islands.find((x) => x.source === world);
      S.ms = isl.clock.msAt(t);
    } else S.fi = frameAt(S.worlds[S.w].h.frames, t);
  }
  draw();
});
$('rt-scrub').addEventListener('input', (e) => {
  if (S.w === ARCH) S.ms = S.arch.startMs + Number(e.target.value) * HOUR_MS; else S.fi = Number(e.target.value);
  draw();
});
$('rt-now').addEventListener('click', () => { S.fi = null; S.ms = null; draw(); });
show().catch((err) => { $('rt-tree').innerHTML = `<p>Failed: ${esc(err.message)}</p>`; console.error(err); });
