'use strict';
/* =====================================================================================
   Bathymetry readers: GeoTIFF (+ .tfw world file, + .prj WKT) and the mosaic onto one
   regular lat/lon grid, written out as Esri ASCII text for core.js parseASC.
   Baseline TIFF only: strips or tiles; compression none, LZW, DEFLATE; one band of
   float32/float64/int16/int32/uint16/int8/uint8. No BigTIFF, no JPEG.
   ===================================================================================== */
RAW.TIFF_TAGS = {256: 'width', 257: 'height', 258: 'bps', 259: 'compression', 262: 'photometric', 273: 'stripOffsets', 277: 'spp', 278: 'rowsPerStrip',
  279: 'stripBytes', 284: 'planar', 317: 'predictor', 322: 'tileW', 323: 'tileH', 324: 'tileOffsets', 325: 'tileBytes', 338: 'extraSamples', 339: 'sampleFormat',
  33550: 'pixelScale', 33922: 'tiepoint', 34264: 'transform', 34735: 'geoKeys', 34736: 'geoDoubles', 34737: 'geoAscii', 42113: 'nodata'};

RAW.isTiff = u8 => u8.length > 8 && ((u8[0] === 0x49 && u8[1] === 0x49 && u8[2] === 42 && u8[3] === 0) || (u8[0] === 0x4d && u8[1] === 0x4d && u8[2] === 0 && u8[3] === 42));
RAW.isBigTiff = u8 => u8.length > 8 && ((u8[0] === 0x49 && u8[2] === 43) || (u8[0] === 0x4d && u8[3] === 43));

RAW.tiffIfd = u8 => {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), le = u8[0] === 0x49;
  const u16 = o => dv.getUint16(o, le), u32 = o => dv.getUint32(o, le);
  const off = u32(4), n = u16(off), t = {}, size = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8};
  for (let k = 0; k < n; k++) {
    const e = off + 2 + k * 12, tag = u16(e), type = u16(e + 2), cnt = u32(e + 4), sz = (size[type] || 1) * cnt, at = sz <= 4 ? e + 8 : u32(e + 8);
    const name = RAW.TIFF_TAGS[tag]; if (!name) continue;
    if (type === 2) { t[name] = new TextDecoder('latin1').decode(u8.subarray(at, at + cnt)).replace(/\0+$/, ''); continue; }
    const v = [];
    for (let i = 0; i < cnt; i++) {
      const o = at + i * (size[type] || 1);
      v.push(type === 3 ? u16(o) : type === 4 ? u32(o) : type === 8 ? dv.getInt16(o, le) : type === 9 ? dv.getInt32(o, le) : type === 11 ? dv.getFloat32(o, le) : type === 12 ? dv.getFloat64(o, le)
        : type === 5 ? u32(o) / u32(o + 4) : type === 10 ? dv.getInt32(o, le) / dv.getInt32(o + 4, le) : u8[o]);
    }
    t[name] = v;
  }
  t.le = le; return t;
};

/* TIFF LZW: MSB-first codes, 9-12 bits, "early change" (width grows one code early). */
RAW.lzwDecode = (src, expect) => {
  const out = new Uint8Array(expect); let op = 0, bitPos = 0;
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), len = new Int32Array(4096), first = new Uint8Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; len[i] = 1; first[i] = i; }
  let next = 258, width = 9, prev = -1; const nbits = src.length * 8;
  const read = () => { if (bitPos + width > nbits) return 257; let v = 0; for (let k = 0; k < width; k++) { const b = bitPos + k; v = (v << 1) | ((src[b >> 3] >> (7 - (b & 7))) & 1); } bitPos += width; return v; };
  const emit = code => { const L = len[code]; if (op + L > out.length) { op = out.length; return; } let c = code; for (let i = L - 1; i >= 0; i--) { out[op + i] = suffix[c]; c = prefix[c]; } op += L; };
  for (;;) {
    const code = read();
    if (code === 257) break;
    if (code === 256) { next = 258; width = 9; prev = -1; continue; }
    if (prev < 0) { emit(code); prev = code; continue; }
    if (code < next) { emit(code); if (next < 4096) { prefix[next] = prev; suffix[next] = first[code]; len[next] = len[prev] + 1; first[next] = first[prev]; next++; } }
    else { if (next < 4096) { prefix[next] = prev; suffix[next] = first[prev]; len[next] = len[prev] + 1; first[next] = first[prev]; next++; } emit(next - 1); }
    prev = code;
    if (next + 1 >= (1 << width) && width < 12) width++;
    if (op >= out.length) break;
  }
  return out;
};
RAW.inflate = async (u8, raw) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream(raw ? 'deflate-raw' : 'deflate'))).arrayBuffer());

