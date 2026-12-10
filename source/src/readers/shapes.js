'use strict';
/* =====================================================================================
   Stations, dives and tracks: ESRI Shapefile (.shp/.shx/.dbf/.prj), KML, vehicle nav CSV.
   Points become stations, lines become tracks; a nav CSV with depth becomes a 3D dive.
   ===================================================================================== */
RAW.readDbf = u8 => {
  if (!u8 || u8.length < 32) return [];
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), n = dv.getUint32(4, true), hl = dv.getUint16(8, true), rl = dv.getUint16(10, true), fields = [];
  for (let o = 32; o + 32 <= hl && u8[o] !== 0x0d; o += 32) fields.push({name: new TextDecoder('latin1').decode(u8.subarray(o, o + 11)).replace(/\0.*$/, '').trim(), type: String.fromCharCode(u8[o + 11]), len: u8[o + 16]});
  const out = [], dec = new TextDecoder('latin1');
  for (let r = 0; r < n; r++) { const o = hl + r * rl; if (o + rl > u8.length) break; let p = o + 1; const rec = {};
    for (const f of fields) { const s = dec.decode(u8.subarray(p, p + f.len)).trim(); rec[f.name] = f.type === 'N' || f.type === 'F' ? RAW.num(s) : s; p += f.len; } out.push(rec); }
  out.fields = fields.map(f => f.name); return out;
};
RAW.readShp = (u8, dbfU8, prjText, name, msgs) => {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 100 || dv.getInt32(0, false) !== 9994) { msgs.push({level: 'error', text: 'Not an ESRI shapefile (.shp).'}); return null; }
  const type = dv.getInt32(32, true), crs = prjText ? RAW.crsFromWkt(prjText) : null;
  if (crs && crs.kind === 'unsupported') { msgs.push({level: 'error', text: crs.why[0].toUpperCase() + crs.why.slice(1) + '; export the layer in WGS84 or WGS84 UTM.'}); return null; }
  const geo = crs || {kind: 'geo', label: 'WGS84 (no .prj)'}; if (!crs) msgs.push({level: 'warn', text: 'No .prj next to the shapefile; coordinates read as WGS84 degrees.'});
  const conv = (x, y) => RAW.toLatLon(geo, x, y), dbf = RAW.readDbf(dbfU8), feats = [];
  let o = 100, k = 0;
  while (o + 8 <= u8.length) { const len = dv.getInt32(o + 4, false) * 2, rec = o + 8, t = dv.getInt32(rec, true);
    if ([1, 11, 21].includes(t)) { const p = conv(dv.getFloat64(rec + 4, true), dv.getFloat64(rec + 12, true)); feats.push({kind: 'point', pts: [p], z: t === 11 ? dv.getFloat64(rec + 20, true) : NaN, attr: dbf[k] || {}}); }
    else if ([3, 13, 23, 5, 15, 25].includes(t)) { const np = dv.getInt32(rec + 36, true), nPts = dv.getInt32(rec + 40, true), parts = [];
      for (let q = 0; q < np; q++) parts.push(dv.getInt32(rec + 44 + q * 4, true)); const base = rec + 44 + np * 4, pts = [];
      for (let q = 0; q < nPts; q++) pts.push(conv(dv.getFloat64(base + q * 16, true), dv.getFloat64(base + q * 16 + 8, true)));
      feats.push({kind: [5, 15, 25].includes(t) ? 'polygon' : 'line', pts, attr: dbf[k] || {}}); }
    o = rec + len; k++; }
  const kinds = {1: 'Point', 11: 'PointZ', 21: 'PointM', 3: 'PolyLine', 13: 'PolyLineZ', 23: 'PolyLineM', 5: 'Polygon', 15: 'PolygonZ', 25: 'PolygonM'};
  msgs.push({level: 'info', text: `${plural(feats.length, 'feature')} (${kinds[type] || 'type ' + type}), ${geo.label}${dbf.fields ? `; attributes: ${dbf.fields.join(', ')}` : ''}.`});
  if (feats.some(f => f.kind === 'polygon')) msgs.push({level: 'info', text: 'Polygons are listed but not drawn.'});
  return {feats, fields: dbf.fields || []};
};
// first id-like attribute: name, id, station, dive, lowering ...
RAW.idField = fields => { const pri = [/^name$/i, /^(station|dive|lowering)(_?(id|name))?$/i, /^id$/i, /(name|id)$/i, /label/i]; for (const re of pri) { const f = fields.find(x => re.test(x)); if (f) return f; } return fields[0]; };
RAW.layerType = name => /lowering|dive|rov|hov|sub/i.test(name) ? 'dive' : /ctd|cast/i.test(name) ? 'CTD' : /xbt/i.test(name) ? 'XBT' : /edna|sample/i.test(name) ? 'eDNA' : /waypoint|wp/i.test(name) ? 'waypoint' : 'other';

