'use strict';
/* =====================================================================================
   Dive: a Three.js (r160) view of the same dataset, flown with an ROV. Overview stays the
   custom renderer in gl.js/scene.js; Dive never changes the dataset or the selection.
   World: x = east (m), z = -north (m), y = up, with the depth axis shared with Overview
   (square-root or linear, scale HWATER x half the area), so the vertical exaggeration is
   the same as Overview's and is printed in the HUD at the ROV's depth.
   ===================================================================================== */
const DIVE = {
  on: false, ready: false, ds: null, three: null, raf: 0, last: 0, keys: new Set(), help: false, map: false, debug: false, lights: true, drift: false,
  tier: 0, vset: 1, map: true, TIERS: [{v: 1, label: 'precise', chase: 9}, {v: 25, label: 'survey', chase: 70}, {v: 1000, label: 'transit', chase: 1600}],
  rov: {e: 0, n: 0, d: 0, hdg: 0, ve: 0, vn: 0, vd: 0, spd: 0}, yawRate: 0, look: {yaw: 0, pitch: 0.4}, ft: [], reduce: false, auto: null,
};
DIVE.reduceMQ = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

/* ---------- geometry shared with Overview -------------------------------------------- */
DIVE.halfM = ds => Math.max(ds.halfX, ds.halfY) * 1000;
DIVE.depthY = d => { const ds = DIVE.ds, H = HWATER * DIVE.halfM(ds), f = Math.max(0, d) / S.win; return -H * (S.vscale === 'sqrt' ? Math.sqrt(f) : f); };
DIVE.yDepth = y => { const ds = DIVE.ds, H = HWATER * DIVE.halfM(ds), f = Math.max(0, -y / H); return (S.vscale === 'sqrt' ? f * f : f) * S.win; };
DIVE.localVE = d => { const ds = DIVE.ds, base = HWATER * DIVE.halfM(ds) / S.win; return S.vscale === 'sqrt' ? base * 0.5 / Math.sqrt(Math.max(d, 1) / S.win) : base; };
DIVE.ll = (e, n) => ({lon: DIVE.ds.lonC + e / 1000 / DIVE.ds.kx, lat: DIVE.ds.latC + n / 1000 / DIVE.ds.ky});
DIVE.floorAt = (e, n) => { const p = DIVE.ll(e, n), z = gridAt(DIVE.ds.grid, p.lon, p.lat); return Number.isNaN(z) ? NaN : -z; };
DIVE.world = (e, n, d) => new THREE.Vector3(e, DIVE.depthY(d), -n);
DIVE.bounds = ds => { const g = ds.grid; return {e0: ds.X(g.lon0) * 1000, e1: ds.X(g.lon1) * 1000, n0: ds.Y(g.lat0) * 1000, n1: ds.Y(g.lat1) * 1000}; };
DIVE.ramp = (stops, t) => { t = Math.max(0, Math.min(1, t)); const k = Math.min(stops.length - 2, Math.floor(t * (stops.length - 1))), f = t * (stops.length - 1) - k; const a = stops[k], b = stops[k + 1]; return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; };
DIVE.hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
DIVE.FLOOR = ['#2b3a42', '#3f5560', '#5d7480', '#8a9ca3', '#c2c8c4'].reverse().map(DIVE.hex);   // shallow light -> deep dark (design note)
DIVE.LAND = DIVE.hex('#5b5a4f');
DIVE.WATER = [DIVE.hex('#14303d'), DIVE.hex('#071219')];

