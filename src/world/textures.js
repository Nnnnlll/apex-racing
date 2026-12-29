import * as THREE from 'three';

function createRng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) & 0x0fffffff) / 0x10000000; };
}
const clampB = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function mkCanvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function toTex(canvas, reg, aniso, { srgb = true, clamp = false } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.anisotropy = aniso; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true; reg.push(t); return t;
}

function tileNoise(size, octaves, seed) {
  let s = seed >>> 0 || 1, wSum = 0;
  const out = new Float32Array(size * size);
  for (const oct of octaves) {
    const gx = oct[0], gy = oct.length === 3 ? oct[1] : oct[0], w = oct.length === 3 ? oct[2] : oct[1];
    wSum += w;
    const grid = new Float32Array(gx * gy);
    for (let i = 0; i < grid.length; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; grid[i] = ((s >>> 0) & 0x0fffffff) / 0x10000000; }
    const maskX = gx - 1, maskY = gy - 1, scX = gx / size, scY = gy / size;
    for (let y = 0; y < size; y++) {
      const fy = y * scY, iy = fy | 0, ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
      const r0 = (iy & maskY) * gx, r1 = ((iy + 1) & maskY) * gx, dst = y * size;
      for (let x = 0; x < size; x++) {
        const fx = x * scX, ix = fx | 0, tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
        const x0 = ix & maskX, x1 = (ix + 1) & maskX;
        const a = grid[r0 + x0], b = grid[r0 + x1], c = grid[r1 + x0], d = grid[r1 + x1];
        out[dst + x] += (a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy) * w;
      }
    }
  }
  const inv = 1 / wSum;
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
}

function heightToNormal(h, w, ht, strength) {
  const [c, ctx] = mkCanvas(w, ht), img = ctx.createImageData(w, ht), d = img.data, wm = w - 1, hm = ht - 1;
  for (let y = 0; y < ht; y++) {
    const y0 = ((y - 1) & hm) * w, ym = y * w, y1 = ((y + 1) & hm) * w;
    for (let x = 0; x < w; x++) {
      const dx = (h[ym + ((x - 1) & wm)] - h[ym + ((x + 1) & wm)]) * strength;
      const dy = (h[y0 + x] - h[y1 + x]) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1), p = (ym + x) * 4;
      d[p] = clampB((dx * inv * 0.5 + 0.5) * 255); d[p + 1] = clampB((dy * inv * 0.5 + 0.5) * 255);
      d[p + 2] = clampB((inv * 0.5 + 0.5) * 255); d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0); return c;
}

