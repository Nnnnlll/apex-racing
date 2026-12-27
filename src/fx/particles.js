import * as THREE from 'three';

const MAX_PARTICLES = 1000;
const RAIN_COUNT = 3600;
const SLIP_COUNT = 9;

export class ParticleSystem {
  constructor(scene) {
    this.scene = scene; this.cursor = 0; this.activeCount = 0;
    this._needsUpload = false; this.isRain = false;
    this._tmpVel = { x: 0, y: 0, z: 0 };
    this._slipVis = 0;
    this._slipFwd = new THREE.Vector3(); this._slipRight = new THREE.Vector3();
    this._slipUp = new THREE.Vector3(); this._slipP = new THREE.Vector3();

    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.velocities = new Float32Array(MAX_PARTICLES * 3);
    this.colors = new Float32Array(MAX_PARTICLES * 3);
    this.sizes = new Float32Array(MAX_PARTICLES);
    this.life = new Float32Array(MAX_PARTICLES);
    this.maxLife = new Float32Array(MAX_PARTICLES).fill(1);
    for (let i = 0; i < MAX_PARTICLES; i++) this.positions[i * 3 + 1] = -9999;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1));

    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.NormalBlending,
      vertexShader: `attribute vec3 aColor;attribute float aSize,aAlpha;varying vec3 vC;varying float vA;
        void main(){vC=aColor;vA=aAlpha;vec4 mv=modelViewMatrix*vec4(position,1.);gl_PointSize=clamp(aSize*(320./max(1.,-mv.z)),2.,64.);gl_Position=projectionMatrix*mv;}`,
      fragmentShader: `varying vec3 vC;varying float vA;void main(){if(vA<=.004)discard;float d=length(gl_PointCoord-.5);float s=smoothstep(.5,.02,d);gl_FragColor=vec4(vC,s*s*vA);}`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false; this.points.visible = false;
    this.scene.add(this.points);

    const rainPos = new Float32Array(RAIN_COUNT * 6);
    this.rainOffsets = new Float32Array(RAIN_COUNT * 3);
    this.rainSpeeds = new Float32Array(RAIN_COUNT);
    for (let i = 0; i < RAIN_COUNT; i++) {
      this.rainOffsets[i * 3] = (Math.random() - 0.5) * 85;
      this.rainOffsets[i * 3 + 1] = Math.random() * 40;
      this.rainOffsets[i * 3 + 2] = (Math.random() - 0.5) * 85;
      this.rainSpeeds[i] = 28 + Math.random() * 14;
    }
    this.rainMesh = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(rainPos, 3)),
      new THREE.LineBasicMaterial({ color: 0xcbd8e8, transparent: true, opacity: 0.34, depthWrite: false })
    );
    this.rainMesh.frustumCulled = false; this.rainMesh.visible = false;
    this.scene.add(this.rainMesh);

    const slipPos = new Float32Array(SLIP_COUNT * 6);
    this.slipOffsets = new Float32Array(SLIP_COUNT * 4); // x, y, f(z forward), len
    for (let i = 0; i < SLIP_COUNT; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const o4 = i * 4;
      this.slipOffsets[o4] = side * (1.28 + Math.random() * 0.72);
      this.slipOffsets[o4 + 1] = 0.22 + Math.random() * 0.68;
      this.slipOffsets[o4 + 2] = -2.8 + Math.random() * 10.5;
      this.slipOffsets[o4 + 3] = 1.4 + Math.random() * 1.4;
    }
    this.slipMat = new THREE.LineBasicMaterial({ color: 0xdcf4ff, transparent: true, opacity: 0, depthWrite: false });
    this.slipMesh = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(slipPos, 3)),
      this.slipMat
    );
    this.slipMesh.frustumCulled = false; this.slipMesh.visible = false;
    this.scene.add(this.slipMesh);
  }

  setRain(enabled) { this.isRain = !!enabled; this.rainMesh.visible = this.isRain; }

  emit(pos, vel, colorHex, size = 1.0, life = 0.8) {
    if (life <= 0) return;
    const i = this.cursor; this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    if (this.life[i] <= 0) this.activeCount++;
    const i3 = i * 3;
    this.positions[i3] = pos.x + (Math.random() - 0.5) * 0.16;
    this.positions[i3 + 1] = pos.y + 0.10;
    this.positions[i3 + 2] = pos.z + (Math.random() - 0.5) * 0.16;
    this.velocities[i3] = vel.x + (Math.random() - 0.5) * 0.9;
    this.velocities[i3 + 1] = vel.y + Math.random() * 0.55;
    this.velocities[i3 + 2] = vel.z + (Math.random() - 0.5) * 0.9;
    this.colors[i3] = ((colorHex >> 16) & 255) / 255;
    this.colors[i3 + 1] = ((colorHex >> 8) & 255) / 255;
    this.colors[i3 + 2] = (colorHex & 255) / 255;
    this.sizes[i] = size; this.life[i] = this.maxLife[i] = life;
    this._needsUpload = true; this.points.visible = true;
  }

  emitSmoke(pos, carVel, isGrass = false, intensity = 1.0) {
    this._tmpVel.x = carVel.x * 0.12; this._tmpVel.y = isGrass ? 0.78 : 0.48; this._tmpVel.z = carVel.z * 0.12;
    const col = isGrass ? (Math.random() < 0.38 ? 0x5c7a3e : 0x8e7d5c) : 0xadb4bc;
    const sz = (isGrass ? 0.80 : 1.0) * Math.min(1.35, 0.78 + intensity * 0.32);
    this.emit(pos, this._tmpVel, col, sz, isGrass ? 0.55 : 0.80);
  }

  emitWaterSpray(pos, carVel, speedMs = 20) {
    this._tmpVel.x = carVel.x * 0.26;
    this._tmpVel.y = 0.95 + speedMs * 0.028;
    this._tmpVel.z = carVel.z * 0.26;
    this.emit(pos, this._tmpVel, 0xc6d7e8, 0.85 + Math.random() * 0.4, 0.36 + Math.random() * 0.14);
  }

  emitSparks(pos, count = 3) {
    for (let k = 0; k < count; k++) {
      this._tmpVel.x = (Math.random() - 0.5) * 4.8; this._tmpVel.y = 0.8 + Math.random() * 2.4; this._tmpVel.z = (Math.random() - 0.5) * 4.8;
      this.emit(pos, this._tmpVel, k % 2 === 0 ? 0xffd166 : 0xff7a33, 0.26, 0.14 + Math.random() * 0.08);
    }
  }

  emitNitroTrail(pos, vel) {
    this._tmpVel.x = (vel?.x || 0) * 0.25 + (Math.random() - 0.5) * 2.2;
    this._tmpVel.y = 0.25 + Math.random() * 0.7;
    this._tmpVel.z = (vel?.z || 0) * 0.25 + (Math.random() - 0.5) * 2.2;
    this.emit(pos, this._tmpVel, Math.random() < 0.72 ? 0x22d3ee : 0xff8c2b, 0.42 + Math.random() * 0.2, 0.2 + Math.random() * 0.12);
  }

  updateSlipstream(dt, carPos, carQuat, speedMs, slipstreamFactor) {
    const tgt = slipstreamFactor > 0.18 && speedMs > 20 ? THREE.MathUtils.clamp((slipstreamFactor - 0.18) / 0.62, 0, 1) : 0;
    this._slipVis = THREE.MathUtils.lerp(this._slipVis, tgt, Math.min(1, dt * (tgt > this._slipVis ? 6.5 : 5.5)));
    if (this._slipVis < 0.01 || !carPos || !carQuat) { this.slipMesh.visible = false; return; }
    this.slipMesh.visible = true;
    this.slipMat.opacity = this._slipVis * 0.13;

    this._slipFwd.set(0, 0, -1).applyQuaternion(carQuat);
    this._slipRight.set(1, 0, 0).applyQuaternion(carQuat);
    this._slipUp.set(0, 1, 0).applyQuaternion(carQuat);
    const arr = this.slipMesh.geometry.attributes.position.array;
    const flow = Math.max(24, speedMs * 0.95);
    for (let i = 0; i < SLIP_COUNT; i++) {
      const o4 = i * 4, o6 = i * 6;
      let f = this.slipOffsets[o4 + 2] - flow * dt;
      if (f < -3.2) {
        f = 7.0 + Math.random() * 2.2;
        const side = i % 2 === 0 ? -1 : 1;
        this.slipOffsets[o4] = side * (1.28 + Math.random() * 0.72);
        this.slipOffsets[o4 + 1] = 0.22 + Math.random() * 0.68;
      }
      this.slipOffsets[o4 + 2] = f;
      const sx = this.slipOffsets[o4], sy = this.slipOffsets[o4 + 1], len = this.slipOffsets[o4 + 3];
      this._slipP.copy(carPos).addScaledVector(this._slipRight, sx).addScaledVector(this._slipUp, sy).addScaledVector(this._slipFwd, f);
      arr[o6] = this._slipP.x; arr[o6 + 1] = this._slipP.y; arr[o6 + 2] = this._slipP.z;
      this._slipP.addScaledVector(this._slipFwd, -len);
      arr[o6 + 3] = this._slipP.x; arr[o6 + 4] = this._slipP.y; arr[o6 + 5] = this._slipP.z;
    }
    this.slipMesh.geometry.attributes.position.needsUpdate = true;
  }

  update(dt, cameraPos) {
    if (this.activeCount > 0 || this._needsUpload) {
      const attrs = this.points.geometry.attributes, alphas = attrs.aAlpha.array;
      for (let i = 0; i < MAX_PARTICLES; i++) {
        if (this.life[i] <= 0) { alphas[i] = 0; continue; }
        this.life[i] -= dt;
        if (this.life[i] <= 0) {
          this.life[i] = 0; this.activeCount = Math.max(0, this.activeCount - 1);
          alphas[i] = 0; this.positions[i * 3 + 1] = -9999; continue;
        }
        const i3 = i * 3;
        this.positions[i3] += this.velocities[i3] * dt;
        this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
        this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;
        this.velocities[i3] *= 1 - dt * 1.8; this.velocities[i3 + 2] *= 1 - dt * 1.8;
        this.sizes[i] += dt * 0.85;
        const rem = this.life[i] / this.maxLife[i];
        const age = 1 - rem;
        const fadeIn = age < 0.14 ? age / 0.14 : 1;
        alphas[i] = fadeIn * rem * Math.sqrt(rem) * 0.12;
      }
      attrs.position.needsUpdate = attrs.aColor.needsUpdate = attrs.aSize.needsUpdate = attrs.aAlpha.needsUpdate = true;
      if (this.activeCount === 0) { this.points.visible = false; this._needsUpload = false; }
    }
    if (this.isRain && cameraPos) {
      const rPos = this.rainMesh.geometry.attributes.position.array;
      for (let i = 0; i < RAIN_COUNT; i++) {
        const i3 = i * 3;
        this.rainOffsets[i3 + 1] -= this.rainSpeeds[i] * dt;
        if (this.rainOffsets[i3 + 1] < -4) {
          this.rainOffsets[i3 + 1] = 36;
          this.rainOffsets[i3] = (Math.random() - 0.5) * 85;
          this.rainOffsets[i3 + 2] = (Math.random() - 0.5) * 85;
        }
        const wx = cameraPos.x + this.rainOffsets[i3], wy = cameraPos.y + this.rainOffsets[i3 + 1] - 10, wz = cameraPos.z + this.rainOffsets[i3 + 2], o = i * 6;
        rPos[o] = wx; rPos[o + 1] = wy; rPos[o + 2] = wz; rPos[o + 3] = wx - 0.12; rPos[o + 4] = wy - 1.35; rPos[o + 5] = wz;
      }
      this.rainMesh.geometry.attributes.position.needsUpdate = true;
    }
  }

  dispose() {
    this.points.geometry.dispose(); this.mat.dispose();
    this.rainMesh.geometry.dispose(); this.rainMesh.material.dispose();
    this.slipMesh.geometry.dispose(); this.slipMat.dispose();
  }
}
