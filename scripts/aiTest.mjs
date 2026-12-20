import * as THREE from 'three';
import { TRACK_DEFS, getTrackDef } from '../src/world/trackDefs.js';
import { createTrackData } from '../src/world/trackMath.js';
import { CAR_SPECS, AI_DRIVERS, getCarSpec } from '../src/vehicle/carSpecs.js';
import { VehiclePhysics, resolveCarCollisions } from '../src/vehicle/vehiclePhysics.js';
import { buildRacingLine, AIDriver } from '../src/vehicle/ai.js';

const FIXED_DT = 1 / 240;
const FRAME_HZ = 60;
const SUBSTEPS_PER_FRAME = Math.round((1 / FRAME_HZ) / FIXED_DT); // 4
const ASSISTS = { abs: true, tcs: true, esc: true, autoShift: true, steerAssist: true };

const SCENARIOS = [
  { trackId: 'coastal_gp', isRain: false, durationSec: 45 },
  { trackId: 'alpine_ridge', isRain: false, durationSec: 45 },
  { trackId: 'neon_harbor', isRain: false, durationSec: 45 },
  { trackId: 'coastal_gp', isRain: true, durationSec: 30 },
];

function runScenario({ trackId, isRain, durationSec }) {
  const def = getTrackDef(trackId);
  const track = createTrackData(def);
  track.isRain = isRain;
  const racingLine = buildRacingLine(track);
  const wetFactor = isRain ? 1.0 : 0.0;

  const groundProvider = (x, z, hint, wet) => track.getGroundAt(x, z, hint, wet);

  const racers = [];
  const totalCars = 6;
  const playerSlotIdx = 5;
  let aiIdx = 0;

  for (let slot = 0; slot < totalCars; slot++) {
    const isPlayer = slot === playerSlotIdx;
    const aiMeta = isPlayer ? null : AI_DRIVERS[aiIdx++ % AI_DRIVERS.length];
    const spec = isPlayer ? getCarSpec('rosso_gt') : getCarSpec(aiMeta.carId);
    const name = isPlayer ? 'Auto(Rosso)' : `${aiMeta.name}(${spec.id})`;
    const skill = isPlayer ? 0.98 : aiMeta.skill;

    const phys = new VehiclePhysics(spec);
    const start = track.getStartGridSlot(slot);
    phys.reset(start.pos, start.tangent);
    phys.trackHint = start.index;

    const ai = new AIDriver(track, racingLine, phys, skill, name);
    racers.push({
      name,
      car: phys,
      ai,
      stats: {
        nanCount: 0,
        speedSum: 0,
        samples: 0,
        peakSpeedKmh: 0,
        maxAbsLat: 0,
        inTightBoundsCount: 0,
        wallHitFrames: 0,
        autoResets: 0,
        curStuckSec: 0,
        maxStuckSec: 0,
        maxOffTrackS: 0,
      },
    });
  }

  const allCars = racers.map((r) => r.car);
  const totalFrames = Math.round(durationSec * FRAME_HZ);
  const tStart = performance.now();

  for (let frame = 0; frame < totalFrames; frame++) {
    const simTime = frame / FRAME_HZ;

    for (let sub = 0; sub < SUBSTEPS_PER_FRAME; sub++) {
      for (let i = 0; i < racers.length; i++) {
        const r = racers[i];
        const input = r.ai.computeInput(FIXED_DT, allCars, 0);
        r.car.step(FIXED_DT, input, groundProvider, ASSISTS, wetFactor, () => {
          const p = track.project(r.car.pos, r.car.trackHint);
          const sp = p.sample.pos.clone();
          sp.y += 0.72;
          r.car.reset(sp, p.sample.tangent);
          r.car.trackHint = p.index;
          r.stats.autoResets++;
        });
      }
      resolveCarCollisions(allCars);
    }

    // Record frame-rate telemetry (60Hz)
    for (let i = 0; i < racers.length; i++) {
      const r = racers[i];
      const st = r.stats;
      const car = r.car;

      if (
        !Number.isFinite(car.pos.x) ||
        !Number.isFinite(car.pos.y) ||
        !Number.isFinite(car.pos.z) ||
        !Number.isFinite(car.vel.x) ||
        !Number.isFinite(car.vel.y) ||
        !Number.isFinite(car.vel.z)
      ) {
        st.nanCount++;
        continue;
      }

      const kmh = car.telemetry.speedAbs * 3.6;
      st.speedSum += kmh;
      st.samples++;
      if (kmh > st.peakSpeedKmh) st.peakSpeedKmh = kmh;

      const proj = car.lastValidProj || track.project(car.pos, car.trackHint);
      const absLat = Math.abs(proj.lateral);
      if (absLat > st.maxAbsLat) {
        st.maxAbsLat = absLat;
        st.maxOffTrackS = proj.s;
      }
      if (absLat <= track.halfWidth + 1.0) {
        st.inTightBoundsCount++;
      }
      if (car.telemetry.wallHit > 0) {
        st.wallHitFrames++;
      }

      if (simTime > 2.5 && kmh < 18) {
        st.curStuckSec += 1 / FRAME_HZ;
        if (st.curStuckSec > st.maxStuckSec) st.maxStuckSec = st.curStuckSec;
      } else {
        st.curStuckSec = 0;
      }
    }
  }

  const wallMs = performance.now() - tStart;
  const latLimit = track.halfWidth + 3.0;
  const label = `${trackId} (${isRain ? 'RAIN' : 'DRY'}, ${durationSec}s, halfW=${track.halfWidth.toFixed(1)}m)`;
  console.log(`\n=== ${label} | sim wall time ${wallMs.toFixed(0)} ms ===`);

  let scenarioPass = true;
  for (const r of racers) {
    const st = r.stats;
    const meanKmh = st.samples > 0 ? st.speedSum / st.samples : 0;
    const pctIn = st.samples > 0 ? (st.inTightBoundsCount / st.samples) * 100 : 0;

    const okNan = st.nanCount === 0;
    const okMean = meanKmh > 115;
    const okPeak = st.peakSpeedKmh > 200;
    const okLat = st.maxAbsLat <= latLimit;
    const okPct = pctIn >= 95.0;
    const okStuck = st.maxStuckSec < 2.0 && st.wallHitFrames === 0 && st.autoResets === 0;
    const carOk = okNan && okMean && okPeak && okLat && okPct && okStuck;
    if (!carOk) scenarioPass = false;

    const flags = [];
    if (!okNan) flags.push(`NaN=${st.nanCount}`);
    if (!okMean) flags.push(`mean<115`);
    if (!okPeak) flags.push(`peak<200`);
    if (!okLat) flags.push(`lat>${latLimit.toFixed(1)}@s=${st.maxOffTrackS.toFixed(0)}`);
    if (!okPct) flags.push(`inBounds<95%`);
    if (st.maxStuckSec >= 2.0) flags.push(`stuck=${st.maxStuckSec.toFixed(1)}s`);
    if (st.wallHitFrames > 0) flags.push(`wallHits=${st.wallHitFrames}`);
    if (st.autoResets > 0) flags.push(`resets=${st.autoResets}`);

    console.log(
      `  [${carOk ? 'PASS' : 'FAIL'}] ${r.name.padEnd(24)} | ` +
      `mean ${meanKmh.toFixed(1).padStart(5)} km/h | peak ${st.peakSpeedKmh.toFixed(1).padStart(5)} km/h | ` +
      `max|lat| ${st.maxAbsLat.toFixed(2).padStart(5)}m (lim ${latLimit.toFixed(1)}m) | ` +
      `inBounds ${pctIn.toFixed(1).padStart(5)}%` +
      (flags.length ? `  <-- ${flags.join(', ')}` : '')
    );
  }

  return scenarioPass;
}

let allPass = true;
for (const scenario of SCENARIOS) {
  if (!runScenario(scenario)) allPass = false;
}

console.log(`\nOverall AI Simulation Result: ${allPass ? 'ALL PASS' : 'FAILED'}`);
process.exit(allPass ? 0 : 1);
