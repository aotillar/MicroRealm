// MicroRealm — the long view on the dashboard (tasks.md 2.18): since your last visit, the ages
// as a ribbon, the map on any day (or how often each province changed hands), records, and the
// followed realm. The numbers come from src/chronicler/long_view.js; this file only draws.

import { REGION_COUNT } from '../sim/constants.js';
import { renderIslandMap } from '../map/voronoi.js';
import { createTimelapseStateProxy } from './timelapse.js';
import { realmColor } from './history.js';
import { shortRealmName, dayOf } from '../chronicler/long_view.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const W = 1000;

/** The ages as a ribbon over the whole life, great events as marks, the followed realm as a line. */
export function renderAgesRibbon(view, history, { selectedAge = -1, followKey = null } = {}) {
  const end = Math.max(1, view.endTick);
  const pct = (t) => ((t / end) * 100).toFixed(3);
  const realmByKey = new Map(history.realms.map((r) => [r.key, r]));
  const ages = view.ages.map((a, i) => {
    const w = ((a.to - a.from) / end) * 100;
    const label = a.turmoil ? 'turmoil' : shortRealmName(realmByKey.get(a.key)?.name ?? '');
    const style = `left:${pct(a.from)}%;width:${w.toFixed(3)}%;${a.turmoil ? '' : `background:${realmColor(realmByKey.get(a.key))};`}`;
    // Label only an age wide enough for it on a desktop screen; a phone clips it with an ellipsis.
    const fits = w >= label.length * 0.62 + 1;
    return `<div class="lv-age${a.turmoil ? ' is-turmoil' : ''}${i === selectedAge ? ' is-selected' : ''}" data-age="${i}" tabindex="0" role="button" style="${style}" title="${esc(`${a.title}, day ${a.fromDay}${a.toDay > a.fromDay ? `-${a.toDay}` : ''}`)}">${fits ? `<span>${esc(label)}</span>` : ''}</div>`;
  }).join('');
  // Great events: a diamond each, clickable to show the map that hour.
  const marks = view.ages.flatMap((a) => a.great).map((g) =>
    `<button type="button" class="lv-mark" data-tick="${g.tick}" style="left:${pct(g.tick)}%" title="${esc(`${g.when}: ${g.text}`)}" aria-label="${esc(`${g.when}: ${g.text}`)}"></button>`).join('');
  // The followed realm's provinces over the whole life.
  let line = '';
  if (followKey && view.follow?.series?.length > 1) {
    const top = Math.max(1, ...view.follow.series.map((p) => p.n));
    const pts = view.follow.series.map((p) => `${((p.tick / end) * 1000).toFixed(1)},${(38 - (p.n / top) * 34).toFixed(1)}`).join(' ');
    const color = realmColor(realmByKey.get(followKey)) || '#8c2d23';
    line = `<svg class="lv-follow-line" viewBox="0 0 1000 40" preserveAspectRatio="none" role="img" aria-label="${esc(view.follow.name)}: provinces over time">`
      + `<line x1="0" y1="38" x2="1000" y2="38" stroke="#b9a480" stroke-width="1" vector-effect="non-scaling-stroke"/>`
      + `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.2" vector-effect="non-scaling-stroke"/></svg>`
      + `<div class="mono-meta lv-follow-caption">${esc(view.follow.name)}: provinces, up to ${top}</div>`;
  }
  const lastDay = dayOf(Math.max(0, end - 1));
  return `<div class="lv-ribbon" role="group" aria-label="The ages of the world"><div class="lv-ages">${ages}</div><div class="lv-marks">${marks}</div></div>${line}`
    + `<div class="lv-axis mono-meta"><span>day 1</span>${view.days >= 4 ? `<span>day ${Math.round(lastDay / 2)}</span>` : ''}<span>day ${lastDay} (now)</span></div>`;
}

