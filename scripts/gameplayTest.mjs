import * as THREE from 'three';
import { CAR_SPECS } from '../src/vehicle/carSpecs.js';
import { VehiclePhysics } from '../src/vehicle/vehiclePhysics.js';
import { TRACK_DEFS } from '../src/world/trackDefs.js';
import { createTrackData } from '../src/world/trackMath.js';
import { RaceManager } from '../src/game/raceManager.js';

const DT = 1 / 120;
const flatGround = () => ({
  height: 0,
  normal: new THREE.Vector3(0, 1, 0),
  surface: 'asphalt',
  mu: 1.0,
});
const assists = { abs: true, tcs: true, esc: true, autoShift: true, steerAssist: true };

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`);
  if (ok) passed++;
  else failed++;
}

function makeCar(id = 'rosso_gt') {
  const spec = CAR_SPECS.find((c) => c.id === id);
  const car = new VehiclePhysics(spec);
  car.reset(new THREE.Vector3(0, 0.808, 0), new THREE.Vector3(0, 0, -1));
  for (let i = 0; i < 60; i++) car.step(DT, { throttle: 0, brake: 0, steer: 0 }, flatGround, assists);
  return car;
}

// 1. ERS / Nitro Boost: accel, top speed, drain, braking regen, passive recharge
{
  const base = makeCar('rosso_gt');
  const nitro = makeCar('rosso_gt');
  const ersStart = nitro.ers;
  let boostingSeen = false;
  let backfireSeen = false;
  let nanFound = false;

  // 2.0s sprint from 100 km/h: compare normal vs boost
  while (base.telemetry.speedAbs * 3.6 < 100) {
    base.step(DT, { throttle: 1, brake: 0, steer: 0 }, flatGround, assists);
    nitro.step(DT, { throttle: 1, brake: 0, steer: 0 }, flatGround, assists);
  }
  nitro.ers = 1.0;
  const ersBeforeBoost = nitro.ers;
  for (let i = 0; i < Math.round(2.0 / DT); i++) {
    base.step(DT, { throttle: 1, brake: 0, steer: 0, boost: false }, flatGround, assists);
    nitro.step(DT, { throttle: 1, brake: 0, steer: 0, boost: true }, flatGround, assists);
    if (nitro.telemetry.boosting) boostingSeen = true;
    if (nitro.telemetry.backfire > 0.5) backfireSeen = true;
    if (!Number.isFinite(nitro.telemetry.speedAbs) || !Number.isFinite(nitro.ers)) nanFound = true;
  }
  const vBaseSprint = base.telemetry.speedAbs * 3.6;
  const vNitroSprint = nitro.telemetry.speedAbs * 3.6;
  const drained = ersBeforeBoost - nitro.ers;

  // Top speed headroom with sustained ERS
  const topBase = makeCar('rosso_gt');
  const topNitro = makeCar('rosso_gt');
  for (let i = 0; i < Math.round(32 / DT); i++) {
    topBase.step(DT, { throttle: 1, brake: 0, steer: 0, boost: false }, flatGround, assists);
    topNitro.ers = 0.85;
    topNitro.step(DT, { throttle: 1, brake: 0, steer: 0, boost: true }, flatGround, assists);
  }
  const topBaseKmh = topBase.telemetry.speedAbs * 3.6;
  const topNitroKmh = topNitro.telemetry.speedAbs * 3.6;

  // Braking regen + brakeHeat
  const ersBeforeBrake = nitro.ers;
  let maxBrakeHeat = 0;
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    nitro.step(DT, { throttle: 0, brake: 1, steer: 0, boost: false }, flatGround, assists);
    if (nitro.telemetry.brakeHeat > maxBrakeHeat) maxBrakeHeat = nitro.telemetry.brakeHeat;
  }
  const brakeRegen = nitro.ers - ersBeforeBrake;

  check(
    'ERS / Nitro boost accel & drain',
    !nanFound && ersStart >= 0.55 && boostingSeen && backfireSeen && vNitroSprint > vBaseSprint + 6 && drained > 0.45 && drained < 0.60,
    `initERS=${ersStart.toFixed(2)}, 2s sprint ${vNitroSprint.toFixed(1)} vs ${vBaseSprint.toFixed(1)} km/h (+${(vNitroSprint - vBaseSprint).toFixed(1)}), drained=${drained.toFixed(3)}, backfire=${backfireSeen}`
  );
  check(
    'ERS / Nitro top speed headroom & braking regen',
    topNitroKmh > topBaseKmh + 15 && brakeRegen > 0.05 && maxBrakeHeat > 0.25,
    `top ${topNitroKmh.toFixed(1)} vs ${topBaseKmh.toFixed(1)} km/h (+${(topNitroKmh - topBaseKmh).toFixed(1)}), brakeRegen=+${brakeRegen.toFixed(3)}, maxBrakeHeat=${maxBrakeHeat.toFixed(2)}`
  );
}

// 2. Slipstream aero drag reduction & ERS recharge
{
  const solo = makeCar('rosso_gt');
  const draft = makeCar('rosso_gt');
  solo.ers = 0.2;
  draft.ers = 0.2;
  for (let i = 0; i < Math.round(28 / DT); i++) {
    solo.step(DT, { throttle: 1, brake: 0, steer: 0, slipstreamFactor: 0 }, flatGround, assists);
    draft.step(DT, { throttle: 1, brake: 0, steer: 0, slipstreamFactor: 1.0 }, flatGround, assists);
  }
  const soloKmh = solo.telemetry.speedAbs * 3.6;
  const draftKmh = draft.telemetry.speedAbs * 3.6;
  const ersDelta = draft.ers - solo.ers;
  check(
    'Slipstream drag reduction & ERS charge',
    draftKmh > soloKmh + 12 && draft.ers > solo.ers + 0.1 && draft.telemetry.slipstream === 1.0,
    `draft ${draftKmh.toFixed(1)} vs solo ${soloKmh.toFixed(1)} km/h (+${(draftKmh - soloKmh).toFixed(1)}), ERS ${draft.ers.toFixed(3)} vs ${solo.ers.toFixed(3)} (+${ersDelta.toFixed(3)})`
  );
}

// 3. track.getUpcomingCorner() on all 3 tracks
{
  let allTracksOk = true;
  const details = [];
  for (const def of TRACK_DEFS) {
    const track = createTrackData(def);
    let hits = 0;
    let sharpHits = 0;
    let validShape = true;
    const step = 15;
    for (let s = 0; s < track.totalLength; s += step) {
      const c = track.getUpcomingCorner(s, 45);
      if (c) {
        hits++;
        if (c.severity >= 2) sharpHits++;
        if (
          (c.dir !== -1 && c.dir !== 1) ||
          ![1, 2, 3].includes(c.severity) ||
          typeof c.label !== 'string' ||
          !c.label.length ||
          !Number.isFinite(c.dist) ||
          c.dist < 30 ||
          c.dist > 190 ||
          ![2, 3, 4].includes(c.gear)
        ) {
          validShape = false;
        }
      }
    }
    if (!validShape || hits < 20 || sharpHits < 5) allTracksOk = false;
    details.push(`${def.id}(hits=${hits},sharp=${sharpHits})`);
  }
  check('track.getUpcomingCorner() on all 3 tracks', allTracksOk, details.join(', '));
}

// 4. Elimination mode: eliminates last-place car on timer expiry and finishes cleanly
{
  const track = createTrackData(TRACK_DEFS[0]);
  const rm = new RaceManager(track, 'elimination', 3);
  const racers = [];
  for (let i = 0; i < 4; i++) {
    const car = makeCar('rosso_gt');
    const slot = track.getStartGridSlot(i);
    car.reset(slot.pos, slot.tangent);
    car.trackHint = slot.index;
    racers.push({ name: i === 0 ? '玩家' : `AI-${i}`, car, visual: null, isPlayer: i === 0, color: '#fff' });
  }
  rm.initRacers(racers, 'rosso_gt');
  rm.phase = 'racing';

  // Place racers at distinct progress values so player leads and AI-3, AI-2, AI-1 are eliminated in order
  const offsets = [260, 200, 140, 80];
  let elimCount = 0;
  let elimCalloutSeen = false;
  for (let step = 0; step < 60 * 95 && rm.phase === 'racing'; step++) {
    const dt = 1 / 60;
    for (let i = 0; i < racers.length; i++) {
      const s = (offsets[i] + step * dt * (45 - i * 3)) % track.totalLength;
      const smp = track.getSampleAtS(s);
      racers[i].car.pos.copy(smp.pos);
      racers[i].car.lastValidProj = { s, lateral: 0, sample: smp };
      racers[i].car.telemetry.speedAbs = 40;
    }
    const prevElims = rm.racers.filter((r) => r.eliminated).length;
    rm.update(dt, 0.7, null, null);
    const curElims = rm.racers.filter((r) => r.eliminated).length;
    if (curElims > prevElims) {
      elimCount = curElims;
      if (rm.callout?.text?.includes('淘汰：')) elimCalloutSeen = true;
    }
  }
  const winner = rm.results[0];
  const elimOk =
    rm.phase === 'finished' &&
    elimCount === 3 &&
    elimCalloutSeen &&
    rm.results.length === 4 &&
    winner?.isPlayer === true &&
    winner?.place === 1 &&
    ['S', 'A', 'B', 'C'].includes(winner?.rank);
  check(
    'Elimination mode timer & clean completion',
    elimOk,
    `phase=${rm.phase}, eliminated=${elimCount}/3, winner=${winner?.name}(P${winner?.place}, rank=${winner?.rank}), callout=${elimCalloutSeen}`
  );
}

// 5. Driving score + perfect start + callouts + zero NaN
{
  const track = createTrackData(TRACK_DEFS[0]);
  const rm = new RaceManager(track, 'gp', 3);
  const pCar = makeCar('rosso_gt');
  const aiCar = makeCar('rosso_gt');
  const s0 = track.getStartGridSlot(0);
  const s1 = track.getStartGridSlot(1);
  pCar.reset(s0.pos, s0.tangent);
  aiCar.reset(s1.pos, s1.tangent);
  rm.initRacers(
    [
      { name: 'AI-1', car: aiCar, visual: null, isPlayer: false, color: '#888' },
      { name: '玩家', car: pCar, visual: null, isPlayer: true, color: '#f00' },
    ],
    'rosso_gt'
  );

  const calloutsSeen = new Set();
  const mockAudio = { playCountdownBeep() {}, playCallout() {}, playLapComplete() {} };

  // Countdown with sweet-spot throttle 0.60 → Perfect Start!
  pCar.ers = 0.6;
  const ersBeforeLaunch = pCar.ers;
  let perfectStartErsGain = 0;
  for (let i = 0; i < 60 * 8 && rm.phase === 'countdown'; i++) {
    rm.update(1 / 60, 0.6, null, mockAudio);
    if (rm.phase === 'racing') {
      perfectStartErsGain = pCar.ers - ersBeforeLaunch;
      if (rm.callout) calloutsSeen.add(rm.callout.text);
    }
  }

  // Trigger drift, slipstream, apex, and overtake callouts
  let sharpS = 0;
  for (let s = 0; s < track.totalLength; s += 5) {
    const smp = track.getSampleAtS(s);
    if (Math.abs(smp.curvature) > 1 / 110) {
      sharpS = s;
      break;
    }
  }
  const sharpSmp = track.getSampleAtS(sharpS);
  const apexLat = sharpSmp.curvature > 0 ? -track.halfWidth * 0.6 : track.halfWidth * 0.6;

  let nanFound = false;
  for (let i = 0; i < 60 * 5; i++) {
    const dt = 1 / 60;
    const t = i * dt;
    // Start behind AI, then overtake after t=3.0s
    const aiS = (200 + t * 35) % track.totalLength;
    const pS = t < 3.0 ? (185 + t * 35) % track.totalLength : (215 + t * 40) % track.totalLength;
    const pSmp = t > 1.5 && t < 2.2 ? sharpSmp : track.getSampleAtS(pS);
    const aiSmp = track.getSampleAtS(aiS);
    pCar.lastValidProj = { s: pSmp.s, lateral: t > 1.5 && t < 2.2 ? apexLat : 0, sample: pSmp };
    aiCar.lastValidProj = { s: aiSmp.s, lateral: 0, sample: aiSmp };
    pCar.telemetry.speedAbs = 35;
    pCar.telemetry.isDrifting = t < 1.2;
    pCar.telemetry.slipstream = t >= 1.2 && t < 2.5 ? 0.85 : 0;
    rm.update(dt, 0.8, null, mockAudio);
    if (rm.callout) calloutsSeen.add(rm.callout.text);
    if (!Number.isFinite(rm.score) || !Number.isFinite(rm.combo)) nanFound = true;
  }

  const sawPerfect = [...calloutsSeen].some((t) => t.includes('完美起步'));
  const sawDrift = [...calloutsSeen].some((t) => t.includes('极速漂移'));
  const sawSlip = [...calloutsSeen].some((t) => t.includes('尾流加速'));
  const sawApex = [...calloutsSeen].some((t) => t.includes('完美弯心'));
  const sawOvertake = [...calloutsSeen].some((t) => t.includes('漂亮超车'));
  const scoreOk = !nanFound && sawPerfect && perfectStartErsGain > 0.2 && sawDrift && sawSlip && sawApex && sawOvertake && rm.score > 500;
  check(
    'Driving score + perfect start + callouts (0 NaN)',
    scoreOk,
    `score=${Math.round(rm.score)}, ersBonus=+${perfectStartErsGain.toFixed(2)}, callouts=[${[...calloutsSeen].join(' | ')}]`
  );
}

console.log(`\nGameplay Test Summary: ${passed}/${passed + failed} PASS`);
process.exit(failed === 0 ? 0 : 1);
