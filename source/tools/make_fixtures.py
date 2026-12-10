"""Generate the synthetic raw-cruise fixtures for the v2 readers and the analysis tests.

  python3 source/tools/make_fixtures.py        -> source/tests/fixtures/fake_site/ + expected.json

Everything here is invented. One consistent fake site ("Fake Seamount", 7.5 N 135.0 E, UTM zone 53N):

* Seafloor: a Gaussian seamount, summit 60 m deep at 7.5 N 135.0 E, base 1500 m, e-folding radius 4 km.
* Water column, identical at every cast so the answers are exact:
    T(z)  = 4 + 4 exp(-z/800) + 10 (1 - tanh((z - 115) / H))      H = 15 / acosh(2)
            -> thermocline (max -dT/dz) at 115 m, 25 % band 100-130 m
    S(z)  = 34.2 + 0.8 exp(-((z - 150) / 60)^2)
    O2(z) = 70 + 70 (1 - tanh((z - 160) / 12)) - 40 exp(-((z - 450) / 120)^2)
            -> oxycline at 160 m, O2 minimum near 450 m
* The 115 m boundary meets the seamount flank on a circle of radius R sqrt(ln(1440/1385)) ~ 789 m.

Formats written (all small): a float32 DEFLATE GeoTIFF in UTM 53N with GeoKeys and nodata; a coarser
int16 LZW tiled TIFF with positive depths and only a .tfw/.prj twin; an 8-bit RGB picture TIFF (must be
rejected); a netCDF .grd stub (recognised, not supported); Sea-Bird .cnv and .btl; an RBR Ruskin text
export pair; an XBT .edf; a Sound Speed Manager style CSV that duplicates CTD001; a CSV without position;
Lowerings point and track polyline shapefiles; a KML; a vehicle nav CSV; Sealog CSV and JSON exports;
a Darwin Core occurrence CSV; a fake photo that must be skipped unread.

The expected answers are written to expected.json by an independent Python implementation.
"""
import json, math, os, struct, zlib, datetime as dt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'fixtures', 'fake_site')
LAT0, LON0 = 7.5, 135.0                 # summit
ZONE = 53
SUMMIT, BASE, RAD = 60.0, 1500.0, 4000.0
ZC, HALF = 115.0, 15.0
H = HALF / math.acosh(2.0)

# ---------------------------------------------------------------- water column
def T(z): return 4 + 4 * math.exp(-z / 800) + 10 * (1 - math.tanh((z - ZC) / H))
def S(z): return 34.2 + 0.8 * math.exp(-((z - 150) / 60) ** 2)
def O2(z): return 70 + 70 * (1 - math.tanh((z - 160) / 12)) - 40 * math.exp(-((z - 450) / 120) ** 2)
def CHL(z): return 0.05 + 0.6 * math.exp(-((z - 90) / 25) ** 2)

# ---------------------------------------------------------------- UTM (Snyder 1987, USGS PP 1395, eq. 8-9 .. 8-10)
A, F = 6378137.0, 1 / 298.257223563
E2 = F * (2 - F); EP2 = E2 / (1 - E2); K0 = 0.9996
def meridian(phi):
    e4, e6 = E2 * E2, E2 ** 3
    return A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * math.sin(2 * phi)
                + (15 * e4 / 256 + 45 * e6 / 1024) * math.sin(4 * phi) - (35 * e6 / 3072) * math.sin(6 * phi))
def ll2utm(lat, lon, zone=ZONE):
    phi, lam0 = math.radians(lat), math.radians((zone - 1) * 6 - 180 + 3)
    N = A / math.sqrt(1 - E2 * math.sin(phi) ** 2); t = math.tan(phi) ** 2; c = EP2 * math.cos(phi) ** 2
    a = math.cos(phi) * (math.radians(lon) - lam0); M = meridian(phi)
    x = K0 * N * (a + (1 - t + c) * a ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * EP2) * a ** 5 / 120) + 500000
    y = K0 * (M + N * math.tan(phi) * (a * a / 2 + (5 - t + 9 * c + 4 * c * c) * a ** 4 / 24 + (61 - 58 * t + t * t + 600 * c - 330 * EP2) * a ** 6 / 720))
    if lat < 0: y += 10000000
    return x, y
