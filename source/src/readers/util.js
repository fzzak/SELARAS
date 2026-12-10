'use strict';
/* =====================================================================================
   Raw-cruise readers, shared helpers. Everything lives on RAW so the readers never clash
   with the app's globals. Readers turn raw instrument files into the locked format-1
   texts that core.js buildDataset already reads; core.js itself is never changed.
   ===================================================================================== */
const RAW = {};

/* ---------- UTM <-> WGS84: Krüger series to n^6 (Karney 2011, J. Geodesy 85:475) ------- */
RAW.WGS84 = (() => {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), e = Math.sqrt(e2), n = f / (2 - f), k0 = 0.9996;
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
  const A = a / (1 + n) * (1 + n2 / 4 + n4 / 64 + n6 / 256);
  const alpha = [0,
    n / 2 - 2 * n2 / 3 + 5 * n3 / 16 + 41 * n4 / 180 - 127 * n5 / 288 + 7891 * n6 / 37800,
    13 * n2 / 48 - 3 * n3 / 5 + 557 * n4 / 1440 + 281 * n5 / 630 - 1983433 * n6 / 1935360,
    61 * n3 / 240 - 103 * n4 / 140 + 15061 * n5 / 26880 + 167603 * n6 / 181440,
    49561 * n4 / 161280 - 179 * n5 / 168 + 6601661 * n6 / 7257600,
    34729 * n5 / 80640 - 3418889 * n6 / 1995840,
    212378941 * n6 / 319334400];
  const beta = [0,
    n / 2 - 2 * n2 / 3 + 37 * n3 / 96 - n4 / 360 - 81 * n5 / 512 + 96199 * n6 / 604800,
    n2 / 48 + n3 / 15 - 437 * n4 / 1440 + 46 * n5 / 105 - 1118711 * n6 / 3870720,
    17 * n3 / 480 - 37 * n4 / 840 - 209 * n5 / 4480 + 5569 * n6 / 90720,
    4397 * n4 / 161280 - 11 * n5 / 504 - 830251 * n6 / 7257600,
    4583 * n5 / 161280 - 108847 * n6 / 3991680,
    20648693 * n6 / 638668800];
  return {a, f, e, e2, k0, A, alpha, beta};
})();
RAW.zoneMeridian = zone => (zone - 1) * 6 - 180 + 3;
RAW.llToUtm = (lat, lon, zone, south) => {
  const {e, k0, A, alpha} = RAW.WGS84, phi = lat * Math.PI / 180, lam = (lon - RAW.zoneMeridian(zone)) * Math.PI / 180;
  const tau = Math.tan(phi), sigma = Math.sinh(e * Math.atanh(e * tau / Math.sqrt(1 + tau * tau)));
  const taup = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
  const xip = Math.atan2(taup, Math.cos(lam)), etap = Math.asinh(Math.sin(lam) / Math.sqrt(taup * taup + Math.cos(lam) ** 2));
  let xi = xip, eta = etap;
  for (let j = 1; j <= 6; j++) { xi += alpha[j] * Math.sin(2 * j * xip) * Math.cosh(2 * j * etap); eta += alpha[j] * Math.cos(2 * j * xip) * Math.sinh(2 * j * etap); }
  return {E: 500000 + k0 * A * eta, N: k0 * A * xi + (south ? 10000000 : 0)};
};
RAW.utmToLl = (E, N, zone, south) => {
  const {e, e2, k0, A, beta} = RAW.WGS84, xi = (N - (south ? 10000000 : 0)) / (k0 * A), eta = (E - 500000) / (k0 * A);
  let xip = xi, etap = eta;
  for (let j = 1; j <= 6; j++) { xip -= beta[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); etap -= beta[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); }
  const taup = Math.sin(xip) / Math.sqrt(Math.sinh(etap) ** 2 + Math.cos(xip) ** 2), lam = Math.atan2(Math.sinh(etap), Math.cos(xip));
  let tau = taup;
  for (let k = 0; k < 8; k++) {                                   // Newton on tau' (Karney 2011, eq. 19-21)
    const s = Math.sinh(e * Math.atanh(e * tau / Math.sqrt(1 + tau * tau))), ti = tau * Math.sqrt(1 + s * s) - s * Math.sqrt(1 + tau * tau);
    const d = (taup - ti) / Math.sqrt(1 + ti * ti) * (1 + (1 - e2) * tau * tau) / ((1 - e2) * Math.sqrt(1 + tau * tau));
    tau += d; if (Math.abs(d) < 1e-14) break;
  }
  return {lat: Math.atan(tau) * 180 / Math.PI, lon: RAW.zoneMeridian(zone) + lam * 180 / Math.PI};
};