/* ---------- seafloor: tiles with two levels of detail, hillshaded vertex colours ------- */
DIVE.buildTerrain = (ds, group) => {
  const g = ds.grid, fine = Math.max(1, Math.ceil(Math.max(g.ncols, g.nrows) / 1024)), coarse = fine * 4, T = 64 * fine;
  const mx = 111320 * Math.cos(ds.latC * Math.PI / 180) * g.dx, my = 110574 * g.dy;            // cell size in metres
  const elev = (i, j) => g.data[Math.min(g.nrows - 1, j) * g.ncols + Math.min(g.ncols - 1, i)];
  const sun = new THREE.Vector3(-1, 1.4, -1).normalize(), dmax = Math.max(50, -g.min);
  const tile = (i0, j0, st) => {
    const ni = Math.floor(Math.min(T, g.ncols - 1 - i0) / st) + 1, nj = Math.floor(Math.min(T, g.nrows - 1 - j0) / st) + 1; if (ni < 2 || nj < 2) return null;
    const pos = new Float32Array(ni * nj * 3), col = new Float32Array(ni * nj * 3), ok = new Uint8Array(ni * nj);
    for (let b = 0; b < nj; b++) for (let a = 0; a < ni; a++) {
      const i = Math.min(g.ncols - 1, i0 + a * st), j = Math.min(g.nrows - 1, j0 + b * st), z = elev(i, j), k = b * ni + a, lon = g.lon0 + i * g.dx, lat = g.lat0 + j * g.dy;
      const e = ds.X(lon) * 1000, n = ds.Y(lat) * 1000, d = Number.isNaN(z) ? 0 : -z;
      pos[k * 3] = e; pos[k * 3 + 1] = z >= 0 ? 0 : DIVE.depthY(d); pos[k * 3 + 2] = -n; ok[k] = Number.isNaN(z) ? 0 : 1;
      // hillshade from the true (unexaggerated) slope, so shading does not change with the depth axis
      const zx = (elev(Math.min(g.ncols - 1, i + 1), j) - elev(Math.max(0, i - 1), j)) / (2 * mx), zy = (elev(i, Math.min(g.nrows - 1, j + 1)) - elev(i, Math.max(0, j - 1))) / (2 * my);
      const nrm = new THREE.Vector3(-(zx || 0) * 3, 1, (zy || 0) * 3).normalize(), sh = 0.45 + 0.75 * Math.max(0, nrm.dot(sun));
      const c = z >= 0 ? DIVE.LAND : DIVE.ramp(DIVE.FLOOR, Math.sqrt(d / dmax));
      const lin = new THREE.Color().setRGB(Math.min(1, c[0] * sh), Math.min(1, c[1] * sh), Math.min(1, c[2] * sh), THREE.SRGBColorSpace); col[k * 3] = lin.r; col[k * 3 + 1] = lin.g; col[k * 3 + 2] = lin.b;
    }
    // triangles wound counter-clockwise seen from above (rows run north, which is -z)
    const idx = []; for (let b = 0; b < nj - 1; b++) for (let a = 0; a < ni - 1; a++) { const p = b * ni + a, q = p + 1, r = p + ni, s = r + 1; if (ok[p] && ok[q] && ok[r] && ok[s]) idx.push(p, q, r, q, s, r); }
    if (!idx.length) return null;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx); geo.computeVertexNormals(); geo.computeBoundingSphere(); return geo;
  };
  const mat = new THREE.MeshLambertMaterial({vertexColors: true}); let nTiles = 0, tris = 0;
  const span = Math.hypot(T * mx, T * my);
  for (let j0 = 0; j0 < g.nrows - 1; j0 += T) for (let i0 = 0; i0 < g.ncols - 1; i0 += T) {
    const gf = tile(i0, j0, fine); if (!gf) continue; const gc = tile(i0, j0, coarse) || gf;
    const lod = new THREE.LOD(); lod.addLevel(new THREE.Mesh(gf, mat), 0); lod.addLevel(new THREE.Mesh(gc, mat), span * 2.5);
    lod.position.set(0, 0, 0); lod.autoUpdate = true; group.add(lod); nTiles++; tris += gf.index.count / 3;
  }
  return {nTiles, tris, fine, coarse};
};

