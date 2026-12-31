/* Real-world Earth satellite imagery (Esri World Imagery / EOX Sentinel-2 Cloudless)
   and real-world SRTM / Copernicus 30m DEM relief loader, WebGL2 TEXTURE_2D_ARRAY manager,
   real-Earth elevation stamp library, and live coordinate fetcher for Vennsa & Zaraya. */
(function (global) {
  'use strict';

  const DEFAULT_BASE = '/vennsa-map/textures/';
  const COLS = 6, ROWS = 5, TILE = 512, LAYERS = 29;

  /* Quick real-world Earth presets for live Terrarium DEM + Esri satellite sampling */
  const LIVE_LOCATIONS = [
    { name: 'Mount Fuji, Japan',          lat:  35.3606, lon:  138.7274, z: 10, biome: 'volcano',  mode: 'raise' },
    { name: 'Japanese Alps (Kamikochi)',  lat:  36.2550, lon:  137.6380, z: 10, biome: 'mountain', mode: 'raise' },
    { name: 'Yosemite Valley, CA',        lat:  37.7456, lon: -119.5936, z: 11, biome: 'alpine',   mode: 'raise' },
    { name: 'Grand Canyon, AZ',           lat:  36.1069, lon: -112.1129, z: 10, biome: 'canyon',   mode: 'carve' },
    { name: 'Aoraki / Southern Alps, NZ', lat: -43.5950, lon:  170.1418, z: 10, biome: 'alpine',   mode: 'raise' },
    { name: 'Milford Sound Fjord, NZ',    lat: -44.6414, lon:  167.8974, z: 10, biome: 'mountain', mode: 'raise' },
    { name: 'Olympic Rainforest, WA',     lat:  47.8021, lon: -123.6044, z: 10, biome: 'forest',   mode: 'raise' },
    { name: 'Mount Rainier, WA',          lat:  46.8523, lon: -121.7603, z: 10, biome: 'snow',     mode: 'raise' },
    { name: 'Monument Valley / Mesa, UT', lat:  36.9980, lon: -110.0985, z: 11, biome: 'plateau',  mode: 'raise' },
    { name: 'Mauna Loa Caldera, HI',      lat:  19.4756, lon: -155.6054, z: 10, biome: 'volcanic', mode: 'raise' },
    { name: 'Big Sur Coastline, CA',      lat:  36.2704, lon: -121.8081, z: 11, biome: 'hills',    mode: 'raise' },
    { name: 'Matterhorn / Swiss Alps',    lat:  45.9766, lon:    7.6586, z: 11, biome: 'alpine',   mode: 'raise' }
  ];

  function ll2tile(lat, lon, z) {
    const n = 2 ** z;
    const x = Math.floor(((lon + 180) / 360) * n);
    const r = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    return [x, y];
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to load ' + url));
      img.src = url;
    });
  }

  function makePlaceholderArray(gl, r, g, b, a) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, LAYERS);
    const px = new Uint8Array(LAYERS * 4);
    for (let i = 0; i < LAYERS; i++) {
      px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = a;
    }
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, LAYERS, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return tex;
  }

  function uploadAtlasToArray(gl, img, cols, rows, tile, count, anisoExt, maxAniso) {
    const levels = Math.floor(Math.log2(tile)) + 1;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, tile, tile, count);

    const cv = document.createElement('canvas');
    cv.width = tile; cv.height = tile;
    const ctx = cv.getContext('2d', { willReadFrequently: true });

    for (let i = 0; i < count; i++) {
      const cx = (i % cols) * tile;
      const cy = Math.floor(i / cols) * tile;
      ctx.clearRect(0, 0, tile, tile);
      ctx.drawImage(img, cx, cy, tile, tile, 0, 0, tile, tile);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, tile, tile, 1, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    }

    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (anisoExt) gl.texParameterf(gl.TEXTURE_2D_ARRAY, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso || 4));
    return tex;
  }

  function create(gl, opts = {}) {
    const base = opts.base || DEFAULT_BASE;
    const onUpdate = opts.onUpdate || (() => {});
    const anisoExt = gl && (gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic'));
    const maxAniso = anisoExt ? gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1;

    let tMacro = gl ? makePlaceholderArray(gl, 124, 134, 96, 255) : null;
    let tMeso  = gl ? makePlaceholderArray(gl, 124, 134, 96, 255) : null;
    let tMicro = gl ? makePlaceholderArray(gl, 124, 134, 96, 255) : null;
    let tDem   = gl ? makePlaceholderArray(gl, 128, 128, 128, 255) : null;

    const ready = { macro: false, meso: false, micro: false, dem: false, stamps: false };
    let manifest = null;
    const stamps = new Map();
    const thumbs = new Map();
    let loading = false;
    let readyResolve = null;
    const corePromise = new Promise(r => { readyResolve = r; });

    function checkCore() {
      if (ready.macro && ready.dem && readyResolve) { readyResolve(true); readyResolve = null; }
    }

    function buildThumbs(img, cols, tile, count) {
      const cv = document.createElement('canvas');
      cv.width = 48; cv.height = 48;
      const ctx = cv.getContext('2d');
      for (let i = 0; i < count; i++) {
        const cx = (i % cols) * tile, cy = Math.floor(i / cols) * tile;
        ctx.drawImage(img, cx, cy, tile, tile, 0, 0, 48, 48);
        try { thumbs.set(i, cv.toDataURL('image/webp', 0.8)); } catch (e) { thumbs.set(i, cv.toDataURL('image/jpeg', 0.8)); }
      }
    }

    function decodeStamps(img, meta) {
      const S = meta.stampSize || 128, cols = meta.stampCols || 4;
      const cv = document.createElement('canvas');
      cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const all = ctx.getImageData(0, 0, img.width, img.height).data;
      for (const st of meta.stamps || []) {
        const h = new Float32Array(S * S);
        const m = new Float32Array(S * S);
        const ox = st.col * S, oy = st.row * S;
        for (let y = 0; y < S; y++) {
          for (let x = 0; x < S; x++) {
            const p = ((oy + y) * img.width + (ox + x)) * 4;
            h[y * S + x] = (all[p] * 256 + all[p + 1]) / 65535;
            m[y * S + x] = all[p + 2] / 255;
          }
        }
        stamps.set(st.id, { ...st, size: S, height: h, mask: m });
      }
      ready.stamps = true;
    }

    async function loadAll(targetGl) {
      if (targetGl) gl = targetGl;
      if (loading || !gl) return;
      loading = true;
      const bust = '?v=5';
      try {
        const r = await fetch(base + 'manifest.json' + bust);
        if (r.ok) manifest = await r.json();
      } catch (e) { console.warn('geotex manifest:', e); }
      const cols = (manifest && manifest.cols) || COLS;
      const rows = (manifest && manifest.rows) || ROWS;
      const tile = (manifest && manifest.tile) || TILE;
      const count = (manifest && manifest.count) || LAYERS;

      const loadTier = async (name, file, setter, makeThumb) => {
        try {
          const img = await loadImage(base + file + bust);
          if (!gl || gl.isContextLost()) return;
          const tex = uploadAtlasToArray(gl, img, cols, rows, tile, count, anisoExt, maxAniso);
          setter(tex);
          if (makeThumb) buildThumbs(img, cols, tile, count);
          ready[name] = true;
          checkCore();
          onUpdate(name);
        } catch (err) {
          console.warn('geotex load failed for ' + file + ':', err);
        }
      };

      // Priority 1: Macro satellite + Real SRTM DEM (instant realism at overview zoom)
      await Promise.all([
        loadTier('macro', 'atlas-macro.webp', t => { if (tMacro) gl.deleteTexture(tMacro); tMacro = t; }, true),
        loadTier('dem',   'atlas-dem.webp',   t => { if (tDem) gl.deleteTexture(tDem); tDem = t; }, false)
      ]);
      // Priority 2: Meso & Micro high-res aerial pyramids + 12 real-world SRTM elevation stamps
      await Promise.all([
        loadTier('meso',  'atlas-meso.webp',  t => { if (tMeso) gl.deleteTexture(tMeso); tMeso = t; }, true),
        loadTier('micro', 'atlas-micro.webp', t => { if (tMicro) gl.deleteTexture(tMicro); tMicro = t; }, false),
        (async () => {
          if (!manifest || !manifest.stamps) return;
          try {
            const img = await loadImage(base + 'stamps-dem.png' + bust);
            decodeStamps(img, manifest);
            onUpdate('stamps');
          } catch (e) { console.warn('stamps load failed:', e); }
        })()
      ]);
      loading = false;
    }

    function reset(newGl) {
      gl = newGl;
      loading = false;
      ready.macro = ready.meso = ready.micro = ready.dem = false;
      if (gl) {
        tMacro = makePlaceholderArray(gl, 124, 134, 96, 255);
        tMeso  = makePlaceholderArray(gl, 124, 134, 96, 255);
        tMicro = makePlaceholderArray(gl, 124, 134, 96, 255);
        tDem   = makePlaceholderArray(gl, 128, 128, 128, 255);
        loadAll(gl);
      }
    }

    /* Live real-world SRTM Terrarium DEM fetch from AWS directly in browser -> instant stamp! */
    async function fetchLiveStamp(lat, lon, z = 10, mode = 'raise', label = '') {
      const [tx, ty] = ll2tile(lat, lon, z);
      const urls = [];
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        urls.push(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx + dx}/${ty + dy}.png`);
      }
      const imgs = await Promise.all(urls.map(loadImage));
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 512;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      imgs.forEach((im, idx) => ctx.drawImage(im, (idx % 2) * 256, Math.floor(idx / 2) * 256));
      const d = ctx.getImageData(0, 0, 512, 512).data;
      const S = 128, ds = new Float32Array(S * S);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        let sum = 0;
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
          const p = ((y * 4 + dy) * 512 + (x * 4 + dx)) * 4;
          sum += (d[p] * 256 + d[p + 1] + d[p + 2] / 256) - 32768;
        }
        ds[y * S + x] = sum / 16;
      }
      const sorted = Float32Array.from(ds).sort();
      const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.99)];
      const span = Math.max(20, hi - lo);
      const height = new Float32Array(S * S), mask = new Float32Array(S * S);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        let v = (ds[y * S + x] - lo) / span;
        if (mode === 'carve') v = 1 - v;
        v = Math.max(0, Math.min(1, v));
        const r = Math.hypot((x + 0.5) / S * 2 - 1, (y + 0.5) / S * 2 - 1);
        const mk = r >= 1 ? 0 : r <= 0.55 ? 1 : 1 - ((r - 0.55) / 0.45) ** 2 * (3 - 2 * ((r - 0.55) / 0.45));
        height[y * S + x] = v * mk;
        mask[y * S + x] = mk;
      }
      const id = 'live_' + Date.now().toString(36);
      const st = { id, name: label || `Live Earth (${lat.toFixed(2)}, ${lon.toFixed(2)})`, loc: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`, lat, lon, z, mode, biome: mode === 'carve' ? 'canyon' : 'mountain', size: S, height, mask, strength: 1.0 };
      stamps.set(id, st);
      return st;
    }

    /* Hot-swap one biome layer across Macro/Meso/Micro/DEM from any live real-world Earth lat/lon! */
    async function replaceBiomeFromEarth(layerIdx, lat, lon, zBase = 11) {
      if (!gl || !ready.macro) throw new Error('Atlases still loading');
      const fetchStitch = async (src, z) => {
        const [tx, ty] = ll2tile(lat, lon, z);
        const imgs = await Promise.all([0, 1, 2, 3].map(idx => {
          const x = tx + (idx % 2), y = ty + Math.floor(idx / 2);
          const u = src === 's2'
            ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/GoogleMapsCompatible/${z}/${y}/${x}.jpg`
            : `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
          return loadImage(u);
        }));
        const cv = document.createElement('canvas'); cv.width = TILE; cv.height = TILE;
        const ctx = cv.getContext('2d');
        imgs.forEach((im, idx) => ctx.drawImage(im, (idx % 2) * 256, Math.floor(idx / 2) * 256, 256, 256));
        return cv;
      };
      const [cMac, cMes, cMic] = await Promise.all([
        fetchStitch('esri', zBase),
        fetchStitch('esri', Math.min(15, zBase + 3)),
        fetchStitch('esri', Math.min(17, zBase + 5))
      ]);
      const uploadOne = (tex, cv) => {
        if (!tex) return;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layerIdx, TILE, TILE, 1, gl.RGBA, gl.UNSIGNED_BYTE, cv);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      };
      uploadOne(tMacro, cMac);
      if (ready.meso) uploadOne(tMeso, cMes);
      if (ready.micro) uploadOne(tMicro, cMic);
      const tcv = document.createElement('canvas'); tcv.width = 48; tcv.height = 48;
      tcv.getContext('2d').drawImage(cMes, 0, 0, 48, 48);
      thumbs.set(layerIdx, tcv.toDataURL('image/jpeg', 0.82));
      onUpdate('live-swap');
    }

    /* Stamp a real-world SRTM elevation patch onto elevL (and optionally paint biome into terr/blendL) */
    function applyStamp(stamp, cx, cy, radius, opts = {}) {
      const { elevL, landHalf, EW, EH, terr, blendL, land, W, H, paintBiomeId = 0, angle = 0, strength = 72, mode = stamp.mode || 'raise' } = opts;
      const S = stamp.size, hArr = stamp.height, mArr = stamp.mask;
      const ca = Math.cos(-angle), sa = Math.sin(-angle);
      const rx = radius * 0.5, ecx = cx * 0.5, ecy = cy * 0.5;
      const ex0 = Math.max(0, Math.floor(ecx - rx)), ex1 = Math.min(EW - 1, Math.ceil(ecx + rx));
      const ey0 = Math.max(0, Math.floor(ecy - rx)), ey1 = Math.min(EH - 1, Math.ceil(ecy + rx));

      const sample = (arr, u, v) => {
        const fx = Math.max(0, Math.min(S - 1.001, u * (S - 1)));
        const fy = Math.max(0, Math.min(S - 1.001, v * (S - 1)));
        const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy, i = iy * S + ix;
        return (arr[i] * (1 - ax) + arr[i + 1] * ax) * (1 - ay) + (arr[i + S] * (1 - ax) + arr[i + S + 1] * ax) * ay;
      };

      for (let y = ey0; y <= ey1; y++) {
        for (let x = ex0; x <= ex1; x++) {
          const ei = y * EW + x;
          if (!landHalf[ei]) continue;
          const dx = (x + 0.5 - ecx) / rx, dy = (y + 0.5 - ecy) / rx;
          if (dx * dx + dy * dy > 1) continue;
          const u = (dx * ca - dy * sa) * 0.5 + 0.5;
          const v = (dx * sa + dy * ca) * 0.5 + 0.5;
          if (u < 0 || u > 1 || v < 0 || v > 1) continue;
          const hv = sample(hArr, u, v);
          const mk = sample(mArr, u, v);
          if (mk < 0.01) continue;
          const cur = elevL[ei];
          let nv = cur;
          if (mode === 'carve') nv = cur - hv * strength;
          else if (mode === 'replace') nv = cur * (1 - mk) + (128 + hv * strength) * mk;
          else nv = cur + hv * strength;
          elevL[ei] = nv < 0 ? 0 : nv > 255 ? 255 : Math.round(nv);
        }
      }

      let tbox = null;
      if (paintBiomeId > 0 && terr && land) {
        const fx0 = Math.max(0, Math.floor(cx - radius)), fx1 = Math.min(W - 1, Math.ceil(cx + radius));
        const fy0 = Math.max(0, Math.floor(cy - radius)), fy1 = Math.min(H - 1, Math.ceil(cy + radius));
        tbox = [fx0, fy0, fx1, fy1];
        for (let y = fy0; y <= fy1; y++) {
          for (let x = fx0; x <= fx1; x++) {
            const i = y * W + x;
            if (!land[i]) continue;
            const dx = (x + 0.5 - cx) / radius, dy = (y + 0.5 - cy) / radius;
            if (dx * dx + dy * dy > 1) continue;
            const u = (dx * ca - dy * sa) * 0.5 + 0.5;
            const v = (dx * sa + dy * ca) * 0.5 + 0.5;
            if (u < 0 || u > 1 || v < 0 || v > 1) continue;
            const hv = sample(hArr, u, v), mk = sample(mArr, u, v);
            if (hv > 0.14 && mk > 0.22) {
              terr[i] = paintBiomeId;
              if (blendL) blendL[i] = Math.max(blendL[i], Math.round((1 - Math.min(1, (hv - 0.14) / 0.35)) * 210));
            }
          }
        }
      }
      return { ebox: [ex0, ey0, ex1, ey1], tbox };
    }

    return {
      loadAll, reset, corePromise,
      readyFlags: () => ({ ...ready }),
      readyVec: () => [ready.macro ? 1 : 0, ready.meso ? 1 : 0, ready.micro ? 1 : 0, ready.dem ? 1 : 0],
      textures: () => ({ macro: tMacro, meso: tMeso, micro: tMicro, dem: tDem }),
      manifest: () => manifest,
      biomeInfo: idx => (manifest && manifest.biomes && manifest.biomes[idx]) || null,
      thumb: idx => thumbs.get(idx) || null,
      stamps: () => [...stamps.values()],
      stamp: id => stamps.get(id) || null,
      applyStamp,
      fetchLiveStamp,
      replaceBiomeFromEarth,
      LIVE_LOCATIONS
    };
  }

  global.VMGeoTex = { create, LIVE_LOCATIONS, LAYERS };
})(window);
