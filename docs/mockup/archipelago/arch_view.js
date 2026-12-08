// MOCK-UP (tasks.md Phase 0, 0.3): the archipelago view. Draws what arch_data.js computes.
// Params: ?at=HOURS (from the start), ?lane=A-B, ?isle=I&region=R, ?sea=N / ?land=N (a strip age), ?power=lines.

import { EventType, FACTION_COUNT, REGION_COUNT } from '../../../src/sim/index.js';
import { renderIslandMap, pickRegionAt } from '../../../src/map/voronoi.js';
import { createTimelapseStateProxy } from '../../../src/ui/timelapse.js';
import { realmColor } from '../../../src/ui/history.js';
import { shortRealmName } from '../../../src/chronicler/long_view.js';
import { getRegionName } from '../../../src/chronicler/names.js';
import { provinceFacts } from '../../../src/ui/overview.js';
import {
  loadArchipelago, frameAtMs, realmKeyAt, realmName, aloneAt, lookMs, seaAges, landAges,
  fmtMs, fmtSpan, HOUR_MS, lastAtOrBefore,
} from './arch_data.js';

const SOURCES = [
  { file: 'worlds/island-a3cd0e20-3488c846.json', label: 'C5' },
  { file: 'worlds/island-d8ccd604-eebfb011.json', label: 'WROOM 3' },
  { file: 'worlds/island-d8cddd3c-20d6de53.json', label: 'WROOM 2' },
];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, w, pl = `${w}s`) => `${n.toLocaleString()} ${n === 1 ? w : pl}`;
const params = new URLSearchParams(location.search);

const S = { arch: null, ms: 0, lane: null, isle: -1, region: -1, story: null, timer: null, sea: [], land: [], win: HOUR_MS, power: 'bands' };

// --- Layout: fixed spots (a triangle for three; a ring for more, in 0.4) ------------------------
const SIZE = 0.445; // of the sea's width
function spots(n) {
  const w = SIZE, h = SIZE * 1.08; // the sea is 1.08 wide for 1 high
  if (n === 3) return [{ x: (1 - w) / 2, y: 0.012 }, { x: 0.012, y: 1 - h - 0.012 }, { x: 1 - w - 0.012, y: 1 - h - 0.012 }];
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: 0.5 + 0.3 * Math.cos(a) - w / 2, y: 0.5 + 0.3 * Math.sin(a) - h / 2 };
  });
}

// --- Names and lookups --------------------------------------------------------------------------
const isle = (i) => S.arch.islands[i];
const isleName = (i) => isle(i).name;
const isleShort = (i) => isle(i).name.replace(/^Isle of /, '');
const dot = (i) => `<span class="ar-dot" style="background:${isle(i).color}"></span>`;
const isleTag = (i) => `${dot(i)}<strong>${esc(isleName(i))}</strong>`;
const place = (i, r) => (r < REGION_COUNT ? getRegionName(isle(i).h.state.getWorldSeed(), r) : 'the open sea');
const tLink = (ms, text = fmtMs(ms)) => `<button type="button" class="lv-link" data-ms="${Math.round(ms)}">${esc(text)}</button>`;
function realmAt(i, ms, slot) {
  const key = realmKeyAt(isle(i), ms, slot);
  return key ? realmName(isle(i), key) : 'no realm';
}
const cellOf = (isl, r) => {
  isl.cellByRegion ??= new Map(isl.mesh.cells.map((c) => [c.regionId, c]));
  return isl.cellByRegion.get(r);
};

/** A lane's state at `ms`: each side's port, ships in the trailing window, raids, silence. */
function laneAt(lane, ms) {
  const from = ms - S.win;
  const side = (s, o) => {
    const ports = lane.ports[s];
    const pi = lastAtOrBefore(ports, ms);
    const port = pi >= 0 ? ports[pi] : null;
    const ships = lane.ships.filter((x) => x.from === s && x.ms > from && x.ms <= ms).length;
    const fx = lane.effects.filter((f) => f.from === s && f.ms > from && f.ms <= ms);
    const landed = fx.filter((f) => f.type === EventType.FOREIGN_EXPEDITION && f.contested);
    return { s, o, port, ships, broke: landed.filter((f) => f.broke).length, landed: landed.length, fx };
  };
  const A = side(lane.a, lane.b), B = side(lane.b, lane.a);
  const silent = A.ships + B.ships === 0;
  const started = lane.ships[0].ms <= ms;
  return { A, B, silent, started };
}

// --- The maps -------------------------------------------------------------------------------------
function buildSea() {
  const sea = $('ar-sea');
  const sp = spots(S.arch.islands.length);
  for (const isl of S.arch.islands) {
    const p = sp[isl.idx];
    const div = document.createElement('div');
    div.className = 'ar-isle';
    div.style.left = `${p.x * 100}%`;
    div.style.top = `${p.y * 100}%`;
    div.style.width = `${SIZE * 100}%`;
    div.style.height = `${SIZE * 1.08 * 100}%`;
    div.innerHTML = `<canvas width="640" height="640" style="border-color:${isl.color}"></canvas>
      <div class="ar-tab" style="border-left-color:${isl.color}">${esc(isl.name)}<small>board ${esc(isl.label)} · ${isl.id}</small></div>
      <div class="ar-alone" hidden></div>`;
    sea.appendChild(div);
    isl.el = div;
    div.querySelector('canvas').addEventListener('click', (ev) => {
      const c = ev.currentTarget.getBoundingClientRect();
      const r = pickRegionAt(isl.mesh, ((ev.clientX - c.left) / c.width) * 1000, ((ev.clientY - c.top) / c.height) * 1000);
      S.isle = r >= 0 ? isl.idx : -1;
      S.region = r;
      drawAll();
    });
  }
}

