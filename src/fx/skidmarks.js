import * as THREE from 'three';

const MAX_SEGMENTS = 3200;

export class SkidmarkSystem {
  constructor(scene, skidTexture = null) {
    this.scene = scene;
    this.cursor = 0;
    this._dirty = false;
    this.prevPoints = new Map();
    this._dir = new THREE.Vector3();
    this._side = new THREE.Vector3();

    const positions = new Float32Array(MAX_SEGMENTS * 12);
    const alphas = new Float32Array(MAX_SEGMENTS * 4);
    const uvs = new Float32Array(MAX_SEGMENTS * 8);
    const indices = new Uint32Array(MAX_SEGMENTS * 6);
    for (let i = 0; i < MAX_SEGMENTS; i++) {
      const v = i * 4, idx = i * 6, u = i * 8;
      indices[idx] = v; indices[idx + 1] = v + 2; indices[idx + 2] = v + 1;
      indices[idx + 3] = v + 1; indices[idx + 4] = v + 2; indices[idx + 5] = v + 3;
      uvs[u] = 0; uvs[u + 1] = 0; uvs[u + 2] = 1; uvs[u + 3] = 0;
      uvs[u + 4] = 0; uvs[u + 5] = 1; uvs[u + 6] = 1; uvs[u + 7] = 1;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      uniforms: {
        uHasMap: { value: skidTexture ? 1.0 : 0.0 },
        uMap: { value: skidTexture },
        uColor: { value: new THREE.Color(0x060709) },
      },
      vertexShader: `attribute float aAlpha; varying float vAlpha; varying vec2 vUv;
        void main() { vAlpha = aAlpha; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uHasMap; uniform sampler2D uMap; uniform vec3 uColor;
        varying float vAlpha; varying vec2 vUv;
        void main() { if (vAlpha <= 0.005) discard;
          float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
          float texA = uHasMap > 0.5 ? texture2D(uMap, vUv).a : 1.0;
          gl_FragColor = vec4(uColor, vAlpha * edge * texA); }`,
    });

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.scene.add(this.mesh);
  }

  addWheelMark(key, point, normal, slip, surface = 'asphalt') {
    const thresh = surface === 'grass' ? 0.5 : 0.62;
    if (slip < thresh || !point) { this.prevPoints.delete(key); return; }

    const cy = point.y + 0.036;
    const prev = this.prevPoints.get(key);
    if (!prev) {
      this.prevPoints.set(key, { x: point.x, y: cy, z: point.z });
      return;
    }

    const dx = point.x - prev.x, dy = cy - prev.y, dz = point.z - prev.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.28) return;
    if (dist > 6.0) { prev.x = point.x; prev.y = cy; prev.z = point.z; return; }

    this._dir.set(dx, dy, dz).divideScalar(dist);
    this._side.crossVectors(this._dir, normal).normalize().multiplyScalar(0.165);

    const seg = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_SEGMENTS;
    const posArr = this.mesh.geometry.attributes.position.array;
    const alphaArr = this.mesh.geometry.attributes.aAlpha.array;
    const p = seg * 12, sx = this._side.x, sy = this._side.y, sz = this._side.z;

    posArr[p] = prev.x - sx; posArr[p + 1] = prev.y - sy; posArr[p + 2] = prev.z - sz;
    posArr[p + 3] = prev.x + sx; posArr[p + 4] = prev.y + sy; posArr[p + 5] = prev.z + sz;
    posArr[p + 6] = point.x - sx; posArr[p + 7] = cy - sy; posArr[p + 8] = point.z - sz;
    posArr[p + 9] = point.x + sx; posArr[p + 10] = cy + sy; posArr[p + 11] = point.z + sz;

    const a = Math.min(0.86, (slip - thresh) * 0.82 + 0.26);
    const av = seg * 4;
    alphaArr[av] = alphaArr[av + 1] = alphaArr[av + 2] = alphaArr[av + 3] = a;
    prev.x = point.x; prev.y = cy; prev.z = point.z;
    this._dirty = true;
  }

  flush() {
    if (!this._dirty) return;
    this._dirty = false;
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.aAlpha.needsUpdate = true;
  }

  clear() {
    this.prevPoints.clear();
    this.mesh.geometry.attributes.aAlpha.array.fill(0);
    this.mesh.geometry.attributes.aAlpha.needsUpdate = true;
    this.cursor = 0;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
