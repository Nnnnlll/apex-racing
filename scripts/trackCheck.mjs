import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { TRACK_DEFS } from '../src/world/trackDefs.js';
import { createTrackData } from '../src/world/trackMath.js';

const outDir = path.resolve('scratch');
fs.mkdirSync(outDir, { recursive: true });

let allPass = true;

for (const def of TRACK_DEFS) {
  const track = createTrackData(def);
  const { samples, sampleCount, totalLength, ds, halfWidth } = track;

  // Metrics
  let minRadius = Infinity;
  let maxSlope = 0;
  let curStraight = 0;
  let maxStraight = 0;
  let cornerCount = 0;
  let inCorner = false;
  let selfIntersections = 0;
  let minNonAdjDist = Infinity;

  for (let i = 0; i < sampleCount; i++) {
    const smp = samples[i];
    const absK = Math.abs(smp.curvature);
    if (absK > 1e-4) {
      const r = 1 / absK;
      if (r < minRadius) minRadius = r;
    }

    if (absK < 1 / 420) {
      curStraight += ds;
      if (curStraight > maxStraight) maxStraight = curStraight;
    } else {
      curStraight = 0;
    }

    if (absK > 1 / 190 && !inCorner) {
      cornerCount++;
      inCorner = true;
    } else if (absK < 1 / 260) {
      inCorner = false;
    }

    const next = samples[(i + 2) % sampleCount];
    const dy = next.pos.y - smp.pos.y;
    const dxz = Math.hypot(next.pos.x - smp.pos.x, next.pos.z - smp.pos.z) || 1;
    const slope = Math.abs(dy / dxz);
    if (slope > maxSlope) maxSlope = slope;

    // Self-intersection check: points > 40 samples apart must be > 2.5 * width
    const minDistReq = 2.5 * def.width;
    for (let j = i + 41; j < sampleCount; j++) {
      const wrapDist = Math.min(j - i, sampleCount - (j - i));
      if (wrapDist <= 40) continue;
      const p2 = samples[j].pos;
      const d = Math.hypot(smp.pos.x - p2.x, smp.pos.z - p2.z);
      if (d < minNonAdjDist) minNonAdjDist = d;
      if (d < minDistReq) {
        selfIntersections++;
      }
    }
  }

  const lenKm = totalLength / 1000;
  const checks = [
    ['length 3.0-5.0 km', lenKm >= 3.0 && lenKm <= 5.0, `${lenKm.toFixed(2)} km`],
    ['min radius >= 15 m', minRadius >= 15, `${minRadius.toFixed(1)} m`],
    ['max slope <= 12%', maxSlope <= 0.12, `${(maxSlope * 100).toFixed(1)}%`],
    ['longest straight >= 500 m', maxStraight >= 500, `${maxStraight.toFixed(0)} m`],
    ['no self-intersections', selfIntersections === 0, `${selfIntersections} (min dist ${minNonAdjDist.toFixed(1)}m)`],
  ];

  console.log(`\n=== Track: ${def.id} (${def.name}) | ${cornerCount} corners ===`);
  for (const [label, ok, val] of checks) {
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}: ${val}`);
    if (!ok) allPass = false;
  }

  // Render top-down PNG map colored by height
  const imgSize = 512;
  const png = new PNG({ width: imgSize, height: imgSize });
  const pad = 120;
  const spanX = track.bounds.maxX - track.bounds.minX + pad * 2;
  const spanZ = track.bounds.maxZ - track.bounds.minZ + pad * 2;
  const span = Math.max(spanX, spanZ);
  const originX = track.bounds.center.x - span * 0.5;
  const originZ = track.bounds.center.z - span * 0.5;
  const minY = track.bounds.minY;
  const spanY = Math.max(1, track.bounds.maxY - minY);

  // Fill background
  for (let py = 0; py < imgSize; py++) {
    for (let px = 0; px < imgSize; px++) {
      const idx = (py * imgSize + px) * 4;
      png.data[idx] = 16;
      png.data[idx + 1] = 20;
      png.data[idx + 2] = 24;
      png.data[idx + 3] = 255;
    }
  }

  const drawDot = (wx, wz, rad, r, g, b) => {
    const cx = Math.round(((wx - originX) / span) * (imgSize - 1));
    const cy = Math.round(((wz - originZ) / span) * (imgSize - 1));
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy > rad * rad) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= imgSize || y < 0 || y >= imgSize) continue;
        const idx = (y * imgSize + x) * 4;
        png.data[idx] = r;
        png.data[idx + 1] = g;
        png.data[idx + 2] = b;
        png.data[idx + 3] = 255;
      }
    }
  };

  for (let i = 0; i < sampleCount; i++) {
    const s = samples[i];
    const hT = (s.pos.y - minY) / spanY;
    const r = Math.round(70 + hT * 185);
    const g = Math.round(180 - hT * 50);
    const b = Math.round(235 - hT * 190);
    drawDot(s.pos.x, s.pos.z, Math.max(2, Math.round((halfWidth / span) * imgSize * 1.4)), r, g, b);
  }
  // Start/finish marker in red-orange
  drawDot(samples[0].pos.x, samples[0].pos.z, 6, 245, 75, 35);

  const outPath = path.join(outDir, `track_${def.id}.png`);
  fs.writeFileSync(outPath, PNG.sync.write(png));
  console.log(`  Saved map: ${outPath}`);
}

process.exit(allPass ? 0 : 1);
