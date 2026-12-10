// SELARAS v2 browser checks: raw folder -> Overview -> Dive, against the synthetic site's known answers.
//
//   node source/tests/browser/dive.e2e.mjs [out-dir]
//
// Needs playwright-core (npm i -D playwright-core@1.48.2, or PLAYWRIGHT_CORE=<path to its index.mjs>) and Chrome
// (CHROME=<path>, default the usual Windows install). Environment:
//   FIX         the fake_site folder (default source/tests/fixtures/fake_site; on Windows copy it to a short path
//               first if Chrome cannot read files under a deep path)
//   SOUTH_JAVA  optional: a locked-format dataset folder or .zip kept outside the repo; checked to still load
//   ROV_GLB     optional: a .glb kept outside the repo; checked to load through "ROV model…" and to be forgotten
// Exits 1 if any check fails. Screenshots go to out-dir (default ./e2e-out, which is git-ignored).
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../../..');
const OUT = path.resolve(process.argv[2] || 'e2e-out'); fs.mkdirSync(OUT, { recursive: true });
const FIX = process.env.FIX || path.join(REPO, 'source/tests/fixtures/fake_site');
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE).href : 'playwright-core');
const expected = JSON.parse(fs.readFileSync(path.join(FIX, 'expected.json'), 'utf8'));

const results = []; const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const near = (a, b, tol) => Number.isFinite(a) && Math.abs(a - b) <= tol;

const browser = await chromium.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const requests = []; ctx.on('request', r => requests.push(r.url()));
const pg = await ctx.newPage(); const errors = []; pg.on('pageerror', e => errors.push(e.message));
await pg.goto(pathToFileURL(path.join(REPO, 'index.html')).href);
const wait = ms => pg.waitForTimeout(ms);

// 1. empty start, then drop the folder and open it
check('starts empty with a drop zone and an example', await pg.evaluate(() => !S.ds && !document.querySelector('#start').hidden && !!document.querySelector('#btn-example')));
check('Dive and Analysis stay hidden until a location is open', await pg.evaluate(() => document.querySelector('#btn-dive').hidden && document.querySelector('#btn-analysis').hidden));
await pg.setInputFiles('#start-folder', FIX); await pg.waitForSelector('.rr-files', { timeout: 60000 });
check('load report lists the files', await pg.evaluate(() => document.querySelectorAll('.rr-files [data-path]').length > 10));
await pg.click('#btn-open'); await pg.waitForFunction(() => S.ds, null, { timeout: 30000 }); await wait(500);
check('raw folder opens in Overview', await pg.evaluate(() => S.ds.casts.length >= 5 && S.view === 'overview'));
check('Overview shows the contact line', await pg.evaluate(() => !!(S.boundLines && S.boundLines.length)));

// 2. analysis against the known answers
const an = await pg.evaluate(() => { const a = analysisFor(S.ds), c = a.casts.find(k => k.id === 'CTD003'), st = a.stats.find(s => s.region === 'whole area'); return { tc: c.tc, up: c.tcUp, lo: c.tcLo, d20: c.d20, ox: c.ox, o2min: c.o2min, r: st && st.rMeanKm }; });
check('thermocline and band at CTD003', near(an.tc, expected.thermocline_m, 1) && near(an.up, expected.thermocline_upper_m, 1) && near(an.lo, expected.thermocline_lower_m, 1), `${an.tc} (${an.up}–${an.lo})`);
check('D20, oxycline, O2 minimum', near(an.d20, expected.D20_m, 0.5) && near(an.ox, expected.oxycline_m, 2) && near(an.o2min, expected.o2_min_m, 5), `${an.d20}, ${an.ox}, ${an.o2min}`);
check('contact radius', near(an.r * 1000, expected.contact.radius_m, 25), `${(an.r * 1000).toFixed(0)} m vs ${expected.contact.radius_m}`);

