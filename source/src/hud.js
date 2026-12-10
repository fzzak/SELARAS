'use strict';
/* =====================================================================================
   Dive HUD: what the water is like at the ROV and where the boundary is, always with
   where each number comes from. Plus the boundary in the scene: the band sheet, the
   contact line, the seafloor tint inside the band, and biology at its true depth.
     water   within 500 m of a cast: that cast's measured value at the ROV's depth.
             Otherwise inverse-distance over the 3 nearest casts that have the variable.
             Below the deepest measured row: "no data". Extended rows are never used.
   ===================================================================================== */
const HUD = {t: 0, rel: null, noteUntil: 0, an: null, meas: new WeakMap()};
const HUD_VARS = [['temperature_c', 'T', '°C', 2], ['salinity_psu', 'S', 'PSU', 2], ['oxygen_umol_kg', 'O₂', 'µmol/kg', 0], ['chlorophyll_mg_m3', 'Chl', 'mg/m³', 2]];
const REL = {above: {glyph: '▲', word: 'above', css: 'rel-above'}, inside: {glyph: '◆', word: 'inside', css: 'rel-inside'}, below: {glyph: '▼', word: 'below', css: 'rel-below'}};
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/* ---------- the water at a point ------------------------------------------------------------ */
HUD.measured = (s, v) => { let m = HUD.meas.get(s); if (!m) HUD.meas.set(s, m = {}); if (!(v in m)) m[v] = s.prof ? ANALYSIS.measured(s.prof, v) : null; return m[v]; };
DIVE.waterAt = (e, n, d, ds = DIVE.ds) => {
  const x = e / 1000, y = n / 1000, out = {};
  for (const [v] of HUD_VARS) {
    const list = ds.casts.map(s => ({s, m: HUD.measured(s, v), km: Math.hypot(s.x - x, s.y - y)})).filter(c => c.m).sort((a, b) => a.km - b.km);
    if (!list.length) { out[v] = {v: NaN, src: 'not measured at this location', kind: 'none'}; continue; }
    const at = c => interpAt(c.m.d, c.m.x, d), deepest = c => c.m.d[c.m.d.length - 1];
    const c0 = list[0];
    if (c0.km <= 0.5) { const val = at(c0); out[v] = Number.isNaN(val) ? {v: NaN, kind: 'none', src: d > deepest(c0) ? `below measured depth (${c0.s.id} to ${fmtInt(deepest(c0))} m)` : `not measured at this depth (${c0.s.id})`}
      : {v: val, kind: 'measured', src: `measured, ${c0.s.id} (${fmt(c0.km, 1)} km)`, ids: [c0.s.id]}; continue; }
    const near3 = list.slice(0, 3), got = near3.map(c => ({c, val: at(c)})).filter(o => !Number.isNaN(o.val));
    if (!got.length) { const deep = Math.max(...near3.map(deepest)); out[v] = {v: NaN, kind: 'none', src: d > deep ? `below measured depth (nearest casts to ${fmtInt(deep)} m)` : 'not measured at this depth by the nearest casts'}; continue; }
    let sw = 0, sv = 0; for (const o of got) { const w = 1 / Math.max(1e-6, o.c.km) ** 2; sw += w; sv += w * o.val; }
    out[v] = {v: sv / sw, kind: 'interpolated', src: `interpolated from ${plural(got.length, 'cast')}, nearest ${fmt(got[0].c.km, 1)} km`, ids: got.map(o => o.c.s.id)};
  }
  return out;
};
/* nearest current vector (3D distance as core.js: km + depth x 0.02), within 5 km */
DIVE.currentAt = (e, n, d, ds = DIVE.ds) => { if (!ds.currents.length) return null; let best = null, bd = Infinity;
  for (const c of ds.currents) { const k = Math.hypot(c.x - e / 1000, c.y - n / 1000) + Math.abs(c.depth - d) * 0.02; if (k < bd) { bd = k; best = c; } }
  return best && bd < 5 ? {u: best.u, v: best.v, speed: best.speed, km: Math.hypot(best.x - e / 1000, best.y - n / 1000), depth: best.depth} : null; };

