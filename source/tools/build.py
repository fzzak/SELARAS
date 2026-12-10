"""Assemble the app into one self-contained index.html.

  python3 tools/build.py                          -> dist/index.html; the example folder(s) in datasets/ are
                                                    embedded for the "Open example" button
  python3 tools/build.py --site OUT --only a,b    -> OUT/index.html for a normal website, embedding only the named
                                                    example folders and turning the example-folder download on
  --with-rov                                      -> also inline source/assets/rov.glb (made by prepare_rov.py).
                                                    Off by default: the public build uses the procedural ROV.

The app ships empty: embedded folders are examples the user opens on request, never a built-in location.
Never build restricted survey data into a site that other people can open: leave it out with --only and load
it in the app from your own computer instead.

Third-party code (source/vendor, see its README) is inlined; nothing is fetched at runtime.
"""
import argparse, base64, json, os, re
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rd = lambda p: open(os.path.join(root, p), encoding='utf-8').read()
ap = argparse.ArgumentParser(); ap.add_argument('--site'); ap.add_argument('--only'); ap.add_argument('--with-rov', action='store_true')
args = ap.parse_args()
names = sorted(d for d in os.listdir(os.path.join(root, 'datasets')) if os.path.isdir(os.path.join(root, 'datasets', d)))
names.sort(key=lambda n: n == 'null_island_test')           # the synthetic test set goes last when real data is present
if args.only: names = [n for n in names if n in args.only.split(',')]
assert names, 'no example folders to embed'
examples = {}
for name in names:
    d = os.path.join(root, 'datasets', name)
    examples[name] = {f: open(os.path.join(d, f), encoding='utf-8').read() for f in sorted(os.listdir(d))}
data = json.dumps(examples, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/').replace('<!--', '<\\!--')


def es_exports_to_object(src):
    """Turn the final `export{a as B,...}` of an ES module into `return {B: a, ...}`."""
    m = list(re.finditer(r'export\s*\{([^}]*)\}\s*;?\s*$', src))
    assert m, 'no export list found'
    pairs = []
    for part in m[-1].group(1).split(','):
        part = part.strip()
        if not part: continue
        a, _, b = part.partition(' as ')
        pairs.append(f'{(b or a).strip()}:{a.strip()}')
    return src[:m[-1].start()] + 'return {' + ','.join(pairs) + '};'


def es_module_body(src):
    """Strip `import {..} from '...'` and `export` keywords from a small ES module (GLTFLoader, utils)."""
    names = []
    def imp(mm):
        if mm.group(2) == 'three':
            names.extend(n.strip().replace(' as ', ':') for n in mm.group(1).split(',') if n.strip())
        return ''
    src = re.sub(r'import\s*\{([^}]*)\}\s*from\s*[\'"]([^\'"]+)[\'"]\s*;', imp, src)
    src = re.sub(r'^export\s*\{[^}]*\}\s*;?\s*$', '', src, flags=re.M)
    src = re.sub(r'^export\s+(?=(class|function|const|let|async))', '', src, flags=re.M)
    return names, src


def vendor_bundle():
    three = rd('vendor/three.module.min.js')
    assert 'import' not in three[:2000] and 'import.meta' not in three, 'three.module.min.js is expected to be self-contained'
    out = ['const THREE = (function () {\n' + es_exports_to_object(three) + '\n})();']
    names = set(); body = []
    for f in ['vendor/BufferGeometryUtils.js', 'vendor/GLTFLoader.js']:
        n, b = es_module_body(rd(f)); names.update(n); body.append(b)
    out.append('const THREE_EXTRA = (function () {\nconst {' + ', '.join(sorted(names)) + '} = THREE;\n' + '\n'.join(body) + '\nreturn {GLTFLoader};\n})();')
    return '\n'.join(out)


SRC = ['core.js', 'gl.js', 'readers/util.js', 'readers/tiff.js', 'readers/profiles.js', 'readers/shapes.js', 'readers/sealog.js',
       'readers/index.js', 'analysis.js', 'scene.js', 'panels.js', 'dive.js', 'hud.js', 'sites.js']
js = '\n'.join(rd('src/' + f) for f in SRC if os.path.exists(os.path.join(root, 'src', f)))
vendor = vendor_bundle()
for part in (js, vendor): assert '</script' not in part
rov = ''
if args.with_rov:
    p = os.path.join(root, 'assets', 'rov.glb')
    assert os.path.exists(p), 'source/assets/rov.glb is missing: run tools/prepare_rov.py first'
    rov = base64.b64encode(open(p, 'rb').read()).decode()
html = (rd('src/index.template.html').replace('/*CSS*/', rd('src/style.css')).replace('/*DATA*/', data)
        .replace('/*SITE*/false', 'true' if args.site else 'false').replace('/*VENDOR*/', vendor).replace('/*JS*/', js)
        .replace('/*ROV*/', rov)
        .replace('/*LOCKUP*/', rd('brand/dimidiatus_lockup.b64').strip()).replace('/*FAVICON*/', rd('brand/fish_icon.b64').strip()))
out = args.site or os.path.join(root, 'dist'); os.makedirs(out, exist_ok=True)
open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(html)
print(os.path.join(out, 'index.html'), round(len(html.encode()) / 1024), 'KB | examples:', ', '.join(names),
      '| ROV:', 'asset' if rov else 'procedural')
