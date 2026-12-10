'use strict';
/* =====================================================================================
   Water-column boundaries and where they meet the seafloor. Read-only: works on a built
   dataset (core.js) and never changes it. Every number carries where it came from.
     per cast   thermocline (max -dT/dz in 0-600 m, 5 m smoothing, band where the gradient
                falls to 25 % of the peak), D20, MLD (core.js), oxycline, O2 minimum depth.
                A metric is null when the cast does not reach it. Extended rows are excluded.
     surfaces   inverse-distance weighting of the per-cast depths within a radius; the
                uncertainty is half the spread of the casts used plus 1 m per km to the
                nearest cast. Cells with no cast in range stay empty.
     contact    marching squares where the boundary depth equals the seafloor depth.
     biology    each record above / inside / below the band at its own position.
   ===================================================================================== */
const ANALYSIS = {};
ANALYSIS.DEFAULTS = {radiusKm: 50, smoothM: 5, bandFrac: 0.25, limitM: 600, stationKm: 2, power: 2, step: 0.5, pmPerKm: 1};
ANALYSIS.KEYS = [['tc', 'Thermocline'], ['tcUp', 'Thermocline top'], ['tcLo', 'Thermocline base'], ['d20', 'D20'], ['mld', 'Mixed layer'], ['ox', 'Oxycline'], ['oxUp', 'Oxycline top'], ['oxLo', 'Oxycline base'], ['o2min', 'O₂ minimum']];

/* measured rows of one variable, sorted by depth */
ANALYSIS.measured = (p, v) => { const d = [], x = []; const a = p.vars[v]; if (!a) return null;
  for (let i = 0; i < p.depth.length; i++) if (p.flag[i] !== 1 && !Number.isNaN(a[i])) { d.push(p.depth[i]); x.push(a[i]); }
  return d.length > 2 ? {d, x} : null; };

/* Strongest decrease with depth, with the band where the smoothed gradient stays >= frac x peak. */
ANALYSIS.gradientLayer = (m, o) => {
  if (!m) return null;
  const top = m.d[0], bot = Math.min(m.d[m.d.length - 1], o.limitM), st = o.step; if (bot - top < 4 * st) return null;
  const z0 = Math.ceil(top / st) * st, zs = [], g = [];
  // one linear pass over the sorted rows (same values as core.js interpAt, without its O(n) search per depth)
  let q = 0; const val = z => { if (z < m.d[0]) return m.d[0] - z <= 6 ? m.x[0] : NaN; while (q < m.d.length - 1 && m.d[q + 1] < z) q++; if (q >= m.d.length - 1) return z <= m.d[q] ? m.x[q] : NaN;
    const f = (z - m.d[q]) / (m.d[q + 1] - m.d[q] || 1); return m.x[q] + (m.x[q + 1] - m.x[q]) * f; };
  for (let z = z0; z <= bot + 1e-9; z += st) { const a = val(z - st / 2), b = val(z + st / 2); zs.push(z); g.push(Number.isNaN(a) || Number.isNaN(b) ? NaN : -(b - a) / st); }
  const k = Math.round(o.smoothM / st / 2), gs = g.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - k); j <= Math.min(g.length - 1, i + k); j++) if (!Number.isNaN(g[j])) { s += g[j]; n++; } return n ? s / n : NaN; });
  let pi = -1; for (let i = 0; i < gs.length; i++) if (!Number.isNaN(gs[i]) && (pi < 0 || gs[i] > gs[pi])) pi = i;
  if (pi < 0 || !(gs[pi] > 0)) return null;
  const peak = gs[pi], lim = o.bandFrac * peak; let a = pi, b = pi;
  while (a > 0 && gs[a - 1] >= lim) a--; while (b < gs.length - 1 && gs[b + 1] >= lim) b++;
  const reachedTop = a > 0, reachedBot = b < gs.length - 1;
  // the peak itself is only trusted when the cast continues past it with a weaker gradient
  if (!reachedBot && pi >= gs.length - 1 - k) return null;
  return {z: zs[pi], up: reachedTop ? zs[a] : null, lo: reachedBot ? zs[b] : null, grad: peak, measuredTo: m.d[m.d.length - 1]};
};