/* ---------- DOM -------------------------------------------------------------------------- */
function initDiveHud() {
  $('#hud').innerHTML = `
    <div class="hud-top"><canvas id="hud-tape" width="440" height="34" aria-hidden="true"></canvas><p class="hud-note" id="hud-note" role="status" aria-live="polite"></p></div>
    <div class="hud-col hud-left"><section class="hud-box hud-map" id="hud-map" aria-label="Map"><canvas id="minimap" role="img" aria-label="Map of the site from above: the ROV, dive tracks and sites. Click or tap a point to move the ROV there at the same depth."></canvas><div class="map-bar"><button type="button" class="btn sm" id="map-out" aria-label="Zoom the map out">−</button><button type="button" class="btn sm" id="map-in" aria-label="Zoom the map in">+</button><span id="map-hint" class="src">Click the map to move the ROV there</span></div></section><div class="hud-box hud-navbox"><dl class="hud-nav" id="hud-nav"></dl><label class="hud-speed"><span>Max speed</span><input type="range" id="hud-speed" min="0" max="1000" step="1" aria-describedby="hud-speed-v"><output id="hud-speed-v"></output></label></div>
    <section class="hud-box hud-water" aria-label="Water at the ROV"><h3>Water at the ROV</h3><table><tbody id="hud-water"></tbody></table></section>
    <section class="hud-box hud-bound" aria-label="Boundary here"><div id="hud-bound"></div></section></div>
    <div class="hud-col hud-right"><div class="hud-box hud-strip"><canvas id="hud-strip" width="92" height="360" aria-label="Depth strip: the band, the seafloor and the ROV on the same depth axis as Overview"></canvas></div>
    <div class="hud-box hud-cur"><canvas id="hud-arrow" width="44" height="44" aria-hidden="true"></canvas><p id="hud-cur-t"></p><button type="button" class="btn sm" id="hud-drift" aria-pressed="false">Drift: off</button></div></div>
    <div class="hud-keys"><button type="button" class="btn sm" id="hud-lights" aria-pressed="true">Lights</button><button type="button" class="btn sm" id="hud-help">Keys (H)</button><button type="button" class="btn sm" id="hud-over">Overview (O)</button><button type="button" class="btn sm" id="hud-rov">ROV model…</button><input type="file" id="hud-rov-file" accept=".glb,model/gltf-binary" hidden></div>
    <div class="hud-box hud-rov" id="hud-rov-panel" hidden role="group" aria-labelledby="hud-rov-t"><h3 id="hud-rov-t">ROV model</h3><p id="hud-rov-now"></p><p class="src">A .glb you choose is read on this computer and kept in this browser only. It is never uploaded and is not part of this page.</p><div class="site-btns"><button type="button" class="btn sm" id="hud-rov-pick">Choose a .glb…</button><button type="button" class="btn sm" id="hud-rov-flip">Turn the model around</button><button type="button" class="btn sm" id="hud-rov-reset">Use the drawn ROV</button><button type="button" class="btn sm" id="hud-rov-close">Close</button></div></div>
    <div class="hud-touch" id="hud-touch" aria-label="Touch controls">${[['ArrowUp', '▲', 'Forward'], ['ArrowLeft', '◀', 'Turn left'], ['ArrowRight', '▶', 'Turn right'], ['ArrowDown', '▼', 'Back'], ['q', 'Up', 'Ascend'], ['e', 'Down', 'Descend']].map(([k, t, l]) => `<button type="button" class="btn" data-key="${k}" aria-label="${l}">${t}</button>`).join('')}</div>`;
  // max speed slider: log scale, 0.2 m/s to 2 km/s
  const sl = $('#hud-speed'), L0 = Math.log10(DIVE.VMIN), L1 = Math.log10(DIVE.VMAX);
  HUD.syncSpeed = force => { if (force || document.activeElement !== sl) sl.value = Math.round((Math.log10(DIVE.vset) - L0) / (L1 - L0) * 1000);
    const t = DIVE.auto ? `autopilot, ${DIVE.TIERS[DIVE.tier].label}` : DIVE.TIERS[DIVE.tierOf(DIVE.vset)].label; $('#hud-speed-v').textContent = `${fmtV(DIVE.vset)}, ${t}`; sl.setAttribute('aria-valuetext', fmtV(DIVE.vset)); };
  sl.addEventListener('input', () => DIVE.setSpeed(Math.pow(10, L0 + sl.value / 1000 * (L1 - L0))));
  sl.addEventListener('change', () => $('#dive').focus({preventScroll: true}));
  initMap();
  $('#hud-drift').addEventListener('click', () => { DIVE.drift = !DIVE.drift; $('#hud-drift').setAttribute('aria-pressed', DIVE.drift); $('#hud-drift').textContent = 'Drift: ' + (DIVE.drift ? 'on' : 'off'); });
  $('#hud-lights').addEventListener('click', () => { DIVE.lights = !DIVE.lights; });
  $('#hud-help').addEventListener('click', () => DIVE.toggleHelp());
  $('#hud-over').addEventListener('click', () => setView('overview'));
  const rovPanel = $('#hud-rov-panel'), rovNow = () => { const k = DIVE.three ? DIVE.three.rovKind : 'procedural'; $('#hud-rov-now').textContent = k.startsWith('local: ') ? `Using your model, ${k.slice(7)}. If it flies backwards, turn it around.` : k === 'asset' ? 'Using the model built into this copy of the page.' : 'Using the drawn ROV.'; $('#hud-rov-reset').disabled = $('#hud-rov-flip').disabled = !k.startsWith('local: '); };
  HUD.rovNow = rovNow;
  $('#hud-rov').addEventListener('click', () => { rovPanel.hidden = !rovPanel.hidden; if (!rovPanel.hidden) { rovNow(); $('#hud-rov-pick').focus({preventScroll: true}); } });
  $('#hud-rov-close').addEventListener('click', () => { rovPanel.hidden = true; $('#hud-rov').focus({preventScroll: true}); });
  $('#hud-rov-pick').addEventListener('click', () => $('#hud-rov-file').click());
  $('#hud-rov-file').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; await HUD.useRovFile(f); });
  $('#hud-rov-flip').addEventListener('click', async () => { const rec = await DIVE.rovStore.get(); if (!rec) return; rec.flip = !rec.flip;
    try { const obj = await DIVE.parseRov(rec.bin, rec.flip); obj.name = 'ROV (your model)'; DIVE.swapRov(obj, 'local: ' + rec.name); await DIVE.rovStore.put(rec); DIVE.note(`${rec.name} turned around; the lamps moved to the new front.`); } catch (e) { /* already loaded once, so this does not fail */ } rovNow(); });
  $('#hud-rov-reset').addEventListener('click', async () => { await DIVE.rovStore.clear(); DIVE.swapRov(DIVE.procRov(), 'procedural'); rovNow(); DIVE.note('Drawn ROV back; your model is forgotten by this browser.'); });
  for (const b of document.querySelectorAll('#hud-touch [data-key]')) { const k = b.dataset.key;
    b.addEventListener('pointerdown', e => { e.preventDefault(); DIVE.keys.add(k); b.setPointerCapture(e.pointerId); }); for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => DIVE.keys.delete(k)); }
}
HUD.useRovFile = async f => {
  if (typeof THREE_EXTRA === 'undefined' || !DIVE.three) return;
  $('#hud-rov-now').textContent = `Reading ${f.name}…`;
  try { const bin = await f.arrayBuffer(), obj = await DIVE.parseRov(bin); obj.name = 'ROV (your model)';
    DIVE.swapRov(obj, 'local: ' + f.name); const kept = await DIVE.rovStore.put({name: f.name, bin, flip: false});
    DIVE.note(kept ? `Using ${f.name}. This browser will remember it.` : `Using ${f.name} for now; this browser cannot store it.`); }
  catch (err) { DIVE.note(`${f.name} is not a model this page can read. Choose a binary glTF (.glb) file.`); console.warn(err); }
  HUD.rovNow();
};
DIVE.note = text => { const el = $('#hud-note'); el.textContent = text; el.classList.add('on'); HUD.noteUntil = performance.now() + 4500; };

