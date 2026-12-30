import * as THREE from 'three';

const MAX_SEGMENTS = 18000;
const AGE_FADE_SEGMENTS = 1400;

// Linear RGB colors calibrated for HDR ACES pipeline (new THREE.Color(hex) converts sRGB hex -> Linear RGB)
const SURFACE_COLORS = {
  asphalt: new THREE.Color(0x090a0d),
  curb: new THREE.Color(0x090a0d),
  grass: new THREE.Color(0x432f1a),
  runoff: new THREE.Color(0x524029),
  gravel: new THREE.Color(0x524029),
  dirt: new THREE.Color(0x4c3720),
};

export class SkidmarkSystem {
  constructor(scene, skidTexture = null) {
    this.scene = scene;
    this.maxSegments = MAX_SEGMENTS;
    this.ageFadeSegments = AGE_FADE_SEGMENTS;
    this.cursor = 0;
    this.totalSeq = 0;
    this._dirty = false;
    this._writeStart = -1;
    this._writeCount = 0;
    this._fullUpload = false;
    this._closePosSegs = new Int32Array(64);
    this._closePosCount = 0;
    this._closeAlphaSegs = new Int32Array(96);
    this._closeAlphaCount = 0;
    this.prevPoints = new Array(24).fill(null);
    this._prevPointsMap = new Map();
    this._strokePool = Array.from({ length: 24 }, () => ({
      x: 0, y: 0, z: 0, hasSide: false,
      sx: 0, sy: 0, sz: 0, dx: 0, dy: 0, dz: 0,
      alpha: 0, r: 0, g: 0, b: 0, tread: 1,
      seq: 0, segCount: 0, lastSeg: -1, lastSeq: 0, prevSeg: -1, prevSeq: 0,
    }));
    this._dir = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._norm = new THREE.Vector3();

    const positions = new Float32Array(MAX_SEGMENTS * 12);
    const colors = new Float32Array(MAX_SEGMENTS * 12);
    const alphas = new Float32Array(MAX_SEGMENTS * 4);
    const treads = new Float32Array(MAX_SEGMENTS * 4);
    const seqs = new Float32Array(MAX_SEGMENTS * 4);
    const uvs = new Float32Array(MAX_SEGMENTS * 8);
    const indices = new Uint32Array(MAX_SEGMENTS * 6);
    for (let i = 0; i < MAX_SEGMENTS; i++) {
      const v = i * 4, idx = i * 6, u = i * 8;
      // Upward-facing CCW winding: (v1 - v0) x (v2 - v0) = (+2*side) x (+dir) = +normal
      indices[idx] = v; indices[idx + 1] = v + 1; indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1; indices[idx + 4] = v + 3; indices[idx + 5] = v + 2;
      uvs[u] = 0; uvs[u + 1] = 0; uvs[u + 2] = 1; uvs[u + 3] = 0;
      uvs[u + 4] = 0; uvs[u + 5] = 1; uvs[u + 6] = 1; uvs[u + 7] = 1;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geo.setAttribute('aTread', new THREE.BufferAttribute(treads, 1));
    geo.setAttribute('aSeq', new THREE.BufferAttribute(seqs, 1));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      uniforms: {
        uHasMap: { value: skidTexture ? 1.0 : 0.0 },
        uMap: { value: skidTexture },
        uHeadSeq: { value: 0.0 },
        uMaxSegs: { value: MAX_SEGMENTS },
        uFadeSegs: { value: AGE_FADE_SEGMENTS },
      },
      vertexShader: `
        uniform float uHeadSeq;
        uniform float uMaxSegs;
        uniform float uFadeSegs;
        attribute vec3 aColor;
        attribute float aAlpha;
        attribute float aTread;
        attribute float aSeq;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vTread;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        void main() {
          float age = max(0.0, uHeadSeq - aSeq);
          float ageFade = 1.0 - smoothstep(uMaxSegs - uFadeSegs, uMaxSegs - 24.0, age);
          vColor = aColor;
          vAlpha = aAlpha * ageFade;
          vTread = aTread;
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        uniform float uHasMap;
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vTread;
        varying vec2 vUv;
        varying vec3 vWorldPos;

        // Sin-free 2D hash & value noise (artifact-free across large tracks on mobile GPUs)
        float hash21(vec2 p) {
          vec2 q = mod(p, 1024.0);
          vec3 p3 = fract(vec3(q.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 wp = vWorldPos.xz;
          float nMacro = vnoise(wp * 1.35);
          float nMid   = vnoise(wp * 6.2 + vec2(17.3, 9.1));
          float nFine  = vnoise(wp * 23.5 + vec2(43.7, 29.4));

          float isRubber = smoothstep(0.55, 0.88, vTread);
          float edgeWarp = ((nMid - 0.5) * 0.11 + (nFine - 0.5) * 0.06) * mix(1.0, 0.45, isRubber);
          float uW = clamp(vUv.x + edgeWarp, 0.0, 1.0);

          // Soft feathered lateral edges (wider organic feather for soil/grass ruts, tighter for rubber)
          float feather = mix(0.32, 0.19, isRubber);
          float edge = smoothstep(0.0, feather, uW) * smoothstep(1.0, 1.0 - feather, uW);

          // Asphalt / curb: granular rubber breakup + subtle irregular tread wear
          float texA = uHasMap > 0.5 ? texture2D(uMap, vec2(uW, vUv.y)).a : 1.0;
          float treadWear = mix(0.78, 1.04, texA) * (0.82 + 0.30 * nFine);
          float rubberPatch = (0.76 + 0.24 * nMacro) * (0.84 + 0.26 * nMid);
          float grainMask = smoothstep(0.02, 0.34, vAlpha + (nFine - 0.5) * 0.18 + (nMid - 0.5) * 0.10);
          float asphaltPat = clamp(treadWear * rubberPatch * mix(0.55, 1.0, grainMask), 0.0, 1.08);

          // Grass / gravel / dirt: authentic earthy soil clods, uneven turf tearing & pressed furrow core
          float clods = smoothstep(0.24, 0.78, nMid * 0.62 + nFine * 0.38);
          float turfTear = 0.72 + 0.34 * nMacro;
          float corePress = 0.84 + 0.18 * (1.0 - abs(uW - 0.5) * 1.6);
          float soilPat = clamp((0.62 + 0.40 * clods) * turfTear * corePress * (0.85 + 0.22 * nFine), 0.0, 1.08);

          float patternA = mix(soilPat, asphaltPat, isRubber);

          float soilTone = mix(0.82, 1.16, nMid * 0.55 + nFine * 0.45);
          float rubberTone = mix(0.88, 1.12, nFine * 0.6 + nMacro * 0.4);
          vec3 col = vColor * mix(soilTone, rubberTone, isRubber);

          float finalA = clamp(vAlpha * edge * patternA, 0.0, 0.90);
          if (finalA <= 0.004) discard;
          gl_FragColor = vec4(col, finalA);
        }`,
    });

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.scene.add(this.mesh);
  }

  _getPrev(key) {
    if (typeof key === 'number' && key >= 0 && key < 24) return this.prevPoints[key];
    return this._prevPointsMap.get(key);
  }

  _setPrev(key, cx, cy, cz, cr, cg, cb, tread) {
    let st;
    if (typeof key === 'number' && key >= 0 && key < 24) {
      st = this._strokePool[key];
      this.prevPoints[key] = st;
    } else {
      st = this._prevPointsMap.get(key);
      if (!st) {
        st = {};
        this._prevPointsMap.set(key, st);
      }
    }
    st.x = cx; st.y = cy; st.z = cz; st.hasSide = false;
    st.sx = 0; st.sy = 0; st.sz = 0; st.dx = 0; st.dy = 0; st.dz = 0;
    st.alpha = 0; st.r = cr; st.g = cg; st.b = cb; st.tread = tread;
    st.seq = 0; st.segCount = 0; st.lastSeg = -1; st.lastSeq = 0; st.prevSeg = -1; st.prevSeq = 0;
  }

  _deletePrev(key) {
    if (typeof key === 'number' && key >= 0 && key < 24) this.prevPoints[key] = null;
    else this._prevPointsMap.delete(key);
  }

  _markClosePos(seg) {
    if (this._closePosCount < this._closePosSegs.length) this._closePosSegs[this._closePosCount++] = seg;
    else this._fullUpload = true;
  }

  _markCloseAlpha(seg) {
    if (this._closeAlphaCount < this._closeAlphaSegs.length) this._closeAlphaSegs[this._closeAlphaCount++] = seg;
    else this._fullUpload = true;
  }

  _closeStroke(key) {
    const prev = this._getPrev(key);
    if (!prev) return;
    this._deletePrev(key);
    if (!prev.hasSide || prev.lastSeg < 0) return;

    // Retroactively taper the trailing end of the stroke down to 0 alpha & slightly narrower tip
    // without emitting phantom quads after threshold drop / coasting / lift-off.
    if (this.totalSeq - prev.lastSeq < MAX_SEGMENTS) {
      const alphaArr = this.mesh.geometry.attributes.aAlpha.array;
      const posArr = this.mesh.geometry.attributes.position.array;
      const s1 = prev.lastSeg;
      const av1 = s1 * 4;
      alphaArr[av1 + 2] = 0.0;
      alphaArr[av1 + 3] = 0.0;

      const p1 = s1 * 12;
      const mx = (posArr[p1 + 6] + posArr[p1 + 9]) * 0.5;
      const my = (posArr[p1 + 7] + posArr[p1 + 10]) * 0.5;
      const mz = (posArr[p1 + 8] + posArr[p1 + 11]) * 0.5;
      posArr[p1 + 6] = mx + (posArr[p1 + 6] - mx) * 0.76;
      posArr[p1 + 7] = my + (posArr[p1 + 7] - my) * 0.76;
      posArr[p1 + 8] = mz + (posArr[p1 + 8] - mz) * 0.76;
      posArr[p1 + 9] = mx + (posArr[p1 + 9] - mx) * 0.76;
      posArr[p1 + 10] = my + (posArr[p1 + 10] - my) * 0.76;
      posArr[p1 + 11] = mz + (posArr[p1 + 11] - mz) * 0.76;
      this._markClosePos(s1);
      this._markCloseAlpha(s1);

      if (prev.prevSeg >= 0 && this.totalSeq - prev.prevSeq < MAX_SEGMENTS) {
        const scale = prev.segCount >= 3 ? 0.50 : 0.75;
        const midA = alphaArr[av1] * scale;
        alphaArr[av1] = midA;
        alphaArr[av1 + 1] = midA;
        const av0 = prev.prevSeg * 4;
        alphaArr[av0 + 2] = midA;
        alphaArr[av0 + 3] = midA;
        this._markCloseAlpha(prev.prevSeg);
      }
      this._dirty = true;
    }
  }

  addWheelMark(key, point, normal, slip, surface = 'asphalt', extra = null) {
    if (!point) {
      this._closeStroke(key);
      return;
    }

    const isGrass = surface === 'grass';
    const isLoose = surface === 'runoff' || surface === 'gravel' || surface === 'dirt';
    const sVal = Math.max(0, Number.isFinite(slip) ? slip : 0);

    let alpha = 0;
    let halfWidth = 0.145;
    let normalOff = 0.026;
    let tread = 1.0;
    let shade = 1.0;

    if (isGrass) {
      if (extra && extra.speedAbs !== undefined && extra.speedAbs <= 1.2) {
        this._closeStroke(key);
        return;
      }
      // Ordinary rolling onto grass immediately leaves dark-brown ruts; braking/drifting deepens & widens them
      const intensity = Math.min(1, sVal / 0.90);
      alpha = 0.34 + intensity * 0.48;
      halfWidth = 0.128 + intensity * 0.056;
      normalOff = 0.031;
      tread = 0.34;
      shade = 1.0 - intensity * 0.22; // deeper, darker freshly churned soil under heavy slip
    } else if (isLoose) {
      if (extra && extra.speedAbs !== undefined && extra.speedAbs <= 1.2) {
        this._closeStroke(key);
        return;
      }
      const intensity = Math.min(1, sVal / 0.90);
      alpha = 0.30 + intensity * 0.46;
      halfWidth = 0.130 + intensity * 0.055;
      normalOff = 0.029;
      tread = 0.44;
      shade = 1.0 - intensity * 0.18;
    } else {
      // Asphalt / curb: strict high-stress gate — zero marks during off-throttle coasting or mild steering
      const hasState = extra !== null && typeof extra === 'object';
      const braking = hasState ? (Number(extra.braking) || 0) : 0;
      const handbrake = hasState ? (Number(extra.handbrake) || 0) : 0;
      const throttle = hasState ? (Number(extra.throttle) || 0) : 0;
      const driftAngleDeg = hasState ? Math.abs(Number(extra.driftAngle) || 0) : 0;
      const speedAbs = hasState && extra.speedAbs !== undefined ? (Number(extra.speedAbs) || 0) : 10;
      const brakeKappa = hasState && extra.kappa !== undefined ? Math.max(0, -(Number(extra.kappa) || 0)) : 0;
      const isFront = hasState && extra.isFront === true;

      if (hasState && braking <= 0.1 && handbrake <= 0.1 && throttle <= 0.15) {
        this._closeStroke(key);
        return;
      }

      // 1. Heavy braking / wheel lockup
      const condBrake = braking > 0.35 && speedAbs > 3.0 && (sVal > 0.72 || brakeKappa > 0.10);
      // 2. Handbrake pulled
      const condHandbrake = handbrake > 0.25 && speedAbs > 3.0 && (!isFront || sVal > 0.75);
      // 3. Hard cornering / real drifting
      const condCorner = speedAbs > 3.0 && (sVal > 1.15 || (driftAngleDeg > 12 && sVal > 0.65));
      // 4. Heavy-throttle launch / burnout wheelspin
      const condBurnout = throttle > 0.75 && sVal > 0.95 && speedAbs > 1.0;

      if (!condBrake && !condHandbrake && !condCorner && !condBurnout) {
        this._closeStroke(key);
        return;
      }

      const iBrake = condBrake
        ? Math.min(1, Math.max(0, (braking - 0.35) / 0.55) * 0.45 + Math.max(0, (sVal - 0.72) / 0.75) * 0.75 + Math.max(0, (brakeKappa - 0.10) / 0.15) * 0.35)
        : 0;
      const iHb = condHandbrake
        ? Math.min(1, Math.max(0, (handbrake - 0.25) / 0.50) * 0.55 + Math.min(1, sVal / 1.35) * 0.55)
        : 0;
      const iCorner = (speedAbs > 3.0 && sVal > 1.15)
        ? Math.min(1, (sVal - 1.15) / 0.85)
        : 0;
      const iDrift = (speedAbs > 3.0 && driftAngleDeg > 12 && sVal > 0.65)
        ? Math.min(1, ((driftAngleDeg - 12) / 18) * 0.55 + ((sVal - 0.65) / 0.90) * 0.65)
        : 0;
      const iBurnout = condBurnout
        ? Math.min(1, ((throttle - 0.75) / 0.25) * 0.45 + ((sVal - 0.95) / 0.85) * 0.70)
        : 0;

      const stress = Math.max(iBrake, iHb, iCorner, iDrift, iBurnout);
      alpha = Math.min(0.86, 0.22 + stress * 0.64);
      halfWidth = 0.145 + stress * 0.050;
      normalOff = 0.026;
      tread = 1.0;
    }

    if (normal) {
      this._norm.copy(normal).normalize();
    } else {
      this._norm.set(0, 1, 0);
    }
    const cx = point.x + this._norm.x * normalOff;
    const cy = point.y + this._norm.y * normalOff;
    const cz = point.z + this._norm.z * normalOff;

    const baseCol = SURFACE_COLORS[surface] || SURFACE_COLORS.asphalt;
    const cr = baseCol.r * shade;
    const cg = baseCol.g * shade;
    const cb = baseCol.b * shade;

    const prev = this._getPrev(key);
    if (!prev) {
      this._setPrev(key, cx, cy, cz, cr, cg, cb, tread);
      return;
    }

    const dx = cx - prev.x, dy = cy - prev.y, dz = cz - prev.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.20) return;
    if (dist > 5.5) {
      this._closeStroke(key);
      this._setPrev(key, cx, cy, cz, cr, cg, cb, tread);
      return;
    }

    this._dir.set(dx, dy, dz).divideScalar(dist);

    // Curvature-adaptive sampling step: 0.34m on straights/gentle arcs, 0.22m on sharp turns
    let minDist = 0.24;
    if (prev.hasSide) {
      const dot = Math.max(-1, Math.min(1, this._dir.x * prev.dx + this._dir.y * prev.dy + this._dir.z * prev.dz));
      const turnT = Math.max(0, Math.min(1, (1 - dot) / 0.035));
      minDist = 0.34 - turnT * 0.12;
      if (prev.segCount < 2) minDist = Math.min(minDist, 0.26);
    }
    if (dist < minDist) return;

    this._side.crossVectors(this._dir, this._norm);
    if (this._side.lengthSq() < 1e-6) {
      this._side.set(1, 0, 0);
    } else {
      this._side.normalize();
    }
    this._side.multiplyScalar(halfWidth);

    const sx1 = this._side.x, sy1 = this._side.y, sz1 = this._side.z;
    // Slightly tapered leading tip on segment 0 to eliminate blunt stroke starts
    const sx0 = prev.hasSide ? prev.sx : sx1 * 0.72;
    const sy0 = prev.hasSide ? prev.sy : sy1 * 0.72;
    const sz0 = prev.hasSide ? prev.sz : sz1 * 0.72;

    // Smooth 3-segment stroke start fade-in (0.0 -> 0.42 -> 0.80 -> 1.0)
    const fadeIn = prev.segCount === 0 ? 0.42 : prev.segCount === 1 ? 0.80 : 1.0;
    const a1 = alpha * fadeIn;
    const a0 = prev.hasSide ? prev.alpha : 0.0;
    const r0 = prev.hasSide ? prev.r : cr;
    const g0 = prev.hasSide ? prev.g : cg;
    const b0 = prev.hasSide ? prev.b : cb;
    const t0 = prev.hasSide ? prev.tread : tread;

    const seg = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_SEGMENTS;
    this.totalSeq += 1;
    const seq1 = this.totalSeq;
    const seq0 = prev.hasSide ? prev.seq : Math.max(1, seq1 - 1);

    const attrs = this.mesh.geometry.attributes;
    const posArr = attrs.position.array;
    const colArr = attrs.aColor.array;
    const alphaArr = attrs.aAlpha.array;
    const treadArr = attrs.aTread.array;
    const seqArr = attrs.aSeq.array;
    const p = seg * 12;

    posArr[p] = prev.x - sx0; posArr[p + 1] = prev.y - sy0; posArr[p + 2] = prev.z - sz0;
    posArr[p + 3] = prev.x + sx0; posArr[p + 4] = prev.y + sy0; posArr[p + 5] = prev.z + sz0;
    posArr[p + 6] = cx - sx1; posArr[p + 7] = cy - sy1; posArr[p + 8] = cz - sz1;
    posArr[p + 9] = cx + sx1; posArr[p + 10] = cy + sy1; posArr[p + 11] = cz + sz1;

    colArr[p] = r0; colArr[p + 1] = g0; colArr[p + 2] = b0;
    colArr[p + 3] = r0; colArr[p + 4] = g0; colArr[p + 5] = b0;
    colArr[p + 6] = cr; colArr[p + 7] = cg; colArr[p + 8] = cb;
    colArr[p + 9] = cr; colArr[p + 10] = cg; colArr[p + 11] = cb;

    const av = seg * 4;
    alphaArr[av] = a0; alphaArr[av + 1] = a0;
    alphaArr[av + 2] = a1; alphaArr[av + 3] = a1;
    treadArr[av] = t0; treadArr[av + 1] = t0;
    treadArr[av + 2] = tread; treadArr[av + 3] = tread;
    seqArr[av] = seq0; seqArr[av + 1] = seq0;
    seqArr[av + 2] = seq1; seqArr[av + 3] = seq1;

    prev.prevSeg = prev.lastSeg; prev.prevSeq = prev.lastSeq;
    prev.lastSeg = seg; prev.lastSeq = seq1;
    prev.x = cx; prev.y = cy; prev.z = cz; prev.hasSide = true;
    prev.sx = sx1; prev.sy = sy1; prev.sz = sz1;
    prev.dx = this._dir.x; prev.dy = this._dir.y; prev.dz = this._dir.z;
    prev.alpha = a1; prev.r = cr; prev.g = cg; prev.b = cb; prev.tread = tread;
    prev.seq = seq1; prev.segCount += 1;
    if (this._writeCount === 0) this._writeStart = seg;
    if (this._writeCount < MAX_SEGMENTS) this._writeCount += 1;
    this._dirty = true;
  }

  _uploadRingAttr(attr, stride, s0, c0, c1) {
    attr.clearUpdateRanges();
    attr.addUpdateRange(s0 * stride, c0 * stride);
    if (c1 > 0) attr.addUpdateRange(0, c1 * stride);
    attr.needsUpdate = true;
  }

  flush() {
    this.mat.uniforms.uHeadSeq.value = this.totalSeq;
    if (!this._dirty) return;
    this._dirty = false;

    const drawnSegs = this.totalSeq < MAX_SEGMENTS ? this.totalSeq : MAX_SEGMENTS;
    this.mesh.geometry.setDrawRange(0, drawnSegs * 6);
    this.mesh.visible = drawnSegs > 0;

    const attrs = this.mesh.geometry.attributes;
    if (this._fullUpload || this._writeCount >= MAX_SEGMENTS) {
      attrs.position.clearUpdateRanges();
      attrs.aColor.clearUpdateRanges();
      attrs.aAlpha.clearUpdateRanges();
      attrs.aTread.clearUpdateRanges();
      attrs.aSeq.clearUpdateRanges();
      attrs.position.needsUpdate = true;
      attrs.aColor.needsUpdate = true;
      attrs.aAlpha.needsUpdate = true;
      attrs.aTread.needsUpdate = true;
      attrs.aSeq.needsUpdate = true;
    } else {
      const hasWrites = this._writeCount > 0;
      const s0 = this._writeStart;
      const c0 = hasWrites ? Math.min(this._writeCount, MAX_SEGMENTS - s0) : 0;
      const c1 = hasWrites ? this._writeCount - c0 : 0;

      if (hasWrites) {
        this._uploadRingAttr(attrs.aColor, 12, s0, c0, c1);
        this._uploadRingAttr(attrs.aTread, 4, s0, c0, c1);
        this._uploadRingAttr(attrs.aSeq, 4, s0, c0, c1);
      }

      if (hasWrites || this._closePosCount > 0) {
        attrs.position.clearUpdateRanges();
        if (hasWrites) {
          attrs.position.addUpdateRange(s0 * 12, c0 * 12);
          if (c1 > 0) attrs.position.addUpdateRange(0, c1 * 12);
        }
        for (let k = 0; k < this._closePosCount; k++) {
          attrs.position.addUpdateRange(this._closePosSegs[k] * 12, 12);
        }
        attrs.position.needsUpdate = true;
      }

      if (hasWrites || this._closeAlphaCount > 0) {
        attrs.aAlpha.clearUpdateRanges();
        if (hasWrites) {
          attrs.aAlpha.addUpdateRange(s0 * 4, c0 * 4);
          if (c1 > 0) attrs.aAlpha.addUpdateRange(0, c1 * 4);
        }
        for (let k = 0; k < this._closeAlphaCount; k++) {
          attrs.aAlpha.addUpdateRange(this._closeAlphaSegs[k] * 4, 4);
        }
        attrs.aAlpha.needsUpdate = true;
      }
    }

    this._writeStart = -1;
    this._writeCount = 0;
    this._closePosCount = 0;
    this._closeAlphaCount = 0;
    this._fullUpload = false;
  }

  clear() {
    this.prevPoints.fill(null);
    this._prevPointsMap.clear();
    const attrs = this.mesh.geometry.attributes;
    attrs.position.clearUpdateRanges();
    attrs.aColor.clearUpdateRanges();
    attrs.aAlpha.clearUpdateRanges();
    attrs.aTread.clearUpdateRanges();
    attrs.aSeq.clearUpdateRanges();
    attrs.aAlpha.array.fill(0);
    attrs.aSeq.array.fill(0);
    attrs.aAlpha.needsUpdate = true;
    attrs.aSeq.needsUpdate = true;
    this.cursor = 0;
    this.totalSeq = 0;
    this._dirty = false;
    this._writeStart = -1;
    this._writeCount = 0;
    this._closePosCount = 0;
    this._closeAlphaCount = 0;
    this._fullUpload = false;
    this.mesh.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
    this.mat.uniforms.uHeadSeq.value = 0;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
