'use strict';
/* =====================================================================================
   Dive sites: the places worth flying to, made from the data only.
     dives      each dive track (shapefile lowering or nav CSV), at its first fix
     casts      every station with a profile, at its band centre (or 50 m)
     biology    records within 200 m of each other grouped into one site
   Tab / Shift+Tab pick a site, G flies there, F follows the nearest dive track,
   a card opens within 300 m and Enter shows what was measured there. Every site
   visited goes into the end-of-dive table, next to what the analysis says.
   Also here: the mini-map (M) and the band and contact line in Overview.
   ===================================================================================== */
const SITES = {list: [], i: -1, visits: new Map(), near: null, open: false, t: 0, mapImg: null, mapT: 0};
const SITE_KIND = {dive: 'dive track', cast: 'cast', bio: 'biology'};
const CARD_KM = 0.3, CLUSTER_KM = 0.2;

DIVE.buildSites = ds => {
  const an = HUD.an, out = [], floorAt = (x, y) => DIVE.floorAt(x * 1000, y * 1000);
  const depthFor = (x, y, want) => { const fl = floorAt(x, y); let d = Number.isFinite(want) ? want : 50; if (Number.isFinite(fl)) d = Math.min(d, fl - 5); return Math.max(3, d); };
  for (const d of (ds.ext && ds.ext.dives) || []) { const pts = d.pts.filter(p => Number.isFinite(p.x)); if (!pts.length) continue; const p0 = pts.find(p => Number.isFinite(p.depth)) || pts[0];
    const dd = pts.map(p => p.depth).filter(Number.isFinite);
    out.push({kind: 'dive', id: 'Dive ' + d.name, x: p0.x, y: p0.y, d: depthFor(p0.x, p0.y, p0.depth), dive: d, info: dd.length ? `${plural(pts.length, 'fix', 'fixes')}, ${fmtInt(Math.min(...dd))}–${fmtInt(Math.max(...dd))} m` : plural(pts.length, 'fix', 'fixes')}); }
  for (const s of ds.casts) { const c = an ? an.casts.find(k => k.id === s.id) : null, b = an ? ANALYSIS.at(an, s.x, s.y) : null;
    out.push({kind: 'cast', id: s.id, x: s.x, y: s.y, d: depthFor(s.x, s.y, b ? b.z : 50), cast: s, an: c, info: `${s.type || 'cast'}, measured to ${fmtInt(s.metrics.measuredTo)} m`}); }
  // biology: greedy clusters of placed records, 200 m apart at most from the cluster's first record
  const recs = an ? an.bio.filter(b => Number.isFinite(b.x) && Number.isFinite(b.y)) : [], groups = [];
  for (const r of recs) { const g = groups.find(g => Math.hypot(g.x - r.x, g.y - r.y) <= CLUSTER_KM); if (g) g.recs.push(r); else groups.push({x: r.x, y: r.y, recs: [r]}); }
  groups.sort((a, b) => a.x - b.x).forEach((g, k) => { const ids = [...new Set(g.recs.map(r => r.id))], dd = g.recs.map(r => r.depth).filter(Number.isFinite), mean = dd.length ? dd.reduce((a, b) => a + b, 0) / dd.length : NaN;
    const taxa = [...new Set(g.recs.map(r => r.taxon).filter(Boolean))];
    out.push({kind: 'bio', id: ids.length === 1 ? ids[0] : `Biology ${k + 1}`, x: g.x, y: g.y, d: depthFor(g.x, g.y, mean), recs: g.recs, info: `${plural(g.recs.length, 'record')}${taxa.length ? ': ' + taxa.slice(0, 3).join(', ') + (taxa.length > 3 ? ` and ${taxa.length - 3} more` : '') : ''}`}); });
  return out;
};