/* ---------- the ROV: prepared asset when inlined, otherwise a procedural one ------------ */
DIVE.procRov = () => {
  const grp = new THREE.Group(); grp.name = 'ROV (procedural)';
  const frame = new THREE.MeshStandardMaterial({color: 0x2a2d31, roughness: 0.7, metalness: 0.3}), foam = new THREE.MeshStandardMaterial({color: 0xd9a62b, roughness: 0.8}), lamp = new THREE.MeshStandardMaterial({color: 0x111111, emissive: 0xbfe3ff, emissiveIntensity: 2});
  const box = (w, h, l, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m); o.position.set(x, y, z); grp.add(o); return o; };
  box(2.2, 0.55, 2.8, foam, 0, 1.75, 0);                                      // buoyancy block on top
  for (const x of [-1, 1]) { box(0.12, 1.5, 2.9, frame, x, 0.8, 0); box(0.12, 0.12, 2.9, frame, x, 0.05, 0); }  // side frames and skids
  box(2.1, 0.1, 0.12, frame, 0, 1.45, 1.4); box(2.1, 0.1, 0.12, frame, 0, 1.45, -1.4);
  box(1.9, 1.0, 0.08, frame, 0, 0.9, -1.42); box(0.5, 0.35, 0.3, foam, 0, 2.1, -1.1);   // back plate and tether termination: the back reads at a glance
  for (const [x, z] of [[-0.85, 1.2], [0.85, 1.2], [-0.85, -1.2], [0.85, -1.2]]) { const t = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.4, 12), frame); t.rotation.z = Math.PI / 2; t.position.set(x, 0.9, z); grp.add(t); }
  for (const x of [-0.6, 0.6]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.18, 16), lamp); l.rotation.x = Math.PI / 2; l.position.set(x, 1.35, 1.5); l.name = 'RovLightEmission'; grp.add(l); }
  const cam = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), new THREE.MeshStandardMaterial({color: 0x0b0d10, roughness: 0.2, metalness: 0.6})); cam.position.set(0, 0.95, 1.45); grp.add(cam);
  grp.userData.lampZ = 1.5; grp.userData.lampY = 1.35; return grp;
};
/* A glTF ROV from bytes. Scaled to about 3 m long if its units are clearly not metres; RovLightEmission glows. */
DIVE.parseRov = async (bin, flip = false) => {
  const gltf = await new Promise((res, rej) => new THREE_EXTRA.GLTFLoader().parse(bin, '', res, rej));
  // wrapped so the model can be turned around (its front is +z unless flipped) and the lamps found afterwards
  const obj = new THREE.Group(); obj.add(gltf.scene); gltf.scene.rotation.y = flip ? Math.PI : 0; obj.userData.flip = flip; obj.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()), big = Math.max(size.x, size.y, size.z);
  if (!(big > 0)) throw new Error('the model has no geometry');
  if (big > 50 || big < 0.3) obj.scale.setScalar(3 / big);
  let lampY = null;
  obj.traverse(o => { if (o.isMesh && o.material && o.material.name === 'RovLightEmission') { o.material.emissive = new THREE.Color(0.6, 0.85, 1); o.material.emissiveIntensity = 3; o.material.toneMapped = false;
    const bb = new THREE.Box3().setFromObject(o); lampY = (bb.min.y + bb.max.y) / 2; } });
  const bb = new THREE.Box3().setFromObject(obj);
  obj.userData.lampY = lampY !== null ? lampY : (bb.min.y + bb.max.y) / 2; obj.userData.lampZ = bb.max.z + 0.1;   // lamps light the water ahead of the frame, not the frame itself
  return obj;
};
/* Which ROV: one the user picked on this computer (kept in this browser only), then one inlined by a private
   --with-rov build, else the drawn one. The public page never contains a model. */
DIVE.loadRov = async () => {
  if (typeof THREE_EXTRA !== 'undefined') {
    const local = await DIVE.rovStore.get();
    if (local) { try { const obj = await DIVE.parseRov(local.bin, !!local.flip); obj.name = 'ROV (your model)'; return {obj, kind: 'local: ' + local.name}; } catch (e) { /* fall through to the others */ } }
    const el = document.getElementById('rov-glb'), b64 = el ? el.textContent.trim() : '';
    // the build leaves only the placeholder comment when no asset is inlined
    if (b64.length >= 1000) { try { const obj = await DIVE.parseRov(Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer); obj.name = 'ROV (asset)'; return {obj, kind: 'asset'}; }
      catch (e) { return {obj: DIVE.procRov(), kind: 'procedural (asset failed to load: ' + e.message + ')'}; } }
  }
  return {obj: DIVE.procRov(), kind: 'procedural'};
};
/* the picked model lives in its own IndexedDB database, apart from saved locations */
DIVE.rovStore = {
  db: () => new Promise(res => { try { const rq = indexedDB.open('selaras-rov', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('rov'); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); } catch (e) { res(null); } }),
  get: async () => { const db = await DIVE.rovStore.db(); if (!db) return null; return new Promise(res => { try { const rq = db.transaction('rov').objectStore('rov').get('model'); rq.onsuccess = () => res(rq.result || null); rq.onerror = () => res(null); } catch (e) { res(null); } }); },
  put: async rec => { const db = await DIVE.rovStore.db(); if (!db) return false; return new Promise(res => { try { const tx = db.transaction('rov', 'readwrite'); tx.objectStore('rov').put(rec, 'model'); tx.oncomplete = () => res(true); tx.onerror = () => res(false); } catch (e) { res(false); } }); },
  clear: async () => { const db = await DIVE.rovStore.db(); if (!db) return; try { db.transaction('rov', 'readwrite').objectStore('rov').delete('model'); } catch (e) { /* nothing stored */ } },
};
/* put a different ROV into the running scene and move the lamps to its front */
DIVE.swapRov = (obj, kind) => {
  const T = DIVE.three; if (!T) return; T.rovG.remove(T.rov);
  T.rov.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach(m => { for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose(); m.dispose(); }); });
  T.rovG.add(obj); T.rov = obj; T.rovKind = kind;
  for (const sp of T.lamps) { sp.position.y = obj.userData.lampY; sp.position.z = obj.userData.lampZ; sp.target.position.y = obj.userData.lampY - 6; sp.target.position.z = obj.userData.lampZ + 20; }
};

