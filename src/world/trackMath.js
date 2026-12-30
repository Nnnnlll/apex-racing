import * as THREE from 'three';

const DEG2RAD = Math.PI / 180, WORLD_UP = new THREE.Vector3(0, 1, 0);
export const SURFACE_MU = { asphalt: 1.0, curb: 0.95, runoff: 0.90, grass: 0.84 };

function hash2(ix, iz) {
  let n = ix * 374761393 + iz * 668265263;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

export function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function valueNoise2D(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), ux = x - ix, uz = z - iz;
  const fx = ux * ux * (3 - 2 * ux), fz = uz * uz * (3 - 2 * uz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

export function fbmNoise2D(x, z, octaves = 4) {
  let v = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) { v += valueNoise2D(x * freq, z * freq) * amp; norm += amp; amp *= 0.5; freq *= 2.02; }
  return v / norm;
}

function boxSmoothCircular(src, w) {
  const n = src.length, out = new Float64Array(n), den = w * 2 + 1;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -w; k <= w; k++) sum += src[(i + k + n) % n];
    out[i] = sum / den;
  }
  return out;
}

export function createTrackData(def) {
  const curve = new THREE.CatmullRomCurve3(def.points.map((p) => new THREE.Vector3(p[0], p[1], p[2])), true, 'centripetal', 0.5);
  const totalLength = curve.getLength();
  const sampleCount = Math.max(100, Math.round(totalLength / 2.0));
  const ds = totalLength / sampleCount;
  const samples = new Array(sampleCount), rawCurv = new Float32Array(sampleCount);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;

  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleCount, pos = curve.getPointAt(t), tangent = curve.getTangentAt(t).normalize();
    if (pos.x < minX) minX = pos.x; if (pos.x > maxX) maxX = pos.x;
    if (pos.z < minZ) minZ = pos.z; if (pos.z > maxZ) maxZ = pos.z;
    if (pos.y < minY) minY = pos.y; if (pos.y > maxY) maxY = pos.y;
    samples[i] = {
      index: i, s: i * ds, t, pos, tangent, curvature: 0, rawCurvature: 0, bank: 0,
      normal: new THREE.Vector3(0, 1, 0), right: new THREE.Vector3(1, 0, 0), curbLeft: false, curbRight: false,
    };
  }

  const epsIdx = 3, arcLen = 2 * epsIdx * ds;
  for (let i = 0; i < sampleCount; i++) {
    const p1 = samples[(i - epsIdx + sampleCount) % sampleCount].tangent, p2 = samples[(i + epsIdx) % sampleCount].tangent;
    const l1 = Math.hypot(p1.x, p1.z) || 1, l2 = Math.hypot(p2.x, p2.z) || 1;
    const n1x = p1.x / l1, n1z = p1.z / l1, n2x = p2.x / l2, n2z = p2.z / l2;
    const k = Math.atan2(n1z * n2x - n1x * n2z, Math.max(-1, Math.min(1, n1x * n2x + n1z * n2z))) / arcLen;
    rawCurv[i] = samples[i].rawCurvature = k;
  }

  const smoothCurv = boxSmoothCircular(rawCurv, 5);
  const maxBankRad = (def.maxBankDeg ?? 7.0) * DEG2RAD;
  const bankScale = (def.bankFactor ?? 18) * maxBankRad * 4.5;
  const rawBank = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) rawBank[i] = Math.max(-maxBankRad, Math.min(maxBankRad, smoothCurv[i] * bankScale));
  const smoothBank = boxSmoothCircular(rawBank, 10);

  const tmpR = new THREE.Vector3(), tmpU = new THREE.Vector3(), tmpQ = new THREE.Quaternion();
  for (let i = 0; i < sampleCount; i++) {
    const smp = samples[i];
    smp.curvature = smoothCurv[i]; smp.bank = smoothBank[i];
    tmpR.crossVectors(smp.tangent, WORLD_UP).normalize();
    tmpU.crossVectors(tmpR, smp.tangent).normalize();
    tmpQ.setFromAxisAngle(smp.tangent, -smp.bank);
    smp.normal.copy(tmpU).applyQuaternion(tmpQ).normalize();
    smp.right.crossVectors(smp.tangent, smp.normal).normalize();
  }

  const curbThresh = 1 / 250;
  for (let i = 0; i < sampleCount; i++) {
    const k = samples[i].curvature;
    if (Math.abs(k) > curbThresh) {
      if (k > 0) samples[i].curbLeft = true; else samples[i].curbRight = true;
      const prevK = samples[(i - 12 + sampleCount) % sampleCount].curvature;
      if (Math.abs(prevK) > curbThresh && Math.abs(k) < Math.abs(prevK) * 0.9) {
        if (k > 0) samples[i].curbRight = true; else samples[i].curbLeft = true;
      }
    } else {
      const backK = samples[(i - 10 + sampleCount) % sampleCount].curvature;
      if (Math.abs(backK) > curbThresh * 1.4) { if (backK > 0) samples[i].curbRight = true; else samples[i].curbLeft = true; }
    }
  }

  for (let i = 0; i < sampleCount; i++) samples[i].tireWallSide = 0;
  if (def.theme === 'coastal') {
    let cStart = -1, cSign = 0;
    for (let i = 30; i < sampleCount - 30; i++) {
      const c = samples[i].curvature;
      const sharp = Math.abs(c) > 1 / 128;
      if (sharp && (cStart < 0 || Math.sign(c) !== cSign)) {
        cStart = i; cSign = Math.sign(c);
      } else if ((!sharp || i === sampleCount - 31) && cStart >= 0) {
        if (i - cStart >= 5) {
          const outer = cSign > 0 ? 1 : -1;
          for (let k = cStart; k < i; k++) samples[k].tireWallSide = outer;
        }
        cStart = -1; cSign = 0;
      }
    }
  }

  const cellSize = 20, grid = new Map(), cellKey = (cx, cz) => (cx + 2000) * 8192 + (cz + 2000);
  for (let i = 0; i < sampleCount; i++) {
    const p = samples[i].pos, key = cellKey(Math.floor(p.x / cellSize), Math.floor(p.z / cellSize));
    let b = grid.get(key); if (!b) { b = []; grid.set(key, b); } b.push(i);
  }

  const halfWidth = def.width * 0.5, runoff = def.runoff ?? 3.0;
  const rOut = halfWidth + runoff, curbW = 1.25, slopeW = 4.8;
  const maxB = rOut + 6.0;
  const wallOffset = rOut + (def.wallExtra ?? 10);
  const center = new THREE.Vector3((minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5);
  const _nearestRes = { index: 0, distSq: 0 };

  function getCrossSectionOffset(absLat, hasCurb, s = 0) {
    if (absLat <= halfWidth) return 0;
    if (hasCurb && absLat <= halfWidth + curbW) {
      const u = (absLat - halfWidth) / curbW;
      const crown = 0.048 + 0.008 * Math.sin(s * 3.8);
      if (u < 0.22) return crown * smoothstep(0, 0.22, u);
      if (u <= 0.82) return crown;
      const t = smoothstep(0.82, 1.0, u);
      return crown * (1 - t) - 0.018 * t;
    }
    if (absLat <= rOut) {
      const u = (absLat - halfWidth) / Math.max(0.01, runoff);
      return -0.012 - 0.028 * u;
    }
    if (absLat <= rOut + slopeW) {
      return -0.04 - 0.24 * smoothstep(rOut, rOut + slopeW, absLat);
    }
    return -0.28;
  }

  function getCrossSectionNormalTilt(absLat, hasCurb) {
    if (absLat <= halfWidth) return 0;
    let slope = 0;
    if (hasCurb && absLat <= halfWidth + curbW) {
      const u = (absLat - halfWidth) / curbW;
      if (u < 0.22) {
        const t = u / 0.22;
        slope = (0.048 * 6 * t * (1 - t)) / (0.22 * curbW);
      } else if (u > 0.82) {
        const t = (u - 0.82) / 0.18;
        slope = (-(0.048 + 0.018) * 6 * t * (1 - t)) / (0.18 * curbW);
      }
    } else if (absLat <= rOut) {
      slope = -0.028 / Math.max(0.01, runoff);
    } else if (absLat <= rOut + slopeW) {
      const t = (absLat - rOut) / slopeW;
      slope = (-0.24 * 6 * t * (1 - t)) / slopeW;
    }
    return Math.max(-0.14, Math.min(0.14, slope));
  }

  function findNearestGlobal(x, z) {
    const cx = Math.floor(x / cellSize), cz = Math.floor(z / cellSize);
    let bestIdx = -1, bestD2 = Infinity;
    for (let r = 0; r <= 5; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const bucket = grid.get(cellKey(cx + dx, cz + dz));
          if (!bucket) continue;
          for (let j = 0; j < bucket.length; j++) {
            const idx = bucket[j], p = samples[idx].pos, d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
            if (d2 < bestD2) { bestD2 = d2; bestIdx = idx; }
          }
        }
      }
      if (bestIdx >= 0 && r >= 1 && bestD2 <= ((r - 1) * cellSize) ** 2) break;
    }
    if (bestIdx < 0) {
      for (let i = 0; i < sampleCount; i++) {
        const p = samples[i].pos, d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
      }
    }
    _nearestRes.index = bestIdx; _nearestRes.distSq = bestD2; return _nearestRes;
  }

  function findNearestLocal(x, z, hint, win = 30) {
    let bestIdx = hint, bestD2 = Infinity;
    const fastWin = win > 4 ? 4 : win;
    let bestOff = 0;
    for (let off = -fastWin; off <= fastWin; off++) {
      let idx = hint + off;
      if (idx < 0) idx += sampleCount;
      else if (idx >= sampleCount) idx -= sampleCount;
      const p = samples[idx].pos;
      const dx = x - p.x, dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = idx; bestOff = off; }
    }
    if (win > fastWin && (bestOff === -fastWin || bestOff === fastWin || bestD2 > 225)) {
      for (let off = -win; off < -fastWin; off++) {
        let idx = hint + off;
        if (idx < 0) idx += sampleCount;
        else if (idx >= sampleCount) idx -= sampleCount;
        const p = samples[idx].pos;
        const dx = x - p.x, dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = idx; }
      }
      for (let off = fastWin + 1; off <= win; off++) {
        let idx = hint + off;
        if (idx < 0) idx += sampleCount;
        else if (idx >= sampleCount) idx -= sampleCount;
        const p = samples[idx].pos;
        const dx = x - p.x, dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = idx; }
      }
    }
    if (bestD2 > 2025) return findNearestGlobal(x, z);
    _nearestRes.index = bestIdx; _nearestRes.distSq = bestD2; return _nearestRes;
  }

  function noiseHeight(x, z) {
    if (def.theme === 'city') return -0.25 + (fbmNoise2D(x * 0.008, z * 0.008, 2) - 0.5) * 0.35;
    if (def.theme === 'coastal') {
      const base = (fbmNoise2D(x * 0.0022, z * 0.0022, 4) - 0.42) * (def.terrainAmp * 2.2);
      const seaSlope = x > maxX - 180 ? smoothstep(maxX - 180, maxX + 120, x) * -10 : 0;
      const hillSide = x < minX + 120 ? smoothstep(minX + 120, minX - 450, x) * 55 : 0;
      const outer = smoothstep(550, 1200, Math.hypot(x - center.x, z - center.z)) * (x < maxX + 20 ? 35 : -4);
      return base + seaSlope + hillSide + outer * 0.5;
    }
    const n1 = fbmNoise2D(x * 0.0018, z * 0.0018, 4), n2 = fbmNoise2D(x * 0.006 + 17.3, z * 0.006 - 9.1, 3);
    return (n1 - 0.38) * (def.terrainAmp * 2.0) + (n2 - 0.5) * 16 + smoothstep(420, 1250, Math.hypot(x - center.x, z - center.z)) * 165;
  }

  function terrainHeight(x, z) {
    const res = findNearestGlobal(x, z), smp = samples[res.index], dist = Math.sqrt(res.distSq);
    const lat = (x - smp.pos.x) * smp.right.x + (z - smp.pos.z) * smp.right.z;
    const clampedLat = Math.max(-maxB, Math.min(maxB, lat));
    const roadH = smp.pos.y + smp.right.y * clampedLat - 0.30;
    const d = Math.max(dist, Math.abs(lat));
    const farT = smoothstep(wallOffset + 1.5, wallOffset + 85, d);
    const normalH = roadH * (1 - farT) + noiseHeight(x, z) * farT;
    const recess = 1 - smoothstep(wallOffset + 1.5, wallOffset + 5.5, d);
    const bankClear = Math.abs(smp.right.y) * Math.max(0, maxB - Math.abs(lat));
    return normalH - (0.85 + bankClear) * recess;
  }

  const _tmpNormal = new THREE.Vector3(), _projNormal = new THREE.Vector3(), _projRight = new THREE.Vector3();
  const _projScratch = { index: 0, s: 0, lateral: 0, surface: 'asphalt', height: 0, normal: _projNormal, sample: null };
  const _groundScratch = { height: 0, normal: _projNormal, surface: 'asphalt', mu: 1, lateral: 0, index: 0, s: 0, wallOffset, sample: null };

  function terrainNormal(x, z, out = _tmpNormal) {
    const e = 0.8;
    return out.set(terrainHeight(x - e, z) - terrainHeight(x + e, z), 2 * e, terrainHeight(x, z - e) - terrainHeight(x, z + e)).normalize();
  }

  function _projectCore(x, z, hintIndex, outNormal) {
    const idx = (hintIndex >= 0 && hintIndex < sampleCount ? findNearestLocal(x, z, hintIndex, 30) : findNearestGlobal(x, z)).index;
    const smp = samples[idx], prevIdx = idx === 0 ? sampleCount - 1 : idx - 1, nextIdx = idx + 1 === sampleCount ? 0 : idx + 1;
    const pP = samples[prevIdx].pos, pC = smp.pos, pN = samples[nextIdx].pos;

    const ax = pC.x - pP.x, az = pC.z - pP.z;
    const tA = Math.max(0, Math.min(1, ((x - pP.x) * ax + (z - pP.z) * az) / (ax * ax + az * az || 1)));
    const bx = pN.x - pC.x, bz = pN.z - pC.z;
    const tB = Math.max(0, Math.min(1, ((x - pC.x) * bx + (z - pC.z) * bz) / (bx * bx + bz * bz || 1)));
    const dAx = x - (pP.x + ax * tA), dAz = z - (pP.z + az * tA);
    const dBx = x - (pC.x + bx * tB), dBz = z - (pC.z + bz * tB);
    const usePrev = (dAx * dAx + dAz * dAz) < (dBx * dBx + dBz * dBz);

    let i0 = usePrev ? prevIdx : idx, i1 = usePrev ? idx : nextIdx, frac = usePrev ? tA : tB;
    let s0 = samples[i0], s1 = samples[i1];
    let cx = s0.pos.x + (s1.pos.x - s0.pos.x) * frac, cy = s0.pos.y + (s1.pos.y - s0.pos.y) * frac, cz = s0.pos.z + (s1.pos.z - s0.pos.z) * frac;
    let rx = s0.right.x + (s1.right.x - s0.right.x) * frac, ry = s0.right.y + (s1.right.y - s0.right.y) * frac, rz = s0.right.z + (s1.right.z - s0.right.z) * frac;
    let lateral = ((x - cx) * rx + (z - cz) * rz) / (rx * rx + rz * rz || 1), absLat = Math.abs(lateral);

    // Outside asphalt/curb, transition smoothly to C0 cross-section ray-bracket projection to eliminate inside-curve chord sawtooth on steep banked verges
    if (absLat > halfWidth + 1.5) {
      const dC = (x - smp.pos.x) * smp.right.z - (z - smp.pos.z) * smp.right.x;
      let rI0 = i0, rI1 = i1, rFrac = frac;
      if (dC >= -1e-6) {
        let cur = idx, d0 = dC;
        for (let step = 0; step < 4; step++) {
          const nxt = cur + 1 === sampleCount ? 0 : cur + 1;
          const sp = samples[nxt];
          const d1 = (x - sp.pos.x) * sp.right.z - (z - sp.pos.z) * sp.right.x;
          if (d1 <= 0 || step === 3) { rI0 = cur; rI1 = nxt; rFrac = d0 - d1 > 1e-4 ? Math.max(0, Math.min(1, d0 / (d0 - d1))) : 0; break; }
          cur = nxt; d0 = d1;
        }
      } else {
        let cur = idx, d1 = dC;
        for (let step = 0; step < 4; step++) {
          const prv = cur === 0 ? sampleCount - 1 : cur - 1;
          const sp = samples[prv];
          const d0 = (x - sp.pos.x) * sp.right.z - (z - sp.pos.z) * sp.right.x;
          if (d0 >= 0 || step === 3) { rI0 = prv; rI1 = cur; rFrac = d0 - d1 > 1e-4 ? Math.max(0, Math.min(1, d0 / (d0 - d1))) : 1; break; }
          cur = prv; d1 = d0;
        }
      }
      const wRay = smoothstep(halfWidth + 1.5, rOut, absLat);
      if (wRay >= 1) {
        i0 = rI0; i1 = rI1; frac = rFrac; s0 = samples[i0]; s1 = samples[i1];
        cx = s0.pos.x + (s1.pos.x - s0.pos.x) * frac; cy = s0.pos.y + (s1.pos.y - s0.pos.y) * frac; cz = s0.pos.z + (s1.pos.z - s0.pos.z) * frac;
        rx = s0.right.x + (s1.right.x - s0.right.x) * frac; ry = s0.right.y + (s1.right.y - s0.right.y) * frac; rz = s0.right.z + (s1.right.z - s0.right.z) * frac;
        lateral = ((x - cx) * rx + (z - cz) * rz) / (rx * rx + rz * rz || 1); absLat = Math.abs(lateral);
      } else if (wRay > 0) {
        const rs0 = samples[rI0], rs1 = samples[rI1];
        const rcx = rs0.pos.x + (rs1.pos.x - rs0.pos.x) * rFrac, rcy = rs0.pos.y + (rs1.pos.y - rs0.pos.y) * rFrac, rcz = rs0.pos.z + (rs1.pos.z - rs0.pos.z) * rFrac;
        const rrx = rs0.right.x + (rs1.right.x - rs0.right.x) * rFrac, rry = rs0.right.y + (rs1.right.y - rs0.right.y) * rFrac, rrz = rs0.right.z + (rs1.right.z - rs0.right.z) * rFrac;
        cx += (rcx - cx) * wRay; cy += (rcy - cy) * wRay; cz += (rcz - cz) * wRay;
        rx += (rrx - rx) * wRay; ry += (rry - ry) * wRay; rz += (rrz - rz) * wRay;
        lateral = ((x - cx) * rx + (z - cz) * rz) / (rx * rx + rz * rz || 1); absLat = Math.abs(lateral);
      }
    }

    const hasCurb = lateral < 0 ? s0.curbLeft : s0.curbRight;
    const surface = absLat <= halfWidth ? 'asphalt' : hasCurb && absLat <= halfWidth + curbW ? 'curb' : absLat <= rOut ? 'runoff' : 'grass';

    let s = (i0 + frac) * ds;
    if (s < 0) s += totalLength; else if (s >= totalLength) s -= totalLength;

    const clampedLat = Math.max(-maxB, Math.min(maxB, lateral));
    const dy = getCrossSectionOffset(absLat, hasCurb, s);
    const shoulderH = cy + ry * clampedLat + dy;
    let height = shoulderH;
    const farT = absLat > wallOffset + 1.5 ? smoothstep(wallOffset + 1.5, wallOffset + 85, absLat) : 0;
    if (farT > 0) height = shoulderH * (1 - farT) + noiseHeight(x, z) * farT;

    const normal = outNormal || _projNormal;
    normal.lerpVectors(s0.normal, s1.normal, frac).normalize();
    _projRight.set(rx, ry, rz).normalize();
    const tilt = getCrossSectionNormalTilt(absLat, hasCurb);
    const dLat = (lateral >= 0 ? 1 : -1) * tilt;
    const unbankT = absLat > maxB - 0.4 ? smoothstep(maxB - 0.4, maxB + 0.6, absLat) : 0;
    const latShift = -dLat + ry * unbankT;
    if (latShift !== 0) normal.addScaledVector(_projRight, latShift).normalize();
    if (farT > 0) normal.lerp(terrainNormal(x, z), farT).normalize();

    _projScratch.index = idx; _projScratch.s = s; _projScratch.lateral = lateral;
    _projScratch.surface = surface; _projScratch.height = height; _projScratch.normal = normal; _projScratch.sample = smp;
    return _projScratch;
  }

  function project(pos, hintIndex = -1, outNormal = null) {
    const p = _projectCore(pos.x, pos.z, hintIndex, outNormal);
    return { index: p.index, s: p.s, lateral: p.lateral, surface: p.surface, height: p.height, normal: p.normal, sample: p.sample, wallOffset };
  }

  function getGroundAt(x, z, hintIndex = -1, wetFactor = 0, outNormal = null) {
    const p = _projectCore(x, z, hintIndex, outNormal);
    const mu = (SURFACE_MU[p.surface] ?? 0.55) * (wetFactor > 0 ? 1 - 0.22 * wetFactor : 1);
    _groundScratch.height = p.height;
    _groundScratch.normal = p.normal;
    _groundScratch.surface = p.surface;
    _groundScratch.mu = mu;
    _groundScratch.lateral = p.lateral;
    _groundScratch.index = p.index;
    _groundScratch.s = p.s;
    _groundScratch.sample = p.sample;
    return _groundScratch;
  }

  function getSampleAtS(s) {
    let w = s % totalLength; if (w < 0) w += totalLength;
    return samples[Math.floor(w / ds) % sampleCount];
  }

  function getStartGridSlot(slotIndex) {
    const row = Math.floor(slotIndex / 2), col = slotIndex % 2 === 0 ? -1 : 1;
    const s = totalLength - 14 - row * 9.5, smp = getSampleAtS(s), lateral = col * 3.1;
    const pos = smp.pos.clone().addScaledVector(smp.right, lateral);
    pos.y = smp.pos.y + smp.right.y * lateral + 0.81;
    return { pos, tangent: smp.tangent.clone(), normal: smp.normal.clone(), s, lateral, index: smp.index };
  }

  const _cornerOut = { dir: 1, severity: 1, label: '', gear: 4, dist: 0 };
  const LABELS_L = ['', '左中弯', '急左弯', '发卡左弯'], LABELS_R = ['', '右中弯', '急右弯', '发卡右弯'];
  function getUpcomingCorner(s, speedMs = 40) {
    let w = s % totalLength; if (w < 0) w += totalLength;
    const baseIdx = Math.floor(w / ds) % sampleCount;
    const minSteps = Math.max(1, Math.round(35 / ds));
    const maxSteps = Math.max(minSteps + 1, Math.round(Math.min(185, 55 + Math.max(0, speedMs) * 2.2) / ds));
    let peakAbsK = 0, peakK = 0, peakStep = minSteps;
    for (let st = minSteps; st <= maxSteps; st++) {
      const k = samples[(baseIdx + st) % sampleCount].curvature, ak = Math.abs(k);
      if (ak > peakAbsK) { peakAbsK = ak; peakK = k; peakStep = st; }
    }
    if (peakAbsK <= 1 / 115) return null;
    const sev = peakAbsK > 1 / 42 ? 3 : peakAbsK > 1 / 64 ? 2 : 1;
    _cornerOut.dir = peakK > 0 ? -1 : 1; _cornerOut.severity = sev;
    _cornerOut.label = peakK > 0 ? LABELS_L[sev] : LABELS_R[sev];
    _cornerOut.gear = sev === 3 ? 2 : sev === 2 ? 3 : 4;
    _cornerOut.dist = Math.round(peakStep * ds);
    return _cornerOut;
  }

  return {
    def, curve, samples, sampleCount, ds, totalLength, halfWidth, runoff, wallOffset,
    bounds: { minX, maxX, minZ, maxZ, minY, maxY, center },
    getCrossSectionOffset, getCrossSectionNormalTilt,
    terrainHeight, terrainNormal, project, getGroundAt, getSampleAtS, getStartGridSlot, getUpcomingCorner,
  };
}