function generateAsphalt(aniso, reg) {
  const S = 1024, rng = createRng(4207);
  const macro = tileNoise(S, [[4, 0.45], [8, 0.35], [16, 0.20]], 101);
  const mid = tileNoise(S, [[32, 0.5], [64, 0.5]], 202);
  const fine = tileNoise(S, [[128, 0.50], [256, 0.50]], 257);
  const puddle = tileNoise(S, [[4, 0.5], [8, 0.35], [16, 0.15]], 303);
  const crack = tileNoise(S, [[8, 0.45], [16, 0.35], [32, 0.20]], 404);
  const [cCol, xCol] = mkCanvas(S, S), [cRgh, xRgh] = mkCanvas(S, S), [cWet, xWet] = mkCanvas(S, S);
  const iCol = xCol.createImageData(S, S), iRgh = xRgh.createImageData(S, S), iWet = xWet.createImageData(S, S);
  const dC = iCol.data, dR = iRgh.data, dW = iWet.data, height = new Float32Array(S * S);

  for (let i = 0; i < S * S; i++) {
    const p = i * 4;
    const rv = rng(), rv2 = rng();
    // Realistic coarse mineral aggregate (basalt dark grains + pale quartz flecks)
    const speck = (rv - 0.5) * 16 + (rv2 < 0.042 ? 22 : rv2 < 0.088 ? -16 : 0);
    // Organic tar-sealed micro-cracks & weathered dark patches
    const tarLine = (Math.abs(crack[i] - 0.5) < 0.0034 && macro[i] > 0.50) ? 1.0 : 0.0;
    const oilMottle = macro[i] < 0.36 ? (0.36 - macro[i]) * 38 : 0;
    const base = 98 + (macro[i] - 0.5) * 24 + (mid[i] - 0.5) * 18 + (fine[i] - 0.5) * 16 + speck - tarLine * 24 - oilMottle;
    const warm = (macro[i] - 0.5) * 5;
    dC[p] = clampB(base * 1.015 + warm); dC[p + 1] = clampB(base + warm * 0.4); dC[p + 2] = clampB(base * 0.975 - warm * 0.3); dC[p + 3] = 255;
    const rghVal = clamp01(0.76 + (fine[i] - 0.5) * 0.22 + (mid[i] - 0.5) * 0.14 - tarLine * 0.34 - (oilMottle > 1 ? 0.08 : 0));
    const rgh = clampB(rghVal * 255);
    dR[p] = dR[p + 1] = dR[p + 2] = rgh; dR[p + 3] = 255;
    const isPud = puddle[i] > 0.56 ? clamp01((puddle[i] - 0.56) * 4.5) : 0;
    const wRgh = clampB(((0.46 - isPud * 0.34) + (fine[i] - 0.5) * 0.10) * 255);
    dW[p] = dW[p + 1] = dW[p + 2] = wRgh; dW[p + 3] = 255;
    height[i] = macro[i] * 0.20 + mid[i] * 0.36 + fine[i] * 0.44 + (rv - 0.5) * 0.16 - tarLine * 0.09;
  }
  const smoothH = new Float32Array(S * S), mask = S - 1;
  for (let y = 0; y < S; y++) {
    const ym = ((y - 1) & mask) * S, yc = y * S, yp = ((y + 1) & mask) * S;
    for (let x = 0; x < S; x++) {
      const xm = (x - 1) & mask, xp = (x + 1) & mask;
      const avg = (
        height[ym + xm] + height[ym + x] + height[ym + xp] +
        height[yc + xm] + height[yc + x] + height[yc + xp] +
        height[yp + xm] + height[yp + x] + height[yp + xp]
      ) / 9;
      smoothH[yc + x] = height[yc + x] * 0.40 + avg * 0.60;
    }
  }
  xCol.putImageData(iCol, 0, 0); xRgh.putImageData(iRgh, 0, 0); xWet.putImageData(iWet, 0, 0);
  return {
    asphaltColor: toTex(cCol, reg, aniso),
    asphaltRoughness: toTex(cRgh, reg, aniso, { srgb: false }),
    wetAsphaltRoughness: toTex(cWet, reg, aniso, { srgb: false }),
    asphaltNormal: toTex(heightToNormal(smoothH, S, S, 1.95), reg, aniso, { srgb: false }),
  };
}

