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
      kFront: 48000, kRear: 52000, cComp: 4200, cReb: 6000,
      kARBFront: 13500, kARBRear: 10500, brakeFront: 5100, brakeRear: 3000,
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

    this.rpm = IDLE_RPM; this.gear = 1; this.shiftTimer = 0; this.pendingGear = null; this._autoShiftCd = 0;
    this.revLimiter = false; this.throttleApplied = 0; this.brakeApplied = 0;
    this.steerNormalized = 0; this.steerAngle = 0; this.upsideDownTimer = 0;
    this.trackHint = -1; this.lastValidProj = null; this._tcsMult = 1.0; this._justReset = true;
    this._lastValidProj = { height: 0, normal: new THREE.Vector3(0, 1, 0), surface: 'asphalt', mu: 1.0, lateral: 0, index: 0, s: 0, wallOffset: 0, sample: null };
    this._wheelDriveT = [0, 0, 0, 0];
    this._thrEnv = 0; this._brkEnv = 0; this._steerHold = 0; this._prevSteerSign = 0;
    this.ers = 1.0; this._backfire = 0; this._brakeHeat = 0; this._wasBoosting = false; this._driftIntentTimer = 0; this._driftIntentTimer = 0;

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

    this.rpm = IDLE_RPM; this.gear = 1; this.shiftTimer = 0; this.pendingGear = null; this._autoShiftCd = 0;
    this.steerNormalized = 0; this.steerAngle = 0; this.upsideDownTimer = 0;
    this.revLimiter = false; this.trackHint = -1; this._tcsMult = 1.0; this._justReset = true;
    this._thrEnv = 0; this._brkEnv = 0; this._steerHold = 0; this._prevSteerSign = 0;
    this.ers = 1.0; this._backfire = 0; this._brakeHeat = 0; this._wasBoosting = false; this._driftIntentTimer = 0; this._driftIntentTimer = 0;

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
      const brkRate = input.isAnalogBrake ? (rawBrk > this._brkEnv ? 18 : 22) : (rawBrk > this._brkEnv ? 26 : 16);
      this._thrEnv += clamp(rawThr - this._thrEnv, -thrRate * dt, thrRate * dt);
      this._brkEnv += clamp(rawBrk - this._brkEnv, -brkRate * dt, brkRate * dt);
      const r = this._thrEnv, b = this._brkEnv;
      throttleIn = r <= 0 ? 0 : 0.24 * r + 0.76 * r * r;
      // Near-linear brake response: touch brake bites immediately instead of a soft quadratic creep
      brakeIn = b <= 0 ? 0 : 0.82 * b + 0.18 * b * b;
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
    const isDrifting = Math.abs(driftAngle) > 10 && vAbs > 12;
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

    // Non-linear speed-sensitive steering + progressive turn-in / optimal grip cap + drift countersteer assist
    const rawS = clamp(input.steer || 0, -1, 1);
    const maxSteerRad = isAI ? MAX_STEER_RAD : HUMAN_MAX_STEER_RAD;
    const absSlip = Math.abs(bodySlip);
    const hiSpeedT = clamp((vAbs - 34) / 22, 0, 1); // 0 below ~122 km/h, 1.0 at ~200 km/h
    // High-speed only (+hiSpeedT term): relaxes front-angle compression at 120-250 km/h; low-speed curve untouched
    const speedSens = isAI ? lerp(1.0, 0.22, clamp(vAbs / 70, 0, 1)) : 0.36 + 0.64 / (1 + Math.pow(vAbs / 34, 1.45)) + 0.06 * hiSpeedT;
    const steerQuick = this.spec.steerQuick ?? 1.0;
    if (isAI) {
      this.steerNormalized += clamp(rawS * speedSens - this.steerNormalized, -8.0 * dt, 8.0 * dt);
    } else if (input.isKeyboardSteer !== false) {
      const steerSens = clamp(input.steerSensitivity ?? 1.0, 0.5, 2.0) * steerQuick;
      if (Math.abs(rawS) > 0.05) {
        const sgn = Math.sign(rawS);
        this._steerHold = sgn === this._prevSteerSign ? Math.min(1, this._steerHold + dt * 2.5 * steerSens) : ((this._prevSteerSign = sgn), 0.14);
        const tgt = rawS * speedSens;
        let rate = (1.75 + 5.2 * this._steerHold * this._steerHold) * (0.48 + 0.52 * speedSens) * steerSens;
        // Softer countersteer reversal (1.95 -> 1.70) so catch / flick-back is progressive instead of a snap
        if (Math.sign(tgt) !== Math.sign(this.steerNormalized) && this.steerNormalized !== 0) rate *= 1.70;
        this.steerNormalized += clamp(tgt - this.steerNormalized, -rate * dt, rate * dt);
      } else {
        this._steerHold = 0; this._prevSteerSign = 0;
        // Progressive self-centering: slower at high speed and while still sliding, so exits unwind smoothly
        const slideRelax = lerp(1.0, 0.7, clamp((absSlip - 0.08) / 0.10, 0, 1));
        this.steerNormalized *= Math.exp(-(10.5 + vAbs * 0.08) * lerp(1.0, 0.62, hiSpeedT) * slideRelax * dt);
      }
    } else {
      const a = Math.abs(rawS);
      const nl = Math.sign(rawS) * (0.28 * a + 0.72 * a * a * a);
      this.steerNormalized = lerp(this.steerNormalized, nl * speedSens, 1 - Math.exp(-14.5 * steerQuick * dt));
    }
    const driftSteerBlend = handbrake ? 1.0 : clamp((absSlip - 0.14) / 0.18, 0, 1);
    let steerRad = this.steerNormalized * maxSteerRad;
    if (!isAI && vAbs > 11.0 && Math.abs(steerRad) > 0.01) {
      // Optimal-slip cap: identical below ~122 km/h; at 200 km/h opens from 0.215 to 0.265 rad and bodySlip eats less of it
      const optSlip = lerp(0.46, 0.215, clamp((vAbs - 11.0) / 36.0, 0, 1)) + 0.05 * hiSpeedT;
      const baseLim = Math.max(optSlip * lerp(0.62, 0.72, hiSpeedT), optSlip - Math.sign(steerRad) * bodySlip * lerp(0.45, 0.22, hiSpeedT));
      const gripLim = lerp(baseLim, maxSteerRad * 0.94, driftSteerBlend * (1 - 0.35 * hiSpeedT));
      steerRad = clamp(steerRad, -gripLim, gripLim);
    }
    if (useSteerAssist && vFwd > 4.0) {
      const steeringIntoDrift = Math.abs(rawS) > 0.10 && Math.sign(rawS) === Math.sign(bodySlip);
      const neutralExit = Math.abs(rawS) <= 0.10 && !handbrake;
      const sweetBlend = clamp((absSlip - 0.14) / 0.22, 0, 1);
      const overBlend = clamp((absSlip - lerp(0.68, 0.32, hiSpeedT)) / 0.24, 0, 1);
      // While holding steer into a drift, blend automatic countersteer above 12 deg so front wheels stay near optimal apex slip instead of snowplowing at 55+ deg
      const driftCsBlend = (this._driftIntentTimer > 0.05 || handbrake) ? clamp((absSlip - 0.20) / 0.22, 0, 1) : 0;
      const baseAssist = steeringIntoDrift
        ? lerp(0.08, 0.62, driftCsBlend)
        : neutralExit
          ? lerp(lerp(0.10, 0.16, sweetBlend), lerp(0.20, 0.30, sweetBlend), hiSpeedT)
          : lerp(0.22, 0.34, sweetBlend);
      const assistGain = lerp(baseAssist, 0.75, overBlend);
      // High-speed grip-cornering dead zone: small body slip while steering into the turn no longer eats front angle
      const assistSlip = steeringIntoDrift ? Math.sign(bodySlip) * Math.max(0, absSlip - 0.05 * hiSpeedT) : bodySlip;
      steerRad -= clamp(assistSlip * assistGain, -0.58, 0.58);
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
        gh += 0.005 * Math.sin(this._mountWorld.x * 0.55 + this._mountWorld.z * 0.62)
            + 0.002 * Math.sin(this._mountWorld.x * 1.35 - this._mountWorld.z * 1.15);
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
        if (g.surface === 'curb' && vAbs > 2.5) kerbImpulseRoll += (w.isLeft ? 1 : -1) * Math.sin(w.spinAngle * 1.6) * clamp(vAbs / 35, 0.2, 1) * 55;
      } else {
        w.grounded = false; w.compression = 0; if (this._justReset) w.prevCompression = 0; w.fz = 0; w.visualDrop = SUSP_REST;
      }
    }
    this._justReset = false;

    // High-speed ARB rebalance: shift lateral load transfer rearward above ~122 km/h to cut front-outer overload (push)
    const kArbF = lerp(this.params.kARBFront, this.params.kARBFront * 0.904, hiSpeedT);
    const kArbR = lerp(this.params.kARBRear, this.params.kARBRear * 1.124, hiSpeedT);
    const arbF = kArbF * (this.wheels[0].compression - this.wheels[1].compression);
    const arbR = kArbR * (this.wheels[2].compression - this.wheels[3].compression);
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

    // 2. Aerodynamics (slipstream reduces drag up to 26%; downforce 45/55 at low speed -> 50/50 at ~200 km/h to kill high-speed push)
    const qDyn = 0.5 * AIR_DENSITY * vAbs * vAbs;
    const aeroFront = 0.45 + 0.05 * hiSpeedT;
    if (vAbs > 0.01) {
      this._force.addScaledVector(this.vel, -(qDyn * this.params.cdaMult * (1 - 0.26 * slipstream)) / vAbs);
      const dfTotal = qDyn * this.params.claMult;
      for (let ax = 0; ax < 2; ax++) {
        this._tmpA.copy(this._up).multiplyScalar(-dfTotal * (ax === 0 ? aeroFront : 1 - aeroFront));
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

    if (this._autoShiftCd > 0) this._autoShiftCd = Math.max(0, this._autoShiftCd - dt);
    if (!lockFirstGear && useAutoShift && this.shiftTimer <= 0 && this._autoShiftCd <= 0 && this.gear >= 1) {
      const shiftSpeed = (isDrifting || handbrake) ? Math.max(Math.max(0, vFwd), vAbs * 0.90) : Math.max(0, vFwd);
      const roadOmega = shiftSpeed / WHEEL_RADIUS;
      const roadRpm = Math.abs(roadOmega * totalRatio) * (60 / (Math.PI * 2));
      const upRpm = boosting ? 9350 : (throttleIn < 0.45 ? 7200 : 8550);
      const driftDownshift = handbrake || isDrifting;
      const downRpm = brakeIn > 0.45 ? 5300 : (driftDownshift ? 5450 : (throttleIn > 0.75 ? 4450 : 3750));
      const maxLowerRpm = (brakeIn > 0.45 || driftDownshift) ? 8450 : 7950;
      if (!handbrake && brakeIn < 0.15 && throttleIn > 0.18 && Math.min(this.rpm, roadRpm * 1.08) >= upRpm && this.gear < GEAR_RATIOS.length && vFwd > 6.0) {
        if (this.shiftUp()) this._autoShiftCd = 0.22;
      } else if (roadRpm < downRpm && this.gear > 1 && Math.abs(roadOmega * GEAR_RATIOS[this.gear - 2] * FINAL_DRIVE) * (60 / (Math.PI * 2)) < maxLowerRpm) {
        if (this.shiftDown()) this._autoShiftCd = 0.16;
      }
    }

    // Speed-segmented drift envelope: low-mid speed (<135 km/h) effortless 20-30 deg throttle drift; high speed (>140 km/h) tight planted carving
    const steeringIntoDrift = Math.abs(rawS) > 0.10 && Math.sign(rawS) === Math.sign(bodySlip);
    const counterSteer = Math.abs(rawS) > 0.10 && Math.sign(rawS) === -Math.sign(bodySlip);
    const neutralSteer = Math.abs(rawS) <= 0.10;
    const driftSurf = !isAI && !handbrake && vAbs > 6.0 && absSlip > 0.03 && neutralSteer && throttleIn > 0.30 && hiSpeedT < 0.4;
    const exitIntent = !isAI && !handbrake && vAbs > 6.0 && absSlip > 0.03 && (counterSteer || (neutralSteer && (throttleIn <= 0.30 || hiSpeedT >= 0.4)));
    const exitStrength = exitIntent
      ? (counterSteer ? 1.0 : lerp(0.85, 1.0, hiSpeedT)) * clamp((absSlip - 0.03) / 0.12, 0.25, 1.0)
      : 0;

    // Golden drift power window: dynamically narrows with hiSpeedT; keeps 0.75 blend on low-speed neutral-steer throttle surf
    const angleCapNormal = isAI ? lerp(0.46, 0.24, hiSpeedT) : lerp(0.52, 0.36, hiSpeedT); // ~30 deg low-mid -> ~20.6 deg @ 200 km/h
    const angleCapHb = lerp(0.60, 0.42, hiSpeedT);     // ~34.4 deg low-mid -> ~24.0 deg @ 200 km/h
    const rawDriftPower = !isAI && vAbs > 8.0 && throttleIn > 0.25
      ? clamp((absSlip - 0.12) / 0.09, 0, 1) * (1 - clamp((absSlip - (handbrake ? angleCapHb : angleCapNormal)) / 0.14, 0, 1))
      : 0;
    const neutralDriftKeep = lerp(0.75, 0.15, hiSpeedT);
    const driftPowerBlend = (this._driftIntentTimer > 0.05 || handbrake ? rawDriftPower : 0) * (counterSteer ? 0.0 : neutralSteer ? neutralDriftKeep : 1.0) * (1 - 0.28 * hiSpeedT);
    const inDriftWindow = !isAI && vAbs > 8.0 && absSlip >= 0.14 && absSlip <= (handbrake ? angleCapHb : angleCapNormal) + 0.05 && throttleIn > 0.25 && !counterSteer;

    // TCS: generous 0.28-0.52 golden slip window (0.85-1.0 throttle floor) at low-mid speed to hold long drifts; narrows at high speed
    let tcsActive = false, absActive = false, escActive = false, effectiveThrottle = throttleIn;
    if (useTCS && !shifting && this.gear !== 0) {
      const maxRK = Math.max(rl.kappa, rr.kappa);
      let tMult = 1.0;
      if (driftPowerBlend > 0.05 && throttleIn > 0.30) {
        const goldenLo = lerp(0.11, lerp(0.28, 0.18, hiSpeedT), driftPowerBlend);
        const goldenHi = lerp(0.24, lerp(0.52, 0.30, hiSpeedT), driftPowerBlend);
        if (maxRK > goldenHi) {
          tcsActive = true;
          tMult = clamp(0.85 - (maxRK - goldenHi) * 2.2, 0.42, 0.85);
        } else if (maxRK > goldenLo) {
          tcsActive = true;
          tMult = lerp(1.0, 0.85, (maxRK - goldenLo) / Math.max(0.05, goldenHi - goldenLo));
        }
      } else {
        const tcsThresh = exitIntent ? 0.12 : 0.09;
        if (maxRK > tcsThresh) {
          tcsActive = true;
          tMult = clamp(1.0 - (maxRK - tcsThresh) * 3.6, 0.36, 1.0);
        }
      }
      this._tcsMult = lerp(this._tcsMult, tMult, clamp(dt * (tMult < this._tcsMult ? 34 : 26), 0, 1));
      effectiveThrottle *= this._tcsMult;
    } else this._tcsMult = 1.0;

    let escOuterFrontBrake = 0;
    if (useESC && vFwd > 8.0 && !handbrake && !inDriftWindow) {
      const expYaw = (vFwd * Math.tan(this.steerAngle)) / WHEELBASE, actYaw = this.angVel.y;
      const inOverAngle = !isAI && absSlip > angleCapNormal + 0.12;
      const escTrigger = inOverAngle || (Math.abs(actYaw) > Math.abs(expYaw) * 1.45 + 0.28 && Math.sign(actYaw) === Math.sign(expYaw || actYaw));
      if (escTrigger && (isAI || absSlip < 0.14 || inOverAngle || throttleIn <= 0.25 || counterSteer)) {
        const overFactor = inOverAngle ? clamp((absSlip - (angleCapNormal + 0.12)) / 0.26, 0.25, 1.0) : clamp(Math.abs(actYaw - expYaw) * 1.5, 0.2, 1.0);
        escActive = true;
        effectiveThrottle *= inOverAngle ? lerp(0.86, 0.58, overFactor) : 0.76;
        escOuterFrontBrake = (inOverAngle ? 1800 : 1400) * overFactor;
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
    const wheelDriveT = this._wheelDriveT;
    wheelDriveT[2] = driveTorqueTotal * 0.5 - lsdT;
    wheelDriveT[3] = driveTorqueTotal * 0.5 + lsdT;
    const staticHold = (lockFirstGear && vAbs < 1.0) || (vAbs < 0.5 && throttleIn < 0.05 && !handbrake);

    // 4. Tire forces (combined-slip Pacejka)
    const bScale = this.spec.brakeScale ?? 1.0;
    // High-speed rear surplus removed (+0.035 -> -0.015 * hiSpeedT) so front/rear saturate together instead of pushing
    const rearBias = (this.spec.rearGripBias ?? 0.95) - 0.015 * hiSpeedT;
    const brakeSpeedT = isAI ? 0 : clamp((vAbs - 25) / 20, 0, 1); // braking-stability blend: 0 below ~90 km/h, 1 above ~162 km/h
    const activeHandbrakeDrift = handbrake && vAbs >= 4.0;
    // Explicit drift-intent latch: only handbrake (P) or braking while turning opens the drift envelope.
    // Steering + throttle alone stays planted in pure grip mode!
    const brakeTurnInit = !isAI && brakeIn > 0.22 && Math.abs(rawS) > 0.25 && vAbs > 10.0;
    if (!isAI && (activeHandbrakeDrift || brakeTurnInit)) {
      this._driftIntentTimer = activeHandbrakeDrift ? 2.2 : 1.2;
    } else if (this._driftIntentTimer > 0) {
      if (isDrifting && throttleIn > 0.25 && !counterSteer) this._driftIntentTimer = Math.max(this._driftIntentTimer - dt * 0.45, 0.35);
      else this._driftIntentTimer = Math.max(0, this._driftIntentTimer - dt * 1.4);
    }
    const driftModeActive = !isAI && (activeHandbrakeDrift || this._driftIntentTimer > 0.05);
    const frontApexBlend = driftModeActive && vAbs > 8.0 && ((absSlip > 0.05 && steeringIntoDrift) || (activeHandbrakeDrift && Math.abs(rawS) > 0.2))
      ? clamp(Math.max((absSlip - 0.05) / 0.13, activeHandbrakeDrift ? 0.78 : 0), 0, 1)
      : 0;
    const midDriftDriveBlend = !isAI && vAbs > 10.0 && throttleIn > 0.25 && absSlip > 0.12 && absSlip < angleCapNormal + 0.12
      ? clamp((absSlip - 0.12) / 0.10, 0, 1) * (1 - clamp((absSlip - angleCapNormal) / 0.14, 0, 1))
      : 0;
    let maxSlip = 0, anyGrass = false, anyCurb = false;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (!w.grounded) {
        w.fx = w.fy = w.kappa = w.alpha = w.slip = 0;
        const tB = (w.isFront ? this.params.brakeFront : this.params.brakeRear) * bScale * brakeIn + (handbrake && !w.isFront ? 2400 : 0);
        const airI = !w.isFront && !shifting && this.gear !== 0 ? WHEEL_INERTIA + Math.min(4.5, Math.abs(totalRatio) * 0.25) : WHEEL_INERTIA;
        let airOmega = (w.omega + ((wheelDriveT[i] - tB * Math.sign(w.omega)) / airI) * dt) * 0.999;
        if (!isAI && !w.isFront && useTCS && vFwd > 4.0) {
          const otherRear = i === 2 ? this.wheels[3] : this.wheels[2];
          const refOmega = Math.max(vFwd / WHEEL_RADIUS, otherRear.grounded ? otherRear.omega : 0);
          const maxAirOmega = refOmega * (1 + (exitIntent ? 0.14 : 0.25));
          if (airOmega > maxAirOmega) airOmega = lerp(airOmega, maxAirOmega, clamp(dt * 40, 0, 1));
        }
        w.omega = clamp(airOmega, -420, 420);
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

      const rearSteerBias = lerp(0.94, 0.70, clamp(Math.abs(this.steerAngle) / 0.14, 0, 1));
      let brakeT = (w.isFront ? this.params.brakeFront : this.params.brakeRear * rearSteerBias) * bScale * brakeIn;
      if (staticHold) brakeT = Math.max(brakeT, 2200);
      if (handbrake && !w.isFront && !activeHandbrakeDrift) brakeT = Math.max(brakeT, 3600);
      if (escActive && w.isFront && ((this.angVel.y > 0 && !w.isLeft) || (this.angVel.y < 0 && w.isLeft))) brakeT += escOuterFrontBrake;

      const rawKappa = (w.omega * WHEEL_RADIUS - vLong) / vDenom;
      // ABS targets the real MF longitudinal peak (~0.17) instead of cutting at 0.12/0.07;
      // lateral slip tightens the window (combined-slip budget) so trail-braking keeps steering and the rear never locks
      const latUse = clamp(Math.abs(Math.atan2(vLat, vDenom)) / this.params.peakAlpha, 0, 1);
      // EBD-style: while cornering under brakes the rear slip target drops sharply so the rear keeps lateral grip (no brake spin)
      const cornerDemand = clamp(Math.abs(this.angVel.y) * vAbs / (GRAVITY * BASE_TIRE_MU * this.params.gripMult), 0, 1);
      const wetAbsScale = w.mu < 0.85 ? 0.88 : 1.0;
      const absThresh = (w.isFront
        ? -0.165 * (1 - 0.35 * latUse) * (1 - 0.20 * cornerDemand)
        : -0.14 * (1 - 0.35 * latUse) * (1 - 0.60 * cornerDemand * lerp(0.5, 1.0, brakeSpeedT))) * wetAbsScale;
      if (useABS && brakeIn > 0.1 && vAbs > 3.0) {
        // Slip-controller ABS: cap brake torque around the tire's own friction torque, scaled by slip error.
        // Holds kappa near the target instead of bang-bang cycling, so full-pedal stops are firm and predictable.
        const kAbs = Math.max(0, -rawKappa), kThr = Math.abs(absThresh);
        const tireCapT = w.mu * (w.isFront ? 1.0 : rearBias) * w.fz * WHEEL_RADIUS;
        const absLim = tireCapT * clamp(1 + 2.5 * (kThr - kAbs) / kThr, w.isFront ? 0.30 : 0.18, 1.3);
        if (brakeT > absLim) { brakeT = absLim; if (kAbs > kThr * 0.8) absActive = true; }
      }
      w.kappa = clamp(rawKappa, -2.5, 2.5); w.alpha = Math.atan2(vLat, vDenom);
      const sK = w.kappa / this.params.peakKappa, sA = w.alpha / this.params.peakAlpha, s = Math.hypot(sK, sA);
      w.slip = s; if (s > maxSlip) maxSlip = s;

      let fx = 0, fy = 0;
      if (s > 1e-4) {
        const axleGrip = w.isFront ? (1.0 + (brakeIn > 0.15 && Math.abs(this.steerAngle) > 0.04 ? (0.04 + 0.05 * hiSpeedT) * brakeIn : 0)) : rearBias;
        const fMag = w.mu * axleGrip * w.fz * magicFormula(s);
        const lowTraction = w.kappa > 0 && vAbs < 24 ? 1 + 0.18 * (1 - clamp(vAbs / 24, 0, 1)) : 1.0;
        // Decisive braking bite (+7% at low speed -> +11% at high speed) without breaking 100-0 realism (32-42m)
        const brakeTraction = w.kappa < 0 && brakeIn > 0.1 && !handbrake ? 1.07 + 0.04 * brakeSpeedT : 1.0;
        fx = fMag * (sK / s) * lowTraction * brakeTraction;
        fy = -fMag * (sA / s);
        if (w.isFront && frontApexBlend > 0.01) {
          // Front apex fulcrum bite (+32% lateral guidance when steering into drift) so nose carves tightly around the apex
          fy *= 1 + 0.38 * frontApexBlend;
        }
        // Smooth Horizon-style handbrake: break rear lateral bite cleanly without dead-locking or nose-diving speed
        if (activeHandbrakeDrift && !w.isFront) {
          fy *= 0.40;
          if (fx < 0) fx *= 0.65;
        } else if (!w.isFront && exitIntent && exitStrength > 0.01) {
          // Measured exit hook-up: progressive rear bite recovery on countersteer, throttle lift, or high-speed alignment
          fy *= 1 + (counterSteer ? 0.11 : 0.09) * exitStrength;
          if (fx > 0) fx *= 1 + 0.20 * exitStrength;
        } else if (!w.isFront && midDriftDriveBlend > 0.01) {
          // Crisp forward exit drive + low-mid speed throttle drift sustain (attenuated smoothly at high speed)
          if (fx > 0) fx *= 1 + 0.22 * midDriftDriveBlend;
          if (driftPowerBlend > 0.05 && w.kappa > 0.04) {
            const sustainDrop = 0.30 * (1 - 0.30 * hiSpeedT) * driftPowerBlend * clamp(w.kappa / 0.36, 0.25, 1);
            fy *= 1 - sustainDrop;
          }
        }
      }
      if (vAbs < 3.0) fy = lerp(-vLat * this.mass * 2.0, fy, clamp(vAbs / 3.0, 0, 1));
      if (Math.abs(vLong) > 0.15) {
        const surfMult = w.surface === 'runoff' ? 6.2 : w.surface === 'grass' ? 4.0 : 1.0;
        const sinkDrag = w.surface === 'runoff' ? 0.0038 : w.surface === 'grass' ? 0.0020 : 0.0;
        fx -= (this.params.rollResist * surfMult * w.fz + sinkDrag * vLong * vLong * clamp(w.fz / (this.mass * GRAVITY * 0.25), 0.3, 1.6)) * Math.sign(vLong);
      }
      w.fx = fx; w.fy = fy;

      this._tmpA.copy(this._wheelFwd).multiplyScalar(fx).addScaledVector(this._wheelRight, fy);
      this._force.add(this._tmpA);
      const rUp = this._rVec.dot(this._up);
      const rollCap = -0.42 / (1 + 0.35 * exitStrength);
      // Braking pitch arm shortened at speed (-0.78 -> -0.56): rear keeps load under heavy braking (no brake-induced spin)
      const pitchArm = fx < 0 ? lerp(-0.78, -0.56, brakeSpeedT) : -0.78;
      const effRoll = clamp(rUp, rollCap, 0.1), effPitch = clamp(rUp, pitchArm, 0.1);
      this._tmpB.copy(this._rVec).addScaledVector(this._up, effPitch - rUp);
      this._torqueWorld.add(this._tmpB.cross(this._tmpA.copy(this._wheelFwd).multiplyScalar(fx)));
      this._tmpB.copy(this._rVec).addScaledVector(this._up, effRoll - rUp);
      this._torqueWorld.add(this._tmpB.cross(this._tmpA.copy(this._wheelRight).multiplyScalar(fy)));

      const effI = !w.isFront && !shifting && this.gear !== 0 ? WHEEL_INERTIA + Math.min(4.5, Math.abs(totalRatio) * 0.25) : WHEEL_INERTIA;
      let newOmega = w.omega + ((wheelDriveT[i] - fx * WHEEL_RADIUS) / effI) * dt;
      if (activeHandbrakeDrift && !w.isFront) {
        // Keep ~72% road wheel speed (controlled ~28% slip) so exit RPM & mid-corner speed stay alive
        const targetHbOmega = (vLong / WHEEL_RADIUS) * 0.72;
        newOmega = lerp(newOmega, targetHbOmega, clamp(dt * 18, 0, 1));
      } else if (brakeT > 0) {
        const maxD = (brakeT / WHEEL_INERTIA) * dt;
        newOmega = Math.abs(newOmega) <= maxD ? 0 : newOmega - Math.sign(newOmega) * maxD;
      } else if (!isAI && !w.isFront && useTCS && vLong > 6.0) {
        // Golden slip wheel-speed limiter: up to 0.50 at low-mid speed to hold long drifts, tighter at high speed & on exit
        const maxSlipRatio = exitIntent ? 0.16 : (driftPowerBlend > 0.05 ? lerp(0.18, lerp(0.52, 0.28, hiSpeedT), driftPowerBlend) : 0.18);
        const maxOmega = (vLong / WHEEL_RADIUS) * (1 + maxSlipRatio);
        if (newOmega > maxOmega) {
          newOmega = Math.min(lerp(newOmega, maxOmega, clamp(dt * (exitIntent ? 54 : 38), 0, 1)), maxOmega * 1.02);
        }
      }
      w.omega = clamp(newOmega, -420, 420); w.spinAngle += w.omega * dt;
    }

    // Chassis rotational damping + crisp handbrake/trail-brake kick + pure yaw-torque speed-segmented drift envelope
    this._torqueLocal.copy(this._torqueWorld).applyQuaternion(this._tmpQuat.copy(this.quat).invert());
    const rollSin = this._right.y, pitchSin = this._fwd.y;
    const spinningOutward = Math.sign(this.angVel.y) === Math.sign(bodySlip);
    const angleCap = activeHandbrakeDrift ? angleCapHb : angleCapNormal;
    const sweetDamp = vAbs > 5.0 && absSlip > 0.12 && (!exitIntent || spinningOutward)
      ? clamp((absSlip - 0.12) / 0.36, 0, 1) * lerp(useSteerAssist ? 600 : 380, useSteerAssist ? 900 : 560, hiSpeedT) : 0;
    // High-speed yaw damping: later onset (0.05 -> 0.09 rad) and roughly half the gain so the nose can still rotate into the apex
    const hiSpeedYawDamp = !isAI && hiSpeedT > 0.1 && !activeHandbrakeDrift && absSlip > 0.14
      ? hiSpeedT * clamp((absSlip - 0.14) / 0.20, 0, 1) * (useSteerAssist ? 360 : 220) : 0;
    // Exit arrest ramps in with slip angle instead of a 1200 step the instant exitIntent flips on
    const exitArrestDamp = exitIntent && spinningOutward && vAbs > 5.0
      ? (useSteerAssist ? 650 : 380) * clamp(absSlip / 0.25, 0.25, 1) : 0;
    const overSlip = Math.max(0, absSlip - angleCap);
    const overDamp = vAbs > 5.0 && overSlip > 0 && spinningOutward
      ? clamp(overSlip / (activeHandbrakeDrift ? 0.18 : 0.28), 0, 1) * lerp(useSteerAssist ? 2400 : 1400, activeHandbrakeDrift ? (useSteerAssist ? 3800 : 2000) : (useSteerAssist ? 2500 : 1450), hiSpeedT) : 0;
    const yawDamp = 380 + sweetDamp + hiSpeedYawDamp + exitArrestDamp + overDamp;
    this._torqueLocal.x -= this.angVel.x * 200;
    this._torqueLocal.y -= this.angVel.y * yawDamp;

    if (!isAI && activeHandbrakeDrift && Math.abs(rawS) > 0.08 && absSlip < angleCapHb + 0.04) {
      // Crisp, effortless Horizon-style tail kick scaled for both low-speed hairpins and 200+ km/h sweepers
      const hbFade = 1 - clamp(absSlip / (angleCapHb + 0.05), 0, 1);
      const hbHiBoost = lerp(1.0, 1.02, hiSpeedT);
      this._torqueLocal.y += Math.sign(rawS) * clamp(vAbs / 24, 0.3, 1.0) * hbFade * 1020 * hbHiBoost;
    } else if (driftModeActive && steeringIntoDrift && throttleIn > 0.30 && vFwd > 10.0 && absSlip > 0.08 && absSlip < angleCap * 0.98) {
      // Self-limiting nose-tuck torque inside the drift sweet spot so throttle drifts hold angle and carve the apex even at high speed
      const tuckFade = (1 - clamp((absSlip - 0.16) / Math.max(0.10, angleCap * 0.98 - 0.16), 0, 1)) * (1 - 0.28 * hiSpeedT);
      this._torqueLocal.y += Math.sign(rawS) * throttleIn * clamp(vAbs / 24, 0.35, 1.0) * tuckFade * 960;
    } else if (!isAI && brakeIn > 0.18 && vFwd > 8.0 && Math.abs(this.steerAngle) > 0.03 && absSlip < 0.24) {
      const tbFade = 1 - clamp((absSlip - 0.08) / 0.16, 0, 1);
      // Only rotate while under-rotating vs. a grip-limited yaw target: sharp braked turn-in, no spin once the nose is in
      const kinYaw = Math.abs(vFwd * Math.tan(this.steerAngle)) / WHEELBASE;
      const gripYaw = (BASE_TIRE_MU * this.params.gripMult * GRAVITY * 1.05) / Math.max(vFwd, 8.0);
      const tgtYaw = Math.min(kinYaw, gripYaw);
      const curYaw = Math.sign(this.angVel.y) === Math.sign(this.steerAngle) ? Math.abs(this.angVel.y) : 0;
      const underRot = clamp((tgtYaw - curYaw) / Math.max(0.05, 0.35 * tgtYaw), 0, 1);
      const tbMag = brakeIn * clamp(Math.abs(this.steerAngle) / 0.25, 0, 1) * clamp(vFwd / 28, 0.25, 1.0) * tbFade * lerp(1.0, underRot, hiSpeedT) * (this.spec.trailRotate ?? 1.0);
      this._torqueLocal.y += Math.sign(this.steerAngle) * tbMag * lerp(620, 1050, hiSpeedT);
    }

    if (vAbs > 5.0 && vFwd > -1.0) {
      if (isAI) {
        if (absSlip > 0.20) this._torqueLocal.y -= Math.sign(bodySlip) * clamp((absSlip - 0.20) / 0.26, 0, 1) * 5200;
      } else if (brakeIn > 0.35 && !handbrake && throttleIn < 0.15 && absSlip > lerp(0.22, 0.10, brakeSpeedT)) {
        // Brake stability: at speed it engages from ~6 deg (was 12.6 deg) so heavy braking + steering can't swap ends
        const brkOn = lerp(0.22, 0.10, brakeSpeedT);
        this._torqueLocal.y -= Math.sign(bodySlip) * clamp((absSlip - brkOn) / 0.32, 0, 1) * (useSteerAssist ? 2100 : 1100);
      } else {
        // Pure yaw-torque exit straightening on active countersteer, lifted throttle, or high-speed stabilization
        if (exitIntent) {
          // Horizon-style progressive unwind: lower target yaw rate, softer PD and ±2600 cap (was ±5500 hard snap)
          const slipT = clamp((absSlip - 0.03) / 0.14, 0, 1);
          const exitRate = counterSteer
            ? lerp(0.75, 1.18, slipT) + hiSpeedT * 0.18
            : lerp(0.45, 0.78, slipT) + hiSpeedT * 0.20;
          const targetExitYaw = -bodySlip * exitRate;
          const yawErr = targetExitYaw - this.angVel.y;
          const pdGain = ((counterSteer ? 920 : 540) + hiSpeedT * 320) * (useSteerAssist ? 1.0 : 0.65);
          this._torqueLocal.y += clamp(yawErr * pdGain, -1900, 1900);
        } else if (driftSurf) {
          // Low-mid speed on-throttle neutral steer: free-gliding surf in 15-30 deg; gently arrest near-straight (<9 deg) residual yaw
          if (absSlip < 0.16) {
            const nearT = 1 - clamp((absSlip - 0.06) / 0.10, 0, 1);
            this._torqueLocal.y -= this.angVel.y * nearT * (useSteerAssist ? 2400 : 1400);
          }
        } else if (absSlip > 0.21) {
          // Stage 1: Horizon sweet spot (12-30 deg low-mid) — ultra-light torque on throttle lets player surf long corners
          const sweetT = clamp((absSlip - 0.21) / Math.max(0.12, angleCap - 0.21), 0, 1);
          const driverMod = driftModeActive && steeringIntoDrift && throttleIn > 0.25 ? lerp(0.0, 0.55, hiSpeedT) : 1.0;
          this._torqueLocal.y -= Math.sign(bodySlip) * sweetT * (useSteerAssist ? 900 : 520) * driverMod;
        }
        // Stage 2: Speed-tightened envelope cap (30 deg low-mid -> 11.5 deg @ 200 km/h) prevents high-speed crabbing & 180 spins
        if (overSlip > 0) {
          const deepSpinGuard = !activeHandbrakeDrift ? clamp((absSlip - 0.88) / 0.30, 0, 1) : 0; // gentle only past ~50 deg so normal drifts glide freely
          const overT = clamp(overSlip / (activeHandbrakeDrift ? 0.16 : 0.28), 0, 1);
          const capGain = activeHandbrakeDrift ? lerp(1.15, 2.15, hiSpeedT) : lerp(0.85, 1.28, hiSpeedT) + deepSpinGuard * 0.95;
          this._torqueLocal.y -= Math.sign(bodySlip) * (overT * 2200 + overT * overT * 3600) * capGain * (useSteerAssist ? 1.0 : 0.55);
        }
      }
    }
    this._torqueLocal.z += kerbImpulseRoll * 0.5 - this.angVel.z * 220;
    if (Math.abs(rollSin) > 0.22) this._torqueLocal.z -= Math.sign(rollSin) * (Math.abs(rollSin) - 0.22) * 48000;
    if (Math.abs(pitchSin) > 0.24) this._torqueLocal.x -= Math.sign(pitchSin) * (Math.abs(pitchSin) - 0.24) * 42000;

    // High-speed handbrake entry scrub: bleed excess kinetic energy smoothly when pulling (P) at corner entry
    if (!isAI && activeHandbrakeDrift && vAbs > 12.0) {
      const hbDecel = this.mass * GRAVITY * lerp(0.28, 0.58, hiSpeedT);
      this._force.x -= (this.vel.x / vAbs) * hbDecel;
      this._force.z -= (this.vel.z / vAbs) * hbDecel;
    }

    // Drift apex-carving centripetal boost: keeps velocity vector curving tightly around the corner even on 160-230 km/h sweepers
    if (driftModeActive && (steeringIntoDrift || (activeHandbrakeDrift && Math.abs(rawS) > 0.2)) && (throttleIn > 0.20 || activeHandbrakeDrift) && vAbs > 10.0 && absSlip > 0.08 && absSlip < angleCap + 0.38) {
      const carveT = clamp((absSlip - 0.06) / 0.10, 0, 1) * (1 - clamp((absSlip - (angleCap + 0.08)) / 0.30, 0, 1)) * (1 - 0.12 * hiSpeedT);
      const speedDirX = this.vel.x / vAbs, speedDirZ = this.vel.z / vAbs;
      const sgnTurn = Math.sign(rawS);
      const inX = speedDirZ * sgnTurn, inZ = -speedDirX * sgnTurn;
      const activeMult = activeHandbrakeDrift ? 0.78 : (0.42 * Math.max(0.6, throttleIn));
      const carveForce = this.mass * GRAVITY * activeMult * carveT * clamp(vAbs / 22, 0.45, 1.15);
      this._force.x += inX * carveForce;
      this._force.z += inZ * carveForce;
    }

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
      const lp = this._lastValidProj;
      lp.height = proj.height;
      if (proj.normal) lp.normal.copy(proj.normal);
      lp.surface = proj.surface;
      lp.mu = proj.mu;
      lp.lateral = proj.lateral;
      lp.index = proj.index;
      lp.s = proj.s;
      lp.wallOffset = proj.wallOffset;
      lp.sample = proj.sample;
      this.lastValidProj = lp; this.trackHint = proj.index;
      const right = proj.sample.right, tang = proj.sample.tangent;
      // Exact visual car body half-extents (nose 2.20m, side fender 0.96m) — eliminates phantom air bounce
      const halfExtent = Math.abs(this._fwd.x * right.x + this._fwd.z * right.z) * 2.20
                       + Math.abs(this._right.x * right.x + this._right.z * right.z) * 0.96;
      // Single-source barrier face inset:
      // - Bare guardrail inner face is at wallOffset -> inset 0.04m
      // - 2x enlarged tire stacks (outer radius 1.10m, center at wallOffset - 1.12m) have inner face at wallOffset - 2.22m
      //   -> inset 2.16m gives 6cm tactile rubber compression with ZERO early air bounce!
      const hasTireWall = Boolean(proj.sample.tireWallSide && Math.sign(proj.lateral) === proj.sample.tireWallSide);
      const barrierInset = hasTireWall ? 2.16 : 0.04;
      const absLat = Math.abs(proj.lateral), maxLat = proj.wallOffset - barrierInset - halfExtent;
      if (absLat > maxLat) {
        const sign = Math.sign(proj.lateral), pen = absLat - maxLat;
        this.pos.x -= right.x * sign * pen; this.pos.z -= right.z * sign * pen;
        const vn = (this.vel.x * right.x + this.vel.z * right.z) * sign;
        const vtRaw = this.vel.x * tang.x + this.vel.z * tang.z;
        if (vn > 0.25) {
          wallHitIntensity = clamp(vn / 17, 0.10, 1.0);
          const scrub = clamp(0.95 - vn * 0.015, 0.62, 0.95);
          const vt = vtRaw * scrub, newVn = -Math.min(vn * 0.22, 4.2);
          this.vel.x = right.x * sign * newVn + tang.x * vt;
          this.vel.z = right.z * sign * newVn + tang.z * vt;
          this.angVel.x *= 0.25; this.angVel.y *= 0.42; this.angVel.z *= 0.25;
        } else if (Math.abs(vtRaw) > 4.0) {
          const vt = vtRaw * Math.max(0.72, 1 - dt * 1.45), newVn = Math.min(vn, -0.12);
          this.vel.x = right.x * sign * newVn + tang.x * vt;
          this.vel.z = right.z * sign * newVn + tang.z * vt;
          this.angVel.y *= 0.85;
          wallHitIntensity = Math.max(wallHitIntensity, clamp((Math.abs(vtRaw) / 55) * 0.22, 0.05, 0.24));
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
const _collisionHits = [];
const _collisionHitPool = [];

export function resolveCarCollisions(cars) {
  const minDist = 2.2, minDistSq = 4.84;
  let hitCount = 0;
  _collisionHits.length = 0;
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      const ddx = a.pos.x - b.pos.x, ddz = a.pos.z - b.pos.z;
      if (ddx * ddx + ddz * ddz > 28) continue;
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
            let h = _collisionHitPool[hitCount];
            if (!h) {
              h = { i: 0, j: 0, intensity: 0, point: new THREE.Vector3() };
              _collisionHitPool[hitCount] = h;
            }
            h.i = i; h.j = j;
            h.intensity = clamp(-vn / 14, 0.05, 1.0);
            h.point.copy(_cA[ca]).lerp(_cB[cb], 0.5);
            _collisionHits[hitCount++] = h;
          }
        }
      }
    }
  }
  return _collisionHits;
}