/* ---------- scene setup ------------------------------------------------------------------- */
DIVE.init3 = async ds => {
  const cv = $('#dive-gl'); let renderer;
  try { renderer = new THREE.WebGLRenderer({canvas: cv, antialias: true, powerPreference: 'high-performance'}); } catch (e) { return false; }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(62, 1, 0.3, 4e5);
  scene.fog = new THREE.FogExp2(0x14303d, 0.002); scene.background = new THREE.Color(0x14303d);
  const hemi = new THREE.HemisphereLight(0xbfd9e6, 0x0b0d10, 1.6), sunL = new THREE.DirectionalLight(0xffffff, 1.2); sunL.position.set(-1, 2, -1); scene.add(hemi, sunL);
  const terrain = new THREE.Group(); scene.add(terrain); const tinfo = DIVE.buildTerrain(ds, terrain);
  // sea surface: a faint plane seen from below
  const sz = DIVE.halfM(ds) * 2.4, surf = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), new THREE.MeshBasicMaterial({color: 0x3d7186, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false}));
  surf.rotation.x = -Math.PI / 2; scene.add(surf);
  // dive tracks as 3D lines at their true depth
  const tracks = new THREE.Group(); scene.add(tracks);
  for (const d of (ds.ext && ds.ext.dives) || []) { const pts = d.pts.filter(p => Number.isFinite(p.depth)).map(p => DIVE.world(p.x * 1000, p.y * 1000, p.depth)); if (pts.length < 2) continue;
    const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({color: 0xc9ced3, transparent: true, opacity: 0.85})); ln.name = 'dive ' + d.name; tracks.add(ln); }
  // ROV + its lamps
  const {obj: rov, kind} = await DIVE.loadRov(); const rovG = new THREE.Group(); rovG.add(rov); scene.add(rovG);
  const lamps = []; for (const x of [-0.6, 0.6]) { const sp = new THREE.SpotLight(0xdff2ff, 900, 90, 0.45, 0.6, 1.4); sp.position.set(x, rov.userData.lampY, rov.userData.lampZ); const tg = new THREE.Object3D(); tg.position.set(x * 2, rov.userData.lampY - 6, rov.userData.lampZ + 20); rovG.add(sp, tg); sp.target = tg; lamps.push(sp); }
  // marine snow (capped), not under reduced motion
  const NS = 1200, snowPos = new Float32Array(NS * 3); for (let i = 0; i < NS * 3; i++) snowPos[i] = (Math.random() - 0.5) * 80;
  const snowGeo = new THREE.BufferGeometry(); snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snow = new THREE.Points(snowGeo, new THREE.PointsMaterial({color: 0xcfd8dc, size: 0.12, transparent: true, opacity: 0.55, depthWrite: false})); snow.frustumCulled = false; scene.add(snow);
  DIVE.three = {renderer, scene, cam, hemi, sunL, terrain, tinfo, surf, tracks, rov, rovG, lamps, snow, snowBase: new THREE.Vector3(), rovKind: kind, extra: new THREE.Group()};
  scene.add(DIVE.three.extra);
  return true;
};

