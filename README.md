# SELARAS Layer Explorer

**SELARAS** (Spatially-Linked Ecological Layer Analysis and Rendering System) by **DIMIDIATUS**
(Dillon Hutama and Faiz Abdullah) shows the seafloor, water column, currents and biology of one ocean
location in a linked 3D view. It runs entirely in the browser: `index.html` is the whole app.

## Use it
Open the site link, or download `index.html` and double-click it (it also works offline).
The app opens empty. Drop a cruise folder on it, or choose **Open example** for Null Island, an invented test
location. Nothing in the example is real data.

## Load your own location
Drop a folder, or click **Open…** and choose one. A folder in the locked format (with `dataset.json`) loads as
before. A raw cruise folder is converted in the browser: GeoTIFF and ASCII grids, Sea-Bird `.cnv` and `.btl`,
RBR exports, XBT `.edf`, profile CSVs, shapefiles, KML, navigation CSVs, Sealog exports and Darwin Core
occurrences. The load report lists every file used, rejected or ignored, and why, so you can untick a file and
run it again. Files are read in your browser and are not uploaded.

## Analysis and Dive
**Analysis** finds the thermocline, D20, mixed layer, oxycline and oxygen minimum in each cast, interpolates them
across the seafloor with a stated uncertainty, and reports where the thermocline band meets the seafloor and
where each biology record sits against it. **Dive** flies an ROV over the same data at the same depth scale: the
HUD shows the water at the ROV and says where each number comes from. Press H in Dive for the keys.

## Keep restricted data out of this repository
Anyone with the address can open this site. Load restricted survey data from your own computer instead.
The test fixtures are synthetic and made by `source/tools/make_fixtures.py`. The ROV model files
(`source/assets/*.glb`) are git-ignored, and the public page uses a simple drawn ROV. To fly your own
model, press **ROV model…** in Dive and choose a `.glb`: it is read on your computer, kept in that browser
only, and never uploaded.

## Rebuild after changing the code
```
python3 source/tools/build.py --site . --only null_island_test
```
The logo files are in `source/brand`.

## Tests
```
node --test source/tests/
node source/tests/browser/dive.e2e.mjs e2e-out
```
The first runs the reader, analysis and colour tests. The second drives Chrome through a raw folder, Overview
and Dive (it needs `playwright-core`; see the top of the file). Set `SOUTH_JAVA` to a locked-format folder kept
outside the repository to check that it still loads.

## What is in this repository
- `index.html`: the whole app, served by GitHub Pages.
- `source/src`: the app code (JavaScript, CSS, page template); `source/src/readers` converts raw cruise files.
- `source/vendor`: Three.js r160 (MIT), the only dependency.
- `source/brand`: the DIMIDIATUS logo files.
- `source/datasets/null_island_test`: the synthetic example location built into the page.
- `source/tests`: unit tests, browser tests and the synthetic fixture folder.
- `source/tools`: `build.py` rebuilds `index.html`; `make_null_island.py` regenerates the example location;
  `make_fixtures.py` regenerates the test fixtures; `prepare_rov.py` shrinks a local ROV model.
- `docs/selaras-v2.md`: the design note for this version.
