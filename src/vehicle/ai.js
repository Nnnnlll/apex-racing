import * as THREE from 'three';

const GRAVITY = 9.81, { clamp, lerp } = THREE.MathUtils, MAX_STEER_RAD = THREE.MathUtils.degToRad(32);

export function buildRacingLine(track) {
  const { samples, sampleCount, ds, halfWidth } = track;
  const maxOffset = Math.max(1.5, halfWidth - 2.0);
  const offsets = new Float32Array(sampleCount), tmpOff = new Float32Array(sampleCount);
  const px = new Float64Array(sampleCount), pz = new Float64Array(sampleCount);
  const kx = new Float64Array(sampleCount), kz = new Float64Array(sampleCount);

  for (const [h, iters, step] of [[16, 80, 0.08], [8, 100, 0.08], [4, 100, 0.08], [2, 80, 0.06]]) {
    for (let iter = 0; iter < iters; iter++) {
      for (let i = 0; i < sampleCount; i++) {
        const s = samples[i], off = offsets[i];
        px[i] = s.pos.x + s.right.x * off; pz[i] = s.pos.z + s.right.z * off;
      }
      for (let i = 0; i < sampleCount; i++) {
        const im = (i - h + sampleCount) % sampleCount, ip = (i + h) % sampleCount;
        kx[i] = px[im] - 2 * px[i] + px[ip]; kz[i] = pz[im] - 2 * pz[i] + pz[ip];
      }
      for (let i = 0; i < sampleCount; i++) {
        const im = (i - h + sampleCount) % sampleCount, ip = (i + h) % sampleCount, s = samples[i];
        const gx = -(kx[im] - 2 * kx[i] + kx[ip]) + 0.03 * kx[i];
        const gz = -(kz[im] - 2 * kz[i] + kz[ip]) + 0.03 * kz[i];
        offsets[i] = clamp(offsets[i] + step * (gx * s.right.x + gz * s.right.z), -maxOffset, maxOffset);
      }
    }
  }
  for (let iter = 0; iter < 12; iter++) {
    for (let i = 0; i < sampleCount; i++) {
      tmpOff[i] = 0.25 * offsets[(i - 1 + sampleCount) % sampleCount] + 0.5 * offsets[i] + 0.25 * offsets[(i + 1) % sampleCount];
    }
    offsets.set(tmpOff);
  }

  const points = new Array(sampleCount), lineCurvature = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) points[i] = samples[i].pos.clone().addScaledVector(samples[i].right, offsets[i]);
  for (let i = 0; i < sampleCount; i++) {
    const p0 = points[(i - 3 + sampleCount) % sampleCount], p1 = points[i], p2 = points[(i + 3) % sampleCount];
    const v1x = p1.x - p0.x, v1z = p1.z - p0.z, v2x = p2.x - p1.x, v2z = p2.z - p1.z;
    const l1 = Math.hypot(v1x, v1z) || 1, l2 = Math.hypot(v2x, v2z) || 1;
    lineCurvature[i] = Math.acos(clamp((v1x * v2x + v1z * v2z) / (l1 * l2), -1, 1)) / Math.max(0.5, (l1 + l2) * 0.5);
  }
  return { offsets, points, lineCurvature, ds, sampleCount };
}

