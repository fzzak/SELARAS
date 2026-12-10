'use strict';
/* =====================================================================================
   Raw folder -> locked format. Walks every file, picks a reader by extension and then by
   content, converts what it can into the format-1 texts (dataset.json, bathymetry.asc,
   profiles.csv, stations.csv, track.csv, biology.csv, and .cnv passed through), and keeps
   what the locked format has no column for in `ext` (dive tracks, bottles, positions).
   ===================================================================================== */
const READER_LIST = [
  ['Seafloor', 'GeoTIFF (float/int, strips or tiles, none/LZW/DEFLATE; WGS84 or UTM), Esri ASCII .asc, with .tfw/.prj', '.grd, .sd, .statgrid, .nc, BAG, BigTIFF, RGB pictures'],
  ['Physics and chemistry', 'Sea-Bird .cnv, RBR Ruskin _data.txt + _metadata.txt, XBT .edf, profile CSVs (Sound Speed Manager and similar)', 'RBR .rsk'],
  ['Bottles', 'Sea-Bird .btl, shown as discrete points', ''],
  ['Biology', 'Sealog event exports (CSV, JSON + aux data), Darwin Core occurrence CSV', ''],
  ['Stations and track', 'Shapefile points and lines (WGS84 or UTM), KML, vehicle nav CSV', '.kmz (unzip it), other projections'],
];
RAW.UNSUPPORTED_EXT = {grd: 'GMT/netCDF grid', sd: 'Fledermaus SD', statgrid: 'statistics grid', nc: 'netCDF', bag: 'BAG', csar: 'CARIS CSAR', rsk: 'RBR Ruskin database (export as text from Ruskin)', kmz: 'zipped KML (unzip it to .kml)', xtf: 'side-scan XTF', all: 'Kongsberg raw .all', s7k: 'Reson .s7k', gsf: 'GSF'};
RAW.SIDECAR = /\.(tfw|tifw|prj|shx|dbf|cpg|sbn|sbx|aux\.xml|ovr|xml|qmd)$/i;

RAW.readAscRaster = (text, name, prj, msgs) => {
  const lines = text.split(/\r?\n/), h = {}; let i = 0;
  for (; i < lines.length; i++) { const m = /^\s*([a-zA-Z_]+)\s+(-?[\d.eE+-]+)\s*$/.exec(lines[i]); if (!m) break; h[m[1].toLowerCase()] = +m[2]; }
  const W = h.ncols, H = h.nrows, cell = h.cellsize || h.dx, dyc = h.cellsize || h.dy || h.dx; if (!W || !H || !cell) { msgs.push({level: 'error', text: 'Not an Esri ASCII grid: ncols, nrows or cellsize missing.'}); return null; }
  const x0 = 'xllcenter' in h ? h.xllcenter - cell / 2 : h.xllcorner, yll = 'yllcenter' in h ? h.yllcenter - dyc / 2 : h.yllcorner, nod = h.nodata_value;
  const data = new Float32Array(W * H).fill(NaN); let k = 0;
  for (; i < lines.length && k < W * H; i++) for (const t of lines[i].trim().split(/\s+/)) { if (t === '') continue; const v = +t; data[k++] = v === nod || !Number.isFinite(v) ? NaN : v; }
  let crs = prj ? RAW.crsFromWkt(prj) : null; if (crs && crs.kind === 'unsupported') { msgs.push({level: 'error', text: crs.why + '.'}); return null; }
  if (!crs) crs = Math.abs(x0) <= 360 && Math.abs(yll) <= 90 ? {kind: 'geo', label: 'WGS84 degrees'} : null;
  if (!crs) { msgs.push({level: 'error', text: 'Coordinates are not degrees and there is no .prj to say which projection.'}); return null; }
  const med = RAW.median(Array.from({length: Math.min(20000, data.length)}, (_, q) => data[Math.floor(q * data.length / Math.min(20000, data.length))]));
  if (med > 0) { for (let q = 0; q < data.length; q++) data[q] = -data[q]; msgs.push({level: 'warn', text: `The median value is positive (${fmt(med, 0)}), so the grid stores depths positive down. The sign was flipped.`}); }
  const affine = {x0, dx: cell, y0: yll + H * dyc, dy: -dyc}, res = crs.kind === 'utm' ? cell : cell * 111320 * Math.cos((yll + H * dyc / 2) * Math.PI / 180);
  const bbox = RAW.bbox([[0, 0], [W, 0], [0, H], [W, H]].map(([a, b]) => RAW.toLatLon(crs, x0 + a * cell, affine.y0 - b * dyc)));
  msgs.push({level: 'info', text: `${W} × ${H} cells, ${crs.label}, ~${fmt(res, res < 10 ? 1 : 0)} m cells.`});
  return {name, W, H, data, affine, crs, res, bbox};
};