def utm2ll(x, y, zone=ZONE, south=False):           # Snyder inverse, used only to lay the grids out
    x -= 500000; y = y - 10000000 if south else y
    M = y / K0; mu = M / (A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256))
    e1 = (1 - math.sqrt(1 - E2)) / (1 + math.sqrt(1 - E2))
    p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * math.sin(4 * mu) + (151 * e1 ** 3 / 96) * math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * math.sin(8 * mu)
    N1 = A / math.sqrt(1 - E2 * math.sin(p1) ** 2); T1 = math.tan(p1) ** 2; C1 = EP2 * math.cos(p1) ** 2; R1 = A * (1 - E2) / (1 - E2 * math.sin(p1) ** 2) ** 1.5; D = x / (N1 * K0)
    lat = p1 - (N1 * math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D ** 6 / 720)
    lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D ** 5 / 120) / math.cos(p1)
    return math.degrees(lat), (zone - 1) * 6 - 180 + 3 + math.degrees(lon)

E0, N0 = ll2utm(LAT0, LON0)              # summit in UTM (easting 500000 exactly: central meridian of zone 53)
def depth_at_en(e, n): r = math.hypot(e - E0, n - N0); return BASE - (BASE - SUMMIT) * math.exp(-(r / RAD) ** 2)
def at_km(dx, dy): return utm2ll(E0 + dx * 1000, N0 + dy * 1000)          # (lat, lon) of a point dx km east, dy km north

# ---------------------------------------------------------------- TIFF writer
def lzw_encode(data):
    """TIFF LZW (MSB first, early change), the variant libtiff writes."""
    out, acc, nb = bytearray(), 0, 0
    def put(code, width):
        nonlocal acc, nb
        acc = (acc << width) | code; nb += width
        while nb >= 8: nb -= 8; out.append((acc >> nb) & 255)
    table = {bytes([i]): i for i in range(256)}; nxt, width = 258, 9
    put(256, width); w = b''
    for byte in data:
        wc = w + bytes([byte])
        if wc in table: w = wc; continue
        put(table[w], width); table[wc] = nxt; nxt += 1
        if nxt >= (1 << width) and width < 12: width += 1
        if nxt >= 4093: put(256, width); table = {bytes([i]): i for i in range(256)}; nxt, width = 258, 9
        w = bytes([byte])
    if w: put(table[w], width)
    nxt += 1
    if nxt >= (1 << width) and width < 12: width += 1
    put(257, width)
    if nb: out.append((acc << (8 - nb)) & 255)
    return bytes(out)