function drawMaps() {
  for (const isl of S.arch.islands) {
    const fi = frameAtMs(isl, S.ms);
    const frame = isl.h.frames[fi];
    const view = createTimelapseStateProxy(isl.h.state, frame);
    const canvas = isl.el.querySelector('canvas');
    renderIslandMap(canvas.getContext('2d'), isl.mesh, view, {
      width: canvas.width, height: canvas.height, showLabels: false,
      selectedRegionId: S.isle === isl.idx ? S.region : -1,
    });
    const alone = aloneAt(isl, S.ms);
    const box = isl.el.querySelector('.ar-alone');
    box.hidden = !alone;
    if (alone) box.innerHTML = `Unplugged ${esc(fmtMs(alone.fromMs))} to ${esc(fmtMs(alone.toMs))}.<br>Its world ran alone, hearing no one<br>(${fmtSpan(alone.toMs - alone.fromMs)}; caught up when it came back).`;
  }
}

/** Container-relative pixel position of a province on an island. */
function portXY(i, r) {
  const isl = isle(i);
  const cell = cellOf(isl, r);
  const sea = $('ar-sea').getBoundingClientRect();
  const c = isl.el.getBoundingClientRect();
  if (!cell) return { x: c.left - sea.left + c.width / 2, y: c.top - sea.top + c.height / 2 };
  return { x: c.left - sea.left + 3 + (cell.x / 1000) * (c.width - 6), y: c.top - sea.top + 3 + (cell.y / 1000) * (c.height - 6) };
}

function drawLanes() {
  const svg = $('ar-lanes');
  const box = $('ar-sea').getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  const cx = box.width / 2, cy = box.height / 2;
  let out = '';
  let rings = '';
  for (const lane of S.arch.lanes) {
    const st = laneAt(lane, S.ms);
    if (!st.started || !st.A.port || !st.B.port) continue;
    const p = portXY(lane.a, st.A.port.region);
    const q = portXY(lane.b, st.B.port.region);
    // Bow the lane away from the middle of the sea, so it crosses open water.
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const bow = len * 0.18;
    const kx = mx + nx * bow, ky = my + ny * bow;
    const sel = S.lane === lane.id;
    const strand = (sd, off) => {
      const w = sd.ships ? 1.6 + Math.sqrt(sd.ships) * 0.9 : 1.4;
      const ox = nx * off, oy = ny * off;
      const d = `M${p.x + ox},${p.y + oy} Q${kx + ox},${ky + oy} ${q.x + ox},${q.y + oy}`;
      return `<path d="${d}" fill="none" stroke="#0a131c" stroke-width="${w + 3}" stroke-linecap="round" opacity="${st.silent ? 0.35 : 0.8}"/>`
        + `<path d="${d}" fill="none" stroke="${isle(sd.s).color}" stroke-width="${w}" stroke-linecap="round" ${st.silent || !sd.ships ? 'stroke-dasharray="5 7" opacity="0.55"' : ''}/>`;
    };
    const d0 = `M${p.x},${p.y} Q${kx},${ky} ${q.x},${q.y}`;
    if (sel) out += `<path d="${d0}" fill="none" stroke="#f6e2b3" stroke-width="26" stroke-linecap="round" opacity="0.28"/>`;
    out += strand(st.A, -4) + strand(st.B, 4);
    out += `<path class="hit" data-lane="${lane.id}" d="${d0}" fill="none" stroke="transparent" stroke-width="22"/>`;
    // Ports: a ring in the colour of the island that lands there; red when landings broke through.
    for (const [pt, otherIdx] of [[p, lane.b], [q, lane.a]]) {
      rings += `<circle cx="${pt.x}" cy="${pt.y}" r="7" fill="${isle(otherIdx).color}" stroke="#0a131c" stroke-width="2"/>`;
    }
  }
  // Red rings where landings broke through in the window, at the province they hit (ports move on).
  const hit = new Map();
  for (const f of S.arch.effects) if (f.broke && f.ms > S.ms - S.win && f.ms <= S.ms) { const k = `${f.to}:${f.region}`; hit.set(k, (hit.get(k) ?? 0) + 1); }
  for (const [k, n] of hit) {
    const [i, r] = k.split(':').map(Number);
    const pt = portXY(i, r);
    rings += `<circle cx="${pt.x}" cy="${pt.y}" r="${9 + Math.sqrt(n) * 4}" fill="none" stroke="#e0402c" stroke-width="2.5" opacity="0.9"><title>${n} landing${n === 1 ? '' : 's'} broke through here in the last ${fmtSpan(S.win)}</title></circle>`;
  }
  svg.innerHTML = out + rings;
  svg.querySelectorAll('.hit').forEach((el) => {
    el.addEventListener('click', () => { S.lane = el.dataset.lane; S.story = null; drawAll(); });
    el.addEventListener('mousemove', (ev) => showTip(ev, laneTip(el.dataset.lane)));
    el.addEventListener('mouseleave', hideTip);
  });
}

function laneTip(id) {
  const lane = S.arch.lanes.find((l) => l.id === id);
  const st = laneAt(lane, S.ms);
  const line = (sd) => `${dot(sd.s)}${esc(isleShort(sd.s))} → ${esc(isleShort(sd.o))}: ${plural(sd.ships, 'ship')}${sd.landed ? `, ${sd.broke} of ${sd.landed} landings broke through` : ''}`;
  return `<strong>${esc(isleShort(lane.a))} ⇄ ${esc(isleShort(lane.b))}</strong> <span class="mono-meta">last ${fmtSpan(S.win)} to ${esc(fmtMs(S.ms))}</span><br>${line(st.A)}<br>${line(st.B)}${st.silent ? '<br><em>silent</em>' : ''}<br><span class="mono-meta">click for the lane's story</span>`;
}
let tipEl = null;
function showTip(ev, html) {
  tipEl ??= Object.assign(document.createElement('div'), { className: 'ar-tip' });
  if (!tipEl.isConnected) document.body.appendChild(tipEl);
  tipEl.innerHTML = html;
  tipEl.style.left = `${ev.clientX + 14}px`;
  tipEl.style.top = `${ev.clientY + 14}px`;
}
function hideTip() { tipEl?.remove(); }