RAW.readKml = (text, name, msgs) => {
  if (!/<kml[\s>]/i.test(text)) { msgs.push({level: 'error', text: 'Not KML: no <kml> element.'}); return null; }
  const feats = [], pm = /<Placemark[\s>][\s\S]*?<\/Placemark>/gi; let m;
  const coords = s => s.trim().split(/\s+/).map(t => t.split(',').map(Number)).filter(a => a.length >= 2 && a.every(Number.isFinite)).map(a => ({lon: a[0], lat: a[1], z: a[2]}));
  while ((m = pm.exec(text))) { const b = m[0], nm = (/<name>([\s\S]*?)<\/name>/i.exec(b) || [])[1]; const pname = nm ? nm.replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
    let g; if ((g = /<Point[\s>][\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/i.exec(b))) feats.push({kind: 'point', pts: coords(g[1]), attr: {Name: pname}});
    const ls = /<LineString[\s>][\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/gi; while ((g = ls.exec(b))) feats.push({kind: 'line', pts: coords(g[1]), attr: {Name: pname}});
    if (/<Polygon[\s>]/i.test(b)) feats.push({kind: 'polygon', pts: [], attr: {Name: pname}}); }
  msgs.push({level: 'info', text: `${plural(feats.filter(f => f.kind === 'point').length, 'point')}, ${plural(feats.filter(f => f.kind === 'line').length, 'line')}${feats.some(f => f.kind === 'polygon') ? ', polygons listed but not drawn' : ''}.`});
  return {feats, fields: ['Name']};
};

/* Vehicle nav CSV: time, lat, lon, depth (heading optional) -> a dive track with depth. */
RAW.NAV_ALIASES = {time: ['time_utc', 'time', 'datetime', 'timestamp', 'ts', 'date_time'], lat: ['latitude', 'lat', 'vehicle_latitude', 'rov_lat'], lon: ['longitude', 'lon', 'long', 'lng', 'vehicle_longitude', 'rov_lon'],
  depth: ['depth_m', 'depth', 'vehicle_depth', 'rov_depth', 'z'], heading: ['heading', 'hdg', 'heading_deg']};
RAW.sniffNavCsv = text => { const h = RAW.csvRows(text.slice(0, 3000))[0] || [], A = RAW.NAV_ALIASES; return ['time', 'lat', 'lon', 'depth'].every(k => RAW.col(h, A[k]) >= 0) && RAW.col(h, ['temperature', 'temp', 'salinity']) < 0 && RAW.col(h, ['scientificname', 'scientific_name']) < 0; };
RAW.readNavCsv = (text, name, msgs) => {
  const rows = RAW.csvRows(text), h = rows[0], c = {}; for (const k in RAW.NAV_ALIASES) c[k] = RAW.col(h, RAW.NAV_ALIASES[k]);
  const pts = []; let neg = 0;
  for (const r of rows.slice(1)) { const t = parseTime(r[c.time]), lat = RAW.num(r[c.lat]), lon = RAW.num(r[c.lon]); let z = RAW.num(r[c.depth]);
    if (!Number.isFinite(t) || !Number.isFinite(lat) || !Number.isFinite(lon)) continue; if (z < 0) neg++; pts.push({t, lat, lon, depth: z, heading: RAW.num(r[c.heading])}); }
  if (neg > pts.length / 2) { for (const p of pts) p.depth = -p.depth; msgs.push({level: 'info', text: 'Depth stored negative; read as positive down.'}); }
  pts.sort((a, b) => a.t - b.t);
  const nm = (/(DIVE|LOWERING|L|D)[-_ ]?\d+/i.exec(name) || [name.replace(/\.(csv|txt)$/i, '')])[0];
  const zs = pts.map(p => p.depth).filter(Number.isFinite);
  msgs.push({level: 'info', text: `${plural(pts.length, 'nav record')}, ${fmtTime(pts[0] && pts[0].t)} to ${fmtTime(pts.length && pts[pts.length - 1].t)} UTC, depth ${zs.length ? RAW.fmtRange(Math.min(...zs), Math.max(...zs)) : '–'} m.`});
  return {name: nm.toUpperCase(), file: name, pts};
};
