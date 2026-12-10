'use strict';
/* =====================================================================================
   Panels: dataset menu, the six locked slots, field and view controls, legend, station
   table, the per-station readout, profile charts, the loader and the format spec.
   Colour is reserved for the measured field; everything else is neutral.
   ===================================================================================== */
const TAGS = {measured: 'measured', 'stand-in': 'stand-in', modelled: 'modelled', synthetic: 'synthetic', empty: '—', unlabelled: 'no source'};
const tag = st => `<span class="tag t-${st}" title="${esc(STATUS[st].hint)}">${TAGS[st]}</span>`;
const pill = tag;                                       // the format page uses the same tag
const primary = () => { const id = S.selOrder[S.selOrder.length - 1]; return id ? S.ds.byId.get(id) : null; };
const num = (v, d, u) => (v === undefined || v === null || Number.isNaN(v)) ? '<span class="na">–</span>' : `${fmt(v, d)}${u ? `<span class="u">${u}</span>` : ''}`;

/* ---------- selection -------------------------------------------------------------- */
function toggleSelect(id, keep) {
  const i = S.sel.indexOf(id);
  if (i >= 0) { if (keep) return; S.sel[i] = null; S.selOrder = S.selOrder.filter(x => x !== id); }
  S.selNote = '';
  if (i < 0) { let slot = S.sel.indexOf(null); if (slot < 0) { const old = S.selOrder.shift(); slot = S.sel.indexOf(old); S.selNote = `${old} removed from ${TAG[slot]}; ${id} is now ${TAG[slot]}.`; } S.sel[slot] = id; S.selOrder.push(id); }
  const p = primary(); if (!p || !(S.bioFocus && p.nearBio && p.nearBio.o === S.bioFocus)) S.bioFocus = null;
  buildColumns(); requestDraw(); renderDetail(); markTable();
}
function clearSelection() { S.sel = [null, null, null]; S.selOrder = []; S.bioFocus = null; S.selNote = ''; }

/* ---------- keyboard focus across re-renders ----------------------------------------
   Several panels rebuild their HTML on every change. If the focused control is replaced,
   focus moves to its replacement (same id or same data-* attributes) instead of <body>. */
function focusKey(el) {
  if (!el || el === document.body || !el.attributes) return null;
  if (el.id) return '#' + CSS.escape(el.id);
  const attrs = [...el.attributes].filter(a => a.name.startsWith('data-')).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
  return attrs ? el.tagName.toLowerCase() + attrs : null;
}
function keepFocus(fn) {
  const a = document.activeElement, key = focusKey(a), chip = !!(a && a.classList && a.classList.contains('chip'));
  fn();
  if (!a || a === document.body || document.contains(a)) return;
  let n = key && document.querySelector(key);
  if (n && n.disabled) n = null;
  if (!n && chip) n = document.querySelector('#sel-head .chip') || document.querySelector('#st-table tbody tr[tabindex="0"]');
  if (n) n.focus({preventScroll: true});
}

/* ---------- dataset ---------------------------------------------------------------- */
const fullDepth = ds => Math.ceil(ds.maxDepth / 10) * 10;          // the view always spans the deepest data
function defaultIso(v) { const [lo, hi] = varRange(v); if (v === 'temperature_c' && lo < 19.5 && hi > 20.5) return 20; const step = niceStep(hi - lo, 20); return Math.round((lo + hi) / 2 / step) * step; }
function availFields() { return S.ds.varsPresent.filter(v => visibleSlot(VARS[v].slot)); }
function setDataset(entry) {
  showStart(false);
  S.cur = entry; const ds = S.ds = entry.ds; S.k = 1 / Math.max(ds.halfX, ds.halfY);
  for (const s of SLOTS) S.show[s.id] = ds.slots[s.id].has;
  S.field = ds.varsPresent[0] || 'temperature_c'; S.iso = {on: false, value: defaultIso(S.field)};
  S.win = fullDepth(ds); S.showExt = false; S.vscale = 'sqrt'; S.floorColor = 'depth'; S.track = true; S.showBound = true; S.labels = ds.stations.length <= 14; S.story = -1; S.hover = null; S.hoverDepth = null;
  clearSelection(); const first = ds.casts[0] || ds.stations[0]; if (first) { S.sel[0] = first.id; S.selOrder = [first.id]; }
  if (R) resetCamera();
  $('#ds-select').value = entry.key; renderAll();
}
function renderAll() { renderInfo(); renderSlots(); renderStories(); renderTools(); rebuildScene(); renderLegend(); renderTable(); renderDetail(); }
function refreshScene() { rebuildScene(); renderLegend(); renderDetail(); }

function renderMenu() {
  const when = e => { const t = +String(e.key).split(':').pop(); if (!t) return ''; const d = new Date(t); return ` (loaded ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')})`; };
  const grp = (label, list) => list.length ? `<optgroup label="${label}">${list.map(e => `<option value="${esc(e.key)}">${esc(e.ds.name)}${e.builtin ? '' : when(e)}</option>`).join('')}</optgroup>` : '';
  $('#ds-select').innerHTML = grp('Example', S.entries.filter(e => e.builtin)) + grp('Loaded in this browser', S.entries.filter(e => !e.builtin));
  if (S.cur) $('#ds-select').value = S.cur.key;
}
function renderInfo() {
  const ds = S.ds, g = ds.grid, filled = SLOTS.filter(s => ds.slots[s.id].has).length, synth = SLOTS.some(s => ds.slots[s.id].status === 'synthetic');
  const rows = [['Region', esc(ds.region || '–')], ['Period', ds.period && ds.period.start ? `${ds.period.start} – ${ds.period.end || ''}` : '–'],
    ['Extent', `${fmtLat(g.lat0)} – ${fmtLat(g.lat1)}<br>${fmtLon(g.lon0)} – ${fmtLon(g.lon1)}`], ['Z range', `0 – ${fmtInt(fullDepth(ds))} m`], ['Slots', `${filled} / 6`]];
  $('#ds-info').innerHTML = `<h1>${esc(ds.name)}</h1>${synth ? '<p class="warnline">Synthetic data. Generated numbers for format testing.</p>' : ''}
    <dl class="kv">${rows.map(r => `<dt>${r[0]}</dt><dd${r[0] === 'Region' ? ' class="txt"' : ''}>${r[1]}</dd>`).join('')}</dl>${ds.description ? `<p class="desc">${esc(ds.description)}</p>` : ''}`;
}

/* ---------- the six locked slots: one row each ------------------------------------- */
function renderSlots() {
  const ds = S.ds;
  $('#slot-list').innerHTML = SLOTS.map(sl => {
    const st = ds.slots[sl.id], src = st.has ? st.source || 'No source in dataset.json' : st.note || `No ${sl.files[0]}`;
    let ctl = '';
    if (st.has && sl.id === 'seafloor') ctl = `<div class="sub"><span class="k">Shade</span><div class="seg" role="group" aria-label="Seafloor shading">${[['depth', 'z'], ['slope', 'slope']].map(([k, l]) => `<button type="button" data-act="floor" data-v="${k}" aria-pressed="${S.floorColor === k}"${S.show.seafloor ? '' : ' disabled title="Seafloor is hidden"'}>${l}</button>`).join('')}</div></div>`;
    if (st.has && sl.id === 'physics' && ds.casts.length) ctl = `<div class="sub"><label class="chk"><input type="checkbox" data-act="bound" ${S.showBound ? 'checked' : ''}>thermocline band and contact line</label></div>`;
    if (st.has && sl.id === 'stations') ctl = `<div class="sub"><label class="chk"><input type="checkbox" data-act="track" ${S.track ? 'checked' : ''} ${ds.track.length ? '' : 'disabled'}>track</label><label class="chk"><input type="checkbox" data-act="labels" ${S.labels ? 'checked' : ''}>all labels</label></div>`;
    return `<li class="slot${st.has ? '' : ' off'}" title="${esc(src + (st.has && st.note ? '\n' + st.note : ''))}">
      <label class="row"><input type="checkbox" data-act="show" data-slot="${sl.id}" ${S.show[sl.id] ? 'checked' : ''} ${st.has ? '' : 'disabled'} aria-label="Show ${sl.name}">
        <span class="n">${sl.n}</span><span class="nm">${sl.name}</span>${tag(st.status)}</label>
      <div class="meta">${st.has ? esc(st.count) : '<span class="na">' + esc(sl.files.join(', ')) + ' not in folder</span>'}</div>
      <div class="src">${esc(src)}</div>${ctl}</li>`;
  }).join('');
}
function onSlotInput(e) {
  const t = e.target.closest('[data-act]'); if (!t) return; const act = t.dataset.act;
  if (e.type === 'click' && t.tagName !== 'BUTTON') return; if (e.type === 'change' && t.tagName === 'BUTTON') return;
  if (act === 'show') { S.show[t.dataset.slot] = t.checked; if (t.dataset.slot === 'seafloor') renderSlots(); const f = availFields(); if (f.length && !f.includes(S.field)) { S.field = f[0]; S.iso.value = defaultIso(S.field); } renderTools(); refreshScene(); }
  else if (act === 'floor') { S.floorColor = t.dataset.v; renderSlots(); buildFloor(); requestDraw(); renderLegend(); }
  else if (act === 'track') { S.track = t.checked; requestDraw(); }
  else if (act === 'bound') { S.showBound = t.checked; buildBoundary(); requestDraw(); }
  else if (act === 'labels') { S.labels = t.checked; requestDraw(); }
  if (S.story >= 0 && act === 'show') { S.story = -1; renderStories(); }
}