function generateCurb(aniso, reg) {
  const W = 1024, H = 256, rng = createRng(991);
  const [c, ctx] = mkCanvas(W, H), img = ctx.createImageData(W, H), d = img.data, h = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const v = y / H;
    const isApron = v < 0.12 || v > 0.88;
    const dirt = isApron ? 0.68 : 1.0;
    const ridge = Math.sin(clamp01((v - 0.08) / 0.84) * Math.PI);
    for (let x = 0; x < W; x++) {
      const blk = (x / 128) | 0, lx = (x % 128) / 128;
      // Molded FIA serrated curb ribs (4 ribs per block) + recessed concrete mortar joints
      const seam = (lx < 0.032 || lx > 0.968) ? 0.36 : 1.0;
      const flute = (!isApron && seam > 0.5) ? (0.5 + 0.5 * Math.sin(lx * Math.PI * 8.0)) : 0.0;
      const red = blk % 2 === 0, grit = (rng() - 0.5) * 14, p = (y * W + x) * 4;
      const scuffWave = Math.sin(x * 0.028 + y * 0.06) * Math.sin(x * 0.010 - y * 0.03) + Math.sin(x * 0.055 - y * 0.045) * 0.45;
      const scuff = (v > 0.16 && v < 0.84 && scuffWave > 0.18) ? clamp01((scuffWave - 0.18) * 0.58) : 0;
      const chip = ((v < 0.18 || v > 0.82 || lx < 0.08 || lx > 0.92) && rng() < 0.22) ? 0.56 : 0;
      const wear = 1.0 - scuff * 0.72;
      const concR = 132 + grit, concG = 128 + grit, concB = 120 + grit;
      let baseR, baseG, baseB;
      if (isApron) {
        baseR = concR * 0.86; baseG = concG * 0.86; baseB = concB * 0.84;
      } else {
        const ribAO = 0.90 + 0.10 * flute;
        baseR = (red ? 186 : 206) * dirt * seam * wear * ribAO + scuff * 34;
        baseG = (red ? 34 : 202) * dirt * seam * wear * ribAO + scuff * 32;
        baseB = (red ? 26 : 192) * dirt * seam * wear * ribAO + scuff * 30;
        baseR = baseR * (1 - chip) + concR * chip;
        baseG = baseG * (1 - chip) + concG * chip;
        baseB = baseB * (1 - chip) + concB * chip;
      }
      d[p] = clampB(baseR + grit * 1.15);
      d[p + 1] = clampB(baseG + grit * 1.15);
      d[p + 2] = clampB(baseB + grit * 1.15); d[p + 3] = 255;
      h[y * W + x] = seam * (0.34 + 0.46 * ridge + 0.20 * flute) - chip * 0.14 + (rng() - 0.5) * 0.06;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { curbColor: toTex(c, reg, aniso), curbNormal: toTex(heightToNormal(h, W, H, 4.4), reg, aniso, { srgb: false }) };
}

function generateSurface(aniso, reg, seed, fn) {
  const S = 512, rng = createRng(seed);
  const n1 = tileNoise(S, [[8, 0.5], [16, 0.3], [32, 0.2]], seed + 7);
  const n2 = tileNoise(S, [[64, 0.6], [128, 0.4]], seed + 19);
  const [c, ctx] = mkCanvas(S, S), img = ctx.createImageData(S, S), d = img.data;
  for (let i = 0; i < S * S; i++) {
    const [r, g, b] = fn(n1[i], n2[i], rng()), p = i * 4;
    d[p] = clampB(r); d[p + 1] = clampB(g); d[p + 2] = clampB(b); d[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0); return toTex(c, reg, aniso);
}

function generateGrass(aniso, reg) {
  const S = 512, rng = createRng(505);
  const macro = tileNoise(S, [[4, 0.50], [8, 0.35], [16, 0.15]], 512);
  const mid = tileNoise(S, [[16, 0.45], [32, 0.35], [64, 0.20]], 524);
  const turfA = tileNoise(S, [[64, 128, 0.55], [128, 256, 0.45]], 538);
  const turfB = tileNoise(S, [[128, 64, 0.55], [256, 128, 0.45]], 551);
  const [c, ctx] = mkCanvas(S, S), [cR, xR] = mkCanvas(S, S);
  const img = ctx.createImageData(S, S), iR = xR.createImageData(S, S);
  const d = img.data, dR = iR.data, h = new Float32Array(S * S);
  const smooth01 = (v) => { const t = clamp01(v); return t * t * (3 - 2 * t); };
  for (let i = 0; i < S * S; i++) {
    const m = macro[i], md = mid[i];
    const dryT = smooth01((m * 0.68 + md * 0.32 - 0.36) / 0.34);
    const soilT = smooth01((0.38 - md) / 0.24) * 0.48;
    const dirTurf = turfA[i] * (0.35 + 0.45 * m) + turfB[i] * (0.65 - 0.45 * m);
    const rBlade = rng();
    const bladeSpeck = (rBlade < 0.08 ? 16 : rBlade > 0.92 ? -14 : 0);
    const grain = (dirTurf - 0.5) * 26 + (md - 0.5) * 14 + (rng() - 0.5) * 6 + bladeSpeck;
    const tone = 0.94 + (m - 0.5) * 0.22;
    const cr = (96 * (1 - dryT) + 152 * dryT) * (1 - soilT) + 124 * soilT;
    const cg = (128 * (1 - dryT) + 142 * dryT) * (1 - soilT) + 104 * soilT;
    const cb = (64 * (1 - dryT) + 80 * dryT) * (1 - soilT) + 76 * soilT;
    const p = i * 4;
    d[p] = clampB(cr * tone + grain * 0.95);
    d[p + 1] = clampB(cg * tone + grain);
    d[p + 2] = clampB(cb * tone + grain * 0.75);
    d[p + 3] = 255;
    const rgh = clampB((0.76 + dirTurf * 0.18) * 255);
    dR[p] = dR[p + 1] = dR[p + 2] = rgh; dR[p + 3] = 255;
    h[i] = m * 0.25 + md * 0.35 + dirTurf * 0.40;
  }
  ctx.putImageData(img, 0, 0); xR.putImageData(iR, 0, 0);
  return {
    grassColor: toTex(c, reg, aniso),
    grassNormal: toTex(heightToNormal(h, S, S, 2.2), reg, aniso, { srgb: false }),
    grassRoughness: toTex(cR, reg, aniso, { srgb: false }),
  };
}

function generateGravel(aniso, reg) {
  const S = 512, rng = createRng(808);
  const n1 = tileNoise(S, [[8, 0.50], [16, 0.35], [32, 0.15]], 815);
  const n2 = tileNoise(S, [[64, 0.55], [128, 0.45]], 827);
  const [c, ctx] = mkCanvas(S, S), img = ctx.createImageData(S, S), d = img.data, h = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const y = (i / S) | 0;
    const rake = Math.sin((y / S) * Math.PI * 16.0 + n1[i] * 3.5) * 7.5;
    const r = rng(), r2 = rng();
    const pebble = (r - 0.5) * 20 + (r2 < 0.06 ? 22 : r2 > 0.94 ? -22 : 0);
    const v = 166 + (n1[i] - 0.5) * 28 + (n2[i] - 0.5) * 30 + pebble + rake;
    const warm = (n1[i] - 0.5) * 10 + (r - 0.5) * 6;
    const p = i * 4;
    d[p] = clampB(v * 1.06 + warm);
    d[p + 1] = clampB(v * 0.99 + warm * 0.4);
    d[p + 2] = clampB(v * 0.86 - warm * 0.5);
    d[p + 3] = 255;
    h[i] = n1[i] * 0.35 + n2[i] * 0.45 + (r - 0.5) * 0.22 + rake * 0.014;
  }
  ctx.putImageData(img, 0, 0);
  return {
    gravelColor: toTex(c, reg, aniso),
    gravelNormal: toTex(heightToNormal(h, S, S, 2.75), reg, aniso, { srgb: false }),
  };
}

function generateBarrier(aniso, reg) {
  const W = 512, H = 256, rng = createRng(612);
  const [c, ctx] = mkCanvas(W, H), g = ctx.createLinearGradient(0, 0, 0, H);
  // Realistic weathered galvanized W-beam Armco steel (NO blocky vertical tile bars!)
  g.addColorStop(0.00, '#8d949c'); g.addColorStop(0.18, '#c2c8ce'); g.addColorStop(0.36, '#7a818a');
  g.addColorStop(0.52, '#b6bcc4'); g.addColorStop(0.74, '#6e757e'); g.addColorStop(1.00, '#585e66');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // Subtle horizontal brushed zinc grain & rubber scuff marks
  for (let i = 0; i < 420; i++) {
    const y = rng() * H, x = rng() * W, len = 18 + rng() * 90;
    ctx.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(25,28,32,0.055)';
    ctx.fillRect(x, y, len, 1 + rng() * 2.5);
  }
  // Subtle motorsport top safety reflector strip + faint bolted lap joints every 256px
  for (let x = 0; x < W; x += 128) {
    ctx.fillStyle = (x / 128) % 2 === 0 ? 'rgba(205,48,34,0.84)' : 'rgba(226,222,214,0.82)';
    ctx.fillRect(x + 2, 16, 124, 16);
  }
  for (let x = 0; x < W; x += 256) {
    ctx.fillStyle = 'rgba(22,26,30,0.28)'; ctx.fillRect(x, 0, 2, H);
    ctx.fillStyle = 'rgba(40,45,50,0.45)';
    ctx.fillRect(x + 6, 72, 4, 4); ctx.fillRect(x + 6, 168, 4, 4);
  }
  const h = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const v = y / H;
    const rib = Math.sin(v * Math.PI * 4.0) * 0.38 + Math.sin(v * Math.PI * 2.0) * 0.22;
    for (let x = 0; x < W; x++) {
      const seam = (x % 256) < 2 ? -0.22 : 0;
      h[y * W + x] = 0.5 + rib + seam;
    }
  }
  return {
    barrierColor: toTex(c, reg, aniso),
    barrierNormal: toTex(heightToNormal(h, W, H, 2.1), reg, aniso, { srgb: false }),
  };
}

