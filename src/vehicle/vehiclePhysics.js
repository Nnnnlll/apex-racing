import * as THREE from 'three';

const GRAVITY = 9.81, AIR_DENSITY = 1.225, DEG2RAD = Math.PI / 180;
export const WHEEL_RADIUS = 0.358, WHEELBASE = 2.651, CG_OFFSET_Z = 0.28;
export const FRONT_Z = -1.155 - CG_OFFSET_Z, REAR_Z = 1.496 - CG_OFFSET_Z;
export const FRONT_HALF_TRACK = 0.836, REAR_HALF_TRACK = 0.823;
export const SUSP_REST = 0.32, SUSP_MAX_COMP = 0.22, MOUNT_Y = -0.19;

const TORQUE_CURVE = [[1000, 300], [3000, 430], [4500, 500], [6000, 540], [7500, 520], [8500, 470], [9000, 400]];
const GEAR_RATIOS = [3.08, 2.19, 1.63, 1.29, 1.03, 0.84, 0.69];
const REVERSE_RATIO = 2.9, FINAL_DRIVE = 4.44, DRIVE_EFFICIENCY = 0.9;
const IDLE_RPM = 900, REDLINE_RPM = 9000, MAX_STEER_RAD = 32 * DEG2RAD, HUMAN_MAX_STEER_RAD = 38 * DEG2RAD;
const WHEEL_INERTIA = 1.2, BASE_TIRE_MU = 1.18, MF_B = 1.85, MF_C = 1.45, MF_E = 0.45;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const isFinV = (v) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
const isFinQ = (q) => Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w);