// --- The bubble on a province --------------------------------------------------------------------
function drawBubble() {
  const b = $('ar-bubble');
  if (S.isle < 0 || S.region < 0) { b.hidden = true; return; }
  const isl = isle(S.isle);
  const r = S.region;
  const fi = frameAtMs(isl, S.ms);
  const p = provinceFacts(isl.h, r, fi);
  const fmtT = (t) => fmtMs(isl.clock.msAt(t));
  const held = p.key ? `held by <strong>${esc(shortRealmName(realmName(isl, p.key)))}</strong> ${p.heldSince === null ? 'since the founding' : `since ${esc(fmtT(p.heldSince))}`}` : 'held by no realm';
  // Is it a port? Who lands here, and how it has gone so far.
  const portLines = [];
  for (const lane of S.arch.lanes) {
    if (lane.a !== S.isle && lane.b !== S.isle) continue;
    const other = lane.a === S.isle ? lane.b : lane.a;
    const ports = lane.ports[S.isle];
    const pi = lastAtOrBefore(ports, S.ms);
    const here = lane.effects.filter((f) => f.from === other && f.to === S.isle && f.region === r && f.ms <= S.ms && f.type === EventType.FOREIGN_EXPEDITION && f.contested);
    const isPort = pi >= 0 && ports[pi].region === r;
    if (isPort || here.length) {
      portLines.push(`${isPort ? `Port for ${dot(other)}${esc(isleShort(other))} now. ` : `Was a port for ${dot(other)}${esc(isleShort(other))}. `}`
        + (here.length ? `${here.length} landing${here.length === 1 ? '' : 's'} here so far, ${here.filter((f) => f.broke).length} broke through.` : 'No landings here yet.'));
    }
  }
  b.innerHTML = `<button type="button" class="ov-x" data-act="close-bubble" aria-label="Close">×</button>
    <p><strong>${esc(place(S.isle, r))}</strong> <span class="mono-meta">on ${esc(isl.name)}</span></p>
    <p>${held}; changed hands ${p.changes} time${p.changes === 1 ? '' : 's'} so far.</p>
    ${portLines.length ? `<hr><p>${portLines.join('</p><p>')}</p>` : ''}
    <div class="ov-actions"><a class="lv-link" href="../../../index.html?world=${encodeURIComponent(isl.file)}&region=${r}">Open in the one-island view</a></div>`;
  b.hidden = false;
  const pt = portXY(S.isle, r);
  const box = $('ar-sea').getBoundingClientRect();
  const right = pt.x < box.width * 0.55;
  b.style.left = right ? `${pt.x + 16}px` : 'auto';
  b.style.right = right ? 'auto' : `${box.width - pt.x + 16}px`;
  b.style.top = `${Math.max(6, Math.min(box.height - b.offsetHeight - 6, pt.y - 24))}px`;
}

// --- The strips -------------------------------------------------------------------------------------
function stripHtml(ages, kind) {
  const { startMs, endMs } = S.arch;
  const span = endMs - startMs;
  const pct = (ms) => (((ms - startMs) / span) * 100).toFixed(3);
  const cells = ages.map((a, i) => {
    const w = ((a.toMs - a.fromMs) / span) * 100;
    let label, bg = '', cls = '';
    if (kind === 'sea') {
      if (a.turmoil) { label = 'contested'; cls = ' is-turmoil'; } else if (a.key === 'calm') { label = 'calm seas'; cls = ' is-calm'; } else { label = isleShort(a.key); bg = `background:${isle(a.key).color};`; }
    } else if (a.turmoil) { label = 'turmoil'; cls = ' is-turmoil'; } else {
      const isl = isle(a.info.isl);
      const realm = isl.h.realms.find((r) => r.key === a.info.key);
      label = shortRealmName(realmName(isl, a.info.key));
      bg = `background:${realmColor(realm)};`;
    }
    const fits = w >= label.length * 0.62 + 1;
    const sel = S.story?.kind === kind && S.story.i === i;
    return `<div class="lv-age${cls}${sel ? ' is-selected' : ''}" data-strip="${kind}" data-i="${i}" tabindex="0" role="button" style="left:${pct(a.fromMs)}%;width:${w.toFixed(3)}%;${bg}" title="${esc(`${label}${kind === 'land' && !a.turmoil ? ` (${isleName(a.info.isl)})` : ''}, ${fmtMs(a.fromMs)} to ${fmtMs(a.toMs)}`)}">${fits ? `<span>${esc(label)}</span>` : ''}</div>`;
  }).join('');
  return `<div class="lv-ribbon"><div class="lv-ages">${cells}<div class="ov-head" style="left:${pct(S.ms)}%"></div></div></div>`;
}

function drawStrips() {
  $('ar-strip-sea').innerHTML = stripHtml(S.sea, 'sea');
  $('ar-strip-land').innerHTML = stripHtml(S.land, 'land')
    + `<div class="lv-axis mono-meta"><span>${esc(fmtMs(S.arch.startMs))}</span><span>${esc(fmtMs((S.arch.startMs + S.arch.endMs) / 2))}</span><span>${esc(fmtMs(S.arch.endMs))} (now)</span></div>`;
}

