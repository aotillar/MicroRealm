// Tiny Civilizations — the archipelago view (tasks.md Phase 0, 0.3 approved, 0.4): every island's map at
// one moment, at fixed spots, with the sea lanes between their ports; two strips (who held the sea,
// the largest realm anywhere) over one clock; a side panel with the lanes, the islands, records of
// the sea and a lane's story; each island's largest realm as a chart below. The numbers come from
// src/chronicler/sea_lanes.js; this file only draws. The one-island view is the overview (overview.js).
// Under the maps, the tree of realms (0.6): one tree per island on the shared clock and one thickness
// scale; a realm clicked there opens its card (with its saga) at the top of the side panel.

import { EventType, FACTION_COUNT } from '../sim/constants.js';
import { buildIslandMesh, renderIslandMap, pickRegionAt } from '../map/voronoi.js';
import { createTimelapseStateProxy } from './timelapse.js';
import { realmColor } from './history.js';
import { provinceFacts } from './overview.js';
import { shortRealmName } from '../chronicler/long_view.js';
import {
  frameAtMs, realmKeyAt, realmName, placeName, aloneAt, laneAt, landingsAt, portsAt, seaAges, landAges,
  leaderSeries, seaSummary, seaRecords, laneStory, lastAtOrBefore, fmtMs, fmtSpan, HOUR_MS,
} from '../chronicler/sea_lanes.js';
import { buildAllSagas } from '../chronicler/saga.js';
import { layoutRealmTree, renderRealmTreeSvg, renderRealmTreeKey, moveTreeMark } from './realm_tree.js';
import { renderSagaHtml, trackSagaFolds } from './saga_view.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, w, pl = `${w}s`) => `${n.toLocaleString()} ${n === 1 ? w : pl}`;

// Fixed spots, as fractions of the sea (1.08 wide for 1 high): a triangle for three, a ring for more.
const SIZE = 0.445;
export function islandSpots(n) {
  const w = SIZE, h = SIZE * 1.08;
  if (n === 1) return [{ x: (1 - w) / 2, y: (1 - h) / 2 }];
  if (n === 2) return [{ x: 0.012, y: (1 - h) / 2 }, { x: 1 - w - 0.012, y: (1 - h) / 2 }];
  if (n === 3) return [{ x: (1 - w) / 2, y: 0.012 }, { x: 0.012, y: 1 - h - 0.012 }, { x: 1 - w - 0.012, y: 1 - h - 0.012 }];
  const s = Math.min(w, 1.6 / n);
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: 0.5 + (0.5 - s / 2) * Math.cos(a) - s / 2, y: 0.5 + (0.5 - s * 0.54) * Math.sin(a) - (s * 1.08) / 2, size: s };
  });
}

/** The leader chart's y axis: a top a step over the largest value (at most 48), in steps of 2, 4, 6 or 12 provinces. */
export function leaderAxis(maxN) {
  const step = maxN <= 10 ? 2 : maxN <= 20 ? 4 : maxN <= 36 ? 6 : 12;
  return { top: Math.min(48, (Math.floor(maxN / step) + 1) * step), step }; // a step of headroom
}

/**
 * @param {object} o
 * @param {(idx:number, ms:number, region:number, realmKey:string|null) => void} o.onOpenIsland  read one
 *   island at this moment (a province's bubble or a realm open)
 * @param {(ms:number) => void} [o.onMoment]  the moment changed
 */