/* ---------- the sites panel, the card and the beacon ------------------------------------------ */
function initSites() {
  const right = $('.hud-right'); const box = document.createElement('section'); box.className = 'hud-box hud-sites'; box.setAttribute('aria-label', 'Dive sites');
  box.innerHTML = `<h3>Sites</h3><p id="site-cur" aria-live="polite"></p><div class="site-btns"><button type="button" class="btn sm" data-step="-1">Previous</button><button type="button" class="btn sm" data-step="1">Next (Tab)</button><button type="button" class="btn sm" id="site-go">Go (G)</button><button type="button" class="btn sm" id="site-all" aria-expanded="false" aria-controls="site-list">All</button></div><ol id="site-list" class="site-list" hidden></ol>`;
  right.appendChild(box);
  box.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.step) DIVE.cycleSite(+b.dataset.step); else if (b.id === 'site-go') DIVE.autopilot(); else if (b.id === 'site-all') { const l = $('#site-list'); l.hidden = !l.hidden; b.setAttribute('aria-expanded', !l.hidden); }
    else if (b.dataset.site) { SITES.i = +b.dataset.site; renderSite(); DIVE.autopilot(); } });
  const card = document.createElement('section'); card.id = 'dive-card'; card.className = 'hud-box dive-card'; card.hidden = true; card.setAttribute('aria-live', 'polite'); $('#hud').appendChild(card);
  card.addEventListener('click', e => { if (e.target.closest('[data-card]')) DIVE.openNearest(); });
  $('#dive-end-copy').addEventListener('click', async e => { const b = e.currentTarget; try { await navigator.clipboard.writeText(SITES.csv || ''); b.textContent = 'Copied'; } catch (err) { b.textContent = 'Copy failed: select the table'; } setTimeout(() => { b.textContent = 'Copy as CSV'; }, 2200); });
  $('#dive-end-save').addEventListener('click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([SITES.csv || ''], {type: 'text/csv'})); a.download = `dive-${(S.ds.name || 'site').replace(/[^\w.-]+/g, '_')}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); });
}
DIVE.sitesEnter = () => {
  if (SITES.ds !== DIVE.ds || SITES.anKey !== HUD.anKey) { SITES.ds = DIVE.ds; SITES.anKey = HUD.anKey; SITES.list = DIVE.buildSites(DIVE.ds); SITES.i = -1; SITES.visits = new Map(); SITES.mapImg = null; buildBeacon(); }
  SITES.startT = SITES.startT || Date.now();
  $('#site-list').innerHTML = SITES.list.map((s, k) => `<li><button type="button" class="linkish" data-site="${k}">${esc(s.id)}</button> <span class="src">${SITE_KIND[s.kind]}</span></li>`).join('');
  renderSite();
};
DIVE.sitesLeave = () => { if (SITES.visits.size) showDiveEnd(); };
function buildBeacon() {
  const T = DIVE.three; if (!T) return; const old = T.scene.getObjectByName('site beacon'); if (old) T.scene.remove(old);
  const g = new THREE.Group(); g.name = 'site beacon'; g.visible = false;
  const pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)], stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({color: 0xe4e7ea, dashSize: 6, gapSize: 6, transparent: true, opacity: 0.7, fog: false}));
  stem.name = 'stem'; g.add(stem); const ring = new THREE.Mesh(new THREE.TorusGeometry(3, 0.25, 6, 32), new THREE.MeshBasicMaterial({color: 0xe4e7ea, fog: false})); ring.rotation.x = Math.PI / 2; ring.name = 'ring'; g.add(ring);
  T.scene.add(g); SITES.beacon = g;
}
function placeBeacon() {
  const g = SITES.beacon, s = SITES.list[SITES.i]; if (!g) return; g.visible = !!s; if (!s) return;
  const p = DIVE.world(s.x * 1000, s.y * 1000, s.d), top = DIVE.depthY(0), st = g.getObjectByName('stem');
  g.position.set(p.x, 0, p.z); st.geometry.setFromPoints([new THREE.Vector3(0, top, 0), new THREE.Vector3(0, p.y, 0)]); st.computeLineDistances();
  const ring = g.getObjectByName('ring'); ring.position.y = p.y; ring.scale.setScalar(Math.max(1, DIVE.TIERS[DIVE.tier].chase / 9));
}
function renderSite() {
  const s = SITES.list[SITES.i], el = $('#site-cur'); if (!el) return;
  if (!SITES.list.length) { el.innerHTML = '<span class="nd">No sites: this folder has no dives, casts or placed biology.</span>'; return; }
  if (!s) { el.innerHTML = `${plural(SITES.list.length, 'site')}. Tab picks the next one.`; placeBeacon(); return; }
  const r = DIVE.rov, km = Math.hypot(s.x - r.e / 1000, s.y - r.n / 1000), brg = (Math.atan2(s.x * 1000 - r.e, s.y * 1000 - r.n) * 180 / Math.PI + 360) % 360;
  el.innerHTML = `<b>${esc(s.id)}</b>, ${SITE_KIND[s.kind]} (${SITES.i + 1} of ${SITES.list.length})<br><span class="src">${km < 1 ? fmtInt(km * 1000) + ' m' : fmt(km, km < 10 ? 2 : 1) + ' km'}, bearing ${String(Math.round(brg) % 360).padStart(3, '0')}°, target ${fmtInt(s.d)} m</span>`;
  placeBeacon();
}
DIVE.cycleSite = step => { if (!SITES.list.length) return; SITES.i = SITES.i < 0 ? (step > 0 ? 0 : SITES.list.length - 1) : (SITES.i + step + SITES.list.length) % SITES.list.length; renderSite(); DIVE.note(`Site: ${SITES.list[SITES.i].id}. G flies there.`); };