// --- The side panel -------------------------------------------------------------------------------
function summaryCard() {
  const A = S.arch;
  const first = A.effects.find((f) => f.type === EventType.FOREIGN_FIRST_CONTACT);
  const busiest = [...A.lanes].sort((x, y) => y.ships.length - x.ships.length)[0];
  const lines = [];
  lines.push(`${A.islands.length} islands, every one in reach of the others${first ? ` since ${tLink(first.ms)}` : ''}.`);
  for (const isl of A.islands) for (const w of isl.clock.alone) lines.push(`${isleTag(isl.idx)} was unplugged ${tLink(w.fromMs)} to ${tLink(w.toMs)} and ran alone for ${fmtSpan(w.toMs - w.fromMs)}.`);
  const broke = new Map();
  const tried = new Map();
  for (const f of A.effects) if (f.type === EventType.FOREIGN_EXPEDITION && f.contested) { tried.set(f.from, (tried.get(f.from) ?? 0) + 1); if (f.broke) broke.set(f.from, (broke.get(f.from) ?? 0) + 1); }
  const best = [...tried.keys()].sort((x, y) => (broke.get(y) ?? 0) / tried.get(y) - (broke.get(x) ?? 0) / tried.get(x))[0];
  if (best !== undefined) lines.push(`${isleTag(best)}'s landings broke through most often: ${broke.get(best) ?? 0} of ${tried.get(best)}.`);
  const laneLines = A.lanes.map((l) => {
    const st = laneAt(l, S.ms);
    const sel = S.lane === l.id;
    const tot = l.ships.filter((x) => x.ms <= S.ms).length;
    return `<li>${dot(l.a)}${dot(l.b)}<button type="button" class="lv-link" data-lane="${l.id}">${esc(isleShort(l.a))} ⇄ ${esc(isleShort(l.b))}</button>${sel ? ' <span class="mono-meta">(open)</span>' : ''}
      <span class="mono-meta">${plural(tot, 'ship')} so far · ${st.silent ? 'silent now' : `${st.A.ships + st.B.ships} in the last ${fmtSpan(S.win)}`}</span></li>`;
  }).join('');
  return `<section class="card"><div class="card-header"><h2>The Archipelago</h2><span class="mono-meta">the whole life · busiest lane ${esc(isleShort(busiest.a))} ⇄ ${esc(isleShort(busiest.b))}</span></div>
    <ul class="brief-list">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
    <h4 class="gazette-section-title">Lanes</h4><ul class="ar-lanes-list">${laneLines}</ul></section>`;
}

function islandCards() {
  const cards = S.arch.islands.map((isl) => {
    const fi = frameAtMs(isl, S.ms);
    const tick = isl.h.frames[fi].tick;
    const age = isl.view.ages.find((a) => tick >= a.from && tick <= a.to) ?? isl.view.ages[isl.view.ages.length - 1];
    const prov = Object.entries(isl.h.power[fi]?.prov ?? {}).sort((a, b) => b[1] - a[1]);
    const lead = prov[0];
    const alone = aloneAt(isl, S.ms);
    const out = S.arch.effects.filter((f) => f.from === isl.idx && f.ms > S.ms - S.win && f.ms <= S.ms && f.broke).length;
    const inn = S.arch.effects.filter((f) => f.to === isl.idx && f.ms > S.ms - S.win && f.ms <= S.ms && f.broke).length;
    return `<div class="ar-card${alone ? ' is-alone' : ''}" style="border-left-color:${isl.color}">
      <h3><span>${esc(isl.name)}</span><small>board ${esc(isl.label)}</small></h3>
      <p><em>${esc(age?.title ?? '')}</em></p>
      <p>${lead ? `<strong>${esc(shortRealmName(realmName(isl, lead[0])))}</strong> leads with ${lead[1]} of 48 provinces` : 'no realm'} · ${prov.length} realms</p>
      <p class="mono-meta">${alone ? 'unplugged: running alone, no ships' : `last ${fmtSpan(S.win)}: ${out} landing${out === 1 ? '' : 's'} broke through abroad, ${inn} here`}</p>
      <p><a class="lv-link" href="../../../index.html?world=${encodeURIComponent(isl.file)}">Open this island</a></p></div>`;
  }).join('');
  return `<section class="card"><div class="card-header"><h2>The Islands</h2><span class="mono-meta">at ${esc(fmtMs(S.ms))}</span></div><div class="ar-cards">${cards}</div></section>`;
}

