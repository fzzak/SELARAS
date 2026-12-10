# SELARAS v2: design note

SELARAS v2 answers one question for whatever location is loaded:

> Where, and at what depth, do water-column boundaries (the thermocline, plus the oxycline when
> oxygen exists) meet the seafloor? How does that contact depth change across the site? Where do
> the loaded biota sit relative to that boundary?

Everything below serves that question. Every number on screen says whether it was **measured**,
**interpolated** or is **missing**.

## 0. Architecture in one paragraph

The app ships empty. A dropped folder, file set or .zip goes through `readers/` which turn raw
instrument files into the locked format-1 texts (`bathymetry.asc`, `stations.csv`, `profiles.csv`,
`currents.csv`, `biology.csv`, `track.csv`, `dataset.json`). Those texts go through
`buildDataset` in core.js exactly as before, so validation, units and metrics are unchanged.
What the locked format cannot carry (bottle samples, dive tracks with depth, records whose depth is
unknown, source event ids, provenance per file) travels next to it as `ext` and is attached to the
dataset after `buildDataset` returns. `analysis.js` reads the dataset and never writes into it.
Overview keeps the existing WebGL renderer; Dive is a separate Three.js view over the same data and
the same depth axis.

```
files ─▶ readers/* ─▶ locked texts ─▶ core.buildDataset ─▶ ds ─▶ analysis.js ─▶ A (results)
                  └──▶ ext (bottles, dives, provenance) ──────────┘      │
                                                       Overview (gl.js) ─┴─ Dive (Three.js) + HUD
```

## 1. Readers

All readers live in `source/src/readers/` and are pure functions from file bytes/text to rows.
The folder walker skips media by extension without reading it: jpg, jpeg, png, nef, arw, cr2,
tif files larger than 512 MB, mp4, mov, avi, mkv, wav. Each remaining file is picked by extension
and then **sniffed** (magic bytes or header text). Unrecognised files are listed as ignored.

| Slot | Reader | Supported | Recognised, not supported |
|---|---|---|---|
| Seafloor | GeoTIFF `.tif/.tiff` (+ `.tfw`, `.prj`) | Baseline TIFF, little- or big-endian; strips or tiles; compression none (1), LZW (5), DEFLATE (8, 32946); predictor 1 and 2 (3 for floats); one band of float32, float64, int16, int32, uint16; ModelPixelScale + ModelTiepoint or ModelTransformation; GeoKeys 3072 (projected) and 2048 (geographic); GDAL_NODATA (42113). World file + WKT fallback. | RGB/RGBA 8-bit images ("a picture of the seafloor, not elevations"), BigTIFF, JPEG/PackBits compression, multi-band data, rotated rasters |
| Seafloor | Esri ASCII `.asc` | as format 1 | — |
| Seafloor | — | — | `.grd` (GMT/netCDF), `.sd` (Fledermaus), `.statgrid`, `.xyz`: "recognised, not supported; export as GeoTIFF" |
| Profiles | Sea-Bird `.cnv` | as format 1 (core.js reader, unchanged) | — |
| Profiles | Sea-Bird `.btl` | position, time, bottle number, depth or pressure, averaged channels (T, S, O₂, Chl, Tr) | standard-deviation rows are skipped by design |
| Profiles | RBR Ruskin `*_data.txt` + `*_metadata.txt` | depth or sea pressure, temperature, salinity, dissolved O₂ (µmol/kg or %sat); position from metadata, else nav/Sealog | `.rsk` (SQLite) "export as text from Ruskin" |
| Profiles | XBT `.edf` (Sippican MK21 ASCII) | header lat/lon/date/time, depth and temperature columns found by the "FieldN" list | binary `.rdf` |
| Profiles | Generic CSV (e.g. Sound Speed Manager) | depth/pressure, temperature, salinity by header alias; position from the file or asked for in the load report | — |
| Stations | ESRI Shapefile `.shp/.shx/.dbf/.prj` | Point, PointZ, PolyLine, PolyLineZ; UTM reprojection from `.prj` | Polygon (listed, not used) |
| Stations | KML | Placemark Point → station, LineString → track | KMZ (zipped) is opened like a zip |
| Stations | Vehicle nav CSV | lat, lon, depth, time → dive track with depth | — |
| Biology | Sealog CSV / JSON (+ `auxDataExport.json`) | events, options, aux nav (vehicle preferred over vessel), classification, nav-time matching ±60 s | — |
| Biology | Occurrence CSV (OBIS / Darwin Core) | decimalLatitude, decimalLongitude, depth / minimumDepthInMeters, scientificName, eventDate | — |

Rules that hold for every reader:

