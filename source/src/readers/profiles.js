'use strict';
/* =====================================================================================
   Profile readers. Each returns casts in one shape:
     {id, lat, lon, time, rows: [{depth_m, temperature_c, salinity_psu, oxygen_umol_kg, chlorophyll_mg_m3,
      turbidity_ntu, transmission_pct}], channels: ['T', ...], bin, file, kind, posFrom}
   Sea-Bird .cnv stays with core.js parseCNV (reused read-only); .btl rows are bottles,
   kept apart so they never draw as a line.
   ===================================================================================== */
RAW.castFromRows = (o, rows) => {
  rows = rows.filter(r => Number.isFinite(r.depth_m)).sort((a, b) => a.depth_m - b.depth_m);
  const ch = [['T', 'temperature_c'], ['S', 'salinity_psu'], ['O₂', 'oxygen_umol_kg'], ['Chl', 'chlorophyll_mg_m3'], ['Turb', 'turbidity_ntu'], ['Tr', 'transmission_pct']]
    .filter(([, k]) => rows.some(r => Number.isFinite(r[k]))).map(([n]) => n);
  const d = rows.map(r => r.depth_m), steps = d.slice(1).map((z, i) => z - d[i]).filter(x => x > 0);
  return {...o, rows, channels: ch, bin: steps.length ? RAW.median(steps) : NaN, zmin: d[0], zmax: d[d.length - 1]};
};

/* Sea-Bird .cnv: parsed by core.js parseCNV for its metadata (the text itself goes to buildDataset unchanged). */
RAW.cnvMeta = (text, name) => {
  const msgs = [], r = parseCNV(text, name, msgs); if (!r) return {msgs};
  const rows = r.rows.map(x => ({depth_m: x.depth_m, temperature_c: x.temperature_c, salinity_psu: x.salinity_psu, oxygen_umol_kg: x.oxygen_umol_kg, chlorophyll_mg_m3: x.chlorophyll_mg_m3, turbidity_ntu: x.turbidity_ntu, transmission_pct: x.transmission_pct}));
  return {cast: RAW.castFromRows({id: r.id, lat: r.lat, lon: r.lon, time: r.time, file: name, kind: 'Sea-Bird .cnv', posFrom: Number.isFinite(r.lat) ? 'NMEA header' : ''}, rows), msgs};
};

