// Tiny Civilizations — a realm's saga in a side panel (tasks.md Phase 0, 0.5 approved, 0.6): the house's
// portrait, its chapters at turning points (each with a time line that shows it on the map and the
// tree), and The Line (its rulers by their deeds) folded away. The text comes from
// src/chronicler/saga.js; the one-island view and the archipelago view both draw it with this.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {object} saga  buildSaga()
 * @param {object} o
 * @param {Set<number>|null} [o.open]  chapters the reader opened or closed (indices); null: the default
 *   (new chapters, else the last two)
 * @param {number|null} [o.spanFrom]  the chapter shown on the tree (its fromTick), marked here
 * @param {boolean} [o.lineOpen]  The Line unfolded
 * @param {number|null} [o.atTick]  the scrubbed moment: its ruler is marked in The Line
 * Clickable: [data-chap-from][data-chap-to][data-chap-label] (a chapter's time line); <details> carry
 * data-chap="i" and data-saga-fold="line" so the caller can keep their open state across redraws.
 */
export function renderSagaHtml(saga, { open = null, spanFrom = null, lineOpen = false, atTick = null } = {}) {
  if (!saga) return '';
  const nNew = saga.chapters.filter((c) => c.isNew).length;
  const last = saga.chapters.length - 1;
  const chapters = saga.chapters.map((c, i) => {
    const isOpen = open ? open.has(i) : nNew ? c.isNew : i >= last - 1;
    const cls = ['rt-ch', c.dir > 0 ? 'dir-up' : c.dir < 0 ? 'dir-down' : '', c.isNew ? 'is-new' : '', spanFrom === c.fromTick ? 'is-span' : ''].filter(Boolean).join(' ');
    return `<details class="${cls}" data-chap="${i}"${isOpen ? ' open' : ''}>
      <summary><h4>${esc(c.n)}. ${esc(c.title)}</h4>${c.isNew ? '<span class="rt-new">new since your visit</span>' : ''}<button type="button" class="lv-link rt-sub" data-chap-from="${c.fromTick}" data-chap-to="${c.toTick}" data-chap-label="${esc(`${c.n}. ${c.title}`)}" title="Show this chapter on the map and the tree">${esc(c.sub)} ▸ on the map</button></summary>
      <p>${esc(c.text)}</p></details>`;
  }).join('');
  const line = saga.rulers.map((ru) => {
    const now = atTick !== null && ru.fromTick <= atTick && (ru.reigning || ru.toTick > atTick);
    const dir = ru.dir > 0 ? '▲' : ru.dir < 0 ? '▼' : '─';
    return `<li class="${now ? 'ov-now-ruler' : ''}"><span class="${ru.dir > 0 ? 'ov-rising' : ru.dir < 0 ? 'ov-falling' : ''}">${dir}</span> ${esc(ru.name.replace(/ of House .*/, ''))} <strong>${esc(ru.epithet)}</strong>
      <span class="mono-meta">${ru.reignHours} h${ru.ageAtDeath !== null && ru.ageAtDeath !== undefined ? `, died at ${ru.ageAtDeath}` : ''}${ru.reigning ? ' · reigning' : ''}${now ? ' · at this moment' : ''}</span></li>`;
  }).join('');
  return `<h3 class="gazette-section-title rt-saga-title">${esc(saga.title)} <span class="mono-meta">${saga.chapters.length} chapter${saga.chapters.length === 1 ? '' : 's'}${nNew ? ` · ${nNew} new since your last visit` : ''}</span></h3>
    ${saga.portrait ? `<p class="rt-portrait">${esc(saga.portrait)}</p>` : ''}
    ${chapters}
    <details class="ov-fold rt-line-fold" data-saga-fold="line"${lineOpen ? ' open' : ''}><summary><h4 class="gazette-section-title">The Line (${saga.rulers.length} ruler${saga.rulers.length === 1 ? '' : 's'})</h4></summary><ul class="rt-line">${line}</ul></details>`;
}

/**
 * Keep a saga's open chapters across redraws: call once on the panel's container. `state` is
 * { key, open: Set|null, lineOpen } and is updated as the reader opens and closes things.
 */
export function trackSagaFolds(container, state) {
  container?.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!(d instanceof HTMLElement)) return;
    if (d.dataset.sagaFold === 'line') { state.lineOpen = d.open; return; }
    if (d.dataset.chap === undefined) return;
    const all = [...container.querySelectorAll('details[data-chap]')];
    state.open = new Set(all.filter((x) => x.open).map((x) => Number(x.dataset.chap)));
  }, true);
}