/* ---------- autopilot and track following --------------------------------------------------- */
DIVE.autopilot = () => {
  if (!SITES.list.length) return DIVE.note('No sites to fly to.');
  if (SITES.i < 0) { const r = DIVE.rov; let best = 0, bd = Infinity; SITES.list.forEach((s, k) => { const d = Math.hypot(s.x - r.e / 1000, s.y - r.n / 1000); if (d < bd) { bd = d; best = k; } }); SITES.i = best; renderSite(); }
  const s = SITES.list[SITES.i]; DIVE.auto = {kind: 'site', site: s, t: {e: s.x * 1000, n: s.y * 1000, d: s.d}};
  DIVE.note(`Autopilot to ${s.id}. Any movement key takes over.`);
};
DIVE.follow = () => {
  const r = DIVE.rov, dives = ((DIVE.ds.ext && DIVE.ds.ext.dives) || []).filter(d => d.pts.some(p => Number.isFinite(p.x)));
  if (!dives.length) return DIVE.note('No dive tracks in this folder to follow.');
  const cur = SITES.list[SITES.i], pick = cur && cur.kind === 'dive' ? cur.dive : dives.map(d => ({d, k: Math.min(...d.pts.filter(p => Number.isFinite(p.x)).map(p => Math.hypot(p.x * 1000 - r.e, p.y * 1000 - r.n)))})).sort((a, b) => a.k - b.k)[0].d;
  const pts = []; for (const p of pick.pts) { if (!Number.isFinite(p.x)) continue; const q = {e: p.x * 1000, n: p.y * 1000, d: Number.isFinite(p.depth) ? p.depth : (pts.length ? pts[pts.length - 1].d : 20)}, last = pts[pts.length - 1];
    if (!last || Math.hypot(q.e - last.e, q.n - last.n, q.d - last.d) >= 40) pts.push(q); }
  const fl = q => { const f = DIVE.floorAt(q.e, q.n); if (Number.isFinite(f)) q.d = Math.min(q.d, f - 2.5); return q; }; pts.forEach(fl);
  let i0 = 0, bd = Infinity; pts.forEach((q, k) => { const d = Math.hypot(q.e - r.e, q.n - r.n); if (d < bd) { bd = d; i0 = k; } });
  if (i0 >= pts.length - 2) i0 = 0;   // nearest the end: fly the whole dive from its start
  DIVE.auto = {kind: 'follow', name: pick.name, pts, i: i0};
  DIVE.note(`Following dive ${pick.name}, ${plural(pts.length, 'point')}. Any movement key takes over.`);
};
DIVE.cancelAuto = why => { if (!DIVE.auto) return; DIVE.auto = null; DIVE.note(why === 'keys' ? 'Autopilot off: you have the controls' : 'Autopilot off'); };
DIVE.autoInput = () => {
  const a = DIVE.auto, r = DIVE.rov; if (!a) return null;
  const t = a.kind === 'follow' ? a.pts[a.i] : a.t, de = t.e - r.e, dn = t.n - r.n, dh = Math.hypot(de, dn), dd = t.d - r.d, reach = a.kind === 'follow' ? 25 : 12, reachD = a.kind === 'follow' ? 8 : 3;
  if (dh < reach && Math.abs(dd) < reachD) {
    if (a.kind === 'follow' && a.i < a.pts.length - 1) { a.i++; return DIVE.autoInput(); }
    DIVE.tier = 0; DIVE.note(a.kind === 'follow' ? `End of dive ${a.name}` : `Arrived at ${a.site.id}`); SITES.arrived = a.kind === 'site' ? a.site : null; return null; }
  // speed comes from the distance (about distance / 2.5 s), so any tier that covers it will do; the camera pulls back only for long legs
  const want = Math.max(dh, Math.abs(dd) * 8), tier = want > 300 ? 2 : 1; DIVE.tier = tier; const vmax = DIVE.TIERS[tier].v;
  const brg = Math.atan2(de, dn) * 180 / Math.PI, diff = ((brg - r.hdg + 540) % 360) - 180;
  const cruise = a.kind === 'follow' && a.i < a.pts.length - 1 && tier === 1 ? 10 / vmax : 0;   // keep moving along the track instead of stopping at every fix
  const near = dh < reach, fwd = near ? 0 : Math.abs(diff) < 30 ? 1 : 0;
  return {fwd, yaw: near ? 0 : Math.max(-1, Math.min(1, diff / 25)), yawRate: 90, vert: Math.max(-1, Math.min(1, dd / (vmax * 0.6 * 3))), boost: false,
    stop: r.spd > vmax * 1.3 || (near && Math.hypot(r.ve, r.vn) > 0.5), speedScale: Math.max(0.5 / vmax, cruise, Math.min(1, dh / (vmax * 2.5)))};
};

