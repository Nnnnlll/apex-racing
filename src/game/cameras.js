import * as THREE from 'three';

export const CAMERA_MODES = ['chase', 'hood', 'bumper', 'cockpit'];
export const CAMERA_MODE_LABELS = { chase: '追尾镜头', hood: '车头盖镜头', bumper: '保险杠镜头', cockpit: '座舱镜头' };

const MOUNT_CFG = {
  hood: { r: 0, f: 0.85, u: 0.56, lf: 18, lu: 0.25, lr: 0, sh: 0.14, apex: 0.30, horizonLock: 0.55 },
  bumper: { r: 0, f: 2.15, u: -0.15, lf: 22, lu: -0.05, lr: 0, sh: 0.16, apex: 0.28, horizonLock: 0.60 },
  cockpit: { r: -0.34, f: -0.02, u: 0.28, lf: 18, lu: 0.10, lr: -0.30, sh: 0.03, apex: 0.16, horizonLock: 0.78 },
};

export class CameraController {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'chase';
    this.currentPos = new THREE.Vector3(0, 4, 10);
    this.currentLook = new THREE.Vector3(0, 1, 0);
    this.tvIndex = this.tvSwitchTimer = this.shakeAmt = this._longG = this._latG = this._apexLead = this._boostFov = this._smoothPitchY = this._driftCamBlend = 0;
    this.orbitAngle = Math.PI + 0.55;
    this._targetPos = new THREE.Vector3();
    this._targetLook = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._smoothUp = new THREE.Vector3(0, 1, 0);
    this._targetUp = new THREE.Vector3(0, 1, 0);
    this._mountFwd = new THREE.Vector3();
    this._velDir = new THREE.Vector3(0, 0, -1);
    this._chaseDir = new THREE.Vector3(0, 0, -1);
    this._smoothChaseDir = new THREE.Vector3(0, 0, -1);
    this._chaseRight = new THREE.Vector3(1, 0, 0);
    this._lookDir = new THREE.Vector3(0, 0, -1);
    this._cachedAspect = -1;
    this._cachedMob = false;
    this._lastProjAspect = camera.aspect;
    this._coarseMq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)') : null;
    this._isCoarse = !!this._coarseMq?.matches;
    this._vpHeight = typeof window !== 'undefined' ? (window.visualViewport?.height || window.innerHeight) : 0;
    this._onResize = () => {
      this._isCoarse = !!this._coarseMq?.matches;
      this._vpHeight = window.visualViewport?.height || window.innerHeight;
      this._cachedAspect = -1;
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this._onResize, { passive: true });
      window.visualViewport?.addEventListener?.('resize', this._onResize, { passive: true });
    }
  }

  setMode(mode) { if (CAMERA_MODES.includes(mode)) this.mode = mode; }
  cycleMode() { this.mode = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]; return this.mode; }
  _isMobileLandscape() {
    if (typeof window === 'undefined') return false;
    const aspect = this.camera.aspect;
    if (aspect !== this._cachedAspect) {
      this._cachedAspect = aspect;
      this._cachedMob = (this._vpHeight <= 540 || this._isCoarse) && aspect > 1.35;
    }
    return this._cachedMob;
  }

  _setFov(newFov) {
    if (Math.abs(newFov - this.camera.fov) > 1e-4 || this.camera.aspect !== this._lastProjAspect) {
      this.camera.fov = newFov;
      this.camera.updateProjectionMatrix();
      this._lastProjAspect = this.camera.aspect;
    }
  }

  dispose() {
    if (typeof window !== 'undefined' && this._onResize) {
      window.removeEventListener('resize', this._onResize);
      window.visualViewport?.removeEventListener?.('resize', this._onResize);
    }
  }

  snapToCar(carPhys) {
    this._fwd.set(0, 0, -1).applyQuaternion(carPhys.quat);
    this._up.set(0, 1, 0).applyQuaternion(carPhys.quat);
    const mob = this._isMobileLandscape();
    this.currentPos.copy(carPhys.pos).addScaledVector(this._fwd, mob ? -6.55 : -6.2).addScaledVector(this._up, mob ? 2.26 : 2.0);
    this.currentLook.copy(carPhys.pos).addScaledVector(this._fwd, mob ? 6.8 : 6.0).addScaledVector(this._up, mob ? -1.12 : 0.7);
    this._longG = this._latG = this._apexLead = this._boostFov = this._smoothPitchY = this._driftCamBlend = 0;
    this._smoothUp.set(0, 1, 0);
    this._smoothChaseDir.set(this._fwd.x, this._fwd.y * 0.25, this._fwd.z).normalize();
  }

  updateRace(dt, elapsed, carPhys, lookBack = false, visualRoot = null, groundProvider = null) {
    const basePos = visualRoot ? visualRoot.position : carPhys.pos;
    const baseQuat = visualRoot ? visualRoot.quaternion : carPhys.quat;
    this._fwd.set(0, 0, -1).applyQuaternion(baseQuat);
    this._up.set(0, 1, 0).applyQuaternion(baseQuat);
    this._right.set(1, 0, 0).applyQuaternion(baseQuat);
    const tel = carPhys.telemetry;
    const speedNorm = THREE.MathUtils.clamp(tel.speedAbs / 85, 0, 1);
    const boosting = !!tel.boosting;

    // Acceleration squat / braking dive, corner apex-look lead, nitro FOV warp & tactile local rumble
    this._longG = THREE.MathUtils.lerp(this._longG, tel.gLong || 0, Math.min(1, dt * 8.2));
    this._latG = THREE.MathUtils.lerp(this._latG, tel.gLat || 0, Math.min(1, dt * 7.0));
    const apexTarget = THREE.MathUtils.clamp((-(carPhys.steerAngle || 0) * 2.55 + (tel.gLat || 0) * 0.58) * (0.38 + speedNorm * 0.62), -2.05, 2.05);
    this._apexLead = THREE.MathUtils.lerp(this._apexLead, apexTarget, Math.min(1, dt * 7.5));
    this._boostFov = THREE.MathUtils.lerp(this._boostFov, boosting ? 7.5 : 0.0, Math.min(1, dt * (boosting ? 9.5 : 5.0)));

    const targetShake = speedNorm * 0.016 + (tel.onGrass ? 0.035 : 0) + (tel.wallHit || 0) * 0.05 + (boosting ? 0.02 : 0);
    this.shakeAmt = THREE.MathUtils.lerp(this.shakeAmt, targetShake, Math.min(1, dt * 11));
    const sx = (Math.sin(elapsed * 17.3) * 0.6 + Math.cos(elapsed * 26.7) * 0.4) * this.shakeAmt;
    const sy = (Math.cos(elapsed * 19.1) * 0.6 + Math.sin(elapsed * 29.3) * 0.4) * this.shakeAmt;

    const mob = this._isMobileLandscape();
    const isUltraWide = this.camera.aspect > 1.95;
    let targetFov = this.mode === 'chase' ? THREE.MathUtils.lerp(62, 80, speedNorm)
      : this.mode === 'cockpit' ? THREE.MathUtils.lerp(68, 78, speedNorm) : THREE.MathUtils.lerp(66, 84, speedNorm);
    if (isUltraWide) targetFov = Math.max(56, targetFov - (mob ? 2 : 4));
    this._setFov(THREE.MathUtils.lerp(this.camera.fov, targetFov + this._boostFov, Math.min(1, dt * 6.5)));

    if (lookBack) {
      this._targetPos.copy(basePos).addScaledVector(this._fwd, 5.4).addScaledVector(this._up, 1.85);
      this._targetLook.copy(basePos).addScaledVector(this._fwd, -8.0).addScaledVector(this._up, 0.8);
      this.camera.position.copy(this._targetPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this._targetLook);
      return;
    }

    if (this.mode === 'chase') {
      const vHoriz = Math.hypot(carPhys.vel.x, carPhys.vel.z);
      const movingFwd = carPhys.vel.dot(this._fwd) > 2.0 && vHoriz > 10.0;
      const absDriftDeg = Math.abs(tel.driftAngle || 0);
      const speedGate = THREE.MathUtils.clamp((vHoriz - 10.0) / 10.0, 0, 1);
      const slipGate = THREE.MathUtils.clamp((absDriftDeg - 4.0) / 14.0, 0, 1);
      const blendTarget = movingFwd ? speedGate * THREE.MathUtils.lerp(0.06, 0.40, slipGate) : 0;
      const blendRate = blendTarget > this._driftCamBlend ? 7.2 : 4.8;
      this._driftCamBlend = THREE.MathUtils.lerp(this._driftCamBlend, blendTarget, 1 - Math.exp(-blendRate * dt));

      this._chaseDir.set(this._fwd.x, this._fwd.y * 0.25, this._fwd.z);
      if (this._chaseDir.lengthSq() > 1e-6) this._chaseDir.normalize();
      if (movingFwd && this._driftCamBlend > 0.001) {
        this._velDir.set(carPhys.vel.x, 0, carPhys.vel.z).divideScalar(vHoriz);
        this._chaseDir.lerp(this._velDir, this._driftCamBlend).normalize();
      }
      this._smoothChaseDir.lerp(this._chaseDir, 1 - Math.exp(-9.0 * dt)).normalize();
      this._chaseRight.crossVectors(this._smoothChaseDir, this._worldUp);
      if (this._chaseRight.lengthSq() > 1e-6) this._chaseRight.normalize();
      else this._chaseRight.copy(this._right);

      // Elastic launch pullback, nitro stretch & heavy-braking forward press
      const squat = THREE.MathUtils.clamp(this._longG * 0.44, -0.52, 0.72) + (boosting ? 0.42 : 0) + this._driftCamBlend * 0.22;
      const dist = (mob ? THREE.MathUtils.lerp(6.55, 6.75, speedNorm) : THREE.MathUtils.lerp(6.1, 6.8, speedNorm) - (isUltraWide ? 0.45 : 0)) + squat;
      const height = (mob ? THREE.MathUtils.lerp(2.26, 1.94, speedNorm) : THREE.MathUtils.lerp(1.9, 1.82, speedNorm))
        - THREE.MathUtils.clamp(this._longG * 0.075, -0.12, 0.10) + this._driftCamBlend * 0.06;
      this._targetPos.copy(basePos)
        .addScaledVector(this._smoothChaseDir, -dist)
        .addScaledVector(this._chaseRight, THREE.MathUtils.clamp(this._latG * 0.18, -0.36, 0.36));
      this._targetPos.y = basePos.y + height;

      // Keep chase camera inside track guardrails & above terrain so stationary/spun cars are never occluded by walls
      if (groundProvider) {
        const camProj = groundProvider(this._targetPos.x, this._targetPos.z, carPhys.trackHint ?? -1, 0);
        if (camProj) {
          if (camProj.wallOffset && camProj.sample) {
            const maxCamLat = camProj.wallOffset - 0.65;
            const absCamLat = Math.abs(camProj.lateral);
            if (absCamLat > maxCamLat) {
              const sgn = Math.sign(camProj.lateral);
              const pen = absCamLat - maxCamLat;
              this._targetPos.x -= camProj.sample.right.x * sgn * pen;
              this._targetPos.z -= camProj.sample.right.z * sgn * pen;
              this._targetPos.y += THREE.MathUtils.clamp(pen * 0.18, 0, 0.45);
            }
          }
          if (Number.isFinite(camProj.height)) {
            this._targetPos.y = Math.max(this._targetPos.y, camProj.height + 0.9);
          }
        }
      }

      // Keep look target smoothly aimed toward the apex ahead during drift slides; pitch slightly lower at 0 km/h on mobile to clear bottom HUD
      this._lookDir.copy(this._fwd).lerp(this._smoothChaseDir, 0.52 * this._driftCamBlend).normalize();
      const lookFwd = mob ? THREE.MathUtils.lerp(6.8, 7.6, speedNorm) : 7.6;
      const lookY = mob ? THREE.MathUtils.lerp(-1.12, -0.18, speedNorm) : 0.72;
      this._targetLook.copy(basePos).addScaledVector(this._lookDir, lookFwd).addScaledVector(this._right, this._apexLead);
      this._targetLook.y = basePos.y + lookY + THREE.MathUtils.clamp(this._longG * 0.18, -0.26, 0.15);

      this.currentPos.lerp(this._targetPos, 1 - Math.exp(-10.5 * dt));
      this.currentLook.lerp(this._targetLook, 1 - Math.exp(-14.5 * dt));
      this.camera.position.copy(this.currentPos).addScaledVector(this._chaseRight, sx).addScaledVector(this._up, sy);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.currentLook);
    } else {
      const cfg = MOUNT_CFG[this.mode] || MOUNT_CFG.hood;
      this.camera.position.copy(basePos).addScaledVector(this._right, cfg.r).addScaledVector(this._fwd, cfg.f).addScaledVector(this._up, cfg.u);
      if (this.mode === 'cockpit') {
        this.camera.position
          .addScaledVector(this._fwd, THREE.MathUtils.clamp(-this._longG * 0.014, -0.02, 0.02))
          .addScaledVector(this._right, THREE.MathUtils.clamp(-this._latG * 0.01, -0.014, 0.014));
      }
      this.camera.position.addScaledVector(this._right, sx * cfg.sh).addScaledVector(this._up, sy * cfg.sh);

      // Horizon stabilization: keep yaw instant while damping vertical pitch bounce & roll chatter
      this._smoothPitchY = THREE.MathUtils.lerp(this._smoothPitchY, this._fwd.y, 1 - Math.exp(-7.5 * dt));
      this._mountFwd.set(this._fwd.x, THREE.MathUtils.lerp(this._fwd.y, this._smoothPitchY, cfg.horizonLock), this._fwd.z).normalize();
      this._targetUp.lerpVectors(this._up, this._worldUp, cfg.horizonLock).normalize();
      this._smoothUp.lerp(this._targetUp, 1 - Math.exp(-10.0 * dt)).normalize();

      this._targetLook.copy(basePos)
        .addScaledVector(this._right, cfg.lr + this._apexLead * cfg.apex)
        .addScaledVector(this._mountFwd, cfg.lf)
        .addScaledVector(this._smoothUp, cfg.lu);
      this.camera.up.copy(this._smoothUp);
      this.camera.lookAt(this._targetLook);
    }
  }

  updateTV(dt, targetPos, tvCameras) {
    if (!tvCameras?.length) return;
    this.tvSwitchTimer -= dt;
    let bestIdx = this.tvIndex, bestD2 = Infinity;
    for (let i = 0; i < tvCameras.length; i++) {
      const d2 = tvCameras[i].pos.distanceToSquared(targetPos);
      if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
    }
    if (bestIdx !== this.tvIndex && this.tvSwitchTimer <= 0) { this.tvIndex = bestIdx; this.tvSwitchTimer = 1.6; }
    this.camera.position.copy((tvCameras[this.tvIndex] || tvCameras[0]).pos);
    this._setFov(THREE.MathUtils.lerp(this.camera.fov, THREE.MathUtils.clamp(58 - Math.sqrt(bestD2) * 0.25, 22, 52), Math.min(1, dt * 4)));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(targetPos.x, targetPos.y + 0.4, targetPos.z);
  }

  snapShowroom(centerPos) {
    this._setFov(this._isMobileLandscape() ? 40 : 42);
    this.updateShowroom(0, centerPos, 0);
  }

  updateShowroom(dt, centerPos, dragDelta = 0) {
    this.orbitAngle += dt * 0.28 + dragDelta;
    const mob = this._isMobileLandscape();
    const sinA = Math.sin(this.orbitAngle), cosA = Math.cos(this.orbitAngle);
    this.camera.position.set(centerPos.x + sinA * (mob ? 6.2 : 6.5), centerPos.y + (mob ? 0.85 : 1.15), centerPos.z + cosA * (mob ? 6.2 : 6.5));
    if (mob) {
      this._fwd.set(-sinA, 0, -cosA).normalize();
      this._up.set(0, 1, 0);
      this._right.crossVectors(this._fwd, this._up).normalize();
      this.camera.position.addScaledVector(this._right, 0.3625);
      this._targetLook.set(centerPos.x, centerPos.y - 0.16, centerPos.z).addScaledVector(this._right, 1.45);
    } else {
      this._targetLook.set(centerPos.x, centerPos.y - 1.08, centerPos.z);
    }
    this._setFov(THREE.MathUtils.lerp(this.camera.fov, mob ? 40 : 42, Math.min(1, dt * 6)));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this._targetLook);
  }
}