/** The lane's story: what crossed it over time, the biggest moments, and the ports now. */
function laneStory() {
  const lane = S.arch.lanes.find((l) => l.id === S.lane);
  if (!lane) return '';
  const { a, b } = lane;
  const st = laneAt(lane, S.ms);
  const portLine = (sd) => {
    if (!sd.port) return `${isleTag(sd.s)}: no port yet`;
    const fi = frameAtMs(isle(sd.s), S.ms);
    const owner = isle(sd.s).h.frames[fi].owners[sd.port.region];
    const holder = owner < FACTION_COUNT ? shortRealmName(realmAt(sd.s, S.ms, owner)) : 'no realm';
    return `${dot(sd.s)}${esc(isleShort(sd.s))}'s port: <strong>${esc(place(sd.s, sd.port.region))}</strong>, held by ${esc(holder)}`;
  };
  const tot = (s, o) => {
    const ships = lane.ships.filter((x) => x.from === s && x.ms <= S.ms);
    const fx = lane.effects.filter((f) => f.from === s && f.ms <= S.ms);
    const land = fx.filter((f) => f.type === EventType.FOREIGN_EXPEDITION && f.contested);
    const tech = fx.filter((f) => f.type === EventType.TECH_REVERSE_ENGINEERED).reduce((n, f) => n + f.magA, 0);
    const sch = fx.filter((f) => f.type === EventType.RELIGIOUS_SCHISM).length;
    const pl = fx.filter((f) => f.type === EventType.PLAGUE_OUTBREAK).length;
    const k = (kind) => ships.filter((x) => x.kind === kind).length;
    return `<p class="ar-tot">${dot(s)}<strong>${esc(isleShort(s))} → ${esc(isleShort(o))}</strong>: ${plural(k('fleet'), 'trade fleet')}, ${plural(k('expedition'), 'expedition')}, ${plural(k('plague'), 'plague ship')}. `
      + `Landings: <strong>${land.filter((f) => f.broke).length} of ${land.length} broke through</strong>; ${plural(sch, 'faith', 'faiths')} split, ${plural(pl, 'plague')}, tech +${tech} copied from it.</p>`;
  };

  // The chart: landings per look, one direction above the line, the other below; silences shaded.
  const { startMs, endMs } = S.arch;
  const step = lookMs(S.arch);
  const W = 600, H = 150, mid = 75;
  const xOf = (ms) => ((ms - startMs) / (endMs - startMs)) * W;
  const bins = [];
  for (let t = startMs; t < endMs; t += step) {
    const fx = lane.effects.filter((f) => f.ms >= t && f.ms < t + step);
    const c = (s) => {
      const l = fx.filter((f) => f.from === s && f.type === EventType.FOREIGN_EXPEDITION && f.contested);
      return { broke: l.filter((f) => f.broke).length, held: l.filter((f) => !f.broke).length, sch: fx.filter((f) => f.from === s && f.type === EventType.RELIGIOUS_SCHISM).length };
    };
    bins.push({ t, A: c(a), B: c(b) });
  }
  const maxN = Math.max(1, ...bins.map((x) => Math.max(x.A.broke + x.A.held, x.B.broke + x.B.held)));
  const k = (mid - 8) / maxN;
  let svg = '';
  for (const s of lane.silences) svg += `<rect x="${xOf(s.fromMs)}" y="0" width="${Math.max(1, xOf(s.toMs) - xOf(s.fromMs))}" height="${H}" fill="#9a8d76" opacity="0.22"/>`;
  for (const bin of bins) {
    const x = xOf(bin.t) + 1, w = Math.max(1, xOf(bin.t + step) - xOf(bin.t) - 2);
    svg += `<rect x="${x}" y="${mid - (bin.A.broke + bin.A.held) * k}" width="${w}" height="${bin.A.held * k}" fill="${isle(a).color}" opacity="0.35"/>`;
    svg += `<rect x="${x}" y="${mid - bin.A.broke * k}" width="${w}" height="${bin.A.broke * k}" fill="${isle(a).color}"/>`;
    svg += `<rect x="${x}" y="${mid}" width="${w}" height="${bin.B.broke * k}" fill="${isle(b).color}"/>`;
    svg += `<rect x="${x}" y="${mid + bin.B.broke * k}" width="${w}" height="${bin.B.held * k}" fill="${isle(b).color}" opacity="0.35"/>`;
    if (bin.A.sch) svg += `<circle cx="${x + w / 2}" cy="6" r="${1.5 + Math.sqrt(bin.A.sch)}" fill="#6b4c9a"/>`;
    if (bin.B.sch) svg += `<circle cx="${x + w / 2}" cy="${H - 6}" r="${1.5 + Math.sqrt(bin.B.sch)}" fill="#6b4c9a"/>`;
  }
  svg += `<line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="#4c3b29" stroke-width="1"/>`;
  svg += `<line x1="${xOf(S.ms)}" x2="${xOf(S.ms)}" y1="0" y2="${H}" stroke="#231b13" stroke-width="2"/>`;
  svg += `<text x="4" y="18" font-size="11" font-family="monospace" fill="#5e4f3e">${esc(isleShort(a))} lands on ${esc(isleShort(b))}</text>`;
  svg += `<text x="4" y="${H - 12}" font-size="11" font-family="monospace" fill="#5e4f3e">${esc(isleShort(b))} lands on ${esc(isleShort(a))}</text>`;

  // The biggest moments: firsts, storms, reunions, silences, the fiercest stretch of raids each way.
  const moments = [];
  for (const f of lane.effects) {
    if (f.type === EventType.FOREIGN_FIRST_CONTACT) moments.push({ ms: f.ms, text: `First contact: sails from ${isleShort(f.from)} reach ${shortRealmName(realmAt(f.to, f.ms, f.e.actorA))} at ${place(f.to, f.region)}.` });
    if (f.type === EventType.SEA_LANE_STORM) moments.push({ ms: f.ms, text: `Storms close the lane on ${isleShort(f.to)}'s side.` });
    if (f.type === EventType.REUNION) moments.push({ ms: f.ms, text: `${isleShort(f.to)} sees ${isleShort(f.from)}'s sails again at ${place(f.to, f.region)}.` });
  }
  for (const s of lane.silences) moments.push({ ms: s.fromMs, text: `The lane falls silent for ${fmtSpan(s.toMs - s.fromMs)} (to ${fmtMs(s.toMs)}).` });
  for (const [s, o, key] of [[a, b, 'A'], [b, a, 'B']]) {
    const top = [...bins].sort((x, y) => y[key].broke - x[key].broke)[0];
    if (top && top[key].broke > 0) {
      const where = lane.effects.filter((f) => f.from === s && f.broke && f.ms >= top.t && f.ms < top.t + step);
      const places = [...new Set(where.map((f) => place(o, f.region)))];
      moments.push({ ms: top.t + step, text: `${isleShort(s)}'s fiercest raids: ${top[key].broke} of ${top[key].broke + top[key].held} landings broke through at ${places.slice(0, 2).join(' and ')}${places.length > 2 ? ' and beyond' : ''} (${fmtMs(top.t)} to ${fmtMs(top.t + step)}).` });
    }
  }
  moments.sort((x, y) => x.ms - y.ms);
  const ml = moments.map((m) => `<li>${tLink(m.ms)} ${esc(m.text)}</li>`).join('');

  return `<section class="card"><div class="card-header"><h2>${esc(isleShort(a))} ⇄ ${esc(isleShort(b))}</h2><button type="button" class="lv-link" data-act="close-lane">close</button></div>
    <p class="ar-tot">${portLine(st.A)}<br>${portLine(st.B)}</p>
    ${tot(a, b)}${tot(b, a)}
    <div class="ar-legend"><span><i style="background:#4c3b29"></i>broke through</span><span><i style="background:#4c3b29;opacity:.35"></i>thrown back</span><span><i style="background:#6b4c9a;border-radius:50%"></i>faith split</span><span><i style="background:#9a8d76;opacity:.4"></i>silent</span></div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="none" style="display:block;background:#f6efdd;border:1px solid #b9a480">${svg}</svg>
    <h4 class="gazette-section-title">The biggest moments</h4><ul class="ar-moments">${ml}</ul></section>`;
}