/* ---------- per frame: the nearest site within 300 m, its card, visits ---------------------- */
DIVE.sitesUpdate = () => {
  const now = performance.now(); placeBeacon(); if (now - SITES.t < 150) return; SITES.t = now;
  const r = DIVE.rov, x = r.e / 1000, y = r.n / 1000; let best = null, bd = Infinity;
  for (const s of SITES.list) { const d = Math.hypot(s.x - x, s.y - y); if (d < bd) { bd = d; best = s; } }
  const near = best && bd <= CARD_KM ? best : null;
  if (near !== SITES.near) { SITES.near = near; SITES.open = false; }
  if (near) logVisit(near, bd);
  renderCard(bd); renderSite();
};
function logVisit(s, km) {
  const r = DIVE.rov, v = SITES.visits.get(s), an = HUD.an;
  if (v && v.km <= km) return;
  const b = an ? ANALYSIS.at(an, s.x, s.y) : null, rel = ANALYSIS.relate(r.d, b), w = DIVE.waterAt(r.e, r.n, r.d);   // read now: the HUD's copy can be up to 120 ms old
  SITES.visits.set(s, {s, km, t: Date.now(), depth: r.d, floor: r.floor, b, rel, T: w.temperature_c, O: w.oxygen_umol_kg, order: v ? v.order : SITES.visits.size});
}
function renderCard(km) {
  const el = $('#dive-card'), s = SITES.near; if (!el) return; el.hidden = !s; if (!s) return;
  const head = `<p><b>${esc(s.id)}</b>, ${SITE_KIND[s.kind]}, ${fmtInt(km * 1000)} m away. <span class="src">${esc(s.info)}</span></p>`;
  if (!SITES.open) { el.innerHTML = head + '<button type="button" class="btn sm" data-card>Details (Enter)</button>'; return; }
  el.innerHTML = head + detailHtml(s) + '<button type="button" class="btn sm" data-card>Close (Esc)</button>';
}
const relTag = pos => REL[pos] ? `<span class="rel ${REL[pos].css}">${REL[pos].glyph} ${REL[pos].word}</span>` : `<span class="nd">${esc(pos || '–')}</span>`;
function detailHtml(s) {
  const m = v => v === null || v === undefined || !Number.isFinite(v) ? '<span class="nd">not reached</span>' : fmtInt(v) + ' m';
  if (s.kind === 'cast') { const c = s.an || {}; return `<table class="card-t"><tbody>
    <tr><th scope="row">Thermocline</th><td>${m(c.tc)}${c.tcUp !== null && c.tcLo !== null && c.tcUp !== undefined ? ` (band ${fmtInt(c.tcUp)}–${fmtInt(c.tcLo)} m)` : ''}</td></tr>
    <tr><th scope="row">D20</th><td>${m(c.d20)}</td></tr><tr><th scope="row">Mixed layer</th><td>${m(c.mld)}</td></tr>
    <tr><th scope="row">Oxycline</th><td>${m(c.ox)}</td></tr><tr><th scope="row">O₂ minimum</th><td>${m(c.o2min)}</td></tr>
    <tr><th scope="row">Seafloor</th><td>${Number.isFinite(s.cast.floor) ? fmtInt(s.cast.floor) + ' m' : '–'}</td></tr></tbody></table><p class="src">From the cast itself, measured rows only (Analysis has the parameters).</p>`; }
  if (s.kind === 'bio') return `<table class="card-t"><thead><tr><th scope="col">Record</th><th scope="col">Taxon</th><th scope="col" class="n">Depth</th><th scope="col">Against the band</th></tr></thead><tbody>${s.recs.slice(0, 8).map(r => `<tr><td>${esc(r.id)}</td><td>${esc(r.taxon || '–')}</td><td class="n">${Number.isFinite(r.depth) ? fmtInt(r.depth) + ' m' : '–'}</td><td>${relTag(r.pos)}${r.dist ? ` ${fmtInt(r.dist)} m` : ''}</td></tr>`).join('')}</tbody></table>${s.recs.length > 8 ? `<p class="src">and ${s.recs.length - 8} more in Analysis</p>` : ''}`;
  const d = s.dive, ts = d.pts.map(p => p.t).filter(Boolean); return `<p>${esc(s.info)}${ts.length ? `<br><span class="src">${esc(String(ts[0]).replace('T', ' ').slice(0, 16))} to ${esc(String(ts[ts.length - 1]).replace('T', ' ').slice(0, 16))}, from ${esc(d.file || 'nav')}</span>` : ''}</p><p class="src">F follows this track.</p>`;
}
DIVE.openNearest = () => { if (!SITES.near) return DIVE.note('Nothing within 300 m. Tab picks a site, G flies there.'); SITES.open = !SITES.open; renderCard(Math.hypot(SITES.near.x - DIVE.rov.e / 1000, SITES.near.y - DIVE.rov.n / 1000)); };
DIVE.escape = () => {
  if (DIVE.help) { DIVE.toggleHelp(false); return true; }
  const rp = $('#hud-rov-panel'); if (rp && !rp.hidden) { rp.hidden = true; $('#hud-rov').focus({preventScroll: true}); return true; }
  if (SITES.open) { SITES.open = false; SITES.t = 0; return true; }
  if (DIVE.auto) { DIVE.cancelAuto(); return true; }
  if (DIVE.map) { DIVE.map = false; $('#minimap').hidden = true; return true; }
  return false;
};

