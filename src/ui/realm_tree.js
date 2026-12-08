// Tiny Civilizations — the tree of realms (tasks.md Phase 0, 0.5 approved 2026-12-07, built in 0.6): full
// width under the map of the one-island view, and one tree per island under the archipelago's maps.
//
// Each realm is a branch over time, as thick as the provinces it held hour by hour, budding off its
// parent where it was born (a rebellion: a solid stem; a partition: a dotted one) and ending where it
// fell; a dashed line from a fallen realm to the one that carries its thread (long_view.js heirOf).
// Each ruler is a tick on the branch. Branches are laid out as a family tree: each founder with its
// offshoots right under it. Everything comes from the history rebuilt from seed + tape.
//
// The time axis is any clock: by default the world's own ticks (Day 1, Day 2...); the archipelago view
// passes its shared real-time clock so the islands' trees line up. The Wars chart under the one-island
// tree uses the same margins (TREE_LEFT, TREE_RIGHT) so the two share one time axis.

import { shortRealmName, heirOf } from '../chronicler/long_view.js';
import { realmColor } from './history.js';

export const TREE_LEFT = 150;
export const TREE_RIGHT = 70;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const INK = '#4c3b29';
const FALL = '#8c2d23';

/** How a realm came to be, as the tree draws it. */
export function budKind(bornHow) {
  if (bornHow === 'rebellion') return 'rebellion';
  if (bornHow && bornHow.startsWith('partition')) return 'partition';
  if (bornHow === 'a tribe risen from the wilds') return 'wilds';
  return 'founder';
}

/**
 * @param {object} history  buildWorldHistory()
 * @param {object} lineage  buildLineage()
 */
