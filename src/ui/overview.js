// Tiny Civilizations — the overview (the UI overhaul of 2026-12-07, history.md): the map leads, scrubbable
// over the world's ages; a bubble on a province; the right column shows the world, or one realm,
// at the scrubbed moment. Everything here is read from a history rebuilt from seed + tape
// (buildWorldHistory); the live state stays in the Workshop.

import { FACTION_COUNT, REGION_COUNT, EventType, FactionAliveFlags } from '../sim/constants.js';
import { buildIslandMesh, pickRegionAt, renderIslandMap, computeMapDiff } from '../map/voronoi.js';
import { getRegionName, getTraitName } from '../chronicler/names.js';
import { buildBiography } from '../chronicler/biography.js';
import { buildLongView, shortRealmName } from '../chronicler/long_view.js';
import { renderWarsSvg, realmColor } from './history.js';
import { renderAgesRibbon } from './long_view.js';
import { createTimelapseStateProxy } from './timelapse.js';
import { buildAllSagas } from '../chronicler/saga.js';
import { layoutRealmTree, renderRealmTreeSvg, renderRealmTreeKey, moveTreeMark, TREE_LEFT, TREE_RIGHT } from './realm_tree.js';
import { renderSagaHtml, trackSagaFolds } from './saga_view.js';

const TICKS_PER_DAY = 2880;
const CAPTURE = new Set([EventType.PROVINCE_CAPTURED, EventType.CAPITAL_SACKED]);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// --- Pure helpers (tested in tests/overview.test.js) -----------------------------------------

/** The last frame at or before `tick` (frames are in tick order). */
export function frameIndexAt(frames, tick) {
  let lo = 0, hi = frames.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].tick <= tick) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The morning paper out at `tick`: the last edition printed at or before it, or -1. */
export function editionIndexAt(editions, tick) {
  let idx = -1;
  for (let i = 0; i < editions.length; i++) if (editions[i].tick <= tick) idx = i; else break;
  return idx;
}

/** The realm key of a slot in frame `fi`, or null for no realm. */
export function frameRealmKey(frame, slot) {
  return slot < FACTION_COUNT ? `${slot}:${frame.nameSeeds[slot] >>> 0}` : null;
}

/**
 * A province at frame `fi`: who holds it and since when (to the hour; null = since the founding),
 * how many times it has changed hands so far (hour by hour, as the Long View's churn counts),
 * and the last war capture there.
 */
export function provinceFacts(history, r, fi) {
  const fr = history.frames;
  const owner = fr[fi].owners[r];
  const key = frameRealmKey(fr[fi], owner);
  let j = fi;
  while (j > 0 && fr[j - 1].owners[r] === owner && frameRealmKey(fr[j - 1], owner) === key) j--;
  let changes = 0;
  for (let k = 1; k <= fi; k++) if (fr[k].owners[r] !== fr[k - 1].owners[r]) changes++;
  const t = fr[fi].tick;
  let lastCapture = null;
  for (const e of history.events) if (CAPTURE.has(e.eventType) && e.regionId === r && e.tick <= t) lastCapture = e;
  return { owner, key, heldSince: j === 0 ? null : fr[j].tick, changes, lastCapture };
}

/** A realm's provinces at frame `fi` and a day before: { n, before, dir: 'rising'|'falling'|'steady'|null }. */
export function realmTrend(history, key, fi) {
  const n = history.power[fi]?.prov?.[key] ?? 0;
  const t = history.frames[fi].tick;
  if (t < TICKS_PER_DAY) return { n, before: null, dir: null };
  const before = history.power[frameIndexAt(history.frames, t - TICKS_PER_DAY)]?.prov?.[key] ?? 0;
  return { n, before, dir: n > before ? 'rising' : n < before ? 'falling' : 'steady' };
}

// --- The view --------------------------------------------------------------------------------

/**
 * @param {object} o
 * @param {(key: string|null) => void} o.onFollow   follow a realm (the dashboard keeps it)
 * @param {(tick: number, isNow: boolean) => void} o.onMoment  the scrubbed moment changed
 * @param {() => void} o.onUpdate   rebuild the history up to the live world
 */