// 3. Dive: select a station first so we can see it survive the round trip
await pg.click('#st-table tbody tr:nth-child(2)'); await wait(200);   // the first cast is selected on open; add a second
const selBefore = await pg.evaluate(() => S.sel.filter(Boolean));
check('a station is selected before Dive', selBefore.length > 0, selBefore.join(','));
await pg.click('#btn-dive'); await pg.waitForFunction(() => DIVE.ready && DIVE.on, null, { timeout: 60000 });
if (await pg.evaluate(() => DIVE.help)) await pg.keyboard.press('h');
check('Dive starts at the surface over the site centre', await pg.evaluate(() => DIVE.rov.d === 0 && Math.abs(DIVE.rov.e) < 1 && Math.abs(DIVE.rov.n) < 1));
check('the public page has no ROV model in it and uses the drawn ROV', await pg.evaluate(() => document.getElementById('rov-glb').textContent.trim().length < 1000 && DIVE.three.rovKind === 'procedural'));
if (process.env.ROV_GLB) {   // a model kept outside the repo: picked, used, remembered, then forgotten
  await pg.click('#hud-rov'); await pg.setInputFiles('#hud-rov-file', process.env.ROV_GLB);
  const ok = await pg.waitForFunction(() => DIVE.three.rovKind.startsWith('local: '), null, { timeout: 60000 }).then(() => true, () => false);
  await wait(300); const stored = await pg.evaluate(async () => !!(await DIVE.rovStore.get()));
  await pg.click('#hud-rov-reset'); await wait(300);
  check('a local ROV model is read in the browser, remembered, and can be forgotten', ok && stored && await pg.evaluate(async () => DIVE.three.rovKind === 'procedural' && !(await DIVE.rovStore.get())));
  await pg.click('#hud-rov-close');
}
await wait(800); await pg.screenshot({ path: path.join(OUT, 'dive-surface.png') });
const sites = await pg.evaluate(() => SITES.list.map(s => s.kind));
check('site list has dives, casts and biology', sites.includes('dive') && sites.filter(k => k === 'cast').length >= 5 && sites.includes('bio'), sites.join(','));

// HUD at a cast equals the cast
const hud = await pg.evaluate(async () => { const s = S.ds.casts.find(c => c.id === 'CTD003'); Object.assign(DIVE.rov, { e: s.x * 1000, n: s.y * 1000, d: 100, ve: 0, vn: 0, vd: 0 }); await new Promise(r => setTimeout(r, 500));
  const out = {}; for (const v of ['temperature_c', 'salinity_psu', 'oxygen_umol_kg']) { const m = ANALYSIS.measured(s.prof, v); out[v] = { want: interpAt(m.d, m.x, DIVE.rov.d), got: HUD.lastWater[v].v, src: HUD.lastWater[v].src }; } return out; });
check('HUD at CTD003, 100 m equals the cast', Object.values(hud).every(o => near(o.got, o.want, 1e-6) && /^measured, CTD003/.test(o.src)), Object.values(hud).map(o => o.got.toFixed(2)).join(', '));
await pg.screenshot({ path: path.join(OUT, 'dive-100m.png') });
const deep = await pg.evaluate(async () => { const s = S.ds.casts.find(c => c.id === 'CTD003'); Object.assign(DIVE.rov, { e: s.x * 1000, n: s.y * 1000, d: 1200 }); await new Promise(r => setTimeout(r, 500)); return { d: DIVE.rov.d, floor: DIVE.rov.floor, to: s.metrics.measuredTo, text: document.querySelector('#hud-water').innerText }; });
check('"no data" below the measured depth', deep.d > deep.to && /no data/.test(deep.text) && /below measured depth/.test(deep.text), `ROV ${deep.d.toFixed(0)} m, CTD003 measured to ${deep.to} m`);
await pg.evaluate(async () => { const s = S.ds.casts.find(c => c.id === 'XBT001'); Object.assign(DIVE.rov, { e: s.x * 1000, n: s.y * 1000, d: 1000 }); await new Promise(r => setTimeout(r, 900)); });
await pg.screenshot({ path: path.join(OUT, 'dive-1000m.png') });