/* Decode the single band into a Float32Array (row 0 = first row in the file), NaN for nodata. */
RAW.tiffDecode = async (u8, t) => {
  const W = t.width[0], H = t.height[0], spp = (t.spp || [1])[0], bps = (t.bps || [1])[0], fmtc = (t.sampleFormat || [1])[0], comp = (t.compression || [1])[0], pred = (t.predictor || [1])[0];
  const bpsB = bps / 8, le = t.le, tiled = !!t.tileW;
  const bw = tiled ? t.tileW[0] : W, bh = tiled ? t.tileH[0] : Math.min(H, (t.rowsPerStrip || [H])[0]);
  const offs = tiled ? t.tileOffsets : t.stripOffsets, cnts = tiled ? t.tileBytes : t.stripBytes;
  const out = new Float32Array(W * H).fill(NaN), across = tiled ? Math.ceil(W / bw) : 1;
  const read = (dv, o) => fmtc === 3 ? (bps === 32 ? dv.getFloat32(o, le) : dv.getFloat64(o, le)) : fmtc === 2 ? (bps === 8 ? dv.getInt8(o) : bps === 16 ? dv.getInt16(o, le) : dv.getInt32(o, le))
    : (bps === 8 ? dv.getUint8(o) : bps === 16 ? dv.getUint16(o, le) : dv.getUint32(o, le));
  for (let b = 0; b < offs.length; b++) {
    const raw = u8.subarray(offs[b], offs[b] + cnts[b]); const rows = tiled ? bh : Math.min(bh, H - b * bh), need = bw * rows * bpsB * spp;
    let buf = comp === 1 ? raw : comp === 5 ? RAW.lzwDecode(raw, need) : (comp === 8 || comp === 32946) ? await RAW.inflate(raw) : null;
    if (!buf) throw new Error(`compression ${comp} is not supported (none, LZW and DEFLATE are)`);
    if (buf.length < need) { const p = new Uint8Array(need); p.set(buf); buf = p; }
    if (pred === 2) {                                            // horizontal differencing on integers
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      for (let r = 0; r < rows; r++) for (let c = 1; c < bw; c++) { const o = (r * bw + c) * bpsB, p = o - bpsB;
        if (bps === 8) buf[o] = (buf[o] + buf[p]) & 255; else if (bps === 16) dv.setUint16(o, (dv.getUint16(o, le) + dv.getUint16(p, le)) & 65535, le); else dv.setUint32(o, (dv.getUint32(o, le) + dv.getUint32(p, le)) >>> 0, le); }
    } else if (pred === 3) {                                     // floating-point predictor: byte-wise diff, then bytes regrouped
      const tmp = new Uint8Array(bw * bpsB);
      for (let r = 0; r < rows; r++) { const row = buf.subarray(r * bw * bpsB, (r + 1) * bw * bpsB);
        for (let i = 1; i < row.length; i++) row[i] = (row[i] + row[i - 1]) & 255;
        for (let c = 0; c < bw; c++) for (let k = 0; k < bpsB; k++) tmp[c * bpsB + (le ? bpsB - 1 - k : k)] = row[k * bw + c];
        row.set(tmp); }
    }
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), bx = tiled ? (b % across) * bw : 0, by = tiled ? Math.floor(b / across) * bh : b * bh;
    for (let r = 0; r < rows; r++) { const y = by + r; if (y >= H) break;
      for (let c = 0; c < bw; c++) { const x = bx + c; if (x >= W) break; out[y * W + x] = read(dv, (r * bw + c) * bpsB * spp); } }
  }
  return out;
};