/* ---------- entering and leaving ------------------------------------------------------------ */
/* the surface above the site centre, or the nearest point with at least 10 m of water when the centre is land or reef */
DIVE.startPoint = () => { const ok = (e, n) => { const f = DIVE.floorAt(e, n); return Number.isFinite(f) && f >= 10; }; if (ok(0, 0)) return {e: 0, n: 0};
  const b = DIVE.bounds(DIVE.ds), step = Math.max(10, (b.e1 - b.e0) / 400);
  for (let rad = step; rad < (b.e1 - b.e0); rad += step) for (let k = 0; k < 64; k++) { const a = k / 64 * Math.PI * 2, e = Math.sin(a) * rad, n = Math.cos(a) * rad; if (e > b.e0 && e < b.e1 && n > b.n0 && n < b.n1 && ok(e, n)) return {e, n}; }
  return {e: 0, n: 0}; };
DIVE.resetRov = ds => { const r = DIVE.rov, p0 = DIVE.startPoint(); Object.assign(r, {e: p0.e, n: p0.n, d: 0, hdg: 0, ve: 0, vn: 0, vd: 0, spd: 0}); DIVE.yawRate = 0; DIVE.look = {yaw: 0, pitch: 0.4}; DIVE.tier = 0; DIVE.vset = 1; DIVE.auto = null; };
async function setView(v) {
  if (v === 'dive' && !S.ds) return;
  if (v === S.view) return;
  if (v === 'dive') {
    if (DIVE.ds !== S.ds) { DIVE.dispose(); DIVE.ds = S.ds; $('#dive-msg').textContent = 'Building the seafloor…'; $('#dive-msg').hidden = false; $('#dive').hidden = false;
      await new Promise(r => setTimeout(r, 30));
      const ok = typeof THREE !== 'undefined' && await DIVE.init3(S.ds);
      if (!ok) { $('#dive-msg').textContent = 'Dive needs WebGL, which this browser has turned off. Overview, the table and the charts still work.'; DIVE.ready = false; }
      else { DIVE.ready = true; DIVE.resetRov(S.ds); $('#dive-msg').hidden = true; }
    }
    S.view = 'dive'; DIVE.on = true; $('#dive').hidden = false; document.body.classList.add('is-dive'); $('#btn-dive').textContent = 'Overview'; $('#btn-dive').setAttribute('aria-pressed', 'true');
    if (typeof onDiveEnter === 'function') onDiveEnter();
    DIVE.resize(); $('#dive').focus({preventScroll: true}); DIVE.start();
  } else {
    S.view = 'overview'; DIVE.on = false; DIVE.stop(); DIVE.keys.clear(); $('#dive').hidden = true; document.body.classList.remove('is-dive'); $('#btn-dive').textContent = 'Dive'; $('#btn-dive').setAttribute('aria-pressed', 'false');
    if (typeof onDiveLeave === 'function') onDiveLeave();
    if (typeof requestDraw === 'function') requestDraw();
    $('#btn-dive').focus({preventScroll: true});
  }
}
S.view = 'overview';
DIVE.dispose = () => { const t = DIVE.three; if (!t) return; t.scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach(m => { for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose(); m.dispose(); }); }); t.renderer.dispose(); DIVE.three = null; DIVE.ready = false; };
DIVE.resize = () => { const t = DIVE.three; if (!t) return; const cv = $('#dive-gl'), w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return; t.renderer.setSize(w, h, false); t.cam.aspect = w / h; t.cam.updateProjectionMatrix(); };
DIVE.start = () => { if (DIVE.raf || !DIVE.ready || document.hidden) return; DIVE.last = performance.now(); DIVE.raf = requestAnimationFrame(DIVE.frame); };
DIVE.stop = () => { if (DIVE.raf) cancelAnimationFrame(DIVE.raf); DIVE.raf = 0; };

/* ---------- physics ------------------------------------------------------------------------- */
DIVE.input = () => { const k = DIVE.keys, has = (...a) => a.some(x => k.has(x));
  return {fwd: (has('ArrowUp', 'w') ? 1 : 0) - (has('ArrowDown', 's') ? 1 : 0), yaw: (has('ArrowRight', 'd') ? 1 : 0) - (has('ArrowLeft', 'a') ? 1 : 0),
    vert: (has('e', 'PageDown') ? 1 : 0) - (has('q', 'PageUp') ? 1 : 0), boost: k.has('Shift'), stop: k.has(' ')}; };