/* Sea-Bird .btl bottle summary: one (avg) line per bottle, followed by an (sdev) line that is skipped. */
RAW.readBtl = (text, name, msgs) => {
  const lines = text.split(/\r?\n/); let lat = NaN, lon = NaN, time = NaN, station = '', i = 0;
  const dm = s => RAW.deg(s.replace(/\s+([NSEW])\s*$/i, '$1'));
  for (; i < lines.length; i++) { const L = lines[i]; let m;
    if ((m = /^\*+\s*NMEA Latitude\s*=\s*(.+)$/i.exec(L))) lat = dm(m[1]);
    else if ((m = /^\*+\s*NMEA Longitude\s*=\s*(.+)$/i.exec(L))) lon = dm(m[1]);
    else if ((m = /^\*+\s*NMEA UTC \(Time\)\s*=\s*(.+)$/i.exec(L))) time = Date.parse(m[1].trim().replace(/\s+/g, ' ') + ' UTC');
    else if ((m = /^\*\*\s*(?:Station|Cast)\s*[:=]\s*(.+)$/i.exec(L))) station = m[1].trim();
    else if (!/^[*#]/.test(L) && /\bBottle\b/.test(L)) break; }
  if (i >= lines.length) { msgs.push({level: 'error', text: 'No "Bottle" column header: not a Sea-Bird bottle file.'}); return null; }
  const cols = lines[i].trim().split(/\s+/); i += 2;                   // header, then the "Position Time" second header line
  const ci = re => cols.findIndex(c => re.test(c));
  const idx = {T: ci(/^T0?90C$|^T068C$|^t\d90C$/i), S: ci(/^Sal00$|^Sal\d\d$/i), O: ci(/Mm\/Kg$/i), Oml: ci(/ML\/L$/i), chl: ci(/^(Fl|WetStar|Chl)/i), tr: ci(/Tr\d?$/i), dep: ci(/^DepSM$|^Dep/i), pr: ci(/^PrDM$|^Pr/i)};
  if (idx.dep < 0 && idx.pr < 0) { msgs.push({level: 'error', text: 'No depth (DepSM) or pressure (PrDM) column.'}); return null; }
  const bottles = [];
  for (; i < lines.length; i++) {
    const L = lines[i]; if (!/\(avg\)\s*$/.test(L)) continue;
    const v = L.replace(/\(avg\)\s*$/, '').trim().split(/\s+/), n = +v[0];
    // Date occupies three tokens (Mon DD YYYY) after the bottle number; the column header has one name for it
    const off = c => c < 0 ? -1 : c <= 1 ? c : c + 2, get = c => c < 0 ? NaN : RAW.num(v[off(c)]);
    const p = get(idx.pr), z = idx.dep >= 0 ? get(idx.dep) : p2z(p, Number.isFinite(lat) ? lat : 0);
    let O = get(idx.O); if (Number.isNaN(O) && idx.Oml >= 0) O = get(idx.Oml) * 44.661 / 1.025;
    bottles.push({bottle: n, depth_m: z, temperature_c: get(idx.T), salinity_psu: get(idx.S), oxygen_umol_kg: O, chlorophyll_mg_m3: get(idx.chl), transmission_pct: get(idx.tr)});
  }
  if (!bottles.length) { msgs.push({level: 'error', text: 'No bottle rows ("(avg)" lines).'}); return null; }
  const id = (station || name.replace(/\.btl$/i, '')).replace(/[,\s]+/g, '_');
  return {id, lat, lon, time, file: name, kind: 'Sea-Bird .btl', bottles};
};

/* RBR Ruskin text export: *_data.txt (+ *_metadata.txt). */
RAW.readRbr = (dataText, metaText, name, msgs) => {
  const rows = RAW.csvRows(dataText); if (rows.length < 2) { msgs.push({level: 'error', text: 'The data file is empty.'}); return null; }
  const h = rows[0], c = {
    z: RAW.col(h, ['depth']), sp: RAW.col(h, ['sea_pressure']), p: RAW.col(h, ['pressure']), T: RAW.col(h, ['temperature', /^temperature_?\d*$/]),
    S: RAW.col(h, ['salinity']), Oc: RAW.col(h, [/dissolved_o2_concentration|^o2_concentration|oxygen_concentration/]), Os: RAW.col(h, [/dissolved_o2_saturation|o2_saturation|oxygen_saturation/]), t: RAW.col(h, ['time', 'timestamp'])};
  if (c.z < 0 && c.sp < 0 && c.p < 0) { msgs.push({level: 'error', text: 'No Depth, Sea pressure or Pressure column.'}); return null; }
  const meta = {}; for (const L of (metaText || '').split(/\r?\n/)) { const m = /^\s*([^:=]+?)\s*[:=]\s*(.+?)\s*$/.exec(L); if (m) meta[m[1].toLowerCase()] = m[2]; }
  const lat = RAW.deg(meta.latitude ?? meta.lat), lon = RAW.deg(meta.longitude ?? meta.lon ?? meta.long), out = [];
  for (const r of rows.slice(1)) {
    const T = RAW.num(r[c.T]), S = RAW.num(r[c.S]); let z = RAW.num(r[c.z]);
    if (Number.isNaN(z)) { const sp = c.sp >= 0 ? RAW.num(r[c.sp]) : RAW.num(r[c.p]) - 10.1325; z = p2z(sp, Number.isFinite(lat) ? lat : 0); }
    let O = c.Oc >= 0 ? RAW.num(r[c.Oc]) : NaN; if (Number.isNaN(O) && c.Os >= 0 && Number.isFinite(T) && Number.isFinite(S)) O = RAW.num(r[c.Os]) / 100 * o2sol(T, S);
    out.push({depth_m: z, temperature_c: T, salinity_psu: S, oxygen_umol_kg: O, t: c.t >= 0 ? parseTime(r[c.t]) : NaN});
  }
  // downcast only: stop at the deepest point
  let k = 0; for (let i = 1; i < out.length; i++) if (out[i].depth_m > out[k].depth_m) k = i;
  const down = out.slice(0, k + 1).filter(r => r.depth_m >= 0), time = Number.isFinite(parseTime(meta['start time'])) ? parseTime(meta['start time']) : (down[0] || {}).t;
  // bin to 1 m so a 0.5 s logger does not dominate the dedup "finest bins" rule unfairly
  const bins = new Map(); for (const r of down) { const b = Math.round(r.depth_m); let a = bins.get(b); if (!a) bins.set(b, a = {n: 0, depth_m: b, temperature_c: 0, salinity_psu: 0, oxygen_umol_kg: 0, nT: 0, nS: 0, nO: 0});
    if (Number.isFinite(r.temperature_c)) { a.temperature_c += r.temperature_c; a.nT++; } if (Number.isFinite(r.salinity_psu)) { a.salinity_psu += r.salinity_psu; a.nS++; } if (Number.isFinite(r.oxygen_umol_kg)) { a.oxygen_umol_kg += r.oxygen_umol_kg; a.nO++; } }
  const binned = [...bins.values()].map(a => ({depth_m: a.depth_m, temperature_c: a.nT ? a.temperature_c / a.nT : NaN, salinity_psu: a.nS ? a.salinity_psu / a.nS : NaN, oxygen_umol_kg: a.nO ? a.oxygen_umol_kg / a.nO : NaN}));
  const id = (meta.cast || meta.station || name.replace(/_data\.txt$/i, '')).replace(/[,\s]+/g, '_');
  msgs.push({level: 'info', text: `${plural(down.length, 'scan')} on the downcast, averaged into 1 m bins.${c.Oc < 0 && c.Os >= 0 ? ' Oxygen converted from % saturation (Garcia & Gordon 1992).' : ''}`});
  return RAW.castFromRows({id, lat, lon, time, file: name, kind: 'RBR Ruskin export', posFrom: Number.isFinite(lat) ? 'metadata file' : ''}, binned);
};

/* XBT .edf (Sippican MK21 export). */
RAW.readEdf = (text, name, msgs) => {
  const lines = text.split(/\r?\n/), hdr = {}, fields = []; let i = 0;
  for (; i < lines.length; i++) { const L = lines[i]; if (/^\/\/\s*Data\s*$/i.test(L)) { i++; break; }
    const m = /^([^:/]+?)\s*:\s*(.*)$/.exec(L); if (!m) continue; const k = m[1].trim().toLowerCase(); hdr[k] = m[2].trim(); const f = /^field(\d+)$/.exec(k); if (f) fields[+f[1] - 1] = m[2].trim(); }
  const fz = fields.findIndex(f => /^depth/i.test(f || '')), fT = fields.findIndex(f => /^temp/i.test(f || ''));
  if (fz < 0 || fT < 0) { msgs.push({level: 'error', text: 'No Depth or Temperature field in the header.'}); return null; }
  const lat = RAW.deg((hdr.latitude || '').replace(/\s+([NS])$/i, '$1')), lon = RAW.deg((hdr.longitude || '').replace(/\s+([EW])$/i, '$1'));
  const dm = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(hdr['date of launch'] || ''), time = dm ? Date.parse(`${dm[3]}-${dm[1].padStart(2, '0')}-${dm[2].padStart(2, '0')}T${(hdr['time of launch'] || '00:00:00').trim()}Z`) : NaN;
  const rows = []; for (; i < lines.length; i++) { const v = lines[i].trim().split(/\s+/); if (v.length <= Math.max(fz, fT)) continue; const z = RAW.num(v[fz]), T = RAW.num(v[fT]); if (Number.isFinite(z) && Number.isFinite(T) && T > -5 && T < 40) rows.push({depth_m: z, temperature_c: T}); }
  const id = (hdr['raw data filename'] && !/^OXR\d+_XBT_\d{14}$/.test(hdr['raw data filename']) ? hdr['raw data filename'] : name.replace(/\.edf$/i, '')).replace(/[,\s]+/g, '_');
  if (hdr['terminal depth']) msgs.push({level: 'info', text: `Probe ${hdr['probe type'] || ''}, terminal depth ${hdr['terminal depth']}. Temperature only.`});
  return RAW.castFromRows({id, lat, lon, time, file: name, kind: 'XBT .edf', posFrom: Number.isFinite(lat) ? 'EDF header' : ''}, rows);
};

/* Generic profile CSV (Sound Speed Manager and similar). Position from columns, or asked for in the report. */
RAW.PROFILE_ALIASES = {
  depth: ['depth_m', 'depth', 'depsm', 'z', /^depth_?m?$/], pres: ['pressure_dbar', 'pressure', 'pres', 'prdm'],
  T: ['temperature_c', 'temperature', 'temp', 'temp_c', 't090c', 't', 'water_temperature'], S: ['salinity_psu', 'salinity', 'sal', 'psal', 'sal00'],
  O: ['oxygen_umol_kg', 'oxygen', 'doxy', 'o2'], lat: ['latitude', 'lat', 'decimallatitude'], lon: ['longitude', 'lon', 'long', 'lng', 'decimallongitude'],
  time: ['datetime', 'time_utc', 'time', 'date', 'timestamp'], id: ['station_id', 'station', 'cast', 'cast_id', 'profile', 'profile_id']};
RAW.sniffProfileCsv = text => { const h = RAW.csvRows(text.slice(0, 4000))[0] || []; return RAW.col(h, RAW.PROFILE_ALIASES.depth) >= 0 || RAW.col(h, RAW.PROFILE_ALIASES.pres) >= 0 ? RAW.col(h, RAW.PROFILE_ALIASES.T) >= 0 || RAW.col(h, RAW.PROFILE_ALIASES.S) >= 0 : false; };
RAW.readProfileCsv = (text, name, msgs, given) => {
  const rows = RAW.csvRows(text), h = rows[0], A = RAW.PROFILE_ALIASES, c = {}; for (const k in A) c[k] = RAW.col(h, A[k]);
  const used = Object.entries(c).filter(([, i]) => i >= 0).map(([k, i]) => `${h[i].trim()} → ${k}`); msgs.push({level: 'info', text: 'Columns read by name: ' + used.join(', ') + '.'});
  const groups = new Map();
  for (const r of rows.slice(1)) {
    const id = c.id >= 0 ? (r[c.id] || '').trim() : name.replace(/\.(csv|txt)$/i, ''); let z = RAW.num(r[c.depth]);
    if (Number.isNaN(z) && c.pres >= 0) z = p2z(RAW.num(r[c.pres]), c.lat >= 0 ? RAW.num(r[c.lat]) : 0);
    let g = groups.get(id); if (!g) groups.set(id, g = {id, lat: RAW.num(r[c.lat]), lon: RAW.num(r[c.lon]), time: c.time >= 0 ? parseTime(r[c.time]) : NaN, rows: []});
    g.rows.push({depth_m: Math.abs(z), temperature_c: RAW.num(r[c.T]), salinity_psu: RAW.num(r[c.S]), oxygen_umol_kg: RAW.num(r[c.O])});
  }
  return [...groups.values()].map(g => {
    let lat = g.lat, lon = g.lon, posFrom = Number.isFinite(lat) && Number.isFinite(lon) ? 'columns in the file' : '';
    if (!posFrom && given && Number.isFinite(given.lat) && Number.isFinite(given.lon)) { lat = given.lat; lon = given.lon; posFrom = 'entered in the load report'; }
    return RAW.castFromRows({id: g.id, lat, lon, time: g.time, file: name, kind: 'profile CSV', posFrom}, g.rows);
  });
};

/* The same cast in several files: keep the richest (most channels, then finest bins). */
RAW.dedupCasts = casts => {
  const keep = [], dups = [];
  const same = (a, b) => Number.isFinite(a.lat) && Number.isFinite(b.lat) && RAW.km(a, b) < 0.2 && (!Number.isFinite(a.time) || !Number.isFinite(b.time) || Math.abs(a.time - b.time) < 30 * 60e3);
  const score = c => c.channels.length * 1e6 - (Number.isFinite(c.bin) ? c.bin : 99) * 1e3 + c.rows.length * 1e-3;
  for (const c of casts.slice().sort((a, b) => score(b) - score(a))) { const k = keep.find(x => same(x, c)); if (k) dups.push({cast: c, kept: k}); else keep.push(c); }
  return {keep, dups};
};
RAW.castsToProfilesCsv = casts => {
  const cols = ['station_id', 'depth_m', 'temperature_c', 'salinity_psu', 'oxygen_umol_kg', 'chlorophyll_mg_m3', 'turbidity_ntu', 'transmission_pct', 'flag'];
  const L = [cols.join(',')]; for (const c of casts) for (const r of c.rows) L.push(RAW.csvLine([c.id, +r.depth_m.toFixed(3), ...cols.slice(2, 8).map(k => Number.isFinite(r[k]) ? +r[k].toFixed(4) : ''), 'measured']));
  return L.join('\n') + '\n';
};