function generateStartFinish(aniso, reg) {
  const [c, ctx] = mkCanvas(512, 256);
  for (let r = 0; r < 4; r++) for (let k = 0; k < 16; k++) {
    ctx.fillStyle = (r + k) % 2 === 0 ? '#f0ede6' : '#15181d'; ctx.fillRect(k * 32, r * 64, 32, 64);
  }
  return toTex(c, reg, aniso);
}

function generateGridBox(aniso, reg) {
  const [c, ctx] = mkCanvas(256, 512);
  ctx.fillStyle = '#eeebe3';
  ctx.fillRect(14, 14, 228, 22); ctx.fillRect(14, 14, 18, 160); ctx.fillRect(224, 14, 18, 160);
  return toTex(c, reg, aniso, { clamp: true });
}

function generateBuildings(aniso, reg) {
  const S = 512, rng = createRng(777), [cCol, xCol] = mkCanvas(S, S), [cEm, xEm] = mkCanvas(S, S);
  xCol.fillStyle = '#151b24'; xCol.fillRect(0, 0, S, S); xEm.fillStyle = '#000'; xEm.fillRect(0, 0, S, S);
  const pal = ['#ffd69c', '#ffe4b8', '#a5d8ff', '#fff0d6', '#ffb46e'];
  for (let r = 0; r < 32; r++) {
    const prob = 0.25 + (r % 5 === 0 ? 0.35 : 0.12);
    for (let k = 0; k < 16; k++) {
      xCol.fillStyle = '#253142'; xCol.fillRect(k * 32 + 3, r * 16 + 3, 26, 11);
      if (rng() < prob) { xEm.fillStyle = pal[(rng() * 5) | 0]; xEm.globalAlpha = 0.45 + rng() * 0.55; xEm.fillRect(k * 32 + 4, r * 16 + 4, 24, 9); }
    }
  }
  xEm.globalAlpha = 1;
  return { buildingWindowMap: toTex(cCol, reg, aniso), buildingWindowEmissive: toTex(cEm, reg, aniso) };
}