// autopilot to a site
await pg.evaluate(() => { DIVE.rov.e = 0; DIVE.rov.n = 0; DIVE.rov.d = 20; SITES.i = SITES.list.findIndex(s => s.id === 'CTD003'); });
const t0 = Date.now(); await pg.keyboard.press('g');
await pg.waitForFunction(() => !DIVE.auto, null, { timeout: 120000 }).catch(() => {});
const arr = await pg.evaluate(() => { const s = SITES.list[SITES.i], r = DIVE.rov; return { id: SITES.arrived && SITES.arrived.id, dh: Math.hypot(s.x * 1000 - r.e, s.y * 1000 - r.n), dd: Math.abs(s.d - r.d), card: !document.querySelector('#dive-card').hidden }; });
check('autopilot reaches CTD003 and its card opens', arr.id === 'CTD003' && arr.dh < 15 && arr.dd < 4 && arr.card, `${((Date.now() - t0) / 1000).toFixed(1)} s, ${arr.dh.toFixed(1)} m off`);
await pg.keyboard.press('Enter'); await wait(300); await pg.screenshot({ path: path.join(OUT, 'dive-near-site.png') });
await pg.keyboard.press('Escape'); await wait(200);
check('Esc closes the card first and stays in Dive', await pg.evaluate(() => !SITES.open && S.view === 'dive'));

// frame rate while flying at 1366x768
await pg.evaluate(() => { DIVE.ft.length = 0; }); await pg.keyboard.down('w'); await wait(3000); await pg.keyboard.up('w');
const fps = await pg.evaluate(() => DIVE.fps());
check('frame rate at 1366x768 stays >= 30 fps', fps.fps >= 30, `${fps.fps.toFixed(0)} fps mean, worst frame ${fps.worstMs.toFixed(1)} ms`);
check('arrow keys never scroll the page', await pg.evaluate(() => scrollY === 0 && document.scrollingElement.scrollTop === 0));

// the map: click a point to move the ROV there at the same depth; land is refused; the speed slider sets the max speed
{ await pg.evaluate(() => { DIVE.auto = null; const s = SITES.list.find(s => s.kind === 'cast'); DIVE.teleport(s.x * 1000 + 200, s.y * 1000); DIVE.rov.d = 50; SITES.zoom = 4; DIVE.drawMap(true); });
  const t = await pg.evaluate(() => { const cv = document.querySelector('#minimap'), v = DIVE.mapView(cv.clientWidth, cv.clientHeight), B = DIVE.bounds(DIVE.ds);
    let deep = null, land = null; for (let i = 0; i < 20000 && !(deep && land); i++) { const e = B.e0 + Math.random() * (B.e1 - B.e0), n = B.n0 + Math.random() * (B.n1 - B.n0), f = DIVE.floorAt(e, n);
      if (!deep && f > 80) deep = {x: v.X(e), y: v.Y(n), e, n}; if (!land && f <= 0) land = {x: v.X(e), y: v.Y(n)}; } return {deep, land}; });
  const box = await pg.locator('#minimap').boundingBox();
  await pg.mouse.click(box.x + t.deep.x, box.y + t.deep.y); await pg.waitForTimeout(200);
  const a = await pg.evaluate(() => ({e: DIVE.rov.e, n: DIVE.rov.n, d: DIVE.rov.d}));
  check('map click moves the ROV across, not up or down', Math.hypot(a.e - t.deep.e, a.n - t.deep.n) < 600 && Math.abs(a.d - 50) < 0.5, `${Math.round(Math.hypot(a.e - t.deep.e, a.n - t.deep.n))} m from the click, depth ${a.d.toFixed(1)} m`);
  if (t.land) { await pg.mouse.click(box.x + t.land.x, box.y + t.land.y); await pg.waitForTimeout(200); const b2 = await pg.evaluate(() => DIVE.rov.e);
    check('map click on land is refused', b2 === a.e && /land/i.test(await pg.textContent('#hud-note'))); }
  await pg.locator('#hud-speed').fill('500'); const v1 = await pg.evaluate(() => DIVE.vset); await pg.focus('#dive'); await pg.keyboard.down('w'); await pg.waitForTimeout(5000); await pg.keyboard.up('w');
  const sp = await pg.evaluate(() => Math.hypot(DIVE.rov.ve, DIVE.rov.vn));
  check('speed slider sets the max speed', v1 === 20 && sp > 16 && sp <= 20.5, `slider ${v1} m/s, reached ${sp.toFixed(1)} m/s`);
  await pg.evaluate(() => { DIVE.setSpeed(1); SITES.zoom = 2; }); }