/* Georeferencing from GeoTIFF tags, else from a .tfw world file + .prj. Returns {affine, crs, how} or {error}. */
RAW.tiffGeo = (t, tfw, prj) => {
  let crs = null, how = '', affine = null;
  if (t.geoKeys) {
    // GeoKey entries: [KeyID, TIFFTagLocation, Count, Value_Offset]
    const k = t.geoKeys, keys = {};
    for (let i = 4; i + 3 < k.length; i += 4) { const id = k[i], loc = k[i + 1], cnt = k[i + 2], val = k[i + 3];
      keys[id] = loc === 0 ? val : loc === 34737 && t.geoAscii ? t.geoAscii.substr(val, cnt).replace(/\|$/, '') : loc === 34736 && t.geoDoubles ? t.geoDoubles[val] : null; }
    const model = keys[1024], pcs = keys[3072], gcs = keys[2048], isPoint = keys[1025] === 2, cite = keys[3073] || keys[1026];
    if (pcs && pcs !== 32767) crs = RAW.crsFromEpsg(pcs); else if (model === 2 && (!gcs || gcs === 4326 || gcs === 32767)) crs = RAW.crsFromEpsg(4326);
    else if (model === 1 && typeof cite === 'string') crs = RAW.crsFromWkt('PROJCS["' + cite + '",GEOGCS["' + cite + '"]]');
    how = 'GeoTIFF tags'; t.pixelIsPoint = isPoint;
  }
  if ((!crs || crs.kind === 'unsupported') && prj) { const c = RAW.crsFromWkt(prj); if (c) { crs = c; how = (how ? how + ' + ' : '') + '.prj'; } }
  if (t.transform) { const m = t.transform; if (Math.abs(m[1]) > 1e-12 || Math.abs(m[4]) > 1e-12) return {error: 'the raster is rotated (ModelTransformation has rotation terms)'}; affine = {x0: m[3], dx: m[0], y0: m[7], dy: m[5]}; }
  else if (t.pixelScale && t.tiepoint) { const s = t.pixelScale, p = t.tiepoint; affine = {x0: p[3] - p[0] * s[0], dx: s[0], y0: p[4] + p[1] * s[1], dy: -s[1]}; }
  if (affine && t.pixelIsPoint) { affine.x0 -= affine.dx / 2; affine.y0 -= affine.dy / 2; }  // pixel centre -> corner
  let fromTfw = null;
  if (tfw) { const v = tfw.trim().split(/\s+/).map(Number); if (v.length >= 6 && v.every(Number.isFinite)) {
    if (Math.abs(v[1]) > 1e-12 || Math.abs(v[2]) > 1e-12) return {error: 'the world file (.tfw) describes a rotated raster'};
    fromTfw = {x0: v[4] - v[0] / 2, dx: v[0], y0: v[5] - v[3] / 2, dy: v[3]}; } }
  let note = '';
  if (!affine && fromTfw) { affine = fromTfw; how = (how ? how + ' + ' : '') + '.tfw'; }
  else if (affine && fromTfw && (Math.abs(affine.x0 - fromTfw.x0) > Math.abs(affine.dx) || Math.abs(affine.y0 - fromTfw.y0) > Math.abs(affine.dy))) note = 'The .tfw next to it disagrees with the GeoTIFF tags; the tags were used.';
  if (!affine) return {error: 'no georeferencing (no GeoTIFF tags and no .tfw world file)'};
  if (!crs) {                                                    // no CRS anywhere: degrees if it looks like degrees, otherwise refuse
    const looksDeg = Math.abs(affine.x0) <= 360 && Math.abs(affine.y0) <= 90 && Math.abs(affine.dx) < 1;
    if (looksDeg) { crs = {kind: 'geo', label: 'assumed WGS84 degrees'}; note += (note ? ' ' : '') + 'No coordinate system given; the numbers look like degrees and were read as WGS84.'; }
    else return {error: 'no coordinate system (.prj or GeoKeys) and the coordinates are not degrees'};
  }
  if (crs.kind === 'unsupported') return {error: crs.why + '; export the grid in WGS84 degrees or WGS84 UTM'};
  return {affine, crs, how, note};
};

