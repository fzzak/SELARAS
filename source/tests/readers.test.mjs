// Reader unit tests on the synthetic fixtures. Run: node --test source/tests/
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { loadApp, FIX, folderList } from './load.mjs';

const app = loadApp(), RAW = app.RAW, EX = JSON.parse(fs.readFileSync(path.join(FIX, 'expected.json'), 'utf8'));
const J = x => JSON.parse(JSON.stringify(x)), deq = (a, b, m) => assert.deepEqual(J(a), J(b), m);   // values from the VM realm
const read = p => fs.readFileSync(path.join(FIX, p));
let conv; const convert = async () => conv || (conv = await RAW.convert(folderList(FIX), { name: 'fake_site' }));

test('UTM forward and inverse within 1 m of an independent implementation', () => {
  for (const r of EX.utm_reference) {
    const p = RAW.llToUtm(r.lat, r.lon, r.zone, r.south);
    assert.ok(Math.hypot(p.E - r.E, p.N - r.N) < 1, `forward ${r.lat},${r.lon}: ${p.E - r.E}, ${p.N - r.N}`);
    const q = RAW.utmToLl(r.E, r.N, r.zone, r.south), dm = Math.hypot((q.lat - r.lat) * 110574, (q.lon - r.lon) * 111320 * Math.cos(r.lat * Math.PI / 180));
    assert.ok(dm < 1, `inverse ${r.lat},${r.lon}: ${dm} m`);
  }
  // the central-meridian scale: N on the meridian at 45N is k0 times the meridian arc (4 984 944.378 m)
  assert.ok(Math.abs(RAW.llToUtm(45, -75, 18, false).N - 0.9996 * 4984944.378) < 0.01);
});

test('EPSG and WKT coordinate systems', () => {
  assert.equal(RAW.crsFromEpsg(32653).zone, 53); assert.equal(RAW.crsFromEpsg(32753).south, true); assert.equal(RAW.crsFromEpsg(4326).kind, 'geo');
  assert.equal(RAW.crsFromEpsg(3857).kind, 'unsupported');
  const prj = read('bathy/Regional_200m_UTM53N.prj').toString(); const c = RAW.crsFromWkt(prj); assert.equal(c.kind, 'utm'); assert.equal(c.zone, 53); assert.equal(c.south, false);
  assert.equal(RAW.crsFromWkt('PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84",DATUM["WGS_1984"]]]').kind, 'unsupported');
});

test('GeoTIFF: float32 DEFLATE strips with GeoKeys, nodata kept, north up', async () => {
  const msgs = [], r = await RAW.readTiff(new Uint8Array(read('bathy/FakeSeamount_Bathy_50m_WGS84UTM53N.tif')), 'a.tif', {}, msgs);
  assert.ok(r, msgs.map(m => m.text).join(' ')); assert.equal(r.crs.zone, 53); assert.equal(r.W, 320);
  let best = -Infinity, bi = 0, nodata = 0; for (let i = 0; i < r.data.length; i++) { if (Number.isNaN(r.data[i])) nodata++; else if (r.data[i] > best) { best = r.data[i]; bi = i; } }
  assert.ok(nodata > 0 && msgs.some(m => /nodata/.test(m.text)));
  const x = bi % r.W, y = Math.floor(bi / r.W), p = RAW.toLatLon(r.crs, r.affine.x0 + (x + 0.5) * r.affine.dx, r.affine.y0 + (y + 0.5) * r.affine.dy);
  assert.ok(Math.abs(best + 60) < 1, `summit ${best}`); assert.ok(RAW.km(p, EX.summit) < 0.06, `summit at ${p.lat},${p.lon}`);
  // the nodata block sits in the south-west corner of the file: rows near the bottom (south), columns near the left (west)
  assert.ok(Number.isNaN(r.data[(r.H - 2) * r.W + 1])); assert.ok(!Number.isNaN(r.data[1 * r.W + r.W - 2]));
});

