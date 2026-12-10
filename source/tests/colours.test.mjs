// Colour checks on the tokens in style.css: text contrast on the HUD backing, and the above / inside / below
// colours kept apart for the three common colour-vision deficiencies (Machado et al. 2009, severity 1.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './load.mjs';

const css = fs.readFileSync(path.join(ROOT, 'src/style.css'), 'utf8');
const tok = name => { const m = css.match(new RegExp(`--${name}:\\s*([^;]+);`)); assert.ok(m, `token --${name}`); return m[1].trim(); };
const rgb = v => { const h = v.match(/^#([0-9a-f]{6})$/i); if (h) return [0, 2, 4].map(i => parseInt(h[1].slice(i, i + 2), 16) / 255);
  const r = v.match(/rgba?\(([^)]+)\)/); const p = r[1].split(',').map(Number); return [p[0] / 255, p[1] / 255, p[2] / 255, p[3] ?? 1]; };
const lin = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const over = (fg, bg) => [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
// the brightest things the Dive scene can put behind a panel: the shallowest seafloor stop, the surface plane, the boundary tint
const BEHIND = ['#c2c8c4', '#3d7186', '#f08cc0', '#14303d'].map(rgb);

test('HUD text is at least 4.5:1 on its backing over any scene colour', () => {
  const hud = rgb(tok('hud'));
  for (const name of ['ink', 'ink-2', 'rel-above', 'rel-inside', 'rel-below', 'boundary']) {
    const fg = rgb(tok(name));
    for (const b of BEHIND) { const r = ratio(fg, over(hud, b)); assert.ok(r >= 4.5, `--${name} on --hud over ${b.map(v => Math.round(v * 255))}: ${r.toFixed(2)}:1`); }
  }
});

const M = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
const toLab = c => { const l = c.map(lin), X = (0.4124 * l[0] + 0.3576 * l[1] + 0.1805 * l[2]) / 0.95047, Y = 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2], Z = (0.0193 * l[0] + 0.1192 * l[1] + 0.9505 * l[2]) / 1.08883;
  const f = t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116; return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))]; };
const sim = (c, m) => { const l = c.map(lin), o = m.map(r => r[0] * l[0] + r[1] * l[1] + r[2] * l[2]).map(v => Math.max(0, Math.min(1, v)));
  return o.map(v => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); };
const dE = (a, b) => { const p = toLab(a), q = toLab(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };

test('above / inside / below stay apart for normal, protan, deutan and tritan vision', () => {
  const cols = ['rel-above', 'rel-inside', 'rel-below'].map(n => [n, rgb(tok(n))]);
  for (const [kind, m] of [['normal', null], ...Object.entries(M)]) for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const a = m ? sim(cols[i][1], m) : cols[i][1], b = m ? sim(cols[j][1], m) : cols[j][1], d = dE(a, b);
    assert.ok(d >= 20, `${kind}: ${cols[i][0]} vs ${cols[j][0]} only dE ${d.toFixed(1)}`);
  }
});

test('the boundary colour is reserved: no slot colour comes close to it', () => {
  const b = rgb(tok('boundary'));
  for (const s of ['seafloor', 'physics', 'chemistry', 'currents', 'biology', 'stations']) { const d = dE(b, rgb(tok('slot-' + s))); assert.ok(d >= 25, `--slot-${s} is dE ${d.toFixed(1)} from --boundary`); }
});