/* ---------- coordinate systems: EPSG codes and WKT (.prj) ---------------------------- */
// Returns {kind: 'geo'} | {kind: 'utm', zone, south} | {kind: 'unsupported', why}
RAW.crsFromEpsg = code => {
  if (code === 4326 || code === 4979 || code === 4030) return {kind: 'geo', label: 'EPSG:' + code};
  if (code >= 32601 && code <= 32660) return {kind: 'utm', zone: code - 32600, south: false, label: `EPSG:${code} (UTM ${code - 32600}N)`};
  if (code >= 32701 && code <= 32760) return {kind: 'utm', zone: code - 32700, south: true, label: `EPSG:${code} (UTM ${code - 32700}S)`};
  return {kind: 'unsupported', why: `EPSG:${code} is not WGS84 geographic or WGS84 UTM`};
};
RAW.crsFromWkt = wkt => {
  if (!wkt) return null; const w = wkt.replace(/\s+/g, ' ');
  const datumOk = /WGS[ _]?(19)?84|D_WGS_1984|World Geodetic System 1984/i.test(w);
  if (/^\s*(PROJCS|PROJCRS)/i.test(w)) {
    let m = /UTM[ _]?zone[ _]?(\d{1,2})[ _]?([NS])/i.exec(w) || /UTM[ _]?(\d{1,2})([NS])\b/i.exec(w);
    if (m && datumOk) return {kind: 'utm', zone: +m[1], south: m[2].toUpperCase() === 'S', label: `UTM ${m[1]}${m[2].toUpperCase()} (from WKT)`};
    const cm = /Central_Meridian"?\s*,\s*(-?[\d.]+)/i.exec(w), fn = /False_Northing"?\s*,\s*(-?[\d.]+)/i.exec(w), sc = /Scale_Factor"?\s*,\s*([\d.]+)/i.exec(w);
    if (/Transverse_Mercator/i.test(w) && cm && sc && Math.abs(+sc[1] - 0.9996) < 1e-6 && datumOk) {
      const zone = Math.round((+cm[1] + 183) / 6); if (Math.abs(RAW.zoneMeridian(zone) - +cm[1]) < 1e-6) return {kind: 'utm', zone, south: fn && +fn[1] > 0, label: `UTM ${zone}${fn && +fn[1] > 0 ? 'S' : 'N'} (from WKT parameters)`};
    }
    const name = /^\s*PROJC(?:RS|S)\s*\[\s*"([^"]+)"/i.exec(w);
    return {kind: 'unsupported', why: `projection "${name ? name[1] : 'unknown'}" is not WGS84 UTM`};
  }
  if (/^\s*(GEOGCS|GEOGCRS|GEODCRS)/i.test(w)) return datumOk ? {kind: 'geo', label: 'WGS84 (from WKT)'} : {kind: 'unsupported', why: 'datum is not WGS84'};
  return null;
};
// One converter for any supported CRS: (x, y) in the file's units -> {lat, lon}
RAW.toLatLon = (crs, x, y) => crs.kind === 'geo' ? {lat: y, lon: x} : RAW.utmToLl(x, y, crs.zone, crs.south);
RAW.fromLatLon = (crs, lat, lon) => { if (crs.kind === 'geo') return {x: lon, y: lat}; const p = RAW.llToUtm(lat, lon, crs.zone, crs.south); return {x: p.E, y: p.N}; };

/* ---------- text, headers, numbers ---------------------------------------------------- */
RAW.decode = bytes => { try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch (e) { return new TextDecoder('latin1').decode(bytes); } };
RAW.norm = h => String(h).trim().toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^a-z0-9₂]+/g, '_').replace(/^_|_$/g, '');
// Find a column by alias. aliases: list of normalised names or RegExps. Returns the index or -1.
RAW.col = (hdr, aliases) => { const n = hdr.map(RAW.norm); for (const a of aliases) { const i = n.findIndex(h => a instanceof RegExp ? a.test(h) : h === a); if (i >= 0) return i; } return -1; };
RAW.num = v => { if (v === undefined || v === null) return NaN; const s = String(v).trim(); if (s === '') return NaN; const x = Number(s); return Number.isFinite(x) ? x : NaN; };
RAW.median = arr => { const a = Float64Array.from(arr.filter(Number.isFinite)).sort(); return a.length ? a[a.length >> 1] : NaN; };
// "7 43.98014N", "07 30.0000 N", "-7.5", "7°30.0'N" -> decimal degrees
RAW.deg = s => {
  if (s === undefined || s === null) return NaN; const t = String(s).trim(); if (/^-?\d+(\.\d+)?$/.test(t)) return +t;
  const m = /^(-?\d+)[°\s:]+(\d+(?:\.\d+)?)['\s]*(?:(\d+(?:\.\d+)?)"?)?\s*([NSEW])?$/i.exec(t); if (!m) return NaN;
  let v = Math.abs(+m[1]) + +m[2] / 60 + (m[3] ? +m[3] / 3600 : 0); if (/[SW]/i.test(m[4] || '') || m[1].startsWith('-')) v = -v; return v;
};
RAW.csvRows = text => parseCSV(text).rows;         // core.js CSV parser, reused read-only
RAW.fmtRange = (a, b, d = 0) => `${fmt(a, d)}–${fmt(b, d)}`;
RAW.bbox = pts => { let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity; for (const p of pts) { if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue; la0 = Math.min(la0, p.lat); la1 = Math.max(la1, p.lat); lo0 = Math.min(lo0, p.lon); lo1 = Math.max(lo1, p.lon); } return la0 <= la1 ? {lat0: la0, lat1: la1, lon0: lo0, lon1: lo1} : null; };
RAW.fmtBbox = b => b ? `${fmtLat(b.lat0)}–${fmtLat(b.lat1)}, ${fmtLon(b.lon0)}–${fmtLon(b.lon1)}` : '–';
RAW.km = (a, b) => { const kx = 111.32 * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180); return Math.hypot((a.lon - b.lon) * kx, (a.lat - b.lat) * 110.57); };
RAW.csvCell = v => { const s = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
RAW.csvLine = arr => arr.map(RAW.csvCell).join(',');
RAW.iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString().replace('.000Z', 'Z') : '';
RAW.synthetic = text => /\bSYNTHETIC\b/.test(text.slice(0, 4000));

/* ---------- media are skipped without being read ---------------------------------------- */
RAW.MEDIA = /\.(jpe?g|png|gif|bmp|nef|arw|cr2|cr3|dng|heic|raw|mp4|mov|avi|mkv|m4v|mts|wav|mp3|aac|flac)$/i;