DIVE.step = dt => {
  // the pilot's max speed sets the view tier (chase distance, fog); the autopilot picks its own tier
  if (!DIVE.auto) DIVE.tier = DIVE.tierOf(DIVE.vset);
  const r = DIVE.rov, ds = DIVE.ds, tier = DIVE.TIERS[DIVE.tier], vmax = DIVE.auto ? tier.v : DIVE.vset;
  let inp = DIVE.input();
  if (DIVE.auto && typeof DIVE.autoInput === 'function') { const a = DIVE.autoInput(dt); if (a) inp = a; else DIVE.auto = null; }
  const boost = inp.boost ? 2.5 : 1, tau = inp.stop ? 0.25 : 1.5, k = 1 - Math.exp(-dt / tau);
  DIVE.yawRate += ((inp.yaw * (inp.yawRate || 55)) - DIVE.yawRate) * (1 - Math.exp(-dt / 0.35));
  r.hdg = (r.hdg + DIVE.yawRate * dt + 360) % 360;
  const h = r.hdg * Math.PI / 180, tv = inp.fwd * vmax * boost * (inp.speedScale || 1), te = Math.sin(h) * tv, tn = Math.cos(h) * tv, td = inp.vert * vmax * 0.6 * boost;
  r.ve += (te - r.ve) * k; r.vn += (tn - r.vn) * k; r.vd += (td - r.vd) * k;
  // quadratic drag, scaled to the tier so every tier tops out near its speed
  const sp = Math.hypot(r.ve, r.vn), drag = 0.15 * sp * sp / (vmax * boost * 4) * dt; if (sp > 1e-6 && !inp.fwd) { const f = Math.max(0, 1 - drag / sp); r.ve *= f; r.vn *= f; }
  let de = r.ve * dt, dn = r.vn * dt;
  if (DIVE.drift && typeof DIVE.currentAt === 'function') { const c = DIVE.currentAt(r.e, r.n, r.d); if (c) { de += c.u * dt; dn += c.v * dt; } }
  const b = DIVE.bounds(ds), m = 5;
  r.e = Math.max(b.e0 + m, Math.min(b.e1 - m, r.e + de)); r.n = Math.max(b.n0 + m, Math.min(b.n1 - m, r.n + dn));
  r.d = Math.max(0, r.d + r.vd * dt);
  const fl = DIVE.floorAt(r.e, r.n); r.floor = fl; if (Number.isFinite(fl)) { if (r.d > fl - 2) { r.d = Math.max(0, fl - 2); if (r.vd > 0) r.vd = 0; } }
  r.spd = Math.hypot(r.ve, r.vn, r.vd);
};