function generateSponsors(aniso, reg) {
  return [
    ['#12161d', '#ef4423', 'APEX', 'MOTORSPORT'],
    ['#151c28', '#f59e0b', 'VELOCE', 'CORSE ITALIA'],
    ['#0f1924', '#22d3ee', 'AEROFLOW', 'CARBON TECH'],
    ['#1a1414', '#e63b1f', 'CRONO GP', 'PRECISION'],
  ].map(([bg, acc, title, sub]) => {
    const [c, ctx] = mkCanvas(512, 128);
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = acc; ctx.fillRect(0, 0, 18, 128); ctx.fillRect(494, 0, 18, 128); ctx.fillRect(0, 114, 512, 14);
    ctx.fillStyle = '#f4f1ea'; ctx.font = '900 50px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(title, 256, 66);
    ctx.fillStyle = acc; ctx.font = '700 20px sans-serif'; ctx.fillText(sub, 256, 98);
    return toTex(c, reg, aniso, { clamp: true });
  });
}

function generateChevron(aniso, reg) {
  const [c, ctx] = mkCanvas(512, 256);
  ctx.fillStyle = '#12151a'; ctx.fillRect(0, 0, 512, 256);
  ctx.fillStyle = '#ef4423';
  for (let i = 0; i < 3; i++) {
    const ox = 28 + i * 162;
    ctx.beginPath(); ctx.moveTo(ox, 20); ctx.lineTo(ox + 72, 20); ctx.lineTo(ox + 142, 128);
    ctx.lineTo(ox + 72, 236); ctx.lineTo(ox, 236); ctx.lineTo(ox + 70, 128); ctx.closePath(); ctx.fill();
  }
  ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 10; ctx.strokeRect(5, 5, 502, 246);
  return toTex(c, reg, aniso, { clamp: true });
}

function generateBrakeBoards(aniso, reg) {
  return [150, 100, 50].map((dist, idx) => {
    const [c, ctx] = mkCanvas(256, 256);
    ctx.fillStyle = '#14171d'; ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#ef4423'; ctx.fillRect(0, 0, 256, 20);
    ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 8; ctx.strokeRect(8, 8, 240, 240);
    ctx.fillStyle = '#f4f1ea'; ctx.font = '900 96px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(String(dist), 128, 144);
    for (let b = 0; b < 3 - idx; b++) ctx.fillRect(46 + b * 60, 184, 44, 34);
    return toTex(c, reg, aniso, { clamp: true });
  });
}

function generateSkid(aniso, reg) {
  const [c, ctx] = mkCanvas(128, 256), img = ctx.createImageData(128, 256), d = img.data, rng = createRng(606);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 128; x++) {
    const u = x / 127, rib = (Math.abs(u - 0.34) < 0.05 || Math.abs(u - 0.66) < 0.05) ? 0.25 : 1, p = (y * 128 + x) * 4;
    d[p] = 16; d[p + 1] = 16; d[p + 2] = 18; d[p + 3] = clampB(Math.sin(u * Math.PI) * rib * (0.72 + 0.28 * rng()) * 220);
  }
  ctx.putImageData(img, 0, 0); return toTex(c, reg, aniso, { srgb: false, clamp: true });
}