/* What kind of file is this? By extension first, then by a look at the first few KB. */
RAW.kindOf = async (it, siblings) => {
  const p = it.path, n = p.split('/').pop(), lo = n.toLowerCase(), ext = (/\.([a-z0-9]+)$/i.exec(lo) || [])[1] || '';
  if (n.startsWith('.') || /^__macosx\//i.test(p) || /(^|\/)thumbs\.db$/i.test(p)) return {kind: 'skip', why: 'system file'};
  if (RAW.MEDIA.test(lo)) return {kind: 'media', why: 'photo, video or audio; not read'};
  if (RAW.UNSUPPORTED_EXT[ext]) return {kind: 'unsupported', why: `Recognised as ${RAW.UNSUPPORTED_EXT[ext]}, not supported. ${['grd', 'sd', 'statgrid', 'nc', 'bag', 'csar'].includes(ext) ? 'Export it as GeoTIFF.' : ''}`.trim()};
  if (ext === 'tif' || ext === 'tiff') return {kind: 'tiff'};
  if (ext === 'asc') return {kind: 'asc'};
  if (ext === 'cnv') return {kind: 'cnv'};
  if (ext === 'btl') return {kind: 'btl'};
  if (ext === 'edf') return {kind: 'edf'};
  if (ext === 'shp') return {kind: 'shp'};
  if (ext === 'kml') return {kind: 'kml'};
  if (/_metadata\.txt$/i.test(lo) && siblings.has(lo.replace(/_metadata\.txt$/, '_data.txt'))) return {kind: 'sidecar', of: n.replace(/_metadata\.txt$/i, '_data.txt')};
  if (/_data\.txt$/i.test(lo)) return {kind: 'rbr'};
  if (RAW.SIDECAR.test(lo)) { const base = lo.replace(RAW.SIDECAR, ''); const of = ['.tif', '.tiff', '.shp', '.asc'].map(e => base + e).find(x => siblings.has(x)); return of ? {kind: 'sidecar', of} : {kind: 'ignored', why: 'a sidecar file with no matching grid or shapefile'}; }
  if (ext === 'csv' || ext === 'txt' || ext === 'tsv' || ext === 'json') {
    if (it.file.size > 400e6) return {kind: 'ignored', why: 'over 400 MB; too large to read as text'};
    let head; try { head = RAW.decode(new Uint8Array(await it.file.slice(0, 6000).arrayBuffer())); } catch (e) { return {kind: 'unreadable', why: RAW.readError(e)}; }
    if (ext === 'json') return RAW.sniffSealogJson(head) ? {kind: 'sealog-json'} : {kind: 'ignored', why: 'JSON, not a Sealog export'};
    if (RAW.sniffSealogCsv(head)) return {kind: 'sealog-csv'};
    if (RAW.sniffOccurrenceCsv(head)) return {kind: 'occurrence'};
    if (RAW.sniffNavCsv(head)) return {kind: 'nav'};
    if (RAW.sniffProfileCsv(head)) return {kind: 'profile-csv'};
    return {kind: 'ignored', why: 'text file with no recognised columns'};
  }
  return {kind: 'ignored', why: 'file type not recognised'};
};
RAW.readError = e => e && (e.name === 'NotFoundError' || e.name === 'NotReadableError') ? 'The browser could not open this file. It may have moved since it was chosen, or its full path is longer than Windows allows (260 characters); move the folder higher up and choose it again.' : 'Could not read: ' + (e && e.message || e) + '.';
RAW.KIND_SLOT = {tiff: 'seafloor', asc: 'seafloor', cnv: 'physics + chemistry', btl: 'physics + chemistry', edf: 'physics', rbr: 'physics + chemistry', 'profile-csv': 'physics', shp: 'stations', kml: 'stations', nav: 'stations', 'sealog-csv': 'biology', 'sealog-json': 'biology', occurrence: 'biology'};
RAW.KIND_LABEL = {tiff: 'GeoTIFF', asc: 'Esri ASCII grid', cnv: 'Sea-Bird .cnv', btl: 'Sea-Bird bottles', edf: 'XBT .edf', rbr: 'RBR export', 'profile-csv': 'profile CSV', shp: 'shapefile', kml: 'KML', nav: 'vehicle nav', 'sealog-csv': 'Sealog CSV', 'sealog-json': 'Sealog JSON', occurrence: 'Darwin Core occurrences', sidecar: 'sidecar', media: 'media', unsupported: 'not supported', unreadable: 'unreadable', ignored: 'not recognised', skip: 'system file'};

/* Does this file list look like a raw cruise folder rather than a format-1 folder? */
RAW.isRawFolder = list => !list.some(it => /(^|\/)dataset\.json$/i.test(it.path));

/* The conversion. opts: {name, exclude: Set(path), positions: {path: {lat, lon}}, mapping: {path: {field: header}}, classes: {VALUE: 'bio'|'other'}, onProgress(done, total, path), cancelled()} */
RAW.convert = async (list, opts = {}) => {
  const exclude = opts.exclude || new Set(), files = [], siblings = new Set(list.map(it => it.path.toLowerCase().split('/').pop()));
  const byBase = new Map(list.map(it => [it.path.toLowerCase().split('/').pop(), it]));
  const text = async it => RAW.decode(new Uint8Array(await it.file.arrayBuffer()));
  for (const it of list) { const k = await RAW.kindOf(it, siblings); files.push({path: it.path, name: it.path.split('/').pop(), size: it.file.size, ...k, slot: RAW.KIND_SLOT[k.kind] || null, state: k.kind === 'media' || k.kind === 'ignored' || k.kind === 'skip' ? 'ignored' : k.kind === 'unsupported' || k.kind === 'unreadable' ? 'rejected' : k.kind === 'sidecar' ? 'sidecar' : 'used', msgs: k.why ? [{level: k.kind === 'unsupported' || k.kind === 'unreadable' ? 'error' : 'info', text: k.why[0].toUpperCase() + k.why.slice(1) + (/[.)]$/.test(k.why) ? '' : '.')}] : k.of ? [{level: 'info', text: 'Read with ' + k.of + '.'}] : [], summary: '', it}); }
  const rasters = [], casts = [], bottles = [], points = [], lines = [], dives = [], events = [], aux = [], occ = [], needs = {positions: [], mapping: []}, cnvText = new Map();
  let synthetic = 0, readCount = 0;
  const work = files.filter(f => f.state === 'used'), total = work.length;
  for (const f of files) if (exclude.has(f.path) && f.state === 'used') { f.state = 'excluded'; f.msgs.push({level: 'info', text: 'Unticked; not read.'}); }
  for (const f of work) {
    if (opts.cancelled && opts.cancelled()) return {cancelled: true};
    if (opts.onProgress) { opts.onProgress(readCount, total, f.path); await new Promise(r => setTimeout(r, 0)); }
    readCount++;
    if (f.state === 'excluded') continue;
    const m = f.msgs, side = ext => { const b = byBase.get(f.name.toLowerCase().replace(/\.[a-z0-9]+$/i, ext)); return b && !exclude.has(b.path) ? b : null; };
    try {
      if (f.kind === 'tiff') {
        if (f.size > 1.5e9) { f.state = 'rejected'; m.push({level: 'error', text: 'Over 1.5 GB; export a smaller or decimated grid.'}); continue; }
        const tfw = side('.tfw') || side('.tifw'), prj = side('.prj');
        const r = await RAW.readTiff(new Uint8Array(await f.it.file.arrayBuffer()), f.name, {tfw: tfw ? await text(tfw) : undefined, prj: prj ? await text(prj) : undefined}, m);
        if (r) { rasters.push(r); f.summary = `~${fmt(r.res, 0)} m grid, ${RAW.fmtBbox(r.bbox)}`; f.raster = r; } else f.state = 'rejected';
      } else if (f.kind === 'asc') { const prj = side('.prj'); const r = RAW.readAscRaster(await text(f.it), f.name, prj ? await text(prj) : null, m); if (r) { rasters.push(r); f.summary = `~${fmt(r.res, 0)} m grid, ${RAW.fmtBbox(r.bbox)}`; f.raster = r; } else f.state = 'rejected'; }
      else {
        const t = await text(f.it); if (RAW.synthetic(t)) synthetic++;
        if (f.kind === 'cnv') { const r = RAW.cnvMeta(t, f.name); m.push(...r.msgs.filter(x => x.level !== 'info')); if (r.cast) { r.cast.path = f.path; casts.push(r.cast); cnvText.set(r.cast, t); f.cast = r.cast; } else f.state = 'rejected'; }
        else if (f.kind === 'btl') { const b = RAW.readBtl(t, f.name, m); if (b) { bottles.push(b); f.summary = `${b.id}: ${plural(b.bottles.length, 'bottle')} at ${b.bottles.map(x => fmtInt(x.depth_m)).join(', ')} m`; } else f.state = 'rejected'; }
        else if (f.kind === 'rbr') { const mt = byBase.get(f.name.toLowerCase().replace(/_data\.txt$/, '_metadata.txt')); const c = RAW.readRbr(t, mt && !exclude.has(mt.path) ? await text(mt) : '', f.name, m); if (c) { c.path = f.path; casts.push(c); f.cast = c; } else f.state = 'rejected'; }
        else if (f.kind === 'edf') { const c = RAW.readEdf(t, f.name, m); if (c) { c.path = f.path; casts.push(c); f.cast = c; } else f.state = 'rejected'; }
        else if (f.kind === 'profile-csv') { const cs = RAW.readProfileCsv(t, f.name, m, (opts.positions || {})[f.path]); for (const c of cs) { c.path = f.path; casts.push(c); } f.casts = cs; }
        else if (f.kind === 'shp') { const dbf = side('.dbf'), prj = side('.prj'); const r = RAW.readShp(new Uint8Array(await f.it.file.arrayBuffer()), dbf ? new Uint8Array(await dbf.file.arrayBuffer()) : null, prj ? await text(prj) : null, f.name, m); if (r) RAW.collectFeatures(r, f, points, lines); else f.state = 'rejected'; }
        else if (f.kind === 'kml') { const r = RAW.readKml(t, f.name, m); if (r) RAW.collectFeatures(r, f, points, lines); else f.state = 'rejected'; }
        else if (f.kind === 'nav') { const d = RAW.readNavCsv(t, f.name, m); if (d.pts.length) { dives.push(d); f.summary = `${d.name}: ${plural(d.pts.length, 'fix', 'fixes')}`; } else { f.state = 'rejected'; m.push({level: 'error', text: 'No rows with time, position and depth.'}); } }
        else if (f.kind === 'sealog-csv') { const r = RAW.readSealogCsv(t, f.name, m, (opts.mapping || {})[f.path]); if (r.needsMapping) { needs.mapping.push({...r.needsMapping, path: f.path}); f.state = 'rejected'; } else { const dupN = r.events.filter(e => events.some(x => x.id === e.id)).length; events.push(...r.events); f.summary = plural(r.events.length, 'event'); if (dupN) m.push({level: 'info', text: `${plural(dupN, 'event')} also in another Sealog export; each event is counted once.`}); } }
        else if (f.kind === 'sealog-json') { const r = RAW.readSealogJson(t, f.name, m); if (!r) f.state = 'rejected'; else if (r.aux) { aux.push(...r.aux); f.summary = `${plural(r.aux.length, 'aux record')} (positions for events)`; } else { const dupN = r.events.filter(e => events.some(x => x.id === e.id)).length; events.push(...r.events); f.summary = plural(r.events.length, 'event'); if (dupN) m.push({level: 'info', text: `${plural(dupN, 'event')} also in another Sealog export; each event is counted once.`}); } }
        else if (f.kind === 'occurrence') { const r = RAW.readOccurrenceCsv(t, f.name, m); occ.push(...r); f.summary = plural(r.length, 'record'); }
      }
    } catch (e) { f.state = 'rejected'; m.push({level: 'error', text: RAW.readError(e)}); }
  }
  if (opts.onProgress) opts.onProgress(total, total, '');

  /* --- seafloor */
  const out = new Map(), ext = {bottles: [], dives: [], bio: [], footprints: [], castInfo: {}, dups: [], unplaced: []};
  let grid = null;
  if (rasters.length) { const gm = []; grid = RAW.mosaic(rasters, gm); out.set('bathymetry.asc', RAW.gridToAsc(grid)); ext.footprints = rasters.map(r => ({name: r.name, res: r.res, bbox: r.bbox}));
    const host = files.find(f => f.raster === rasters.slice().sort((a, b) => a.res - b.res)[0]); if (host) host.msgs.push(...gm); }

  /* --- casts: dedup, then .cnv pass through and the rest into profiles.csv */
  for (const c of casts) if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon)) {
    const f = files.find(x => x.path === c.path);
    if (f.kind === 'profile-csv') { needs.positions.push({path: c.path, id: c.id}); f.msgs.push({level: 'warn', text: `${c.id} has no position. Enter one below to use it.`}); }
    else f.msgs.push({level: 'error', text: `${c.id} has no position (no header latitude/longitude).`});
  }
  const placed = casts.filter(c => Number.isFinite(c.lat) && Number.isFinite(c.lon) && c.rows.length);
  const {keep, dups} = RAW.dedupCasts(placed);
  for (const d of dups) { const f = files.find(x => x.path === d.cast.path); f.msgs.push({level: 'info', text: `${d.cast.id} repeats ${d.kept.id} from ${d.kept.file} (same place and time); the richer copy (${d.kept.channels.join(', ')}) is kept.`}); ext.dups.push({id: d.cast.id, file: d.cast.file, kept: d.kept.id, keptFile: d.kept.file}); if (f.state === 'used' && !(f.casts && f.casts.some(c => keep.includes(c)))) f.state = 'duplicate'; }
  const ids = new Set(); for (const c of keep) { let id = c.id, k = 2; while (ids.has(id)) id = c.id + '_' + k++; c.id = id; ids.add(id); }
  for (const c of keep) {
    const f = files.find(x => x.path === c.path); const s = `${c.id}: ${RAW.fmtRange(c.zmin, c.zmax)} m, ${c.channels.join(', ')}, ${fmtLat(c.lat)} ${fmtLon(c.lon)}${c.posFrom ? ` (position from ${c.posFrom})` : ''}`; f.summary = f.summary ? f.summary + '; ' + s : s;
    ext.castInfo[c.id] = {file: c.file, kind: c.kind, posFrom: c.posFrom, bin: c.bin};
  }
  const cnvKeep = keep.filter(c => cnvText.has(c)), csvKeep = keep.filter(c => !cnvText.has(c));
  for (const c of cnvKeep) out.set(c.file.toLowerCase().endsWith('.cnv') ? c.file : c.file + '.cnv', cnvText.get(c));
  if (csvKeep.length) out.set('profiles.csv', RAW.castsToProfilesCsv(csvKeep));

  /* --- bottles: discrete points, never a line */
  for (const b of bottles) for (const x of b.bottles) ext.bottles.push({cast: b.id, file: b.file, lat: b.lat, lon: b.lon, time: b.time, sample_type: 'bottle', ...x});

  /* --- stations: casts, points from shapefiles and KML, dives */
  const st = []; const seen = new Set();
  const addSt = (id, type, time, lat, lon, label) => { if (!id || seen.has(id) || !Number.isFinite(lat) || !Number.isFinite(lon)) return; seen.add(id); st.push([id, type, RAW.iso(time), +lat.toFixed(7), +lon.toFixed(7), label]); };
  for (const c of keep) addSt(c.id, c.kind === 'XBT .edf' ? 'XBT' : 'CTD', c.time, c.lat, c.lon, `${c.kind}${c.posFrom ? ', position from ' + c.posFrom : ''}`);
  for (const p of points) addSt(p.id, p.type, p.time, p.lat, p.lon, p.label);
  for (const d of dives) {
    const bottom = d.pts.reduce((a, p) => (p.depth > (a ? a.depth : -1) ? p : a), null);
    if (!seen.has(d.name)) addSt(d.name, 'dive', d.pts[0].t, bottom.lat, bottom.lon, `Dive from ${d.file}`);
    ext.dives.push({name: d.name, file: d.file, pts: d.pts.map(p => ({t: p.t, lat: p.lat, lon: p.lon, depth: p.depth}))});
  }
  if (st.length) out.set('stations.csv', ['station_id,type,time_utc,lat,lon,label', ...st.map(r => RAW.csvLine(r))].join('\n') + '\n');
  if (lines.length) { const L = ['time_utc,lat,lon']; for (const l of lines) for (const p of l.pts) L.push(RAW.csvLine(['', +p.lat.toFixed(7), +p.lon.toFixed(7)])); out.set('track.csv', L.join('\n') + '\n'); }

  /* --- biology */
  const auxBy = new Map(); for (const a of aux) { if (!auxBy.has(a.event_id)) auxBy.set(a.event_id, []); auxBy.get(a.event_id).push(a); }
  const evById = new Map(); for (const e of events) { const prev = evById.get(e.id); if (!prev || (Number.isNaN(prev.vlat) && Number.isFinite(e.vlat))) evById.set(e.id, e); }
  const allEv = [...evById.values()]; for (const e of allEv) if (auxBy.has(e.id) && Number.isNaN(e.vlat)) RAW.applyAux(e, auxBy.get(e.id));
  const classes = {}; for (const e of allEv) { const c = classes[e.value] || (classes[e.value] = {n: 0, bio: RAW.isBioEvent({value: e.value}, opts.classes), withTaxon: 0}); c.n++; if (e.taxon) c.withTaxon++; }
  const bioEv = allEv.filter(e => RAW.isBioEvent(e, opts.classes));
  const placedEv = RAW.placeEvents(bioEv, dives);
  const bio = placedEv.map(r => ({...r, group: RAW.guessGroup(r.taxon, r.note), method: 'Sealog ' + r.value})).concat(occ.map(o => ({...o, group: o.group || RAW.guessGroup(o.taxon)})));
  const B = ['sample_id,station_id,lat,lon,depth_m,time_utc,method,scientific_name,taxon_group,value,value_type'];
  for (const r of bio) {
    ext.bio.push({id: r.id, taxon: r.taxon || '', lat: r.lat, lon: r.lon, depth: Number.isFinite(r.depth) ? r.depth : null, posFrom: r.posFrom, depthUnknown: !!r.depthUnknown || !Number.isFinite(r.depth), file: r.file, method: r.method, sample: r.sample || '', dive: r.dive || ''});
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.depth)) { ext.unplaced.push({id: r.id, taxon: r.taxon, why: r.posFrom === 'no position' ? 'no position' : 'depth unknown', file: r.file}); continue; }
    B.push(RAW.csvLine([r.id, r.dive && seen.has(r.dive) ? r.dive : '', +r.lat.toFixed(7), +r.lon.toFixed(7), +r.depth.toFixed(1), RAW.iso(r.ts), r.method, r.taxon || `Unidentified (${r.value || 'record'})`, r.group, '', 'presence']));
  }
  if (B.length > 1) out.set('biology.csv', B.join('\n') + '\n');
  for (const f of files) if (f.kind === 'sealog-csv' || f.kind === 'sealog-json') {
    const mine = bio.filter(b => b.file === f.name); if (!mine.length) continue;
    const by = k => mine.filter(b => b.posFrom === k).length;
    f.msgs.push({level: 'info', text: `${plural(mine.length, 'biology record')}: ${[['aux nav', 'from aux nav'], ['nav time match', 'matched to vehicle nav within 60 s'], ['vessel nav only', 'vessel nav only, depth unknown'], ['aux nav, no depth', 'no vehicle depth'], ['no position', 'no position']].filter(([k]) => by(k)).map(([k, w]) => `${by(k)} ${w}`).join(', ')}.`});
  }

  /* --- dataset.json */
  const slug = (opts.name || 'location').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'location';
  const status = synthetic ? 'synthetic' : 'measured', src = k => [...new Set(files.filter(f => f.state === 'used' && RAW.KIND_SLOT[f.kind] && RAW.KIND_SLOT[f.kind].includes(k)).map(f => RAW.KIND_LABEL[f.kind]))].join(', ');
  const slots = {}; for (const [k, key] of [['seafloor', 'seafloor'], ['physics', 'physics'], ['chemistry', 'chemistry'], ['biology', 'biology'], ['stations', 'stations']]) { const s = src(key === 'chemistry' ? 'chemistry' : key); if (s) slots[k] = {status, source: `Read from raw files: ${s}`}; }
  out.set('dataset.json', JSON.stringify({selaras_format: 1, id: slug, name: opts.name || 'Loaded location', description: `Converted in this browser from ${plural(files.filter(f => f.state === 'used').length, 'raw file')}.`, slots, converted: true}, null, 1));

  /* --- per-slot summary for the report */
  const sum = {};
  if (grid) { let lo = Infinity, hi = -Infinity; for (const v of grid.data) if (!Number.isNaN(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } sum.seafloor = {files: rasters.map(r => r.name), rows: `${fmtInt(grid.ncols)} × ${fmtInt(grid.nrows)} cells`, depth: Number.isFinite(lo) ? RAW.fmtRange(-hi, -lo) + ' m' : '–', bbox: RAW.fmtBbox({lat0: grid.lat0, lat1: grid.lat0 + grid.dy * (grid.nrows - 1), lon0: grid.lon0, lon1: grid.lon0 + grid.dx * (grid.ncols - 1)})}; }
  const cz = keep.flatMap(c => [c.zmin, c.zmax]);
  if (keep.length) sum.profiles = {files: [...new Set(keep.map(c => c.file))], rows: `${plural(keep.length, 'cast')}, ${fmtInt(keep.reduce((a, c) => a + c.rows.length, 0))} rows${bottles.length ? `; ${plural(ext.bottles.length, 'bottle')}` : ''}`, depth: RAW.fmtRange(Math.min(...cz), Math.max(...cz)) + ' m', bbox: RAW.fmtBbox(RAW.bbox(keep))};
  if (st.length) sum.stations = {files: [...new Set(files.filter(f => ['shp', 'kml', 'nav'].includes(f.kind) && f.state === 'used').map(f => f.name))], rows: `${plural(st.length, 'station')}${lines.length ? `, track of ${plural(lines.reduce((a, l) => a + l.pts.length, 0), 'point')}` : ''}${dives.length ? `, ${plural(dives.length, 'dive track')}` : ''}`, depth: dives.length ? RAW.fmtRange(0, Math.max(...dives.flatMap(d => d.pts.map(p => p.depth)).filter(Number.isFinite))) + ' m' : '–', bbox: RAW.fmtBbox(RAW.bbox(st.map(r => ({lat: r[3], lon: r[4]}))))};
  const bz = bio.map(b => b.depth).filter(Number.isFinite);
  if (bio.length) sum.biology = {files: [...new Set(bio.map(b => b.file))], rows: `${plural(bio.length - ext.unplaced.length, 'record')} placed${ext.unplaced.length ? `, ${ext.unplaced.length} not placed` : ''}`, depth: bz.length ? RAW.fmtRange(Math.min(...bz), Math.max(...bz)) + ' m' : '–', bbox: RAW.fmtBbox(RAW.bbox(bio))};
  for (const f of files) delete f.it;
  return {files: out, ext, report: {files: files.map(({raster, cast, casts: cs, ...rest}) => rest), slots: sum, needs, classes, synthetic: synthetic > 0}};
};
RAW.collectFeatures = (r, f, points, lines) => {
  const layer = f.name.replace(/\.(shp|kml)$/i, ''), idf = RAW.idField(r.fields), type = RAW.layerType(layer);
  let np = 0, nl = 0;
  for (const ft of r.feats) {
    if (ft.kind === 'point' && ft.pts[0]) { const a = ft.attr || {}, id = String(a[idf] || a.Name || `${layer}_${np + 1}`).trim(); const tf = Object.keys(a).find(k => /date|time/i.test(k));
      points.push({id, type: f.kind === 'kml' ? (RAW.layerType(id) === 'other' ? 'other' : RAW.layerType(id)) : type, lat: ft.pts[0].lat, lon: ft.pts[0].lon, time: tf ? parseTime(a[tf]) : NaN, label: `${f.kind === 'kml' ? 'KML placemark' : 'Shapefile ' + layer}`}); np++; }
    else if (ft.kind === 'line' && ft.pts.length > 1) { lines.push({name: (ft.attr && (ft.attr[idf] || ft.attr.Name)) || layer, pts: ft.pts}); nl++; }
  }
  f.summary = [np ? `${plural(np, 'point')} → stations (id from "${idf}", type ${f.kind === 'kml' ? 'from name' : type})` : '', nl ? `${plural(nl, 'line')} → track` : ''].filter(Boolean).join('; ');
};
/* After core.js buildDataset: attach the extras with the dataset's own local projection. */
RAW.attach = (ds, ext) => {
  if (!ds || !ext) return ds; ds.ext = ext;
  for (const b of ext.bottles) { b.x = ds.X(b.lon); b.y = ds.Y(b.lat); }
  for (const d of ext.dives) for (const p of d.pts) { p.x = ds.X(p.lon); p.y = ds.Y(p.lat); }
  for (const b of ext.bio) if (Number.isFinite(b.lat)) { b.x = ds.X(b.lon); b.y = ds.Y(b.lat); }
  return ds;
};