/** The whole long view as HTML (the map canvas is drawn after, by drawLongViewMap). */
export function renderLongViewHtml(view, history, { selectedAge = -1, followKey = null, frameIndex = 0, mapMode = 'owners', fmtTick = (t) => `day ${dayOf(t)}` } = {}) {
  const sel = view.ages[selectedAge] ?? view.ages[view.ages.length - 1];
  const since = view.since
    ? `<div class="lv-since"><h3>Since your last visit <span class="mono-meta">(${esc(view.since.when)})</span></h3><ul>${view.since.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>`
    : `<div class="lv-since"><h3>Your first visit to this world</h3><p class="mono-meta">Next time, this says what changed since now.</p></div>`;
  const age = sel
    ? `<div class="lv-age-story"><h3>${esc(sel.title)} <span class="mono-meta">day ${sel.fromDay}${sel.toDay > sel.fromDay ? `-${sel.toDay}` : ''}${sel.ongoing ? ', now' : ''}</span></h3>`
      + `<p>${esc(sel.story.join(' '))}</p>`
      + (sel.great.length ? `<ul class="lv-great">${sel.great.map((g) => `<li><button type="button" class="lv-link" data-tick="${g.tick}">${esc(g.when)}</button> ${esc(g.text)}</li>`).join('')}</ul>` : '')
      + `</div>`
    : '';
  const records = `<ul class="lv-records">${view.records.map((r) => `<li><span class="lv-rec-label">${esc(r.label)}</span>`
    + (r.tick !== undefined ? `<button type="button" class="lv-link" data-tick="${r.tick}">${esc(r.text)}</button>` : esc(r.text)) + `</li>`).join('')}</ul>`;
  let follow = '<p class="mono-meta">Pick a realm to follow in the Gazette\'s "Follow Realm" menu, or from the ages above.</p>';
  if (view.follow) {
    const heir = view.follow.heir;
    follow = `<p><strong>${esc(view.follow.name)}</strong>${view.follow.alive ? '' : ' <span class="mono-meta">(fallen)</span>'}</p><ul>${view.follow.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
      + (heir ? `<button type="button" class="btn btn-parchment lv-follow" data-key="${esc(heir.key)}">Follow ${esc(shortRealmName(history.realms.find((r) => r.key === heir.key)?.name ?? 'the heir'))}</button>` : '');
  }
  if (sel && !sel.turmoil && sel.key !== followKey && sel.key !== view.follow?.heir?.key) {
    follow += ` <button type="button" class="btn btn-parchment lv-follow" data-key="${esc(sel.key)}">Follow ${esc(shortRealmName(history.realms.find((r) => r.key === sel.key)?.name ?? ''))}</button>`;
  }
  const frames = history.frames ?? [];
  const fi = Math.max(0, Math.min(frames.length - 1, frameIndex));
  return `
    <div class="lv-top">${since}</div>
    <h4 class="gazette-section-title">The Ages <span class="mono-meta">${view.ages.length} ages over ${view.days.toFixed(view.days < 10 ? 1 : 0)} days · ${view.realmsAlive} realms alive of ${view.realmsEver} · click an age</span></h4>
    ${renderAgesRibbon(view, history, { selectedAge: view.ages.indexOf(sel), followKey })}
    ${age}
    <div class="lv-grid">
      <div class="lv-map">
        <div class="lv-map-bar">
          <button type="button" class="btn${mapMode === 'owners' ? ' active' : ''}" data-mode="owners">Who held it</button>
          <button type="button" class="btn${mapMode === 'churn' ? ' active' : ''}" data-mode="churn">How often it changed hands</button>
        </div>
        <canvas id="lv-map-canvas" width="560" height="560"></canvas>
        <input id="lv-map-scrubber" class="timelapse-scrubber" type="range" min="0" max="${Math.max(0, frames.length - 1)}" value="${fi}" ${mapMode === 'churn' ? 'disabled' : ''} aria-label="Day" />
        <div id="lv-map-caption" class="mono-meta"></div>
      </div>
      <div class="lv-side">
        <h4 class="gazette-section-title">Records</h4>
        ${records}
        <h4 class="gazette-section-title">Your Realm</h4>
        <div class="lv-follow-box">${follow}</div>
      </div>
    </div>`;
}

/** Draw the long view's map: the world at one hour, or every province by how often it changed hands. */
export function drawLongViewMap(canvas, mesh, baseView, history, view, { frameIndex = 0, mapMode = 'owners', fmtTick = (t) => `day ${dayOf(t)}`, captionEl = null } = {}) {
  const ctx = canvas?.getContext('2d');
  const frames = history.frames ?? [];
  if (!ctx || !frames.length) return;
  const frame = mapMode === 'churn' ? frames[frames.length - 1] : frames[Math.max(0, Math.min(frames.length - 1, frameIndex))];
  const max = Math.max(1, ...view.churn);
  const regionFill = mapMode === 'churn'
    ? (r) => {
      // One hue, light to dark: parchment for never, deepening to crimson for the most.
      if (view.churn[r] === 0) return '#f3ecdc';
      const f = Math.sqrt(view.churn[r] / max);
      const mix = (a, b) => Math.round(a + (b - a) * f);
      return `rgb(${mix(236, 120)}, ${mix(200, 28)}, ${mix(140, 22)})`;
    }
    : null;
  renderIslandMap(ctx, mesh, createTimelapseStateProxy(baseView, frame), {
    width: canvas.width, height: canvas.height, selectedRegionId: -1, selectedFactionId: -1, regionFill, showLabels: false,
  });
  if (!captionEl) return;
  if (mapMode === 'churn') {
    const never = view.churn.filter((n) => n === 0).length;
    captionEl.textContent = `Palest: never changed hands (${never}). Light gold to deep red: once to ${max} times, counted hour by hour over ${view.days.toFixed(0)} days.`;
    return;
  }
  const counts = new Map();
  for (let r = 0; r < REGION_COUNT; r++) {
    const o = frame.owners[r];
    if (o < 16) counts.set(o, (counts.get(o) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([slot, n]) => {
    const realm = history.realms.find((x) => x.key === `${slot}:${frame.nameSeeds?.[slot] >>> 0}`);
    return `${shortRealmName(realm?.name ?? `realm ${slot}`)} ${n}`;
  });
  captionEl.textContent = `${fmtTick(frame.tick)} · ${top.join(', ')}`;
}