function sampleTorqueCurve(rpm) {
  if (rpm <= TORQUE_CURVE[0][0]) return TORQUE_CURVE[0][1];
  const last = TORQUE_CURVE[TORQUE_CURVE.length - 1];
  if (rpm >= last[0]) return last[1];
  for (let i = 0; i < TORQUE_CURVE.length - 1; i++) {
    const [r0, t0] = TORQUE_CURVE[i], [r1, t1] = TORQUE_CURVE[i + 1];
    if (rpm >= r0 && rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
  }
  return 0;
}

function magicFormula(s) {
  const bs = MF_B * s;
  const raw = Math.sin(MF_C * Math.atan(bs - MF_E * (bs - Math.atan(bs))));
  // Keep progressive grip floor past peak (up to ~45 deg drift) instead of cliff-dropping to ice
  if (s > 1.0) {
    const decay = clamp((s - 1.0) / 4.5, 0, 1);
    const floor = 0.88 - 0.14 * decay * decay;
    return Math.max(raw, floor);
  }
  return raw;
}

export class VehiclePhysics {
  constructor(spec) {
    this.inertia = new THREE.Vector3();
    this.invInertia = new THREE.Vector3();
    this.params = {
      kFront: 60000, kRear: 65000, cComp: 4500, cReb: 6500,
      kARBFront: 18000, kARBRear: 14000, brakeFront: 4200, brakeRear: 2400,
      lsdStiffness: 300, lsdMaxTorque: 800,
      gripMult: spec.grip, claMult: spec.ClA, cdaMult: spec.CdA,
      peakKappa: 0.13, peakAlpha: 0.16, rollResist: 0.015,
    };
    this.setSpec(spec);

    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion(); this.angVel = new THREE.Vector3();
    this.prevPos = new THREE.Vector3(); this.prevQuat = new THREE.Quaternion();
    this._safePos = new THREE.Vector3(); this._safeVel = new THREE.Vector3();
    this._safeQuat = new THREE.Quaternion(); this._safeAngVel = new THREE.Vector3();

    this.rpm = IDLE_RPM; this.gear = 1; this.shiftTimer = 0; this.pendingGear = null;
    this.revLimiter = false; this.throttleApplied = 0; this.brakeApplied = 0;
    this.steerNormalized = 0; this.steerAngle = 0; this.upsideDownTimer = 0;
    this.trackHint = -1; this.lastValidProj = null; this._tcsMult = 1.0; this._justReset = true;
    this._thrEnv = 0; this._brkEnv = 0; this._steerHold = 0; this._prevSteerSign = 0;
    this.ers = 1.0; this._backfire = 0; this._brakeHeat = 0; this._wasBoosting = false;

    const defs = [
      ['fl', -FRONT_HALF_TRACK, FRONT_Z, true, true], ['fr', FRONT_HALF_TRACK, FRONT_Z, true, false],
      ['rl', -REAR_HALF_TRACK, REAR_Z, false, true], ['rr', REAR_HALF_TRACK, REAR_Z, false, false],
    ];
    this.wheels = defs.map(([id, mx, mz, isFront, isLeft]) => ({
      id, mount: new THREE.Vector3(mx, MOUNT_Y, mz), isFront, isLeft,
      kSpring: isFront ? this.params.kFront : this.params.kRear,
      omega: 0, spinAngle: 0, compression: 0, prevCompression: 0,
      fz: 0, fx: 0, fy: 0, kappa: 0, alpha: 0, slip: 0,
      grounded: false, surface: 'asphalt', mu: 1.0,
      contactPoint: new THREE.Vector3(), contactNormal: new THREE.Vector3(0, 1, 0), visualDrop: 0,
    }));

    this.telemetry = {
      speed: 0, speedAbs: 0, rpm: IDLE_RPM, maxRpm: REDLINE_RPM, gear: 1,
      throttle: 0, brake: 0, steer: 0, gLong: 0, gLat: 0,
      absActive: false, tcsActive: false, escActive: false, revLimiter: false, shifting: false,
      maxSlip: 0, onGrass: false, onCurb: false, wallHit: 0, wheels: this.wheels,
      ers: 1.0, boosting: false, slipstream: 0, driftAngle: 0, isDrifting: false, backfire: 0, brakeHeat: 0,
    };

    // Zero-GC scratch vectors
    const V = () => new THREE.Vector3();
    this._fwd = V(); this._right = V(); this._up = V(); this._force = V();
    this._torqueWorld = V(); this._torqueLocal = V(); this._mountWorld = V(); this._rVec = V();
    this._angVelWorld = V(); this._vc = V(); this._wheelFwd = V(); this._wheelRight = V();
    this._tmpA = V(); this._tmpB = V(); this._worldUp = new THREE.Vector3(0, 1, 0);
    this._tmpQuat = new THREE.Quaternion(); this._qSteer = new THREE.Quaternion();
    this._accelLongSmooth = 0; this._accelLatSmooth = 0;

    this.reset(new THREE.Vector3(0, 0.81, 0), new THREE.Vector3(0, 0, -1));
  }

  setSpec(spec) {
    this.spec = spec; this.mass = spec.mass; this.invMass = 1 / this.mass;
    const f = 0.8, len = 4.5, h = 1.2, w = 1.95;
    const Ix = (this.mass / 12) * (h * h + len * len) * f;
    const Iy = (this.mass / 12) * (w * w + len * len) * f;
    const Iz = (this.mass / 12) * (w * w + h * h) * f;
    this.inertia.set(Ix, Iy, Iz); this.invInertia.set(1 / Ix, 1 / Iy, 1 / Iz);
    this.params.gripMult = spec.grip; this.params.claMult = spec.ClA; this.params.cdaMult = spec.CdA;
  }

  reset(pos, forwardDir) {
    this.pos.copy(pos); this.vel.set(0, 0, 0); this.angVel.set(0, 0, 0);
    this._accelLongSmooth = 0; this._accelLatSmooth = 0;
    const fwd = new THREE.Vector3(forwardDir.x, 0, forwardDir.z).normalize();
    if (fwd.lengthSq() < 0.001) fwd.set(0, 0, -1);
    const back = fwd.clone().negate();
    const right = new THREE.Vector3().crossVectors(this._worldUp, back).normalize();
    const up = new THREE.Vector3().crossVectors(back, right).normalize();
    this.quat.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, back));
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
    this._saveSafeState();

    this.rpm = IDLE_RPM; this.gear = 1; this.shiftTimer = 0; this.pendingGear = null;
    this.steerNormalized = 0; this.steerAngle = 0; this.upsideDownTimer = 0;
    this.revLimiter = false; this.trackHint = -1; this._tcsMult = 1.0; this._justReset = true;
    this._thrEnv = 0; this._brkEnv = 0; this._steerHold = 0; this._prevSteerSign = 0;
    this.ers = 1.0; this._backfire = 0; this._brakeHeat = 0; this._wasBoosting = false;

    const t = this.telemetry;
    t.ers = 1.0; t.boosting = false; t.slipstream = 0;
    t.driftAngle = 0; t.isDrifting = false; t.backfire = 0; t.brakeHeat = 0;
    for (const w of this.wheels) {
      w.omega = 0; w.compression = 0.06; w.prevCompression = 0.06; w.fz = this.mass * GRAVITY * 0.25;
      w.fx = 0; w.fy = 0; w.kappa = 0; w.alpha = 0; w.slip = 0; w.grounded = true; w.surface = 'asphalt'; w.mu = 1.0;
    }
  }

  _saveSafeState() { this._safePos.copy(this.pos); this._safeVel.copy(this.vel); this._safeQuat.copy(this.quat); this._safeAngVel.copy(this.angVel); }
  _restoreSafeState() {
    this.pos.copy(this._safePos); this.vel.set(0, 0, 0); this.quat.copy(this._safeQuat); this.angVel.set(0, 0, 0);
    for (const w of this.wheels) w.omega = 0;
  }
  snapshotForRender() { this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat); }

  shiftUp() {
    if (this.shiftTimer > 0 || this.gear >= GEAR_RATIOS.length) return false;
    this.pendingGear = this.gear + 1 === 0 ? 1 : this.gear + 1;
    this.shiftTimer = this.spec.shiftTime ?? 0.12;
    if (this.gear >= 1 && this.rpm > 4200) this._backfire = 1.0;
    return true;
  }

  shiftDown() {
    if (this.shiftTimer > 0 || this.gear <= -1) return false;
    this.pendingGear = this.gear - 1 === 0 ? -1 : this.gear - 1;
    this.shiftTimer = this.spec.shiftTime ?? 0.12;
    if (this.rpm > 5000) this._backfire = 1.0;
    return true;
  }

  step(dt, input, groundProvider, assists = {}, wetFactor = 0, autoResetFn = null) {
    this.prevPos.copy(this.pos); this.prevQuat.copy(this.quat);
    const useABS = assists.abs !== false, useTCS = assists.tcs !== false;
    const useESC = assists.esc !== false, useAutoShift = assists.autoShift !== false, useSteerAssist = assists.steerAssist !== false;

    this._right.set(1, 0, 0).applyQuaternion(this.quat);
    this._up.set(0, 1, 0).applyQuaternion(this.quat);
    this._fwd.set(0, 0, -1).applyQuaternion(this.quat);
    const vFwd = this.vel.dot(this._fwd), vRight = this.vel.dot(this._right), vAbs = this.vel.length();

    let shifting = false;
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt; shifting = true;
      if (this.shiftTimer <= 0 && this.pendingGear !== null) { this.gear = this.pendingGear; this.pendingGear = null; this.shiftTimer = 0; }
    }

    const isAI = !!input.isAI;
    const rawThr = clamp(input.throttle || 0, 0, 1), rawBrk = clamp(input.brake || 0, 0, 1);
    let throttleIn, brakeIn;
    if (isAI) {
      this._thrEnv = throttleIn = rawThr;
      this._brkEnv = brakeIn = rawBrk;
    } else {
      const thrRate = input.isAnalogThrottle ? (rawThr > this._thrEnv ? 16 : 20) : (rawThr > this._thrEnv ? 5.2 : 13);
      const brkRate = input.isAnalogBrake ? (rawBrk > this._brkEnv ? 18 : 22) : (rawBrk > this._brkEnv ? 6.2 : 15);
      this._thrEnv += clamp(rawThr - this._thrEnv, -thrRate * dt, thrRate * dt);
      this._brkEnv += clamp(rawBrk - this._brkEnv, -brkRate * dt, brkRate * dt);
      const r = this._thrEnv, b = this._brkEnv;
      throttleIn = r <= 0 ? 0 : 0.24 * r + 0.76 * r * r;
      brakeIn = b <= 0 ? 0 : 0.28 * b + 0.72 * b * b;
    }
    const handbrake = !!input.handbrake, lockFirstGear = !!input.lockFirstGear;
    const slipstream = clamp(input.slipstreamFactor || 0, 0, 1);

    if (lockFirstGear) {
      this.gear = 1; this.shiftTimer = 0; this.pendingGear = null; this._thrEnv = throttleIn = 0;
    } else {
      if (input.shiftUp) this.shiftUp();
      if (input.shiftDown) this.shiftDown();
      if (useAutoShift) {
        if (!handbrake && this.gear >= 1 && vFwd < 1.2 && brakeIn > 0.3 && throttleIn < 0.1) { this.gear = -1; this.shiftTimer = 0; this.pendingGear = null; }
        else if (this.gear === -1 && vFwd > -1.2 && throttleIn > 0.3 && brakeIn < 0.1) { this.gear = 1; this.shiftTimer = 0; this.pendingGear = null; }
        if (this.gear === -1) { const tmp = throttleIn; throttleIn = brakeIn; brakeIn = tmp; }
      }
    }

    // Drift, ERS / Nitro boost, backfire & brakeHeat
    const bodySlip = vAbs > 3.0 && vFwd > -1.0 ? Math.atan2(vRight, Math.max(vFwd, 0.8)) : 0;
    const driftAngle = vAbs > 3.0 && vFwd > -1.0 ? Math.atan2(vRight, Math.max(vFwd, 0.5)) / DEG2RAD : 0;
    const isDrifting = Math.abs(driftAngle) > 7 && vAbs > 12;
    const boosting = !!(input.boost && this.ers > 0.02 && throttleIn > 0.15 && !lockFirstGear);
    if (boosting) {
      if (!this._wasBoosting) this._backfire = 1.0;
      this.ers = Math.max(0, this.ers - 0.26 * dt);
    } else {
      let regen = 0.02 + 0.26 * slipstream;
      if (isDrifting) regen += 0.30;
      if (brakeIn > 0.3 && vAbs > 12) regen += 0.18;
      this.ers = Math.min(1, this.ers + regen * dt);
    }
    this._wasBoosting = boosting;
    this._backfire = Math.max(0, this._backfire - dt / 0.22);
    this._brakeHeat = brakeIn > 0.2 && vAbs > 8
      ? Math.min(1, this._brakeHeat + dt * brakeIn * clamp(vAbs / 35, 0.2, 1.5) * 0.85)
      : Math.max(0, this._brakeHeat - dt * (0.28 + vAbs * 0.006));

    // Non-linear speed-sensitive steering + progressive turn-in / cubic precision + drift countersteer assist
    const rawS = clamp(input.steer || 0, -1, 1);
    const maxSteerRad = isAI ? MAX_STEER_RAD : HUMAN_MAX_STEER_RAD;
    const speedSens = isAI ? lerp(1.0, 0.22, clamp(vAbs / 70, 0, 1)) : 0.36 + 0.64 / (1 + Math.pow(vAbs / 34, 1.45));
    if (isAI) {
      this.steerNormalized += clamp(rawS * speedSens - this.steerNormalized, -8.0 * dt, 8.0 * dt);
    } else if (input.isKeyboardSteer !== false) {
      const steerSens = clamp(input.steerSensitivity ?? 1.0, 0.5, 2.0);
      if (Math.abs(rawS) > 0.05) {
        const sgn = Math.sign(rawS);
        this._steerHold = sgn === this._prevSteerSign ? Math.min(1, this._steerHold + dt * 2.4 * steerSens) : ((this._prevSteerSign = sgn), 0.12);
        const tgt = rawS * speedSens;
        let rate = (1.7 + 4.8 * this._steerHold * this._steerHold) * (0.45 + 0.55 * speedSens) * steerSens;
        if (Math.sign(tgt) !== Math.sign(this.steerNormalized) && this.steerNormalized !== 0) rate *= 1.9;
        this.steerNormalized += clamp(tgt - this.steerNormalized, -rate * dt, rate * dt);
      } else {
        this._steerHold = 0; this._prevSteerSign = 0;
        this.steerNormalized *= Math.exp(-(8.5 + vAbs * 0.07) * dt);
      }
    } else {
      const a = Math.abs(rawS);
      const nl = Math.sign(rawS) * (0.28 * a + 0.72 * a * a * a);
      this.steerNormalized = lerp(this.steerNormalized, nl * speedSens, 1 - Math.exp(-13.5 * dt));
    }
    let steerRad = this.steerNormalized * maxSteerRad;
    if (useSteerAssist && vFwd > 4.0) {
      const driftBlend = clamp((Math.abs(bodySlip) - 0.15) / 0.22, 0, 1);
      steerRad -= clamp(bodySlip * lerp(0.27, 0.42, driftBlend), -0.34, 0.34);
    }
    this.steerAngle = clamp(steerRad, -maxSteerRad, maxSteerRad);

    this.wheels[0].kSpring = this.wheels[1].kSpring = this.params.kFront;
    this.wheels[2].kSpring = this.wheels[3].kSpring = this.params.kRear;
    this._force.set(0, -this.mass * GRAVITY, 0);
    this._torqueWorld.set(0, 0, 0);
    this._angVelWorld.copy(this.angVel).applyQuaternion(this.quat);

    // 1. Suspension raycasts & normal forces (clamped to prevent curb-launch flips)
    let centerGroundH = -100, wallHitIntensity = 0, kerbImpulseRoll = 0;
    const maxWheelFz = this.mass * GRAVITY * 2.5;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.prevCompression = w.compression;
      this._mountWorld.copy(w.mount).applyQuaternion(this.quat).add(this.pos);
      const g = groundProvider(this._mountWorld.x, this._mountWorld.z, this.trackHint, wetFactor);
      if (i === 0) { centerGroundH = g.height; if (g.index !== undefined && g.index >= 0) this.trackHint = g.index; }
      w.surface = g.surface;
      w.mu = BASE_TIRE_MU * this.params.gripMult * g.mu;
      w.contactNormal.copy(g.normal);

      let gh = g.height;
      if (g.surface === 'grass' && vAbs > 1.0) {
        gh += 0.025 * Math.sin(this._mountWorld.x * 2.7 + this._mountWorld.z * 3.1)
            + 0.015 * Math.sin(this._mountWorld.x * 7.3 - this._mountWorld.z * 5.9);
      }
      const rawComp = SUSP_REST + WHEEL_RADIUS - (this._mountWorld.y - gh) / Math.max(0.3, this._up.y);
      if (rawComp > 0) {
        w.grounded = true;
        w.compression = clamp(rawComp, 0, SUSP_MAX_COMP);
        if (this._justReset) w.prevCompression = w.compression;
        const compVel = (w.compression - w.prevCompression) / dt;
        let fz = w.kSpring * w.compression + (compVel >= 0 ? this.params.cComp : this.params.cReb) * compVel;
        if (rawComp > SUSP_MAX_COMP) fz += 65000 * (rawComp - SUSP_MAX_COMP);
        w.fz = clamp(fz, 0, maxWheelFz);
        w.contactPoint.set(this._mountWorld.x, gh, this._mountWorld.z);
        w.visualDrop = SUSP_REST - w.compression;
        if (g.surface === 'curb' && vAbs > 2.5) kerbImpulseRoll += (w.isLeft ? 1 : -1) * Math.sin(w.spinAngle * 1.6) * clamp(vAbs / 35, 0.2, 1) * 95;
      } else {
        w.grounded = false; w.compression = 0; if (this._justReset) w.prevCompression = 0; w.fz = 0; w.visualDrop = SUSP_REST;
      }
    }
    this._justReset = false;

    const arbF = this.params.kARBFront * (this.wheels[0].compression - this.wheels[1].compression);
    const arbR = this.params.kARBRear * (this.wheels[2].compression - this.wheels[3].compression);
    if (this.wheels[0].grounded) this.wheels[0].fz = Math.max(0, this.wheels[0].fz + arbF);
    if (this.wheels[1].grounded) this.wheels[1].fz = Math.max(0, this.wheels[1].fz - arbF);
    if (this.wheels[2].grounded) this.wheels[2].fz = Math.max(0, this.wheels[2].fz + arbR);
    if (this.wheels[3].grounded) this.wheels[3].fz = Math.max(0, this.wheels[3].fz - arbR);

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (!w.grounded) continue;
      this._rVec.copy(w.mount).applyQuaternion(this.quat);
      this._tmpA.copy(w.contactNormal).multiplyScalar(w.fz);
      this._force.add(this._tmpA);
      this._torqueWorld.add(this._tmpB.crossVectors(this._rVec, this._tmpA));
    }

    // 2. Aerodynamics (slipstream reduces drag up to 26%, 45/55 downforce)
    const qDyn = 0.5 * AIR_DENSITY * vAbs * vAbs;
    if (vAbs > 0.01) {
      this._force.addScaledVector(this.vel, -(qDyn * this.params.cdaMult * (1 - 0.26 * slipstream)) / vAbs);
      const dfTotal = qDyn * this.params.claMult;
      for (let ax = 0; ax < 2; ax++) {
        this._tmpA.copy(this._up).multiplyScalar(-dfTotal * (ax === 0 ? 0.45 : 0.55));
        this._force.add(this._tmpA);
        this._rVec.set(0, 0, ax === 0 ? FRONT_Z : REAR_Z).applyQuaternion(this.quat);
        this._torqueWorld.add(this._tmpB.crossVectors(this._rVec, this._tmpA));
      }
    }

    // 3. Drivetrain & RPM
    const rl = this.wheels[2], rr = this.wheels[3];
    const totalRatio = (this.gear === -1 ? -REVERSE_RATIO : this.gear >= 1 ? GEAR_RATIOS[this.gear - 1] : 0) * FINAL_DRIVE;
    const wheelRpm = Math.abs((rl.omega + rr.omega) * 0.5 * totalRatio) * (60 / (Math.PI * 2));
    let engineRpm = Math.max(IDLE_RPM, wheelRpm);
    if (!lockFirstGear && (this.gear === 1 || this.gear === -1) && wheelRpm < 1500) engineRpm = Math.max(wheelRpm, 1500 + throttleIn * 3000);
    const effRedline = boosting ? REDLINE_RPM + 900 : REDLINE_RPM;
    this.rpm = lerp(this.rpm, clamp(engineRpm, IDLE_RPM, effRedline + 150), clamp(dt * 28, 0, 1));
    this.revLimiter = this.rpm >= effRedline - 20;

    if (!lockFirstGear && useAutoShift && this.shiftTimer <= 0 && this.gear >= 1) {
      const roadOmega = Math.max(0, vFwd) / WHEEL_RADIUS;
      const roadRpm = Math.abs(roadOmega * totalRatio) * (60 / (Math.PI * 2));
      if (Math.min(this.rpm, roadRpm * 1.08) >= (throttleIn < 0.3 ? 6500 : 8450) && this.gear < GEAR_RATIOS.length && vFwd > 6.0) this.shiftUp();
      else if (roadRpm < 3800 && this.gear > 1 && Math.abs(roadOmega * GEAR_RATIOS[this.gear - 2] * FINAL_DRIVE) * (60 / (Math.PI * 2)) < 8200) this.shiftDown();
    }

    // TCS & ESC
    let tcsActive = false, absActive = false, escActive = false, effectiveThrottle = throttleIn;
    if (useTCS && !shifting && this.gear !== 0) {
      const maxRK = Math.max(rl.kappa, rr.kappa);
      const tMult = maxRK > 0.08 ? ((tcsActive = true), clamp(1.0 - (maxRK - 0.08) * 3.8, 0.32, 1.0)) : 1.0;
      this._tcsMult = lerp(this._tcsMult, tMult, clamp(dt * (tMult < this._tcsMult ? 32 : 14), 0, 1));
      effectiveThrottle *= this._tcsMult;
    } else this._tcsMult = 1.0;

    let escOuterFrontBrake = 0;
    if (useESC && vFwd > 8.0) {
      const expYaw = (vFwd * Math.tan(this.steerAngle)) / WHEELBASE, actYaw = this.angVel.y;
      if (Math.abs(actYaw) > Math.abs(expYaw) * 1.4 + 0.22 && Math.sign(actYaw) === Math.sign(expYaw || actYaw)) {
        escActive = true; effectiveThrottle *= 0.70;
        escOuterFrontBrake = 1600 * clamp(Math.abs(actYaw - expYaw) * 1.5, 0.2, 1.0);
      }
    }
    this.throttleApplied = effectiveThrottle; this.brakeApplied = brakeIn;

    let driveTorqueTotal = 0;
    if (!lockFirstGear && !shifting && this.gear !== 0 && !this.revLimiter) {
      const maxEngT = sampleTorqueCurve(Math.min(this.rpm, REDLINE_RPM)) * (this.spec.torqueScale ?? 1.0);
      driveTorqueTotal = (maxEngT * effectiveThrottle + (effectiveThrottle < 0.05 ? -45 * (this.rpm / REDLINE_RPM) : 0)) * totalRatio * DRIVE_EFFICIENCY;
      if (boosting && driveTorqueTotal > 0) driveTorqueTotal *= isAI ? 1.26 : 1.48;
    }

    const lsdT = clamp(this.params.lsdStiffness * (rl.omega - rr.omega), -this.params.lsdMaxTorque, this.params.lsdMaxTorque);
    const wheelDriveT = [0, 0, driveTorqueTotal * 0.5 - lsdT, driveTorqueTotal * 0.5 + lsdT];
    const staticHold = (lockFirstGear && vAbs < 1.0) || (vAbs < 0.5 && throttleIn < 0.05 && !handbrake);

    // 4. Tire forces (combined-slip Pacejka)
    let maxSlip = 0, anyGrass = false, anyCurb = false;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (!w.grounded) {
        w.fx = w.fy = w.kappa = w.alpha = w.slip = 0;
        const tB = (w.isFront ? this.params.brakeFront : this.params.brakeRear) * brakeIn + (handbrake && !w.isFront ? 5000 : 0);
        w.omega = (w.omega + ((wheelDriveT[i] - tB * Math.sign(w.omega)) / WHEEL_INERTIA) * dt) * 0.999;
        w.spinAngle += w.omega * dt;
        continue;
      }
      if (w.surface === 'grass') anyGrass = true;
      if (w.surface === 'curb') anyCurb = true;

      this._qSteer.setFromAxisAngle(this._up, w.isFront ? this.steerAngle : 0);
      this._wheelFwd.copy(this._fwd).applyQuaternion(this._qSteer);
      this._wheelFwd.addScaledVector(w.contactNormal, -this._wheelFwd.dot(w.contactNormal)).normalize();
      this._wheelRight.crossVectors(this._wheelFwd, w.contactNormal).normalize();

      this._rVec.copy(w.contactPoint).sub(this.pos);
      this._vc.copy(this.vel).add(this._tmpA.crossVectors(this._angVelWorld, this._rVec));
      const vLong = this._vc.dot(this._wheelFwd), vLat = this._vc.dot(this._wheelRight), vDenom = Math.max(Math.abs(vLong), 2.5);

      let brakeT = (w.isFront ? this.params.brakeFront : this.params.brakeRear) * brakeIn;
      if (staticHold) brakeT = Math.max(brakeT, 2200);
      if (handbrake && !w.isFront) brakeT = 8000;
      if (escActive && w.isFront && ((this.angVel.y > 0 && !w.isLeft) || (this.angVel.y < 0 && w.isLeft))) brakeT += escOuterFrontBrake;

      const rawKappa = (w.omega * WHEEL_RADIUS - vLong) / vDenom;
      if (useABS && brakeIn > 0.1 && rawKappa < -0.095 && vAbs > 3.0) {
        brakeT *= clamp(1 - (Math.abs(rawKappa) - 0.095) * 8.5, 0.08, 0.55); absActive = true;
      }
      w.kappa = clamp(rawKappa, -2.5, 2.5); w.alpha = Math.atan2(vLat, vDenom);
      const sK = w.kappa / this.params.peakKappa, sA = w.alpha / this.params.peakAlpha, s = Math.hypot(sK, sA);
      w.slip = s; if (s > maxSlip) maxSlip = s;

      let fx = 0, fy = 0;
      if (s > 1e-4) {
        const axleGrip = w.isFront ? 1.0 : 1.07;
        const fMag = w.mu * axleGrip * w.fz * magicFormula(s);
        const lowTraction = w.kappa > 0 && vAbs < 24 ? 1 + 0.18 * (1 - clamp(vAbs / 24, 0, 1)) : 1.0;
        fx = fMag * (sK / s) * lowTraction;
        fy = -fMag * (sA / s);
      }
      if (vAbs < 3.0) fy = lerp(-vLat * this.mass * 2.0, fy, clamp(vAbs / 3.0, 0, 1));
      if (Math.abs(vLong) > 0.15) fx -= this.params.rollResist * (w.surface === 'grass' ? 1.6 : 1.0) * w.fz * Math.sign(vLong);
      w.fx = fx; w.fy = fy;

      this._tmpA.copy(this._wheelFwd).multiplyScalar(fx).addScaledVector(this._wheelRight, fy);
      this._force.add(this._tmpA);
      const rUp = this._rVec.dot(this._up), effRoll = clamp(rUp, -0.44, 0.1), effPitch = clamp(rUp, -0.70, 0.1);
      this._tmpB.copy(this._rVec).addScaledVector(this._up, effPitch - rUp);
      this._torqueWorld.add(this._tmpB.cross(this._tmpA.copy(this._wheelFwd).multiplyScalar(fx)));
      this._tmpB.copy(this._rVec).addScaledVector(this._up, effRoll - rUp);
      this._torqueWorld.add(this._tmpB.cross(this._tmpA.copy(this._wheelRight).multiplyScalar(fy)));

      const effI = !w.isFront && !shifting && this.gear !== 0 ? WHEEL_INERTIA + Math.min(4.5, Math.abs(totalRatio) * 0.25) : WHEEL_INERTIA;
      let newOmega = w.omega + ((wheelDriveT[i] - fx * WHEEL_RADIUS) / effI) * dt;
      if (handbrake && !w.isFront) newOmega = 0;
      else if (brakeT > 0) {
        const maxD = (brakeT / WHEEL_INERTIA) * dt;
        newOmega = Math.abs(newOmega) <= maxD ? 0 : newOmega - Math.sign(newOmega) * maxD;
      }
      w.omega = clamp(newOmega, -420, 420); w.spinAngle += w.omega * dt;
    }

    // Chassis rotational damping + anti-flip restoring stabilizer + progressive anti-spin yaw damping
    this._torqueLocal.copy(this._torqueWorld).applyQuaternion(this._tmpQuat.copy(this.quat).invert());
    const absSlip = Math.abs(bodySlip);
    const driftDamp = vAbs > 5.0 && absSlip > 0.10 ? clamp((absSlip - 0.10) / 0.35, 0, 1) * (useSteerAssist ? 2100 : 1200) : 0;
    const yawDamp = 460 + driftDamp;
    const rollSin = this._right.y, pitchSin = this._fwd.y;
    this._torqueLocal.x -= this.angVel.x * 240;
    this._torqueLocal.y -= this.angVel.y * yawDamp;
    // Soft progressive self-centering torque above ~16 deg slip (aligns nose back toward velocity vector)
    if (vAbs > 5.0 && vFwd > -1.0 && absSlip > 0.28) {
      this._torqueLocal.y -= Math.sign(bodySlip) * clamp((absSlip - 0.28) / 0.45, 0, 1) * (useSteerAssist ? 3600 : 1800);
    }
    this._torqueLocal.z += kerbImpulseRoll * 0.5 - this.angVel.z * 260;
    if (Math.abs(rollSin) > 0.22) this._torqueLocal.z -= Math.sign(rollSin) * (Math.abs(rollSin) - 0.22) * 48000;
    if (Math.abs(pitchSin) > 0.24) this._torqueLocal.x -= Math.sign(pitchSin) * (Math.abs(pitchSin) - 0.24) * 42000;

    // 5. Semi-implicit Euler integration
    this.vel.addScaledVector(this._force, this.invMass * dt);
    if (staticHold && this.vel.lengthSq() < 0.25) { this.vel.x = 0; this.vel.z = 0; this.angVel.y *= 0.5; }
    this.pos.addScaledVector(this.vel, dt);

    const wx = this.angVel.x, wy = this.angVel.y, wz = this.angVel.z;
    const ix = this.inertia.x, iy = this.inertia.y, iz = this.inertia.z;
    this.angVel.x = clamp(wx + (this._torqueLocal.x - (wy * iz * wz - wz * iy * wy)) * this.invInertia.x * dt, -2.0, 2.0);
    this.angVel.y = clamp(wy + (this._torqueLocal.y - (wz * ix * wx - wx * iz * wz)) * this.invInertia.y * dt, -2.8, 2.8);
    this.angVel.z = clamp(wz + (this._torqueLocal.z - (wx * iy * wy - wy * ix * wx)) * this.invInertia.z * dt, -2.0, 2.0);

    const qx = this.quat.x, qy = this.quat.y, qz = this.quat.z, qw = this.quat.w;
    this.quat.x += 0.5 * (qw * this.angVel.x + qy * this.angVel.z - qz * this.angVel.y) * dt;
    this.quat.y += 0.5 * (qw * this.angVel.y + qz * this.angVel.x - qx * this.angVel.z) * dt;
    this.quat.z += 0.5 * (qw * this.angVel.z + qx * this.angVel.y - qy * this.angVel.x) * dt;
    this.quat.w += 0.5 * (-qx * this.angVel.x - qy * this.angVel.y - qz * this.angVel.z) * dt;
    this.quat.normalize();

    // 6. Guardrail collision & safety net
    const proj = groundProvider(this.pos.x, this.pos.z, this.trackHint, wetFactor);
    if (proj && proj.wallOffset && proj.sample) {
      this.lastValidProj = proj; this.trackHint = proj.index;
      const absLat = Math.abs(proj.lateral), maxLat = proj.wallOffset - 1.05;
      if (absLat > maxLat) {
        const sign = Math.sign(proj.lateral), pen = absLat - maxLat, right = proj.sample.right;
        this.pos.x -= right.x * sign * pen; this.pos.z -= right.z * sign * pen;
        const vn = (this.vel.x * right.x + this.vel.z * right.z) * sign;
        if (vn > 0) {
          wallHitIntensity = clamp(vn / 18, 0.08, 1.0);
          const tang = proj.sample.tangent, vt = (this.vel.x * tang.x + this.vel.z * tang.z) * 0.94, newVn = -vn * 0.18;
          this.vel.x = right.x * sign * newVn + tang.x * vt;
          this.vel.z = right.z * sign * newVn + tang.z * vt;
          this.angVel.x *= 0.25; this.angVel.y *= 0.45; this.angVel.z *= 0.25;
        }
      }
    }
    if (!isFinV(this.pos) || !isFinV(this.vel) || !isFinQ(this.quat) || !isFinV(this.angVel)) this._restoreSafeState();
    else this._saveSafeState();
    this.upsideDownTimer = this._up.y < 0.2 ? this.upsideDownTimer + dt : 0;
    if (autoResetFn && (this.upsideDownTimer > 2.0 || this.pos.y < centerGroundH - 5.0)) autoResetFn();

    // Telemetry
    const gSmooth = clamp(dt * 10, 0, 1);
    this._accelLongSmooth = lerp(this._accelLongSmooth, (this._force.dot(this._fwd) + this.mass * GRAVITY * this._fwd.y) / (this.mass * GRAVITY), gSmooth);
    this._accelLatSmooth = lerp(this._accelLatSmooth, (this._force.dot(this._right) + this.mass * GRAVITY * this._right.y) / (this.mass * GRAVITY), gSmooth);
    const t = this.telemetry;
    t.speed = this.vel.dot(this._fwd); t.speedAbs = vAbs; t.rpm = this.rpm; t.gear = this.gear;
    t.throttle = effectiveThrottle; t.brake = brakeIn; t.steer = this.steerNormalized;
    t.gLong = this._accelLongSmooth; t.gLat = this._accelLatSmooth;
    t.absActive = absActive; t.tcsActive = tcsActive; t.escActive = escActive;
    t.revLimiter = this.revLimiter; t.shifting = shifting;
    t.maxSlip = maxSlip; t.onGrass = anyGrass; t.onCurb = anyCurb; t.wallHit = wallHitIntensity;
    t.ers = this.ers; t.boosting = boosting; t.slipstream = slipstream;
    t.driftAngle = driftAngle; t.isDrifting = isDrifting; t.backfire = this._backfire; t.brakeHeat = this._brakeHeat;
  }
}