test('GeoTIFF: int16 LZW tiles, positive depths flipped, georeferenced from .tfw + .prj', async () => {
  const msgs = [], r = await RAW.readTiff(new Uint8Array(read('bathy/Regional_200m_UTM53N.tif')), 'b.tif',
    { tfw: read('bathy/Regional_200m_UTM53N.tfw').toString(), prj: read('bathy/Regional_200m_UTM53N.prj').toString() }, msgs);
  assert.ok(r, msgs.map(m => m.text).join(' ')); assert.ok(msgs.some(m => /sign was flipped/.test(m.text)));
  assert.ok(r.data.every(v => Number.isNaN(v) || v <= 0)); assert.match(msgs[0].text, /LZW, tiled/); assert.match(msgs[0].text, /\.tfw/);
});

test('GeoTIFF: an RGB picture is rejected with a reason', async () => {
  const msgs = [], r = await RAW.readTiff(new Uint8Array(read('bathy/FakeSeamount_shaded_relief.tif')), 'c.tif', {}, msgs);
  assert.equal(r, null); assert.match(msgs[0].text, /picture of the seafloor/);
});

test('Mosaic: finest grid wins, extent covers both', async () => {
  const { report, files } = await convert();
  const asc = files.get('bathymetry.asc'); assert.ok(asc); const m = report.files.find(f => /50m/.test(f.path)).msgs.find(x => /Mosaic of 2 grids/.test(x.text)); assert.ok(m);
  const g = app.parseASC(asc, []); assert.ok(Math.abs(app.gridAt(g, EX.summit.lon, EX.summit.lat) + 60) < 2);
});

test('Folder walk: media skipped unread, unsupported grids named, every file accounted for', async () => {
  const { report } = await convert();
  const st = n => report.files.find(f => f.path.endsWith(n));
  assert.equal(st('IMG_0001.JPG').state, 'ignored'); assert.equal(st('DIVE01_clip.mp4').state, 'ignored');
  assert.equal(st('Regional_GMT.grd').state, 'rejected'); assert.match(st('Regional_GMT.grd').msgs[0].text, /Export it as GeoTIFF/);
  assert.equal(st('FakeSeamount_shaded_relief.tif').state, 'rejected');
  assert.equal(report.files.length, folderList(FIX).length);
});

test('Profiles: .cnv, RBR, XBT, bottles, duplicates and missing positions', async () => {
  const { report, files, ext } = await convert();
  const ids = app.buildDataset(new Map(files), 'x').ds.casts.map(c => c.id).sort();
  deq(ids, ['CTD001', 'CTD002', 'CTD003', 'RBR001', 'XBT001']);
  deq(ext.dups.map(d => [d.id, d.kept]), [['SSM_CTD001_export', 'CTD001']]);
  assert.equal(report.files.find(f => f.path.endsWith('SSM_CTD001_export.csv')).state, 'duplicate');
  deq(report.needs.positions.map(p => p.id), ['SVP_no_position']);
  assert.equal(ext.bottles.length, 4); assert.ok(ext.bottles.every(b => b.sample_type === 'bottle'));
  deq(ext.bottles.map(b => Math.round(b.depth_m)), [10, 115, 300, 500]);
  assert.ok(!/CTD002\.btl/.test(files.get('profiles.csv') || ''), 'bottles never become a profile line');
  assert.equal(ext.castInfo.RBR001.posFrom, 'metadata file'); assert.equal(ext.castInfo.XBT001.kind, 'XBT .edf');
});

test('Profile CSV position entered in the report is used', async () => {
  const p = 'fake_site/svp/SVP_no_position.csv', r = await RAW.convert(folderList(FIX), { name: 'f', positions: { [p]: { lat: 7.49, lon: 134.99 } } });
  assert.equal(r.report.needs.positions.length, 0); assert.match(r.files.get('stations.csv'), /SVP_no_position,CTD,,7\.49,134\.99/);
});

test('Stations and tracks: Lowerings layer becomes dives, UTM reprojected, KML read', async () => {
  const { files, ext } = await convert();
  const st = app.parseCSV(files.get('stations.csv')).rows; const row = id => st.find(r => r[0] === id);
  assert.equal(row('DIVE01')[1], 'dive'); assert.equal(row('DIVE02')[1], 'dive'); assert.equal(row('WP_EAST')[1], 'waypoint');
  // DIVE01 is at (-1.2 km, +0.2 km) from the summit in the generator
  assert.ok(Math.abs(RAW.km({ lat: +row('DIVE01')[3], lon: +row('DIVE01')[4] }, EX.summit) - Math.hypot(1.2, 0.2)) < 0.01);
  assert.ok(app.parseCSV(files.get('track.csv')).rows.length > 20);
  assert.equal(ext.dives.length, 1); assert.equal(ext.dives[0].pts.length, 1081);
});