/** A stretch of a strip, clicked. */
function stripStory() {
  if (!S.story) return '';
  const a = (S.story.kind === 'sea' ? S.sea : S.land)[S.story.i];
  if (!a) return '';
  const when = `${fmtMs(a.fromMs)} to ${fmtMs(a.toMs)}`;
  let title, body;
  if (S.story.kind === 'sea') {
    const fx = S.arch.effects.filter((f) => f.ms >= a.fromMs && f.ms < a.toMs && f.type === EventType.FOREIGN_EXPEDITION && f.contested);
    title = a.turmoil ? 'A contested sea' : a.key === 'calm' ? 'Calm seas' : `${isleName(a.key)} holds the sea`;
    body = S.arch.islands.map((isl) => {
      const mine = fx.filter((f) => f.from === isl.idx);
      return `<li>${isleTag(isl.idx)}: ${mine.filter((f) => f.broke).length} of ${mine.length} landings broke through</li>`;
    }).join('');
  } else {
    const isl = isle(a.info?.isl ?? 0);
    title = a.turmoil ? 'No one realm leads the archipelago' : `${realmName(isl, a.info.key)} is the largest realm anywhere`;
    body = a.turmoil ? '<li>The lead changed hands between looks.</li>' : `<li>On ${isleTag(isl.idx)}, ${a.info.n} of 48 provinces at the end of the stretch.</li>`;
  }
  return `<section class="card"><div class="card-header"><h2>${esc(title)}</h2><button type="button" class="lv-link" data-act="close-story">close</button></div>
    <div class="mono-meta">${esc(when)}</div><ul class="brief-list">${body}</ul></section>`;
}

function recordsCard() {
  const A = S.arch;
  const recs = [];
  const first = A.effects.find((f) => f.type === EventType.FOREIGN_FIRST_CONTACT);
  if (first) recs.push(['First contact', first.ms, `${isleShort(first.from)}'s sails reach ${isleShort(first.to)}`]);
  // Most raided coast.
  const coast = new Map();
  for (const f of A.effects) if (f.broke) { const k = `${f.to}:${f.region}`; const c = coast.get(k) ?? { n: 0, by: new Map(), last: 0, to: f.to, region: f.region }; c.n++; c.by.set(f.from, (c.by.get(f.from) ?? 0) + 1); c.last = f.ms; coast.set(k, c); }
  const mc = [...coast.values()].sort((x, y) => y.n - x.n)[0];
  if (mc) recs.push(['Most raided coast', mc.last, `${place(mc.to, mc.region)} on ${isleShort(mc.to)}, broken into ${mc.n} times`]);
  // Longest silence.
  let ls = null;
  for (const l of A.lanes) for (const s of l.silences) if (!ls || s.toMs - s.fromMs > ls.s.toMs - ls.s.fromMs) ls = { l, s };
  if (ls) recs.push(['Longest silence', ls.s.toMs, `${isleShort(ls.l.a)} ⇄ ${isleShort(ls.l.b)}, ${fmtSpan(ls.s.toMs - ls.s.fromMs)}`]);
  // Most craft copied, most faiths split.
  const per = (type, val) => { const m = new Map(); for (const f of A.effects) if (f.type === type) m.set(f.to, (m.get(f.to) ?? 0) + val(f)); return [...m.entries()].sort((x, y) => y[1] - x[1])[0]; };
  const tech = per(EventType.TECH_REVERSE_ENGINEERED, (f) => f.magA);
  if (tech) recs.push(['Most craft copied', null, `${isleShort(tech[0])}'s realms, tech +${tech[1]} from abroad`]);
  const sch = per(EventType.RELIGIOUS_SCHISM, () => 1);
  if (sch) recs.push(['Most faiths split', null, `${isleShort(sch[0])}, ${sch[1]} times by foreign ideas`]);
  // Strongest landing that broke through.
  const strong = A.effects.filter((f) => f.broke).sort((x, y) => y.magA - x.magA)[0];
  if (strong) recs.push(['Strongest landing', strong.ms, `${isleShort(strong.from)} on ${place(strong.to, strong.region)}, strength ${strong.magA} against ${strong.magB}`]);
  // The realm that faced the sea longest: held a port, hour by hour.
  const faced = new Map();
  for (const l of A.lanes) for (const s of [l.a, l.b]) {
    const isl = isle(s), ports = l.ports[s];
    for (let fi = 0; fi < isl.h.frames.length; fi++) {
      const pi = lastAtOrBefore(ports, isl.frameMs[fi]);
      if (pi < 0) continue;
      const fr = isl.h.frames[fi];
      const o = fr.owners[ports[pi].region];
      if (o >= FACTION_COUNT) continue;
      const k = `${s}|${o}:${fr.nameSeeds[o] >>> 0}`;
      faced.set(k, (faced.get(k) ?? 0) + 1);
    }
  }
  const fl = [...faced.entries()].sort((x, y) => y[1] - x[1])[0];
  if (fl) { const [s, key] = fl[0].split('|'); recs.push(['Faced the sea longest', null, `${shortRealmName(realmName(isle(+s), key))} on ${isleShort(+s)}, held a port for ${fl[1]} h`]); }
  const li = recs.map(([label, ms, text]) => `<li><span class="lv-rec-label">${esc(label)}</span>${ms !== null ? tLink(ms, text) : esc(text)}</li>`).join('');
  return `<section class="card"><div class="card-header"><h2>Records of the Sea</h2><span class="mono-meta">the whole life</span></div><ul class="lv-records">${li}</ul></section>`;
}

function drawSide() {
  $('ar-side').innerHTML = stripStory() + laneStory() + summaryCard() + islandCards() + recordsCard();
}