/* ---------- field, iso-surface, z scale, view -------------------------------------- */
function renderTools() {
  const f = availFields(), V = VARS[S.field];
  $('#tools').innerHTML = (f.length ? `<span class="k">Field</span><div class="seg" role="group" aria-label="Field shown on the casts">${f.map(v => `<button type="button" data-field="${v}" aria-pressed="${S.field === v}" title="${VARS[v].label} (${VARS[v].unit})">${VARS[v].short}</button>`).join('')}</div>
    <label class="chk"><input type="checkbox" id="iso-on" ${S.iso.on ? 'checked' : ''}>iso</label><input type="number" class="num" id="iso-val" value="${S.iso.value}" step="${V.dec > 1 ? 0.1 : 1}" aria-label="Iso-surface value"><span class="u">${V.unit}</span>` : '<span class="k">No profile fields</span>')
    + `<span class="sep"></span><span class="grp"><span class="k">Z</span><div class="seg" role="group" aria-label="Depth axis">${[['sqrt', '√z', 'Square-root depth axis'], ['lin', 'lin', 'Linear depth axis']].map(([k, l, t]) => `<button type="button" data-vs="${k}" title="${t}" aria-pressed="${S.vscale === k}">${l}</button>`).join('')}</div></span>
    <span class="k">0 – ${fmtInt(S.win)} m</span>${S.ds.casts.some(s => s.prof.flag.includes(1)) ? `<label class="chk" title="Rows flagged extended: padding added by software (e.g. sound-speed extension), not measured"><input type="checkbox" id="ext-on" ${S.showExt ? 'checked' : ''}>extended</label>` : ''}<button type="button" class="btn" id="btn-reset" title="Reset camera (0)">Reset</button>`;
}
function onTools(e) {
  const b = e.target.closest('button');
  if (e.type === 'click' && b) {
    if (b.dataset.field) { S.field = b.dataset.field; S.iso.value = defaultIso(S.field); renderTools(); refreshScene(); }
    else if (b.dataset.vs) { S.vscale = b.dataset.vs; renderTools(); refreshScene(); }
    else if (b.id === 'btn-reset' && R) { resetCamera(); requestDraw(); }
  } else if (e.type === 'change') {
    if (e.target.id === 'iso-on') { S.iso.on = e.target.checked; refreshScene(); }
    if (e.target.id === 'ext-on') { S.showExt = e.target.checked; refreshScene(); }
    if (e.target.id === 'iso-val') { const x = parseFloat(e.target.value); if (!Number.isNaN(x)) { S.iso = {on: true, value: x}; $('#iso-on').checked = true; refreshScene(); } }
  }
}
function renderStories() {
  const st = S.ds.stories;
  $('#view-select').innerHTML = `<option value="-1">Free</option>` + st.map((s, i) => `<option value="${i}">${i + 1}. ${esc(s.title)}</option>`).join('');
  $('#view-select').value = String(S.story); $('#view-select').disabled = !st.length; $('#view-select').title = st.length ? '' : 'No stories in dataset.json';
  const box = $('#story-text'); if (S.story >= 0) { box.hidden = false; box.textContent = st[S.story].text || ''; } else box.hidden = true;
  $('#story-note').hidden = S.story < 0;
}
function applyStory(i) {
  S.story = i; S.selNote = ''; const ds = S.ds; if (i < 0) { renderStories(); return; } const st = ds.stories[i];
  if (Array.isArray(st.show)) for (const s of SLOTS) S.show[s.id] = st.show.includes(s.id) && ds.slots[s.id].has;
  const okVar = v => VARS[v] && ds.varsPresent.includes(v);
  S.iso.on = false;
  if (okVar(st.variable)) { S.field = st.variable; S.iso.value = defaultIso(S.field); }
  if (st.surface && okVar(st.surface.variable)) { S.field = st.surface.variable; S.iso = {on: true, value: +st.surface.value}; }
  const f = availFields(); if (f.length && !f.includes(S.field)) S.field = f[0];
  if (Array.isArray(st.select)) { clearSelection(); for (const id of st.select.slice(0, 3)) if (ds.byId.has(id)) { S.sel[S.selOrder.length] = id; S.selOrder.push(id); } }
  if (R) resetCamera(st.camera || {});
  renderSlots(); renderStories(); renderTools(); rebuildScene(); renderLegend(); renderTable(); renderDetail();
}
function renderLegend() {
  const ds = S.ds, out = [];
  if (fieldVisible()) { const V = VARS[S.field], [lo, hi] = varRange(S.field), d = V.dec > 1 ? 1 : V.dec;
    out.push(`<div class="lg"><span class="k">${V.short}</span><span class="v">${fmt(lo, d)}</span><span class="bar" style="background:${rampCss(fieldRamp(S.field))}"></span><span class="v">${fmt(hi, d)} ${V.unit}</span></div>`);
    const info = S.surfInfo; if (info) out.push(`<div class="lg"><span class="k">iso ${+info.value.toFixed(3)} ${V.unit}</span><span class="v">${info.n >= 3 ? `z ${fmtInt(info.min)}–${fmtInt(info.max)} m, IDW from ${info.n} casts` : `${info.n} casts cross this value; need 3`}</span></div>`);
    if (S.showExt && ds.casts.some(s => s.prof.flag.includes(1))) out.push('<div class="lg"><span class="sw"></span><span class="v">extended, not measured</span></div>'); }
  if (visibleSlot('currents')) out.push(`<div class="lg"><span class="k">u,v</span><span class="v txt">arrow length ∝ speed, max ${fmt(S.curMax, 2)} m/s</span></div>`);
  if (visibleSlot('biology')) out.push(`<div class="lg"><span class="k">bio</span><span class="v txt">circle area ∝ taxa per sample</span></div>`);
  if (visibleSlot('stations')) { const types = [...new Map(ds.stations.map(s => [String(s.type).toLowerCase(), s.type])).values()].slice(0, 9);
    out.push(`<div class="lg">${types.map(t => `<span class="shp"><canvas width="16" height="16" data-shape="${shapeOf(t)}"></canvas>${esc(t)}</span>`).join('')}</div>`); }
  if (S.vscale !== 'sqrt') out.push(`<div class="lg"><span class="v">vertical exaggeration ≈ ${fmtInt(HWATER * Math.max(ds.halfX, ds.halfY) / (S.win / 1000))}×</span></div>`);
  $('#legend').innerHTML = out.join('');
  for (const c of document.querySelectorAll('#legend canvas')) { const x = c.getContext('2d'); x.clearRect(0, 0, 16, 16); marker(x, c.dataset.shape, 8, 8, 4, STN, alpha(BG, 0.9)); }
}

