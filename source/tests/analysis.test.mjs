// Analysis tests against expected.json (computed independently by make_fixtures.py). Run: node --test source/tests/
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { loadApp, FIX, folderList } from './load.mjs';

const app = loadApp(), A = app.ANALYSIS, EX = JSON.parse(fs.readFileSync(path.join(FIX, 'expected.json'), 'utf8'));
const near = (a, b, tol, what) => assert.ok(a !== null && Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (±${tol})`);
let cache; const site = async () => { if (cache) return cache;
  const conv = await app.RAW.convert(folderList(FIX), { name: 'f' }); const { ds } = app.buildDataset(conv.files, 'f'); app.RAW.attach(ds, conv.ext);
  return (cache = { ds, res: A.run(ds) }); };
// a one-cast profile from a function, for edge cases
const prof = (f, zmax, step = 1, extra = {}) => { const d = []; for (let z = 0; z <= zmax; z += step) d.push(z);
  return { id: 'X', type: 'CTD', lat: 0, lon: 0, x: 0, y: 0, floor: zmax + 10, metrics: { measuredTo: zmax, ...extra }, prof: { depth: Float32Array.from(d), flag: new Uint8Array(d.length), vars: { temperature_c: Float32Array.from(d, f) } } }; };
const T = z => 4 + 4 * Math.exp(-z / 800) + 10 * (1 - Math.tanh((z - 115) / (15 / Math.acosh(2))));

test('per cast: thermocline, band, D20, oxycline and O2 minimum match the known answers', async () => {
  const { res } = await site();
  for (const c of res.casts) {
    near(c.tc, EX.thermocline_m, 1, c.id + ' thermocline'); near(c.tcUp, EX.thermocline_upper_m, 1, c.id + ' top'); near(c.tcLo, EX.thermocline_lower_m, 1, c.id + ' base');
    near(c.d20, EX.D20_m, 0.5, c.id + ' D20');
    if (c.id === 'XBT001') { assert.equal(c.ox, null); assert.equal(c.o2min, null, 'no oxygen, no oxygen metrics'); continue; }
    near(c.ox, EX.oxycline_m, 1, c.id + ' oxycline'); near(c.o2min, EX.o2_min_m, 3, c.id + ' O2 min');
  }
});

test('a metric is null when the cast does not reach it (never extrapolated)', () => {
  const short = A.cast(prof(T, 100)); assert.equal(short.tc, null, 'cast stops above the thermocline'); assert.equal(short.d20, null, 'never crosses 20 °C');
  const mid = A.cast(prof(T, 122)); assert.equal(mid.tcLo, null, 'cast stops inside the band: no base');
  const cold = A.cast(prof(z => 15 - z / 100, 500)); assert.equal(cold.d20, null, 'starts below 20 °C');
  const full = A.cast(prof(T, 400)); near(full.tc, 115, 1, 'full cast'); near(full.tcUp, 100, 1, 'top'); near(full.tcLo, 130, 1, 'base');
  // extended rows are ignored: pad a 100 m cast with "extended" rows to 400 m
  const p = prof(T, 400); for (let i = 0; i < p.prof.depth.length; i++) if (p.prof.depth[i] > 100) p.prof.flag[i] = 1; assert.equal(A.cast(p).tc, null);
});

test('smoothing and band edge are parameters', () => {
  const wide = A.cast(prof(T, 400), { ...A.DEFAULTS, bandFrac: 0.1 }); assert.ok(wide.tcUp < 100 && wide.tcLo > 130, `${wide.tcUp}-${wide.tcLo}`);
  const narrow = A.cast(prof(T, 400), { ...A.DEFAULTS, bandFrac: 0.6 }); assert.ok(narrow.tcUp > 100 && narrow.tcLo < 130);
});

test('contact line: the thermocline meets the seamount on a circle of the known radius', async () => {
  const { res } = await site(); const w = res.stats.find(s => s.boundary === 'Thermocline' && s.region === 'whole area');
  near(w.zMean, EX.contact.depth_m, 0.5, 'contact depth'); near(w.rMeanKm * 1000, EX.contact.radius_m, 30, 'contact radius m');
  near(w.lengthKm, 2 * Math.PI * EX.contact.radius_m / 1000, 0.3, 'contact length km');
  // band area = annulus between the top and base contact radii
  const [r1, r2] = EX.contact.band_radius_m; near(w.bandAreaKm2, Math.PI * (r2 * r2 - r1 * r1) / 1e6, 0.12, 'band area km²');
  for (const r of ['north', 'east', 'south', 'west']) assert.ok(res.stats.some(s => s.boundary === 'Thermocline' && s.region === r), r);
});

test('surfaces: identical casts give the same depth everywhere in range, ± grows with distance, empty out of range', async () => {
  const { res, ds } = await site();
  const b0 = A.at(res, ds.byId.get('CTD001').x, ds.byId.get('CTD001').y); near(b0.z, 115, 0.01, 'at a cast'); near(b0.pm, 0.25, 0.3, '± at a cast is half the spread');
  const far = A.at(res, ds.byId.get('CTD001').x + 20, ds.byId.get('CTD001').y); near(far.pm, 0.25 + far.nearKm, 0.3, "± 20 km away is half the spread plus 1 m per km to the nearest cast"); assert.ok(far.nearKm > 10);
  const out = A.run(ds, { radiusKm: 1 }); assert.equal(out.lines.tc.length, 0, 'no cast within 1 km of the summit: no contact line');
  assert.ok(out.surf.tc.n < res.surf.tc.n);
});

test('biology above / inside / below the band, with distance to the band edge', async () => {
  const { res } = await site();
  for (const [id, e] of Object.entries(EX.biology)) {
    const r = res.bio.find(b => b.id === id); assert.ok(r, id);
    assert.equal(r.pos, e.position, id);
    if (e.distance_m !== undefined) near(r.dist, e.distance_m, 1, id + ' distance');
  }
  const t = res.taxa.find(x => x.taxon === 'Centropyge'); assert.equal(t.inside, 1);
});

test('per station: dives sit next to the contact line; every table copies as CSV', async () => {
  const { res } = await site(); const d1 = res.stations.find(s => s.id === 'DIVE01');
  assert.ok(d1.nearestContactKm < 1 && d1.contactLenKm > 0);
  for (const t of A.tables(res)) { const csv = A.csv(t); assert.equal(csv.split('\n')[0].split(',').length, t.cols.length, t.id); assert.equal(csv.trim().split('\n').length, t.rows.length + 1, t.id); }
});