* **Positions**: WGS84 degrees. UTM (EPSG 32601–32660, 32701–32760, or zone parsed from WKT) is
  converted with the Krüger series to 6th order (Karney 2011 coefficients); tested against
  reference points to < 1 m.
* **Bathymetry**: resampled onto a regular lat/lon grid at the source resolution, capped at
  9 M cells by decimation (reported). Nodata stays nodata. Metres, negative below sea level; if the
  median of all valid cells is positive the sign is flipped and the report says so. Several grids
  are mosaicked, finest resolution wins where they overlap, each footprint is reported.
* **Profiles**: bottle rows never draw as a line; they are discrete points (`sample_type=bottle`).
  The same cast arriving twice (same position within 200 m and start time within 30 min) keeps the
  richest copy (most channels, then finest bins) and lists the others as duplicates.
* **Biology**: every record is `value_type=presence`. Position and depth come from the event's
  vehicle nav, else the nearest vehicle nav record within 60 s, else "no position". A record
  never takes the ship's surface position when the vehicle depth is missing: it becomes
  "depth unknown" and is excluded from depth statistics.
* **The load report** lists, per slot, the files that fed it, row counts, depth range and bounding
  box; files recognised but rejected, with the reason; files ignored. Each file has a checkbox;
  unticking it re-runs the readers. The location takes the folder name and can be renamed.
* Reading a large folder: only recognised files are read, in sequence, with a progress line and a
  Cancel button. Media are never opened.

## 2. Analysis (`analysis.js`, read-only)

Per cast with temperature (measured rows only; rows flagged extended are never used):

| Metric | Definition | Default |
|---|---|---|
| Thermocline depth | depth of max dT/dz (−∂T/∂z, warm above cold) inside 0–600 m after a running mean over 5 m | window 600 m, smoothing 5 m |
| Upper / lower boundary | shallowest / deepest depth, contiguous with the peak, where dT/dz ≥ 25 % of the peak | 25 % |
| D20 | first crossing of the 20 °C isotherm; null if the cast never crosses 20 °C | 20 °C |
| MLD | the existing core.js metric (ΔT 0.5 °C from 10 m) | — |
| Oxycline | depth of max −dO₂/dz with the same smoothing and band rule | — |
| O₂ minimum | depth of the minimum O₂ | — |

Every metric is null when the cast does not reach it. Nothing is extrapolated below the deepest
measured row.

Across casts:

* **Boundary surface**: inverse-distance weighting (power 2) on a grid matching the bathymetry
  resolution (capped at 256 × 256), using casts within a radius (default 50 km). Each cell stores
  the depth, the distance to the nearest contributing cast and the spread (max − min) of the
  contributing casts. Cells with no cast in range are empty.
* **Uncertainty**: ± = spread / 2 + distance-to-nearest-cast × 1 m/km (the distance term is a
  stated, editable rule, not a statistical model).
* **Contact line**: marching squares on (seafloor depth − boundary depth) = 0. The **contact
  band** is every seafloor cell whose depth lies between the upper and lower boundary there.
* **Contact statistics**: count, min, median, max contact depth for the whole site, and for each
  station/dive within a radius (default 2 km).
* **Biology relative to the band**: for each record with a known depth, above / inside / below
  the local band and the distance in metres to the nearest band edge (0 inside); summarised per
  taxon.
* The Analysis panel lists every parameter with its value, editable, and offers "Copy as CSV"
  for every result table.

## 3. Dive (Three.js r160, MIT)

* Starts at the sea surface above the site centre. Overview is one key away (`O`).
* One depth axis for both views: the vertical scale is the same square-root or linear axis as
  Overview, and the HUD prints the vertical exaggeration at the ROV's depth.
* ROV asset: `source/assets/rov.glb` (prepared by `tools/prepare_rov.py` from
  `ROV_original.glb`), lights from the `RovLightEmission` material plus two spot lights. Without
  the asset the build uses a procedural ROV (frame, floats, thrusters, two lamps).
* Physics: acceleration 1.5 s⁻¹ time constant, quadratic drag, ≥ 2 m clearance from the seafloor,
  clamped to the grid and to the sea surface. Drift from currents only when "drift" is on.
* Speed tiers: precise ≈ 1 m/s, survey ≈ 25 m/s, transit ≈ 1 km/s (scene-equivalent).

### HUD sketch (1366 × 768)