/* ---------- station table ---------------------------------------------------------- */
function renderTable() {
  const ds = S.ds, hv = v => ds.varsPresent.includes(v), hb = ds.slots.biology.has;
  const cols = [['ID', s => `<span class="tg"></span>${esc(s.id)}`], ['Type', s => esc(s.type)], ['Time UTC', s => fmtTime(s.time)], ['Lat', s => s.lat.toFixed(4), 1], ['Lon', s => s.lon.toFixed(4), 1], ['z floor m', s => s.floor > 0 ? fmtInt(s.floor) : '–', 1], ['Slope °', s => fmt(s.slope, 1), 1]];
  if (hv('temperature_c')) cols.push(['SST °C', s => fmt(s.metrics.sst, 2), 1], ['MLD m', s => fmt(s.metrics.mld, 0), 1], ['z TC m', s => fmt(s.metrics.tcline, 0), 1]);
  if (hv('salinity_psu')) cols.push(['S max', s => fmt(s.metrics.smax, 2), 1]);
  if (hv('oxygen_umol_kg')) cols.push(['O₂ min', s => fmt(s.metrics.o2min, 0), 1]);
  if (hv('chlorophyll_mg_m3')) cols.push(['z Chl max m', s => fmt(s.metrics.chlmaxd, 0), 1]);
  if (ds.casts.length) cols.push(['z meas m', s => fmt(s.metrics.measuredTo, 0), 1]);
  if (hb) cols.push(['Taxa', s => s.nearBio ? fmtInt(s.nearBio.o.richness) : '–', 1], ['Δ km', s => s.nearBio ? fmt(s.nearBio.km, 1) : '–', 1]);
  if (!ds.byId.has(gridRow)) gridRow = S.selOrder[S.selOrder.length - 1] || (ds.stations[0] && ds.stations[0].id);
  $('#st-table').innerHTML = `<thead><tr>${cols.map(c => `<th${c[2] ? ' class="n"' : ''}>${c[0]}</th>`).join('')}</tr></thead><tbody>${ds.stations.map(s => `<tr data-id="${esc(s.id)}" tabindex="${s.id === gridRow ? 0 : -1}">${cols.map(c => `<td${c[2] ? ' class="n"' : ''}>${c[1](s)}</td>`).join('')}</tr>`).join('')}</tbody>`;
  markTable();
}
/* The station table is one grid with a roving tab stop: Up/Down, Home/End move, Enter/Space select. */
let gridRow = null;
function setGridRow(tr, focus) {
  for (const r of document.querySelectorAll('#st-table tbody tr[tabindex="0"]')) if (r !== tr) r.tabIndex = -1;
  tr.tabIndex = 0; gridRow = tr.dataset.id; if (focus) { tr.focus({preventScroll: true}); tr.scrollIntoView({block: 'nearest'}); }
}
function onGridKey(e) {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSelect(tr.dataset.id); return; }
  const rows = [...document.querySelectorAll('#st-table tbody tr')], i = rows.indexOf(tr);
  const j = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : -1;
  if (j < 0) return; e.preventDefault(); setGridRow(rows[j], true);
}
function markTable() { for (const tr of document.querySelectorAll('#st-table tbody tr')) { const i = S.sel.indexOf(tr.dataset.id); tr.classList.toggle('on', i >= 0); tr.querySelector('.tg').textContent = i >= 0 ? TAG[i] : ''; tr.setAttribute('aria-selected', i >= 0); } }

/* ---------- per-station readout: every slot at the selected station ---------------- */
function renderDetail() {
  const ds = S.ds, p = primary(), ids = S.selOrder;
  $('#sel-head').innerHTML = ids.length ? ids.map(id => `<button type="button" class="chip" data-id="${esc(id)}" title="Remove ${esc(id)}"><b>${TAG[S.sel.indexOf(id)]}</b><span class="cid">${esc(id)}</span><span aria-hidden="true">×</span></button>`).join('') : '<span class="na">Select a station in the scene or table (max 3).</span>';
  const note = $('#sel-note'); note.textContent = S.selNote || ''; note.hidden = !S.selNote;
  if (!p) { for (const k of ['#linked', '#charts', '#readout', '#bio']) $(k).innerHTML = ''; return; }
  const src = k => p[k] ? {m: p[k].o.metrics, from: p[k].o !== p ? `${esc(p[k].o.id)} @ ${fmt(p[k].km, 1)} km` : 'this station'} : {m: {}, from: '–'};
  const ph = src('nearPhys'), ch = src('nearChem'), cur = p.nearCur, bio = S.bioFocus ? {o: S.bioFocus, km: Math.hypot(S.bioFocus.x - p.x, S.bioFocus.y - p.y)} : p.nearBio;
  const block = (slot, rows, from) => { const sl = SLOT_BY_ID[slot], has = ds.slots[slot].has;
    return `<tbody class="${has ? '' : 'off'}"><tr class="h"><th colspan="2"><span class="n">${sl.n}</span>${sl.name}${has && from ? `<span class="from">${from}</span>` : ''}</th></tr>${has ? rows.map(r => `<tr><td>${r[0]}</td><td class="n">${r[1]}</td></tr>`).join('') : `<tr><td colspan="2" class="na">${esc(ds.slots[slot].note || 'no data')}</td></tr>`}</tbody>`; };
  const m = ph.m, mc = ch.m;
  $('#linked').innerHTML = `<table class="ro">
    ${block('seafloor', Number.isNaN(p.floor) ? [['z', 'outside grid']] : [['z floor', num(p.floor, 0, ' m')], ['Slope', num(p.slope, 1, '°')], ['Relief 3×3', num(p.relief, 0, ' m')]], '')}
    ${block('physics', [['SST', num(m.sst, 2, ' °C')], ['MLD (ΔT 0.5 °C)', num(m.mld, 0, ' m')], ['Thermocline z', num(m.tcline, 0, ' m')], ['dT/dz max', num(m.tgrad, 3, ' °C/m')], ['S max', m.smax === undefined ? num() : `${fmt(m.smax, 3)} @ ${fmt(m.smaxd, 0)}<span class="u"> m</span>`]], ph.from)}
    ${block('chemistry', [['O₂ min', mc.o2min === undefined ? num() : `${fmt(mc.o2min, 0)}<span class="u"> µmol/kg</span> @ ${fmt(mc.o2mind, 0)}<span class="u"> m</span>`], ['Chl max', mc.chlmax === undefined ? num() : `${fmt(mc.chlmax, 2)}<span class="u"> mg/m³</span> @ ${fmt(mc.chlmaxd, 0)}<span class="u"> m</span>`]], ch.from)}
    ${block('currents', cur ? [['Speed', num(cur.o.speed, 2, ' m/s')], ['Heading', `${fmtInt((Math.atan2(cur.o.u, cur.o.v) * 180 / Math.PI + 360) % 360)}<span class="u">° (${compass((Math.atan2(cur.o.u, cur.o.v) * 180 / Math.PI + 360) % 360)})</span>`], ['z', num(cur.o.depth, 0, ' m')]] : [], cur ? `@ ${fmt(cur.km, 1)} km` : '')}
    ${block('biology', bio ? [['Sample', esc(bio.o.id)], ['Taxa', fmtInt(bio.o.richness)], ["Shannon H'", num(bio.o.shannon, 2)]] : [], bio ? (bio.km < 0.05 ? 'this station' : `@ ${fmt(bio.km, 1)} km`) : '')}
    ${block('stations', [['Type', esc(p.type)], ['Time UTC', fmtTime(p.time)], ['Lat, lon', `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`]], '')}
  </table>${p.label ? `<p class="note">${esc(p.label)}</p>` : ''}`;
  renderCharts(); renderBio(ds.slots.biology.has ? bio : null);
}