/* ---------- per frame --------------------------------------------------------------------- */
DIVE.frame = now => {
  DIVE.raf = 0; if (!DIVE.on || !DIVE.ready) return;
  const dt = Math.min(0.05, (now - DIVE.last) / 1000); DIVE.last = now;
  const t0 = performance.now();
  DIVE.step(dt); DIVE.place(now / 1000, dt);
  if (typeof DIVE.hudUpdate === 'function') DIVE.hudUpdate(dt);
  if (typeof DIVE.sitesUpdate === 'function') DIVE.sitesUpdate(dt);
  DIVE.three.renderer.render(DIVE.three.scene, DIVE.three.cam);
  if (DIVE.map && typeof DIVE.drawMap === 'function') DIVE.drawMap();
  const ft = performance.now() - t0; DIVE.ft.push({ft, dt: dt * 1000}); if (DIVE.ft.length > 120) DIVE.ft.shift();
  if (DIVE.debug) DIVE.drawDebug();
  DIVE.raf = requestAnimationFrame(DIVE.frame);
};
DIVE.place = (t, dt) => {
  const T = DIVE.three, r = DIVE.rov, reduce = DIVE.reduce, tier = DIVE.TIERS[DIVE.tier];
  const p = DIVE.world(r.e, r.n, r.d); T.rovG.position.copy(p); T.rovG.rotation.y = -r.hdg * Math.PI / 180 + Math.PI;
  for (const l of T.lamps) l.visible = DIVE.lights;
  // chase camera: behind and above the ROV, orbit with the mouse
  // the camera sits behind the ROV (heading + 180°), turned by the mouse; a = compass bearing from the ROV to the camera
  const dist = tier.chase, a = (r.hdg + 180) * Math.PI / 180 + DIVE.look.yaw, pitch = DIVE.look.pitch;
  const camPos = new THREE.Vector3(p.x + Math.sin(a) * Math.cos(pitch) * dist, p.y + Math.sin(pitch) * dist, p.z - Math.cos(a) * Math.cos(pitch) * dist);
  if (camPos.y > -0.5 && r.d > 1) camPos.y = Math.min(camPos.y, -0.5);
  const bob = reduce ? 0 : Math.sin(t * 1.3) * 0.05 * Math.min(1, dist / 10);
  T.cam.position.lerp(camPos, Math.min(1, dt * 6) || 1); T.cam.position.y += bob; T.cam.lookAt(p.x, p.y + 0.8, p.z);
  // water: darker and denser with depth (design note: #14303d at 0 m -> #071219 at >= 1000 m)
  const f = Math.min(1, Math.sqrt(r.d / 1000)), c = DIVE.ramp(DIVE.WATER, f), col = new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  T.scene.fog.color.copy(col); T.scene.background.copy(col);
  // visibility is set in true metres and divided by the local vertical exaggeration, so the seafloor below fades as it would unexaggerated
  const vis = [140, 450, 7000][DIVE.tier] * (1 - 0.45 * f); T.scene.fog.density = 1.6 / (vis * Math.max(1, DIVE.localVE(Math.max(r.d, 5)) * 0.5));
  T.hemi.intensity = 1.6 * (1 - 0.85 * f) + 0.05; T.sunL.intensity = 1.2 * (1 - f);
  // marine snow around the camera, drifting down slowly; not under reduced motion
  T.snow.visible = !reduce && tier.v <= 25 && r.d > 2;
  if (T.snow.visible) { const pos = T.snow.geometry.attributes.position, a = pos.array, c0 = T.cam.position; const cur = typeof HUD !== 'undefined' && HUD.cur, cu = cur ? cur.u * dt : 0, cv = cur ? cur.v * dt : 0;   // the snow moves with the measured current, in true metres
    for (let i = 0; i < a.length; i += 3) { a[i] += cu; a[i + 2] -= cv; a[i + 1] -= dt * 0.15;
    for (let k = 0; k < 3; k++) { const rel = a[i + k] - (c0.getComponent(k) - T.snowBase.getComponent(k)); if (rel > 40) a[i + k] -= 80; else if (rel < -40) a[i + k] += 80; } }
    T.snowBase.set(0, 0, 0); pos.needsUpdate = true; }
};
DIVE.drawDebug = () => { const a = DIVE.ft, n = a.length || 1, ft = a.reduce((s, x) => s + x.ft, 0) / n, dt = a.reduce((s, x) => s + x.dt, 0) / n, worst = Math.max(...a.map(x => x.dt)), info = DIVE.three.renderer.info;
  $('#dive-debug').textContent = `${fmt(1000 / dt, 0)} fps   frame ${fmt(dt, 1)} ms (worst ${fmt(worst, 0)})   work ${fmt(ft, 1)} ms   draws ${info.render.calls}   tris ${fmtInt(info.render.triangles)}   tiles ${DIVE.three.tinfo.nTiles}   ROV ${DIVE.three.rovKind}`; };
DIVE.fps = () => { const a = DIVE.ft, n = a.length || 1, dt = a.reduce((s, x) => s + x.dt, 0) / n; return {fps: 1000 / dt, worstMs: Math.max(...a.map(x => x.dt)), n: a.length}; };

