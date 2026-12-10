# Vendored third-party code

Inlined into `index.html` by `tools/build.py`. Nothing is fetched at runtime.

| File | Project | Version | Licence | Source | SHA-256 |
|---|---|---|---|---|---|
| `three.module.min.js` | three.js | r160 (npm `three@0.160.0`) | MIT (`LICENSE-three.txt`) | `https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js` | `3e690ac7d180b0aadf0891bea39eec643e29e2d3e75c99b18689518665f69ba6` |
| `GLTFLoader.js` | three.js examples | r160 | MIT | `.../three@0.160.0/examples/jsm/loaders/GLTFLoader.js` | `d073b438e6a07e1359741dd5d6c76c953420cc0d4fd84eb1bdde94315540e6a3` |
| `BufferGeometryUtils.js` | three.js examples | r160 | MIT | `.../three@0.160.0/examples/jsm/utils/BufferGeometryUtils.js` | `9be041e96308775d00e2695cc607645b9a9b64fd7c0e759dd8f7c00a8d92becb` |

The build turns the ES modules into classic-script scopes: `THREE` (everything three.js exports) and
`THREE_EXTRA.GLTFLoader`. No file in this folder is edited by hand; replace them only together and update
this table.

DEFLATE inside TIFF and zip uses the browser's own `DecompressionStream`; no library is needed.