const _cA = [new THREE.Vector3(), new THREE.Vector3()], _cB = [new THREE.Vector3(), new THREE.Vector3()];
const _fwdA = new THREE.Vector3(), _fwdB = new THREE.Vector3(), _diff = new THREE.Vector3(), _relVel = new THREE.Vector3();

export function resolveCarCollisions(cars) {
  const minDist = 2.2, minDistSq = 4.84, hits = [];
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      if ((a.pos.x - b.pos.x) ** 2 + (a.pos.z - b.pos.z) ** 2 > 28) continue;
      _fwdA.set(0, 0, -1).applyQuaternion(a.quat); _fwdB.set(0, 0, -1).applyQuaternion(b.quat);
      _cA[0].copy(a.pos).addScaledVector(_fwdA, 1.15); _cA[1].copy(a.pos).addScaledVector(_fwdA, -1.15);
      _cB[0].copy(b.pos).addScaledVector(_fwdB, 1.15); _cB[1].copy(b.pos).addScaledVector(_fwdB, -1.15);
      const invSum = a.invMass + b.invMass, shareA = a.invMass / invSum, shareB = b.invMass / invSum;
      for (let ca = 0; ca < 2; ca++) {
        for (let cb = 0; cb < 2; cb++) {
          _diff.subVectors(_cB[cb], _cA[ca]); _diff.y = 0;
          const d2 = _diff.lengthSq();
          if (d2 >= minDistSq || d2 < 1e-6) continue;
          const d = Math.sqrt(d2), overlap = minDist - d;
          _diff.divideScalar(d);
          a.pos.addScaledVector(_diff, -overlap * shareA); b.pos.addScaledVector(_diff, overlap * shareB);
          const vn = _relVel.subVectors(b.vel, a.vel).dot(_diff);
          if (vn < 0) {
            const jImp = (-1.2 * vn) / invSum;
            a.vel.addScaledVector(_diff, -jImp * a.invMass); b.vel.addScaledVector(_diff, jImp * b.invMass);
            a.angVel.x *= 0.25; a.angVel.y *= 0.65; a.angVel.z *= 0.25; b.angVel.x *= 0.25; b.angVel.y *= 0.65; b.angVel.z *= 0.25;
            hits.push({ i, j, intensity: clamp(-vn / 14, 0.05, 1.0), point: _cA[ca].clone().lerp(_cB[cb], 0.5) });
          }
        }
      }
    }
  }
  return hits;
}