test('Sealog: classification, nav matching, depth unknown, no position, taxon from sample id', async () => {
  const { report, ext } = await convert();
  assert.equal(report.classes.SAMPLE.bio, true); assert.equal(report.classes.OBSERVATION.bio, true);
  assert.equal(report.classes.ASNAP.bio, false); assert.equal(report.classes.FREE_FORM.bio, false);
  const b = id => ext.bio.find(x => x.id === id);
  for (const [id, e] of Object.entries(EX.biology)) {
    const r = b(id); assert.ok(r, id); assert.equal(r.taxon, e.taxon, id);
    if (e.depth_m === null) { assert.ok(r.depthUnknown, id); assert.equal(r.depth, null, id); }
    else { assert.ok(Math.abs(r.depth - e.depth_m) < 0.11, `${id} ${r.depth} vs ${e.depth_m}`); assert.equal(r.posFrom, e.source, id); }
  }
  assert.equal(b('fake0006').posFrom, 'vessel nav only'); assert.equal(b('fake0007').posFrom, 'no position');
  deq(ext.unplaced.map(u => [u.id, u.why]), [['fake0006', 'depth unknown'], ['fake0007', 'no position']]);
  const ev = [{ id: 'a', ts: 1000e3, value: 'SAMPLE', vlat: NaN, vlon: NaN, vdep: NaN, slat: NaN, slon: NaN }];
  const dive = [{ name: 'D', pts: [{ t: 1000e3 + 61e3, lat: 1, lon: 2, depth: 30 }] }];
  assert.equal(RAW.placeEvents(ev, dive)[0].posFrom, 'no position', 'nav more than 60 s away is not used');
  dive[0].pts[0].t = 1000e3 + 59e3; assert.equal(RAW.placeEvents(ev, dive)[0].posFrom, 'nav time match');
});

test('Sealog: reassigning an event type changes what counts as biology', async () => {
  const r = await RAW.convert(folderList(FIX), { name: 'f', classes: { FREE_FORM: 'bio', OBSERVATION: 'other' } });
  const ids = r.ext.bio.map(b => b.id); assert.ok(ids.includes('fake0005')); assert.ok(!ids.includes('fake0003'), 'the choice in the report wins over the taxon option'); assert.ok(!ids.includes('fake0006'));
});

test('Sealog CSV with unknown columns asks for a mapping, then reads', () => {
  const t = 'evt,when,what\nx1,2026-05-01T03:00:00Z,SAMPLE\n', msgs = [];
  const r = RAW.readSealogCsv(t.replace('evt', 'event_thing'), 's.csv', msgs); assert.ok(r.needsMapping); deq(r.needsMapping.missing.sort(), ['id', 'ts', 'value']);
  const ok = RAW.readSealogCsv(t, 's.csv', [], { id: 'evt', ts: 'when', value: 'what' }); assert.equal(ok.events[0].value, 'SAMPLE');
  assert.equal(RAW.taxonOf({ sample: 'DIVE01_0002_Stylaster' }), 'Stylaster');
});

test('Converted folder opens in core.js unchanged; biology keeps presence and source ids', async () => {
  const { files } = await convert(); const { ds, report } = app.buildDataset(new Map(files), 'fake_site');
  assert.ok(ds, JSON.stringify(report.items.filter(i => i.msgs.some(m => m.level === 'error'))));
  assert.equal(report.nErr, 0); assert.equal(ds.slots.seafloor.status, 'synthetic');
  deq(ds.samples.map(s => s.id).sort(), ['fake0002', 'fake0003', 'fake0004', 'occ-1', 'occ-2', 'occ-3']);
  assert.ok(ds.samples.every(s => s.valueType === 'presence'));
});
