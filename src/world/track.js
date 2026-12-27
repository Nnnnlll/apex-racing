import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createTrackData, smoothstep } from './trackMath.js';
import { createGrassSurfaceMaterial } from './terrain.js';

function buildRibbon(samples, sampleCount, getLR, uvLenScale, step = 1, worldUvDiv = 0) {
  const idxs = [];
  for (let i = 0; i < sampleCount; i += step) idxs.push(i);
  idxs.push(0);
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
      const v = (k === count - 1 ? sampleCount : si) * uvLenScale;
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
  return geo;
}

function buildRoadWithGroove(samples, sampleCount, halfWidth, ds) {
  const cols = [0, 0.10, 0.28, 0.5, 0.72, 0.90, 1.0], nc = cols.length, rows = sampleCount + 1;
  const tileM = 4.5, uSpan = (halfWidth * 2) / tileM, vStep = ds / tileM;
  const pos = new Float32Array(rows * nc * 3), norm = new Float32Array(rows * nc * 3);
  const col = new Float32Array(rows * nc * 3), uv = new Float32Array(rows * nc * 2);
  const grooveAttr = new Float32Array(rows * nc);
  const idx = new Uint32Array(sampleCount * (nc - 1) * 6);

  for (let i = 0; i < rows; i++) {
    const si = i % sampleCount, s = samples[si], k = s.curvature;
    const brakeZ = Math.max(0, Math.abs(samples[(si + 14) % sampleCount].curvature) - Math.abs(k)) * 110;
    const uLine = THREE.MathUtils.clamp(0.5 - k * 42, 0.18, 0.82);
    const load = Math.min(1, Math.abs(k) * 145 + brakeZ * 0.75);
    for (let c = 0; c < nc; c++) {
      const u = cols[c], lat = (u * 2 - 1) * halfWidth, vi = i * nc + c, p3 = vi * 3, u2 = vi * 2;
      pos[p3] = s.pos.x + s.right.x * lat; pos[p3 + 1] = s.pos.y + s.right.y * lat; pos[p3 + 2] = s.pos.z + s.right.z * lat;
      norm[p3] = s.normal.x; norm[p3 + 1] = s.normal.y; norm[p3 + 2] = s.normal.z;
      uv[u2] = u * uSpan; uv[u2 + 1] = i * vStep;
      const d = u - uLine;
      const groove01 = THREE.MathUtils.clamp(Math.exp(-(d * d) / 0.046) * (0.40 + 0.60 * load), 0, 1);
      grooveAttr[vi] = groove01;
      const grooveDark = groove01 * 0.18;
      const dust = (c === 0 || c === nc - 1) ? 0.085 : (c === 1 || c === nc - 2) ? 0.028 : 0;
      const sh = THREE.MathUtils.clamp(1.0 - grooveDark + dust * 0.5, 0.78, 1.06);
      col[p3] = sh * (1 + dust * 0.68); col[p3 + 1] = sh * (1 + dust * 0.32); col[p3 + 2] = sh * (1 - dust * 0.36);
    }
  }
  let io = 0;
  for (let i = 0; i < sampleCount; i++) for (let c = 0; c < nc - 1; c++) {
    const a = i * nc + c, b = a + 1, cc = a + nc, d = cc + 1;
    idx[io++] = a; idx[io++] = b; idx[io++] = cc; idx[io++] = b; idx[io++] = d; idx[io++] = cc;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aGroove', new THREE.BufferAttribute(grooveAttr, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

function buildCurbGeometry(samples, sampleCount, halfWidth, curbW, getCrossSectionOffset, getCrossSectionNormalTilt) {
  const pos = [], norm = [], uv = [], idx = [];
  const uProf = [0.0, 0.11, 0.22, 0.52, 0.82, 0.91, 1.0];
  const profDy = uProf.map((u) => getCrossSectionOffset(halfWidth + u * curbW, true, 0));
  const profTilt = uProf.map((u) => getCrossSectionNormalTilt(halfWidth + u * curbW, true));
  const nc = uProf.length + 1; // +1 outer vertical tuck skirt into runoff
  const tmpN = new THREE.Vector3();
  let vCnt = 0;

  const pushVert = (x, y, z, nx, ny, nz, u, v) => {
    pos.push(x, y, z); norm.push(nx, ny, nz); uv.push(u, v);
    return vCnt++;
  };

  const pushRow = (smp, side, uVal) => {
    const rowStart = vCnt;
    for (let c = 0; c < uProf.length; c++) {
      const u = uProf[c], off = side * (halfWidth + u * curbW), dy = profDy[c];
      tmpN.copy(smp.normal).addScaledVector(smp.right, -side * profTilt[c]).normalize();
      pushVert(
        smp.pos.x + smp.right.x * off, smp.pos.y + smp.right.y * off + dy, smp.pos.z + smp.right.z * off,
        tmpN.x, tmpN.y, tmpN.z, uVal, u
      );
    }
    const outOff = side * (halfWidth + curbW);
    pushVert(
      smp.pos.x + smp.right.x * outOff, smp.pos.y + smp.right.y * outOff - 0.036, smp.pos.z + smp.right.z * outOff,
      smp.right.x * side, smp.right.y * side, smp.right.z * side, uVal, 1.0
    );
    return rowStart;
  };

  const pushCap = (smp, side, isStart, uVal) => {
    const tSign = isStart ? -1 : 1;
    const nx = smp.tangent.x * tSign, ny = smp.tangent.y * tSign, nz = smp.tangent.z * tSign;
    const midOff = side * (halfWidth + curbW * 0.5);
    const base = pushVert(
      smp.pos.x + smp.right.x * midOff, smp.pos.y + smp.right.y * midOff - 0.032, smp.pos.z + smp.right.z * midOff,
      nx, ny, nz, uVal, 0.5
    );
    const ring = [];
    for (let c = 0; c < uProf.length; c++) {
      const u = uProf[c], off = side * (halfWidth + u * curbW), dy = profDy[c];
      ring.push(pushVert(
        smp.pos.x + smp.right.x * off, smp.pos.y + smp.right.y * off + dy, smp.pos.z + smp.right.z * off,
        nx, ny, nz, uVal, u
      ));
    }
    const flip = (side > 0) === isStart;
    for (let c = 0; c < ring.length - 1; c++) {
      if (flip) idx.push(base, ring[c + 1], ring[c]);
      else idx.push(base, ring[c], ring[c + 1]);
    }
  };

  for (const side of [-1, 1]) {
    const hasAt = (k) => (side < 0 ? samples[k].curbLeft : samples[k].curbRight);
    let uRun = 0;
    for (let i = 0; i < sampleCount; i++) {
      if (!hasAt(i)) continue;
      const s0 = samples[i], s1 = samples[(i + 1) % sampleCount];
      const prevOn = hasAt((i - 1 + sampleCount) % sampleCount);
      const nextOn = hasAt((i + 1) % sampleCount);
      const u1 = uRun + 0.16;
      const r0 = pushRow(s0, side, uRun);
      const r1 = pushRow(s1, side, u1);
      for (let c = 0; c < nc - 1; c++) {
        const a = r0 + c, b = a + 1, cc = r1 + c, d = cc + 1;
        if (side > 0) idx.push(a, b, cc, b, d, cc);
        else idx.push(a, cc, b, b, cc, d);
      }
      if (!prevOn) pushCap(s0, side, true, uRun);
      if (!nextOn) pushCap(s1, side, false, u1);
      uRun = u1;
    }
  }
  if (!vCnt) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

function buildVergeGeo(trackData) {
  const {
    def, samples, sampleCount, halfWidth, runoff, wallOffset,
    getGroundAt, getCrossSectionNormalTilt, terrainHeight, terrainNormal,
  } = trackData;
  const rOut = halfWidth + runoff;
  const maxB = rOut + 6.0;
  const isCity = def.theme === 'city', isCoastal = def.theme === 'coastal', isAlpine = def.theme === 'alpine';
  const uvDiv = isCity ? 45 : 7.0;

  const colLats = [
    rOut - 0.05, rOut, rOut + 0.35, rOut + 0.75, rOut + 1.25,
    rOut + 1.85, rOut + 2.6, rOut + 3.4, rOut + 4.2, rOut + 4.8,
  ];
  if (maxB > rOut + 4.85 && maxB < wallOffset + 1.15) colLats.push(maxB);
  colLats.push(wallOffset + 1.2, wallOffset + 3.8);

  const nc = colLats.length, rows = sampleCount + 1, sideVerts = rows * nc;
  const totalVerts = sideVerts * 2, totalIdx = sampleCount * (nc - 1) * 6 * 2;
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
    for (let i = 0; i < rows; i++) {
      const si = i % sampleCount, s = samples[si];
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

        const vi = vOff + i * nc + c, p3 = vi * 3, u2 = vi * 2;
        pos[p3] = wx; pos[p3 + 1] = wy; pos[p3 + 2] = wz;
        norm[p3] = tmpN.x; norm[p3 + 1] = tmpN.y; norm[p3 + 2] = tmpN.z;
        uv[u2] = wx / uvDiv; uv[u2 + 1] = wz / uvDiv;
        seamAttr[vi] = isCity ? 0 : (absLat <= rOut ? 1.0 : 1.0 - smoothstep(rOut, rOut + 1.45, absLat));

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
          const nearRunoff = 1 - smoothstep(rOut, rOut + 5.5, absLat);
          if (nearRunoff > 0.001) cTmp.lerp(sand, nearRunoff * 0.32);
        } else {
          cTmp.set('#30343a');
        }
        const vMod = 0.94 + 0.08 * Math.sin(wx * 0.031) * Math.cos(wz * 0.027) + 0.04 * Math.sin(wx * 0.083 + wz * 0.071);
        col[p3] = Math.min(1, cTmp.r * vMod);
        col[p3 + 1] = Math.min(1, cTmp.g * vMod);
        col[p3 + 2] = Math.min(1, cTmp.b * vMod);
      }
    }
    for (let i = 0; i < sampleCount; i++) {
      for (let c = 0; c < nc - 1; c++) {
        const a = vOff + i * nc + c, b = a + 1, cc = a + nc, d = cc + 1;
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
  return geo;
}

function buildWallGeo(samples, sampleCount, offset, height, thick, maxB, yOff = -0.30, step = 2) {
  const idxs = [];
  for (let i = 0; i < sampleCount; i += step) idxs.push(i);
  idxs.push(0);
  const count = idxs.length, sign = Math.sign(offset), outOff = offset + sign * thick;
  const clampedIn = Math.max(-maxB, Math.min(maxB, offset));
  const clampedOut = Math.max(-maxB, Math.min(maxB, outOff));
  const pos = new Float32Array(count * 12), uv = new Float32Array(count * 8), idx = new Uint32Array((count - 1) * 18);

  for (let k = 0; k < count; k++) {
    const si = idxs[k], s = samples[si], p = k * 12, u = k * 8;
    const ix = s.pos.x + s.right.x * offset, iy = s.pos.y + s.right.y * clampedIn + yOff, iz = s.pos.z + s.right.z * offset;
    const ox = s.pos.x + s.right.x * outOff, oy = s.pos.y + s.right.y * clampedOut + yOff, oz = s.pos.z + s.right.z * outOff;
    pos[p] = ix; pos[p + 1] = iy; pos[p + 2] = iz;
    pos[p + 3] = ix; pos[p + 4] = iy + height; pos[p + 5] = iz;
    pos[p + 6] = ox; pos[p + 7] = oy + height; pos[p + 8] = oz;
    pos[p + 9] = ox; pos[p + 10] = oy; pos[p + 11] = oz;
    const vc = (k === count - 1 ? sampleCount : si) * 0.45;
    uv[u] = vc; uv[u + 1] = 0; uv[u + 2] = vc; uv[u + 3] = 1; uv[u + 4] = vc; uv[u + 5] = 0; uv[u + 6] = vc; uv[u + 7] = 1;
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
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

function buildWallBaseGeo(samples, sampleCount, offset, thick, terrainHeight, maxB, yTopOff = -0.25, step = 2) {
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
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

const mergeTwo = (g1, g2) => { const m = mergeGeometries([g1, g2], false); g1.dispose(); g2.dispose(); return m; };

export function buildTrack(def, textures, options = {}) {
  const trackData = createTrackData(def);
  const {
    samples, sampleCount, ds, halfWidth, runoff, wallOffset, totalLength,
    terrainHeight, getGroundAt, getCrossSectionOffset, getCrossSectionNormalTilt,
  } = trackData;
  const group = new THREE.Group(); group.name = `track_${def.id}`;
  const isRain = !!options.isRain;

  const roadSpecUniform = { value: isRain ? 1.0 : 0.58 };
  const roadMat = new THREE.MeshStandardMaterial({
    color: isRain ? 0x8e96a2 : 0xd6d4ce,
    map: textures.asphaltColor,
    roughnessMap: isRain && textures.wetAsphaltRoughness ? textures.wetAsphaltRoughness : textures.asphaltRoughness,
    normalMap: textures.asphaltNormal,
    normalScale: new THREE.Vector2(0.86, 0.86),
    roughness: isRain ? 0.58 : 1.0,
    metalness: isRain ? 0.05 : 0.0,
    envMapIntensity: isRain ? 0.50 : 0.32,
    vertexColors: true,
  });
  roadMat.customProgramCacheKey = () => 'apex_road_mat_pbr_v2';
  roadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRoadSpecScale = roadSpecUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGroove;\nvarying float vGroove;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGroove = aGroove;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uRoadSpecScale;
varying float vGroove;
const mat2 kRoadRot = mat2( 0.80, -0.60, 0.60, 0.80 );
const mat2 kRoadRotInv = mat2( 0.80, 0.60, -0.60, 0.80 );`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  vec2 roadMacroUv = kRoadRot * ( vMapUv * 0.19 ) + vec2( 0.37, 0.71 );
  float roadMacroLuma = dot( texture2D( map, roadMacroUv ).rgb, vec3( 0.3333 ) );
  sampledDiffuseColor.rgb *= clamp( 1.0 + ( roadMacroLuma - 0.125 ) * 1.05, 0.86, 1.14 );
  diffuseColor *= sampledDiffuseColor;
#endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  float rghNear = texture2D( roughnessMap, vRoughnessMapUv ).g;
  float rghMacro = texture2D( roughnessMap, kRoadRot * ( vRoughnessMapUv * 0.19 ) + vec2( 0.37, 0.71 ) ).g;
  roughnessFactor *= mix( rghNear, rghMacro, 0.26 );
#endif
roughnessFactor = clamp( roughnessFactor * ( 1.0 - vGroove * 0.24 ), 0.42, 0.96 );`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  vec3 mapNMacro = texture2D( normalMap, kRoadRot * ( vNormalMapUv * 0.19 ) + vec2( 0.37, 0.71 ) ).xyz * 2.0 - 1.0;
  mapN.xy = mix( mapN.xy, kRoadRotInv * mapNMacro.xy, 0.28 ) * normalScale;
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
  const roadMesh = new THREE.Mesh(buildRoadWithGroove(samples, sampleCount, halfWidth, ds), roadMat);
  roadMesh.receiveShadow = true; roadMesh.name = 'road_surface';
  group.add(roadMesh);

  const rOut = halfWidth + runoff;
  const maxB = rOut + 6.0;
  const runoffTintHex = def.theme === 'city' ? 0x4b5159 : 0xd8d0c0;
  const runoffGeo = mergeTwo(
    buildRibbon(samples, sampleCount, (s, si) => {
      const yOut = getGroundAt(s.pos.x - s.right.x * rOut, s.pos.z - s.right.z * rOut, si).height - (s.pos.y - s.right.y * rOut);
      return [-rOut, -halfWidth + 0.08, yOut, -0.020];
    }, ds / 3.5, 1, 3.5),
    buildRibbon(samples, sampleCount, (s, si) => {
      const yOut = getGroundAt(s.pos.x + s.right.x * rOut, s.pos.z + s.right.z * rOut, si).height - (s.pos.y + s.right.y * rOut);
      return [halfWidth - 0.08, rOut, -0.020, yOut];
    }, ds / 3.5, 1, 3.5)
  );
  const runoffMesh = new THREE.Mesh(
    runoffGeo,
    new THREE.MeshStandardMaterial({
      map: textures.gravelColor,
      normalMap: textures.gravelNormal,
      normalScale: new THREE.Vector2(0.80, 0.80),
      color: runoffTintHex,
      roughness: isRain ? 0.64 : 0.88,
      metalness: 0.0,
      envMapIntensity: isRain ? 0.36 : 0.22,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    })
  );
  runoffMesh.receiveShadow = true; runoffMesh.name = 'runoff_surface'; group.add(runoffMesh);

  const vergeGeo = buildVergeGeo(trackData);
  const vergeMat = def.theme === 'city'
    ? new THREE.MeshStandardMaterial({
      color: 0x3b3f45, map: textures.asphaltColor, roughness: 0.78, metalness: 0.08, vertexColors: true,
    })
    : createGrassSurfaceMaterial(textures, { hasSeam: true, gravelTintHex: runoffTintHex });
  const vergeMesh = new THREE.Mesh(vergeGeo, vergeMat);
  vergeMesh.receiveShadow = true; vergeMesh.name = 'inner_verge'; group.add(vergeMesh);

  const curbGeo = buildCurbGeometry(samples, sampleCount, halfWidth, 1.25, getCrossSectionOffset, getCrossSectionNormalTilt);
  if (curbGeo) {
    const cm = new THREE.Mesh(curbGeo, new THREE.MeshStandardMaterial({
      map: textures.curbColor, normalMap: textures.curbNormal, roughness: isRain ? 0.50 : 0.86,
      metalness: 0.02, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    cm.receiveShadow = true; cm.name = 'curb_surface'; group.add(cm);
  }

  const edgeMesh = new THREE.Mesh(
    mergeTwo(buildRibbon(samples, sampleCount, () => [-halfWidth + 0.25, -halfWidth + 0.49, 0.01, 0.01], 0.1, 1),
      buildRibbon(samples, sampleCount, () => [halfWidth - 0.49, halfWidth - 0.25, 0.01, 0.01], 0.1, 1)),
    new THREE.MeshStandardMaterial({ color: 0xeae8e1, roughness: 0.78, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  );
  edgeMesh.receiveShadow = true; group.add(edgeMesh);

  const s0 = samples[0], tmpM = new THREE.Matrix4();
  const sfMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(def.width - 0.5, 4.5).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: textures.startFinishColor, roughness: isRain ? 0.44 : 0.85, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })
  );
  sfMesh.position.copy(s0.pos).addScaledVector(s0.normal, 0.02);
  sfMesh.quaternion.setFromRotationMatrix(tmpM.makeBasis(s0.right, s0.normal, s0.tangent.clone().negate()));
  sfMesh.receiveShadow = true; group.add(sfMesh);

  const gridInst = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(2.6, 5.4).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: textures.gridBoxColor, transparent: true, roughness: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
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
  gridInst.instanceMatrix.needsUpdate = true; gridInst.receiveShadow = true; group.add(gridInst);

  const wallH = def.theme === 'city' ? 1.55 : 1.05;
  const wallYOff = def.theme === 'city' ? -0.15 : -0.30;
  const wallBaseTopOff = def.theme === 'city' ? -0.13 : -0.25;
  const barrierMesh = new THREE.Mesh(
    mergeTwo(buildWallGeo(samples, sampleCount, -wallOffset, wallH, 0.45, maxB, wallYOff, 2), buildWallGeo(samples, sampleCount, wallOffset, wallH, 0.45, maxB, wallYOff, 2)),
    new THREE.MeshStandardMaterial({
      map: textures.barrierColor,
      normalMap: textures.barrierNormal || null,
      normalScale: new THREE.Vector2(0.85, 0.85),
      color: def.theme === 'city' ? 0xd0d6de : 0xc8cfd8,
      roughness: 0.42, metalness: 0.55,
    })
  );
  barrierMesh.receiveShadow = true; group.add(barrierMesh);

  const wallBaseMesh = new THREE.Mesh(
    mergeTwo(
      buildWallBaseGeo(samples, sampleCount, -wallOffset, 0.45, terrainHeight, maxB, wallBaseTopOff, 2),
      buildWallBaseGeo(samples, sampleCount, wallOffset, 0.45, terrainHeight, maxB, wallBaseTopOff, 2)
    ),
    new THREE.MeshStandardMaterial({
      map: textures.gravelColor,
      normalMap: textures.gravelNormal,
      normalScale: new THREE.Vector2(0.75, 0.75),
      color: def.theme === 'city' ? 0x4b5158 : 0xb2aa9c,
      roughness: 0.90, metalness: 0.0, envMapIntensity: 0.18,
    })
  );
  wallBaseMesh.receiveShadow = true; wallBaseMesh.name = 'wall_base'; group.add(wallBaseMesh);

  if (def.theme === 'city') {
    group.add(
      new THREE.Mesh(buildRibbon(samples, sampleCount, () => [-wallOffset - 0.02, -wallOffset + 0.04, wallH - 0.11, wallH - 0.33], 0.1, 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.58, 0.74) })),
      new THREE.Mesh(buildRibbon(samples, sampleCount, () => [wallOffset - 0.04, wallOffset + 0.02, wallH - 0.33, wallH - 0.11], 0.1, 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.84, 0.46, 0.18) }))
    );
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
    roadSpecUniform.value = rain ? 1.0 : 0.58;
    roadMat.roughness = rain ? 0.58 : 1.0;
    roadMat.metalness = rain ? 0.05 : 0.0;
    roadMat.envMapIntensity = rain ? 0.50 : 0.32;
    roadMat.roughnessMap = rain && textures.wetAsphaltRoughness ? textures.wetAsphaltRoughness : textures.asphaltRoughness;
    roadMat.color.setHex(rain ? 0x8e96a2 : 0xd6d4ce);
    roadMat.needsUpdate = true;
  }

  return { ...trackData, group, roadMat, tvCameras, setWetness };
}