export function computeSpeedProfile(racingLine, track, skill = 1.0, grip = 1.0, clA = 0.8, mass = 1480) {
  const { lineCurvature, ds, sampleCount } = racingLine, { samples } = track;
  const vmax = new Float32Array(sampleCount);
  const baseMu = Math.min(0.895 * grip, 0.955) * (track.isRain ? 0.75 : 1.0);
  const cornerSkill = Math.sqrt(Math.max(0.5, skill)), topSpeed = 92 * (0.92 + skill * 0.12);

  for (let i = 0; i < sampleCount; i++) {
    let k = 1e-4;
    for (let d = -4; d <= 4; d++) { const ak = Math.abs(lineCurvature[(i + d + sampleCount) % sampleCount]); if (ak > k) k = ak; }
    const v0 = Math.min(Math.sqrt((baseMu * GRAVITY) / k), topSpeed);
    const dfFactor = (0.5 * 1.225 * clA * v0 * v0) / (mass * GRAVITY);
    vmax[i] = clamp(Math.sqrt((baseMu * GRAVITY * (1 + dfFactor * 0.75)) / k) * cornerSkill, 12, topSpeed);
  }
  const brakeDecel = 9.2 * skill * (track.isRain ? 0.72 : 1.0);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = sampleCount - 1; i >= 0; i--) {
      const nIdx = (i + 1) % sampleCount;
      const effBrake = clamp(brakeDecel + ((samples[nIdx].pos.y - samples[i].pos.y) / ds) * GRAVITY, 4.8, brakeDecel);
      const allowed = Math.sqrt(vmax[nIdx] * vmax[nIdx] + 2 * effBrake * ds);
      if (allowed < vmax[i]) vmax[i] = allowed;
    }
  }
  const accelRate = 11.5 * skill * (track.isRain ? 0.82 : 1.0);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < sampleCount; i++) {
      const nIdx = (i + 1) % sampleCount;
      const allowed = Math.sqrt(vmax[i] * vmax[i] + 2 * accelRate * ds);
      if (allowed < vmax[nIdx]) vmax[nIdx] = allowed;
    }
  }
  return vmax;
}

export class AIDriver {
  constructor(track, racingLine, carPhys, skill = 0.96, name = 'AI', difficultyMult = 1.0) {
    this.track = track; this.line = racingLine; this.car = carPhys;
    this.difficultyMult = difficultyMult;
    this.baseSkill = clamp(skill * difficultyMult, 0.55, 1.06);
    this.skill = this.baseSkill; this.name = name;
    this.vmax = computeSpeedProfile(racingLine, track, this.baseSkill, carPhys.spec.grip, carPhys.spec.ClA, carPhys.spec.mass);
    this.avoidOffset = 0; this._prevSteer = 0;
    this._target = new THREE.Vector3(); this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3(); this._toTarget = new THREE.Vector3();
    this._inputOut = { throttle: 0, brake: 0, steer: 0, boost: false, handbrake: false, shiftUp: false, shiftDown: false, isKeyboardSteer: false, isAI: true, slipstreamFactor: 0 };
  }

  rebuildProfile(isRain = false) {
    this.track.isRain = isRain;
    this.vmax = computeSpeedProfile(this.line, this.track, this.baseSkill, this.car.spec.grip, this.car.spec.ClA, this.car.spec.mass);
  }

