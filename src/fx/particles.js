import * as THREE from 'three';

const MAX_PARTICLES = 1000;
const RAIN_COUNT = 3600;

export class ParticleSystem {
  constructor(scene) {
    this.scene = scene; this.cursor = 0; this.activeCount = 0;
    this._needsUpload = false; this.isRain = false;
    this._tmpVel = { x: 0, y: 0, z: 0 };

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
        void main(){vC=aColor;vA=aAlpha;vec4 mv=modelViewMatrix*vec4(position,1.);gl_PointSize=clamp(aSize*(240./max(1.,-mv.z)),1.,42.);gl_Position=projectionMatrix*mv;}`,
      fragmentShader: `varying vec3 vC;varying float vA;void main(){if(vA<=.005)discard;gl_FragColor=vec4(vC,smoothstep(.5,.08,length(gl_PointCoord-.5))*vA);}`,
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
  }

  setRain(enabled) { this.isRain = !!enabled; this.rainMesh.visible = this.isRain; }

  emit(pos, vel, colorHex, size = 1.0, life = 0.8) {
    if (life <= 0) return;
    const i = this.cursor; this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    if (this.life[i] <= 0) this.activeCount++;
    const i3 = i * 3;
    this.positions[i3] = pos.x + (Math.random() - 0.5) * 0.22;
    this.positions[i3 + 1] = pos.y + 0.08;
    this.positions[i3 + 2] = pos.z + (Math.random() - 0.5) * 0.22;
    this.velocities[i3] = vel.x + (Math.random() - 0.5) * 1.2;
    this.velocities[i3 + 1] = vel.y + Math.random() * 0.7;
    this.velocities[i3 + 2] = vel.z + (Math.random() - 0.5) * 1.2;
    this.colors[i3] = ((colorHex >> 16) & 255) / 255;
    this.colors[i3 + 1] = ((colorHex >> 8) & 255) / 255;
    this.colors[i3 + 2] = (colorHex & 255) / 255;
    this.sizes[i] = size; this.life[i] = this.maxLife[i] = life;
    this._needsUpload = true; this.points.visible = true;
  }

  emitSmoke(pos, carVel, isGrass = false, intensity = 1.0) {
    this._tmpVel.x = carVel.x * 0.14; this._tmpVel.y = isGrass ? 0.75 : 0.52; this._tmpVel.z = carVel.z * 0.14;
    this.emit(pos, this._tmpVel, isGrass ? 0x8b7c5e : 0xd0d5dc, (isGrass ? 0.65 : 0.74) * Math.min(1.35, 0.75 + intensity * 0.35), isGrass ? 0.5 : 0.72);
  }

  emitSparks(pos, count = 6) {
    for (let k = 0; k < count; k++) {
      this._tmpVel.x = (Math.random() - 0.5) * 10; this._tmpVel.y = 1.5 + Math.random() * 5.5; this._tmpVel.z = (Math.random() - 0.5) * 10;
      this.emit(pos, this._tmpVel, k % 2 === 0 ? 0xffd166 : 0xff6b2b, 0.45, 0.26 + Math.random() * 0.2);
    }
  }

  emitNitroTrail(pos, vel) {
    this._tmpVel.x = (vel?.x || 0) * 0.25 + (Math.random() - 0.5) * 2.2;
    this._tmpVel.y = 0.25 + Math.random() * 0.7;
    this._tmpVel.z = (vel?.z || 0) * 0.25 + (Math.random() - 0.5) * 2.2;
    this.emit(pos, this._tmpVel, Math.random() < 0.72 ? 0x22d3ee : 0xff8c2b, 0.42 + Math.random() * 0.2, 0.2 + Math.random() * 0.12);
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
        this.velocities[i3] *= 1 - dt * 1.6; this.velocities[i3 + 2] *= 1 - dt * 1.6;
        this.sizes[i] += dt * 0.45; alphas[i] = (this.life[i] / this.maxLife[i]) * 0.22;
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
  }
}