ANALYSIS.cast = (s, o = ANALYSIS.DEFAULTS) => {
  const p = s.prof, r = {id: s.id, type: s.type, lat: s.lat, lon: s.lon, x: s.x, y: s.y, floor: s.floor, measuredTo: s.metrics.measuredTo, tc: null, tcUp: null, tcLo: null, tcGrad: null, d20: null, mld: null, ox: null, oxUp: null, oxLo: null, o2min: null, o2minVal: null};
  if (!p) return r;
  const T = ANALYSIS.measured(p, 'temperature_c'), O = ANALYSIS.measured(p, 'oxygen_umol_kg');
  const t = ANALYSIS.gradientLayer(T, o); if (t) Object.assign(r, {tc: t.z, tcUp: t.up, tcLo: t.lo, tcGrad: t.grad});
  if (T) { const c = crossDepth(T.d, T.x, 20); if (!Number.isNaN(c) && T.x[0] > 20) r.d20 = c; }
  if (Number.isFinite(s.metrics.mld)) r.mld = s.metrics.mld;
  const ox = ANALYSIS.gradientLayer(O, o); if (ox) Object.assign(r, {ox: ox.z, oxUp: ox.up, oxLo: ox.lo});
  if (O) { let k = 0; for (let i = 1; i < O.x.length; i++) if (O.x[i] < O.x[k]) k = i;
    // a minimum at the last measured row may just be where the cast stopped
    if (k < O.x.length - 1 && O.x[O.x.length - 1] > O.x[k]) { r.o2min = O.d[k]; r.o2minVal = O.x[k]; } }
  for (const k of ['tc', 'tcUp', 'tcLo', 'd20', 'mld', 'ox', 'oxUp', 'oxLo', 'o2min']) if (r[k] !== null) r[k] = Math.round(r[k] * 10) / 10;
  return r;
};

/* IDW of a per-cast metric at a point (x, y in the dataset's local km). Returns null when no cast is in range. */
ANALYSIS.idw = (casts, key, x, y, o) => {
  let sw = 0, sv = 0, near = Infinity, lo = Infinity, hi = -Infinity, n = 0, nearId = '';
  for (const c of casts) { const v = c[key]; if (v === null || v === undefined) continue; const d = Math.hypot(c.x - x, c.y - y); if (d > o.radiusKm) continue;
    if (d < near) { near = d; nearId = c.id; } if (d < 1e-6) { sw = Infinity; sv = v; } else if (sw !== Infinity) { const w = 1 / Math.pow(d, o.power); sw += w; sv += w * v; }
    if (v < lo) lo = v; if (v > hi) hi = v; n++; }
  if (!n) return null;
  const val = sw === Infinity ? sv : sv / sw;
  return {v: val, pm: (hi - lo) / 2 + o.pmPerKm * near, n, near, nearId};
};

/* Marching squares on a field f (rows south->north). Returns segments [[i0,j0,i1,j1], ...] in fractional cell indices. */
ANALYSIS.contour = (f, W, H) => {
  const seg = [], at = (i, j) => f[j * W + i];
  for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
    if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)) continue;
    const code = (a > 0 ? 1 : 0) | (b > 0 ? 2 : 0) | (c > 0 ? 4 : 0) | (d > 0 ? 8 : 0); if (code === 0 || code === 15) continue;
    const e = [ // edge crossing points: bottom, right, top, left
      () => [i + a / (a - b), j], () => [i + 1, j + b / (b - c)], () => [i + d / (d - c), j + 1], () => [i, j + a / (a - d)]];
    const T = {1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]], 8: [[2, 3]], 9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[1, 2]], 12: [[1, 3]], 13: [[0, 1]], 14: [[0, 3]]}[code];
    for (const [p, q] of T) { const P = e[p](), Q = e[q](); seg.push([P[0], P[1], Q[0], Q[1]]); }
  }
  return seg;
};

