import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createTrackData, smoothstep } from './trackMath.js';
import { createGrassSurfaceMaterial } from './terrain.js';

const REFLECTION_LAYER = 1;
const TRACK_SECTORS = 6;

function computeSectorRanges(sampleCount, numSectors = TRACK_SECTORS) {
  const bounds = [0];
  for (let s = 1; s < numSectors; s++) {
    // Align interior boundaries to even sample indices so step=2 loop meshes match seamlessly
    bounds.push(Math.floor((s * sampleCount) / numSectors) & ~1);
  }
  bounds.push(sampleCount);
  const ranges = [];
  for (let s = 0; s < numSectors; s++) {
    if (bounds[s + 1] > bounds[s]) ranges.push([bounds[s], bounds[s + 1]]);
  }
  return ranges;
}

function sectorOfSample(i, ranges) {
  for (let s = 0; s < ranges.length; s++) {
    if (i < ranges[s][1]) return s;
  }
  return ranges.length - 1;
}

function buildRibbon(samples, sampleCount, getLR, uvLenScale, step = 1, worldUvDiv = 0, iStart = 0, iEnd = sampleCount) {
  const idxs = [];
  for (let i = iStart; i < iEnd; i += step) idxs.push(i);
  idxs.push(iEnd % sampleCount);
  const count = idxs.length;
  const pos = new Float32Array(count * 6), norm = new Float32Array(count * 6);
  const uv = new Float32Array(count * 4), idx = new Uint32Array((count - 1) * 6);

  for (let k = 0; k < count; k++) {
    const si = idxs[k], s = samples[si], [lO, rO, yL = 0, yR = 0] = getLR(s, si);
    const p = k * 6, u = k * 4;
    pos[p] = s.pos.x + s.right.x * lO; pos[p + 1] = s.pos.y + s.right.y * lO + yL; pos[p + 2] = s.pos.z + s.right.z * lO;
    pos[p + 3] = s.pos.x + s.right.x * rO; pos[p + 4] = s.pos.y + s.right.y * rO + yR; pos[p + 5] = s.pos.z + s.right.z * rO;
    norm[p] = norm[p + 3] = s.normal.x; norm[p + 1] = norm[p + 4] = s.normal.y; norm[p + 2] = norm[p + 5] = s.normal.z;
    if (worldUvDiv > 0) {
      uv[u] = pos[p] / worldUvDiv; uv[u + 1] = pos[p + 2] / worldUvDiv;
      uv[u + 2] = pos[p + 3] / worldUvDiv; uv[u + 3] = pos[p + 5] / worldUvDiv;
    } else {
      const v = (k === count - 1 ? iEnd : si) * uvLenScale;
      uv[u] = 0; uv[u + 1] = v; uv[u + 2] = 1; uv[u + 3] = v;
    }
  }
  for (let k = 0; k < count - 1; k++) {
    const a = k * 2, o = k * 6;
    idx[o] = a; idx[o + 1] = a + 1; idx[o + 2] = a + 2;
    idx[o + 3] = a + 1; idx[o + 4] = a + 3; idx[o + 5] = a + 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

function buildRoadWithGroove(samples, sampleCount, halfWidth, ds, iStart = 0, iEnd = sampleCount) {
  const cols = [0, 0.10, 0.28, 0.5, 0.72, 0.90, 1.0], nc = cols.length;
  const segCount = iEnd - iStart, rows = segCount + 1;
  const tileM = 4.5, uSpan = (halfWidth * 2) / tileM, vStep = ds / tileM;
  const pos = new Float32Array(rows * nc * 3), norm = new Float32Array(rows * nc * 3);
  const col = new Float32Array(rows * nc * 3), uv = new Float32Array(rows * nc * 2);
  const edgeAttr = new Float32Array(rows * nc);
  const trackUAttr = new Float32Array(rows * nc);
  const idx = new Uint32Array(segCount * (nc - 1) * 6);

  for (let r = 0; r < rows; r++) {
    const i = iStart + r, si = i % sampleCount, s = samples[si];
    for (let c = 0; c < nc; c++) {
      const u = cols[c], lat = (u * 2 - 1) * halfWidth, vi = r * nc + c, p3 = vi * 3, u2 = vi * 2;
      pos[p3] = s.pos.x + s.right.x * lat; pos[p3 + 1] = s.pos.y + s.right.y * lat; pos[p3 + 2] = s.pos.z + s.right.z * lat;
      norm[p3] = s.normal.x; norm[p3 + 1] = s.normal.y; norm[p3 + 2] = s.normal.z;
      uv[u2] = u * uSpan; uv[u2 + 1] = i * vStep;
      // Outer-edge proximity (0 in center, 1 at asphalt edge) for organic dirt/gravel bleed
      edgeAttr[vi] = THREE.MathUtils.clamp((Math.abs(u - 0.5) - 0.34) / 0.16, 0, 1);
      trackUAttr[vi] = u;
      // Clean initial asphalt surface (zero pre-baked racing-line rubber darkening); subtle dusty outer edges only
      const dust = (c === 0 || c === nc - 1) ? 0.11 : (c === 1 || c === nc - 2) ? 0.038 : 0;
      const sh = THREE.MathUtils.clamp(1.0 + dust * 0.34, 0.94, 1.05);
      col[p3] = sh * (1 + dust * 0.65); col[p3 + 1] = sh * (1 + dust * 0.32); col[p3 + 2] = sh * (1 - dust * 0.34);
    }
  }
  let io = 0;
  for (let r = 0; r < segCount; r++) for (let c = 0; c < nc - 1; c++) {
    const a = r * nc + c, b = a + 1, cc = a + nc, d = cc + 1;
    idx[io++] = a; idx[io++] = b; idx[io++] = cc; idx[io++] = b; idx[io++] = d; idx[io++] = cc;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aEdge', new THREE.BufferAttribute(edgeAttr, 1));
  geo.setAttribute('aTrackU', new THREE.BufferAttribute(trackUAttr, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

function buildCurbGeometriesBySector(samples, sampleCount, halfWidth, curbW, getCrossSectionOffset, getCrossSectionNormalTilt, ranges) {
  const buckets = ranges.map(() => ({ pos: [], norm: [], uv: [], idx: [], vCnt: 0 }));
  const uProf = [0.0, 0.11, 0.22, 0.52, 0.82, 0.91, 1.0];
  const profDy = uProf.map((u) => getCrossSectionOffset(halfWidth + u * curbW, true, 0));
  const profTilt = uProf.map((u) => getCrossSectionNormalTilt(halfWidth + u * curbW, true));
  const nc = uProf.length + 1; // +1 outer vertical tuck skirt into runoff
  const tmpN = new THREE.Vector3();

  const pushVert = (bk, x, y, z, nx, ny, nz, u, v) => {
    bk.pos.push(x, y, z); bk.norm.push(nx, ny, nz); bk.uv.push(u, v);
    return bk.vCnt++;
  };

  const pushRow = (bk, smp, side, uVal) => {
    const rowStart = bk.vCnt;
    for (let c = 0; c < uProf.length; c++) {
      const u = uProf[c], off = side * (halfWidth + u * curbW), dy = profDy[c];
      tmpN.copy(smp.normal).addScaledVector(smp.right, -side * profTilt[c]).normalize();
      pushVert(
        bk,
        smp.pos.x + smp.right.x * off, smp.pos.y + smp.right.y * off + dy, smp.pos.z + smp.right.z * off,
        tmpN.x, tmpN.y, tmpN.z, uVal, u
      );
    }
    const outOff = side * (halfWidth + curbW);
    pushVert(
      bk,
      smp.pos.x + smp.right.x * outOff, smp.pos.y + smp.right.y * outOff - 0.036, smp.pos.z + smp.right.z * outOff,
      smp.right.x * side, smp.right.y * side, smp.right.z * side, uVal, 1.0
    );
    return rowStart;
  };

  const pushCap = (bk, smp, side, isStart, uVal) => {
    const tSign = isStart ? -1 : 1;
    const nx = smp.tangent.x * tSign, ny = smp.tangent.y * tSign, nz = smp.tangent.z * tSign;
    const midOff = side * (halfWidth + curbW * 0.5);
    const base = pushVert(
      bk,
      smp.pos.x + smp.right.x * midOff, smp.pos.y + smp.right.y * midOff - 0.032, smp.pos.z + smp.right.z * midOff,
      nx, ny, nz, uVal, 0.5
    );
    const ring = [];
    for (let c = 0; c < uProf.length; c++) {
      const u = uProf[c], off = side * (halfWidth + u * curbW), dy = profDy[c];
      ring.push(pushVert(
        bk,
        smp.pos.x + smp.right.x * off, smp.pos.y + smp.right.y * off + dy, smp.pos.z + smp.right.z * off,
        nx, ny, nz, uVal, u
      ));
    }
    const flip = (side > 0) === isStart;
    for (let c = 0; c < ring.length - 1; c++) {
      if (flip) bk.idx.push(base, ring[c + 1], ring[c]);
      else bk.idx.push(base, ring[c], ring[c + 1]);
    }
  };

  for (const side of [-1, 1]) {
    const hasAt = (k) => (side < 0 ? samples[k].curbLeft : samples[k].curbRight);
    let uRun = 0;
    for (let i = 0; i < sampleCount; i++) {
      if (!hasAt(i)) continue;
      const bk = buckets[sectorOfSample(i, ranges)];
      const s0 = samples[i], s1 = samples[(i + 1) % sampleCount];
      const prevOn = hasAt((i - 1 + sampleCount) % sampleCount);
      const nextOn = hasAt((i + 1) % sampleCount);
      if (!prevOn) uRun = 0;
      // 4 blocks per 512x512 square DataTexture (128px/block) -> 0.32 U/sample preserves exact 1.5625m FIA block length
      const u1 = uRun + 0.32;
      const r0 = pushRow(bk, s0, side, uRun);
      const r1 = pushRow(bk, s1, side, u1);
      for (let c = 0; c < nc - 1; c++) {
        const a = r0 + c, b = a + 1, cc = r1 + c, d = cc + 1;
        if (side > 0) bk.idx.push(a, b, cc, b, d, cc);
        else bk.idx.push(a, cc, b, b, cc, d);
      }
      if (!prevOn) pushCap(bk, s0, side, true, uRun);
      if (!nextOn) pushCap(bk, s1, side, false, u1);
      uRun = u1;
    }
  }
  return buckets.map((bk) => {
    if (!bk.vCnt) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(bk.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(bk.norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(bk.uv, 2));
    geo.setIndex(bk.idx);
    geo.computeBoundingSphere();
    return geo;
  });
}

function buildVergeGeo(trackData, iStart = 0, iEnd = trackData.sampleCount) {
  const {
    def, samples, sampleCount, halfWidth, runoff, wallOffset,
    getGroundAt, getCrossSectionNormalTilt, terrainHeight, terrainNormal,
  } = trackData;
  const rOut = halfWidth + runoff;
  const maxB = rOut + 6.0;
  const isCity = def.theme === 'city', isCoastal = def.theme === 'coastal', isAlpine = def.theme === 'alpine';
  const uvDiv = isCity ? 45 : 7.0;

  // 9 symmetric columns across the 24cm verge slope (-33% tris, <=5.6mm max deviation, bit-exact linear aSeam)
  const colLats = [
    rOut - 0.05, rOut, rOut + 0.9, rOut + 2.4, rOut + 3.9, rOut + 4.8,
  ];
  if (maxB > rOut + 4.85 && maxB < wallOffset + 1.15) colLats.push(maxB);
  colLats.push(wallOffset + 1.2, wallOffset + 3.8);

  const nc = colLats.length, segCount = iEnd - iStart, rows = segCount + 1, sideVerts = rows * nc;
  const totalVerts = sideVerts * 2, totalIdx = segCount * (nc - 1) * 6 * 2;
  const pos = new Float32Array(totalVerts * 3), norm = new Float32Array(totalVerts * 3);
  const col = new Float32Array(totalVerts * 3), uv = new Float32Array(totalVerts * 2);
  const seamAttr = new Float32Array(totalVerts);
  const idx = new Uint32Array(totalIdx);

  const cTmp = new THREE.Color(), rock = new THREE.Color('#beb6aa');
  const sand = new THREE.Color('#f0dfc2'), dryGrass = new THREE.Color('#ebe2c2');
  const lushGrass = new THREE.Color('#ced8be'), hillGrass = new THREE.Color('#b4c4a4');
  const tmpN = new THREE.Vector3();

  let io = 0;
  const sides = [-1, 1];
  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const side = sides[sIdx], vOff = sIdx * sideVerts;
    for (let r = 0; r < rows; r++) {
      const si = (iStart + r) % sampleCount, s = samples[si];
      const rOutLat = side * rOut;
      const rOutY = getGroundAt(s.pos.x + s.right.x * rOutLat, s.pos.z + s.right.z * rOutLat, si).height;
      for (let c = 0; c < nc; c++) {
        const absLat = colLats[c], lat = side * absLat;
        const clampedLat = Math.max(-maxB, Math.min(maxB, lat));
        const wx = s.pos.x + s.right.x * lat, wz = s.pos.z + s.right.z * lat;
        const baseY = s.pos.y + s.right.y * clampedLat;
        let wy;
        if (c === 0) {
          wy = rOutY - 0.008;
        } else if (c === 1) {
          wy = rOutY;
        } else if (c === nc - 1) {
          const farLat = side * (wallOffset + 14.0);
          const farX = s.pos.x + s.right.x * farLat, farZ = s.pos.z + s.right.z * farLat;
          wy = Math.min(baseY - 0.83, terrainHeight(wx, wz) - 1.25, terrainHeight(farX, farZ) - 0.65);
        } else {
          wy = getGroundAt(wx, wz, si).height;
        }

        if (c === nc - 1) {
          terrainNormal(wx, wz, tmpN);
        } else {
          const tilt = getCrossSectionNormalTilt(absLat, false);
          const dLat = side * tilt;
          const unbankT = absLat > maxB - 0.4 ? smoothstep(maxB - 0.4, maxB + 0.6, absLat) : 0;
          tmpN.copy(s.normal).addScaledVector(s.right, -dLat + s.right.y * unbankT).normalize();
        }

        const vi = vOff + r * nc + c, p3 = vi * 3, u2 = vi * 2;
        pos[p3] = wx; pos[p3 + 1] = wy; pos[p3 + 2] = wz;
        norm[p3] = tmpN.x; norm[p3 + 1] = tmpN.y; norm[p3 + 2] = tmpN.z;
        uv[u2] = wx / uvDiv; uv[u2 + 1] = wz / uvDiv;
        // Linear 5.0m transition width (1.0 at rOut -> 0.0 at rOut + 5.0m) for multi-scale FBM organic meander
        seamAttr[vi] = isCity ? 0 : (absLat <= rOut ? 1.0 : Math.max(0, 1.0 - (absLat - rOut) / 5.0));

        if (isAlpine) {
          cTmp.set(wy > 38 ? '#bcc8b0' : '#acc0a2');
          if (wy > 64) cTmp.lerp(rock, Math.min(1, (wy - 64) / 24));
        } else if (isCoastal) {
          const patch = 0.5 + 0.32 * Math.sin(wx * 0.017 + wz * 0.011) * Math.cos(wz * 0.019 - wx * 0.009)
            + 0.18 * Math.sin(wx * 0.047 - wz * 0.039);
          const tSand = smoothstep(-1.1, 0.9, wy + (patch - 0.5) * 0.7);
          const tHill = smoothstep(2.4, 9.5, wy);
          cTmp.copy(sand).lerp(dryGrass, tSand);
          cTmp.lerp(lushGrass, smoothstep(0.28, 0.78, patch) * tSand);
          cTmp.lerp(hillGrass, tHill * 0.62);
          const vergeWarp = Math.sin(wx * 0.052 + wz * 0.037) * 2.0 + Math.cos(wz * 0.068 - wx * 0.041) * 1.3;
          const nearRunoff = 1 - smoothstep(rOut - 0.5, rOut + 6.5, absLat + vergeWarp);
          if (nearRunoff > 0.001) cTmp.lerp(sand, nearRunoff * 0.28);
        } else {
          cTmp.set('#30343a');
        }
        const vMod = 0.94 + 0.08 * Math.sin(wx * 0.031) * Math.cos(wz * 0.027) + 0.04 * Math.sin(wx * 0.083 + wz * 0.071);
        col[p3] = Math.min(1, cTmp.r * vMod);
        col[p3 + 1] = Math.min(1, cTmp.g * vMod);
        col[p3 + 2] = Math.min(1, cTmp.b * vMod);
      }
    }
    for (let r = 0; r < segCount; r++) {
      for (let c = 0; c < nc - 1; c++) {
        const a = vOff + r * nc + c, b = a + 1, cc = a + nc, d = cc + 1;
        if (side > 0) {
          idx[io++] = a; idx[io++] = b; idx[io++] = cc;
          idx[io++] = b; idx[io++] = d; idx[io++] = cc;
        } else {
          idx[io++] = a; idx[io++] = cc; idx[io++] = b;
          idx[io++] = b; idx[io++] = cc; idx[io++] = d;
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aSeam', new THREE.BufferAttribute(seamAttr, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

function buildWallGeo(samples, sampleCount, offset, height, thick, maxB, yOff = -0.30, step = 2, iStart = 0, iEnd = sampleCount) {
  const idxs = [];
  for (let i = iStart; i < iEnd; i += step) idxs.push(i);
  idxs.push(iEnd % sampleCount);
  const count = idxs.length, sign = Math.sign(offset), outOff = offset + sign * thick;
  const clampedIn = Math.max(-maxB, Math.min(maxB, offset));
  const clampedOut = Math.max(-maxB, Math.min(maxB, outOff));
  // 6 split vertices per cross-section (2 inner, 2 top, 2 outer) for crisp 90-deg hard-edge normals
  // Prevents vertical inner wall normals from averaging 45-deg skyward and turning blue from sky IBL!
  const pos = new Float32Array(count * 18);
  const norm = new Float32Array(count * 18);
  const uv = new Float32Array(count * 12);
  const idx = new Uint32Array((count - 1) * 18);

  for (let k = 0; k < count; k++) {
    const si = idxs[k], s = samples[si], p = k * 18, u = k * 12;
    const ix = s.pos.x + s.right.x * offset, iy = s.pos.y + s.right.y * clampedIn + yOff, iz = s.pos.z + s.right.z * offset;
    const ox = s.pos.x + s.right.x * outOff, oy = s.pos.y + s.right.y * clampedOut + yOff, oz = s.pos.z + s.right.z * outOff;
    const hx = s.right.x * sign, hz = s.right.z * sign;
    const hLen = Math.hypot(hx, hz) || 1;
    const outNx = hx / hLen, outNz = hz / hLen;
    const inNx = -outNx, inNz = -outNz;

    // Face 0: inner vertical face (pointing horizontally toward track)
    pos[p] = ix; pos[p + 1] = iy; pos[p + 2] = iz;
    pos[p + 3] = ix; pos[p + 4] = iy + height; pos[p + 5] = iz;
    norm[p] = inNx; norm[p + 1] = 0; norm[p + 2] = inNz;
    norm[p + 3] = inNx; norm[p + 4] = 0; norm[p + 5] = inNz;
    // Face 1: top horizontal cap (pointing straight up)
    pos[p + 6] = ix; pos[p + 7] = iy + height; pos[p + 8] = iz;
    pos[p + 9] = ox; pos[p + 10] = oy + height; pos[p + 11] = oz;
    norm[p + 6] = 0; norm[p + 7] = 1; norm[p + 8] = 0;
    norm[p + 9] = 0; norm[p + 10] = 1; norm[p + 11] = 0;
    // Face 2: outer vertical face (pointing horizontally away from track)
    pos[p + 12] = ox; pos[p + 13] = oy + height; pos[p + 14] = oz;
    pos[p + 15] = ox; pos[p + 16] = oy; pos[p + 17] = oz;
    norm[p + 12] = outNx; norm[p + 13] = 0; norm[p + 14] = outNz;
    norm[p + 15] = outNx; norm[p + 16] = 0; norm[p + 17] = outNz;

    const vc = (k === count - 1 ? iEnd : si) * 0.45;
    // Inner/outer vertical faces map full [0..1] (crisp red/white safety strip along upper rail); top cap uses clean steel band
    uv[u] = vc; uv[u + 1] = 0; uv[u + 2] = vc; uv[u + 3] = 1;
    uv[u + 4] = vc; uv[u + 5] = 0.46; uv[u + 6] = vc; uv[u + 7] = 0.56;
    uv[u + 8] = vc; uv[u + 9] = 1; uv[u + 10] = vc; uv[u + 11] = 0;
  }
  let io = 0;
  for (let k = 0; k < count - 1; k++) {
    const a = k * 6, b = a + 6;
    for (let f = 0; f < 3; f++) {
      const o = f * 2;
      if (sign > 0) {
        idx[io++] = a + o; idx[io++] = a + o + 1; idx[io++] = b + o;
        idx[io++] = b + o; idx[io++] = a + o + 1; idx[io++] = b + o + 1;
      } else {
        idx[io++] = a + o; idx[io++] = b + o; idx[io++] = a + o + 1;
        idx[io++] = b + o; idx[io++] = b + o + 1; idx[io++] = a + o + 1;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

function buildWallBaseSectors(samples, sampleCount, offset, thick, terrainHeight, maxB, yTopOff, step, ranges) {
  const idxs = [];
  for (let i = 0; i < sampleCount; i += step) idxs.push(i);
  idxs.push(0);
  const count = idxs.length, sign = Math.sign(offset);
  const inOff = offset + sign * 0.02, outOff = offset + sign * (thick + 0.05);
  const clampedOff = Math.max(-maxB, Math.min(maxB, offset));
  const uWidth = Math.max(0.25, (thick + 0.05) * 0.5);
  const pos = new Float32Array(count * 12), uv = new Float32Array(count * 8), idx = new Uint32Array((count - 1) * 18);

  for (let k = 0; k < count; k++) {
    const si = idxs[k], s = samples[si], p = k * 12, u = k * 8;
    const ix = s.pos.x + s.right.x * inOff, iz = s.pos.z + s.right.z * inOff;
    const ox = s.pos.x + s.right.x * outOff, oz = s.pos.z + s.right.z * outOff;
    const yTop = s.pos.y + s.right.y * clampedOff + yTopOff;
    const yBot = Math.min(yTop - 0.55, Math.min(terrainHeight(ix, iz), terrainHeight(ox, oz)) - 1.6);
    pos[p] = ix; pos[p + 1] = yBot; pos[p + 2] = iz;
    pos[p + 3] = ix; pos[p + 4] = yTop; pos[p + 5] = iz;
    pos[p + 6] = ox; pos[p + 7] = yTop; pos[p + 8] = oz;
    pos[p + 9] = ox; pos[p + 10] = yBot; pos[p + 11] = oz;
    const vc = (k === count - 1 ? sampleCount : si) * 0.25;
    const uSide = Math.max(0.5, (yTop - yBot) * 0.35);
    uv[u] = vc; uv[u + 1] = 0;
    uv[u + 2] = vc; uv[u + 3] = uSide;
    uv[u + 4] = vc; uv[u + 5] = uSide + uWidth;
    uv[u + 6] = vc; uv[u + 7] = uSide * 2 + uWidth;
  }
  let io = 0;
  for (let k = 0; k < count - 1; k++) {
    const a = k * 4, b = a + 4;
    for (let f = 0; f < 3; f++) {
      if (sign > 0) {
        idx[io++] = a + f; idx[io++] = a + f + 1; idx[io++] = b + f;
        idx[io++] = b + f; idx[io++] = a + f + 1; idx[io++] = b + f + 1;
      } else {
        idx[io++] = a + f; idx[io++] = b + f; idx[io++] = a + f + 1;
        idx[io++] = b + f; idx[io++] = b + f + 1; idx[io++] = a + f + 1;
      }
    }
  }
  // Compute full-loop vertex normals BEFORE slicing so sector boundaries have zero shading seam
  const fullGeo = new THREE.BufferGeometry();
  fullGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  fullGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  fullGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  fullGeo.computeVertexNormals();
  const fullNorm = fullGeo.attributes.normal.array;

  const sectorGeos = ranges.map(([iStart, iEnd], sIdx) => {
    const kStart = Math.floor(iStart / step);
    const kEnd = sIdx === ranges.length - 1 ? count - 1 : Math.floor(iEnd / step);
    const sCount = kEnd - kStart + 1;
    const sPos = pos.slice(kStart * 12, (kEnd + 1) * 12);
    const sNorm = fullNorm.slice(kStart * 12, (kEnd + 1) * 12);
    const sUv = uv.slice(kStart * 8, (kEnd + 1) * 8);
    const sIdxArr = new Uint32Array((sCount - 1) * 18);
    let sio = 0;
    for (let k = 0; k < sCount - 1; k++) {
      const a = k * 4, b = a + 4;
      for (let f = 0; f < 3; f++) {
        if (sign > 0) {
          sIdxArr[sio++] = a + f; sIdxArr[sio++] = a + f + 1; sIdxArr[sio++] = b + f;
          sIdxArr[sio++] = b + f; sIdxArr[sio++] = a + f + 1; sIdxArr[sio++] = b + f + 1;
        } else {
          sIdxArr[sio++] = a + f; sIdxArr[sio++] = b + f; sIdxArr[sio++] = a + f + 1;
          sIdxArr[sio++] = b + f; sIdxArr[sio++] = b + f + 1; sIdxArr[sio++] = a + f + 1;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(sNorm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(sUv, 2));
    g.setIndex(new THREE.BufferAttribute(sIdxArr, 1));
    g.computeBoundingSphere();
    return g;
  });
  fullGeo.dispose();
  return sectorGeos;
}

const mergeTwo = (g1, g2) => {
  const m = mergeGeometries([g1, g2], false);
  g1.dispose(); g2.dispose();
  m.computeBoundingSphere();
  return m;
};

export function buildTrack(def, textures, options = {}) {
  const trackData = createTrackData(def);
  const {
    samples, sampleCount, ds, halfWidth, runoff, wallOffset, totalLength,
    terrainHeight, getGroundAt, getCrossSectionOffset, getCrossSectionNormalTilt,
  } = trackData;
  const group = new THREE.Group(); group.name = `track_${def.id}`;
  const isRain = !!options.isRain;
  const sectorRanges = computeSectorRanges(sampleCount, TRACK_SECTORS);

  const roadSpecUniform = { value: isRain ? 1.28 : 0.86 };
  const roadRainUniform = { value: isRain ? 1.0 : 0.0 };
  const roadMat = new THREE.MeshStandardMaterial({
    color: isRain ? 0x8a929e : 0xd8d6d0,
    map: textures.asphaltColor,
    roughnessMap: isRain && textures.wetAsphaltRoughness ? textures.wetAsphaltRoughness : textures.asphaltRoughness,
    normalMap: textures.asphaltNormal,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughness: isRain ? 0.62 : 1.0,
    metalness: isRain ? 0.06 : 0.0,
    envMapIntensity: isRain ? 0.95 : 0.48,
    vertexColors: true,
  });
  roadMat.customProgramCacheKey = () => 'apex_road_mat_pbr_v10';
  roadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRoadSpecScale = roadSpecUniform;
    shader.uniforms.uRainWet = roadRainUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aEdge;
attribute float aTrackU;
varying float vEdge;
varying float vTrackU;
varying vec2 vRoadUv;
varying vec3 vRoadWp;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vEdge = aEdge;
vTrackU = aTrackU;
vRoadUv = uv;
vRoadWp = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uRoadSpecScale;
uniform float uRainWet;
varying float vEdge;
varying float vTrackU;
varying vec2 vRoadUv;
varying vec3 vRoadWp;
const mat2 kRoadRot = mat2( 0.80, -0.60, 0.60, 0.80 );
const mat2 kRoadRotInv = mat2( 0.80, 0.60, -0.60, 0.80 );
float roadH2( vec2 p ) { p = fract( p * vec2( 127.1, 311.7 ) ); p += dot( p, p + 34.5 ); return fract( p.x * p.y ); }
float roadN2( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( roadH2( i ), roadH2( i + vec2( 1.0, 0.0 ) ), f.x ),
              mix( roadH2( i + vec2( 0.0, 1.0 ) ), roadH2( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
float roadCrack( vec2 wp ) {
  vec2 warp = vec2( roadN2( wp * 0.22 ), roadN2( wp * 0.22 + vec2( 5.2, 1.3 ) ) ) - 0.5;
  vec2 p = wp * 0.34 + warp * 0.85;
  float r1 = abs( roadN2( p ) * 2.0 - 1.0 );
  float r2 = abs( roadN2( kRoadRot * p * 2.15 + vec2( 3.7, 9.1 ) ) * 2.0 - 1.0 );
  return min( r1, r2 + 0.015 );
}
void apexRoadMasks(
  out float patchN,
  out float tarCrack,
  out float rainPuddle,
  out float crackVal,
  out float crackFade
) {
  patchN = roadN2( vRoadWp.xz * 0.045 ) * 0.60 + roadN2( vRoadWp.xz * 0.16 + vec2( 3.1, 7.7 ) ) * 0.40;
  crackVal = roadCrack( vRoadWp.xz );
  crackFade = 1.0 - smoothstep( 24.0, 82.0, length( cameraPosition - vRoadWp ) );
  float seamNoise = roadN2( vRoadWp.xz * 0.18 + vec2( 1.4, 8.3 ) );
  float centerSeam = smoothstep( 0.0085, 0.002, abs( vTrackU - 0.5 + ( seamNoise - 0.5 ) * 0.005 ) ) * 0.26;
  tarCrack = clamp( ( smoothstep( 0.032, 0.007, crackVal ) * smoothstep( 0.48, 0.76, patchN ) * 0.72 + centerSeam ) * crackFade, 0.0, 1.0 );
  float pNoise = roadN2( vRoadWp.xz * 0.055 ) * 0.62 + roadN2( vRoadWp.xz * 0.17 + vec2( 4.2, 1.9 ) ) * 0.38;
  rainPuddle = smoothstep( 0.47, 0.70, pNoise + ( 0.06 - vEdge * 0.16 ) ) * uRainWet;
}`
      )
      .replace(
        '#include <map_fragment>',
        `float rPatchN, rTarCrack, rRainPuddle, rCrackVal, rCrackFade;
apexRoadMasks( rPatchN, rTarCrack, rRainPuddle, rCrackVal, rCrackFade );
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  vec2 roadMacroUv = kRoadRot * ( vMapUv * 0.17 ) + vec2( 0.37, 0.71 );
  float roadMacroLuma = dot( texture2D( map, roadMacroUv ).rgb, vec3( 0.3333 ) );
  float fineWear = roadN2( vRoadWp.xz * 0.85 );
  // Clean weathered asphalt aggregate patches & subtle micro-texture (zero static rubber stripes)
  sampledDiffuseColor.rgb *= clamp( 0.92 + ( rPatchN - 0.5 ) * 0.22 + ( roadMacroLuma - 0.14 ) * 0.95 + ( fineWear - 0.5 ) * 0.06, 0.78, 1.16 );
  sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, sampledDiffuseColor.rgb * vec3( 0.38, 0.37, 0.36 ), rTarCrack * 0.38 );
  // Organic sand/gravel/dust marbles bleeding irregularly onto outer asphalt edge (dissolves ruler-straight edge!)
  float edgeMacro = roadN2( vRoadWp.xz * 0.068 + vec2( 6.1, 2.9 ) );
  float edgeNoise = edgeMacro * 0.36 + roadN2( vRoadWp.xz * 0.38 ) * 0.34 + roadN2( vRoadWp.xz * 1.55 ) * 0.20 + roadN2( vRoadWp.xz * 4.2 ) * 0.10;
  float edgePatch = smoothstep( 0.20, 0.78, edgeMacro * 0.65 + roadN2( vRoadWp.xz * 0.24 ) * 0.35 );
  float edgeDirt = smoothstep( 0.14, 0.88, vEdge + ( edgeNoise - 0.5 ) * 0.84 ) * ( 0.35 + 0.65 * edgePatch );
  float lipGravel = smoothstep( 0.56, 0.98, vEdge + ( edgeNoise - 0.48 ) * 0.56 );
  vec3 edgeDustCol = vec3( 0.56, 0.51, 0.43 ) * ( 0.78 + 0.40 * fineWear );
  sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, edgeDustCol, clamp( edgeDirt * 0.44 + lipGravel * 0.34, 0.0, 0.74 ) );
  // World-space standing rain puddles darken damp asphalt locally
  sampledDiffuseColor.rgb *= mix( 1.0, 0.76, uRainWet * 0.65 + rRainPuddle * 0.35 );
  diffuseColor *= sampledDiffuseColor;
#endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  float rghNear = texture2D( roughnessMap, vRoughnessMapUv ).g;
  float rghMacro = texture2D( roughnessMap, kRoadRot * ( vRoughnessMapUv * 0.17 ) + vec2( 0.37, 0.71 ) ).g;
  roughnessFactor *= mix( rghNear, rghMacro, 0.30 );
#endif
roughnessFactor = clamp( roughnessFactor + ( rPatchN - 0.5 ) * 0.12 + vEdge * 0.12, 0.42, 0.95 );
roughnessFactor = mix( roughnessFactor, 0.36, rTarCrack * 0.65 );
if ( uRainWet > 0.01 ) {
  roughnessFactor = mix( roughnessFactor, 0.10, rRainPuddle * 0.92 );
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  vec3 mapNMacro = texture2D( normalMap, kRoadRot * ( vNormalMapUv * 0.17 ) + vec2( 0.37, 0.71 ) ).xyz * 2.0 - 1.0;
  mapN.xy = mix( mapN.xy, kRoadRotInv * mapNMacro.xy, 0.30 ) * normalScale;
  // Subtle micro-aggregate grain & recessed crack bevel (faded with distance to prevent shimmer)
  if ( rCrackFade > 0.02 && rTarCrack > 0.01 ) {
    float c0 = rCrackVal;
    float cx = roadCrack( vRoadWp.xz + vec2( 0.06, 0.0 ) );
    float cz = roadCrack( vRoadWp.xz + vec2( 0.0, 0.06 ) );
    mapN.xy += clamp( vec2( c0 - cx, c0 - cz ) * 5.2, vec2( -0.32 ), vec2( 0.32 ) ) * rTarCrack * rCrackFade;
  }
  if ( uRainWet > 0.01 ) {
    mapN.xy *= mix( 1.0, 0.08, rRainPuddle );
  }
  normal = normalize( tbn * mapN );
#else
  #include <normal_fragment_maps>
#endif`
      )
      .replace(
        '#include <lights_fragment_end>',
        '#include <lights_fragment_end>\nreflectedLight.directSpecular *= uRoadSpecScale;\nreflectedLight.indirectSpecular *= uRoadSpecScale;'
      );
  };
  for (let sec = 0; sec < sectorRanges.length; sec++) {
    const [iStart, iEnd] = sectorRanges[sec];
    const roadMesh = new THREE.Mesh(buildRoadWithGroove(samples, sampleCount, halfWidth, ds, iStart, iEnd), roadMat);
    roadMesh.receiveShadow = true;
    roadMesh.name = `road_surface_${sec}`;
    roadMesh.layers.enable(REFLECTION_LAYER);
    group.add(roadMesh);
  }

  const rOut = halfWidth + runoff;
  const maxB = rOut + 6.0;
  const runoffTintHex = def.theme === 'city' ? 0x4b5159 : 0xd8d0c0;
  // Multi-column runoff geometry (4 lateral columns per side: 0.68 omitted, mathematically identical, -25% tris)
  const buildRunoffMultiCol = (side, iStart, iEnd) => {
    const colFrac = [0.0, 0.14, 0.36, 1.0];
    const nc = colFrac.length, segCount = iEnd - iStart, rows = segCount + 1;
    const pos = new Float32Array(rows * nc * 3), norm = new Float32Array(rows * nc * 3);
    const uv = new Float32Array(rows * nc * 2), innerAttr = new Float32Array(rows * nc);
    const idx = new Uint32Array(segCount * (nc - 1) * 6);
    const startLat = halfWidth - 0.08, spanLat = rOut - startLat;
    for (let r = 0; r < rows; r++) {
      const si = (iStart + r) % sampleCount, s = samples[si];
      const yOut = getGroundAt(s.pos.x + s.right.x * side * rOut, s.pos.z + s.right.z * side * rOut, si).height - (s.pos.y + s.right.y * side * rOut);
      for (let c = 0; c < nc; c++) {
        const f = colFrac[c];
        const absLat = startLat + f * spanLat;
        const lat = side * absLat;
        const dy = -0.020 * (1 - f) + yOut * f;
        const vi = r * nc + c, p3 = vi * 3, u2 = vi * 2;
        const wx = s.pos.x + s.right.x * lat, wy = s.pos.y + s.right.y * lat + dy, wz = s.pos.z + s.right.z * lat;
        pos[p3] = wx; pos[p3 + 1] = wy; pos[p3 + 2] = wz;
        norm[p3] = s.normal.x; norm[p3 + 1] = s.normal.y; norm[p3 + 2] = s.normal.z;
        uv[u2] = wx / 2.6; uv[u2 + 1] = wz / 2.6;
        // Taper inner shoulder weight smoothly from asphalt lip -> 0.0 well before rOut
        innerAttr[vi] = f <= 0.14 ? (1.0 - (f / 0.14) * 0.58) : Math.max(0, 1.0 - (f - 0.14) / 0.22) * 0.42;
      }
    }
    let io = 0;
    for (let r = 0; r < segCount; r++) {
      for (let c = 0; c < nc - 1; c++) {
        const a = r * nc + c, b = a + 1, cc = a + nc, d = cc + 1;
        if (side > 0) { idx[io++] = a; idx[io++] = b; idx[io++] = cc; idx[io++] = b; idx[io++] = d; idx[io++] = cc; }
        else { idx[io++] = a; idx[io++] = cc; idx[io++] = b; idx[io++] = b; idx[io++] = cc; idx[io++] = d; }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aRunInner', new THREE.BufferAttribute(innerAttr, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    return geo;
  };
  const runoffMat = new THREE.MeshStandardMaterial({
    map: textures.gravelColor,
    normalMap: textures.gravelNormal,
    normalScale: new THREE.Vector2(1.65, 1.65),
    color: runoffTintHex,
    roughness: isRain ? 0.60 : 0.92,
    metalness: 0.0,
    envMapIntensity: isRain ? 0.34 : 0.20,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  runoffMat.customProgramCacheKey = () => 'apex_runoff_layered_v3';
  runoffMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRunInner;\nvarying float vRunInner;\nvarying vec3 vRunWp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRunInner = aRunInner;\nvRunWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vRunInner;
varying vec3 vRunWp;
float runH2( vec2 p ) { p = fract( p * vec2( 127.1, 311.7 ) ); p += dot( p, p + 34.5 ); return fract( p.x * p.y ); }
float runN2( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( runH2( i ), runH2( i + vec2( 1.0, 0.0 ) ), f.x ),
              mix( runH2( i + vec2( 0.0, 1.0 ) ), runH2( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}`)
      .replace('#include <map_fragment>', `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  vec2 farU = vec2( vMapUv.x * 0.27 - vMapUv.y * 0.19, vMapUv.x * 0.19 + vMapUv.y * 0.27 );
  vec3 farCol = texture2D( map, farU ).rgb;
  sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, farCol, 0.16 );
  // Organic gravel trap patches, damp dark depressions, and scattered tire drag ruts
  float macroG = runN2( vRunWp.xz * 0.08 ) * 0.6 + runN2( vRunWp.xz * 0.32 ) * 0.4;
  float fineG = runN2( vRunWp.xz * 1.65 ) * 0.6 + runN2( vRunWp.xz * 4.4 ) * 0.4;
  float tireRut = smoothstep( 0.66, 0.84, runN2( vRunWp.xz * vec2( 0.18, 0.55 ) ) ) * 0.22;
  sampledDiffuseColor.rgb *= ( 0.78 + macroG * 0.36 ) * ( 1.0 - tireRut );
  // Crisp crushed-limestone micro-pebble grain + raked FIA gravel trap furrows
  float pebbleGrain = ( runN2( vRunWp.xz * 7.5 ) - 0.5 ) * 0.24 + ( fineG - 0.5 ) * 0.18;
  sampledDiffuseColor.rgb *= ( 1.0 + pebbleGrain );
  // Heavily eroded, discontinuous weathered dust/shoulder lip along asphalt edge (zero parallel gray stripe!)
  // Strictly gated by innerMask so outer runoff_surface matches inner_verge 100% at rOut.
  float innerMask = smoothstep( 0.02, 0.22, vRunInner );
  if ( innerMask > 0.001 ) {
    float apronMacro = runN2( vRunWp.xz * 0.065 + vec2( 4.7, 11.3 ) );
    float apronMid = runN2( vRunWp.xz * 0.28 + vec2( 9.1, 2.4 ) );
    float apronNoise = apronMacro * 0.44 + apronMid * 0.34 + fineG * 0.22;
    float apronPatch = smoothstep( 0.32, 0.80, apronMacro * 0.62 + apronMid * 0.38 );
    float innerFeather = smoothstep( 0.42, 0.94, vRunInner + ( apronNoise - 0.50 ) * 0.92 ) * innerMask;
    vec3 apronCol = mix( sampledDiffuseColor.rgb * vec3( 0.76, 0.74, 0.71 ), vec3( 0.38, 0.36, 0.34 ) * ( 0.86 + 0.28 * fineG ), 0.48 );
    sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, apronCol, innerFeather * apronPatch * 0.44 );
  }
  diffuseColor *= sampledDiffuseColor;
#endif`);
  };
  for (let sec = 0; sec < sectorRanges.length; sec++) {
    const [iStart, iEnd] = sectorRanges[sec];
    const runoffGeo = mergeTwo(buildRunoffMultiCol(-1, iStart, iEnd), buildRunoffMultiCol(1, iStart, iEnd));
    const runoffMesh = new THREE.Mesh(runoffGeo, runoffMat);
    runoffMesh.receiveShadow = true;
    runoffMesh.name = `runoff_surface_${sec}`;
    runoffMesh.layers.enable(REFLECTION_LAYER);
    group.add(runoffMesh);
  }

  const vergeMat = def.theme === 'city'
    ? new THREE.MeshStandardMaterial({
      color: 0x3b3f45, map: textures.asphaltColor, roughness: 0.78, metalness: 0.08, vertexColors: true,
    })
    : createGrassSurfaceMaterial(textures, {
      hasSeam: true,
      gravelTintHex: runoffTintHex,
      gravelRoughness: isRain ? 0.60 : 0.92,
      isCoastal: def.theme === 'coastal',
      seaLevel: def.seaLevel ?? -3.2,
    });
  for (let sec = 0; sec < sectorRanges.length; sec++) {
    const [iStart, iEnd] = sectorRanges[sec];
    const vergeMesh = new THREE.Mesh(buildVergeGeo(trackData, iStart, iEnd), vergeMat);
    vergeMesh.receiveShadow = true;
    vergeMesh.name = `inner_verge_${sec}`;
    vergeMesh.layers.enable(REFLECTION_LAYER);
    group.add(vergeMesh);
  }

  const curbGeos = buildCurbGeometriesBySector(samples, sampleCount, halfWidth, 1.25, getCrossSectionOffset, getCrossSectionNormalTilt, sectorRanges);
  const curbMat = new THREE.MeshStandardMaterial({
    map: textures.curbColor, normalMap: textures.curbNormal, normalScale: new THREE.Vector2(1.35, 1.35), roughness: isRain ? 0.46 : 0.78,
    metalness: 0.02, envMapIntensity: isRain ? 0.34 : 0.22, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  for (let sec = 0; sec < curbGeos.length; sec++) {
    if (!curbGeos[sec]) continue;
    const cm = new THREE.Mesh(curbGeos[sec], curbMat);
    cm.receiveShadow = true;
    cm.name = `curb_surface_${sec}`;
    cm.layers.enable(REFLECTION_LAYER);
    group.add(cm);
  }

  const edgeMat = new THREE.MeshStandardMaterial({
    color: 0xd2cec4,
    roughness: 0.88,
    envMapIntensity: 0.24,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  edgeMat.customProgramCacheKey = () => 'apex_worn_edgeline_v1';
  edgeMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEdgeWp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEdgeWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vEdgeWp;
float edH2( vec2 p ) { p = fract( p * vec2( 127.1, 311.7 ) ); p += dot( p, p + 34.5 ); return fract( p.x * p.y ); }
float edN2( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( edH2( i ), edH2( i + vec2( 1.0, 0.0 ) ), f.x ),
              mix( edH2( i + vec2( 0.0, 1.0 ) ), edH2( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float wChip = edN2( vEdgeWp.xz * 2.2 ) * 0.55 + edN2( vEdgeWp.xz * 7.5 ) * 0.45;
float wScuff = edN2( vEdgeWp.xz * 0.25 + vec2( 5.1, 2.3 ) );
diffuseColor.rgb *= ( 0.72 + 0.30 * wChip ) * mix( 0.62, 1.0, smoothstep( 0.22, 0.68, wScuff ) );
diffuseColor.a *= smoothstep( 0.16, 0.52, wChip * 0.8 + wScuff * 0.35 );`);
  };
  for (let sec = 0; sec < sectorRanges.length; sec++) {
    const [iStart, iEnd] = sectorRanges[sec];
    const edgeMesh = new THREE.Mesh(
      mergeTwo(
        buildRibbon(samples, sampleCount, () => [-halfWidth + 0.25, -halfWidth + 0.49, 0.01, 0.01], 0.1, 1, 0, iStart, iEnd),
        buildRibbon(samples, sampleCount, () => [halfWidth - 0.49, halfWidth - 0.25, 0.01, 0.01], 0.1, 1, 0, iStart, iEnd)
      ),
      edgeMat
    );
    edgeMesh.receiveShadow = true;
    edgeMesh.name = `edge_line_${sec}`;
    group.add(edgeMesh);
  }

  const s0 = samples[0], tmpM = new THREE.Matrix4();
  const sfMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(def.width - 0.5, 4.5).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: textures.startFinishColor, roughness: isRain ? 0.44 : 0.85, envMapIntensity: 0.24, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })
  );
  sfMesh.position.copy(s0.pos).addScaledVector(s0.normal, 0.02);
  sfMesh.quaternion.setFromRotationMatrix(tmpM.makeBasis(s0.right, s0.normal, s0.tangent.clone().negate()));
  sfMesh.receiveShadow = true;
  sfMesh.layers.enable(REFLECTION_LAYER);
  group.add(sfMesh);

  const gridInst = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(2.6, 5.4).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: textures.gridBoxColor, transparent: true, roughness: 0.82, envMapIntensity: 0.24, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    6
  );
  const dummy = new THREE.Object3D(), tmpR = new THREE.Vector3(), tmpB = new THREE.Vector3();
  for (let i = 0; i < 6; i++) {
    const slot = trackData.getStartGridSlot(i), smp = samples[slot.index];
    dummy.position.copy(smp.pos).addScaledVector(smp.right, slot.lateral).addScaledVector(slot.normal, 0.025);
    tmpB.copy(slot.tangent).negate(); tmpR.crossVectors(slot.tangent, slot.normal).normalize();
    dummy.quaternion.setFromRotationMatrix(tmpM.makeBasis(tmpR, slot.normal, tmpB));
    dummy.updateMatrix(); gridInst.setMatrixAt(i, dummy.matrix);
  }
  gridInst.instanceMatrix.needsUpdate = true; gridInst.receiveShadow = true; gridInst.computeBoundingSphere(); group.add(gridInst);

  const wallH = def.theme === 'city' ? 1.55 : 1.05;
  const wallYOff = def.theme === 'city' ? -0.15 : -0.30;
  const wallBaseTopOff = def.theme === 'city' ? -0.13 : -0.25;
  const barrierMat = new THREE.MeshStandardMaterial({
    map: textures.barrierColor,
    normalMap: textures.barrierNormal || null,
    normalScale: new THREE.Vector2(0.82, 0.82),
    color: def.theme === 'city' ? 0xd2d0cc : 0xdad7d0,
    roughness: 0.62, metalness: 0.14,
    envMapIntensity: 0.22,
  });
  for (let sec = 0; sec < sectorRanges.length; sec++) {
    const [iStart, iEnd] = sectorRanges[sec];
    const barrierMesh = new THREE.Mesh(
      mergeTwo(
        buildWallGeo(samples, sampleCount, -wallOffset, wallH, 0.45, maxB, wallYOff, 2, iStart, iEnd),
        buildWallGeo(samples, sampleCount, wallOffset, wallH, 0.45, maxB, wallYOff, 2, iStart, iEnd)
      ),
      barrierMat
    );
    barrierMesh.receiveShadow = true;
    barrierMesh.name = `barrier_guardrail_${sec}`;
    barrierMesh.layers.enable(REFLECTION_LAYER);
    group.add(barrierMesh);
  }
  if (def.theme !== 'city') {
    const postGeo = new THREE.BoxGeometry(0.14, wallH + 0.48, 0.16);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x86827c, roughness: 0.68, metalness: 0.15, envMapIntensity: 0.22 });
    const postBuckets = sectorRanges.map(() => []);
    const pDummy = new THREE.Object3D();
    for (let k = 0; k < sampleCount; k += 2) {
      const s = samples[k];
      const bucket = postBuckets[sectorOfSample(k, sectorRanges)];
      for (const sd of [-1, 1]) {
        const pOff = sd * (wallOffset + 0.42);
        const clamped = Math.max(-maxB, Math.min(maxB, pOff));
        pDummy.position.set(s.pos.x + s.right.x * pOff, s.pos.y + s.right.y * clamped + wallYOff + (wallH + 0.22) * 0.5, s.pos.z + s.right.z * pOff);
        pDummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
        pDummy.updateMatrix();
        bucket.push(pDummy.matrix.clone());
      }
    }
    for (let sec = 0; sec < postBuckets.length; sec++) {
      const mats = postBuckets[sec];
      if (!mats.length) continue;
      const postInst = new THREE.InstancedMesh(postGeo, postMat, mats.length);
      for (let i = 0; i < mats.length; i++) postInst.setMatrixAt(i, mats[i]);
      postInst.instanceMatrix.needsUpdate = true;
      postInst.receiveShadow = true;
      postInst.name = `guardrail_posts_${sec}`;
      postInst.computeBoundingSphere();
      group.add(postInst);
    }
  }

  const wallBaseMat = new THREE.MeshStandardMaterial({
    map: textures.gravelColor,
    normalMap: textures.gravelNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    color: def.theme === 'city' ? 0x4b5158 : 0xb2aa9c,
    roughness: 0.90, metalness: 0.0, envMapIntensity: 0.18,
  });
  const wallBaseL = buildWallBaseSectors(samples, sampleCount, -wallOffset, 0.45, terrainHeight, maxB, wallBaseTopOff, 2, sectorRanges);
  const wallBaseR = buildWallBaseSectors(samples, sampleCount, wallOffset, 0.45, terrainHeight, maxB, wallBaseTopOff, 2, sectorRanges);
  for (let sec = 0; sec < sectorRanges.length; sec++) {
    const wallBaseMesh = new THREE.Mesh(mergeTwo(wallBaseL[sec], wallBaseR[sec]), wallBaseMat);
    wallBaseMesh.receiveShadow = true;
    wallBaseMesh.name = `wall_base_${sec}`;
    wallBaseMesh.layers.enable(REFLECTION_LAYER);
    group.add(wallBaseMesh);
  }

  if (def.theme === 'city') {
    const neonCyanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.58, 0.74) });
    const neonAmberMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.84, 0.46, 0.18) });
    for (let sec = 0; sec < sectorRanges.length; sec++) {
      const [iStart, iEnd] = sectorRanges[sec];
      const stripL = new THREE.Mesh(
        buildRibbon(samples, sampleCount, () => [-wallOffset - 0.02, -wallOffset + 0.04, wallH - 0.11, wallH - 0.33], 0.1, 2, 0, iStart, iEnd),
        neonCyanMat
      );
      const stripR = new THREE.Mesh(
        buildRibbon(samples, sampleCount, () => [wallOffset - 0.04, wallOffset + 0.02, wallH - 0.33, wallH - 0.11], 0.1, 2, 0, iStart, iEnd),
        neonAmberMat
      );
      stripL.layers.enable(REFLECTION_LAYER);
      stripR.layers.enable(REFLECTION_LAYER);
      group.add(stripL, stripR);
    }
  }

  const tvCameras = [], camCount = Math.max(4, Math.floor(totalLength / 180));
  const tvDist = Math.min(halfWidth + 13, wallOffset - 0.8);
  for (let i = 0; i < camCount; i++) {
    const sVal = (58 + i * (totalLength / camCount)) % totalLength, smp = trackData.getSampleAtS(sVal);
    const p = smp.pos.clone().addScaledVector(smp.right, (i % 2 === 0 ? 1 : -1) * tvDist);
    p.y = Math.max(smp.pos.y + 5.2, trackData.terrainHeight(p.x, p.z) + 4.8);
    tvCameras.push({ pos: p, s: sVal });
  }

  function setWetness(wet) {
    const rain = !!wet;
    roadSpecUniform.value = rain ? 1.28 : 0.86;
    roadRainUniform.value = rain ? 1.0 : 0.0;
    roadMat.roughness = rain ? 0.62 : 1.0;
    roadMat.metalness = rain ? 0.06 : 0.0;
    roadMat.envMapIntensity = rain ? 0.95 : 0.48;
    roadMat.roughnessMap = rain && textures.wetAsphaltRoughness ? textures.wetAsphaltRoughness : textures.asphaltRoughness;
    roadMat.color.setHex(rain ? 0x8a929e : 0xd8d6d0);
    roadMat.needsUpdate = true;
  }

  group.updateMatrixWorld(true);
  group.traverse((obj) => { obj.matrixAutoUpdate = false; });

  return { ...trackData, group, roadMat, tvCameras, setWetness };
}