/* ---------- keys and pointer ------------------------------------------------------------------- */
DIVE.MOVE = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'w', 'a', 's', 'd', 'q', 'e', 'PageUp', 'PageDown', 'Shift', ' ']);
function initDive() {
  const el = $('#dive'); DIVE.reduce = !!(DIVE.reduceMQ && DIVE.reduceMQ.matches); if (DIVE.reduceMQ) DIVE.reduceMQ.addEventListener('change', e => { DIVE.reduce = e.matches; });
  $('#btn-dive').addEventListener('click', () => setView(S.view === 'dive' ? 'overview' : 'dive'));
  document.addEventListener('keydown', e => {
    if (!DIVE.on) return; if (e.ctrlKey || e.altKey || e.metaKey) return;
    const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.target.closest('dialog[open]')) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((k === 'Enter' || k === ' ') && tag === 'button') return;   // a focused HUD button gets its own Enter and Space
    if (DIVE.MOVE.has(k)) { e.preventDefault(); if (k !== 'Shift' && DIVE.auto && !e.repeat && typeof DIVE.cancelAuto === 'function') DIVE.cancelAuto('keys'); DIVE.keys.add(k); return; }
    if (k === 'Tab' && typeof DIVE.cycleSite === 'function') { e.preventDefault(); DIVE.cycleSite(e.shiftKey ? -1 : 1); return; }
    const act = {o: () => setView('overview'), Escape: () => (typeof DIVE.escape === 'function' && DIVE.escape()) || setView('overview'), h: () => DIVE.toggleHelp(), l: () => { DIVE.lights = !DIVE.lights; DIVE.note && DIVE.note(DIVE.lights ? 'Lights on' : 'Lights off'); },
      m: () => { DIVE.map = !DIVE.map; $('#hud-map').hidden = !DIVE.map; }, '[': () => DIVE.setSpeed(DIVE.vset / 1.5, true), ']': () => DIVE.setSpeed(DIVE.vset * 1.5, true), '`': () => { DIVE.debug = !DIVE.debug; $('#dive-debug').hidden = !DIVE.debug; },
      g: () => DIVE.autopilot && DIVE.autopilot(), f: () => DIVE.follow && DIVE.follow(), Enter: () => DIVE.openNearest && DIVE.openNearest()}[k];
    if (act) { e.preventDefault(); act(); }
  });
  document.addEventListener('keyup', e => { const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; DIVE.keys.delete(k); if (k === 'Shift') DIVE.keys.delete('Shift'); });
  window.addEventListener('blur', () => DIVE.keys.clear());
  const cv = $('#dive-gl'); let drag = null;
  cv.addEventListener('pointerdown', e => { drag = {x: e.clientX, y: e.clientY, yaw: DIVE.look.yaw, pitch: DIVE.look.pitch}; cv.setPointerCapture(e.pointerId); el.focus({preventScroll: true}); });
  cv.addEventListener('pointermove', e => { if (!drag) return; DIVE.look.yaw = drag.yaw - (e.clientX - drag.x) * 0.006; DIVE.look.pitch = Math.max(-0.5, Math.min(1.35, drag.pitch + (e.clientY - drag.y) * 0.005)); });
  const up = () => { drag = null; }; cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('dblclick', () => { DIVE.look = {yaw: 0, pitch: 0.4}; });
  el.addEventListener('wheel', e => { if (!DIVE.on) return; e.preventDefault(); DIVE.setSpeed(DIVE.vset * (e.deltaY < 0 ? 1.5 : 1 / 1.5), true); }, {passive: false});
  new ResizeObserver(() => DIVE.resize()).observe($('#dive-gl'));
  document.addEventListener('visibilitychange', () => { if (document.hidden) DIVE.stop(); else if (DIVE.on) DIVE.start(); });
  $('#dive-help-close').addEventListener('click', () => DIVE.toggleHelp(false));
  if (typeof initDiveHud === 'function') initDiveHud();
}
/* max speed: 0.2 m/s to 2 km/s, set by the slider under Speed, the scroll wheel or [ and ] */
DIVE.VMIN = 0.2; DIVE.VMAX = 2000;
DIVE.tierOf = v => v <= 5 ? 0 : v <= 200 ? 1 : 2;
DIVE.setSpeed = (v, say) => {
  v = Math.max(DIVE.VMIN, Math.min(DIVE.VMAX, v)); const p = Math.pow(10, Math.floor(Math.log10(v)) - 1); v = Math.round(v / p) * p;
  DIVE.vset = v; if (!DIVE.auto) DIVE.tier = DIVE.tierOf(v); if (typeof HUD !== 'undefined' && HUD.syncSpeed) HUD.syncSpeed(true);
  if (say && DIVE.note) DIVE.note(`Max speed ${fmtV(v)}`);
};
const fmtV = v => v >= 1000 ? fmt(v / 1000, 1) + ' km/s' : v >= 10 ? fmt(v, 0) + ' m/s' : fmt(v, 1) + ' m/s';
const fmtSpeed = v => v >= 1000 ? fmt(v / 1000, 0) + ' km/s' : fmt(v, 0) + ' m/s';
DIVE.toggleHelp = on => { DIVE.help = on === undefined ? !DIVE.help : on; $('#dive-help').hidden = !DIVE.help; if (DIVE.help) $('#dive-help-close').focus({preventScroll: true}); else $('#dive').focus({preventScroll: true}); };
// initDive() runs at the end of the last Dive file (sites.js), once every part is declared
