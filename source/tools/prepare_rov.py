"""Prepare the ROV model for inlining: source/assets/ROV_original.glb -> source/assets/rov.glb.

Downscales every embedded texture to at most 1024 px and re-encodes it as JPEG (quality
chosen so the file stays under 4 MB), keeps geometry, materials and node names as they
are, and reports the result. The emissive "RovLightEmission" material is kept; the app
turns it into the two lamp spotlights at load time.

Both files are git-ignored until their licence for a public repository is confirmed.
Run:  py source/tools/prepare_rov.py   (needs Pillow)
"""
import io, json, os, struct, sys
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'assets', 'ROV_original.glb')
DST = os.path.join(HERE, '..', 'assets', 'rov.glb')
MAX_PX, TARGET = 1024, 4 * 1024 * 1024


def read_glb(path):
    b = open(path, 'rb').read()
    magic, version, length = struct.unpack('<4sII', b[:12])
    if magic != b'glTF' or version != 2: sys.exit('not a glTF 2.0 binary')
    jl, jt = struct.unpack('<I4s', b[12:20]); js = json.loads(b[20:20 + jl])
    o = 20 + jl; bl, bt = struct.unpack('<I4s', b[o:o + 8]); bin_ = b[o + 8:o + 8 + bl]
    return js, bin_


def write_glb(path, js, bin_):
    jb = json.dumps(js, separators=(',', ':')).encode(); jb += b' ' * ((4 - len(jb) % 4) % 4)
    bin_ += b'\0' * ((4 - len(bin_) % 4) % 4)
    total = 12 + 8 + len(jb) + 8 + len(bin_)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, total)); f.write(struct.pack('<I4s', len(jb), b'JSON')); f.write(jb)
        f.write(struct.pack('<I4s', len(bin_), b'BIN\0')); f.write(bin_)
    return total


def build(js, bin_, quality):
    js = json.loads(json.dumps(js)); views = js['bufferViews']
    image_views = {img['bufferView'] for img in js.get('images', []) if 'bufferView' in img}
    new_bin, remap = bytearray(), {}
    def put(data):
        while len(new_bin) % 4: new_bin.append(0)
        off = len(new_bin); new_bin.extend(data); return off
    for i, v in enumerate(views):                       # geometry views first, unchanged
        if i in image_views: continue
        data = bin_[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
        remap[i] = {**v, 'byteOffset': put(data)}
    report = []
    for img in js.get('images', []):
        v = views[img['bufferView']]; data = bin_[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
        im = Image.open(io.BytesIO(data)); w0, h0 = im.size; im = im.convert('RGB')
        s = min(1.0, MAX_PX / max(im.size)); im = im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.LANCZOS)
        buf = io.BytesIO(); im.save(buf, 'JPEG', quality=quality, optimize=True); enc = buf.getvalue()
        remap[img['bufferView']] = {'buffer': 0, 'byteLength': len(enc), 'byteOffset': put(enc)}
        img['mimeType'] = 'image/jpeg'; report.append((img.get('name', '?'), f'{w0}x{h0}', f'{im.size[0]}x{im.size[1]}', len(data), len(enc)))
    js['bufferViews'] = [remap[i] for i in range(len(views))]
    js['buffers'] = [{'byteLength': len(new_bin)}]
    js.setdefault('asset', {})['extras'] = {'prepared_by': 'source/tools/prepare_rov.py', 'textures': f'<= {MAX_PX} px JPEG q{quality}'}
    return js, bytes(new_bin), report


def main():
    if not os.path.exists(SRC): sys.exit(f'missing {SRC}')
    js, bin_ = read_glb(SRC)
    for q in (88, 82, 75, 68, 60):
        out, ob, report = build(js, bin_, q)
        size = write_glb(DST, out, ob)
        if size <= TARGET: break
    for name, a, b, n0, n1 in report: print(f'  {name}: {a} -> {b}, {n0 / 1e6:.2f} MB -> {n1 / 1e6:.2f} MB')
    print(f'{os.path.relpath(DST)}: {size / 1e6:.2f} MB (from {os.path.getsize(SRC) / 1e6:.2f} MB), JPEG q{q}, {"under" if size <= TARGET else "OVER"} the 4 MB target')


if __name__ == '__main__':
    main()