export function createOverview({ onFollow = () => {}, onMoment = () => {}, onUpdate = () => {}, onOpenLane = () => {} } = {}) {
  const $ = (id) => document.getElementById(id);
  const S = {
    h: null, lineage: null, view: null, mesh: null, clock: null, worldKey: null,
    fi: 0, sinceTick: null, sinceFi: 0, mode: 'owners', region: -1, realmKey: null, followKey: null,
    selectedAge: -1, timer: null, open: { traits: false },
    // The other islands' ports on this one, at a tick (tasks.md 0.4; set when an archipelago is loaded):
    // (tick) => [{ region, color, name, laneId, landed, broke }]
    portsAt: null,
    // The tree of realms and the sagas (0.6), built once per world; a chapter shown on the tree; the open
    // realm's folds (which chapters, The Line), kept across redraws.
    tree: null, sagas: null, epithets: null, span: null, gen: 0, treeSig: null,
    saga: { key: null, open: null, lineOpen: false },
  };

  const frames = () => S.h.frames;
  // The archipelago view is showing instead (0.4): leave the shared header and the wars card alone.
  const hidden = () => Boolean($('ov-workspace')?.hidden);
  const last = () => frames().length - 1;
  const tickAt = (fi) => frames()[fi].tick;
  const fmt = (t) => S.clock.formatTickTime(t);
  const dayLabel = (t) => `Day ${Math.floor(Math.max(0, t - 1) / TICKS_PER_DAY) + 1}`;
  const label = (t) => `${dayLabel(t)} · ${fmt(t)}`;
  const keyAt = (fi, slot) => frameRealmKey(frames()[fi], slot);
  const realmOf = (key) => S.h.realms.find((r) => r.key === key);
  const nameOf = (key) => S.lineage.realms.get(key)?.name ?? realmOf(key)?.name ?? 'an unknown realm';
  const colorOf = (key) => realmColor(realmOf(key));
  const swatch = (key) => `<span class="ov-swatch" style="background:${colorOf(key)}"></span>`;
  const realmLink = (key, text = nameOf(key)) => `<button type="button" class="lv-link" data-ov-realm="${esc(key)}">${esc(text)}</button>`;
  const at = (tick) => frameIndexAt(frames(), tick);

  function slotOf(key, fi) {
    if (!key) return -1;
    const [slot, seed] = key.split(':').map(Number);
    return (frames()[fi].nameSeeds[slot] >>> 0) === seed && (S.h.power[fi]?.prov?.[key] ?? 0) > 0 ? slot : -1;
  }

  function actorName(f, tick) {
    if (f >= FACTION_COUNT) return f >= 0xf0 && f !== 0xff ? 'a foreign island' : 'rebels';
    return shortRealmName(nameOf(keyAt(Math.min(last(), at(tick) + 1), f)));
  }

  function trendHtml(key, fi) {
    const tr = realmTrend(S.h, key, fi);
    const n = `${tr.n} province${tr.n === 1 ? '' : 's'}`;
    if (!tr.dir) return n;
    return `${n}, <span class="ov-${tr.dir}">${tr.dir}</span> <span class="mono-meta">(${tr.before} a day before)</span>`;
  }

  // --- The map -------------------------------------------------------------------------------
  function drawMap() {
    const canvas = $('ov-map');
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    if (!S.h) {
      ctx.fillStyle = '#0f1c2b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const churn = S.mode === 'churn';
    const fi = churn ? last() : S.fi;
    const frame = frames()[fi];
    const view = createTimelapseStateProxy(S.h.state, frame);
    let regionFill = null;
    let mapDiff = null;
    if (churn) {
      const max = Math.max(1, ...S.view.churn);
      regionFill = (r) => {
        if (S.view.churn[r] === 0) return '#f3ecdc';
        const f = Math.sqrt(S.view.churn[r] / max);
        const mix = (a, b) => Math.round(a + (b - a) * f);
        return `rgb(${mix(236, 120)}, ${mix(200, 28)}, ${mix(140, 22)})`;
      };
    } else if (S.sinceTick !== null && S.fi > S.sinceFi) {
      mapDiff = computeMapDiff(frames()[S.sinceFi].owners, view);
    }
    renderIslandMap(ctx, S.mesh, view, {
      width: canvas.width, height: canvas.height, showLabels: false, regionFill, mapDiff,
      selectedRegionId: S.region, selectedFactionId: churn ? -1 : slotOf(S.realmKey, fi),
    });
    // Ports (0.4): where each other island's ships come ashore now, a dot in that island's colour.
    if (S.portsAt && !churn) {
      const k = canvas.width / 1000;
      for (const p of S.portsAt(tickAt(fi))) {
        const cell = S.mesh.cells.find((c) => c.regionId === p.region);
        if (!cell) continue;
        ctx.beginPath();
        ctx.arc(cell.x * k, cell.y * k, 11 * k * 1.1, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#0a131c';
        ctx.stroke();
      }
    }

    const counts = new Map();
    for (let r = 0; r < REGION_COUNT; r++) {
      const o = frame.owners[r];
      if (o < FACTION_COUNT) counts.set(o, (counts.get(o) ?? 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([slot, n]) => `${shortRealmName(nameOf(keyAt(fi, slot)))} ${n}`);
    $('ov-caption').textContent = churn
      ? `The whole life: palest never changed hands (${S.view.churn.filter((n) => n === 0).length}), deepest red ${Math.max(...S.view.churn)} times`
      : `Largest: ${top.join(', ')}`;
    $('ov-key').textContent = mapDiff
      ? `Hatched: ${mapDiff.flippedCount} province${mapDiff.flippedCount === 1 ? '' : 's'} changed hands since your last visit (${fmt(S.sinceTick)})`
      : S.sinceTick !== null && !churn ? `Before your last visit (${fmt(S.sinceTick)}): nothing hatched` : '';
  }

  // --- The time strip ------------------------------------------------------------------------
  function renderStrip() {
    const el = $('ov-strip');
    if (!S.h) { el.innerHTML = ''; return; }
    el.innerHTML = renderAgesRibbon(S.view, S.h, { selectedAge: S.selectedAge, followKey: S.followKey });
    const ages = el.querySelector('.lv-ages');
    const end = Math.max(1, S.view.endTick);
    if (S.sinceTick !== null) {
      const left = (S.sinceTick / end) * 100;
      ages.insertAdjacentHTML('beforeend', `<div class="ov-since" style="left:${left}%;width:${100 - left}%" title="Since your last visit"></div>`);
    }
    ages.insertAdjacentHTML('beforeend', '<div class="ov-head" id="ov-head"></div>');
    placeHead();
  }

  function placeHead() {
    const head = $('ov-head');
    if (head) head.style.left = `${(tickAt(S.fi) / Math.max(1, S.view.endTick)) * 100}%`;
    const scrub = $('ov-scrub');
    scrub.max = String(last());
    scrub.value = String(S.fi);
    playLabel();
  }

  // --- The bubble ----------------------------------------------------------------------------
  function renderBubble() {
    const b = $('ov-bubble');
    if (!S.h || S.region < 0) { b.hidden = true; return; }
    const r = S.region;
    const fi = S.mode === 'churn' ? last() : S.fi;
    const p = provinceFacts(S.h, r, fi);
    const place = getRegionName(S.h.state.getWorldSeed(), r);
    const held = p.key
      ? `held by ${swatch(p.key)}${realmLink(p.key, shortRealmName(nameOf(p.key)))} ${p.heldSince === null ? 'since the founding' : `since ${esc(fmt(p.heldSince))}`}`
      : 'held by no realm';
    const churnLine = S.mode === 'churn' ? `changed hands ${S.view.churn[r]} times in all` : `changed hands ${p.changes} time${p.changes === 1 ? '' : 's'} so far`;
    const e = p.lastCapture;
    const lastLine = e ? `last taken ${esc(fmt(e.tick))}, by ${esc(actorName(e.actorA, e.tick))} from ${esc(actorName(e.actorB, e.tick))}` : 'never taken in war';
    let realm = '';
    if (p.key) {
      const st = frames()[fi].realmStats?.[p.key];
      realm = `<hr><p>${swatch(p.key)}<strong>${esc(nameOf(p.key))}</strong></p>
        <p>${trendHtml(p.key, fi)}${st ? ` · ${esc(st.monarch)}` : ''}</p>
        <div class="ov-actions">${realmLink(p.key, 'Open realm')}
          ${S.followKey === p.key ? '<span class="mono-meta">following</span>' : `<button type="button" class="lv-link" data-ov-follow="${esc(p.key)}">Follow</button>`}</div>`;
    }
    const ports = S.portsAt && S.mode !== 'churn' ? S.portsAt(tickAt(fi)).filter((x) => x.region === r) : [];
    const portLines = ports.map((x) => `<p><span class="ov-swatch" style="background:${x.color};border-radius:50%"></span>Port for <strong>${esc(x.name)}</strong> now: ${x.landed} landing${x.landed === 1 ? '' : 's'} here so far, ${x.broke} broke through. <button type="button" class="lv-link" data-ov-lane="${esc(x.laneId)}">See the lane</button></p>`).join('');
    b.innerHTML = `<button type="button" class="ov-x" data-ov-act="close-bubble" aria-label="Close">×</button>
      <p><strong>${esc(place)}</strong></p><p>${held}; ${churnLine}; ${lastLine}.</p>${portLines ? `<hr>${portLines}` : ''}${realm}`;
    b.hidden = false;
    // Beside the province, flipped to its left on the right half of the map.
    const cell = S.mesh.cells[r];
    const wrap = b.parentElement.getBoundingClientRect();
    const x = (cell.x / 1000) * wrap.width;
    const y = (cell.y / 1000) * wrap.height;
    const right = x < wrap.width * 0.55;
    b.style.left = right ? `${x + 18}px` : 'auto';
    b.style.right = right ? 'auto' : `${wrap.width - x + 18}px`;
    b.style.top = `${Math.max(6, Math.min(wrap.height - b.offsetHeight - 6, y - 24))}px`;
  }

  // --- The right column ----------------------------------------------------------------------
  function bar(text, val, maxAbs) {
    const pct = Math.min(50, Math.round((Math.abs(val) / maxAbs) * 50));
    const neg = val < 0;
    return `<div class="bar-row"><span>${esc(text)}</span><div class="bar-track"><div class="bar-midline"></div>
      <div class="bar-fill ${neg ? 'negative' : ''}" style="left:${neg ? 50 - pct : 50}%;width:${pct}%"></div></div>
      <span style="text-align:right">${val > 0 ? `+${val}` : val}</span></div>`;
  }

  function topBlock() {
    const a = S.view.ages[S.selectedAge];
    if (a) {
      const great = a.great.map((g) => `<li><button type="button" class="lv-link" data-ov-tick="${g.tick}">${esc(fmt(g.tick))}</button> ${esc(g.text)}</li>`).join('');
      return `<section class="card"><div class="card-header"><h2>${esc(a.title)}</h2>
        <button type="button" class="lv-link" data-ov-act="unage">${S.view.since ? 'since your last visit' : 'close'}</button></div>
        <div class="mono-meta">day ${a.fromDay}${a.toDay > a.fromDay ? `-${a.toDay}` : ''}${a.ongoing ? ', now' : ''}</div>
        <p>${esc(a.story.join(' '))}</p>${great ? `<ul class="lv-great">${great}</ul>` : ''}</section>`;
    }
    const since = S.view.since;
    if (!since) {
      return `<section class="card"><div class="card-header"><h2>Your first visit to this world</h2></div>
        <p class="mono-meta">Next time, this says what changed since now. Click an age on the strip for its story.</p></section>`;
    }
    return `<section class="card"><div class="card-header"><h2>Since your last visit</h2><span class="mono-meta">${esc(since.when)}</span></div>
      <ul class="brief-list">${since.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
      <div class="mono-meta">Click an age on the strip for its story.</div></section>`;
  }

  function worldBlocks() {
    const recs = S.view.records.map((r, i) => `<li><span class="lv-rec-label">${esc(r.label)}</span><button type="button" class="lv-link" data-ov-rec="${i}">${esc(r.text)}</button></li>`).join('');
    return `<section class="card"><div class="card-header"><h2>Records</h2><span class="mono-meta">the whole life · ${S.view.realmsAlive} realms alive of ${S.view.realmsEver} · ${S.view.wars} wars</span></div>
      <ul class="lv-records">${recs}</ul></section>`;
  }

  // A realm's biography (its moments and their causes), built once per realm per world.
  function bioOf(key) {
    S.bios ??= new Map();
    if (!S.bios.has(key)) S.bios.set(key, buildBiography(key, S.h, S.lineage, { fmtTick: fmt }));
    return S.bios.get(key);
  }

  // A fold of the realm panel; its open state is kept across redraws (data-ov-fold, S.open).
  const fold = (id, title, body) => `<details data-ov-fold="${id}"${S.open[id] ? ' open' : ''}><summary><h4 class="gazette-section-title">${title}</h4></summary>${body}</details>`;

  // The realm panel, saga first (0.6 review round 1): the realm at this moment in one line, then its saga,
  // then its numbers, wars and biggest moments folded away. The tree lights its branch.
  function realmBlock() {
    const key = S.realmKey;
    const r = S.lineage.realms.get(key);
    const fi = S.fi;
    const t = tickAt(fi);
    const st = frames()[fi].realmStats?.[key];
    const color = colorOf(key);
    const bio = bioOf(key);
    const following = S.followKey === key;
    const fallen = r && r.diedTick !== null;
    const head = `<div class="ov-realm-head"><h2 class="realm-bio-name" style="color:${color}">${esc(nameOf(key))}${fallen ? ' <span class="mono-meta">(fallen)</span>' : ''}</h2>
      <span>${following ? '<span class="mono-meta">following</span>' : `<button type="button" class="btn btn-parchment" data-ov-follow="${esc(key)}">Follow</button>`}
      <button type="button" class="btn btn-parchment" data-ov-act="close-realm" title="Back to the whole island">×</button></span></div>`;
    const family = [bio?.parent ? `born out of <strong>${esc(bio.parent)}</strong>` : '', bio?.children?.length ? `parent of <strong>${bio.children.map(esc).join('</strong>, <strong>')}</strong>` : '']
      .filter(Boolean).join(' · ');

    let now, numbers = '';
    if (st && (S.h.power[fi]?.prov?.[key] ?? 0) > 0) {
      const pills = [];
      if (st.flags & FactionAliveFlags.HEGEMON) pills.push('<span class="era-pill hegemon">HEGEMON</span>');
      if (st.flags & FactionAliveFlags.GOLDEN_AGE) pills.push('<span class="era-pill golden">GOLDEN AGE</span>');
      if (st.flags & FactionAliveFlags.HEROIC_AGE) pills.push('<span class="era-pill heroic">HEROIC AGE</span>');
      if (st.flags & FactionAliveFlags.DARK_AGE) pills.push('<span class="era-pill dark">DARK AGE</span>');
      const kv = (k, v) => `<div class="kv-item"><span class="kv-label">${k}</span><span class="kv-val">${v}</span></div>`;
      now = `<p class="ov-realm-now">${trendHtml(key, fi)} · <strong>${esc(st.monarch)}</strong> <span class="mono-meta">age ${st.rulerAge}/${st.rulerMaxAge}</span>${pills.join('')}</p>`;
      numbers = fold('numbers', 'Its numbers at this moment', `<div class="kv-grid">${kv('Treasury', `${st.treasury}g`)}${kv('Manpower', st.manpower)}${kv('Tech / Renown', `T${st.tech} / ${st.renown}`)}${kv('Legitimacy', st.legitimacy)}
          ${kv('Decadence', st.decadence)}${kv('War Exhaustion', st.warExhaustion)}${kv('Era Score', st.eraScore)}${kv('Generation', st.gen)}</div>
        <div class="mono-meta realm-stats">${bio ? `the whole life: peak ${bio.stats.peakProvinces} prov · ${bio.stats.wars} wars · took ${bio.stats.took} · lost ${bio.stats.lost} · ${bio.stats.risings} risings · ${bio.stats.relics} relics · ${bio.stats.landmarks} landmarks` : ''}</div>
        <details class="ov-fold ov-traits" data-ov-fold="traits"${S.open.traits ? ' open' : ''}><summary><h4 class="gazette-section-title">Traits (-100..+100)</h4></summary>
          ${st.traits.map((v, i) => bar(getTraitName(i), v, 100)).join('')}</details>`);
    } else {
      const unborn = r && r.bornTick > t;
      now = `<p class="ov-realm-now mono-meta">At ${esc(label(t))} this realm ${unborn ? `is not yet born (born ${esc(fmt(r.bornTick))})` : fallen ? `has fallen (${esc(fmt(r.diedTick))}${r.diedHow ? `, ${esc(r.diedHow)}` : ''})` : 'holds nothing'}.</p>`;
    }

    const follow = following && S.view.follow
      ? `<h4 class="gazette-section-title">Your Realm, now</h4><ul class="brief-list">${S.view.follow.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
         ${S.view.follow.heir ? `<button type="button" class="btn btn-parchment" data-ov-follow="${esc(S.view.follow.heir.key)}">Follow ${esc(shortRealmName(nameOf(S.view.follow.heir.key)))}</button>` : ''}`
      : '';
    if (S.saga.key !== key) Object.assign(S.saga, { key, open: null, lineOpen: false }); // trackSagaFolds holds S.saga
    const saga = renderSagaHtml(S.sagas?.get(key), { open: S.saga.open, lineOpen: S.saga.lineOpen, spanFrom: S.span?.key === key ? S.span.from : null, atTick: t });
    const moments = (bio?.moments ?? []).map((m) => `<li><button type="button" class="lv-link" data-ov-tick="${m.tick}">${esc(m.when)}</button> <strong>${esc(m.text)}</strong>${
      m.chain.length ? `<details class="realm-chain"><summary>How it came to this (${m.chain.length})</summary><ol class="chain-list">${m.chain.map((c) => `<li><span class="mono-meta">[${esc(c.when)}]</span> ${esc(c.text)}</li>`).join('')}</ol></details>` : ''
    }${m.why ? `<div class="why-card"><ul class="brief-list">${m.why.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}</li>`).join('');
    const myWars = S.h.wars.filter((w) => (w.aKey === key || w.bKey === key) && w.start <= t);
    const atWar = myWars.filter((w) => w.end === null || w.end > t).length;
    const wars = myWars.map((w) => {
      const foe = w.aKey === key ? w.b : w.a;
      const live = w.end === null || w.end > t;
      return `<li><button type="button" class="lv-link" data-ov-tick="${w.start}">${esc(fmt(w.start))}</button> v ${esc(shortRealmName(foe))}: ${live ? '<strong>at war at this moment</strong>' : `peace ${esc(fmt(w.end))}`}, ${w.captures} taken</li>`;
    }).reverse().join('');

    return `<section class="card">${head}${family ? `<div class="mono-meta">${family}</div>` : ''}
      ${now}${follow}
      ${saga}
      <div class="ov-realm-folds">
        ${numbers}
        ${fold('wars', `Its wars, to this moment (${myWars.length}${atWar ? `, ${atWar} at war now` : ''})`, `<ul class="brief-list">${wars || '<li class="mono-meta">None yet.</li>'}</ul>`)}
        ${fold('moments', `Its biggest moments (${bio?.moments?.length ?? 0})`, `<ul class="brief-list">${moments || '<li class="mono-meta">Nothing yet the chroniclers would call big.</li>'}</ul>`)}
      </div>
    </section>`;
  }

  function renderSide() {
    const el = $('ov-side');
    if (!S.h) return;
    const realm = S.realmKey && S.lineage.realms.has(S.realmKey) ? S.realmKey : null;
    el.innerHTML = realm ? realmBlock() : topBlock() + worldBlocks();
    // A realm opened (or closed): the panel starts at its top; scrubbing keeps the reader's place.
    if (S.sideKey !== realm) { el.scrollTop = 0; S.sideKey = realm; }
  }

  // Every war, full width under the map and the right column; wars that don't overlap share a row.
  function renderWars() {
    const box = $('ov-wars');
    if (!box) return;
    box.hidden = !S.h || hidden();
    if (!S.h) return;
    const t = tickAt(S.fi);
    const at = S.h.wars.filter((w) => w.start <= t && (w.end === null || w.end > t)).length;
    $('ov-wars-meta').textContent = `${S.h.wars.length} war${S.h.wars.length === 1 ? '' : 's'} in all · ${at} at the line (${label(t)}) · hover a bar for its sides`;
    $('ov-wars-chart').innerHTML = renderWarsSvg(S.h, { markTick: t, width: 1600, packed: true, padLeft: TREE_LEFT, padRight: TREE_RIGHT });
  }

  // The tree of realms (0.6), full width between the map and the Wars chart, on the same time axis.
  // Drawn again only when the world, the open realm or the chapter shown changes; otherwise its line moves.
  function renderTree() {
    const box = $('ov-tree-card');
    if (!box) return;
    box.hidden = !S.h || hidden();
    if (!S.h || !S.tree) return;
    const t = tickAt(S.fi);
    const span = S.span && S.span.key === S.realmKey ? S.span : null;
    const sig = `${S.gen}|${S.realmKey}|${span ? `${span.from}-${span.to}` : ''}`;
    if (sig === S.treeSig) { moveTreeMark($('ov-tree'), t); return; }
    S.treeSig = sig;
    $('ov-tree').innerHTML = renderRealmTreeSvg(S.tree, { markTick: t, selectedKey: S.realmKey, epithets: S.epithets, fmtTick: fmt, width: 1600, span });
    const rows = S.tree.rows;
    const founders = rows.filter((r) => !r.parentKey).length;
    // Clicking down here leaves the page where it is; the open realm is named, with a way back up to it.
    const open = S.realmKey ? rows.find((r) => r.key === S.realmKey) : null;
    $('ov-tree-meta').innerHTML = `${rows.length} realms · ${founders} founder${founders === 1 ? '' : 's'}, ${rows.length - founders} born of another · ${rows.filter((r) => r.diedTick !== null).length} fell · `
      + (open ? `<button type="button" class="lv-link rt-open-note" data-ov-act="to-panel">${esc(open.short)} is open in the panel ↑</button>` : 'click a branch, a stem, a fall or a thread');
    $('ov-tree-key').innerHTML = renderRealmTreeKey({ maxN: S.tree.maxN });
  }

  function renderHeader() {
    if (hidden()) return;
    const when = $('ov-when');
    const age = $('ov-age');
    if (!S.h) { if (when) when.textContent = '…'; if (age) age.textContent = ''; return; }
    const t = tickAt(S.fi);
    if (when) when.textContent = `${label(t)}${S.fi === last() ? ' (now)' : ''}`;
    const a = S.view.ages.find((x) => t > x.from && t <= x.to) ?? S.view.ages[0];
    if (age) { age.textContent = a ? a.title : ''; age.hidden = !a; }
  }

  // --- Moments and actions -------------------------------------------------------------------
  function rebuildView() {
    S.view = buildLongView(S.h, S.lineage, { sinceTick: S.sinceTick, followKey: S.followKey, fmtTick: fmt });
  }

  function renderMoment() {
    if (!S.h) return;
    drawMap();
    placeHead();
    renderBubble();
    renderSide();
    renderTree();
    renderWars();
    renderHeader();
  }

  function renderAll() {
    renderStrip();
    renderMoment();
  }

  function scrubTo(fi) {
    if (!S.h) return;
    const prev = S.fi;
    S.fi = Math.max(0, Math.min(last(), fi));
    if (S.mode === 'churn') setMode('owners');
    renderMoment();
    if (S.fi !== prev) onMoment(tickAt(S.fi), S.fi === last());
  }

  function setMode(mode) {
    S.mode = mode;
    for (const b of document.querySelectorAll('[data-ov-mode]')) b.classList.toggle('active', b.dataset.ovMode === mode);
  }

  function stopPlay() {
    clearInterval(S.timer);
    S.timer = null;
    playLabel();
  }

  // Play runs from wherever the bar is; at now there is nothing ahead, so it starts at the last visit
  // (or the beginning) instead (designer, 2026-12-07).
  function playLabel() {
    const b = $('ov-play');
    if (!b || S.timer) return;
    b.textContent = S.h && S.fi < last() ? '▶ Play from here' : S.sinceTick !== null ? '▶ Play since your visit' : '▶ Play from the start';
  }

  function togglePlay() {
    if (!S.h) return;
    if (S.timer) { stopPlay(); return; }
    if (S.fi >= last()) scrubTo(S.sinceFi);
    $('ov-play').textContent = '❚❚ Pause';
    S.timer = setInterval(() => {
      if (S.fi >= last()) { stopPlay(); return; }
      scrubTo(S.fi + 1);
    }, 140);
  }

  function openRecord(rec) {
    if (rec.key) S.realmKey = rec.key;
    if (rec.regionId !== undefined) S.region = rec.regionId;
    if (rec.regions) { S.region = -1; setMode('churn'); renderMoment(); return; }
    if (rec.tick !== undefined) { stopPlay(); scrubTo(at(rec.tick)); } else renderMoment();
  }

  function onClick(ev) {
    if (!S.h) return;
    const el = ev.target.closest('[data-chap-from],[data-rt-key],[data-ov-act],[data-ov-tick],[data-age],[data-tick],[data-ov-rec],[data-ov-realm],[data-ov-follow],[data-ov-lane]');
    if (!el) return;
    const d = el.dataset;
    // A chapter of the saga: the map and the tree go to its end, its stretch shaded on the tree.
    if (d.chapFrom !== undefined) {
      ev.preventDefault();
      S.span = { key: S.realmKey, from: Number(d.chapFrom), to: Number(d.chapTo), label: d.chapLabel };
      stopPlay();
      scrubTo(at(Number(d.chapTo)));
      return;
    }
    // The tree: a branch opens its realm; a stem, a fall or a thread also moves the moment there.
    if (d.rtKey !== undefined) {
      if (S.realmKey !== d.rtKey) S.span = null;
      S.realmKey = d.rtKey;
      if (d.rtTick !== undefined) { stopPlay(); scrubTo(at(Number(d.rtTick))); } else { drawMap(); renderSide(); renderTree(); }
      return;
    }
    if (d.ovLane !== undefined) { stopPlay(); onOpenLane(d.ovLane, tickAt(S.fi)); }
    else if (d.ovAct === 'to-panel') $('ov-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (d.ovAct === 'close-bubble') { S.region = -1; drawMap(); renderBubble(); }
    else if (d.ovAct === 'close-realm') { S.realmKey = null; S.span = null; drawMap(); renderSide(); renderTree(); }
    else if (d.ovAct === 'unage') { S.selectedAge = -1; renderStrip(); renderSide(); }
    else if (d.ovFollow !== undefined) onFollow(d.ovFollow);
    else if (d.ovRealm !== undefined) { if (S.realmKey !== d.ovRealm) S.span = null; S.realmKey = d.ovRealm; drawMap(); renderSide(); renderTree(); }
    else if (d.age !== undefined) { S.selectedAge = Number(d.age) === S.selectedAge ? -1 : Number(d.age); renderStrip(); renderSide(); }
    else if (d.ovRec !== undefined) openRecord(S.view.records[Number(d.ovRec)]);
    else {
      const tick = Number(d.ovTick ?? d.tick);
      if (Number.isFinite(tick)) { stopPlay(); scrubTo(at(tick)); }
    }
  }

  function wire() {
    const scrub = $('ov-scrub');
    scrub?.addEventListener('input', () => { stopPlay(); scrubTo(Number(scrub.value)); });
    $('ov-play')?.addEventListener('click', togglePlay);
    $('ov-now')?.addEventListener('click', () => { stopPlay(); if (S.h) scrubTo(last()); });
    $('ov-update')?.addEventListener('click', () => onUpdate());
    for (const b of document.querySelectorAll('[data-ov-mode]')) {
      b.addEventListener('click', () => { setMode(b.dataset.ovMode); renderMoment(); });
    }
    $('ov-map')?.addEventListener('click', (ev) => {
      if (!S.h) return;
      const rect = ev.currentTarget.getBoundingClientRect();
      const r = pickRegionAt(S.mesh, ((ev.clientX - rect.left) / rect.width) * 1000, ((ev.clientY - rect.top) / rect.height) * 1000);
      S.region = r === S.region ? -1 : r;
      drawMap();
      renderBubble();
    });
    for (const id of ['ov-left', 'ov-side', 'ov-tree-card']) $(id)?.addEventListener('click', onClick);
    trackSagaFolds($('ov-side'), S.saga);
    $('ov-strip')?.addEventListener('keydown', (e) => {
      const age = e.target.closest?.('[data-age]');
      if (age && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); age.click(); }
    });
    // A folded section keeps its state across re-renders ("toggle" does not bubble).
    $('ov-side')?.addEventListener('toggle', (ev) => {
      const f = ev.target?.dataset?.ovFold;
      if (f) S.open[f] = ev.target.open;
    }, true);
    window.addEventListener('resize', () => renderBubble());
  }

  wire();
  stopPlay();
  drawMap();

  return {
    /**
     * Show a world's history. The same world again (a rebuild) keeps the open realm, the province
     * and the mode; either way the scrubber goes to now.
     */
    setWorld({ history, lineage, clock, sinceTick = null, followKey = null, worldKey = null }) {
      stopPlay();
      const same = worldKey !== null && worldKey === S.worldKey;
      Object.assign(S, { h: history, lineage, clock, worldKey, followKey, sinceTick });
      S.mesh = buildIslandMesh(history.state);
      S.fi = last();
      S.sinceFi = sinceTick !== null ? at(sinceTick) : 0;
      if (!same) {
        S.realmKey = followKey;
        S.region = -1;
        S.selectedAge = -1;
        setMode('owners');
      } else if (S.realmKey && !lineage.realms.has(S.realmKey)) {
        S.realmKey = null;
      }
      rebuildView();
      if (S.selectedAge >= S.view.ages.length) S.selectedAge = -1;
      S.tree = layoutRealmTree(history, lineage);
      S.bios = new Map();
      ({ sagas: S.sagas, epithets: S.epithets } = buildAllSagas({ history, lineage, fmtTick: fmt, sinceTick, view: S.view }));
      S.gen++;
      if (!same) S.span = null;
      this.setStatus('');
      stopPlay();
      renderAll();
      onMoment(tickAt(S.fi), true);
    },
    /** Follow a realm (or none): its line on the strip, "your realm" in its panel, which opens. */
    setFollow(key) {
      S.followKey = key || null;
      if (!S.h) return;
      if (key && S.lineage.realms.has(key)) S.realmKey = key;
      rebuildView();
      renderAll();
    },
    /** No history: an empty map and a message. */
    clear(message = '') {
      stopPlay();
      Object.assign(S, { h: null, lineage: null, view: null, worldKey: null, region: -1, realmKey: null, selectedAge: -1, tree: null, sagas: null, epithets: null, span: null, treeSig: null });
      drawMap();
      renderStrip();
      renderBubble();
      renderHeader();
      renderTree();
      renderWars();
      $('ov-side').innerHTML = '';
      $('ov-caption').textContent = '';
      $('ov-key').textContent = '';
      $('ov-update').hidden = true;
      this.setStatus(message);
    },
    setStatus(message) {
      const el = $('ov-status');
      if (!el) return;
      el.textContent = message;
      el.hidden = !message;
    },
    /** The live world's tick: offer to rebuild once it is an hour or more past the history. */
    setLiveTick(tick) {
      const btn = $('ov-update');
      if (!btn) return;
      const ahead = S.h ? tick - S.h.tick : 0;
      btn.hidden = !S.h || ahead < 120;
      if (!btn.hidden) btn.textContent = `Update: the world has moved on ${Math.floor(ahead / 120)} h`;
    },
    toNow() { stopPlay(); if (S.h) scrubTo(last()); },
    hasWorld: () => S.h !== null,
    /** Go to a moment (the hour at or before `tick`), optionally with a province's bubble or a realm open. */
    goTo(tick, region = -1, realmKey = null) {
      if (!S.h) return;
      stopPlay();
      S.region = region;
      if (realmKey && S.lineage.realms.has(realmKey)) { if (S.realmKey !== realmKey) S.span = null; S.realmKey = realmKey; }
      scrubTo(at(tick));
    },
    /** The scrubbed moment's tick. */
    momentTick: () => (S.h ? tickAt(S.fi) : null),
    /** Other islands' ports on this one (0.4), or null for none: (tick) => [{ region, color, name, laneId, landed, broke }]. */
    setPorts(fn) {
      S.portsAt = fn;
      if (S.h) { drawMap(); renderBubble(); }
    },
  };
}