// --- Who holds the archipelago: every realm on every island, on one axis ------------------------------
function drawPower() {
  document.querySelectorAll('[data-power]').forEach((b) => b.classList.toggle('active', b.dataset.power === S.power));
  if (S.power === 'lines') { drawLeaders(); return; }
  const A = S.arch;
  const W = 1400, H = 190, padL = 84, padB = 16;
  const { startMs, endMs } = A;
  const xOf = (ms) => padL + ((ms - startMs) / (endMs - startMs)) * (W - padL - 4);
  const total = 48 * A.islands.length;
  const yOf = (n) => (H - padB) - (n / total) * (H - padB - 4);
  const times = [];
  for (let t = startMs; t <= endMs; t += HOUR_MS) times.push(t);
  if (times[times.length - 1] < endMs) times.push(endMs);
  let svg = '';
  let base = new Array(times.length).fill(0);
  for (const isl of A.islands) {
    const order = [...isl.h.realms].sort((x, y) => y.peak - x.peak);
    const bandStart = base.slice();
    for (const realm of order) {
      const vals = times.map((t) => isl.h.power[frameAtMs(isl, t)]?.prov?.[realm.key] ?? 0);
      if (!vals.some((v) => v)) continue;
      const top = base.map((b0, i) => b0 + vals[i]);
      const pts = times.map((t, i) => `${xOf(t).toFixed(1)},${yOf(top[i]).toFixed(1)}`).join(' ');
      const back = times.map((t, i) => `${xOf(t).toFixed(1)},${yOf(base[i]).toFixed(1)}`).reverse().join(' ');
      svg += `<polygon points="${pts} ${back}" fill="${realmColor(realm)}" stroke="none"><title>${esc(realmName(isl, realm.key))} (${esc(isl.name)}), peak ${realm.peak}</title></polygon>`;
      base = top;
    }
    // Island band: a rule along its top and its name at the left.
    const mi = Math.floor(times.length / 2);
    const mid = (bandStart[mi] + base[mi]) / 2;
    svg += `<polyline points="${times.map((t, i) => `${xOf(t).toFixed(1)},${yOf(base[i]).toFixed(1)}`).join(' ')}" fill="none" stroke="#f6efdd" stroke-width="2"/>`;
    svg += `<rect x="2" y="${yOf(base[mi])}" width="6" height="${yOf(bandStart[mi]) - yOf(base[mi])}" fill="${isl.color}"/>`;
    svg += `<text x="12" y="${yOf(mid) + 4}" font-size="12" font-family="Georgia, serif" fill="#231b13">${esc(isleShort(isl.idx))}</text>`;
  }
  svg += `<line x1="${xOf(S.ms)}" x2="${xOf(S.ms)}" y1="0" y2="${H - padB}" stroke="#231b13" stroke-width="2"/>`;
  const days = [];
  for (let t = startMs; t <= endMs; t += 24 * HOUR_MS) days.push(t);
  svg += days.map((t) => `<text x="${xOf(t)}" y="${H - 4}" font-size="10" font-family="monospace" fill="#5e4f3e">${esc(fmtMs(t))}</text>`).join('');
  $('ar-power').innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${svg}</svg>`;
  $('ar-power-meta').textContent = `every realm on every island, ${total} provinces in all · line: ${fmtMs(S.ms)} · hover a band for its realm`;
}

// --- The other way to compare: each island's largest realm, as a share of its 48 provinces -----------
function drawLeaders() {
  const A = S.arch;
  const W = 1400, H = 190, padL = 84, padB = 16, padT = 8;
  const { startMs, endMs } = A;
  const xOf = (ms) => padL + ((ms - startMs) / (endMs - startMs)) * (W - padL - 110);
  const yOf = (n) => (H - padB) - (n / 48) * (H - padB - padT);
  const times = [];
  for (let t = startMs; t <= endMs; t += HOUR_MS) times.push(t);
  if (times[times.length - 1] < endMs) times.push(endMs);
  let svg = '';
  // Grid: a quarter, half, three quarters and the whole island.
  for (const n of [12, 24, 36, 48]) {
    svg += `<line x1="${padL}" x2="${xOf(endMs)}" y1="${yOf(n)}" y2="${yOf(n)}" stroke="#b9a480" stroke-width="1" ${n === 24 ? '' : 'stroke-dasharray="3 5"'} opacity="${n === 24 ? 0.9 : 0.6}"/>`;
    svg += `<text x="${padL - 6}" y="${yOf(n) + 4}" font-size="10" font-family="monospace" fill="#5e4f3e" text-anchor="end">${n === 48 ? 'all 48' : n === 24 ? 'half' : n}</text>`;
  }
  const ends = [];
  for (const isl of A.islands) {
    // The leader each hour; the line is cut into runs of one leader, each with its own hover title.
    let prev = null;
    const pts = times.map((t) => {
      const fi = frameAtMs(isl, t);
      const prov = isl.h.power[fi]?.prov ?? {};
      let key = null, n = 0;
      for (const [k, v] of Object.entries(prov)) if (v > n) { key = k; n = v; }
      if (prev && prov[prev] === n) key = prev; // a tie keeps the realm already leading
      prev = key;
      return { t, key, n };
    });
    const runs = [];
    for (const p of pts) {
      const last = runs[runs.length - 1];
      if (last && last.key === p.key) last.pts.push(p); else runs.push({ key: p.key, pts: last ? [last.pts[last.pts.length - 1], p] : [p] });
    }
    for (const r of runs) {
      const line = r.pts.map((p) => `${xOf(p.t).toFixed(1)},${yOf(p.n).toFixed(1)}`).join(' ');
      const peak = Math.max(...r.pts.map((p) => p.n));
      const who = r.key ? shortRealmName(realmName(isl, r.key)) : 'no realm';
      svg += `<polyline points="${line}" fill="none" stroke="${isl.color}" stroke-width="2.6" stroke-linejoin="round"><title>${esc(who)} leads ${esc(isl.name)}, ${esc(fmtMs(r.pts[0].t))} to ${esc(fmtMs(r.pts[r.pts.length - 1].t))}, up to ${peak} of 48</title></polyline>`;
      svg += `<polyline points="${line}" fill="none" stroke="transparent" stroke-width="12"><title>${esc(who)} leads ${esc(isl.name)}, ${esc(fmtMs(r.pts[0].t))} to ${esc(fmtMs(r.pts[r.pts.length - 1].t))}, up to ${peak} of 48</title></polyline>`;
      // A new leader: a small dot where the lead changed hands.
      if (r !== runs[0]) svg += `<circle cx="${xOf(r.pts[1]?.t ?? r.pts[0].t)}" cy="${yOf((r.pts[1] ?? r.pts[0]).n)}" r="2.6" fill="#faf4e6" stroke="${isl.color}" stroke-width="1.6"/>`;
    }
    const now = pts[frameIdxAtTimes(times, S.ms)];
    ends.push({ isl, now });
  }
  // At the moment line: each island's leader, named at the right edge.
  ends.sort((a, b) => b.now.n - a.now.n);
  let lastY = -99;
  for (const { isl, now } of ends) {
    let y = yOf(now.n) + 4;
    if (y - lastY < 13) y = lastY + 13;
    lastY = y;
    svg += `<circle cx="${xOf(S.ms)}" cy="${yOf(now.n)}" r="4" fill="${isl.color}" stroke="#231b13" stroke-width="1"/>`;
    svg += `<text x="${xOf(endMs) + 8}" y="${y}" font-size="11" font-family="Georgia, serif" fill="#231b13">${esc(now.key ? shortRealmName(realmName(isl, now.key)) : '-')} ${now.n}</text>`;
    svg += `<rect x="${xOf(endMs) + 2}" y="${y - 9}" width="4" height="10" fill="${isl.color}"/>`;
  }
  svg += `<line x1="${xOf(S.ms)}" x2="${xOf(S.ms)}" y1="0" y2="${H - padB}" stroke="#231b13" stroke-width="2"/>`;
  for (let t = startMs; t <= endMs; t += 24 * HOUR_MS) svg += `<text x="${xOf(t)}" y="${H - 4}" font-size="10" font-family="monospace" fill="#5e4f3e">${esc(fmtMs(t))}</text>`;
  const key = A.islands.map((isl) => `<span><i style="background:${isl.color}"></i>${esc(isl.name)}</span>`).join('');
  $('ar-power').innerHTML = `<div class="ar-legend">${key}<span>dot: a new realm takes the lead</span></div><svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${svg}</svg>`;
  $('ar-power-meta').textContent = `each island's largest realm, provinces of its 48 · names at the right: at ${fmtMs(S.ms)} · hover a line for its realm`;
}
const frameIdxAtTimes = (times, ms) => Math.max(0, lastAtOrBefore(times.map((t) => ({ ms: t })), ms));