```
┌────────────────────────────────────────────────────────────────────────────────────┐
│ ◂ heading tape 330 ─ 340 ─ 350 ─ N ─ 010 ─ 020 ─ 030 ▸                    │ band    │
│                                                                           │ strip   │
│ Depth 112.4 m   Alt 38.1 m   Speed 1.0 m/s   7.3312°N 134.4571°E         │  ┌─┐    │
│                                                                           │  │░│◂ROV│
│                                                                           │  └─┘    │
│                          [ 3D view ]                                      │         │
│ Water at the ROV                     Thermocline here                     │         │
│ T  24.10 °C  measured, CTD002 0.3 km 96–131 m (interpolated, ±18 m)       │         │
│ S  34.61 PSU interpolated, 3 casts   ROV: inside                          │         │
│ O₂ no data   below measured depth    Vertical exaggeration 4.0×           │         │
│ [site card when near a site]                         [mini-map M]  [keys H]│         │
└────────────────────────────────────────────────────────────────────────────────────┘
```

The sketch is the first layout. Since then the left column starts with a **map** (north up, centred on
the ROV, hill-shaded seafloor, dive tracks, sites and the contact line; zoom 1, 3, 10, 30 km or the whole
site with − / + or the wheel over it; M hides it). Clicking or tapping the map moves the ROV to that point
at the same depth: only east and north change. If the floor there is shallower than the ROV, the ROV is
put 2 m above it and the note says so; land and points without seafloor data are refused. Under the
readouts, a **Max speed** slider (log scale, 0.2 m/s to 2 km/s; also the wheel and `[` `]`) replaces the
three fixed speed tiers. The tier that sets chase distance and fog follows from it: precise up to 5 m/s,
survey up to 200 m/s, transit above.

All HUD text sits on a semi-opaque `--hud` backing (≥ 4.5:1 for every text token over the
brightest scene pixel). Numbers in Plex Mono, labels in Plex Sans, sentence case, units always.

## 4. Colour system

Colour carries meaning only. Chrome stays neutral graphite.

| Role | Colour(s) |
|---|---|
| Temperature (T) | cmocean *thermal*: `#042333 #2c3395 #744992 #b15f82 #eb7655 #fbb43d #e8fa5b` |
| Salinity (S) | cmocean *haline*: `#2a186c #14439c #206e8b #3c9387 #5ab978 #aad85c #fdef9a` |
| Oxygen (O₂) | cmocean *oxy*: `#400505 #8f1a1a #5f5f5f #8f8f8f #c4c4c4 #e6dd5a #dcae19` (red = hypoxic) |
| Chlorophyll (Chl) | cmocean *algae*: `#d7f9d0 #a3d78a #6db560 #3d8f3d #1c6b2b #0f4622 #112d1c` (reversed for dark UI) |
| Beam transmission (Tr) | cmocean *gray*: `#000000 #2b2b2b #555555 #808080 #aaaaaa #d5d5d5 #ffffff` |
| Turbidity (Turb) | cmocean *turbid*: `#e9f6ab #d3c671 #bf9747 #a1692b #7a4425 #50291c #221e1b` (reversed) |
| Seafloor | hillshaded bathymetric ramp `#2b3a42 #3f5560 #5d7480 #8a9ca3 #c2c8c4`, land `#5b5a4f` |
| Water | depth tint `#14303d` (0 m) → `#071219` (≥ 1000 m) |
| **Boundary band** (reserved) | `#f08cc0` — sheet, contact line, HUD strip, chart band, nowhere else |
| Biology above / inside / below | `#5aa9f0` ▲ / `#f08cc0` ◆ / `#f0e442` ▼ (always with shape and word) |
| Slot identity | seafloor `#a39a8c`, physics `#e8c547`, chemistry `#45b5a6`, currents `#8fa3bf`, biology `#8fd16a`, stations `#c9ced3` |
| Brand | DIMIDIATUS plate, SELARAS wordmark, orange bar `#c4501a` (nowhere else) |

The cmocean stops are sampled at 7 evenly spaced points (Thyng et al. 2016); "reversed" ramps keep
dark = low against the dark UI; the darkest 12 % of each ramp is skipped so low values still read.
The colour check (`source/tests/colours.test.mjs`) simulates protan, deutan and tritan vision (Machado
et al. 2009, severity 1) and requires every above / inside / below pair to stay >= 20 ΔE (CIELAB);
the worst pair is protan above vs inside at 21.9. It also requires each colour and the HUD text to be
>= 4.5:1 on the HUD backing over the brightest scene colour, and the boundary colour to be >= 25 ΔE from
every slot colour.

## 5. Deliberately left out

* No proj4, no GDAL, no netCDF: unsupported grids are reported with an export hint.
* No animals, props or decoration that are not in the data. No sound.
* No guessing: a profile CSV without position, an RBR file without metadata or nav, a Sealog
  event without nav within 60 s are reported, not placed.
* No statistical kriging. IDW with a stated uncertainty rule is easier to audit.
* No server, analytics, telemetry or remote fetch of any kind. Google Fonts is the only remote
  link and the UI stays readable without it.
* The OceanX ROV asset stays git-ignored until its licence for a public repository is confirmed.
