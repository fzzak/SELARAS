// Load the app's classic scripts (core.js, readers, analysis) into one VM context for Node tests.
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIX = path.join(ROOT, 'tests', 'fixtures', 'fake_site');
export function loadApp(files = ['core.js', 'readers/util.js', 'readers/tiff.js', 'readers/profiles.js', 'readers/shapes.js', 'readers/sealog.js', 'readers/index.js', 'analysis.js']) {
  const ctx = vm.createContext({ console, TextDecoder, TextEncoder, DecompressionStream, Response, Blob, File, setTimeout, structuredClone });   // the context's own Math, JSON, Date: outer-realm builtins go through slow interceptors
  for (const f of files) { const p = path.join(ROOT, 'src', f); if (fs.existsSync(p)) vm.runInContext(fs.readFileSync(p, 'utf8') + `\n;globalThis.__names = (globalThis.__names||[]);`, ctx, { filename: f }); }
  vm.runInContext('globalThis.RAW = typeof RAW !== "undefined" ? RAW : undefined; globalThis.buildDataset = buildDataset; globalThis.ANALYSIS = typeof ANALYSIS !== "undefined" ? ANALYSIS : undefined;', ctx);
  return ctx;
}
// Every file under a folder as {path, file} (like a dropped folder), path relative to the folder's parent
export function folderList(dir) {
  const out = [], base = path.dirname(dir);
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push({ path: path.relative(base, p).split(path.sep).join('/'), file: new File([fs.readFileSync(p)], e.name) }); } };
  walk(dir); return out;
}