/* ---------- per frame (DOM at ~8 Hz, canvases every frame) ---------------------------------- */
DIVE.hudUpdate = dt => {
  const r = DIVE.rov, ds = DIVE.ds, now = performance.now();
  HUD.drawTape(r.hdg);
  if (HUD.noteUntil && now > HUD.noteUntil) { $('#hud-note').classList.remove('on'); HUD.noteUntil = 0; }
  if (now - HUD.t < 120) return; HUD.t = now;
  const p = DIVE.ll(r.e, r.n), alt = Number.isFinite(r.floor) ? r.floor - r.d : NaN; HUD.syncSpeed();
  $('#hud-nav').innerHTML = `<div><dt>Depth</dt><dd>${fmt(r.d, 1)} m</dd></div><div><dt>Altitude</dt><dd>${Number.isFinite(alt) ? fmt(alt, 1) + ' m' : '–'}</dd></div>
    <div><dt>Speed</dt><dd>${r.spd >= 100 ? fmt(r.spd / 1000, 2) + ' km/s' : fmt(r.spd, 1) + ' m/s'}</dd></div><div><dt>Heading</dt><dd>${String(Math.round(r.hdg) % 360).padStart(3, '0')}°</dd></div>
    <div class="wide"><dt>Position</dt><dd>${fmtLat(p.lat)} ${fmtLon(p.lon)}</dd></div>
    <div class="wide"><dt>Vertical exaggeration</dt><dd>${fmt(DIVE.localVE(Math.max(r.d, 1)), 1)}× at this depth</dd></div>`;
  // water at the ROV
  const w = DIVE.waterAt(r.e, r.n, r.d); HUD.lastWater = w;
  $('#hud-water').innerHTML = HUD_VARS.map(([v, short, unit, dec]) => { const o = w[v]; return `<tr data-var="${v}"><th scope="row">${short}</th><td class="n">${Number.isNaN(o.v) ? '<span class="nd">no data</span>' : fmt(o.v, dec) + ' ' + unit}</td><td class="src ${o.kind}">${esc(o.src)}</td></tr>`; }).join('');
  // boundary here
  const an = HUD.an, x = r.e / 1000, y = r.n / 1000, rows = [];
  let rel = null;
  for (const [key, label] of [['tc', 'Thermocline'], ['ox', 'Oxycline']]) {
    if (!an || !an.casts.some(c => c[key] !== null)) { if (key === 'tc') rows.push(`<p><b>${label} here</b> <span class="nd">no cast reaches it</span></p>`); continue; }
    const b = ANALYSIS.at(an, x, y, key);
    if (!b) { rows.push(`<p><b>${label} here</b> <span class="nd">no cast within ${fmtInt(an.o.radiusKm)} km</span></p>`); continue; }
    const band = b.up !== null && b.lo !== null ? `${fmtInt(b.up)}–${fmtInt(b.lo)} m` : `${fmtInt(b.z)} m (band edge not reached)`;
    const src = b.nearKm <= 0.5 ? `measured, ${b.nearId}` : `interpolated from ${plural(b.n, 'cast')}, ±${fmtInt(b.pm)} m`;
    const rr = ANALYSIS.relate(r.d, b); if (key === 'tc') { rel = rr; HUD.bandHere = b; }
    rows.push(`<p><b>${label} here</b> <span class="v">${band}</span> <span class="src">(${src})</span>${rr ? ` <span class="rel ${REL[rr.pos].css}">ROV ${REL[rr.pos].glyph} ${REL[rr.pos].word}${rr.dist ? ` (${fmtInt(rr.dist)} m)` : ''}</span>` : ''}</p>`);
  }
  $('#hud-bound').innerHTML = rows.join('');
  if (rel && HUD.rel && rel.pos !== HUD.rel) DIVE.note(rel.pos === 'inside' ? 'Entering the thermocline band' : HUD.rel === 'inside' ? `Leaving the thermocline band, now ${REL[rel.pos].word} it` : `Crossed the thermocline band, now ${REL[rel.pos].word} it`);
  HUD.rel = rel ? rel.pos : HUD.rel;
  // current
  const c = DIVE.currentAt(r.e, r.n, r.d); HUD.cur = c;
  $('#hud-cur-t').innerHTML = c ? `Current ${fmt(c.speed, 2)} m/s toward ${String(Math.round((Math.atan2(c.u, c.v) * 180 / Math.PI + 360) % 360)).padStart(3, '0')}°<br><span class="src">nearest vector ${fmt(c.km, 1)} km, ${fmtInt(c.depth)} m${DIVE.drift ? '; pushing the ROV' : ''}</span>` : '<span class="nd">No current data here</span>';
  HUD.drawArrow(c, r.hdg); HUD.drawStrip();
  // seen edge-on from inside the band the sheet would tint the whole view: fade it as the ROV nears its depth
  const sheet = DIVE.three && DIVE.three.extra.getObjectByName('thermocline sheet'); if (sheet) { const z = HUD.bandHere ? HUD.bandHere.z : NaN; sheet.material.opacity = Number.isFinite(z) ? Math.max(0.15, Math.min(1, Math.abs(r.d - z) / 30)) : 1; }
  $('#hud-lights').setAttribute('aria-pressed', DIVE.lights);
};
HUD.drawTape = hdg => {
  const cv = $('#hud-tape'), g = cv.getContext('2d'), W = cv.width, H = cv.height, pxDeg = W / 120;
  g.clearRect(0, 0, W, H); g.font = '11px ' + cssVar('--font-mono'); g.textAlign = 'center'; g.fillStyle = cssVar('--ink'); g.strokeStyle = cssVar('--ink-2');
  for (let a = Math.floor((hdg - 60) / 5) * 5; a <= hdg + 60; a += 5) { const x = W / 2 + (a - hdg) * pxDeg, n = ((a % 360) + 360) % 360, big = n % 30 === 0;
    g.beginPath(); g.moveTo(x, H - 2); g.lineTo(x, H - (big ? 11 : 6)); g.stroke(); if (big) g.fillText({0: 'N', 90: 'E', 180: 'S', 270: 'W'}[n] || String(n).padStart(3, '0'), x, 13); }
  g.fillStyle = cssVar('--ink'); g.beginPath(); g.moveTo(W / 2, H - 13); g.lineTo(W / 2 - 5, H - 21); g.lineTo(W / 2 + 5, H - 21); g.fill();
};
HUD.drawArrow = (c, hdg) => { const cv = $('#hud-arrow'), g = cv.getContext('2d'); g.clearRect(0, 0, 44, 44); g.strokeStyle = cssVar('--line-2'); g.beginPath(); g.arc(22, 22, 19, 0, 7); g.stroke();
  if (!c) return; const a = Math.atan2(c.u, c.v) - hdg * Math.PI / 180; g.save(); g.translate(22, 22); g.rotate(a); g.strokeStyle = g.fillStyle = cssVar('--slot-currents'); g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, 13); g.lineTo(0, -10); g.stroke(); g.beginPath(); g.moveTo(0, -15); g.lineTo(-5, -7); g.lineTo(5, -7); g.fill(); g.restore(); };