  computeInput(dt, allCars, rubberbandDelta = 0) {
    const car = this.car, speed = car.telemetry.speedAbs;
    const hint = car.trackHint >= 0 ? car.trackHint : this.track.project(car.pos, -1).index;
    const { sampleCount, ds, offsets } = this.line, halfWidth = this.track.halfWidth;
    const maxLat = Math.max(1.2, halfWidth - 1.5), skillMult = clamp(1 + rubberbandDelta, 0.97, 1.06);
    const curLat = car.lastValidProj ? car.lastValidProj.lateral : 0, absLat = Math.abs(curLat);

    const tIdx0 = (hint + Math.max(2, Math.round(clamp(7.0 + 0.42 * speed, 8.0, 42.0) / ds))) % sampleCount;
    const tSample0 = this.track.samples[tIdx0];
    const localCurv = Math.max(Math.abs(this.line.lineCurvature[hint]), Math.abs(this.line.lineCurvature[tIdx0]), Math.abs(tSample0.curvature));
    const highCornerG = speed * speed * localCurv;
    const isCorner = highCornerG > 3.0 || localCurv > 1 / 220;

    this._fwd.set(0, 0, -1).applyQuaternion(car.quat);
    this._right.set(1, 0, 0).applyQuaternion(car.quat);
    const vFwd = car.vel.dot(this._fwd), vRight = car.vel.dot(this._right);
    const bodySlip = vFwd > 5.0 ? Math.atan2(vRight, vFwd) : 0, absBodySlip = Math.abs(bodySlip);

    // Aggressive wheel-to-wheel overtaking, inside-line defense & minimal yielding
    const aheadRange = Math.min(24.0, 12.0 + speed * 0.22);
    let desiredAvoid = 0, closestAlong = Infinity, blockingCar = null, blockingLat = 0, sideNudge = 0, trafficCap = Infinity;
    let attackerBehind = null, attackerLat = 0, closestBehind = -Infinity;
    for (let i = 0; i < allCars.length; i++) {
      const other = allCars[i];
      if (other === car) continue;
      const dx = other.pos.x - car.pos.x, dz = other.pos.z - car.pos.z, d2 = dx * dx + dz * dz;
      if (d2 > aheadRange * aheadRange || d2 < 0.05) continue;
      const along = dx * this._fwd.x + dz * this._fwd.z, lat = dx * this._right.x + dz * this._right.z;
      // Hold ground wheel-to-wheel; only nudge at true door-to-door overlap (< 1.95m)
      const sideThr = isCorner ? 2.45 : 2.15;
      if (along >= -3.4 && along <= 1.0 && Math.abs(lat) < sideThr) sideNudge += (lat >= 0 ? -1 : 1) * (sideThr - Math.abs(lat)) * (isCorner ? 0.95 : 0.4);
      if (along > 0.5 && along < aheadRange && Math.abs(lat) < 2.6) {
        if (along < closestAlong) { closestAlong = along; blockingCar = other; blockingLat = lat; }
        // Stay glued to bumper for slipstream & late dive; keep enough braking margin to avoid rear-ending
        const capDist = this.track.isRain ? 8.2 : isCorner ? 8.5 : 7.6;
        const capRef = isCorner || this.track.isRain ? 5.2 : 4.8;
        if (along < capDist && Math.abs(lat) < (isCorner ? 2.05 : 1.95)) trafficCap = Math.min(trafficCap, Math.max(4, other.telemetry.speedAbs + (along - capRef) * 2.3));
      } else if (along >= -14.0 && along < -2.2 && Math.abs(lat) < 3.6 && along > closestBehind) {
        closestBehind = along; attackerBehind = other; attackerLat = lat;
      }
    }

    const baseOffset0 = offsets[tIdx0];
    if (blockingCar) {
      const oLat = blockingCar.lastValidProj ? blockingCar.lastValidProj.lateral : clamp(curLat + blockingLat, -maxLat, maxLat);
      const pMax = Math.max(1.2, halfWidth - (highCornerG > 4.2 ? 2.25 : isCorner ? 2.05 : 1.65));
      const rL = oLat + pMax, rR = pMax - oLat, inSide = isCorner ? (tSample0.curvature > 0 ? -1 : 1) : 0;
      const nat = blockingLat >= 0 ? -1 : 1, natR = nat < 0 ? rL : rR, altR = nat < 0 ? rR : rL;
      const passSide = inSide !== 0
        ? ((inSide < 0 ? rL : rR) >= 2.25 ? inSide : (rR >= rL ? 1 : -1))
        : (natR >= 2.35 && natR >= altR - 1.5 ? nat : (rR >= rL ? 1 : -1));
      desiredAvoid = clamp(oLat + passSide * (isCorner ? 2.68 : 2.45), -pMax, pMax) - baseOffset0;
      if (highCornerG > 4.2) desiredAvoid = clamp(desiredAvoid, -1.2, 1.2);
    } else if (attackerBehind && !this.track.isRain && highCornerG < 2.6 && localCurv < 1 / 200 && speed > 22 && this.vmax[(hint + Math.round(85 / ds)) % sampleCount] > speed - 2.0) {
      // Defend inside line on straights & fast entries without swerving inside heavy braking zones
      const defSide = attackerLat >= 0 ? 1 : -1;
      const defTarget = clamp(baseOffset0 + defSide * 1.15, -maxLat + 0.6, maxLat - 0.6);
      desiredAvoid = defTarget - baseOffset0;
    } else if (sideNudge !== 0) {
      desiredAvoid = clamp(curLat + sideNudge, -maxLat, maxLat) - baseOffset0;
      if (highCornerG > 4.5) desiredAvoid = clamp(desiredAvoid, -1.0, 1.0);
    }

    const avoidRate = desiredAvoid !== 0 ? (isCorner ? 1.65 : 3.8) : 2.4;
    this.avoidOffset = lerp(this.avoidOffset, desiredAvoid, Math.min(1, dt * avoidRate));
    const edgeRatio = clamp((absLat - (halfWidth - 1.6)) / 1.8, 0, 1);
    const lookDist = clamp(7.0 + 0.42 * speed, 8.0, 42.0) * (1 - 0.36 * edgeRatio);
    const tIdx = (hint + Math.max(2, Math.round(lookDist / ds))) % sampleCount;
    const tSample = this.track.samples[tIdx], baseOffset = offsets[tIdx];

    let targetLat = clamp(baseOffset + this.avoidOffset, -maxLat, maxLat), offTrackRatio = 0;
    if (edgeRatio > 0) targetLat = lerp(targetLat, 0, edgeRatio * 0.55);
    if (absLat > halfWidth - 0.8) {
      offTrackRatio = clamp((absLat - (halfWidth - 0.8)) / 2.2, 0, 1);
      targetLat = lerp(targetLat, 0, offTrackRatio);
    }

    this._target.copy(tSample.pos).addScaledVector(tSample.right, targetLat);
    this._toTarget.subVectors(this._target, car.pos);
    const lx = this._toTarget.dot(this._right), lz = this._toTarget.dot(this._fwd), ld = Math.max(4.0, Math.hypot(lx, lz));
    let steerAngle = Math.atan2(2 * 2.651 * (lz < 0 ? (lx >= 0 ? -1 : 1) : clamp(-lx / ld, -1, 1)), ld) * 1.25;

    const leadIdx = (hint + Math.max(1, Math.round((3.5 + speed * 0.12) / ds))) % sampleCount;
    let targetSpeed = Math.min(this.vmax[hint], this.vmax[leadIdx]) * skillMult;
    if (trafficCap < targetSpeed) targetSpeed = trafficCap;

    const absAvoid = Math.abs(this.avoidOffset);
    if (absAvoid > 0.8 && (localCurv > 0.003 || highCornerG > 3.3)) {
      targetSpeed *= 1 - clamp((absAvoid - 0.8) * 0.042, 0, 0.14);
    }
    if (absLat > halfWidth - 0.9) {
      targetSpeed = Math.min(targetSpeed, lerp(targetSpeed, Math.min(targetSpeed, 28), clamp((absLat - (halfWidth - 0.9)) / 3.2, 0, 1)));
    }

    const speedErr = targetSpeed - speed;
    let throttle = speedErr >= 0 ? clamp(0.5 + speedErr * 0.4, 0, 1) : (speedErr > -0.4 ? 0.05 : 0);
    let brake = speedErr < 0 ? clamp((-speedErr - 0.15) * 0.55, 0, 1) : 0;

    const slipDead = brake > 0.05 ? 0.05 : 0.085;
    if (vFwd > 6.0 && absBodySlip > slipDead) steerAngle -= Math.sign(bodySlip) * (absBodySlip - slipDead) * 1.15;

    let rawSteer = clamp(steerAngle / (MAX_STEER_RAD * lerp(1.0, 0.22, clamp(speed / 70, 0, 1))), -1, 1);
    const q = car.quat, upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const lLoad = (car.wheels[0]?.fz || 0) + (car.wheels[2]?.fz || 0), rLoad = (car.wheels[1]?.fz || 0) + (car.wheels[3]?.fz || 0);
    const totLoad = lLoad + rLoad;
    let rollRisk = false, rollCap = 1.0;
    if (totLoad > 500 && speed > 10) {
      const lS = lLoad / totLoad, rS = rLoad / totLoad;
      if (rawSteer > 0 && lS < 0.13) {
        rollRisk = lS < 0.04; rollCap = lerp(0.0, 0.5, clamp(lS / 0.13, 0, 1));
        if (lS < 0.08) brake = Math.max(brake, (0.08 - lS) * 4.0);
        rawSteer = lS < 0.025 && upY < 0.996 ? -0.14 : rawSteer * clamp(lS / 0.13, 0, 1);
      } else if (rawSteer < 0 && rS < 0.13) {
        rollRisk = rS < 0.04; rollCap = lerp(0.0, 0.5, clamp(rS / 0.13, 0, 1));
        if (rS < 0.08) brake = Math.max(brake, (0.08 - rS) * 4.0);
        rawSteer = rS < 0.025 && upY < 0.996 ? 0.14 : rawSteer * clamp(rS / 0.13, 0, 1);
      }
    }

    const maxD = (rollRisk ? 14.0 : absBodySlip > 0.06 ? 11.0 : 6.5) * dt;
    const steer = clamp(this._prevSteer + clamp(rawSteer - this._prevSteer, -maxD, maxD), -1, 1);
    this._prevSteer = steer;

    const maxRearSlip = Math.max(car.wheels[2]?.slip || 0, car.wheels[3]?.slip || 0);
    const minBrakeFloor = speedErr < -3.0 || absLat > halfWidth ? 0.35 : 0.18;
    if (brake > 0 && absBodySlip > 0.045) brake *= clamp(1 - (absBodySlip - 0.045) / 0.08, minBrakeFloor, 1);
    if (brake > 0 && Math.abs(steer) > 0.14 && maxRearSlip > 0.82) brake *= clamp(1 - (maxRearSlip - 0.82) / 0.38, minBrakeFloor, 1);
    if (absBodySlip > 0.1) throttle *= clamp(1 - (absBodySlip - 0.1) / 0.16, 0.15, 1);
    if (offTrackRatio > 0) throttle = Math.min(throttle, lerp(0.9, 0.35, offTrackRatio));
    if (rollCap < 1.0) throttle = Math.min(throttle, rollCap);
    if (rollRisk || upY < 0.985) throttle = Math.min(throttle, 0.2);

    const farIdx = (hint + Math.round(55 / ds)) % sampleCount;
    const brakeLookIdx = (hint + Math.round(85 / ds)) % sampleCount;
    const combatBoost = ((blockingCar && closestAlong > 9.5) || !!attackerBehind) && this.vmax[brakeLookIdx] > speed + 2.0;
    const boost = this.difficultyMult >= 0.88 && speed > 26 && (speedErr > 2.8 || combatBoost) && this.vmax[farIdx] > speed + 5.0
      && Math.abs(tSample.curvature) < 1 / 320 && Math.abs(this.track.samples[farIdx].curvature) < 1 / 320
      && car.ers > (combatBoost ? 0.36 : 0.58) && throttle > 0.82 && absBodySlip < 0.065 && absLat < halfWidth - 1.4
      && (!blockingCar || closestAlong > 9.0);

    const out = this._inputOut;
    out.throttle = throttle;
    out.brake = brake;
    out.steer = steer;
    out.boost = boost;
    out.handbrake = false;
    out.shiftUp = false;
    out.shiftDown = false;
    out.isKeyboardSteer = false;
    out.isAI = true;
    out.slipstreamFactor = 0;
    return out;
  }
}