/* ---------- profile charts (one per field; A solid, B dashed, C dotted) ------------ */
const CH = {W: 184, H: 232, l: 38, r: 10, t: 8, b: 24};
// The viewBox follows the chart's real width in CSS px, so tick text renders at its CSS size (no scaling down).
function chartWidth() { const svg = document.querySelector('#charts .chart svg'); return svg ? +svg.getBoundingClientRect().width.toFixed(2) : 0; }
function fitCharts() { const w = chartWidth(); if (w > 60 && Math.abs(w - CH.W) > 0.25) { CH.W = w; CH.H = +(w * 232 / 184).toFixed(2); renderCharts(); } }
function chartDepth() { let m = 0; for (const s of S.ds.casts) m = Math.max(m, S.showExt ? s.prof.depth[s.prof.depth.length - 1] : (s.metrics.measuredTo || 0)); return Math.max(m, 10); }
const chartY = (d, dm) => { const f = Math.min(1.05, d / dm); return CH.t + (S.vscale === 'sqrt' ? Math.sqrt(f) : f) * (CH.H - CH.t - CH.b); };
function renderCharts() {
  const ds = S.ds, vs = ds.varsPresent, sel = S.selOrder.map(id => ds.byId.get(id)).filter(s => s.prof), pw = CH.W - CH.l - CH.r, ph = CH.H - CH.t - CH.b;
  if (!vs.length) { $('#charts').innerHTML = '<p class="na">No profiles.csv in this location.</p>'; $('#readout').innerHTML = ''; return; }
  const dm = chartDepth(), Y = d => chartY(d, dm); let yt = '', lastY = -99;
  const ticks = S.vscale === 'sqrt' ? DEPTH_TICKS.filter(d => d <= dm) : Array.from({length: Math.floor(dm / niceStep(dm, 4) + 1e-6) + 1}, (_, i) => i * niceStep(dm, 4));
  for (const d of ticks) { if (Y(d) - lastY < 15) continue; lastY = Y(d); yt += `<line x1="${CH.l}" x2="${CH.l + pw}" y1="${Y(d)}" y2="${Y(d)}" class="grid"/><text x="${CH.l - 5}" y="${Y(d) + 3.5}" text-anchor="end">${fmtInt(d)}</text>`; }
  $('#charts').innerHTML = (sel.length ? '' : '<p class="na">Selected station has no cast. Grey: all casts.</p>') + vs.map(v => {
    let [lo, hi] = varRange(v); const pad = (hi - lo) * 0.06; lo -= pad; hi += pad; const X = x => CH.l + (x - lo) / (hi - lo) * pw, V = VARS[v];
    const paths = s => { const a = s.prof.vars[v]; if (!a) return ['', '']; const d = s.prof.depth, f = s.prof.flag; let me = '', ex = '', px = null, py = null, pen = false;
      for (let i = 0; i < a.length; i++) { if (Number.isNaN(a[i])) continue; const x = X(a[i]).toFixed(1), y = Y(d[i]).toFixed(1);
        if (px !== null) { if (f[i] === 1) { if (S.showExt) ex += `M${px} ${py}L${x} ${y}`; pen = false; } else { me += pen ? `L${x} ${y}` : `M${px} ${py}L${x} ${y}`; pen = true; } }
        px = x; py = y; }
      return [me, ex]; };
    const ctx = ds.casts.filter(s => !S.sel.includes(s.id)).map(s => { const [me, ex] = paths(s); return `<path d="${me}${ex}" class="ctx"/>`; }).join('');
    const lines = sel.map(s => { const [me, ex] = paths(s), k = S.sel.indexOf(s.id); return `<path d="${ex}" class="ext"/><path d="${me}" class="ln"${DASH[k] ? ` stroke-dasharray="${DASH[k]}"` : ''}/>`; }).join('');
    // x ticks: a label is skipped (its tick kept) when it would touch the previous one at 10 px mono (6.1 px a character)
    const xs = niceStep(hi - lo, 3); let xt = '', lastR = -1e9; for (let x = Math.ceil(lo / xs) * xs; x <= hi + 1e-9; x += xs) { const t = String(+x.toFixed(4)), half = t.length * 3.05, show = X(x) - half > lastR + 8; if (show) lastR = X(x) + half;
      xt += `<line x1="${X(x)}" x2="${X(x)}" y1="${CH.t + ph}" y2="${CH.t + ph + 4}" class="axis"/>${show ? `<text x="${X(x)}" y="${CH.t + ph + 15}" text-anchor="middle">${t}</text>` : ''}`; }
    return `<figure class="chart${v === S.field ? ' cur' : ''}"><figcaption>${V.short} <span class="u">${V.unit}</span></figcaption>
      <svg viewBox="0 0 ${CH.W} ${CH.H}" role="img" aria-label="${V.label} against depth in metres for the selected stations"><defs><clipPath id="cp-${v}"><rect x="${CH.l}" y="${CH.t}" width="${pw}" height="${ph}"/></clipPath></defs>
      ${yt}${xt}<line x1="${CH.l}" x2="${CH.l}" y1="${CH.t}" y2="${CH.t + ph}" class="axis"/><line x1="${CH.l}" x2="${CH.l + pw}" y1="${CH.t + ph}" y2="${CH.t + ph}" class="axis"/>
      <g clip-path="url(#cp-${v})">${ctx}${lines}</g><line class="xh" x1="${CH.l}" x2="${CH.l + pw}" y1="0" y2="0" visibility="hidden"/></svg></figure>`;
  }).join('');
  setHoverDepth(null);
  if (!renderCharts.fitting) { renderCharts.fitting = true; fitCharts(); renderCharts.fitting = false; }
}
function setHoverDepth(d) {
  S.hoverDepth = d; const ds = S.ds, y = d === null ? 0 : chartY(d, chartDepth());
  for (const l of document.querySelectorAll('#charts .xh')) { l.setAttribute('y1', y); l.setAttribute('y2', y); l.setAttribute('visibility', d === null ? 'hidden' : 'visible'); }
  const sel = S.selOrder.map(id => ds.byId.get(id)).filter(s => s.prof), vs = ds.varsPresent;
  if (!sel.length || !vs.length) { $('#readout').innerHTML = ''; return; }
  $('#readout').innerHTML = `<table><thead><tr><th>${d === null ? 'z (hover chart)' : `z ${fmtInt(d)} m`}</th>${vs.map(v => `<th class="n">${VARS[v].short} <span class="u">${VARS[v].unit}</span></th>`).join('')}</tr></thead><tbody>${sel.map(s => `<tr><td><b class="tg">${TAG[S.sel.indexOf(s.id)]}</b>${esc(s.id)}</td>${vs.map(v => `<td class="n">${d === null || !s.prof.vars[v] ? '–' : fmt(interpAt(s.prof.depth, s.prof.vars[v], d), VARS[v].dec)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function onChartMove(e) {
  const svg = e.target.closest('svg'); if (!svg) { if (S.hoverDepth !== null) setHoverDepth(null); return; }
  const r = svg.getBoundingClientRect(), y = (e.clientY - r.top) / r.height * CH.H, f = (y - CH.t) / (CH.H - CH.t - CH.b), dm = chartDepth(), d = (S.vscale === 'sqrt' ? f * f : f) * dm;
  setHoverDepth(f >= 0 && f <= 1 ? d : null);
}

/* ---------- biology: top taxa table ------------------------------------------------ */
function renderBio(link) {
  if (!link) { $('#bio').innerHTML = ''; return; } const b = link.o, top = b.taxa.slice(0, 10);
  const unit = b.valueType === 'reads' ? 'reads' : b.valueType === 'cover_pct' ? '% cover' : b.quant ? 'n' : '';
  $('#bio').innerHTML = `<h2>${esc(b.id)} <span class="from">${esc(b.method || 'sample')}, z ${fmtInt(b.depth)} m${b.nearCast ? `, cast ${esc(b.nearCast.o.id)} @ ${fmt(b.nearCast.km, 1)} km` : ''}</span></h2>
    <table class="ro taxa"><thead><tr><th>Taxon</th><th>Group</th>${b.quant ? `<th class="n">${unit}</th><th class="n">%</th>` : ''}</tr></thead><tbody>${top.map(t => `<tr><td><em>${esc(t.name)}</em></td><td>${esc(t.group)}</td>${b.quant ? `<td class="n">${fmtInt(t.value)}</td><td class="n">${fmt(t.value / b.total * 100, 1)}</td>` : ''}</tr>`).join('')}</tbody></table>
    ${b.taxa.length > 10 ? `<p class="na">+${fmtInt(b.taxa.length - 10)} more taxa</p>` : ''}`;
}

/* ---------- loading a location from files ------------------------------------------ */
const pending = {files: null, name: '', result: null, raw: null, ext: null};
/* A .zip is opened in the browser: read its central directory, inflate each entry with DecompressionStream. */
async function unzip(file) {
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer), dec = new TextDecoder();
  let e = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('not a zip file');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = [];
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nl)).replace(/\\/g, '/'); p += 46 + nl + xl + cl;   // Windows Compress-Archive writes backslashes
    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('this browser cannot open zip files. Unzip it first, then choose the folder');
      data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    } else throw new Error(`${name} uses a zip compression this app cannot read. Unzip it first, then choose the folder`);
    out.push({path: name, file: new File([data], name.split('/').pop())});
  }
  return out;
}
async function takeFiles(list, folderName) {
  const zips = list.filter(it => /\.zip$/i.test(it.path));
  if (zips.length) {
    try {
      const inner = []; for (const z of zips) inner.push(...await unzip(z.file));
      list = list.filter(it => !zips.includes(it)).concat(inner);
      if (!folderName) { const top = inner.map(it => it.path.split('/')).filter(a => a.length > 1).map(a => a[0]); folderName = top[0] || zips[0].file.name.replace(/\.zip$/i, ''); }
    } catch (err) {
      pending.result = {ds: null, report: {items: [{file: zips[0].file.name, slot: null, state: 'error', summary: '', msgs: [{level: 'error', text: 'Could not open the zip: ' + err.message + '.'}]}], nErr: 1, nWarn: 0}};
      renderReport(); return;
    }
  }
  // a raw cruise folder (no dataset.json) goes through the readers; a format-1 folder loads exactly as before
  if (typeof RAW !== 'undefined' && RAW.isRawFolder(list)) { pending.raw = {list, opts: {name: folderName || 'Loaded location', exclude: new Set(), positions: {}, mapping: {}, classes: {}}}; pending.name = pending.raw.opts.name; return runRaw(); }
  pending.raw = null; pending.ext = null;
  // list: [{path, file}] ; keep the shallowest copy of each base name
  const best = new Map();
  for (const it of list) { const base = it.path.split('/').pop().toLowerCase(), depth = it.path.split('/').length; if (base.startsWith('.')) continue; if (!best.has(base) || best.get(base).depth > depth) best.set(base, {depth, file: it.file}); }
  const map = new Map(), wanted = n => FILE_BY_NAME[n] || n.endsWith('.asc') || n.endsWith('.cnv');
  for (const [name, {file}] of best) {
    if (!wanted(name)) { map.set(name, ''); continue; }
    if (file.size > 120e6) { map.set(name, ''); continue; }
    map.set(name, await file.text());
  }
  pending.files = map; pending.name = folderName || 'Loaded location';
  $('#load-report').innerHTML = '<p class="empty">Reading files…</p>';
  await new Promise(r => setTimeout(r, 20));
  try { pending.result = buildDataset(map, pending.name); } catch (e) { pending.result = {ds: null, report: {items: [{file: 'folder', state: 'error', summary: '', msgs: [{level: 'error', text: 'Could not read these files: ' + e.message}]}], nErr: 1, nWarn: 0}}; }
  renderReport();
}
/* ---------- raw folders: convert, report per file and per slot, rerun after edits ------- */
let rawRun = 0;
async function runRaw() {
  const R0 = pending.raw, run = ++rawRun; let cancelled = false; R0.cancel = () => { cancelled = true; };
  $('#btn-open').disabled = true;
  const prog = (done, total, path) => { if (run !== rawRun) return; $('#load-report').innerHTML = `<div class="progress"><p>Reading ${fmtInt(done)} of ${plural(total, 'file')}${path ? `: <code>${esc(path.split('/').pop())}</code>` : ''}</p><progress max="${total}" value="${done}"></progress><button type="button" class="btn sm" id="raw-cancel">Cancel</button></div>`; };
  $('#load-report').onclick = e => { if (e.target.id === 'raw-cancel') R0.cancel(); };
  let conv;
  try { conv = await RAW.convert(R0.list, {...R0.opts, name: pending.name, onProgress: prog, cancelled: () => cancelled || run !== rawRun}); }
  catch (e) { conv = null; pending.result = {ds: null, report: {items: [{file: 'folder', state: 'error', summary: '', msgs: [{level: 'error', text: 'Could not read these files: ' + e.message}]}], nErr: 1, nWarn: 0}}; pending.raw = null; renderReport(); return; }
  if (run !== rawRun) return;
  if (conv.cancelled) { pending.result = null; $('#load-report').innerHTML = '<p class="verdict warn"><b>Reading cancelled.</b> Nothing was opened. Choose the folder again to start over.</p>'; return; }
  R0.conv = conv; pending.files = conv.files; pending.ext = conv.ext;
  try { pending.result = buildDataset(new Map(conv.files), pending.name); } catch (e) { pending.result = {ds: null, report: {items: [], nErr: 1, nWarn: 0}}; }
  if (pending.result.ds) RAW.attach(pending.result.ds, conv.ext);
  renderRawReport();
}
function renderRawReport() {
  const R0 = pending.raw, {report: rr} = R0.conv, res = pending.result, ds = res.ds;
  const st = {used: ['Used', 'good'], duplicate: ['Duplicate', 'none'], sidecar: ['With its file', 'none'], rejected: ['Not read', 'crit'], ignored: ['Ignored', 'none'], excluded: ['Unticked', 'none']};
  const files = rr.files.filter(f => f.kind !== 'skip'), core = res.report.items.filter(it => it.msgs.some(m => m.level !== 'info') && it.state !== 'ignored');
  const slotRow = (k, label) => { const s = rr.slots[k]; return `<tr><th scope="row">${label}</th>${s ? `<td>${esc(s.rows)}</td><td>${esc(s.depth)}</td><td>${esc(s.bbox)}</td><td>${s.files.map(n => `<code>${esc(n)}</code>`).join(' ')}</td>` : '<td colspan="4" class="t-dim">Nothing found for this slot.</td>'}</tr>`; };
  const cls = Object.entries(rr.classes);
  $('#load-report').innerHTML = `<p class="verdict ${ds ? (rr.needs.positions.length || res.report.nWarn ? 'warn' : 'good') : 'crit'}"><b>${ds ? `Converted from raw files. ${SLOTS.filter(s => ds.slots[s.id].has).length} of 6 slots will be filled.` : `This folder cannot be opened yet${res.report.nErr ? `: ${plural(res.report.nErr, 'problem')} to fix` : ''}.`}</b>${rr.synthetic ? ' The files say they are synthetic test data.' : ''}</p>
    <label class="rename">Location name <input type="text" id="raw-name" value="${esc(pending.name)}" maxlength="80"></label>
    <h3 class="rr-h">By slot</h3>
    <div class="scroll"><table class="report rr-slots"><thead><tr><th>Slot</th><th>Rows</th><th>Depth</th><th>Area</th><th>Files used</th></tr></thead><tbody>${slotRow('seafloor', 'Seafloor')}${slotRow('profiles', 'Profiles')}${slotRow('stations', 'Stations and track')}${slotRow('biology', 'Biology')}</tbody></table></div>
    ${rr.needs.positions.length ? `<h3 class="rr-h">Casts without a position</h3><p class="t-dim">Enter decimal degrees to use them, or leave them out.</p>${rr.needs.positions.map(n => `<div class="rr-pos" data-path="${esc(n.path)}"><code>${esc(n.id)}</code><label>Lat <input type="number" step="any" min="-90" max="90" data-k="lat"></label><label>Lon <input type="number" step="any" min="-180" max="360" data-k="lon"></label><button type="button" class="btn sm" data-act="pos">Use</button></div>`).join('')}` : ''}
    ${rr.needs.mapping.map(n => `<h3 class="rr-h">Columns in <code>${esc(n.file)}</code></h3><div class="rr-map" data-path="${esc(n.path)}">${n.missing.map(k => `<label>${esc({id: 'Event id', ts: 'Time', value: 'Event type'}[k] || k)} <select data-k="${k}"><option value="">Choose…</option>${n.headers.map(h => `<option>${esc(h)}</option>`).join('')}</select></label>`).join('')}<button type="button" class="btn sm" data-act="map">Use these columns</button></div>`).join('')}
    ${cls.length ? `<h3 class="rr-h">Sealog events</h3><div class="scroll"><table class="report"><thead><tr><th>Event</th><th class="n">Count</th><th>Read as</th></tr></thead><tbody>${cls.map(([v, c]) => `<tr><td><code>${esc(v)}</code></td><td class="n">${fmtInt(c.n)}</td><td><select data-class="${esc(v)}" aria-label="Read ${esc(v)} events as"><option value="bio"${c.bio ? ' selected' : ''}>Biology</option><option value="other"${c.bio ? '' : ' selected'}>Navigation or other</option></select>${c.withTaxon && !c.bio ? ` <span class="t-dim">${c.withTaxon} with a taxon are read as biology</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${R0.conv.ext.unplaced.length ? `<p class="t-dim">Not placed: ${R0.conv.ext.unplaced.map(u => `${esc(u.id)} ${u.taxon ? `(${esc(u.taxon)})` : ''}, ${esc(u.why)}`).join('; ')}.</p>` : ''}
    <h3 class="rr-h">Files</h3>
    <div class="scroll"><table class="report rr-files"><thead><tr><th>Use</th><th>File</th><th>Read as</th><th>Result</th><th>Details</th></tr></thead><tbody>${files.map(f => `<tr><td>${['used', 'duplicate', 'excluded'].includes(f.state) || (f.state === 'rejected' && f.kind !== 'unsupported') ? `<input type="checkbox" data-path="${esc(f.path)}" ${f.state === 'excluded' ? '' : 'checked'} aria-label="Use ${esc(f.name)}">` : ''}</td><td><code>${esc(f.path)}</code></td><td>${esc(RAW.KIND_LABEL[f.kind] || f.kind)}</td><td><span class="pill tone-${st[f.state][1]}"><i></i>${st[f.state][0]}</span></td>
      <td>${f.summary ? `<span class="sum">${esc(f.summary)}</span>` : ''}${f.msgs.length ? `<ul>${f.msgs.map(m => `<li class="m-${m.level}">${esc(m.text)}</li>`).join('')}</ul>` : ''}</td></tr>`).join('')}</tbody></table></div>
    ${core.length ? `<h3 class="rr-h">Checks on the converted data</h3><ul class="rr-core">${core.map(it => it.msgs.filter(m => m.level !== 'info').map(m => `<li class="m-${m.level}"><code>${esc(it.file)}</code> ${esc(m.text)}</li>`).join('')).join('')}</ul>` : ''}`;
  $('#btn-open').disabled = !ds;
  const lr = $('#load-report'); lr.dataset.run = rawRun;
  lr.onclick = e => { const b = e.target.closest('[data-act]'); if (!b) return; const box = b.parentElement, path = box.dataset.path;
    if (b.dataset.act === 'pos') { const lat = +box.querySelector('[data-k=lat]').value, lon = +box.querySelector('[data-k=lon]').value; if (!box.querySelector('[data-k=lat]').value || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) { box.querySelector('[data-k=lat]').focus(); return; } R0.opts.positions[path] = {lat, lon}; runRaw(); }
    if (b.dataset.act === 'map') { const m = {}; for (const sel of box.querySelectorAll('select')) if (sel.value) m[sel.dataset.k] = sel.value; R0.opts.mapping[path] = m; runRaw(); } };
  lr.onchange = e => { const t = e.target;
    if (t.matches('input[type=checkbox][data-path]')) { if (t.checked) R0.opts.exclude.delete(t.dataset.path); else R0.opts.exclude.add(t.dataset.path); runRaw(); }
    else if (t.matches('select[data-class]')) { R0.opts.classes[t.dataset.class] = t.value; runRaw(); }
    else if (t.id === 'raw-name') { pending.name = t.value.trim() || pending.name; R0.opts.name = pending.name; runRaw(); } };
}
function renderReport() {
  const res = pending.result; if (!res) { $('#load-report').innerHTML = ''; $('#btn-open').disabled = true; return; }
  const {report, ds} = res, word = {ok: 'Ready', warn: 'Check', error: 'Fix', missing: 'Missing', absent: 'Not in folder', ignored: 'Ignored'}, tone = {ok: 'good', warn: 'warn', error: 'crit', missing: 'crit', absent: 'none', ignored: 'none'};
  $('#load-report').innerHTML = `<p class="verdict ${ds ? (report.nWarn ? 'warn' : 'good') : 'crit'}"><b>${ds ? (report.nWarn ? `This folder can be opened, with ${plural(report.nWarn, 'thing')} to check.` : 'This folder matches the format.') : `This folder cannot be opened yet: ${plural(report.nErr, 'problem')} to fix.`}</b>${ds ? ` ${SLOTS.filter(s => ds.slots[s.id].has).length} of 6 slots will be filled.` : ''}</p>
    <table class="report"><thead><tr><th>File</th><th>Slot</th><th>Result</th><th>Details</th></tr></thead><tbody>${report.items.map(it => `<tr><td><code>${esc(it.file)}</code></td><td>${it.slot ? esc(it.slot) : '–'}</td><td><span class="pill tone-${tone[it.state]}"><i></i>${word[it.state]}</span></td>
      <td>${it.summary ? `<span class="sum">${esc(it.summary)}</span>` : ''}${it.msgs.length ? `<ul>${it.msgs.map(m => `<li class="m-${m.level}">${esc(m.text)}</li>`).join('')}</ul>` : (it.state === 'absent' ? '<span class="t-dim">Optional. The slot stays empty.</span>' : '')}</td></tr>`).join('')}</tbody></table>`;
  $('#btn-open').disabled = !ds;
}
async function entriesFromDrop(items) {
  const out = []; let top = '';
  const walk = (entry, path) => new Promise(res => {
    if (entry.isFile) entry.file(f => { out.push({path: path + entry.name, file: f}); res(); }, () => res());
    else if (entry.isDirectory) { if (!top) top = entry.name; const rd = entry.createReader(); const all = []; const more = () => rd.readEntries(async es => { if (!es.length) { for (const e of all) await walk(e, path + entry.name + '/'); res(); } else { all.push(...es); more(); } }, () => res()); more(); }
    else res();
  });
  const roots = []; for (const it of items) { const e = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null; if (e) roots.push(e); else if (it.getAsFile) { const f = it.getAsFile(); if (f) out.push({path: f.name, file: f}); } }
  for (const e of roots) await walk(e, '');
  return {list: out, name: top};
}
function openLoaded() {
  const res = pending.result; if (!res || !res.ds) return;
  const key = 'user:' + res.ds.id + ':' + Date.now(), files = {}; for (const [k, v] of pending.files) if (v !== '') files[k] = v;
  const entry = {key, builtin: false, ds: res.ds, report: res.report}; S.entries.push(entry);
  if (pending.raw) { res.ds.name = pending.name; }
  idbPut({key, name: pending.name, files, ext: pending.ext || null, savedAt: Date.now()}).then(ok => { entry.saved = ok; renderSaved(); });
  renderMenu(); setDataset(entry); $('#dlg-load').close(); pending.result = null; pending.files = null; pending.raw = null; pending.ext = null; renderReport();
}
function renderSaved() {
  const mine = S.entries.filter(e => !e.builtin);
  $('#saved').innerHTML = mine.length ? `<h3>Loaded in this browser</h3><ul>${mine.map(e => `<li><span>${esc(e.ds.name)}</span><button type="button" class="btn sm" data-open="${esc(e.key)}">Open</button><button type="button" class="btn sm" data-del="${esc(e.key)}">Remove</button></li>`).join('')}</ul><p class="t-dim">Kept in this browser only. Other people and other devices do not see them.</p>` : '';
}

/* ---------- remembering loaded locations (this browser only) ----------------------- */
function idb() { return new Promise(res => { try { const rq = indexedDB.open('selaras', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('datasets', {keyPath: 'key'}); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); } catch (e) { res(null); } }); }
async function idbPut(rec) { const db = await idb(); if (!db) return false; return new Promise(res => { try { const tx = db.transaction('datasets', 'readwrite'); tx.objectStore('datasets').put(rec); tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); } catch (e) { res(false); } }); }
async function idbAll() { const db = await idb(); if (!db) return []; return new Promise(res => { try { const rq = db.transaction('datasets').objectStore('datasets').getAll(); rq.onsuccess = () => res(rq.result || []); rq.onerror = () => res([]); } catch (e) { res([]); } }); }
async function idbDel(key) { const db = await idb(); if (!db) return; try { db.transaction('datasets', 'readwrite').objectStore('datasets').delete(key); } catch (e) { /* nothing to remove */ } }

/* ---------- the input-format page --------------------------------------------------- */
function renderFormat() {
  $('#format-body').innerHTML = `<p class="lead">One location is one folder. The file names, column names and units below are locked; the rows are yours. A slot whose file is missing stays empty in the app.</p>
    <div class="tree"><code>my_location/</code>${FILES.map(f => `<div><code>${f.name}</code><span>${f.required ? 'required' : 'optional'}${f.slot ? ' · slot: ' + f.slot : ''}</span></div>`).join('')}</div>
    <h3>Rules for every file</h3><ul class="rules"><li>Positions are decimal degrees in WGS84. Depth is in metres, positive down. Times are UTC in ISO 8601.</li><li>CSV files have one header row. Commas or semicolons both work, and so do decimal commas in semicolon files.</li><li>Leave a cell blank when a value was not measured. Do not write 0 or -999.</li><li>Extra columns and extra files are ignored and reported, never guessed at.</li></ul>
    ${FILES.map(f => `<section class="fmt"><h3><code>${f.name}</code> <span class="req ${f.required ? 'is' : ''}">${f.required ? 'required' : 'optional'}</span></h3><p>${esc(f.purpose)}</p>
      ${f.columns ? `<div class="hdr"><code id="hdr-${f.name.replace('.', '-')}">${f.columns.map(c => c.n).join(',')}</code><button type="button" class="btn sm" data-copy="hdr-${f.name.replace('.', '-')}">Copy header row</button></div>
        <div class="scroll"><table class="cols"><thead><tr><th>Column</th><th>Unit or type</th><th>Needed</th><th>Meaning</th></tr></thead><tbody>${f.columns.map(c => `<tr><td><code>${c.n}</code></td><td>${esc(c.unit || (c.t === 'time' ? 'UTC time' : c.t === 'num' ? 'number' : 'text'))}</td><td>${c.req ? 'yes' : ''}</td><td>${esc(c.d)}${c.alias ? `<span class="alias">Also read: ${c.alias.join(', ')}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="scroll"><table class="cols"><thead><tr><th>${f.kind === 'json' ? 'Key' : 'Header line'}</th><th>Type</th><th>Needed</th><th>Meaning</th></tr></thead><tbody>${f.keys.map(k => `<tr><td><code>${k[0]}</code></td><td>${k[1]}</td><td>${k[2] ? 'yes' : ''}</td><td>${esc(k[3])}</td></tr>`).join('')}</tbody></table></div>`}</section>`).join('')}
    <section class="fmt"><h3>Instrument files read directly</h3><p><code>*.cnv</code>: Sea-Bird CTD output from SBE Data Processing (binned or not). Each file becomes one cast named after its <code>** Station:</code> line or file name, positioned from the NMEA header. Channels used: depth or pressure, primary temperature and salinity, oxygen (µmol/kg; mL/L and % saturation are converted), fluorescence in mg/m³, C-Star beam transmission, turbidity. Downcast only; scans flagged bad are skipped. A .cnv replaces any <code>profiles.csv</code> rows with the same station id, and positions in <code>stations.csv</code> take priority over the header.</p></section>
    <section class="fmt"><h3>Status words</h3><p>Each slot in <code>dataset.json</code> carries one status, shown next to the slot so nobody mistakes a stand-in for a measurement.</p><ul class="rules">${Object.entries(STATUS).filter(([k]) => k !== 'unlabelled').map(([k, v]) => `<li>${pill(k)} <code>${k}</code> ${esc(v.hint)}</li>`).join('')}</ul>
    <p>Rows in <code>profiles.csv</code> can also carry a <code>flag</code>: measured, extended (padding added by software, drawn grey) or modelled.</p></section>`;
}

/* ---------- example folder as a .zip, built in the browser (standalone site only) ---- */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = -1; for (let i = 0; i < u8.length; i++) c = (c >>> 8) ^ CRC_T[(c ^ u8[i]) & 255]; return (c ^ -1) >>> 0; }
function makeZip(files) {                       // files: [{name, text}] -> Blob (stored, no compression)
  const enc = new TextEncoder(), parts = [], central = []; let offset = 0;
  const u16 = n => [n & 255, (n >>> 8) & 255], u32 = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
    const head = [0x50, 0x4b, 3, 4, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
    parts.push(new Uint8Array(head), name, data); central.push({name, crc, size: data.length, offset}); offset += head.length + name.length + data.length;
  }
  const start = offset;
  for (const c of central) {
    const h = [0x50, 0x4b, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c.crc), ...u32(c.size), ...u32(c.size), ...u16(c.name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(c.offset)];
    parts.push(new Uint8Array(h), c.name); offset += h.length + c.name.length;
  }
  parts.push(new Uint8Array([0x50, 0x4b, 5, 6, ...u16(0), ...u16(0), ...u16(central.length), ...u16(central.length), ...u32(offset - start), ...u32(start), ...u16(0)]));
  return new Blob(parts, {type: 'application/zip'});
}
function exampleZip(builtin) { const key = builtin.null_island_test ? 'null_island_test' : Object.keys(builtin)[0]; return {key, blob: makeZip(Object.entries(builtin[key]).map(([n, text]) => ({name: key + '/' + n, text})))}; }

/* ---------- start ------------------------------------------------------------------- */
async function init() {
  const builtin = S.examples = JSON.parse($('#builtin').textContent);   // example folders: opened on request only; the app ships empty
  initScene(); renderMenu(); renderFormat(); renderStartReads(); showStart(true);
  $('#btn-example').addEventListener('click', openExample);
  if (SELARAS_SITE) { $('#example-dl').innerHTML = '<p class="na"><button type="button" class="btn" id="btn-example-zip">Example .zip</button> synthetic, all six slots filled</p>';
    $('#btn-example-zip').addEventListener('click', () => { const {key, blob} = exampleZip(builtin), a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = key + '.zip'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); }); }
  $('#ds-select').addEventListener('change', e => { const en = S.entries.find(x => x.key === e.target.value); if (en) setDataset(en); });
  for (const ev of ['change', 'click']) { $('#slot-list').addEventListener(ev, e => keepFocus(() => onSlotInput(e))); $('#tools').addEventListener(ev, e => keepFocus(() => onTools(e))); }
  $('#view-select').addEventListener('change', e => applyStory(+e.target.value));
  $('#st-table').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) { e.preventDefault(); setGridRow(tr, false); toggleSelect(tr.dataset.id); } });
  $('#st-table').addEventListener('keydown', onGridKey);
  $('#st-table').addEventListener('focusin', e => { const tr = e.target.closest('tr[data-id]'); if (tr && tr.tabIndex !== 0) setGridRow(tr, false); });
  $('#sel-head').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) keepFocus(() => toggleSelect(b.dataset.id)); });
  $('#charts').addEventListener('pointermove', onChartMove); $('#charts').addEventListener('pointerleave', () => setHoverDepth(null));
  if (window.ResizeObserver) { let raf = 0; new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (S.ds && S.ds.varsPresent.length) fitCharts(); }); }).observe($('#charts')); }
  // dialogs
  const dl = $('#dlg-load'), df = $('#dlg-format');
  $('#btn-load').addEventListener('click', () => { renderSaved(); dl.showModal(); });
  $('#btn-format').addEventListener('click', () => df.showModal());
  initAnalysis();
  $('#link-format').addEventListener('click', e => { e.preventDefault(); dl.close(); df.showModal(); });
  for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
  for (const d of [dl, df]) d.addEventListener('click', e => { if (e.target === d) d.close(); });
  const fromPicker = (fs, folder) => { if (!fs.length) return; renderSaved(); if (!dl.open) dl.showModal(); takeFiles(fs.map(f => ({path: f.webkitRelativePath || f.name, file: f})), folder); };
  $('#start-folder').addEventListener('change', e => { const fs = [...e.target.files]; fromPicker(fs, fs.length ? (fs[0].webkitRelativePath || '').split('/')[0] : ''); e.target.value = ''; });
  $('#start-files').addEventListener('change', e => { fromPicker([...e.target.files], ''); e.target.value = ''; });
  const sz = $('#start-drop');
  for (const ev of ['dragenter', 'dragover']) sz.addEventListener(ev, e => { e.preventDefault(); sz.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) sz.addEventListener(ev, e => { e.preventDefault(); sz.classList.remove('over'); });
  sz.addEventListener('drop', async e => { const {list, name} = await entriesFromDrop([...e.dataTransfer.items]); if (list.length) { renderSaved(); dl.showModal(); takeFiles(list, name); } });
  $('#start-saved').addEventListener('click', e => { const o = e.target.closest('[data-open]'); if (o) { const en = S.entries.find(x => x.key === o.dataset.open); if (en) setDataset(en); } });
  $('#pick-folder').addEventListener('change', e => { const fs = [...e.target.files]; if (fs.length) takeFiles(fs.map(f => ({path: f.webkitRelativePath || f.name, file: f})), (fs[0].webkitRelativePath || '').split('/')[0]); e.target.value = ''; });
  $('#pick-files').addEventListener('change', e => { const fs = [...e.target.files]; if (fs.length) takeFiles(fs.map(f => ({path: f.name, file: f})), ''); e.target.value = ''; });
  const dz = $('#drop');
  for (const ev of ['dragenter', 'dragover']) dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('over'); });
  dz.addEventListener('drop', async e => { const {list, name} = await entriesFromDrop([...e.dataTransfer.items]); if (list.length) takeFiles(list, name); });
  $('#btn-open').addEventListener('click', openLoaded);
  $('#saved').addEventListener('click', e => { const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
    if (o) { const en = S.entries.find(x => x.key === o.dataset.open); if (en) { setDataset(en); dl.close(); } }
    if (d) { const key = d.dataset.del; S.entries = S.entries.filter(x => x.key !== key); idbDel(key); if (S.cur && S.cur.key === key) { if (S.entries[0]) setDataset(S.entries[0]); else { S.cur = null; S.ds = null; dl.close(); showStart(true); } } renderMenu(); renderSaved(); } });
  $('#format-body').addEventListener('click', async e => { const b = e.target.closest('[data-copy]'); if (!b) return; const el = document.getElementById(b.dataset.copy);
    try { await navigator.clipboard.writeText(el.textContent); b.textContent = 'Copied'; } catch (err) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); b.textContent = 'Selected: press Ctrl+C'; }
    setTimeout(() => { b.textContent = 'Copy header row'; }, 2200); });
  // locations saved earlier in this browser
  const saved = await idbAll();
  for (const rec of saved.sort((a, b) => a.savedAt - b.savedAt)) { try { const {ds, report} = buildDataset(new Map(Object.entries(rec.files)), rec.name); if (ds && rec.ext && typeof RAW !== 'undefined') RAW.attach(ds, rec.ext); if (ds) S.entries.push({key: rec.key, builtin: false, ds, report, saved: true}); } catch (e) { /* skip a record that no longer parses */ } }
  if (saved.length) { renderMenu(); renderStartSaved(); }
}
/* ---------- analysis panel ------------------------------------------------------------ */
S.anParams = {...ANALYSIS.DEFAULTS};
function analysisFor(ds) { if (!ds) return null; const key = JSON.stringify(S.anParams); if (!ds._an || ds._anKey !== key) { ds._an = ANALYSIS.run(ds, S.anParams); ds._anKey = key; } return ds._an; }
function renderAnalysis() {
  const f = $('#an-params'); for (const [k, v] of Object.entries({radiusKm: S.anParams.radiusKm, stationKm: S.anParams.stationKm, smoothM: S.anParams.smoothM, bandPct: Math.round(S.anParams.bandFrac * 100), limitM: S.anParams.limitM})) if (document.activeElement !== f.elements[k]) f.elements[k].value = v;
  if (!S.ds) { $('#an-body').innerHTML = '<p class="empty">Open a location first.</p>'; return; }
  if (!S.ds.casts.length) { $('#an-body').innerHTML = '<p class="empty">This location has no casts, so there is no boundary to find.</p>'; return; }
  const t0 = performance.now(), res = analysisFor(S.ds), ms = performance.now() - t0;
  const fmtCell = (v, d) => v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '<span class="t-dim">–</span>' : typeof v === 'number' ? fmt(v, d ?? 0) : esc(v);
  const posTag = p => ({above: '<span class="rel rel-above">▲ above</span>', inside: '<span class="rel rel-inside">◆ inside</span>', below: '<span class="rel rel-below">▼ below</span>'}[p] || esc(p));
  $('#an-body').innerHTML = ANALYSIS.tables(res).map(t => `<section class="an-t"><div class="an-h"><h3>${esc(t.title)}</h3><button type="button" class="btn sm" data-csv="${t.id}">Copy as CSV</button></div>${t.note ? `<p class="t-dim">${esc(t.note)}</p>` : ''}
    ${t.rows.length ? `<div class="scroll"><table class="ro an"><thead><tr>${t.cols.map(c => `<th${c[2] !== undefined ? ' class="n"' : ''}>${esc(c[1])}</th>`).join('')}</tr></thead><tbody>${t.rows.map(r => `<tr>${t.cols.map(([k, , d]) => `<td${d !== undefined ? ' class="n"' : ''}>${k === 'pos' || k === 'floorVsBand' ? posTag(r[k]) : k === 'taxon' ? `<em>${esc(r[k])}</em>` : fmtCell(r[k], d)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nothing to show.</p>'}</section>`).join('')
    + `<p class="t-dim">Computed in this browser in ${fmt(ms / 1000, 1)} s on a ${res.W} × ${res.H} grid (every ${plural(res.stride, 'seafloor cell')}).</p>`;
}
function initAnalysis() {
  const d = $('#dlg-analysis'), f = $('#an-params');
  $('#btn-analysis').addEventListener('click', () => { d.showModal(); renderAnalysis(); });
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  f.addEventListener('change', e => { const el = e.target, v = +el.value; if (!el.name || !Number.isFinite(v) || !el.checkValidity()) { el.reportValidity && el.reportValidity(); return; }
    if (el.name === 'bandPct') S.anParams.bandFrac = v / 100; else S.anParams[el.name] = v; renderAnalysis(); if (typeof buildBoundary === 'function') { buildBoundary(); requestDraw(); } });
  $('#an-reset').addEventListener('click', () => { S.anParams = {...ANALYSIS.DEFAULTS}; renderAnalysis(); if (typeof buildBoundary === 'function') { buildBoundary(); requestDraw(); } });
  $('#an-body').addEventListener('click', async e => { const b = e.target.closest('[data-csv]'); if (!b) return; const t = ANALYSIS.tables(analysisFor(S.ds)).find(x => x.id === b.dataset.csv), csv = ANALYSIS.csv(t);
    try { await navigator.clipboard.writeText(csv); b.textContent = 'Copied'; } catch (err) { const ta = document.createElement('textarea'); ta.value = csv; ta.className = 'an-copy'; b.after(ta); ta.select(); b.textContent = 'Selected: press Ctrl+C'; }
    setTimeout(() => { b.textContent = 'Copy as CSV'; }, 2200); });
}
/* ---------- empty start ---------------------------------------------------------------- */
function showStart(on) { $('#start').hidden = !on; $('.app').hidden = on;
  for (const id of ['#btn-dive', '#btn-analysis']) $(id).hidden = on;   // nothing to fly or analyse until a location is open
  document.body.classList.toggle('is-start', on); if (on) renderStartSaved(); }
function openExample() {
  const key = Object.keys(S.examples)[0], k = 'builtin:' + key; let en = S.entries.find(x => x.key === k);
  if (!en) { const {ds, report} = buildDataset(new Map(Object.entries(S.examples[key])), key); if (!ds) return; en = {key: k, builtin: true, ds, report}; S.entries.unshift(en); renderMenu(); }
  setDataset(en);
}
function renderStartSaved() {
  const mine = S.entries.filter(e => !e.builtin);
  $('#start-saved').innerHTML = mine.length ? `<h2>Loaded in this browser</h2><ul class="saved-list">${mine.map(e => `<li><span>${esc(e.ds.name)}</span><button type="button" class="btn sm" data-open="${esc(e.key)}">Open</button></li>`).join('')}</ul>` : '';
}
function renderStartReads() {
  const rows = typeof READER_LIST !== 'undefined' ? READER_LIST : [['Every slot', 'A folder in format 1 (Format spec)', ''], ['Profiles', 'Sea-Bird .cnv', '']];
  $('#start-reads').innerHTML = `<table class="reads"><thead><tr><th>Slot</th><th>Read</th><th>Recognised, not read</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table><p class="t-dim">Photos and videos in the folder are skipped without being opened.</p>`;
}
init();