/* the depth strip uses Overview's axis (S.win, square-root or linear) and Overview's tick depths */
HUD.drawStrip = () => {
  const cv = $('#hud-strip'), g = cv.getContext('2d'), W = cv.width, H = cv.height, top = 10, bot = H - 10, r = DIVE.rov, win = S.win;
  const Y = d => top + (bot - top) * (S.vscale === 'sqrt' ? Math.sqrt(Math.max(0, d) / win) : Math.max(0, d) / win);
  g.clearRect(0, 0, W, H); g.font = '10px ' + cssVar('--font-mono'); g.textAlign = 'right'; g.textBaseline = 'middle';
  g.fillStyle = cssVar('--well'); g.fillRect(36, top, 22, bot - top);
  const b = HUD.bandHere; if (b && b.up !== null && b.lo !== null) { g.fillStyle = cssVar('--boundary'); g.globalAlpha = 0.55; g.fillRect(36, Y(b.up), 22, Math.max(2, Y(b.lo) - Y(b.up))); g.globalAlpha = 1; }
  if (Number.isFinite(r.floor)) { g.fillStyle = cssVar('--slot-seafloor'); g.fillRect(36, Y(r.floor), 22, bot - Y(r.floor)); }
  g.fillStyle = cssVar('--ink-2'); for (const t of DEPTH_TICKS) { if (t > win) break; const yy = Y(t); g.fillText(fmtInt(t), 32, yy); g.fillRect(58, yy, 4, 1); }
  const ry = Y(r.d); g.fillStyle = cssVar('--ink'); g.beginPath(); g.moveTo(60, ry); g.lineTo(70, ry - 5); g.lineTo(70, ry + 5); g.fill(); g.textAlign = 'left'; g.fillText('ROV', 72, ry);
};