// back to Overview: end-of-dive table matches the analysis, selection kept
await pg.keyboard.press('o'); await wait(500);
const end = await pg.evaluate(() => { const a = analysisFor(S.ds); return { open: document.querySelector('#dlg-dive-end').open, rows: SITES.rows().map(r => { const s = SITES.list.find(x => x.id === r.site), b = ANALYSIS.at(a, s.x, s.y); const v = SITES.visits.get(s), w = DIVE.waterAt(s.x * 1000, s.y * 1000, v.depth); return { site: r.site, ok: (b ? Math.abs(b.up - r.band_top_m) < 0.06 && Math.abs(b.lo - r.band_base_m) < 0.06 : r.band_top_m === null) && (v.km > 0.01 || (Number.isNaN(w.temperature_c.v) ? r.temperature_c === null : Math.abs(w.temperature_c.v - r.temperature_c) < 0.006)) }; }), sel: S.sel.filter(Boolean), view: S.view }; });
check('end-of-dive table opens and matches the analysis', end.open && end.rows.length && end.rows.every(r => r.ok), end.rows.map(r => r.site).join(', '));
check('O returns to Overview with the selection kept', end.view === 'overview' && JSON.stringify(end.sel) === JSON.stringify(selBefore), end.sel.join(','));
await pg.screenshot({ path: path.join(OUT, 'dive-end.png') });
await pg.keyboard.press('Escape');

// optional: a locked-format dataset from outside the repo
if (process.env.SOUTH_JAVA) {
  const p = process.env.SOUTH_JAVA, isZip = /\.zip$/i.test(p);
  await pg.click('#btn-load'); await pg.waitForSelector('#dlg-load[open]');
  if (isZip) await pg.setInputFiles('#pick-files', p); else await pg.setInputFiles('#pick-folder', p);
  await pg.waitForFunction(() => document.querySelector('#btn-open') && !document.querySelector('#btn-open').disabled, null, { timeout: 120000 }).catch(() => {});
  await pg.click('#btn-open').catch(() => {}); await wait(1500);
  const sj = await pg.evaluate(() => S.ds && { name: S.ds.name, casts: S.ds.casts.length, raw: !!S.ds.ext });
  check('South Java (locked format) still loads', sj && sj.casts > 0 && !sj.raw, sj && `${sj.name}, ${sj.casts} casts`);
}

// a phone: Dive fills the screen below the header and the touch controls show
{ const ph = await ctx.browser().newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true }); ph.on('request', r => requests.push(r.url()));
  const p2 = await ph.newPage(); p2.on('pageerror', e => errors.push(e.message)); await p2.goto(pathToFileURL(path.join(REPO, 'index.html')).href);
  await p2.tap('#btn-example'); await p2.waitForFunction(() => S.ds); await p2.tap('#btn-dive'); await p2.waitForFunction(() => DIVE.ready && DIVE.on, null, { timeout: 60000 }); await p2.waitForTimeout(600);
  const g = await p2.evaluate(() => ({ h: document.querySelector('#dive-gl').getBoundingClientRect().height, touch: getComputedStyle(document.querySelector('#hud-touch')).display, scroll: document.documentElement.scrollWidth - innerWidth }));
  check('Dive works on a 375 px phone', g.h > 400 && g.touch === 'grid' && g.scroll === 0, `canvas ${Math.round(g.h)} px tall`);
  await p2.screenshot({ path: path.join(OUT, 'dive-phone.png') }); await ph.close(); }

// no network apart from Google Fonts
const remote = requests.filter(u => !/^(file|data|blob):/.test(u) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(u));
check('no network requests apart from Google Fonts', !remote.length, remote.slice(0, 3).join(' '));
check('no page errors', !errors.length, errors.slice(0, 2).join(' | '));

await browser.close();
const failed = results.filter(r => !r.ok).length; console.log(`\n${results.length} checks, ${failed} failed. Screenshots in ${OUT}`);
process.exit(failed ? 1 : 0);