def write_tiff(path, w, h, fmt, values, compression=1, tile=None, extra=None, photometric=1, spp=1):
    """Little-endian baseline TIFF. fmt: struct code per sample ('f','h','B'). extra: list of (tag, type, values)."""
    bps = struct.calcsize(fmt) * 8; sf = 3 if fmt in 'fd' else (2 if fmt in 'hi' else 1)
    def pack(vals): return struct.pack('<%d%s' % (len(vals), fmt), *vals)
    def comp(raw): return zlib.compress(raw) if compression == 8 else lzw_encode(raw) if compression == 5 else raw
    blocks = []
    if tile:
        tw, th = tile
        for ty in range(0, h, th):
            for tx in range(0, w, tw):
                vals = []
                for yy in range(ty, ty + th):
                    for xx in range(tx, tx + tw):
                        vals.extend(values[(yy * w + xx) * spp:(yy * w + xx) * spp + spp] if yy < h and xx < w else [0] * spp)
                blocks.append(comp(pack(vals)))
    else:
        rps = max(1, 8192 // (w * spp * bps // 8))
        for y in range(0, h, rps): blocks.append(comp(pack(values[y * w * spp:min(h, y + rps) * w * spp])))
    tags = [(256, 4, [w]), (257, 4, [h]), (258, 3, [bps] * spp), (259, 3, [compression]), (262, 3, [photometric]), (277, 3, [spp]),
            (284, 3, [1]), (339, 3, [sf] * spp)]
    if tile: tags += [(322, 3, [tile[0]]), (323, 3, [tile[1]]), (324, 4, None), (325, 4, [len(b) for b in blocks])]
    else: tags += [(273, 4, None), (278, 3, [max(1, 8192 // (w * spp * bps // 8))]), (279, 4, [len(b) for b in blocks])]
    tags += extra or []; tags.sort(key=lambda t: t[0])
    tsize = {1: 1, 2: 1, 3: 2, 4: 4, 12: 8}; tcode = {1: 'B', 2: 's', 3: 'H', 4: 'I', 12: 'd'}
    data_start = 8; img = bytearray(); offs = []
    for b in blocks: offs.append(data_start + len(img)); img += b; img += b'\0' * (len(img) % 2)
    ifd_off = data_start + len(img); n = len(tags); after = ifd_off + 2 + 12 * n + 4; ext = bytearray(); entries = bytearray()
    for tag, typ, vals in tags:
        if vals is None: vals = offs
        if typ == 2: raw = vals.encode() + b'\0'; cnt = len(raw)
        else: raw = struct.pack('<%d%s' % (len(vals), tcode[typ]), *vals); cnt = len(vals)
        if len(raw) <= 4: entries += struct.pack('<HHI', tag, typ, cnt) + raw.ljust(4, b'\0')
        else: entries += struct.pack('<HHII', tag, typ, cnt, after + len(ext)); ext += raw; ext += b'\0' * (len(ext) % 2)
    with open(path, 'wb') as f:
        f.write(b'II*\0' + struct.pack('<I', ifd_off)); f.write(img); f.write(struct.pack('<H', n)); f.write(entries); f.write(b'\0\0\0\0'); f.write(ext)

PRJ_53N = ('PROJCS["WGS_1984_UTM_Zone_53N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],'
           'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],'
           'PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",135.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]')

def bathymetry():
    # fine grid: 50 m, 16 km x 16 km around the summit, float32, DEFLATE, GeoKeys + GDAL_NODATA, a nodata block in the SW corner
    res, n = 50.0, 320; ulx, uly = E0 - n * res / 2, N0 + n * res / 2
    vals = []
    for j in range(n):
        for i in range(n):
            e, nn = ulx + (i + 0.5) * res, uly - (j + 0.5) * res
            vals.append(-9999.0 if (i < 20 and j > n - 20) else -depth_at_en(e, nn))
    geokeys = [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32600 + ZONE]
    write_tiff(os.path.join(OUT, 'bathy', 'FakeSeamount_Bathy_50m_WGS84UTM53N.tif'), n, n, 'f', vals, compression=8,
               extra=[(33550, 12, [res, res, 0.0]), (33922, 12, [0.0, 0.0, 0.0, ulx, uly, 0.0]), (34735, 3, geokeys), (42113, 2, '-9999')])
    # coarse regional grid: 200 m, 40 km x 40 km, int16 LZW, 64 x 64 tiles, POSITIVE depths, no GeoKeys -> .tfw + .prj twin
    res2, n2 = 200.0, 200; ulx2, uly2 = E0 - n2 * res2 / 2, N0 + n2 * res2 / 2
    vals2 = [int(round(depth_at_en(ulx2 + (i + 0.5) * res2, uly2 - (j + 0.5) * res2))) for j in range(n2) for i in range(n2)]
    write_tiff(os.path.join(OUT, 'bathy', 'Regional_200m_UTM53N.tif'), n2, n2, 'h', vals2, compression=5, tile=(64, 64))
    open(os.path.join(OUT, 'bathy', 'Regional_200m_UTM53N.tfw'), 'w').write('\n'.join(f'{v:.8f}' for v in [res2, 0, 0, -res2, ulx2 + res2 / 2, uly2 - res2 / 2]) + '\n')
    open(os.path.join(OUT, 'bathy', 'Regional_200m_UTM53N.prj'), 'w').write(PRJ_53N)
    # a picture of the seafloor (8-bit RGB): must be rejected as "not elevations"
    write_tiff(os.path.join(OUT, 'bathy', 'FakeSeamount_shaded_relief.tif'), 16, 16, 'B', [128] * (16 * 16 * 3), photometric=2, spp=3)
    # netCDF .grd stub: recognised, not supported
    open(os.path.join(OUT, 'bathy', 'Regional_GMT.grd'), 'wb').write(b'CDF\x01' + b'\0' * 60)
    return {'fine': {'res_m': res, 'n': n, 'ul': [ulx, uly]}, 'coarse': {'res_m': res2, 'n': n2, 'ul': [ulx2, uly2]}}

# ---------------------------------------------------------------- casts
CASTS = {   # id: (dx km, dy km, kind, start time)
    'CTD001': (-3.0, 0.0, 'cnv', '2026-05-01T00:30:00Z'),
    'CTD002': (3.0, 1.0, 'cnv', '2026-05-01T08:10:00Z'),
    'CTD003': (0.0, -4.0, 'cnv', '2026-05-02T01:00:00Z'),
    'RBR001': (1.5, 3.0, 'rbr', '2026-05-02T05:00:00Z'),
    'XBT001': (-6.0, -5.0, 'edf', '2026-05-02T09:30:00Z'),
}
def cast_bottom(dx, dy): return math.floor(depth_at_en(E0 + dx * 1000, N0 + dy * 1000) - 10)
def dm(v, pos, neg): d = abs(v); return f'{int(d):02d} {(d - int(d)) * 60:.4f} {pos if v >= 0 else neg}'
def iso(s): return dt.datetime.fromisoformat(s.replace('Z', '+00:00'))

def write_cnv(cid, dx, dy, t0):
    lat, lon = at_km(dx, dy); zmax = cast_bottom(dx, dy); t = iso(t0)
    lines = ['* Sea-Bird SBE 9 Data File:', f'* FileName = C:\\fake\\{cid}.hex', f'* NMEA Latitude = {dm(lat, "N", "S")}', f'* NMEA Longitude = {dm(lon, "E", "W")}',
             f'* NMEA UTC (Time) = {t.strftime("%b %d %Y %H:%M:%S")}', f'** Station: {cid}', '* SYNTHETIC: generated by make_fixtures.py, not real data',
             '# nquan = 5', '# nvalues = %d' % zmax, '# name 0 = depSM: Depth [salt water, m]', '# name 1 = t090C: Temperature [ITS-90, deg C]',
             '# name 2 = sal00: Salinity, Practical [PSU]', '# name 3 = sbeox0Mm/Kg: Oxygen, SBE 43 [umol/kg]', '# name 4 = flECO-AFL: Fluorescence, WET Labs ECO-AFL/FL [mg/m^3]',
             '# bad_flag = -9.990e-29', '*END*']
    for z in range(1, zmax + 1): lines.append(f'{z:11.3f} {T(z):10.4f} {S(z):10.4f} {O2(z):10.3f} {CHL(z):10.4f}')
    open(os.path.join(OUT, 'ctd', cid + '.cnv'), 'w').write('\n'.join(lines) + '\n')
    return lat, lon, zmax

def write_btl(cid, dx, dy, t0, depths):
    lat, lon = at_km(dx, dy); t = iso(t0)
    lines = ['* Sea-Bird SBE 9 Data File:', f'* NMEA Latitude = {dm(lat, "N", "S")}', f'* NMEA Longitude = {dm(lon, "E", "W")}', f'* NMEA UTC (Time) = {t.strftime("%b %d %Y %H:%M:%S")}',
             f'** Station: {cid}', '* SYNTHETIC', '*END*',
             '    Bottle        Date      Sal00      T090C    Sbeox0Mm/Kg     DepSM',
             '  Position        Time                                                ']
    for k, z in enumerate(depths, 1):
        lines.append(f'{k:10d} {t.strftime("%b %d %Y")} {S(z):10.4f} {T(z):10.4f} {O2(z):14.3f} {z:9.3f} (avg)')
        lines.append(f'{"":10s} {t.strftime("%H:%M:%S")} {0.001:10.4f} {0.002:10.4f} {0.05:14.3f} {0.01:9.3f} (sdev)')
    open(os.path.join(OUT, 'ctd', cid + '.btl'), 'w').write('\n'.join(lines) + '\n')

def write_rbr(cid, dx, dy, t0):
    lat, lon = at_km(dx, dy); zmax = cast_bottom(dx, dy); t = iso(t0)
    meta = [f'Instrument: RBRconcerto3 (synthetic)', f'Serial: 000000', f'Cast: {cid}', f'Latitude: {lat:.6f}', f'Longitude: {lon:.6f}', f'Start time: {t.strftime("%Y-%m-%d %H:%M:%S")}', 'Note: SYNTHETIC, generated by make_fixtures.py']
    open(os.path.join(OUT, 'rbr', f'{cid}_metadata.txt'), 'w').write('\n'.join(meta) + '\n')
    rows = ['Time,Conductivity,Temperature,Pressure,Sea pressure,Depth,Salinity,Dissolved O2 concentration']
    k = 0
    for i in range(0, zmax * 2 + 1):
        z = i / 2; tt = t + dt.timedelta(seconds=i)
        rows.append(f'{tt.strftime("%Y-%m-%d %H:%M:%S.000")},{50.0:.4f},{T(z):.4f},{10.1325 + z * 1.0058:.4f},{z * 1.0058:.4f},{z:.3f},{S(z):.4f},{O2(z):.3f}')
    open(os.path.join(OUT, 'rbr', f'{cid}_data.txt'), 'w').write('\n'.join(rows) + '\n')

def write_edf(cid, dx, dy, t0):
    lat, lon = at_km(dx, dy); zmax = min(760, cast_bottom(dx, dy)); t = iso(t0)
    hdr = ['// MK21 EXPORT DATA FILE  (EDF)', '// SYNTHETIC: generated by make_fixtures.py', f'Raw Data Filename:  {cid}', 'Units            :  Metric', 'Probe Type       :  Deep Blue',
           'Terminal Depth   :  760 m', f'Date of Launch   :  {t.strftime("%m/%d/%Y")}', f'Time of Launch   :  {t.strftime("%H:%M:%S")}',
           f'Latitude         :  {int(abs(lat))} {(abs(lat) - int(abs(lat))) * 60:.5f}{"N" if lat >= 0 else "S"}',
           f'Longitude        :  {int(abs(lon))} {(abs(lon) - int(abs(lon))) * 60:.5f}{"E" if lon >= 0 else "W"}',
           '// Data Fields', 'Num Data Fields  :  4', 'Field1           :  Time (sec)', 'Field2           :  Resistance (ohms)', 'Field3           :  Depth (m)', 'Field4           :  Temperature (°C)', '// Data']
    rows = [f'{z / 6.472:.1f}\t4000.000\t{z:.4f}\t{T(z):.2f}' for z in [i * 0.6472 for i in range(int(zmax / 0.6472) + 1)]]
    open(os.path.join(OUT, 'xbt', cid + '.edf'), 'w', encoding='latin-1').write('\n'.join(hdr + rows) + '\n')

def write_ssm_csv():
    # Sound Speed Manager style export that duplicates CTD001 (coarser, T and S only): must be listed as a duplicate
    lat, lon = at_km(*CASTS['CTD001'][:2]); zmax = cast_bottom(*CASTS['CTD001'][:2])
    rows = ['latitude,longitude,datetime,depth,temperature,salinity,sound speed']
    for z in range(0, zmax + 1, 5): rows.append(f'{lat:.6f},{lon:.6f},2026-05-01T00:31:00Z,{z},{T(z):.3f},{S(z):.3f},1530.0')
    open(os.path.join(OUT, 'svp', 'SSM_CTD001_export.csv'), 'w').write('\n'.join(rows) + '\n')
    # a profile CSV without any position: the load report must ask, never guess
    rows = ['Depth (m),Temp (C),Sal (psu)'] + [f'{z},{T(z):.3f},{S(z):.3f}' for z in range(0, 400, 10)]
    open(os.path.join(OUT, 'svp', 'SVP_no_position.csv'), 'w').write('\n'.join(rows) + '\n')

# ---------------------------------------------------------------- shapefiles and KML
def write_shp(base, kind, records, fields):
    """kind 1 = Point, 3 = PolyLine. records: list of geometries (point (x,y) or list of (x,y)). fields: [(name, [values])]."""
    recs = []
    for g in records:
        if kind == 1: body = struct.pack('<idd', 1, g[0], g[1])
        else:
            xs, ys = [p[0] for p in g], [p[1] for p in g]
            body = struct.pack('<i4dii', 3, min(xs), min(ys), max(xs), max(ys), 1, len(g)) + struct.pack('<i', 0) + b''.join(struct.pack('<dd', *p) for p in g)
        recs.append(body)
    allx = [p[0] for g in records for p in ([g] if kind == 1 else g)]; ally = [p[1] for g in records for p in ([g] if kind == 1 else g)]
    def header(length_words): return struct.pack('>i5ii', 9994, 0, 0, 0, 0, 0, length_words) + struct.pack('<ii4d4d', 1000, kind, min(allx), min(ally), max(allx), max(ally), 0, 0, 0, 0)
    shp, shx, off = bytearray(), bytearray(), 50
    for k, b in enumerate(recs, 1):
        shx += struct.pack('>ii', off, len(b) // 2); shp += struct.pack('>ii', k, len(b) // 2) + b; off += 4 + len(b) // 2
    open(base + '.shp', 'wb').write(header(50 + len(shp) // 2) + shp)
    open(base + '.shx', 'wb').write(header(50 + len(shx) // 2) + shx)
    open(base + '.prj', 'w').write(PRJ_53N)
    # dBASE III
    n = len(records); flen = [max(10, max(len(str(v)) for v in vals)) for _, vals in fields]
    hdr = struct.pack('<BBBBIHH20x', 3, 126, 5, 1, n, 32 + 32 * len(fields) + 1, 1 + sum(flen))
    for (name, _), L in zip(fields, flen): hdr += struct.pack('<11sc4xBB14x', name.encode()[:10], b'C', L, 0)
    hdr += b'\r'; body = bytearray()
    for i in range(n): body += b' ' + b''.join(str(vals[i]).encode().ljust(L) for (_, vals), L in zip(fields, flen))
    open(base + '.dbf', 'wb').write(hdr + body + b'\x1a')

DIVES = {'DIVE01': (-1.2, 0.2, '2026-05-01T03:00:00Z'), 'DIVE02': (0.6, 0.9, '2026-05-03T02:00:00Z')}

def write_stations():
    pts = [(E0 + dx * 1000, N0 + dy * 1000) for dx, dy, _ in DIVES.values()]
    write_shp(os.path.join(OUT, 'gis', 'OXR_Fake_Lowerings_UTM53N'), 1, pts, [('Name', list(DIVES)), ('Date', [v[2][:10] for v in DIVES.values()])])
    track = [(E0 + (-8 + k) * 1000, N0 + (-1 + 0.25 * k) * 1000) for k in range(17)]
    write_shp(os.path.join(OUT, 'gis', 'OXR_Fake_ShipTrack_UTM53N'), 3, [track], [('Name', ['Ship track 2026-05-01'])])
    a = at_km(4.0, -2.0); b = [at_km(-4 + k, 3.0) for k in range(9)]
    kml = ['<?xml version="1.0" encoding="UTF-8"?>', '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Fake waypoints (synthetic)</name>',
           f'<Placemark><name>WP_EAST</name><Point><coordinates>{a[1]:.6f},{a[0]:.6f},0</coordinates></Point></Placemark>',
           '<Placemark><name>Mapping line 1</name><LineString><coordinates>' + ' '.join(f'{p[1]:.6f},{p[0]:.6f},0' for p in b) + '</coordinates></LineString></Placemark>',
           '</Document></kml>']
    open(os.path.join(OUT, 'gis', 'Fake_SharedWaypoints.kml'), 'w').write('\n'.join(kml) + '\n')

def dive_path(name):
    """ROV DIVE01: descends at its lowering point, then drives east up the seamount flank to ~150 m."""
    dx0, dy0, t0 = DIVES[name]; t = iso(t0); out = []
    for k in range(0, 1081):                                      # 3 h, every 10 s
        s = k / 1080; dx, dy = dx0 + 0.9 * s, dy0 - 0.1 * s
        e, n = E0 + dx * 1000, N0 + dy * 1000; floor = depth_at_en(e, n)
        z = min(floor - 3, 25 + k * 2.0) if k < 300 else floor - 3
        lat, lon = utm2ll(e, n); out.append((t + dt.timedelta(seconds=10 * k), lat, lon, z))
    return out

def write_nav():
    rows = ['time_utc,latitude,longitude,depth_m,heading']
    for tt, lat, lon, z in dive_path('DIVE01'): rows.append(f'{tt.strftime("%Y-%m-%dT%H:%M:%SZ")},{lat:.7f},{lon:.7f},{z:.2f},90.0')
    open(os.path.join(OUT, 'nav', 'DIVE01_ROV_nav.csv'), 'w').write('\n'.join(rows) + '\n')

# ---------------------------------------------------------------- Sealog + occurrences
def write_sealog():
    nav = dive_path('DIVE01'); T0 = nav[0][0]
    def at(sec): return min(nav, key=lambda p: abs((p[0] - T0).total_seconds() - sec))
    events = []
    def ev(i, sec, value, opts, free='', nav_kind='vehicle', author='pilot'):
        p = at(sec); tt = T0 + dt.timedelta(seconds=sec)
        events.append({'id': f'fake{i:04d}', 'ts': tt.strftime('%Y-%m-%dT%H:%M:%S.000Z'), 'event_value': value, 'event_author': author, 'event_free_text': free,
                       'opts': opts, 'nav': nav_kind, 'p': p})
    ev(1, 600, 'ASNAP', {})
    ev(2, 2400, 'SAMPLE', {'sample_id': 'DIVE01_0001_Desmophyllum', 'sample_type': 'coral'}, 'Collected coral fragment')     # on the flank, deep
    ev(3, 7200, 'OBSERVATION', {'taxon': 'Antipathes', 'event_comment': 'black coral colony'})
    ev(4, 9000, 'SAMPLE', {'sample_id': 'DIVE01_0002_Stylaster', 'sample_type': 'coral'}, nav_kind='none')                  # no aux nav: matched in time
    ev(5, 9720, 'FREE_FORM', {'event_comment': 'camera zoom test'})
    ev(6, 11400, 'OBSERVATION', {'taxon': 'Chromis', 'event_comment': 'school above the reef'}, nav_kind='vessel')            # after the ROV nav ends, vessel nav only: depth unknown
    ev(7, 12000, 'SAMPLE', {'sample_id': 'DIVE01_0003_Leptoseris'}, nav_kind='none')                                          # beyond the nav record: no position
    # CSV export (columns as OceanX Sealog: event_option.*, <source>.<name>_value / _uom)
    opt_names = sorted({k for e in events for k in e['opts']})
    cols = ['id', 'ts', 'event_value', 'event_author', 'event_free_text'] + ['event_option.' + k for k in opt_names]
    aux = [('vehicleRealtimeNavData', n) for n in ('latitude', 'longitude', 'depth', 'heading')] + [('vesselRealtimeNavData', n) for n in ('latitude', 'longitude', 'heading')]
    for s, n in aux: cols += [f'{s}.{n}_uom', f'{s}.{n}_value']
    def q(v): v = str(v); return '"' + v.replace('"', '""') + '"' if v != '' else ''
    lines = [','.join(q(c) for c in cols)]
    for e in events:
        _, lat, lon, z = e['p']; row = [e['id'], e['ts'], e['event_value'], e['event_author'], e['event_free_text']] + [e['opts'].get(k, '') for k in opt_names]
        for s, n in aux:
            has = (e['nav'] == 'vehicle' and s.startswith('vehicle')) or (e['nav'] in ('vehicle', 'vessel') and s.startswith('vessel'))
            val = {'latitude': f'{lat:.6f}', 'longitude': f'{lon:.6f}', 'depth': f'{z:.1f}', 'heading': '90.0'}[n] if has else ''
            row += [{'depth': 'm'}.get(n, 'deg') if has else '', val]
        lines.append(','.join(q(v) for v in row))
    open(os.path.join(OUT, 'sealog', 'FakeShip_OXR20260501_sealogExport.csv'), 'w').write('\n'.join(lines) + '\n')
    # JSON export: eventOnlyExport + auxDataExport, as Sealog writes them
    ej = [{'id': e['id'], 'ts': e['ts'], 'event_value': e['event_value'], 'event_author': e['event_author'], 'event_free_text': e['event_free_text'],
           'event_options': [{'event_option_name': k, 'event_option_value': v} for k, v in e['opts'].items()]} for e in events]
    aj = []
    for e in events:
        _, lat, lon, z = e['p']
        if e['nav'] == 'vehicle': aj.append({'event_id': e['id'], 'data_source': 'vehicleRealtimeNavData', 'data_array': [{'data_name': 'latitude', 'data_value': f'{lat:.6f}', 'data_uom': 'ddeg'}, {'data_name': 'longitude', 'data_value': f'{lon:.6f}', 'data_uom': 'ddeg'}, {'data_name': 'depth', 'data_value': f'{z:.1f}', 'data_uom': 'm'}]})
        if e['nav'] in ('vehicle', 'vessel'): aj.append({'event_id': e['id'], 'data_source': 'vesselRealtimeNavData', 'data_array': [{'data_name': 'latitude', 'data_value': f'{lat:.6f}', 'data_uom': 'ddeg'}, {'data_name': 'longitude', 'data_value': f'{lon:.6f}', 'data_uom': 'ddeg'}]})
    json.dump(ej, open(os.path.join(OUT, 'sealog', 'json', 'FakeShip_OXR20260501_eventOnlyExport.json'), 'w'), indent=1)
    json.dump(aj, open(os.path.join(OUT, 'sealog', 'json', 'FakeShip_OXR20260501_auxDataExport.json'), 'w'), indent=1)
    return events, nav

def write_occurrences():
    rows = ['occurrenceID,eventDate,decimalLatitude,decimalLongitude,minimumDepthInMeters,maximumDepthInMeters,scientificName,basisOfRecord']
    recs = [('occ-1', 60.0, 'Tridacna'), ('occ-2', 115.0, 'Centropyge'), ('occ-3', 300.0, 'Chaceon')]
    pts = [(0.0, -0.3), (0.3, 0.7), (-2.2, 0.0)]
    out = []
    for (oid, z, name), (dx, dy) in zip(recs, pts):
        lat, lon = at_km(dx, dy); rows.append(f'{oid},2026-05-02,{lat:.6f},{lon:.6f},{z},{z},{name},HumanObservation'); out.append((oid, name, z))
    open(os.path.join(OUT, 'biology', 'occurrences_dwc.csv'), 'w').write('\n'.join(rows) + '\n')
    return out

# ---------------------------------------------------------------- expected answers (independent implementation)
def analyse_profile(f, zmax, step=0.5, smooth=5.0, lim=600.0):
    zs = [i * step for i in range(int(min(zmax, lim) / step) + 1)]
    g = [-(f(z + step / 2) - f(z - step / 2)) / step for z in zs]
    k = int(round(smooth / step / 2)); gs = [sum(g[max(0, i - k):i + k + 1]) / len(g[max(0, i - k):i + k + 1]) for i in range(len(g))]
    i = max(range(len(gs)), key=lambda q: gs[q]); peak = gs[i]; a = i; b = i
    while a > 0 and gs[a - 1] >= 0.25 * peak: a -= 1
    while b < len(gs) - 1 and gs[b + 1] >= 0.25 * peak: b += 1
    return zs[i], zs[a], zs[b]

def main():
    for d in ['bathy', 'ctd', 'rbr', 'xbt', 'svp', 'gis', 'nav', 'sealog', 'sealog/json', 'biology', 'photos']: os.makedirs(os.path.join(OUT, d), exist_ok=True)
    grids = bathymetry()
    casts = {}
    for cid, (dx, dy, kind, t0) in CASTS.items():
        lat, lon = at_km(dx, dy); casts[cid] = {'lat': lat, 'lon': lon, 'bottom_m': cast_bottom(dx, dy), 'kind': kind}
        if kind == 'cnv': write_cnv(cid, dx, dy, t0)
        if kind == 'rbr': write_rbr(cid, dx, dy, t0)
        if kind == 'edf': write_edf(cid, dx, dy, t0)
    write_btl('CTD002', *CASTS['CTD002'][:2], CASTS['CTD002'][3], [10, 115, 300, 500])
    write_ssm_csv(); write_stations(); write_nav()
    events, nav = write_sealog(); occ = write_occurrences()
    open(os.path.join(OUT, 'photos', 'IMG_0001.JPG'), 'wb').write(b'\xff\xd8\xff\xe0' + b'SYNTHETIC-NOT-AN-IMAGE')
    open(os.path.join(OUT, 'photos', 'DIVE01_clip.mp4'), 'wb').write(b'\0\0\0\x18ftypmp42SYNTHETIC')
    open(os.path.join(OUT, 'README.txt'), 'w').write('Synthetic fixtures generated by source/tools/make_fixtures.py. Invented numbers; not real data.\n')

    tc, up, lo = analyse_profile(T, 1000)
    ox, _, _ = analyse_profile(O2, 1000)
    zs = [i * 0.1 for i in range(10001)]
    d20 = next(z for z in zs if T(z) <= 20.0)
    o2min = min(zs, key=O2)
    r_contact = RAD * math.sqrt(math.log((BASE - SUMMIT) / (BASE - tc)))
    band_r = [RAD * math.sqrt(math.log((BASE - SUMMIT) / (BASE - z))) for z in (up, lo)]
    def rel(z): return ('above', round(up - z, 1)) if z < up else ('below', round(z - lo, 1)) if z > lo else ('inside', 0.0)
    T0 = nav[0][0]
    bio = {}
    for e in events:
        if e['event_value'] not in ('SAMPLE', 'OBSERVATION'): continue
        sec = (iso(e['ts']) - T0).total_seconds(); last = (nav[-1][0] - T0).total_seconds()
        if e['nav'] == 'vehicle' or (e['nav'] == 'none' and sec <= last + 60):
            z = e['p'][3]; bio[e['id']] = {'taxon': e['opts'].get('taxon') or e['opts'].get('sample_id', '').split('_')[-1], 'depth_m': round(z, 1), 'position': rel(z)[0], 'distance_m': rel(z)[1],
                                         'source': 'aux nav' if e['nav'] == 'vehicle' else 'nav time match'}
        elif e['nav'] == 'vessel': bio[e['id']] = {'taxon': e['opts'].get('taxon'), 'depth_m': None, 'position': 'depth unknown'}
        else: bio[e['id']] = {'taxon': e['opts'].get('sample_id', '').split('_')[-1], 'depth_m': None, 'position': 'no position'}
    for oid, name, z in occ: bio[oid] = {'taxon': name, 'depth_m': z, 'position': rel(z)[0], 'distance_m': rel(z)[1], 'source': 'occurrence'}
    refs = [{'lat': lat, 'lon': lon, 'zone': z, 'south': lat < 0, 'E': ll2utm(lat, lon, z)[0], 'N': ll2utm(lat, lon, z)[1]}
            for lat, lon, z in [(7.5, 135.0, 53), (7.83, 134.41, 53), (8.2, 137.5, 53), (-33.9, 151.2, 56), (45.0, -75.0, 18), (0.0, 135.0, 53), (60.1, 10.7, 32)]]
    expected = {
        'note': 'Synthetic site. Water column identical at every cast; numbers from an independent Python implementation of docs/selaras-v2.md section 2.',
        'summit': {'lat': LAT0, 'lon': LON0, 'depth_m': SUMMIT, 'utm53n': [E0, N0]},
        'grids': grids,
        'casts': casts,
        'thermocline_m': tc, 'thermocline_upper_m': up, 'thermocline_lower_m': lo,
        'D20_m': round(d20, 1), 'oxycline_m': ox, 'o2_min_m': round(o2min, 1),
        'contact': {'depth_m': tc, 'radius_m': round(r_contact, 1), 'band_radius_m': [round(r, 1) for r in band_r]},
        'biology': bio,
        'utm_reference': refs,
        'utm_reference_note': 'E/N from Snyder (1987) forward series; the JS reader uses the Krüger series, so agreement < 1 m is a cross-check of two methods. '
                              'Exact anchors: (0, 135) -> 500000, 0; (45, -75 zone 18) northing = 0.9996 x meridian arc 4,984,944.4 m.',
    }
    json.dump(expected, open(os.path.join(OUT, 'expected.json'), 'w'), indent=1)
    print('fixtures ->', OUT); print(json.dumps({k: expected[k] for k in ('thermocline_m', 'thermocline_upper_m', 'thermocline_lower_m', 'D20_m', 'oxycline_m', 'o2_min_m', 'contact')}))

if __name__ == '__main__':
    main()