export function createArchipelagoView({ onOpenIsland = () => {}, onMoment = () => {} } = {}) {
  const $ = (id) => document.getElementById(id);
  const S = {
    arch: null, ms: 0, lane: null, isle: -1, region: -1, story: null, timer: null, sea: [], land: [], leaders: null, summary: null, records: [],
    // The tree of realms (0.6): the open realm { isle, key }, a chapter shown on the tree, the saga's folds.
    realm: null, span: null, treeSig: null, gen: 0, saga: { key: null, open: null, lineOpen: false },
  };

  const isle = (i) => S.arch.islands[i];
  const shortName = (i) => isle(i).name.replace(/^Isle of /, '');
  const dot = (i) => `<span class="ar-dot" style="background:${isle(i).color}"></span>`;
  const isleTag = (i) => `${dot(i)}<strong>${esc(isle(i).name)}</strong>`;
  const tLink = (ms, text = fmtMs(ms)) => `<button type="button" class="lv-link" data-ar-ms="${Math.round(ms)}">${esc(text)}</button>`;
  const boardLine = (isl) => `board ${isl.label ? `${esc(isl.label)} · ` : ''}${isl.id}`;
  const cellOf = (isl, r) => {
    isl.cellByRegion ??= new Map(isl.mesh.cells.map((c) => [c.regionId, c]));
    return isl.cellByRegion.get(r);
  };
  const win = () => S.arch.lookMs;

  // --- The maps --------------------------------------------------------------------------------
  function buildSea() {
    const sea = $('ar-sea');
    sea.querySelectorAll('.ar-isle').forEach((el) => el.remove());
    const spots = islandSpots(S.arch.islands.length);
    for (const isl of S.arch.islands) {
      const p = spots[isl.idx];
      const size = p.size ?? SIZE;
      const div = document.createElement('div');
      div.className = 'ar-isle';
      Object.assign(div.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${size * 100}%`, height: `${size * 1.08 * 100}%` });
      div.innerHTML = `<canvas width="640" height="640" aria-label="${esc(isl.name)}"></canvas>
        <div class="ar-tab" style="border-left-color:${isl.color}">${esc(isl.name)}<small>${boardLine(isl)}</small></div>
        <div class="ar-alone" hidden></div>`;
      sea.insertBefore(div, $('ar-lanes'));
      isl.el = div;
      isl.mesh = buildIslandMesh(isl.h.state);
      div.querySelector('canvas').addEventListener('click', (ev) => {
        const c = ev.currentTarget.getBoundingClientRect();
        const r = pickRegionAt(isl.mesh, ((ev.clientX - c.left) / c.width) * 1000, ((ev.clientY - c.top) / c.height) * 1000);
        const same = S.isle === isl.idx && S.region === r;
        S.isle = r >= 0 && !same ? isl.idx : -1;
        S.region = r >= 0 && !same ? r : -1;
        drawMaps();
        drawBubble();
      });
    }
  }

  function drawMaps() {
    for (const isl of S.arch.islands) {
      const frame = isl.h.frames[frameAtMs(isl, S.ms)];
      const canvas = isl.el.querySelector('canvas');
      renderIslandMap(canvas.getContext('2d'), isl.mesh, createTimelapseStateProxy(isl.h.state, frame), {
        width: canvas.width, height: canvas.height, showLabels: false, selectedRegionId: S.isle === isl.idx ? S.region : -1, noOcean: true,
      });
      const alone = aloneAt(isl, S.ms);
      const box = isl.el.querySelector('.ar-alone');
      box.hidden = !alone;
      if (alone) box.innerHTML = `Unplugged ${esc(fmtMs(alone.fromMs))} to ${esc(fmtMs(alone.toMs))}.<br>Its world ran alone, hearing no one<br>(${fmtSpan(alone.toMs - alone.fromMs)}; caught up when it came back).`;
    }
  }

  /** A province's position in the sea, in pixels. */
  function provinceXY(i, r) {
    const isl = isle(i);
    const cell = cellOf(isl, r);
    const sea = $('ar-sea').getBoundingClientRect();
    const c = isl.el.getBoundingClientRect();
    if (!cell) return { x: c.left - sea.left + c.width / 2, y: c.top - sea.top + c.height / 2 };
    return { x: c.left - sea.left + (cell.x / 1000) * c.width, y: c.top - sea.top + (cell.y / 1000) * c.height };
  }

  function drawLanes() {
    const svg = $('ar-lanes');
    const box = $('ar-sea').getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    const cx = box.width / 2, cy = box.height / 2;
    let out = '', marks = '';
    for (const lane of S.arch.lanes) {
      const st = laneAt(lane, S.ms, win());
      if (!st.started || !st.A.port || !st.B.port) continue;
      const p = provinceXY(lane.a, st.A.port.region);
      const q = provinceXY(lane.b, st.B.port.region);
      // Bow the lane away from the middle of the sea, so it crosses open water.
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
      let nx = -dy / len, ny = dx / len;
      if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
      const kx = mx + nx * len * 0.18, ky = my + ny * len * 0.18;
      const strand = (sd, off) => {
        const w = sd.ships ? 1.6 + Math.sqrt(sd.ships) * 0.9 : 1.4;
        const ox = nx * off, oy = ny * off;
        const d = `M${p.x + ox},${p.y + oy} Q${kx + ox},${ky + oy} ${q.x + ox},${q.y + oy}`;
        return `<path d="${d}" fill="none" stroke="#0a131c" stroke-width="${w + 3}" stroke-linecap="round" opacity="${st.silent ? 0.35 : 0.8}"/>`
          + `<path d="${d}" fill="none" stroke="${isle(sd.s).color}" stroke-width="${w}" stroke-linecap="round" ${st.silent || !sd.ships ? 'stroke-dasharray="5 7" opacity="0.55"' : ''}/>`;
      };
      const d0 = `M${p.x},${p.y} Q${kx},${ky} ${q.x},${q.y}`;
      if (S.lane === lane.id) out += `<path d="${d0}" fill="none" stroke="#f6e2b3" stroke-width="26" stroke-linecap="round" opacity="0.28"/>`;
      out += strand(st.A, -4) + strand(st.B, 4);
      out += `<path class="hit" data-ar-lane="${lane.id}" d="${d0}" fill="none" stroke="transparent" stroke-width="22"/>`;
      // A port: a dot in the colour of the island that lands there.
      marks += `<circle cx="${p.x}" cy="${p.y}" r="7" fill="${isle(lane.b).color}" stroke="#0a131c" stroke-width="2"/>`;
      marks += `<circle cx="${q.x}" cy="${q.y}" r="7" fill="${isle(lane.a).color}" stroke="#0a131c" stroke-width="2"/>`;
    }
    // Red rings where landings broke through in the window, at the province they hit.
    const hit = new Map();
    for (const f of S.arch.effects) if (f.broke && f.ms > S.ms - win() && f.ms <= S.ms) hit.set(`${f.to}:${f.region}`, (hit.get(`${f.to}:${f.region}`) ?? 0) + 1);
    for (const [k, n] of hit) {
      const [i, r] = k.split(':').map(Number);
      const pt = provinceXY(i, r);
      marks += `<circle cx="${pt.x}" cy="${pt.y}" r="${9 + Math.sqrt(n) * 4}" fill="none" stroke="#e0402c" stroke-width="2.5" opacity="0.9"><title>${n} landing${n === 1 ? '' : 's'} broke through here in the last ${fmtSpan(win())}</title></circle>`;
    }
    svg.innerHTML = out + marks;
    svg.querySelectorAll('.hit').forEach((el) => {
      el.addEventListener('click', () => { S.lane = S.lane === el.dataset.arLane ? null : el.dataset.arLane; S.story = null; renderMoment(); });
      el.addEventListener('mousemove', (ev) => showTip(ev, laneTip(el.dataset.arLane)));
      el.addEventListener('mouseleave', hideTip);
    });
  }

  function laneTip(id) {
    const lane = S.arch.lanes.find((l) => l.id === id);
    const st = laneAt(lane, S.ms, win());
    const line = (sd) => `${dot(sd.s)}${esc(shortName(sd.s))} → ${esc(shortName(sd.o))}: ${plural(sd.ships, 'ship')}${sd.landed ? `, ${sd.broke} of ${sd.landed} landings broke through` : ''}`;
    return `<strong>${esc(shortName(lane.a))} ⇄ ${esc(shortName(lane.b))}</strong> <span class="mono-meta">last ${fmtSpan(win())} to ${esc(fmtMs(S.ms))}</span><br>${line(st.A)}<br>${line(st.B)}${st.silent ? '<br><em>silent</em>' : ''}<br><span class="mono-meta">click for the lane's story</span>`;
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

  // --- The bubble on a province ------------------------------------------------------------------
  function drawBubble() {
    const b = $('ar-bubble');
    if (!S.arch || S.isle < 0 || S.region < 0) { b.hidden = true; return; }
    const isl = isle(S.isle);
    const r = S.region;
    const p = provinceFacts(isl.h, r, frameAtMs(isl, S.ms));
    const fmtT = (t) => fmtMs(isl.clock.msAt(t));
    const held = p.key ? `held by <strong>${esc(shortRealmName(realmName(isl, p.key)))}</strong> ${p.heldSince === null ? 'since the founding' : `since ${esc(fmtT(p.heldSince))}`}` : 'held by no realm';
    const portLines = [];
    const now = portsAt(S.arch, S.isle, S.ms);
    for (const lane of S.arch.lanes) {
      if (lane.a !== S.isle && lane.b !== S.isle) continue;
      const other = lane.a === S.isle ? lane.b : lane.a;
      const isPort = now.some((x) => x.other === other && x.region === r);
      const l = landingsAt(S.arch, S.isle, r, S.ms, other);
      if (!isPort && !l.landed) continue;
      portLines.push(`${isPort ? 'Port for' : 'Was a port for'} ${dot(other)}${esc(shortName(other))}${isPort ? ' now' : ''}. `
        + (l.landed ? `${plural(l.landed, 'landing')} here so far, ${l.broke} broke through.` : 'No landings here yet.'));
    }
    b.innerHTML = `<button type="button" class="ov-x" data-ar-act="close-bubble" aria-label="Close">×</button>
      <p><strong>${esc(placeName(isl, r))}</strong> <span class="mono-meta">on ${esc(isl.name)}</span></p>
      <p>${held}; changed hands ${p.changes} time${p.changes === 1 ? '' : 's'} so far.</p>
      ${portLines.length ? `<hr><p>${portLines.join('</p><p>')}</p>` : ''}
      <div class="ov-actions"><button type="button" class="lv-link" data-ar-open="${S.isle}" data-ar-region="${r}">Open in the one-island view</button></div>`;
    b.hidden = false;
    const pt = provinceXY(S.isle, r);
    const box = $('ar-sea').getBoundingClientRect();
    const right = pt.x < box.width * 0.55;
    b.style.left = right ? `${pt.x + 16}px` : 'auto';
    b.style.right = right ? 'auto' : `${box.width - pt.x + 16}px`;
    b.style.top = `${Math.max(6, Math.min(box.height - b.offsetHeight - 6, pt.y - 24))}px`;
  }

  // --- The strips ----------------------------------------------------------------------------------
  function stripHtml(ages, kind) {
    const { startMs, endMs } = S.arch;
    const span = Math.max(1, endMs - startMs);
    const pct = (ms) => (((ms - startMs) / span) * 100).toFixed(3);
    const cells = ages.map((a, i) => {
      const w = ((a.toMs - a.fromMs) / span) * 100;
      let label, title, bg = '', cls = '';
      if (kind === 'sea') {
        if (a.turmoil) { label = 'contested'; cls = ' is-turmoil'; } else if (a.key === 'calm') { label = 'calm seas'; cls = ' is-calm'; } else { label = shortName(a.key); bg = `background:${isle(a.key).color};`; }
        title = label;
      } else if (a.turmoil) { label = title = 'turmoil'; cls = ' is-turmoil'; } else {
        const isl = isle(a.info.isl);
        label = shortRealmName(realmName(isl, a.info.key));
        title = `${label} (${isl.name})`;
        bg = `background:${realmColor(isl.h.realms.find((r) => r.key === a.info.key))};`;
      }
      const fits = w >= label.length * 0.62 + 1;
      const sel = S.story?.kind === kind && S.story.i === i;
      return `<div class="lv-age${cls}${sel ? ' is-selected' : ''}" data-ar-strip="${kind}" data-i="${i}" tabindex="0" role="button" style="left:${pct(a.fromMs)}%;width:${w.toFixed(3)}%;${bg}" title="${esc(`${title}, ${fmtMs(a.fromMs)} to ${fmtMs(a.toMs)}`)}">${fits ? `<span>${esc(label)}</span>` : ''}</div>`;
    }).join('');
    return `<div class="lv-ribbon"><div class="lv-ages">${cells}<div class="ov-head" style="left:${pct(S.ms)}%"></div></div></div>`;
  }

  function drawStrips() {
    $('ar-strip-sea').innerHTML = stripHtml(S.sea, 'sea');
    $('ar-strip-land').innerHTML = stripHtml(S.land, 'land')
      + `<div class="lv-axis mono-meta"><span>${esc(fmtMs(S.arch.startMs))}</span><span>${esc(fmtMs((S.arch.startMs + S.arch.endMs) / 2))}</span><span>${esc(fmtMs(S.arch.endMs))} (now)</span></div>`;
  }

  // --- The side panel ------------------------------------------------------------------------------
  function summaryCard() {
    const A = S.arch, s = S.summary;
    const lines = [];
    lines.push(`${A.islands.length} islands, every one in reach of the others${s.firstContactMs !== null ? ` since ${tLink(s.firstContactMs)}` : ''}.`);
    for (const w of s.alone) lines.push(`${isleTag(w.idx)} was unplugged ${tLink(w.fromMs)} to ${tLink(w.toMs)} and ran alone for ${fmtSpan(w.toMs - w.fromMs)}.`);
    if (s.best) lines.push(`${isleTag(s.best.idx)}'s landings broke through most often: ${s.best.broke} of ${s.best.tried}.`);
    const busiest = A.lanes.find((l) => l.id === s.busiestLaneId);
    const laneLines = A.lanes.map((l) => {
      const st = laneAt(l, S.ms, win());
      const tot = l.ships.filter((x) => x.ms <= S.ms).length;
      return `<li>${dot(l.a)}${dot(l.b)}<button type="button" class="lv-link" data-ar-lane="${l.id}">${esc(shortName(l.a))} ⇄ ${esc(shortName(l.b))}</button>${S.lane === l.id ? ' <span class="mono-meta">(open)</span>' : ''}
        <span class="mono-meta">${plural(tot, 'ship')} so far · ${st.silent ? 'silent now' : `${st.A.ships + st.B.ships} in the last ${fmtSpan(win())}`}</span></li>`;
    }).join('');
    return `<section class="card"><div class="card-header"><h2>The Archipelago</h2><span class="mono-meta">the whole life${busiest ? ` · busiest lane ${esc(shortName(busiest.a))} ⇄ ${esc(shortName(busiest.b))}` : ''}</span></div>
      <ul class="brief-list">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
      <h4 class="gazette-section-title">Lanes</h4><ul class="ar-lanes-list">${laneLines || '<li class="mono-meta">No ship has crossed yet.</li>'}</ul></section>`;
  }

  function islandCards() {
    const cards = S.arch.islands.map((isl) => {
      const fi = frameAtMs(isl, S.ms);
      const tick = isl.h.frames[fi].tick;
      const age = isl.view.ages.find((a) => tick >= a.from && tick <= a.to) ?? isl.view.ages[isl.view.ages.length - 1];
      const prov = Object.entries(isl.h.power[fi]?.prov ?? {}).sort((a, b) => b[1] - a[1]);
      const lead = prov[0];
      const alone = aloneAt(isl, S.ms);
      const recent = (f) => f.broke && f.ms > S.ms - win() && f.ms <= S.ms;
      const out = S.arch.effects.filter((f) => f.from === isl.idx && recent(f)).length;
      const inn = S.arch.effects.filter((f) => f.to === isl.idx && recent(f)).length;
      return `<div class="ar-card${alone ? ' is-alone' : ''}" style="border-left-color:${isl.color}">
        <h3><span>${esc(isl.name)}</span><small>${boardLine(isl)}</small></h3>
        <p><em>${esc(age?.title ?? '')}</em></p>
        <p>${lead ? `<strong>${esc(shortRealmName(realmName(isl, lead[0])))}</strong> leads with ${lead[1]} of 48 provinces` : 'no realm'} · ${prov.length} realms</p>
        <p class="mono-meta">${alone ? 'unplugged: running alone, no ships' : `last ${fmtSpan(win())}: ${out} landing${out === 1 ? '' : 's'} broke through abroad, ${inn} here`}</p>
        <p><button type="button" class="lv-link" data-ar-open="${isl.idx}">Open this island</button></p></div>`;
    }).join('');
    return `<section class="card"><div class="card-header"><h2>The Islands</h2><span class="mono-meta">at ${esc(fmtMs(S.ms))}</span></div><div class="ar-cards">${cards}</div></section>`;
  }

  function laneCard() {
    const story = S.lane ? laneStory(S.arch, S.lane, S.ms) : null;
    if (!story) return '';
    const { lane, totals, bins, moments } = story;
    const { a, b } = lane;
    const st = laneAt(lane, S.ms, win());
    const portLine = (sd) => {
      if (!sd.port) return `${isleTag(sd.s)}: no port yet`;
      const isl = isle(sd.s);
      const owner = isl.h.frames[frameAtMs(isl, S.ms)].owners[sd.port.region];
      const holder = owner < FACTION_COUNT ? shortRealmName(realmName(isl, realmKeyAt(isl, S.ms, owner))) : 'no realm';
      return `${dot(sd.s)}${esc(shortName(sd.s))}'s port: <strong>${esc(placeName(isl, sd.port.region))}</strong>, held by ${esc(holder)}`;
    };
    const tot = (s, o) => {
      const t = totals[s];
      return `<p class="ar-tot">${dot(s)}<strong>${esc(shortName(s))} → ${esc(shortName(o))}</strong>: ${plural(t.fleets, 'trade fleet')}, ${plural(t.expeditions, 'expedition')}, ${plural(t.plagueShips, 'plague ship')}. `
        + `Landings: <strong>${t.broke} of ${t.landed} broke through</strong>; ${plural(t.schisms, 'faith', 'faiths')} split, ${plural(t.plagues, 'plague')}, tech +${t.tech} copied from it.</p>`;
    };
    // Landings look by look: one direction above the line, the other below; silences shaded.
    const { startMs, endMs } = S.arch;
    const W = 600, H = 150, mid = 75;
    const xOf = (ms) => ((ms - startMs) / Math.max(1, endMs - startMs)) * W;
    const maxN = Math.max(1, ...bins.map((x) => Math.max(x.A.broke + x.A.held, x.B.broke + x.B.held)));
    const k = (mid - 8) / maxN;
    let svg = '';
    for (const s of lane.silences) svg += `<rect x="${xOf(s.fromMs)}" y="0" width="${Math.max(1, xOf(s.toMs) - xOf(s.fromMs))}" height="${H}" fill="#9a8d76" opacity="0.22"/>`;
    for (const bin of bins) {
      const x = xOf(bin.fromMs) + 1, w = Math.max(1, xOf(bin.toMs) - xOf(bin.fromMs) - 2);
      svg += `<rect x="${x}" y="${mid - (bin.A.broke + bin.A.held) * k}" width="${w}" height="${bin.A.held * k}" fill="${isle(a).color}" opacity="0.35"/>`
        + `<rect x="${x}" y="${mid - bin.A.broke * k}" width="${w}" height="${bin.A.broke * k}" fill="${isle(a).color}"/>`
        + `<rect x="${x}" y="${mid}" width="${w}" height="${bin.B.broke * k}" fill="${isle(b).color}"/>`
        + `<rect x="${x}" y="${mid + bin.B.broke * k}" width="${w}" height="${bin.B.held * k}" fill="${isle(b).color}" opacity="0.35"/>`;
      if (bin.A.schisms) svg += `<circle cx="${x + w / 2}" cy="6" r="${1.5 + Math.sqrt(bin.A.schisms)}" fill="#6b4c9a"/>`;
      if (bin.B.schisms) svg += `<circle cx="${x + w / 2}" cy="${H - 6}" r="${1.5 + Math.sqrt(bin.B.schisms)}" fill="#6b4c9a"/>`;
    }
    svg += `<line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="#4c3b29" stroke-width="1"/>`
      + `<line x1="${xOf(S.ms)}" x2="${xOf(S.ms)}" y1="0" y2="${H}" stroke="#231b13" stroke-width="2"/>`
      + `<text x="4" y="18" font-size="11" font-family="monospace" fill="#5e4f3e">${esc(shortName(a))} lands on ${esc(shortName(b))}</text>`
      + `<text x="4" y="${H - 12}" font-size="11" font-family="monospace" fill="#5e4f3e">${esc(shortName(b))} lands on ${esc(shortName(a))}</text>`;
    const ml = moments.map((m) => `<li>${tLink(m.ms)} ${esc(m.text)}</li>`).join('');
    return `<section class="card"><div class="card-header"><h2>${esc(shortName(a))} ⇄ ${esc(shortName(b))}</h2><button type="button" class="lv-link" data-ar-act="close-lane">close</button></div>
      <p class="ar-tot">${portLine(st.A)}<br>${portLine(st.B)}</p>
      ${tot(a, b)}${tot(b, a)}
      <div class="ar-legend"><span><i style="background:#4c3b29"></i>broke through</span><span><i style="background:#4c3b29;opacity:.35"></i>thrown back</span><span><i style="background:#6b4c9a;border-radius:50%"></i>faith split</span><span><i style="background:#9a8d76;opacity:.4"></i>silent</span></div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="none" class="ar-lane-chart">${svg}</svg>
      <h4 class="gazette-section-title">The biggest moments</h4><ul class="ar-moments">${ml || '<li class="mono-meta">Nothing yet.</li>'}</ul></section>`;
  }

  function stripCard() {
    if (!S.story) return '';
    const a = (S.story.kind === 'sea' ? S.sea : S.land)[S.story.i];
    if (!a) return '';
    let title, body;
    if (S.story.kind === 'sea') {
      const fx = S.arch.effects.filter((f) => f.ms >= a.fromMs && f.ms < a.toMs && f.type === EventType.FOREIGN_EXPEDITION && f.contested);
      title = a.turmoil ? 'A contested sea' : a.key === 'calm' ? 'Calm seas' : `${isle(a.key).name} holds the sea`;
      body = S.arch.islands.map((isl) => {
        const mine = fx.filter((f) => f.from === isl.idx);
        return `<li>${isleTag(isl.idx)}: ${mine.filter((f) => f.broke).length} of ${mine.length} landings broke through</li>`;
      }).join('');
    } else if (a.turmoil) {
      title = 'No one realm leads the archipelago';
      body = '<li>The lead changed hands from one look to the next.</li>';
    } else {
      const isl = isle(a.info.isl);
      title = `${realmName(isl, a.info.key)} is the largest realm anywhere`;
      body = `<li>On ${isleTag(isl.idx)}, ${a.info.n} of 48 provinces at the end of the stretch.</li>`;
    }
    return `<section class="card"><div class="card-header"><h2>${esc(title)}</h2><button type="button" class="lv-link" data-ar-act="close-story">close</button></div>
      <div class="mono-meta">${esc(fmtMs(a.fromMs))} to ${esc(fmtMs(a.toMs))}</div><ul class="brief-list">${body}</ul></section>`;
  }

  function recordsCard() {
    const li = S.records.map((r) => `<li><span class="lv-rec-label">${esc(r.label)}</span>${r.ms !== null ? tLink(r.ms, r.text) : esc(r.text)}</li>`).join('');
    return `<section class="card"><div class="card-header"><h2>Records of the Sea</h2><span class="mono-meta">the whole life</span></div><ul class="lv-records">${li || '<li class="mono-meta">None yet.</li>'}</ul></section>`;
  }

  // --- A realm, opened from the tree: where it came from, where it went, its saga -------------------------
  function realmCard() {
    if (!S.realm) return '';
    const isl = isle(S.realm.isle);
    const key = S.realm.key;
    const rows = isl.tree.rows;
    const r = rows.find((x) => x.key === key);
    if (!r) return '';
    const fmtT = isl.fmtT;
    if (S.saga.key !== `${isl.idx}:${key}`) Object.assign(S.saga, { key: `${isl.idx}:${key}`, open: null, lineOpen: false }); // trackSagaFolds holds S.saga
    const link = (row) => `<button type="button" class="lv-link" data-rt-key="${esc(row.key)}" data-ar-isle="${isl.idx}">${esc(row.short)}</button>`;
    const parent = r.parentKey ? rows.find((x) => x.key === r.parentKey) : null;
    const kids = rows.filter((x) => x.parentKey === key);
    const heir = r.heir ? rows.find((x) => x.key === r.heir.key) : null;
    const born = r.kind === 'founder' ? 'A founder of the island' : r.kind === 'wilds' ? 'Risen from the wilds' : `Born of ${esc(r.bornHow)}`;
    const frame = isl.h.frames[frameAtMs(isl, S.ms)];
    const st = frame.realmStats?.[key];
    const now = st && (isl.h.power[frameAtMs(isl, S.ms)]?.prov?.[key] ?? 0) > 0
      ? `<p class="ov-realm-line">${st.provinces} of 48 provinces at ${esc(fmtMs(S.ms))} · <strong>${esc(st.monarch)}</strong></p>`
      : `<p class="ov-realm-line mono-meta">At ${esc(fmtMs(S.ms))} this realm ${r.bornTick > frame.tick ? `is not yet born` : r.diedTick !== null ? 'has fallen' : 'holds nothing'}.</p>`;
    const saga = renderSagaHtml(isl.sagas.get(key), { open: S.saga.open, lineOpen: S.saga.lineOpen, spanFrom: S.span?.key === key ? S.span.from : null, atTick: frame.tick });
    return `<section class="card"><div class="ov-realm-head"><h2 class="realm-bio-name" style="color:${r.color}">${esc(r.name)}${r.diedTick !== null ? ' <span class="mono-meta">(fallen)</span>' : ''}</h2>
        <button type="button" class="btn btn-parchment" data-ar-act="close-realm" title="Back to the archipelago">×</button></div>
      <p class="mono-meta">${dot(isl.idx)}${esc(isl.name)}</p>
      <p>${born}${parent ? ` from ${link(parent)}` : ''}, ${esc(fmtT(r.bornTick))}. At its peak ${r.peak} provinces.</p>
      ${kids.length ? `<p>Its offshoots: ${kids.map(link).join(', ')}.</p>` : ''}
      ${r.diedTick !== null ? `<p>Fell ${esc(fmtT(r.diedTick))}${heir ? `; its thread carries on in ${link(heir)}` : ''}.</p>` : ''}
      ${now}
      ${saga}
      <p><button type="button" class="lv-link" data-ar-open="${isl.idx}" data-ar-realm="${esc(key)}">Open in the one-island view</button></p></section>`;
  }

  function drawTrees() {
    const box = $('ar-tree');
    if (!box) return;
    const A = S.arch;
    const span = S.span && S.realm && S.span.key === S.realm.key ? S.span : null;
    const sig = `${S.gen}|${S.realm ? `${S.realm.isle}:${S.realm.key}` : ''}|${span ? `${span.from}-${span.to}` : ''}`;
    if (sig === S.treeSig) { moveTreeMark(box, S.ms); return; }
    S.treeSig = sig;
    // Midnights on the shared clock.
    const ticks = [];
    const d0 = new Date(A.startMs); d0.setHours(24, 0, 0, 0);
    for (let t = d0.getTime(); t <= A.endMs; t += 24 * HOUR_MS) ticks.push({ at: t, label: new Date(t).toLocaleDateString([], { weekday: 'short' }) });
    const maxN = Math.max(1, ...A.islands.map((isl) => isl.tree.maxN));
    box.innerHTML = A.islands.map((isl) => {
      const mine = S.realm?.isle === isl.idx;
      const axis = { from: A.startMs, to: A.endMs, of: (t) => isl.clock.msAt(t), ticks };
      const title = `<tspan fill="${isl.color}">■</tspan> ${esc(isl.name)}`;
      return `<div data-ar-isle="${isl.idx}">${renderRealmTreeSvg(isl.tree, {
        markTick: isl.h.frames[frameAtMs(isl, S.ms)].tick, selectedKey: mine ? S.realm.key : null, epithets: isl.epithets, fmtTick: isl.fmtT,
        width: 1600, axis, maxN, title, span: mine ? span : null,
      })}</div>`;
    }).join('');
    moveTreeMark(box, S.ms);
    const n = A.islands.reduce((sum, isl) => sum + isl.tree.rows.length, 0);
    const open = S.realm ? isle(S.realm.isle).tree.rows.find((r) => r.key === S.realm.key) : null;
    $('ar-tree-meta').innerHTML = `${A.islands.length} islands, ${n} realms, one clock · one thickness scale for every island · `
      + (open ? `<button type="button" class="lv-link rt-open-note" data-ar-act="to-panel">${esc(open.short)} is open in the panel ↑</button>` : 'an unplugged stretch runs on the clock as the island caught up');
    $('ar-tree-key').innerHTML = renderRealmTreeKey({ maxN });
  }

  function drawSide() {
    const side = $('ar-side');
    side.innerHTML = realmCard() + stripCard() + laneCard() + summaryCard() + islandCards() + recordsCard();
    // The panel scrolls on its own (0.6 review round 1): a realm opened or closed starts it at the top.
    const k = S.realm ? `${S.realm.isle}:${S.realm.key}` : null;
    if (S.sideKey !== k) { side.scrollTop = 0; S.sideKey = k; }
  }

  // --- Each island's largest realm, as a share of its 48 provinces ---------------------------------------
  function drawLeaders() {
    const A = S.arch;
    const { times, series } = S.leaders;
    const W = 1400, H = 190, padL = 84, padB = 16, padT = 8;
    const xOf = (ms) => padL + ((ms - A.startMs) / Math.max(1, A.endMs - A.startMs)) * (W - padL - 110);
    // The y axis fits the largest realm the archipelago has had (over the whole life, so it holds still
    // while scrubbing), not all 48 provinces (designer, 2026-12-07).
    const { top, step } = leaderAxis(Math.max(1, ...series.flat().map((p) => p.n)));
    const yOf = (n) => (H - padB) - (n / top) * (H - padB - padT);
    let svg = '';
    for (let n = step; n <= top; n += step) {
      const half = n === 24;
      svg += `<line x1="${padL}" x2="${xOf(A.endMs)}" y1="${yOf(n)}" y2="${yOf(n)}" stroke="#b9a480" stroke-width="1" ${half ? '' : 'stroke-dasharray="3 5"'} opacity="${half ? 0.9 : 0.6}"/>`
        + `<text x="${padL - 6}" y="${yOf(n) + 4}" font-size="10" font-family="monospace" fill="#5e4f3e" text-anchor="end">${n === 48 ? 'all 48' : half ? 'half, 24' : n}</text>`;
    }
    const ends = [];
    const ti = Math.max(0, lastAtOrBefore(times.map((t) => ({ ms: t })), S.ms));
    A.islands.forEach((isl, k) => {
      const pts = series[k].map((p, i) => ({ ...p, t: times[i] }));
      const runs = [];
      for (const p of pts) {
        const last = runs[runs.length - 1];
        if (last && last.key === p.key) last.pts.push(p); else runs.push({ key: p.key, pts: last ? [last.pts[last.pts.length - 1], p] : [p] });
      }
      for (const r of runs) {
        const line = r.pts.map((p) => `${xOf(p.t).toFixed(1)},${yOf(p.n).toFixed(1)}`).join(' ');
        const peak = Math.max(...r.pts.map((p) => p.n));
        const who = r.key ? shortRealmName(realmName(isl, r.key)) : 'no realm';
        const title = `<title>${esc(who)} leads ${esc(isl.name)}, ${esc(fmtMs(r.pts[0].t))} to ${esc(fmtMs(r.pts[r.pts.length - 1].t))}, up to ${peak} of 48</title>`;
        svg += `<polyline points="${line}" fill="none" stroke="${isl.color}" stroke-width="2.6" stroke-linejoin="round">${title}</polyline>`
          + `<polyline points="${line}" fill="none" stroke="transparent" stroke-width="12">${title}</polyline>`;
        if (r !== runs[0]) { const p = r.pts[1] ?? r.pts[0]; svg += `<circle cx="${xOf(p.t)}" cy="${yOf(p.n)}" r="2.6" fill="#faf4e6" stroke="${isl.color}" stroke-width="1.6"/>`; }
      }
      ends.push({ isl, now: pts[ti] });
    });
    ends.sort((x, y) => y.now.n - x.now.n);
    let lastY = -99;
    for (const { isl, now } of ends) {
      let y = yOf(now.n) + 4;
      if (y - lastY < 13) y = lastY + 13;
      lastY = y;
      svg += `<circle cx="${xOf(S.ms)}" cy="${yOf(now.n)}" r="4" fill="${isl.color}" stroke="#231b13" stroke-width="1"/>`
        + `<rect x="${xOf(A.endMs) + 2}" y="${y - 9}" width="4" height="10" fill="${isl.color}"/>`
        + `<text x="${xOf(A.endMs) + 8}" y="${y}" font-size="11" font-family="Georgia, serif" fill="#231b13">${esc(now.key ? shortRealmName(realmName(isl, now.key)) : '-')} ${now.n}</text>`;
    }
    svg += `<line x1="${xOf(S.ms)}" x2="${xOf(S.ms)}" y1="0" y2="${H - padB}" stroke="#231b13" stroke-width="2"/>`;
    for (let t = A.startMs; t <= A.endMs; t += 24 * HOUR_MS) svg += `<text x="${xOf(t)}" y="${H - 4}" font-size="10" font-family="monospace" fill="#5e4f3e">${esc(fmtMs(t))}</text>`;
    const key = A.islands.map((isl) => `<span><i style="background:${isl.color}"></i>${esc(isl.name)}</span>`).join('');
    $('ar-leaders').innerHTML = `<div class="ar-legend">${key}<span>dot: a new realm takes the lead</span></div><svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${svg}</svg>`;
    $('ar-leaders-meta').textContent = `each island's largest realm, provinces of its 48 (axis to ${top}) · names at the right: at ${fmtMs(S.ms)} · hover a line for its realm`;
  }

  // --- The moment ----------------------------------------------------------------------------------
  function renderMoment() {
    if (!S.arch) return;
    const A = S.arch;
    const scrub = $('ar-scrub');
    scrub.max = String(Math.ceil((A.endMs - A.startMs) / HOUR_MS));
    scrub.value = String(Math.round((S.ms - A.startMs) / HOUR_MS));
    const isNow = S.ms >= A.endMs - HOUR_MS / 2;
    const sea = S.sea.find((a) => S.ms >= a.fromMs && S.ms <= a.toMs);
    $('ar-key').textContent = `${fmtMs(S.ms)}${isNow ? ' (now)' : ''}${sea ? ` · ${sea.turmoil ? 'a contested sea' : sea.key === 'calm' ? 'calm seas' : `the sea: ${isle(sea.key).name}`}` : ''}`;
    drawMaps();
    drawLanes();
    drawBubble();
    drawStrips();
    drawSide();
    drawTrees();
    drawLeaders();
    playLabel();
    onMoment(S.ms, isNow);
  }

  function setMs(ms) {
    S.ms = Math.max(S.arch.startMs, Math.min(S.arch.endMs, ms));
    renderMoment();
  }

  function stopPlay() {
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
    playLabel();
  }

  // Play runs from wherever the bar is; at now it starts from the beginning instead.
  function playLabel() {
    const b = $('ar-play');
    if (!b || S.timer) return;
    b.textContent = S.arch && S.ms < S.arch.endMs - HOUR_MS ? '▶ Play from here' : '▶ Play from the start';
  }

  function onClick(ev) {
    if (!S.arch) return;
    const el = ev.target.closest('[data-chap-from],[data-rt-key],[data-ar-ms],[data-ar-lane],[data-ar-act],[data-ar-strip],[data-ar-open]');
    if (!el || el.classList.contains('hit')) return;
    const d = el.dataset;
    // A chapter of the open realm's saga: the moment goes to its end, its stretch shaded on its tree.
    if (d.chapFrom !== undefined && S.realm) {
      ev.preventDefault();
      S.span = { key: S.realm.key, from: Number(d.chapFrom), to: Number(d.chapTo), label: d.chapLabel };
      stopPlay();
      setMs(isle(S.realm.isle).clock.msAt(Number(d.chapTo)));
      return;
    }
    // The tree (or a realm named in its card): open the realm; a stem, a fall or a thread also moves the moment.
    if (d.rtKey !== undefined) {
      const i = Number(el.closest('[data-ar-isle]')?.dataset.arIsle ?? -1);
      if (i < 0) return;
      if (!S.realm || S.realm.key !== d.rtKey || S.realm.isle !== i) S.span = null;
      S.realm = { isle: i, key: d.rtKey };
      stopPlay();
      if (d.rtTick !== undefined) setMs(isle(i).clock.msAt(Number(d.rtTick))); else renderMoment();
      return;
    }
    if (d.arMs) { stopPlay(); setMs(Number(d.arMs)); return; }
    if (d.arOpen !== undefined) { stopPlay(); onOpenIsland(Number(d.arOpen), S.ms, d.arRegion !== undefined ? Number(d.arRegion) : -1, d.arRealm ?? null); return; }
    if (d.arLane) { S.lane = S.lane === d.arLane ? null : d.arLane; S.story = null; renderMoment(); return; }
    if (d.arStrip) {
      const i = Number(d.i);
      const ages = d.arStrip === 'sea' ? S.sea : S.land;
      S.story = { kind: d.arStrip, i };
      S.lane = null;
      stopPlay();
      setMs(Math.min(ages[i].toMs, S.arch.endMs));
      return;
    }
    if (d.arAct === 'to-panel') { $('ar-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (d.arAct === 'close-bubble') { S.region = -1; S.isle = -1; drawMaps(); drawBubble(); return; }
    if (d.arAct === 'close-lane') S.lane = null;
    if (d.arAct === 'close-story') S.story = null;
    if (d.arAct === 'close-realm') { S.realm = null; S.span = null; }
    renderMoment();
  }

  function wire() {
    for (const id of ['ar-left', 'ar-side', 'ar-tree-card']) $(id)?.addEventListener('click', onClick);
    trackSagaFolds($('ar-side'), S.saga);
    for (const id of ['ar-strip-sea', 'ar-strip-land']) {
      $(id)?.addEventListener('keydown', (e) => {
        const age = e.target.closest?.('[data-ar-strip]');
        if (age && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); age.click(); }
      });
    }
    $('ar-scrub')?.addEventListener('input', (ev) => { if (!S.arch) return; stopPlay(); setMs(S.arch.startMs + Number(ev.target.value) * HOUR_MS); });
    $('ar-now')?.addEventListener('click', () => { if (!S.arch) return; stopPlay(); setMs(S.arch.endMs); });
    $('ar-play')?.addEventListener('click', () => {
      if (!S.arch) return;
      if (S.timer) { stopPlay(); return; }
      if (S.ms >= S.arch.endMs - HOUR_MS) S.ms = S.arch.startMs;
      $('ar-play').textContent = '❚❚ Pause';
      S.timer = setInterval(() => { if (S.ms >= S.arch.endMs) { stopPlay(); return; } setMs(S.ms + HOUR_MS); }, 220);
    });
    window.addEventListener('resize', () => { if (S.arch && !$('ar-workspace')?.hidden) { drawLanes(); drawBubble(); } });
  }
  wire();

  return {
    /** Show an archipelago (sea_lanes.buildArchipelago) at `ms` (now if omitted). */
    setArchipelago(arch, { ms = null, lane = null } = {}) {
      stopPlay();
      S.arch = arch;
      S.sea = seaAges(arch);
      S.land = landAges(arch);
      S.leaders = leaderSeries(arch);
      S.summary = seaSummary(arch);
      S.records = seaRecords(arch);
      S.isle = -1; S.region = -1; S.story = null; S.lane = lane;
      // Each island's tree and every realm's saga, told on the shared clock.
      for (const isl of arch.islands) {
        isl.fmtT = (t) => fmtMs(isl.clock.msAt(t));
        isl.tree = layoutRealmTree(isl.h, isl.lineage);
        ({ sagas: isl.sagas, epithets: isl.epithets } = buildAllSagas({ history: isl.h, lineage: isl.lineage, fmtTick: isl.fmtT, view: isl.view }));
      }
      S.realm = null; S.span = null; S.gen++;
      $('ar-window').textContent = fmtSpan(arch.lookMs);
      this.setStatus('');
      buildSea();
      S.ms = ms ?? arch.endMs;
      setMs(S.ms);
    },
    /** Go to a moment, optionally with a lane open (from a port mark on the one-island view). */
    setMoment(ms, { lane } = {}) {
      if (!S.arch) return;
      stopPlay();
      if (lane !== undefined) { S.lane = lane; S.story = null; }
      setMs(ms);
    },
    /** Redraw (after the view is shown again: positions depend on layout). */
    redraw() { if (S.arch) renderMoment(); },
    getMoment: () => S.ms,
    hasArchipelago: () => S.arch !== null,
    stop: stopPlay,
    setStatus(message) {
      const el = $('ar-status');
      if (!el) return;
      el.textContent = message;
      el.hidden = !message;
    },
  };
}