/* The whole analysis for one dataset. */
ANALYSIS.run = (ds, opts = {}) => {
  const o = {...ANALYSIS.DEFAULTS, ...opts}, g = ds.grid;
  const casts = ds.casts.map(s => ANALYSIS.cast(s, o));
  // analysis grid: the seafloor grid, strided to at most 400 cells a side
  const stride = Math.max(1, Math.ceil(Math.max(g.ncols, g.nrows) / 400)), W = Math.floor((g.ncols - 1) / stride) + 1, H = Math.floor((g.nrows - 1) / stride) + 1;
  const lonOf = i => g.lon0 + i * stride * g.dx, latOf = j => g.lat0 + j * stride * g.dy, floorAt = (i, j) => { const v = g.data[(j * stride) * g.ncols + i * stride]; return Number.isNaN(v) ? NaN : -v; };
  const surf = {}; for (const key of ['tc', 'tcUp', 'tcLo', 'ox', 'oxUp', 'oxLo']) surf[key] = {v: new Float32Array(W * H).fill(NaN), pm: new Float32Array(W * H).fill(NaN), n: 0};
  const xs = Array.from({length: W}, (_, i) => ds.X(lonOf(i))), ys = Array.from({length: H}, (_, j) => ds.Y(latOf(j)));
  // same rule as ANALYSIS.idw, unrolled: distances once per cell, typed arrays per key (about 10x faster)
  const keys = Object.keys(surf).filter(k => casts.some(c => c[k] !== null)), nc = casts.length, cx = Float64Array.from(casts, c => c.x), cy = Float64Array.from(casts, c => c.y), dist = new Float64Array(nc);
  const vals = keys.map(k => Float64Array.from(casts, c => c[k] === null ? NaN : c[k]));
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let any = false; for (let q = 0; q < nc; q++) { dist[q] = Math.hypot(cx[q] - xs[i], cy[q] - ys[j]); if (dist[q] <= o.radiusKm) any = true; } if (!any) continue;
    for (let kk = 0; kk < keys.length; kk++) { const V = vals[kk]; let sw = 0, sv = 0, near = Infinity, lo = Infinity, hi = -Infinity, n = 0, exact = NaN;
      for (let q = 0; q < nc; q++) { const v = V[q], d = dist[q]; if (Number.isNaN(v) || d > o.radiusKm) continue; n++; if (d < near) near = d; if (v < lo) lo = v; if (v > hi) hi = v;
        if (d < 1e-6) exact = v; else { const w = o.power === 2 ? 1 / (d * d) : 1 / Math.pow(d, o.power); sw += w; sv += w * v; } }
      if (!n) continue; const S = surf[keys[kk]], k = j * W + i; S.v[k] = Number.isNaN(exact) ? sv / sw : exact; S.pm[k] = (hi - lo) / 2 + o.pmPerKm * near; S.n++; } }
  const toLL = (fi, fj) => ({lon: g.lon0 + fi * stride * g.dx, lat: g.lat0 + fj * stride * g.dy});
  const lines = {}, bandCells = {};
  for (const [name, key] of [['tc', 'tc'], ['tcUp', 'tcUp'], ['tcLo', 'tcLo'], ['ox', 'ox'], ['oxUp', 'oxUp'], ['oxLo', 'oxLo']]) {
    const S = surf[key]; if (!S.n) { lines[name] = []; continue; }
    const f = new Float32Array(W * H); for (let k = 0; k < f.length; k++) { const j = Math.floor(k / W), i = k - j * W; f[k] = floorAt(i, j) - S.v[k]; }
    lines[name] = ANALYSIS.contour(f, W, H).map(([a, b, c, d]) => { const P = toLL(a, b), Q = toLL(c, d), pz = ANALYSIS.sample(S, W, H, a, b), qz = ANALYSIS.sample(S, W, H, c, d);
      return {a: {...P, x: ds.X(P.lon), y: ds.Y(P.lat), z: pz.v, pm: pz.pm}, b: {...Q, x: ds.X(Q.lon), y: ds.Y(Q.lat), z: qz.v, pm: qz.pm}}; });
  }
  // contact band: seafloor cells between the upper and lower boundary
  for (const [name, up, lo] of [['tc', 'tcUp', 'tcLo'], ['ox', 'oxUp', 'oxLo']]) {
    const U = surf[up], L = surf[lo]; let n = 0; const mask = new Uint8Array(W * H);
    if (U.n && L.n) for (let k = 0; k < W * H; k++) { const j = Math.floor(k / W), i = k - j * W, z = floorAt(i, j); if (z >= U.v[k] && z <= L.v[k]) { mask[k] = 1; n++; } }
    const cellKm2 = (stride * g.dx * ds.kx) * (stride * g.dy * ds.ky); bandCells[name] = {mask, n, areaKm2: n * cellKm2};
  }
  const res = {o, casts, W, H, stride, lonOf, latOf, surf, lines, band: bandCells, ds};
  res.stats = ANALYSIS.contactStats(res, ds);
  res.stations = ANALYSIS.stationContact(res, ds);
  res.bio = ANALYSIS.biology(res, ds);
  res.taxa = ANALYSIS.taxa(res.bio);
  return res;
};
ANALYSIS.sample = (S, W, H, fi, fj) => { const i = Math.max(0, Math.min(W - 1, Math.round(fi))), j = Math.max(0, Math.min(H - 1, Math.round(fj))); return {v: S.v[j * W + i], pm: S.pm[j * W + i]}; };