// --- Time -------------------------------------------------------------------------------------------
function setMs(ms) {
  S.ms = Math.max(S.arch.startMs, Math.min(S.arch.endMs, ms));
  drawAll();
}

function drawAll() {
  const A = S.arch;
  const scrub = $('ar-scrub');
  scrub.max = String(Math.ceil((A.endMs - A.startMs) / HOUR_MS));
  scrub.value = String(Math.round((S.ms - A.startMs) / HOUR_MS));
  const isNow = S.ms >= A.endMs - HOUR_MS / 2;
  $('ar-when').textContent = `${fmtMs(S.ms)}${isNow ? ' (now)' : ''}`;
  const sea = S.sea.find((a) => S.ms >= a.fromMs && S.ms <= a.toMs);
  const seaBadge = $('ar-seabadge');
  seaBadge.hidden = !sea;
  if (sea) seaBadge.textContent = sea.turmoil ? 'A contested sea' : sea.key === 'calm' ? 'Calm seas' : `The sea: ${isleName(sea.key)}`;
  drawMaps();
  drawLanes();
  drawBubble();
  drawStrips();
  drawSide();
  drawPower();
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-ms],[data-lane],[data-act],[data-strip],[data-power]');
  if (!el || !S.arch) return;
  if (el.dataset.power) { S.power = el.dataset.power; drawPower(); return; }
  if (el.dataset.ms) { setMs(Number(el.dataset.ms)); return; }
  if (el.dataset.lane && !el.classList.contains('hit')) { S.lane = S.lane === el.dataset.lane ? null : el.dataset.lane; S.story = null; drawAll(); return; }
  if (el.dataset.strip) {
    const i = Number(el.dataset.i);
    const ages = el.dataset.strip === 'sea' ? S.sea : S.land;
    S.story = { kind: el.dataset.strip, i };
    S.lane = null;
    setMs(Math.min(ages[i].toMs, S.arch.endMs));
    return;
  }
  const act = el.dataset.act;
  if (act === 'close-bubble') { S.region = -1; S.isle = -1; }
  if (act === 'close-lane') S.lane = null;
  if (act === 'close-story') S.story = null;
  drawAll();
});

$('ar-scrub').addEventListener('input', (ev) => setMs(S.arch.startMs + Number(ev.target.value) * HOUR_MS));
$('ar-now').addEventListener('click', () => { stop(); setMs(S.arch.endMs); });
function stop() { if (S.timer) clearInterval(S.timer); S.timer = null; $('ar-play').textContent = 'Play from the start'; }
$('ar-play').addEventListener('click', () => {
  if (S.timer) { stop(); return; }
  if (S.ms >= S.arch.endMs - HOUR_MS) S.ms = S.arch.startMs;
  $('ar-play').textContent = 'Pause';
  S.timer = setInterval(() => { if (S.ms >= S.arch.endMs) { stop(); return; } setMs(S.ms + HOUR_MS); }, 220);
});
window.addEventListener('resize', () => { if (S.arch) drawAll(); });

// --- Start ----------------------------------------------------------------------------------------
(async () => {
  try {
    const t0 = performance.now();
    S.arch = await loadArchipelago(SOURCES, { onProgress: (m) => { $('ar-status').textContent = m; } });
    S.win = lookMs(S.arch);
    $('ar-window').textContent = fmtSpan(S.win);
    S.sea = seaAges(S.arch);
    S.land = landAges(S.arch);
    $('ar-one').href = `../../../index.html?world=${encodeURIComponent(S.arch.islands[0].file)}`;
    buildSea();
    $('ar-status').hidden = true;
    if (params.has('lane')) S.lane = params.get('lane');
    if (params.has('isle')) { S.isle = Number(params.get('isle')); S.region = Number(params.get('region') ?? -1); }
    if (params.has('sea')) S.story = { kind: 'sea', i: Number(params.get('sea')) };
    if (params.has('land')) S.story = { kind: 'land', i: Number(params.get('land')) };
    if (params.get('power') === 'lines') S.power = 'lines';
    S.ms = params.has('at') ? S.arch.startMs + Number(params.get('at')) * HOUR_MS : S.arch.endMs;
    setMs(S.ms);
    console.log(`archipelago built in ${Math.round(performance.now() - t0)} ms`);
  } catch (err) {
    $('ar-status').textContent = `Failed: ${err.message}`;
    console.error(err);
  }
})();