export function layoutRealmTree(history, lineage) {
  const end = history.tick;
  const power = history.power;
  const powerAt = (tick) => {
    let lo = 0, hi = power.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (power[m].tick <= tick) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  };
  const provAt = (key, tick) => power[powerAt(tick)]?.prov?.[key] ?? 0;
  const realms = [...lineage.realms.values()];
  const peaks = new Map();
  for (const p of power) for (const k in p.prov) if (p.prov[k] > (peaks.get(k) ?? 0)) peaks.set(k, p.prov[k]);
  const peakOf = (key) => peaks.get(key) ?? 0;
  const byKey = new Map(realms.map((r) => [r.key, r]));
  const childrenOf = (key) => realms.filter((r) => r.parentKey === key).sort((a, b) => a.bornTick - b.bornTick);
  const roots = realms.filter((r) => !r.parentKey || !byKey.has(r.parentKey))
    .sort((a, b) => a.bornTick - b.bornTick || peakOf(b.key) - peakOf(a.key));
  const rows = [];
  const walk = (r, depth) => {
    const series = [];
    for (let i = Math.max(0, powerAt(r.bornTick)); i < power.length; i++) {
      const p = power[i];
      if (r.diedTick !== null && p.tick > r.diedTick) break;
      if (p.tick >= r.bornTick) series.push({ tick: p.tick, n: p.prov[r.key] ?? 0 });
    }
    rows.push({
      key: r.key, name: r.name, short: shortRealmName(r.name), parentKey: r.parentKey && byKey.has(r.parentKey) ? r.parentKey : null, depth,
      bornTick: r.bornTick, diedTick: r.diedTick, bornHow: r.bornHow, kind: budKind(r.bornHow), diedHow: r.diedHow, series,
      rulers: r.rulers.map((ru) => ({ tick: ru.fromTick, name: ru.name, gen: ru.gen })),
      heir: r.diedTick !== null ? heirOf(r.key, lineage, history, provAt) : null,
      peak: peakOf(r.key), color: realmColor(history.realms.find((x) => x.key === r.key)),
    });
    for (const c of childrenOf(r.key)) walk(c, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return { end, maxN: Math.max(1, ...rows.map((r) => r.peak)), rows };
}

/**
 * The tree as SVG.
 * @param {object} layout  layoutRealmTree()
 * @param {object} o
 * @param {number|null} o.markTick  the scrubbed moment (a tick of this world); after it is faded
 * @param {string|null} o.selectedKey  a realm lit with its parent and offshoots
 * @param {Map} [o.epithets]  "realmKey:gen" -> epithet, for the rulers' ticks
 * @param {(tick:number)=>string} [o.fmtTick]  time labels in titles
 * @param {object} [o.axis]  another clock: { from, to, of: (tick) => value, ticks: [{ at, label }] };
 *   default: the world's ticks, labelled Day 1, Day 2...
 * @param {number} [o.maxN]  the thickness scale (provinces at full thickness); default this world's peak
 * Clickable marks carry data-rt-key (a realm) and data-rt-tick (a moment of this world).
 */
export function renderRealmTreeSvg(layout, { markTick = null, selectedKey = null, epithets = null, fmtTick = (t) => `tick ${t}`, width = 1600, axis = null, maxN = null, title = null, span = null } = {}) {
  const { end, rows } = layout;
  const scaleN = maxN ?? layout.maxN;
  const LANE = 34, TOP = title ? 26 : 8, LEFT = TREE_LEFT, RIGHT = TREE_RIGHT;
  const H = TOP + rows.length * LANE + 18;
  const ax = axis ?? { from: 0, to: end, of: (t) => t, ticks: null };
  const xv = (v) => LEFT + ((v - ax.from) / Math.max(1, ax.to - ax.from)) * (width - LEFT - RIGHT);
  const xOf = (t) => xv(ax.of(Math.max(0, Math.min(end, t))));
  const half = (n) => (n <= 0 ? 0.6 : 2 + (Math.min(n, scaleN) / scaleN) * (LANE * 0.44));
  const yOf = new Map(rows.map((r, i) => [r.key, TOP + i * LANE + LANE / 2]));
  const mark = markTick === null ? end : markTick;
  const sel = selectedKey ? rows.find((x) => x.key === selectedKey) : null;
  const lit = (r) => !sel || r.key === sel.key || r.key === sel.parentKey || r.parentKey === sel.key;
  let back = '', bands = '', fore = '';
  if (title) back += `<text x="8" y="16" font-size="13" font-family="Georgia, serif" font-weight="bold" fill="#231b13">${title}</text>`;
  // The axis: day lines, labelled as far apart as the width allows.
  let ticks = ax.ticks;
  if (!ticks) {
    const days = end / 2880;
    const step = [1, 2, 5, 7, 10, 14, 30, 60, 90].find((d) => ((width - LEFT - RIGHT) / Math.max(1, days)) * d >= 70) ?? 90;
    ticks = [];
    for (let d = 0; d * 2880 <= end; d++) ticks.push({ at: d * 2880, label: d % step === 0 ? `Day ${d + 1}` : '' });
  }
  for (const t of ticks) {
    const x = axis ? xv(t.at) : xOf(t.at);
    back += `<line x1="${x}" x2="${x}" y1="${TOP - 4}" y2="${H - 16}" stroke="#d6c8a8" stroke-width="1" opacity="${t.label ? 1 : 0.45}"/>`;
    if (t.label) back += `<text x="${x + 3}" y="${H - 4}" font-size="10" font-family="monospace" fill="#847460">${esc(t.label)}</text>`;
  }
  // A chapter of the selected realm's saga: its stretch of time shaded on the realm's lane.
  if (span && yOf.has(span.key)) {
    const y = yOf.get(span.key);
    back += `<rect x="${xOf(span.from)}" y="${y - LANE / 2}" width="${Math.max(2, xOf(span.to) - xOf(span.from))}" height="${LANE}" fill="#f6d27a" opacity="0.55" rx="3"><title>${esc(span.label ?? '')}</title></rect>`;
  }
  for (const r of rows) {
    const y = yOf.get(r.key);
    const isSel = sel && r.key === sel.key;
    const pts = r.series.length ? r.series : [{ tick: r.bornTick, n: 0 }];
    const upper = pts.map((p) => `${xOf(p.tick).toFixed(1)},${(y - half(p.n)).toFixed(1)}`);
    const lower = pts.map((p) => `${xOf(p.tick).toFixed(1)},${(y + half(p.n)).toFixed(1)}`).reverse();
    const born = r.kind === 'founder' ? 'a founder' : r.kind === 'wilds' ? 'risen from the wilds' : `born of ${r.bornHow}`;
    const titleText = `${r.name}: ${born}, ${fmtTick(r.bornTick)}; peak ${r.peak} provinces; ${r.rulers.length} rulers${r.diedTick !== null ? `; fell ${fmtTick(r.diedTick)}` : ''}`;
    back += `<text x="${8 + r.depth * 12}" y="${y + 4}" font-size="12" font-family="Georgia, serif" fill="${isSel ? '#231b13' : INK}" font-weight="${isSel ? 'bold' : 'normal'}" data-rt-key="${esc(r.key)}" style="cursor:pointer">${r.depth ? '└ ' : ''}${esc(r.short)}</text>`;
    bands += `<g class="rt-band" data-rt-key="${esc(r.key)}" opacity="${lit(r) ? 1 : 0.35}" style="cursor:pointer"><title>${esc(titleText)}</title>`
      + `<polygon points="${upper.join(' ')} ${lower.join(' ')}" fill="${r.color}" stroke="${isSel ? '#231b13' : 'rgba(35,27,19,0.35)'}" stroke-width="${isSel ? 1.6 : 0.8}"/>`
      + `<rect x="${xOf(r.bornTick)}" y="${y - LANE / 2}" width="${Math.max(2, xOf(r.diedTick ?? end) - xOf(r.bornTick))}" height="${LANE}" fill="transparent"/>`;
    const tickAlpha = Math.max(0.16, Math.min(0.55, 24 / Math.max(1, r.rulers.length)));
    for (const ru of r.rulers) {
      if (ru.tick <= r.bornTick) continue;
      const x = xOf(ru.tick);
      const n = pts.find((p) => p.tick >= ru.tick)?.n ?? 0;
      const ep = epithets?.get(`${r.key}:${ru.gen}`);
      bands += `<line x1="${x}" x2="${x}" y1="${y - half(n) - 2}" y2="${y + half(n) + 2}" stroke="#231b13" stroke-width="1" opacity="${tickAlpha}"><title>${esc(`${ru.name}${ep ? `, ${ep}` : ''} (from ${fmtTick(ru.tick)})`)}</title></line>`;
    }
    bands += '</g>';
    // A realm born of another: a stem from the parent's branch (solid: rebellion; dotted: partition).
    if (r.parentKey) {
      const py = yOf.get(r.parentKey);
      const x = xOf(r.bornTick);
      const dotted = r.kind === 'partition';
      const what = `${r.name} ${dotted ? 'is cut away from its parent in a partition' : 'breaks away in rebellion'}, ${fmtTick(r.bornTick)}`;
      fore += `<g data-rt-key="${esc(r.key)}" data-rt-tick="${r.bornTick}" style="cursor:pointer" opacity="${lit(r) ? 1 : 0.4}"><title>${esc(what)}</title>`
        + `<path d="M${x},${py} C${x + 10},${py} ${x - 10},${y} ${x + 2},${y}" fill="none" stroke="${INK}" stroke-width="1.6" ${dotted ? 'stroke-dasharray="1.5 2.5"' : ''}/>`
        + `<circle cx="${x}" cy="${py}" r="3.2" fill="${dotted ? '#faf4e6' : INK}" stroke="${INK}" stroke-width="1.4"/>`
        + `<circle cx="${x}" cy="${(py + y) / 2}" r="9" fill="transparent"/></g>`;
    } else if (r.kind === 'wilds') {
      fore += `<text x="${xOf(r.bornTick) - 4}" y="${y + 4}" font-size="11" fill="${INK}" data-rt-key="${esc(r.key)}" data-rt-tick="${r.bornTick}" style="cursor:pointer">✶<title>${esc(`${r.name} rises from the wilds, ${fmtTick(r.bornTick)}`)}</title></text>`;
    }
    // A fall (click: the realm, at the moment it fell), and the dashed thread to its heir.
    if (r.diedTick !== null) {
      const x = xOf(r.diedTick);
      fore += `<g data-rt-key="${esc(r.key)}" data-rt-tick="${r.diedTick}" style="cursor:pointer" opacity="${lit(r) ? 1 : 0.45}"><title>${esc(`${r.name} fell ${fmtTick(r.diedTick)}${r.diedHow ? `: ${r.diedHow}` : ''}`)}</title>`
        + `<circle cx="${x + 7}" cy="${y}" r="9" fill="transparent"/><text x="${x + 2}" y="${y + 4.5}" font-size="13" fill="${FALL}" font-weight="bold">✗</text></g>`;
      if (r.heir && yOf.has(r.heir.key)) {
        const hy = yOf.get(r.heir.key);
        const heirName = rows.find((x2) => x2.key === r.heir.key)?.name ?? '';
        fore += `<g data-rt-key="${esc(r.heir.key)}" data-rt-tick="${r.diedTick}" style="cursor:pointer" opacity="${lit(r) ? 1 : 0.45}"><title>${esc(`${r.name}'s thread carries on in ${heirName}, ${r.heir.why}`)}</title>`
          + `<path d="M${x + 12},${y} C${x + 32},${y} ${x + 12},${hy} ${x + 32},${hy}" fill="none" stroke="${FALL}" stroke-width="1.3" stroke-dasharray="4 3"/>`
          + `<path d="M${x + 12},${y} C${x + 32},${y} ${x + 12},${hy} ${x + 32},${hy}" fill="none" stroke="transparent" stroke-width="10"/></g>`;
      }
    } else {
      const last = pts[pts.length - 1];
      fore += `<text x="${xOf(end) + 6}" y="${y + 4}" font-size="11" font-family="monospace" fill="${INK}">${last.n}</text>`;
    }
  }
  const mx = xOf(mark);
  const right = axis ? xv(ax.to) : xOf(end);
  const fade = `<rect class="rt-fade" x="${mx}" y="${TOP - 4}" width="${Math.max(0, right - mx + RIGHT)}" height="${H - 12 - TOP}" fill="#f4ecd8" opacity="0.62" pointer-events="none"${mark < end ? '' : ' visibility="hidden"'}/>`;
  const line = `<line class="rt-mark" x1="${mx}" x2="${mx}" y1="${TOP - 4}" y2="${H - 16}" stroke="#231b13" stroke-width="2" pointer-events="none"/>`;
  // The axis, for moveTreeMark: values ax.from..ax.to drawn at x LEFT..width - RIGHT; the tree ends at `right`.
  const data = `data-v0="${ax.from}" data-v1="${ax.to}" data-x0="${LEFT}" data-x1="${width - RIGHT}" data-end="${right}"`;
  return `<svg class="rt-svg" viewBox="0 0 ${width} ${H}" width="100%" role="img" aria-label="The tree of realms" ${data}>${back}${bands}${fore}${fade}${line}</svg>`;
}

/**
 * Move the moment line (and the fade after it) on every tree inside `container`, without redrawing:
 * `value` is on the trees' axis (a tick of the world by default, a wall-clock ms in the archipelago).
 */
export function moveTreeMark(container, value) {
  for (const svg of container?.querySelectorAll?.('svg.rt-svg') ?? []) {
    const v0 = Number(svg.dataset.v0), v1 = Number(svg.dataset.v1), x0 = Number(svg.dataset.x0), x1 = Number(svg.dataset.x1), endX = Number(svg.dataset.end);
    const x = Math.min(endX, Math.max(x0, x0 + ((value - v0) / Math.max(1, v1 - v0)) * (x1 - x0)));
    const line = svg.querySelector('.rt-mark');
    const fade = svg.querySelector('.rt-fade');
    line?.setAttribute('x1', x);
    line?.setAttribute('x2', x);
    if (fade) {
      fade.setAttribute('x', x);
      fade.setAttribute('width', Math.max(0, endX - x + (Number(svg.viewBox.baseVal.width) - x1)));
      fade.setAttribute('visibility', x < endX - 0.5 ? 'visible' : 'hidden');
    }
  }
}

/** The key under the tree: what thickness, stems, falls, threads and ticks mean. */
export function renderRealmTreeKey({ maxN = 17 } = {}) {
  const sw = (svg, w = 64) => `<svg width="${w}" height="26" viewBox="0 0 ${w} 26" aria-hidden="true">${svg}</svg>`;
  const band = sw(`<polygon points="2,11 22,10 42,7 62,4 62,22 42,19 22,16 2,15" fill="#8a7bb8" stroke="rgba(35,27,19,0.35)"/>`);
  const ticks = sw(`<rect x="2" y="8" width="60" height="10" fill="#8a7bb8"/><line x1="16" x2="16" y1="5" y2="21" stroke="#231b13" opacity="0.6"/><line x1="30" x2="30" y1="5" y2="21" stroke="#231b13" opacity="0.6"/><line x1="49" x2="49" y1="5" y2="21" stroke="#231b13" opacity="0.6"/>`);
  const stem = (dotted) => sw(`<rect x="2" y="2" width="60" height="7" fill="#c9a23a"/><path d="M20,5 C30,5 10,20 24,20" fill="none" stroke="${INK}" stroke-width="1.6" ${dotted ? 'stroke-dasharray="1.5 2.5"' : ''}/><circle cx="20" cy="5" r="3.2" fill="${dotted ? '#faf4e6' : INK}" stroke="${INK}" stroke-width="1.4"/><rect x="24" y="17" width="38" height="6" fill="#5fa86b"/>`);
  const fall = sw(`<rect x="2" y="9" width="30" height="8" fill="#5fa86b"/><text x="33" y="18" font-size="13" fill="${FALL}" font-weight="bold">✗</text>`);
  const thread = sw(`<rect x="2" y="2" width="26" height="7" fill="#5fa86b"/><text x="27" y="10" font-size="11" fill="${FALL}" font-weight="bold">✗</text><path d="M36,5 C52,5 36,20 52,20" fill="none" stroke="${FALL}" stroke-width="1.3" stroke-dasharray="4 3"/><rect x="50" y="17" width="12" height="6" fill="#c0573e"/>`);
  const item = (pic, text) => `<div class="rt-key-item">${pic}<span>${text}</span></div>`;
  return `<div class="rt-key">
    ${item(band, `<strong>A realm</strong>, left to right through time. Its thickness is the provinces it held that hour: a thread is one or two, full thickness ${maxN}.`)}
    ${item(ticks, '<strong>A new ruler</strong> takes the throne at each tick (hover for the name and epithet).')}
    ${item(stem(false), '<strong>Rebellion</strong>: a realm breaks away from its parent.')}
    ${item(stem(true), '<strong>Partition</strong>: a realm is cut away from its parent, at a weak succession or because it grew too big.')}
    ${item(fall, '<strong>A fall</strong>: its last province is gone.')}
    ${item(thread, '<strong>Its thread</strong> carries on in another realm: an offshoot, or the realm that took most of its land.')}
    <p class="mono-meta rt-key-note">Founders are listed in the order they were born, each with its offshoots indented under it. Click any realm, stem, fall or thread to open the realm at that moment; after the scrubbed moment the tree is faded.</p>
  </div>`;
}