/* Boundary at a position: {up, z, lo, pm, n, nearKm, nearId} from the casts directly (not the grid), or null. */
ANALYSIS.at = (res, x, y, which = 'tc') => {
  const o = res.o, c = ANALYSIS.idw(res.casts, which, x, y, o); if (!c) return null;
  const u = ANALYSIS.idw(res.casts, which + 'Up', x, y, o), l = ANALYSIS.idw(res.casts, which + 'Lo', x, y, o);
  return {z: c.v, up: u ? u.v : null, lo: l ? l.v : null, pm: c.pm, n: c.n, nearKm: c.near, nearId: c.nearId};
};
ANALYSIS.relate = (depth, b) => { if (!b || b.up === null || b.lo === null || !Number.isFinite(depth)) return null;
  return depth < b.up ? {pos: 'above', dist: b.up - depth} : depth > b.lo ? {pos: 'below', dist: depth - b.lo} : {pos: 'inside', dist: 0}; };

/* Contact statistics for the whole area and for four compass sectors around the grid centre. */
ANALYSIS.contactStats = (res, ds) => {
  const out = [];
  for (const [name, label] of [['tc', 'Thermocline'], ['ox', 'Oxycline']]) {
    const segs = res.lines[name]; if (!segs.length) { out.push({boundary: label, region: 'whole area', segments: 0, lengthKm: 0, zMin: null, zMax: null, zMean: null, pmMean: null, rMeanKm: null, bandAreaKm2: res.band[name].areaKm2 || 0}); continue; }
    const sector = s => { const x = (s.a.x + s.b.x) / 2, y = (s.a.y + s.b.y) / 2, ang = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360; return ang >= 315 || ang < 45 ? 'north' : ang < 135 ? 'east' : ang < 225 ? 'south' : 'west'; };
    for (const region of ['whole area', 'north', 'east', 'south', 'west']) {
      const ss = region === 'whole area' ? segs : segs.filter(s => sector(s) === region); if (!ss.length) continue;
      let L = 0, zs = 0, pms = 0, rs = 0, lo = Infinity, hi = -Infinity;
      for (const s of ss) { const l = Math.hypot(s.a.x - s.b.x, s.a.y - s.b.y), z = (s.a.z + s.b.z) / 2; L += l; zs += z * l; pms += (s.a.pm + s.b.pm) / 2 * l; rs += Math.hypot((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2) * l; lo = Math.min(lo, s.a.z, s.b.z); hi = Math.max(hi, s.a.z, s.b.z); }
      out.push({boundary: label, region, segments: ss.length, lengthKm: L, zMin: lo, zMax: hi, zMean: L ? zs / L : null, pmMean: L ? pms / L : null, rMeanKm: L ? rs / L : null, bandAreaKm2: region === 'whole area' ? res.band[name].areaKm2 : null});
    }
  }
  return out;
};
/* Per station or dive: where the nearest contact is, and where its own seafloor sits against the band. */
ANALYSIS.stationContact = (res, ds) => ds.stations.map(s => {
  const segs = res.lines.tc; let best = Infinity, bz = null, bpm = null, inR = 0;
  for (const g of segs) { const mx = (g.a.x + g.b.x) / 2, my = (g.a.y + g.b.y) / 2, d = Math.hypot(mx - s.x, my - s.y); if (d < best) { best = d; bz = (g.a.z + g.b.z) / 2; bpm = (g.a.pm + g.b.pm) / 2; } if (d <= res.o.stationKm) inR += Math.hypot(g.a.x - g.b.x, g.a.y - g.b.y); }
  const b = ANALYSIS.at(res, s.x, s.y), rel = ANALYSIS.relate(s.floor, b);
  return {id: s.id, type: s.type, floor: Number.isFinite(s.floor) ? s.floor : null, tcHere: b ? b.z : null, bandHere: b && b.up !== null ? [b.up, b.lo] : null, pm: b ? b.pm : null, floorVsBand: rel ? rel.pos : (b ? 'band incomplete' : 'no cast in range'),
    nearestContactKm: segs.length ? best : null, contactDepth: bz, contactPm: bpm, contactLenKm: inR};
});
/* Biology against the thermocline band at each record's own position. */
ANALYSIS.biology = (res, ds) => {
  const recs = [];
  const ext = ds.ext && ds.ext.bio ? ds.ext.bio : null;
  for (const s of ds.samples) { const e = ext ? ext.find(b => b.id === s.id) : null; for (const t of s.taxa) recs.push({id: s.id, taxon: t.name, group: t.group, lat: s.lat, lon: s.lon, x: s.x, y: s.y, depth: s.depth, posFrom: e ? e.posFrom : 'biology.csv', source: e ? e.file : 'biology.csv'}); }
  if (ext) for (const b of ext) if (!ds.samples.some(s => s.id === b.id)) recs.push({id: b.id, taxon: b.taxon, group: '', lat: b.lat, lon: b.lon, x: b.x, y: b.y, depth: null, posFrom: b.posFrom, source: b.file, unplaced: b.posFrom === 'no position' ? 'no position' : 'depth unknown'});
  return recs.map(r => { if (r.unplaced) return {...r, pos: r.unplaced, dist: null, band: null};
    const b = ANALYSIS.at(res, r.x, r.y), rel = ANALYSIS.relate(r.depth, b);
    return {...r, band: b && b.up !== null ? [b.up, b.lo] : null, pm: b ? b.pm : null, pos: rel ? rel.pos : (b ? 'band incomplete' : 'no cast in range'), dist: rel ? rel.dist : null}; });
};
ANALYSIS.taxa = bio => { const m = new Map();
  for (const r of bio) { let t = m.get(r.taxon); if (!t) m.set(r.taxon, t = {taxon: r.taxon, n: 0, above: 0, inside: 0, below: 0, other: 0, zMin: Infinity, zMax: -Infinity});
    t.n++; if (r.pos in t && r.pos !== 'n') t[r.pos]++; else t.other++; if (Number.isFinite(r.depth) && r.depth !== null) { t.zMin = Math.min(t.zMin, r.depth); t.zMax = Math.max(t.zMax, r.depth); } }
  return [...m.values()].map(t => ({...t, zMin: Number.isFinite(t.zMin) ? t.zMin : null, zMax: Number.isFinite(t.zMax) ? t.zMax : null})).sort((a, b) => b.n - a.n || a.taxon.localeCompare(b.taxon)); };

/* Result tables, as {title, cols: [[key, label, decimals]], rows} for the panel and for CSV. */
ANALYSIS.tables = res => [
  {id: 'casts', title: 'Per cast', note: 'Empty where the cast does not reach the feature. Extended rows are not used.',
   cols: [['id', 'Cast'], ['type', 'Type'], ['measuredTo', 'Measured to m', 0], ['tc', 'Thermocline m', 1], ['tcUp', 'Top m', 1], ['tcLo', 'Base m', 1], ['d20', 'D20 m', 1], ['mld', 'MLD m', 1], ['ox', 'Oxycline m', 1], ['oxUp', 'Top m', 1], ['oxLo', 'Base m', 1], ['o2min', 'O₂ min m', 1]], rows: res.casts},
  {id: 'contact', title: 'Where the boundary meets the seafloor', note: `Interpolated from casts within ${res.o.radiusKm} km. ± is half the spread of the casts used plus ${res.o.pmPerKm} m per km to the nearest cast.`,
   cols: [['boundary', 'Boundary'], ['region', 'Region'], ['lengthKm', 'Contact line km', 2], ['zMin', 'Depth min m', 1], ['zMax', 'Depth max m', 1], ['zMean', 'Depth mean m', 1], ['pmMean', '± m', 1], ['rMeanKm', 'Mean distance from centre km', 2], ['bandAreaKm2', 'Band area km²', 2]], rows: res.stats},
  {id: 'stations', title: 'Per station and dive', note: `Contact line within ${res.o.stationKm} km of each station.`,
   cols: [['id', 'Station'], ['type', 'Type'], ['floor', 'Seafloor m', 0], ['tcHere', 'Thermocline here m', 1], ['pm', '± m', 1], ['floorVsBand', 'Seafloor is'], ['nearestContactKm', 'Nearest contact km', 2], ['contactDepth', 'Contact depth m', 1], ['contactLenKm', `Contact within ${res.o.stationKm} km`, 2]], rows: res.stations},
  {id: 'bio', title: 'Biology against the thermocline band', note: 'Each record at its own depth; distance is to the nearest band edge.',
   cols: [['id', 'Record'], ['taxon', 'Taxon'], ['depth', 'Depth m', 1], ['pos', 'Position'], ['dist', 'Distance to band m', 1], ['posFrom', 'Placed from'], ['source', 'Source file']], rows: res.bio},
  {id: 'taxa', title: 'Per taxon', note: '', cols: [['taxon', 'Taxon'], ['n', 'Records', 0], ['above', 'Above', 0], ['inside', 'Inside', 0], ['below', 'Below', 0], ['other', 'Not placed', 0], ['zMin', 'Depth min m', 1], ['zMax', 'Depth max m', 1]], rows: res.taxa},
];
ANALYSIS.cell = (v, d) => v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '' : typeof v === 'number' ? (d === undefined ? String(v) : v.toFixed(d)) : String(v);
ANALYSIS.csv = t => [t.cols.map(c => c[1]).join(','), ...t.rows.map(r => t.cols.map(([k, , d]) => { const s = ANALYSIS.cell(r[k], d); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(','))].join('\n') + '\n';