/* Read one GeoTIFF into a source raster. sidecars: {tfw, prj} text or undefined. */
RAW.readTiff = async (u8, name, side, msgs) => {
  if (RAW.isBigTiff(u8)) { msgs.push({level: 'error', text: 'BigTIFF is not supported. Export as a standard GeoTIFF (under 4 GB).'}); return null; }
  if (!RAW.isTiff(u8)) { msgs.push({level: 'error', text: 'Not a TIFF file.'}); return null; }
  const t = RAW.tiffIfd(u8), spp = (t.spp || [1])[0], bps = (t.bps || [1])[0], ph = (t.photometric || [1])[0], fmtc = (t.sampleFormat || [1])[0];
  if (ph === 2 || ph === 3 || spp >= 3 || (bps === 8 && spp > 1)) { msgs.push({level: 'error', text: `A picture of the seafloor (${ph === 3 ? 'palette' : spp >= 4 ? 'RGBA' : 'RGB'} ${bps}-bit), not elevations. Export the elevation band as a single-band float32 GeoTIFF.`}); return null; }
  if (spp > 1 && !t.extraSamples) { msgs.push({level: 'error', text: `${spp} bands; only single-band elevation grids are read.`}); return null; }
  if ((t.planar || [1])[0] === 2 && spp > 1) { msgs.push({level: 'error', text: 'Planar multi-band layout is not supported.'}); return null; }
  if (![8, 16, 32, 64].includes(bps) || (fmtc === 3 && bps < 32)) { msgs.push({level: 'error', text: `${bps}-bit samples are not supported.`}); return null; }
  const geo = RAW.tiffGeo(t, side.tfw, side.prj); if (geo.error) { msgs.push({level: 'error', text: geo.error[0].toUpperCase() + geo.error.slice(1) + '.'}); return null; }
  let data; try { data = await RAW.tiffDecode(u8, t); } catch (e) { msgs.push({level: 'error', text: 'Could not decode: ' + e.message + '.'}); return null; }
  const nod = t.nodata !== undefined ? Number(String(t.nodata).trim()) : NaN, W = t.width[0], H = t.height[0];
  let nNod = 0; for (let i = 0; i < data.length; i++) { const v = data[i]; if (Number.isNaN(v) || v === nod || v <= -1e30 || v >= 1e30 || (bps === 16 && fmtc === 2 && v === -32768)) { data[i] = NaN; nNod++; } }
  const med = RAW.median(Array.from({length: Math.min(20000, data.length)}, (_, k) => data[Math.floor(k * data.length / Math.min(20000, data.length))]));
  let flipped = false; if (med > 0) { flipped = true; for (let i = 0; i < data.length; i++) data[i] = -data[i]; }
  const g = geo.affine, res = geo.crs.kind === 'utm' ? Math.abs(g.dx) : Math.abs(g.dx) * 111320 * Math.cos(((g.y0 + g.dy * H / 2)) * Math.PI / 180);
  const corners = [[0, 0], [W, 0], [0, H], [W, H], [W / 2, 0], [W / 2, H], [0, H / 2], [W, H / 2]].map(([i, j]) => RAW.toLatLon(geo.crs, g.x0 + i * g.dx, g.y0 + j * g.dy));
  const bbox = RAW.bbox(corners);
  const codes = {1: 'none', 5: 'LZW', 8: 'DEFLATE', 32946: 'DEFLATE'}, sf = {1: 'uint', 2: 'int', 3: 'float'}[fmtc] || 'uint';
  msgs.push({level: 'info', text: `${W} × ${H} cells, ${sf}${bps}, ${codes[(t.compression || [1])[0]] || '?'}${t.tileW ? ', tiled' : ', strips'}; ${geo.crs.label}, georeferenced from ${geo.how}; ~${fmt(res, res < 10 ? 1 : 0)} m cells.`});
  if (geo.note) msgs.push({level: 'warn', text: geo.note});
  if (nNod) msgs.push({level: 'info', text: `${plural(nNod, 'cell')} of nodata${Number.isFinite(nod) ? ` (${nod})` : ''} kept as nodata.`});
  if (flipped) msgs.push({level: 'warn', text: `The median value is positive (${fmt(med, 0)}), so the file stores depths positive down. The sign was flipped to elevation, negative below sea level.`});
  return {name, W, H, data, affine: g, crs: geo.crs, res, bbox};
};

