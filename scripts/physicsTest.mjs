import { CAR_SPECS } from '../src/vehicle/carSpecs.js';
import { VehiclePhysics } from '../src/vehicle/vehiclePhysics.js';
import * as THREE from 'three';

const DT = 1 / 240;
const flatGround = () => ({
  height: 0,
  normal: new THREE.Vector3(0, 1, 0),
  surface: 'asphalt',
  mu: 1.0,
});

const assists = { abs: true, tcs: true, esc: true, autoShift: true, steerAssist: true };

function makeCar(id) {
  const spec = CAR_SPECS.find((c) => c.id === id);
  const car = new VehiclePhysics(spec);
  car.reset(new THREE.Vector3(0, 0.808, 0), new THREE.Vector3(0, 0, -1));
  return car;
}

function settle(car, secs = 1.0) {
  const steps = Math.round(secs / DT);
  for (let i = 0; i < steps; i++) {
    car.step(DT, { throttle: 0, brake: 0, steer: 0 }, flatGround, assists);
  }
}

let allPass = true;
function report(name, ok, detail) {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`);
  if (!ok) allPass = false;
}

// 1. Static drift test (10s)
{
  const car = makeCar('rosso_gt');
  settle(car, 1.0);
  const p0 = car.pos.clone();
  let nanFound = false;
  for (let i = 0; i < Math.round(10 / DT); i++) {
    car.step(DT, { throttle: 0, brake: 0, steer: 0 }, flatGround, assists);
    if (!Number.isFinite(car.pos.x) || !Number.isFinite(car.vel.z)) nanFound = true;
  }
  const drift = p0.distanceTo(car.pos);
  report('Static drift 10s < 1cm', drift < 0.01 && !nanFound, `${(drift * 100).toFixed(3)} cm`);
}

// 2. Acceleration 0-100 km/h & Top speed
{
  const car = makeCar('rosso_gt');
  settle(car, 0.5);
  let t0to100 = null;
  let maxSpeedKmh = 0;
  let nanFound = false;
  for (let i = 0; i < Math.round(45 / DT); i++) {
    const t = i * DT;
    car.step(DT, { throttle: 1, brake: 0, steer: 0 }, flatGround, assists);
    if (!Number.isFinite(car.pos.x) || !Number.isFinite(car.telemetry.speed)) nanFound = true;
    const kmh = car.telemetry.speedAbs * 3.6;
    if (t0to100 === null && kmh >= 100) t0to100 = t;
    if (kmh > maxSpeedKmh) maxSpeedKmh = kmh;
  }
  report('0-100 km/h in 3.0-4.0s', t0to100 !== null && t0to100 >= 3.0 && t0to100 <= 4.0, `${t0to100?.toFixed(2)} s`);
  report('Top speed 300-340 km/h', maxSpeedKmh >= 300 && maxSpeedKmh <= 340, `${maxSpeedKmh.toFixed(1)} km/h (gear ${car.gear}, rpm ${car.rpm.toFixed(0)})`);
  report('No NaN during full accel', !nanFound, nanFound ? 'NaN!' : 'clean');
}

// 3. Braking 100-0 km/h
{
  const car = makeCar('rosso_gt');
  settle(car, 0.5);
  while (car.telemetry.speedAbs * 3.6 < 100) {
    car.step(DT, { throttle: 1, brake: 0, steer: 0 }, flatGround, assists);
  }
  const pStart = car.pos.clone();
  for (let i = 0; i < Math.round(8 / DT); i++) {
    car.step(DT, { throttle: 0, brake: 1, steer: 0 }, flatGround, assists);
    if (car.telemetry.speedAbs < 0.2) break;
  }
  const dist = pStart.distanceTo(car.pos);
  report('100-0 km/h braking 32-42m', dist >= 32 && dist <= 42, `${dist.toFixed(2)} m`);
}

// 4. Steady-state skidpad (radius 60m)
function measureSkidpad(carId) {
  const car = makeCar(carId);
  settle(car, 0.5);
  const R = 60;
  let bestSteadyG = 0;
  let bestSpeedKmh = 0;
  // Test several steady target speeds to find max sustainable steady-state lateral g on R=60m
  for (let targetSpeed = 20; targetSpeed <= 38; targetSpeed += 2) {
    car.reset(new THREE.Vector3(0, 0.808, 0), new THREE.Vector3(0, 0, -1));
    settle(car, 0.2);
    let gSum = 0;
    let gCnt = 0;
    let avgRadiusErr = 0;
    for (let i = 0; i < Math.round(12 / DT); i++) {
      const t = i * DT;
      const v = car.telemetry.speedAbs;
      const thr = v < targetSpeed ? Math.min(1, (targetSpeed - v) * 0.4 + 0.15) : 0.08;
      const desiredYaw = v / R;
      const steer = Math.max(-1, Math.min(1, 0.55 + (desiredYaw - car.angVel.y) * 2.2));
      car.step(DT, { throttle: thr, brake: 0, steer, isKeyboardSteer: false }, flatGround, assists);
      if (t > 6.5) {
        const yaw = Math.abs(car.angVel.y);
        if (yaw > 0.1) {
          const effR = v / yaw;
          avgRadiusErr += Math.abs(effR - R);
          const centG = (v * yaw) / 9.81;
          gSum += centG;
          gCnt++;
        }
      }
    }
    if (gCnt > 0) {
      const avgG = gSum / gCnt;
      const meanErr = avgRadiusErr / gCnt;
      // Only accept steady-state laps that actually held ~60m radius
      if (meanErr < 10 && avgG > bestSteadyG) {
        bestSteadyG = avgG;
        bestSpeedKmh = targetSpeed * 3.6;
      }
    }
  }
  return { maxG: bestSteadyG, finalSpeedKmh: bestSpeedKmh };
}

const skidRosso = measureSkidpad('rosso_gt');
const skidGT3 = measureSkidpad('nero_gt3');
report(
  'Rosso GT R=60m skidpad 0.95-1.35g',
  skidRosso.maxG >= 0.95 && skidRosso.maxG <= 1.35,
  `steady ${skidRosso.maxG.toFixed(3)}g @ ${skidRosso.finalSpeedKmh.toFixed(1)} km/h`
);
report(
  'Nero GT3 lateral g > Rosso GT',
  skidGT3.maxG > skidRosso.maxG,
  `GT3 ${skidGT3.maxG.toFixed(3)}g vs Rosso ${skidRosso.maxG.toFixed(3)}g`
);

// 5. Rollover Torture Test (slalom + curb + wall glance + rough grass re-entry)
function runRolloverTorture(carId) {
  const car = makeCar(carId);
  settle(car, 0.3);
  car.vel.set(0, 0, -52); // ~187 km/h
  car.gear = 4;
  let minUpY = 1.0, maxRollDeg = 0, nanFound = false;
  const upVec = new THREE.Vector3();
  const rightVec = new THREE.Vector3();

  // Phase A: Violent 180 km/h alternating full-lock slalom (5s)
  for (let i = 0; i < Math.round(5.0 / DT); i++) {
    const t = i * DT;
    const steer = Math.floor(t / 0.6) % 2 === 0 ? 1 : -1;
    car.step(DT, { throttle: 0.75, brake: 0, steer, isKeyboardSteer: false }, flatGround, assists);
    if (!Number.isFinite(car.pos.x) || !Number.isFinite(car.quat.w)) nanFound = true;
    upVec.set(0, 1, 0).applyQuaternion(car.quat);
    rightVec.set(1, 0, 0).applyQuaternion(car.quat);
    minUpY = Math.min(minUpY, upVec.y);
    maxRollDeg = Math.max(maxRollDeg, Math.abs(Math.asin(Math.max(-1, Math.min(1, rightVec.y)))) * 180 / Math.PI);
  }

  // Phase B: Raised curb step (+0.055m) at 190 km/h while hard cornering (1.5s)
  const curbGround = (x) => ({
    height: Math.sin(x * 0.9) > 0.3 ? 0.055 : 0,
    normal: new THREE.Vector3(0, 1, 0),
    surface: Math.sin(x * 0.9) > 0.3 ? 'curb' : 'asphalt',
    mu: 0.95,
  });
  car.reset(new THREE.Vector3(0, 0.808, 0), new THREE.Vector3(0, 0, -1));
  car.vel.set(0, 0, -53); car.gear = 4;
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    car.step(DT, { throttle: 0.8, brake: 0, steer: 1, isKeyboardSteer: false }, curbGround, assists);
    if (!Number.isFinite(car.pos.x)) nanFound = true;
    upVec.set(0, 1, 0).applyQuaternion(car.quat);
    minUpY = Math.min(minUpY, upVec.y);
  }

  // Phase C: Glancing guardrail hit at 175 km/h (1.0s)
  const wallGround = (x) => ({
    height: 0,
    normal: new THREE.Vector3(0, 1, 0),
    surface: 'runoff',
    mu: 0.85,
    lateral: x,
    wallOffset: 5.5,
    index: 0,
    sample: { right: new THREE.Vector3(1, 0, 0), tangent: new THREE.Vector3(0, 0, -1) },
  });
  car.reset(new THREE.Vector3(4.0, 0.808, 0), new THREE.Vector3(0, 0, -1));
  car.vel.set(16, 0, -46); car.gear = 4;
  for (let i = 0; i < Math.round(1.0 / DT); i++) {
    car.step(DT, { throttle: 0.6, brake: 0, steer: -0.8, isKeyboardSteer: false }, wallGround, assists);
    if (!Number.isFinite(car.pos.x)) nanFound = true;
    upVec.set(0, 1, 0).applyQuaternion(car.quat);
    minUpY = Math.min(minUpY, upVec.y);
  }

  // Phase D: Rough grass-to-asphalt re-entry at 150 km/h (2.0s)
  const reentryGround = (x) => ({
    height: 0,
    normal: new THREE.Vector3(0, 1, 0),
    surface: x < -2 ? 'grass' : 'asphalt',
    mu: x < -2 ? 0.55 : 1.0,
  });
  car.reset(new THREE.Vector3(-6, 0.808, 0), new THREE.Vector3(0, 0, -1));
  car.vel.set(8, 0, -41); car.gear = 3;
  for (let i = 0; i < Math.round(2.0 / DT); i++) {
    car.step(DT, { throttle: 0.7, brake: 0, steer: -0.65, isKeyboardSteer: false }, reentryGround, assists);
    if (!Number.isFinite(car.pos.x)) nanFound = true;
    upVec.set(0, 1, 0).applyQuaternion(car.quat);
    minUpY = Math.min(minUpY, upVec.y);
  }

  return { minUpY, maxRollDeg, nanFound };
}

for (const id of ['rosso_gt', 'nero_gt3']) {
  const res = runRolloverTorture(id);
  report(
    `${id} rollover torture (minUpY > 0.90, roll 1.5-12 deg)`,
    !res.nanFound && res.minUpY > 0.90 && res.maxRollDeg >= 1.5 && res.maxRollDeg <= 12.0,
    `minUpY=${res.minUpY.toFixed(4)}, maxRoll=${res.maxRollDeg.toFixed(2)}°${res.nanFound ? ' NaN!' : ''}`
  );
}

// 6. Non-Linear Steering & Throttle Curve Test
{
  // Analog steering precision: 0.5 input < 0.45 * 1.0 input
  const cHalf = makeCar('rosso_gt'), cFull = makeCar('rosso_gt');
  for (let i = 0; i < Math.round(0.4 / DT); i++) {
    cHalf.step(DT, { throttle: 0, brake: 0, steer: 0.5, isKeyboardSteer: false }, flatGround, assists);
    cFull.step(DT, { throttle: 0, brake: 0, steer: 1.0, isKeyboardSteer: false }, flatGround, assists);
  }
  const steerRatio = Math.abs(cHalf.steerNormalized) / Math.abs(cFull.steerNormalized);

  // Digital keyboard progressive turn-in: 0.06s tap < 0.35 * 0.35s hold
  const cTap = makeCar('rosso_gt'), cHold = makeCar('rosso_gt');
  for (let i = 0; i < Math.round(0.06 / DT); i++) cTap.step(DT, { throttle: 0, brake: 0, steer: 1, isKeyboardSteer: true }, flatGround, assists);
  for (let i = 0; i < Math.round(0.35 / DT); i++) cHold.step(DT, { throttle: 0, brake: 0, steer: 1, isKeyboardSteer: true }, flatGround, assists);
  const tapRatio = Math.abs(cTap.steerNormalized) / Math.abs(cHold.steerNormalized);

  // Non-linear progressive throttle (isolated from TCS launch limiting)
  const noTcs = { ...assists, tcs: false };
  const tTap = makeCar('rosso_gt'), tHalf = makeCar('rosso_gt'), tFull = makeCar('rosso_gt');
  for (let i = 0; i < Math.round(0.06 / DT); i++) tTap.step(DT, { throttle: 1, brake: 0, steer: 0 }, flatGround, noTcs);
  for (let i = 0; i < Math.round(0.5 / DT); i++) {
    tHalf.step(DT, { throttle: 0.5, brake: 0, steer: 0, isAnalogThrottle: true }, flatGround, noTcs);
    tFull.step(DT, { throttle: 1.0, brake: 0, steer: 0, isAnalogThrottle: true }, flatGround, noTcs);
  }
  const thrRatio = tHalf.telemetry.throttle / tFull.telemetry.throttle;

  report(
    'Non-linear analog steer (0.5 < 0.45*1.0)',
    steerRatio < 0.45,
    `half=${cHalf.steerNormalized.toFixed(3)}, full=${cFull.steerNormalized.toFixed(3)}, ratio=${steerRatio.toFixed(3)}`
  );
  report(
    'Non-linear digital steer tap (0.06s < 0.35*0.35s)',
    tapRatio < 0.35,
    `tap=${cTap.steerNormalized.toFixed(3)}, hold=${cHold.steerNormalized.toFixed(3)}, ratio=${tapRatio.toFixed(3)}`
  );
  report(
    'Non-linear throttle (0.06s<0.55, 0.5<0.45*1.0)',
    tTap.telemetry.throttle < 0.55 && thrRatio < 0.45 && tFull.telemetry.throttle > 0.98,
    `tap0.06=${tTap.telemetry.throttle.toFixed(3)}, half=${tHalf.telemetry.throttle.toFixed(3)}, full=${tFull.telemetry.throttle.toFixed(3)}, ratio=${thrRatio.toFixed(3)}`
  );
}

process.exit(allPass ? 0 : 1);