function generateAoShadow(aniso, reg) {
  const [c, ctx] = mkCanvas(128, 128), g = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  g.addColorStop(0, 'rgba(8,10,14,0.78)'); g.addColorStop(1, 'rgba(8,10,14,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
  return toTex(c, reg, aniso, { srgb: false, clamp: true });
}

function generateFoliage(aniso, reg) {
  const S = 512, rng = createRng(1337);
  const [cFol, ctx] = mkCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  // 4 slender woody twigs fanning from lower cluster base
  ctx.strokeStyle = '#3a2b1f'; ctx.lineCap = 'round';
  const twigs = [
    [[256, 420], [210, 320], [165, 225]],
    [[256, 420], [248, 300], [240, 175]],
    [[256, 420], [285, 310], [325, 195]],
    [[256, 420], [308, 345], [368, 265]],
  ];
  for (const [p0, p1, p2] of twigs) {
    ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.quadraticCurveTo(p1[0], p1[1], p2[0], p2[1]); ctx.stroke();
  }
  const drawLeaf = (x, y, rx, ry, ang, col, rib) => {
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, -ry);
    ctx.bezierCurveTo(rx * 1.15, -ry * 0.4, rx * 1.05, ry * 0.55, 0, ry);
    ctx.bezierCurveTo(-rx * 1.05, ry * 0.55, -rx * 1.15, -ry * 0.4, 0, -ry);
    ctx.closePath(); ctx.fill();
    if (rib) {
      ctx.strokeStyle = rib; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(0, ry * 0.72); ctx.lineTo(0, -ry * 0.65); ctx.stroke();
    }
    ctx.restore();
  };
  const placeInBlob = (radBias, yShift, maxRad) => {
    for (let t = 0; t < 8; t++) {
      const a = rng() * Math.PI * 2;
      const r = Math.pow(rng(), radBias) * maxRad;
      const lx = 256 + Math.cos(a) * r * 1.08 + (Math.sin(a * 3) * 14);
      const ly = 250 + yShift + Math.sin(a) * r * 0.94;
      if (lx > 42 && lx < S - 42 && ly > 42 && ly < S - 42) return [lx, ly, a];
    }
    return [256 + (rng() - 0.5) * 180, 250 + (rng() - 0.5) * 180, rng() * Math.PI * 2];
  };
  const backCols = ['#243d1f', '#2c4924', '#315129'];
  const midCols = ['#3e6330', '#4b7338', '#567e3d'];
  const topCols = ['#6f9444', '#82a54e', '#92b058'];
  ctx.globalAlpha = 1.0;
  for (let i = 0; i < 110; i++) {
    const [x, y, a] = placeInBlob(0.75, 16, 178);
    drawLeaf(x, y, 14 + rng() * 11, 22 + rng() * 14, a + Math.PI * 0.5 + (rng() - 0.5) * 1.2, backCols[(rng() * 3) | 0], null);
  }
  for (let i = 0; i < 135; i++) {
    const [x, y, a] = placeInBlob(0.55, 0, 192);
    const rx = 12 + rng() * 10, ry = 19 + rng() * 13;
    drawLeaf(x, y, rx, ry, a + Math.PI * 0.5 + (rng() - 0.5) * 1.4, midCols[(rng() * 3) | 0], ry > 26 ? 'rgba(130,166,78,0.45)' : null);
  }
  for (let i = 0; i < 85; i++) {
    const [x, y, a] = placeInBlob(0.42, -38, 172);
    const ty = Math.min(y, 290);
    drawLeaf(x, ty, 10 + rng() * 9, 16 + rng() * 11, a + Math.PI * 0.5 + (rng() - 0.5) * 1.4, topCols[(rng() * 3) | 0], null);
  }
  // Mipmap edge-bleed pass: fill transparent texels with foliage green RGB (alpha stays 0)
  const fImg = ctx.getImageData(0, 0, S, S), fd = fImg.data;
  for (let i = 0; i < fd.length; i += 4) {
    if (fd[i + 3] < 16) { fd[i] = 68; fd[i + 1] = 98; fd[i + 2] = 46; fd[i + 3] = 0; }
  }
  ctx.putImageData(fImg, 0, 0);

  // Seamless warm oak/pine bark (256x256, vertically streaked)
  const B = 256, bRng = createRng(711);
  const bNoise = tileNoise(B, [[8, 0.4], [16, 0.35], [32, 0.25]], 711);
  const [cBark, bCtx] = mkCanvas(B, B), bImg = bCtx.createImageData(B, B), bd = bImg.data;
  for (let y = 0; y < B; y++) {
    const sy = ((y >> 2) & (B - 1)) * B;
    for (let x = 0; x < B; x++) {
      const n = bNoise[sy + x];
      const fissure = Math.abs(Math.sin(x * 0.26 + n * 5.2)) < 0.14 ? 0.52 : 1.0;
      const speck = (bRng() - 0.5) * 10;
      const base = (0.65 + n * 0.65) * fissure;
      const p = (y * B + x) * 4;
      bd[p] = clampB(96 * base + speck);
      bd[p + 1] = clampB(76 * base + speck * 0.8);
      bd[p + 2] = clampB(58 * base + speck * 0.6);
      bd[p + 3] = 255;
    }
  }
  bCtx.putImageData(bImg, 0, 0);
  return {
    foliageColor: toTex(cFol, reg, aniso, { srgb: true, clamp: true }),
    barkColor: toTex(cBark, reg, aniso, { srgb: true }),
  };
}