/* ---------- end of dive: each site visited, next to what the analysis says -------------------- */
SITES.rows = () => [...SITES.visits.values()].sort((a, b) => a.order - b.order).map(v => ({
  site: v.s.id, type: SITE_KIND[v.s.kind], closest_m: Math.round(v.km * 1000), rov_depth_m: +v.depth.toFixed(1),
  band_top_m: v.b && v.b.up !== null ? +v.b.up.toFixed(1) : null, band_base_m: v.b && v.b.lo !== null ? +v.b.lo.toFixed(1) : null, thermocline_m: v.b ? +v.b.z.toFixed(1) : null, pm_m: v.b ? +v.b.pm.toFixed(1) : null,
  band_source: v.b ? (v.b.nearKm <= 0.5 ? `measured, ${v.b.nearId}` : `interpolated from ${v.b.n} casts`) : 'no cast in range', rov_vs_band: v.rel ? v.rel.pos : '',
  records_vs_band: v.s.kind === 'bio' ? ['above', 'inside', 'below'].map(p => `${v.s.recs.filter(r => r.pos === p).length} ${p}`).join(', ') : '',
  temperature_c: Number.isNaN(v.T.v) ? null : +v.T.v.toFixed(2), temperature_source: v.T.src, oxygen_umol_kg: Number.isNaN(v.O.v) ? null : +v.O.v.toFixed(0)}));
