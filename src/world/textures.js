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
  for (const [g, w] of octaves) {
    wSum += w;
    const grid = new Float32Array(g * g);
    for (let i = 0; i < grid.length; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; grid[i] = ((s >>> 0) & 0x0fffffff) / 0x10000000; }
    const mask = g - 1, sc = g / size;
    for (let y = 0; y < size; y++) {
      const fy = y * sc, iy = fy | 0, ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
      const r0 = (iy & mask) * g, r1 = ((iy + 1) & mask) * g, dst = y * size;
      for (let x = 0; x < size; x++) {
        const fx = x * sc, ix = fx | 0, tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
        const x0 = ix & mask, x1 = (ix + 1) & mask;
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
  const S = 512, rng = createRng(4207);
  const macro = tileNoise(S, [[4, 0.45], [8, 0.3], [16, 0.25]], 101);
  const grain = tileNoise(S, [[32, 0.35], [64, 0.4], [128, 0.25]], 202);
  const puddle = tileNoise(S, [[4, 0.5], [8, 0.35], [16, 0.15]], 303);
  const [cCol, xCol] = mkCanvas(S, S), [cRgh, xRgh] = mkCanvas(S, S), [cWet, xWet] = mkCanvas(S, S);
  const iCol = xCol.createImageData(S, S), iRgh = xRgh.createImageData(S, S), iWet = xWet.createImageData(S, S);
  const dC = iCol.data, dR = iRgh.data, dW = iWet.data, height = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x, u = x / S, p = i * 4;
      const speck = (rng() - 0.5) * 0.28 + (rng() < 0.04 ? 0.24 : 0);
      const lane = Math.exp(-Math.pow((u - 0.33) / 0.12, 2)) + Math.exp(-Math.pow((u - 0.67) / 0.12, 2));
      const base = 54 + (macro[i] - 0.5) * 18 + (grain[i] - 0.5) * 22 + speck * 32 - lane * 8;
      dC[p] = clampB(base * 0.99); dC[p + 1] = clampB(base); dC[p + 2] = clampB(base * 1.04); dC[p + 3] = 255;
      const rgh = clampB((0.78 + (grain[i] - 0.5) * 0.24 - lane * 0.07) * 255);
      dR[p] = dR[p + 1] = dR[p + 2] = rgh; dR[p + 3] = 255;
      const isPud = puddle[i] > 0.56 ? clamp01((puddle[i] - 0.56) * 4.5) : 0;
      const wRgh = clampB(((0.46 - isPud * 0.35) + (grain[i] - 0.5) * 0.12) * 255);
      dW[p] = dW[p + 1] = dW[p + 2] = wRgh; dW[p + 3] = 255;
      height[i] = grain[i] * 0.65 + speck * 0.35;
    }
  }
  xCol.putImageData(iCol, 0, 0); xRgh.putImageData(iRgh, 0, 0); xWet.putImageData(iWet, 0, 0);
  return {
    asphaltColor: toTex(cCol, reg, aniso),
    asphaltRoughness: toTex(cRgh, reg, aniso, { srgb: false }),
    wetAsphaltRoughness: toTex(cWet, reg, aniso, { srgb: false }),
    asphaltNormal: toTex(heightToNormal(height, S, S, 3.2), reg, aniso, { srgb: false }),
  };
}

function generateCurb(aniso, reg) {
  const W = 512, H = 128, rng = createRng(991);
  const [c, ctx] = mkCanvas(W, H), img = ctx.createImageData(W, H), d = img.data, h = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const v = y / H, dirt = (v < 0.12 || v > 0.88) ? 0.72 : 1;
    for (let x = 0; x < W; x++) {
      const blk = (x / 64) | 0, lx = (x % 64) / 64, seam = lx < 0.04 || lx > 0.96 ? 0.45 : 1;
      const red = blk % 2 === 0, grit = (rng() - 0.5) * 14, p = (y * W + x) * 4;
      d[p] = clampB((red ? 214 : 234) * dirt * seam + grit);
      d[p + 1] = clampB((red ? 44 : 230) * dirt * seam + grit);
      d[p + 2] = clampB((red ? 32 : 220) * dirt * seam + grit); d[p + 3] = 255;
      h[y * W + x] = seam * (0.5 + 0.5 * Math.sin(v * Math.PI));
    }
  }
  ctx.putImageData(img, 0, 0);
  return { curbColor: toTex(c, reg, aniso), curbNormal: toTex(heightToNormal(h, W, H, 2.8), reg, aniso, { srgb: false }) };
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

function generateBarrier(aniso, reg) {
  const [c, ctx] = mkCanvas(512, 256), g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#a6aeb8'); g.addColorStop(0.28, '#dce2e8'); g.addColorStop(0.5, '#7e8690');
  g.addColorStop(0.74, '#cfd6de'); g.addColorStop(1, '#68707a');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 512, 256);
  for (let x = 0; x < 512; x += 64) {
    ctx.fillStyle = (x / 64) % 2 === 0 ? '#dc2e1e' : '#ece8e0'; ctx.fillRect(x, 18, 64, 26);
    ctx.fillStyle = 'rgba(20,24,30,0.45)'; ctx.fillRect(x, 0, 3, 256);
  }
  return toTex(c, reg, aniso);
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

export function createTextures(maxAnisotropy = 8) {
  const aniso = Math.max(1, Math.min(maxAnisotropy || 8, 16)), reg = [];
  return {
    ...generateAsphalt(aniso, reg),
    ...generateCurb(aniso, reg),
    ...generateBuildings(aniso, reg),
    grassColor: generateSurface(aniso, reg, 505, (a, b, r) => { const v = 136 + (a - 0.5) * 40 + (b - 0.5) * 28 + (r - 0.5) * 18; return [v * 0.88, v * 1.04, v * 0.72]; }),
    gravelColor: generateSurface(aniso, reg, 808, (a, b, r) => { const v = 152 + (a - 0.5) * 24 + (b - 0.5) * 34 + (r - 0.5) * 42; return [v * 1.02, v * 0.98, v * 0.91]; }),
    tireWallColor: generateSurface(aniso, reg, 909, (a, b) => { const v = 24 + (a - 0.5) * 12 + (b - 0.5) * 10; return [v, v, v * 1.05]; }),
    barrierColor: generateBarrier(aniso, reg),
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