/* Resample one or more rasters onto a regular lat/lon grid. Finest resolution wins where they overlap. */
RAW.mosaic = (rasters, msgs) => {
  const list = rasters.slice().sort((a, b) => a.res - b.res);
  let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
  for (const r of list) { la0 = Math.min(la0, r.bbox.lat0); la1 = Math.max(la1, r.bbox.lat1); lo0 = Math.min(lo0, r.bbox.lon0); lo1 = Math.max(lo1, r.bbox.lon1); }
  const latC = (la0 + la1) / 2, res = list[0].res;
  let dy = res / 110574, dx = res / (111320 * Math.cos(latC * Math.PI / 180));
  let nc = Math.max(2, Math.round((lo1 - lo0) / dx)), nr = Math.max(2, Math.round((la1 - la0) / dy)), dec = 1;
  while (nc * nr > 9e6) { dec++; nc = Math.max(2, Math.round((lo1 - lo0) / (dx * dec))); nr = Math.max(2, Math.round((la1 - la0) / (dy * dec))); }
  if (dec > 1) { dx *= dec; dy *= dec; msgs.push({level: 'warn', text: `Decimated ${dec}× to stay under 9 million cells: ${fmtInt(nc)} × ${fmtInt(nr)} cells of ~${fmt(res * dec, 0)} m.`}); }
  dx = (lo1 - lo0) / nc; dy = (la1 - la0) / nr;
  const data = new Float32Array(nc * nr).fill(NaN), used = new Array(list.length).fill(0);
  const sample = (r, lat, lon) => {
    const p = RAW.fromLatLon(r.crs, lat, lon), fx = (p.x - r.affine.x0) / r.affine.dx - 0.5, fy = (p.y - r.affine.y0) / r.affine.dy - 0.5;
    if (fx < -0.5 || fy < -0.5 || fx > r.W - 0.5 || fy > r.H - 0.5) return NaN;
    const i = Math.max(0, Math.min(r.W - 2, Math.floor(fx))), j = Math.max(0, Math.min(r.H - 2, Math.floor(fy))), a = Math.max(0, Math.min(1, fx - i)), b = Math.max(0, Math.min(1, fy - j)), d = r.data, w = r.W;
    const v00 = d[j * w + i], v10 = d[j * w + i + 1], v01 = d[(j + 1) * w + i], v11 = d[(j + 1) * w + i + 1];
    const v = v00 * (1 - a) * (1 - b) + v10 * a * (1 - b) + v01 * (1 - a) * b + v11 * a * b;
    if (!Number.isNaN(v)) return v;
    const near = d[Math.round(fy) * w + Math.round(fx)]; return near;       // at a nodata edge use the nearest cell (still NaN if that is nodata)
  };
  for (let j = 0; j < nr; j++) { const lat = la0 + (j + 0.5) * dy;
    for (let i = 0; i < nc; i++) { const lon = lo0 + (i + 0.5) * dx;
      for (let k = 0; k < list.length; k++) { const r = list[k]; if (lat < r.bbox.lat0 || lat > r.bbox.lat1 || lon < r.bbox.lon0 || lon > r.bbox.lon1) continue; const v = sample(r, lat, lon); if (!Number.isNaN(v)) { data[j * nc + i] = v; used[k]++; break; } } } }
  if (list.length > 1) msgs.push({level: 'info', text: `Mosaic of ${list.length} grids, finest first: ${list.map((r, k) => `${r.name} (~${fmt(r.res, 0)} m, ${fmtInt(used[k])} cells used)`).join('; ')}.`});
  return {ncols: nc, nrows: nr, lon0: lo0 + dx / 2, lat0: la0 + dy / 2, dx, dy, data, res: res * dec};
};

/* Write a grid (row 0 = south) as Esri ASCII text that core.js parseASC reads unchanged. */
RAW.gridToAsc = g => {
  const L = [`ncols ${g.ncols}`, `nrows ${g.nrows}`, `xllcenter ${g.lon0.toFixed(9)}`, `yllcenter ${g.lat0.toFixed(9)}`, `dx ${g.dx.toExponential(10)}`, `dy ${g.dy.toExponential(10)}`, 'NODATA_value -99999'];
  const parts = [L.join('\n')];
  for (let j = g.nrows - 1; j >= 0; j--) { let row = ''; for (let i = 0; i < g.ncols; i++) { const v = g.data[j * g.ncols + i]; row += (i ? ' ' : '') + (Number.isNaN(v) ? '-99999' : (Math.round(v * 10) / 10)); } parts.push(row); }
  return parts.join('\n') + '\n';
};
RAW.UNSUPPORTED_GRIDS = {grd: 'GMT/netCDF grid', sd: 'Fledermaus SD', statgrid: 'statistics grid', nc: 'netCDF', xyz: 'XYZ point cloud', bag: 'BAG', 'csar': 'CARIS CSAR', 'rsk': 'RBR Ruskin database'};