function showDiveEnd() {
  const rows = SITES.rows(); if (!rows.length) return; const cols = Object.keys(rows[0]);
  SITES.csv = [cols.join(','), ...rows.map(r => cols.map(c => ANALYSIS.cell(r[c])).map(v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(','))].join('\n') + '\n';
  const head = {site: 'Site', type: 'Type', closest_m: 'Closest (m)', rov_depth_m: 'ROV depth (m)', band_top_m: 'Band top (m)', band_base_m: 'Band base (m)', pm_m: '± (m)', band_source: 'Band from', rov_vs_band: 'ROV vs band', records_vs_band: 'Records vs band', temperature_c: 'T at ROV (°C)', temperature_source: 'T from'};
  const show = Object.keys(head);
  $('#dive-end-body').innerHTML = `<p class="src">${plural(rows.length, 'site')} visited. The band comes from Analysis with its current parameters; the water values are what the HUD showed at the closest approach.</p>
    <div class="scroll"><table class="ro an" id="dive-end-table"><thead><tr>${show.map(c => `<th scope="col"${/_m$|_c$/.test(c) ? ' class="n"' : ''}>${head[c]}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${show.map(c => c === 'rov_vs_band' ? `<td>${r[c] ? relTag(r[c]) : '<span class="nd">–</span>'}</td>` : `<td${/_m$|_c$/.test(c) ? ' class="n"' : ''}>${r[c] === null || r[c] === '' ? '–' : c === 'temperature_c' ? fmt(r[c], 2) : esc(String(r[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const d = $('#dlg-dive-end'); if (!d.open) d.showModal();
}

/* ---------- mini-map ------------------------------------------------------------------------- */
DIVE.drawMap = () => {
  const now = performance.now(); if (now - SITES.mapT < 100) return; SITES.mapT = now;
  const cv = $('#minimap'), g = cv.getContext('2d'), W = cv.width, H = cv.height, ds = DIVE.ds, B = DIVE.bounds(ds), sc = Math.min(W / (B.e1 - B.e0), H / (B.n1 - B.n0)), ox = (W - (B.e1 - B.e0) * sc) / 2, oy = (H - (B.n1 - B.n0) * sc) / 2;
  const X = e => ox + (e - B.e0) * sc, Y = n => H - oy - (n - B.n0) * sc;
  if (!SITES.mapImg) { const img = g.createImageData(W, H), gr = ds.grid, dmax = Math.max(1, -gr.min || fullDepth(ds));
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const e = B.e0 + (i - ox) / sc, n = B.n0 + (H - oy - j) / sc, p = DIVE.ll(e, n), z = gridAt(gr, p.lon, p.lat), k = (j * W + i) * 4;
      if (Number.isNaN(z)) { img.data[k + 3] = 0; continue; } const c = z >= 0 ? DIVE.LAND : DIVE.ramp(DIVE.FLOOR, Math.sqrt(-z / dmax)); img.data[k] = c[0] * 255; img.data[k + 1] = c[1] * 255; img.data[k + 2] = c[2] * 255; img.data[k + 3] = 255; }
    SITES.mapImg = img; }
  g.putImageData(SITES.mapImg, 0, 0);
  const an = HUD.an; if (an && an.lines.tc.length) { g.strokeStyle = cssVar('--boundary'); g.lineWidth = 1.5; g.beginPath(); for (const s of an.lines.tc) { g.moveTo(X(s.a.x * 1000), Y(s.a.y * 1000)); g.lineTo(X(s.b.x * 1000), Y(s.b.y * 1000)); } g.stroke(); }
  g.strokeStyle = 'rgba(228,231,234,.6)'; g.lineWidth = 1; for (const d of (ds.ext && ds.ext.dives) || []) { g.beginPath(); let pen = false; for (const p of d.pts) { if (!Number.isFinite(p.x)) { pen = false; continue; } g[pen ? 'lineTo' : 'moveTo'](X(p.x * 1000), Y(p.y * 1000)); pen = true; } g.stroke(); }
  SITES.list.forEach((s, k) => { const x = X(s.x * 1000), y = Y(s.y * 1000); g.fillStyle = k === SITES.i ? cssVar('--ink') : s.kind === 'bio' ? cssVar('--slot-biology') : s.kind === 'cast' ? cssVar('--slot-physics') : cssVar('--slot-stations');
    g.beginPath(); if (s.kind === 'cast') g.arc(x, y, 3, 0, 7); else if (s.kind === 'bio') { g.moveTo(x, y - 3.5); g.lineTo(x + 3.5, y + 3); g.lineTo(x - 3.5, y + 3); } else g.rect(x - 2.5, y - 2.5, 5, 5); g.fill(); });
  const r = DIVE.rov, h = r.hdg * Math.PI / 180; g.save(); g.translate(X(r.e), Y(r.n)); g.rotate(h); g.fillStyle = cssVar('--ink'); g.strokeStyle = cssVar('--well'); g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, -7); g.lineTo(5, 5); g.lineTo(0, 2); g.lineTo(-5, 5); g.closePath(); g.stroke(); g.fill(); g.restore();
};

/* ---------- Overview: the thermocline band surface and the contact line ------------------------ */
function buildBoundary() {
  S.boundLines = null; if (!R) return; R.removeMesh('bound');
  if (!S.showBound || !S.ds || !S.ds.casts.length || !visibleSlot('physics') || typeof ANALYSIS === 'undefined') return;
  const an = analysisFor(S.ds), U = an.surf.tc; if (!U.n) return; const ds = S.ds;
  const k = Math.max(1, Math.ceil(Math.max(an.W, an.H) / 120)), nw = Math.floor((an.W - 1) / k) + 1, nh = Math.floor((an.H - 1) / k) + 1, pos = new Float32Array(nw * nh * 3), col = new Uint8Array(nw * nh * 4), ok = new Uint8Array(nw * nh), c = hex2rgb(cssVar('--boundary'));
  for (let j = 0; j < nh; j++) for (let i = 0; i < nw; i++) { const gi = i * k, gj = j * k, q = gj * an.W + gi, z = U.v[q], pm = U.pm[q], lon = an.lonOf(gi), lat = an.latOf(gj), o = j * nw + i, fl = -gridAt(ds.grid, lon, lat);
    ok[o] = !Number.isNaN(z) && fl > z && z <= S.win ? 1 : 0; pos[o * 3] = sx(ds.X(lon)); pos[o * 3 + 1] = sy(Number.isNaN(z) ? 0 : z); pos[o * 3 + 2] = sz(ds.Y(lat));
    col.set([c[0], c[1], c[2], Math.round(255 * Math.max(0.05, 0.2 * (1 - Math.min(1, pm / 40))))], o * 4); }
  const idx = []; for (let j = 0; j < nh - 1; j++) for (let i = 0; i < nw - 1; i++) { const a = j * nw + i, b = a + 1, cc = a + nw, d = cc + 1; if (ok[a] && ok[b] && ok[cc] && ok[d]) idx.push(a, b, cc, b, d, cc); }
  R.setMesh('bound', {pos, col, idx: nw * nh > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), blend: true, order: 2});
  S.boundLines = an.lines.tc;
}
function drawBoundary(ctx, P) {
  const L = S.boundLines; if (!L || !L.length) return; ctx.strokeStyle = cssVar('--boundary'); ctx.lineWidth = 2; ctx.beginPath();
  for (const s of L) { const a = P(sx(s.a.x), sy(s.a.z), sz(s.a.y)), b = P(sx(s.b.x), sy(s.b.z), sz(s.b.y)); if (!a[2] || !b[2]) continue; ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); } ctx.stroke();
}

initDive(); initSites();
