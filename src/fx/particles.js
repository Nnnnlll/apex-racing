import * as THREE from 'three';

const MAX_PARTICLES = 1600;
const RAIN_COUNT = 3600;
const SLIP_COUNT = 9;
const WAKE_LANES = [-0.72, 0.0, 0.72];

export class ParticleSystem {
  constructor(scene) {
    this.scene = scene; this.cursor = 0; this.activeCount = 0;
    this._needsUpload = false; this.isRain = false;
    this._tmpVel = { x: 0, y: 0, z: 0 };
    this._tmpPos = { x: 0, y: 0, z: 0 };
    this._wakeFwd = new THREE.Vector3();
    this._wakeRight = new THREE.Vector3();
    this._slipVis = 0;
    this._slipFwd = new THREE.Vector3(); this._slipRight = new THREE.Vector3();
    this._slipUp = new THREE.Vector3(); this._slipP = new THREE.Vector3();

    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.velocities = new Float32Array(MAX_PARTICLES * 3);
    this.colors = new Float32Array(MAX_PARTICLES * 3);
    this.sizes = new Float32Array(MAX_PARTICLES);
    this.alphas = new Float32Array(MAX_PARTICLES);
    this.seeds = new Float32Array(MAX_PARTICLES);
    this.alphaScales = new Float32Array(MAX_PARTICLES).fill(0.14);
    this.gravities = new Float32Array(MAX_PARTICLES);
    this.growRates = new Float32Array(MAX_PARTICLES).fill(0.85);
    this.life = new Float32Array(MAX_PARTICLES);
    this.maxLife = new Float32Array(MAX_PARTICLES).fill(1);
    for (let i = 0; i < MAX_PARTICLES; i++) this.positions[i * 3 + 1] = -9999;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(this.seeds, 1));
    geo.setDrawRange(0, 0);

    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.NormalBlending,
      uniforms: { uLightScale: { value: 1.0 } },
      vertexShader: `attribute vec3 aColor;attribute float aSize,aAlpha,aSeed;varying vec3 vC;varying float vA,vSeed;
        void main(){vC=aColor;vA=aAlpha;vSeed=aSeed;vec4 mv=modelViewMatrix*vec4(position,1.);gl_PointSize=clamp(aSize*(320./max(1.,-mv.z)),2.,112.);gl_Position=projectionMatrix*mv;}`,
      fragmentShader: `uniform float uLightScale;varying vec3 vC;varying float vA,vSeed;
        void main(){if(vA<=.004)discard;vec2 p=gl_PointCoord-.5;float ang=atan(p.y,p.x)+vSeed*6.2831853;
        float puff=.90+.10*sin(ang*3.+vSeed*11.3)+.06*cos(ang*5.-vSeed*7.1);
        float d=length(p)/puff;float s=smoothstep(.5,.06,d);float core=smoothstep(.34,.0,d)*.25;
        gl_FragColor=vec4(vC*uLightScale,clamp(s*s+core,0.,1.)*vA);}`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false; this.points.visible = false;
    this.points.matrixAutoUpdate = false; this.points.updateMatrix();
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
    this.rainMesh.matrixAutoUpdate = false; this.rainMesh.updateMatrix();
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
    this.slipMesh.matrixAutoUpdate = false; this.slipMesh.updateMatrix();
    this.scene.add(this.slipMesh);
  }

  setRain(enabled) { this.isRain = !!enabled; this.rainMesh.visible = this.isRain; }

  setEnvironmentTint(isNight, isRain) {
    this.mat.uniforms.uLightScale.value = isNight ? 0.38 : (isRain ? 0.86 : 1.0);
  }

  _emitRaw(pos, vel, colorHex, size, life, alphaScale, gravity, growRate, sp, sv) {
    if (life <= 0) return;
    let i;
    if (this.activeCount < MAX_PARTICLES) {
      i = this.activeCount++;
    } else {
      i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    }
    const i3 = i * 3;
    this.positions[i3] = pos.x + (Math.random() - 0.5) * sp;
    this.positions[i3 + 1] = pos.y + 0.10;
    this.positions[i3 + 2] = pos.z + (Math.random() - 0.5) * sp;
    this.velocities[i3] = vel.x + (Math.random() - 0.5) * sv;
    this.velocities[i3 + 1] = vel.y + Math.random() * 0.55;
    this.velocities[i3 + 2] = vel.z + (Math.random() - 0.5) * sv;
    this.colors[i3] = ((colorHex >> 16) & 255) / 255;
    this.colors[i3 + 1] = ((colorHex >> 8) & 255) / 255;
    this.colors[i3 + 2] = (colorHex & 255) / 255;
    this.sizes[i] = size;
    this.alphas[i] = 0;
    this.seeds[i] = Math.random();
    this.alphaScales[i] = alphaScale;
    this.gravities[i] = gravity;
    this.growRates[i] = growRate;
    this.life[i] = this.maxLife[i] = life;
    this._needsUpload = true;
    this.points.visible = true;
  }

  emit(pos, vel, colorHex, size = 1.0, life = 0.8, opts = null) {
    this._emitRaw(
      pos, vel, colorHex, size, life,
      opts?.alphaScale ?? 0.14,
      opts?.gravity ?? 0.0,
      opts?.growRate ?? 0.85,
      opts?.spreadPos ?? 0.16,
      opts?.spreadVel ?? 0.9
    );
  }

  emitSmoke(pos, carVel, isGrass = false, intensity = 1.0) {
    this._tmpVel.x = carVel.x * 0.12; this._tmpVel.y = isGrass ? 0.78 : 0.48; this._tmpVel.z = carVel.z * 0.12;
    const col = isGrass ? (Math.random() < 0.38 ? 0x5c7a3e : 0x8e7d5c) : 0xadb4bc;
    const sz = (isGrass ? 0.85 : 1.0) * Math.min(1.38, 0.78 + intensity * 0.32);
    this._emitRaw(pos, this._tmpVel, col, sz, isGrass ? 0.58 : 0.82, isGrass ? 0.22 : 0.16, 0.0, isGrass ? 1.15 : 0.95, 0.16, 0.9);
  }

  emitCurbDust(pos, carVel, speedMs = 20) {
    const sf = Math.min(1.25, 0.65 + speedMs * 0.015);
    this._tmpVel.x = carVel.x * 0.18;
    this._tmpVel.y = 0.62 + speedMs * 0.014;
    this._tmpVel.z = carVel.z * 0.18;
    const col = Math.random() < 0.55 ? 0xc2b7a3 : 0xaba192;
    this._emitRaw(pos, this._tmpVel, col, (0.72 + Math.random() * 0.44) * sf, 0.44 + Math.random() * 0.18, 0.30, 0.0, 1.25, 0.24, 1.35);
  }

  emitOffTrackDust(pos, carVel, surface = 'runoff', speedMs = 15) {
    const sf = Math.min(1.35, 0.72 + speedMs * 0.016);
    const isRunoff = surface === 'runoff';
    this._tmpVel.x = carVel.x * 0.20;
    this._tmpVel.y = (isRunoff ? 0.96 : 0.86) + speedMs * 0.024;
    this._tmpVel.z = carVel.z * 0.20;
    const col = isRunoff
      ? (Math.random() < 0.55 ? 0xc9b592 : 0xb8a17d)
      : (Math.random() < 0.55 ? 0x917e5b : 0x6f8048);
    this._emitRaw(pos, this._tmpVel, col, (1.08 + Math.random() * 0.76) * sf, 0.70 + Math.random() * 0.42, 0.44, 0.0, 1.48, 0.34, 1.85);
    // 25% chance of parabolic gravel/dirt chip projectile
    if (Math.random() < 0.25) {
      this._tmpVel.x = carVel.x * 0.32 + (Math.random() - 0.5) * 3.8;
      this._tmpVel.y = 2.0 + Math.random() * 2.6 + speedMs * 0.04;
      this._tmpVel.z = carVel.z * 0.32 + (Math.random() - 0.5) * 3.8;
      this._emitRaw(pos, this._tmpVel, isRunoff ? 0x8d7b5e : 0x5c4e38, 0.16 + Math.random() * 0.12, 0.45 + Math.random() * 0.25, 0.78, -11.5, 0.0, 0.22, 1.6);
    }
  }

  emitWaterSpray(pos, carVel, speedMs = 20) {
    this._tmpVel.x = carVel.x * 0.28;
    this._tmpVel.y = 1.05 + speedMs * 0.032;
    this._tmpVel.z = carVel.z * 0.28;
    this._emitRaw(pos, this._tmpVel, 0xc6d7e8, 1.0 + Math.random() * 0.54, 0.42 + Math.random() * 0.18, 0.34, 0.0, 1.50, 0.26, 1.5);
  }

  emitRainWake(carPos, carQuat, carVel, speedMs = 25) {
    if (!carPos || !carQuat) return;
    this._wakeFwd.set(0, 0, -1).applyQuaternion(carQuat);
    this._wakeRight.set(1, 0, 0).applyQuaternion(carQuat);
    const sf = Math.min(1.4, 0.7 + speedMs * 0.015);
    const side = WAKE_LANES[(Math.random() * 3) | 0];
    this._tmpPos.x = carPos.x - this._wakeFwd.x * 2.35 + this._wakeRight.x * side;
    this._tmpPos.y = carPos.y - 0.52 + Math.random() * 0.28;
    this._tmpPos.z = carPos.z - this._wakeFwd.z * 2.35 + this._wakeRight.z * side;
    this._tmpVel.x = carVel.x * 0.24 - this._wakeFwd.x * 2.5 + this._wakeRight.x * side * 0.9;
    this._tmpVel.y = 1.15 + speedMs * 0.035 + Math.random() * 0.6;
    this._tmpVel.z = carVel.z * 0.24 - this._wakeFwd.z * 2.5 + this._wakeRight.z * side * 0.9;
    this._emitRaw(this._tmpPos, this._tmpVel, 0xc6d7e8, (1.42 + Math.random() * 0.96) * sf, 0.50 + Math.random() * 0.26, 0.32, 0.0, 1.92, 0.35, 1.7);
  }

  emitSparks(pos, count = 3) {
    for (let k = 0; k < count; k++) {
      this._tmpVel.x = (Math.random() - 0.5) * 4.8; this._tmpVel.y = 0.8 + Math.random() * 2.4; this._tmpVel.z = (Math.random() - 0.5) * 4.8;
      this._emitRaw(pos, this._tmpVel, k % 2 === 0 ? 0xffd166 : 0xff7a33, 0.26, 0.14 + Math.random() * 0.08, 0.85, -8.0, 0.0, 0.16, 0.9);
    }
  }

  emitNitroTrail(pos, vel) {
    this._tmpVel.x = (vel?.x || 0) * 0.25 + (Math.random() - 0.5) * 2.2;
    this._tmpVel.y = 0.25 + Math.random() * 0.7;
    this._tmpVel.z = (vel?.z || 0) * 0.25 + (Math.random() - 0.5) * 2.2;
    this._emitRaw(pos, this._tmpVel, Math.random() < 0.72 ? 0x22d3ee : 0xff8c2b, 0.42 + Math.random() * 0.2, 0.2 + Math.random() * 0.12, 0.26, 0.0, 0.65, 0.16, 0.9);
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
      const geo = this.points.geometry;
      const attrs = geo.attributes;
      const pos = this.positions, vel = this.velocities, col = this.colors;
      const sizes = this.sizes, alphas = this.alphas, seeds = this.seeds;
      const alphaScales = this.alphaScales, gravities = this.gravities, growRates = this.growRates;
      const life = this.life, maxLife = this.maxLife;
      const drag = Math.max(0, 1 - dt * 1.8);

      let i = 0;
      while (i < this.activeCount) {
        const remLife = life[i] - dt;
        if (remLife <= 0) {
          const last = --this.activeCount;
          if (i !== last) {
            const i3 = i * 3, l3 = last * 3;
            pos[i3] = pos[l3]; pos[i3 + 1] = pos[l3 + 1]; pos[i3 + 2] = pos[l3 + 2];
            vel[i3] = vel[l3]; vel[i3 + 1] = vel[l3 + 1]; vel[i3 + 2] = vel[l3 + 2];
            col[i3] = col[l3]; col[i3 + 1] = col[l3 + 1]; col[i3 + 2] = col[l3 + 2];
            sizes[i] = sizes[last];
            alphas[i] = alphas[last];
            seeds[i] = seeds[last];
            alphaScales[i] = alphaScales[last];
            gravities[i] = gravities[last];
            growRates[i] = growRates[last];
            life[i] = life[last];
            maxLife[i] = maxLife[last];
          }
          continue;
        }
        life[i] = remLife;
        const i3 = i * 3;
        vel[i3 + 1] += gravities[i] * dt;
        pos[i3] += vel[i3] * dt;
        pos[i3 + 1] += vel[i3 + 1] * dt;
        pos[i3 + 2] += vel[i3 + 2] * dt;
        vel[i3] *= drag; vel[i3 + 2] *= drag;
        sizes[i] += dt * growRates[i];
        const rem = remLife / maxLife[i];
        const age = 1 - rem;
        const fadeIn = age < 0.14 ? age / 0.14 : 1;
        alphas[i] = fadeIn * rem * Math.sqrt(rem) * alphaScales[i];
        i++;
      }

      const n = this.activeCount;
      geo.setDrawRange(0, n);
      if (n > 0) {
        const n3 = n * 3;
        attrs.position.clearUpdateRanges(); attrs.position.addUpdateRange(0, n3); attrs.position.needsUpdate = true;
        attrs.aColor.clearUpdateRanges(); attrs.aColor.addUpdateRange(0, n3); attrs.aColor.needsUpdate = true;
        attrs.aSize.clearUpdateRanges(); attrs.aSize.addUpdateRange(0, n); attrs.aSize.needsUpdate = true;
        attrs.aAlpha.clearUpdateRanges(); attrs.aAlpha.addUpdateRange(0, n); attrs.aAlpha.needsUpdate = true;
        attrs.aSeed.clearUpdateRanges(); attrs.aSeed.addUpdateRange(0, n); attrs.aSeed.needsUpdate = true;
        this.points.visible = true;
      } else {
        this.points.visible = false;
        this._needsUpload = false;
      }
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