/* ---------- the boundary in the scene ----------------------------------------------------- */
HUD.buildScene = () => {
  const T = DIVE.three, ds = DIVE.ds, an = HUD.an; T.extra.clear(); if (!an) return;
  const pink = new THREE.Color(cssVar('--boundary')), pinkL = pink.clone();
  // band sheet at the thermocline depth; opacity falls as ± grows; hidden inside rock
  const S2 = an.surf.tc; if (S2.n) {
    const k = Math.max(1, Math.ceil(Math.max(an.W, an.H) / 128)), nw = Math.floor((an.W - 1) / k) + 1, nh = Math.floor((an.H - 1) / k) + 1, pos = new Float32Array(nw * nh * 3), col = new Float32Array(nw * nh * 4), idx = [];
    for (let j = 0; j < nh; j++) for (let i = 0; i < nw; i++) { const gi = i * k, gj = j * k, q = gj * an.W + gi, z = S2.v[q], pm = S2.pm[q], lon = an.lonOf(gi), lat = an.latOf(gj), o = j * nw + i;
      const fl = -gridAt(ds.grid, lon, lat), e = ds.X(lon) * 1000, n = ds.Y(lat) * 1000; pos[o * 3] = e; pos[o * 3 + 1] = Number.isNaN(z) ? 0 : DIVE.depthY(z); pos[o * 3 + 2] = -n;
      col[o * 4] = pinkL.r; col[o * 4 + 1] = pinkL.g; col[o * 4 + 2] = pinkL.b; col[o * 4 + 3] = Number.isNaN(z) || !(fl > z) ? 0 : Math.max(0.03, 0.16 * (1 - Math.min(1, pm / 40))); }
    for (let j = 0; j < nh - 1; j++) for (let i = 0; i < nw - 1; i++) { const p = j * nw + i; idx.push(p, p + 1, p + nw, p + 1, p + nw + 1, p + nw); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 4)); geo.setIndex(idx);
    const sheet = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true})); sheet.name = 'thermocline sheet'; sheet.renderOrder = 2; T.extra.add(sheet);
  }
  // contact line (solid) and the band's top and base on the seafloor (dashed), drawn just above the floor
  const lineOf = (segs, dashed) => { const a = new Float32Array(segs.length * 6); segs.forEach((s, i) => { for (const [k, P] of [[0, s.a], [3, s.b]]) { a[i * 6 + k] = P.x * 1000; a[i * 6 + k + 1] = DIVE.depthY(P.z) + 1.5; a[i * 6 + k + 2] = -P.y * 1000; } });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); const L = new THREE.LineSegments(g, dashed ? new THREE.LineDashedMaterial({color: pink, dashSize: 25, gapSize: 18, transparent: true, opacity: 0.8}) : new THREE.LineBasicMaterial({color: pink})); if (dashed) L.computeLineDistances(); return L; };
  if (an.lines.tc.length) { const c = lineOf(an.lines.tc, false); c.name = 'contact line'; T.extra.add(c); }
  for (const k of ['tcUp', 'tcLo']) if (an.lines[k].length) T.extra.add(lineOf(an.lines[k], true));
  // tint and hatch the seafloor inside the band (the hatch keeps it readable without colour)
  const U = an.surf.tcUp, L = an.surf.tcLo; if (U.n && L.n) T.terrain.traverse(o => { if (!o.isMesh) return; const pa = o.geometry.attributes.position, ca = o.geometry.attributes.color; if (!o.geometry.userData.base) o.geometry.userData.base = ca.array.slice();
    const base = o.geometry.userData.base; for (let i = 0; i < pa.count; i++) { const e = pa.getX(i), n = -pa.getZ(i), d = DIVE.yDepth(pa.getY(i)), p = DIVE.ll(e, n);
      const gi = (p.lon - ds.grid.lon0) / (ds.grid.dx * an.stride), gj = (p.lat - ds.grid.lat0) / (ds.grid.dy * an.stride), u = ANALYSIS.sample(U, an.W, an.H, gi, gj).v, l = ANALYSIS.sample(L, an.W, an.H, gi, gj).v;
      let m = 0; if (d >= u && d <= l) m = (Math.floor((e + n) / 30) % 2 === 0) ? 0.55 : 0.25;
      ca.setXYZ(i, base[i * 3] * (1 - m) + pinkL.r * m, base[i * 3 + 1] * (1 - m) + pinkL.g * m, base[i * 3 + 2] * (1 - m) + pinkL.b * m); } ca.needsUpdate = true; });
  // biology at true depth, coloured and shaped by its place against the band
  const bio = new THREE.Group(); bio.name = 'biology'; T.extra.add(bio); HUD.bioGroup = bio;
  const geo = {above: new THREE.ConeGeometry(0.9, 1.6, 4), inside: new THREE.OctahedronGeometry(0.9), below: new THREE.ConeGeometry(0.9, 1.6, 4).rotateX(Math.PI), other: new THREE.SphereGeometry(0.6, 10, 8)};
  const mat = {above: cssVar('--rel-above'), inside: cssVar('--rel-inside'), below: cssVar('--rel-below'), other: cssVar('--ink-2')};
  for (const b of an.bio) { if (!Number.isFinite(b.depth) || !Number.isFinite(b.x)) continue; const kind = REL[b.pos] ? b.pos : 'other';
    const m = new THREE.Mesh(geo[kind], new THREE.MeshBasicMaterial({color: new THREE.Color(mat[kind]), fog: false})); m.position.set(b.x * 1000, DIVE.depthY(b.depth), -b.y * 1000); m.userData.rec = b; bio.add(m); }
};
HUD.scaleMarkers = () => { if (!HUD.bioGroup) return; const s = Math.max(1, DIVE.TIERS[DIVE.tier].chase / 9) * 1.2; for (const m of HUD.bioGroup.children) m.scale.setScalar(s); };
function onDiveEnter() {
  if (HUD.ds !== DIVE.ds || HUD.anKey !== DIVE.ds._anKey) { HUD.an = S.ds.casts.length ? analysisFor(S.ds) : null; HUD.ds = DIVE.ds; HUD.anKey = DIVE.ds._anKey; HUD.rel = null; if (DIVE.ready) HUD.buildScene(); }
  if (typeof DIVE.sitesEnter === 'function') DIVE.sitesEnter();
  // first visit on this browser: the three-step panel (H reopens it)
  let seen = true; try { seen = localStorage.getItem('selaras.diveIntro') === '1'; localStorage.setItem('selaras.diveIntro', '1'); } catch (e) { /* storage off: skip */ }
  if (!seen && DIVE.ready) DIVE.toggleHelp(true);
}
function onDiveLeave() { if (typeof DIVE.sitesLeave === 'function') DIVE.sitesLeave(); }