function generateGrassTuft(aniso, reg) {
  const S = 512, rng = createRng(2468);
  const [c, ctx] = mkCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  // Forza Horizon-grade fine botanical meadow blades: lush olive roots -> sunlit lime-gold tips + dry straw stalks
  const layers = [
    [46, [['#46582a', '#647939'], ['#4c602e', '#6d823e'], ['#526632', '#748942']], 6.2, 0.34, 0.68, false],
    [46, [['#556a33', '#7d9247'], ['#5d7337', '#879b4d'], ['#62783b', '#8fa252']], 4.8, 0.50, 0.84, false],
    [24, [['#697c3e', '#97a656'], ['#728442', '#a2ae5c'], ['#7a8745', '#b0b363']], 3.6, 0.62, 0.93, false],
    [18, [['#7d7843', '#b8ab64'], ['#888048', '#c4b66e']], 2.8, 0.68, 0.96, true],
  ];
  for (const [cnt, pairs, wBase, hMin, hMax, hasSeed] of layers) {
    for (let i = 0; i < cnt; i++) {
      const u = (i + 0.15 + rng() * 0.70) / cnt;
      const bx = 14 + u * (S - 28) + (rng() - 0.5) * 18;
      const by = S - 2;
      const lean = (u - 0.5) * 135 + (rng() - 0.5) * 76;
      const edgeTaper = 1.0 - Math.pow(Math.abs(u - 0.5) * 1.85, 2.0) * 0.22;
      const bh = S * (hMin + rng() * (hMax - hMin)) * edgeTaper;
      const tx = Math.max(10, Math.min(S - 10, bx + lean));
      const ty = Math.max(12, by - bh);
      const cx = bx + lean * 0.38;
      const cy = by - bh * 0.58;
      const hw = wBase * (0.76 + rng() * 0.42);
      const [cBot, cTop] = pairs[(rng() * pairs.length) | 0];
      const grad = ctx.createLinearGradient(bx, by, tx, ty);
      grad.addColorStop(0.0, cBot);
      grad.addColorStop(0.62, cTop);
      grad.addColorStop(1.0, cTop);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - hw, by);
      ctx.quadraticCurveTo(cx - hw * 0.38, cy, tx, ty);
      ctx.quadraticCurveTo(cx + hw * 0.38, cy, bx + hw, by);
      ctx.closePath();
      ctx.fill();
      if (hasSeed && rng() > 0.35) {
        ctx.fillStyle = '#c8ba72';
        for (let k = 0; k < 3; k++) {
          const st = 0.78 + k * 0.08;
          const sx = (1 - st) * (1 - st) * bx + 2 * (1 - st) * st * cx + st * st * tx;
          const sy = (1 - st) * (1 - st) * by + 2 * (1 - st) * st * cy + st * st * ty;
          ctx.beginPath();
          ctx.ellipse(sx + (k % 2 ? 3.2 : -3.2), sy, 3.8, 1.9, (k % 2 ? 0.4 : -0.4), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
  // Gentle terrain-blending root AO + olive mipmap RGB bleed on transparent texels (zero dark halo!)
  const img = ctx.getImageData(0, 0, S, S), d = img.data;
  for (let y = 0; y < S; y++) {
    const rootShade = 0.74 + 0.30 * Math.min(1, (S - 1 - y) / 140);
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      if (d[p + 3] < 24) {
        d[p] = 104; d[p + 1] = 122; d[p + 2] = 62; d[p + 3] = 0;
      } else {
        d[p] = clampB(d[p] * rootShade);
        d[p + 1] = clampB(d[p + 1] * rootShade);
        d[p + 2] = clampB(d[p + 2] * rootShade);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return { grassTuftColor: toTex(c, reg, aniso, { srgb: true, clamp: true }) };
}

const PBR_SURFACE_MANIFEST = [
  ['asphaltColor', 'textures/asphalt_albedo.webp', true],
  ['asphaltNormal', 'textures/asphalt_normal.webp', false],
  ['asphaltRoughness', 'textures/asphalt_rough.webp', false],
  ['grassColor', 'textures/grass_albedo.webp', true],
  ['grassNormal', 'textures/grass_normal.webp', false],
  ['grassRoughness', 'textures/grass_rough.webp', false],
  ['gravelColor', 'textures/gravel_albedo.webp', true],
  ['gravelNormal', 'textures/gravel_normal.webp', false],
];

async function decodeWebpTexture(relPath, srgb, aniso) {
  let blob = null;
  if (typeof window !== 'undefined' && typeof window.__APEX_OFFLINE_GET__ === 'function') {
    const ab = window.__APEX_OFFLINE_GET__(relPath);
    if (ab) blob = new Blob([ab], { type: 'image/webp' });
  }
  if (!blob) {
    const base = import.meta.env?.BASE_URL || './';
    const url = `${base.endsWith('/') ? base : `${base}/`}${relPath}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${relPath}`);
    blob = await res.blob();
  }
  // Uniform HTMLImageElement + ObjectURL decode (never createImageBitmap, avoiding Android flipY normal inversion)
  const objUrl = URL.createObjectURL(blob);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => { URL.revokeObjectURL(objUrl); resolve(el); };
    el.onerror = () => { URL.revokeObjectURL(objUrl); reject(new Error(`WebP decode failed: ${relPath}`)); };
    el.src = objUrl;
  });
  const tex = new THREE.Texture(img);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = aniso;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

export async function loadPbrSurfaceTextures(textures, maxAnisotropy = 16) {
  const aniso = Math.max(1, Math.min(maxAnisotropy || 16, 16));
  let loadedCount = 0;
  await Promise.all(PBR_SURFACE_MANIFEST.map(async ([key, relPath, srgb]) => {
    try {
      const tex = await decodeWebpTexture(relPath, srgb, aniso);
      const prev = textures[key];
      textures[key] = tex;
      if (textures._reg) textures._reg.push(tex);
      if (prev && prev !== tex && typeof prev.dispose === 'function') prev.dispose();
      loadedCount++;
    } catch (err) {
      console.warn(`[APEX PBR] Fallback procedural texture kept for ${key} (${relPath}):`, err?.message || err);
    }
  }));
  const isFallback = loadedCount < PBR_SURFACE_MANIFEST.length;
  textures.pbrLoadedCount = loadedCount;
  textures.isPbrFallback = isFallback;
  console.info(`[APEX PBR] Surface WebP status: ${loadedCount}/${PBR_SURFACE_MANIFEST.length} loaded | fallback=${isFallback} | aniso=${aniso}`);
  return textures;
}

export function createTextures(maxAnisotropy = 16) {
  const aniso = Math.max(1, Math.min(maxAnisotropy || 16, 16)), reg = [];
  return {
    _reg: reg,
    pbrLoadedCount: 0,
    isPbrFallback: true,
    ...generateAsphalt(aniso, reg),
    ...generateCurb(aniso, reg),
    ...generateBuildings(aniso, reg),
    ...generateFoliage(aniso, reg),
    ...generateGrassTuft(aniso, reg),
    ...generateGrass(aniso, reg),
    ...generateGravel(aniso, reg),
    ...generateBarrier(aniso, reg),
    tireWallColor: generateSurface(aniso, reg, 909, (a, b) => { const v = 24 + (a - 0.5) * 12 + (b - 0.5) * 10; return [v, v, v * 1.05]; }),
    startFinishColor: generateStartFinish(aniso, reg),
    gridBoxColor: generateGridBox(aniso, reg),
    sponsorTextures: generateSponsors(aniso, reg),
    chevronColor: generateChevron(aniso, reg),
    brakeBoardTextures: generateBrakeBoards(aniso, reg),
    skidTexture: generateSkid(aniso, reg),
    aoShadowFallback: generateAoShadow(aniso, reg),
    dispose() { for (const t of reg) t.dispose(); reg.length = 0; },
  };
}
