const BEST_LAP_PREFIX = 'apex_bestlap_v1_', GHOST_PREFIX = 'apex_ghost_v1_';

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--.---';
  const m = Math.floor(sec / 60), rem = sec % 60, s = Math.floor(rem), ms = Math.floor((rem - s) * 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function compareRacers(a, b) {
  if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
  if (a.eliminated) return (b.finishTime || 0) - (a.finishTime || 0);
  if (a.finished && b.finished) return a.finishTime - b.finishTime;
  return a.finished ? -1 : b.finished ? 1 : b.progress - a.progress;
}

export class RaceManager {
  constructor(track, mode = 'gp', totalLaps = 3) {
    this.track = track; this.mode = mode;
    this.totalLaps = mode === 'free' ? 999 : mode === 'elimination' ? 99 : totalLaps;
    this.racers = []; this._sorted = []; this._playerRacer = null;
    this._ghostOut = { pos: [0, 0, 0], quat: [0, 0, 0, 1] };
    this.bestGhostFrames = null; this.savedBestLap = null;
    this.playerCarId = 'rosso_gt'; this.recordRate = 1 / 30;
    this._resetState();
  }

  get countdownLights() { return this.litLights; }
  get wrongWay() { return this.showWrongWay; }

  _resetState() {
    this.phase = this.mode === 'free' ? 'racing' : 'countdown';
    this.countdownTimer = 0; this.goDelay = 0.65 + Math.random() * 0.55;
    this.litLights = 0; this.goFlashTimer = 0; this.falseStart = false;
    this._earlyThrottleTime = 0; this._launchHoldTime = 0;
    this._lastLightLit = -1; this._lastLightGreen = false;
    this.raceTime = 0; this.elimTimer = 30.0;
    this.score = 0; this.combo = 1; this.comboTimer = 0; this.callout = null;
    this.results = []; this.wrongWayTimer = 0; this.showWrongWay = false; this.bestLapBannerTimer = 0;
    this.recordAccum = 0; this.currentLapGhost = []; this.replayFrames = [];
    this.replayPlaying = false; this.replayTime = 0; this.newRecord = false;
    this._driftTime = 0; this._driftCd = 0; this._slipTime = 0; this._slipCd = 0; this._apexCd = 0; this._prevPlace = null;
  }

  initRacers(entries, playerCarId) {
    this.playerCarId = playerCarId;
    this.racers = entries.map((e, i) => ({
      index: i, name: e.name, car: e.car, visual: e.visual, isPlayer: !!e.isPlayer, color: e.color, ai: e.ai || null,
      lap: 1, sector: 0, nextSector: 1, lastS: this.track.totalLength - 20, progress: 0,
      lapStartTime: 0, currentLapTime: 0, bestLap: Infinity, lastLapTime: null,
      sectorTimes: [null, null, null], sectorStart: 0,
      finished: false, finishTime: null, eliminated: false, place: i + 1, deltaBest: 0,
    }));
    this._sorted = this.racers.slice();
    this._playerRacer = this.racers.find((r) => r.isPlayer) || this.racers[0] || null;
    this._loadBest(); this._resetState();
  }

  _syncStartLights(scenery, lit, isGreen) {
    if (!scenery?.setStartLights) return;
    if (this._lastLightLit === lit && this._lastLightGreen === isGreen) return;
    this._lastLightLit = lit;
    this._lastLightGreen = isGreen;
    scenery.setStartLights(lit, isGreen);
  }

  _storageKey(p) { return `${p}${this.track.def.id}_${this.playerCarId}`; }

  _loadBest() {
    try {
      const val = parseFloat(localStorage.getItem(this._storageKey(BEST_LAP_PREFIX)));
      if (Number.isFinite(val) && val > 5) this.savedBestLap = val;
      const g = JSON.parse(localStorage.getItem(this._storageKey(GHOST_PREFIX)) || 'null');
      if (Array.isArray(g) && g.length > 30) this.bestGhostFrames = g;
    } catch { /* ignore */ }
  }

  _saveBest(time, ghost) {
    try {
      localStorage.setItem(this._storageKey(BEST_LAP_PREFIX), String(time));
      if (ghost && ghost.length > 30 && ghost.length < 4800) localStorage.setItem(this._storageKey(GHOST_PREFIX), JSON.stringify(ghost));
    } catch { /* ignore */ }
  }

  _triggerCallout(text, accent, timer, audio, kind) {
    this.callout = { text, accent, timer };
    audio?.playCallout?.(kind || accent);
  }

  _awardBonus(pts, label, accent, audio, bump = true) {
    if (pts > 0) this.score += Math.round(pts * this.combo);
    if (bump) { this.combo = Math.min(5, this.combo + 1); this.comboTimer = 8.0; }
    this._triggerCallout(label, accent, 2.0, audio, accent);
  }

  update(dt, playerThrottle, scenery, audio) {
    if (this.bestLapBannerTimer > 0) this.bestLapBannerTimer -= dt;
    if (this.goFlashTimer > 0) this.goFlashTimer -= dt;
    if (this.callout && (this.callout.timer -= dt) <= 0) this.callout = null;
    if (this.comboTimer > 0 && (this.comboTimer -= dt) <= 0) this.combo = 1;

    if (this.phase === 'countdown') {
      this.countdownTimer += dt;
      const preDelay = 0.45, stepSec = 0.78, allLitAt = preDelay + 4 * stepSec;
      const newLit = this.countdownTimer < preDelay
        ? 0
        : Math.min(5, Math.floor((this.countdownTimer - preDelay) / stepSec) + 1);
      if (newLit > this.litLights) { this.litLights = newLit; audio?.playCountdownBeep?.(false); }
      if (playerThrottle > 0.95 && this.litLights >= 1 && this.litLights <= 3) {
        this._earlyThrottleTime += dt;
        if (this._earlyThrottleTime >= 0.45) this.falseStart = true;
      } else if (playerThrottle <= 0.1) {
        this._earlyThrottleTime = 0;
        if (this.litLights < 5) this.falseStart = false;
      }
      if (this.litLights >= 4 && playerThrottle > 0.4) this._launchHoldTime += dt;
      else if (playerThrottle <= 0.1) this._launchHoldTime = 0;
      if (this.countdownTimer >= allLitAt + this.goDelay) {
        this.phase = 'racing'; this.litLights = 0; this.goFlashTimer = 1.6;
        audio?.playCountdownBeep?.(true); this._syncStartLights(scenery, 0, true);
        for (let i = 0; i < this.racers.length; i++) { this.racers[i].lapStartTime = 0; this.racers[i].sectorStart = 0; }
        const p = this.getPlayerRacer();
        const analogPerfect = playerThrottle >= 0.15 && playerThrottle <= 0.98;
        const digitalPerfect = playerThrottle > 0.5 && this._launchHoldTime >= 0.05 && this._launchHoldTime <= 1.65;
        if (p && !this.falseStart && (analogPerfect || digitalPerfect || ((p.car?.rpm || 0) >= 3000 && (p.car?.rpm || 0) <= 8200))) {
          if (p.car) p.car.ers = Math.min(1, (p.car.ers || 0) + 0.30);
          this._awardBonus(300, '完美起步 +300', 'cyan', audio, true);
        }
      } else this._syncStartLights(scenery, this.litLights, false);
      return;
    }

    if (this.goFlashTimer <= 0) this._syncStartLights(scenery, 0, false);
    if (this.phase === 'racing' || this.phase === 'finished') this.raceTime += dt;

    const L = this.track.totalLength, s1 = L / 3, s2 = (L * 2) / 3;
    const racers = this.racers, nRacers = racers.length;
    for (let i = 0; i < nRacers; i++) {
      const r = racers[i];
      const proj = r.car.lastValidProj || this.track.project(r.car.pos, r.car.trackHint), s = proj.s;
      r.currentLapTime = this.raceTime - r.lapStartTime;
      const curSec = s < s1 ? 0 : s < s2 ? 1 : 2;
      if (curSec !== r.sector) {
        if (r.nextSector === curSec && curSec !== 0) {
          r.sectorTimes[r.sector] = this.raceTime - r.sectorStart; r.sectorStart = this.raceTime; r.nextSector = curSec === 1 ? 2 : 0;
        }
        r.sector = curSec;
      }

      if (r.lastS > L * 0.78 && s < L * 0.22 && r.nextSector === 0 && !r.finished && !r.eliminated) {
        const lapTime = this.raceTime - r.lapStartTime;
        if (lapTime > 8.0) {
          r.sectorTimes[2] = this.raceTime - r.sectorStart; r.lastLapTime = lapTime;
          let isBest = lapTime < r.bestLap; if (isBest) r.bestLap = lapTime;
          if (r.isPlayer) {
            if (this.savedBestLap === null || lapTime < this.savedBestLap) {
              this.savedBestLap = lapTime; this.newRecord = true; this.bestLapBannerTimer = 3.2;
              this.bestGhostFrames = this.currentLapGhost.slice(); this._saveBest(lapTime, this.bestGhostFrames); isBest = true;
            }
            if (isBest) this._awardBonus(500, '最快圈速 +500', 'cyan', audio, true);
            audio?.playLapComplete?.(isBest); this.currentLapGhost = [];
          }
          if (r.lap >= this.totalLaps && this.mode !== 'free' && this.mode !== 'elimination') {
            r.finished = true; r.finishTime = this.raceTime;
            if (r.isPlayer) { this.phase = 'finished'; this._buildResults(); }
          } else { r.lap++; r.lastSectorTimes = r.sectorTimes.slice(); r.sectorTimes = [null, null, null]; }
          r.lapStartTime = this.raceTime; r.sectorStart = this.raceTime; r.nextSector = 1;
        }
      }

      r.deltaBest = r.isPlayer && this.savedBestLap && r.currentLapTime > 1.0 && s < L * 0.98 ? r.currentLapTime - this.savedBestLap * (s / L) : 0;
      r.lastS = s;
      const effS = r.lap === 1 && r.nextSector === 1 && s > L * 0.85 ? s - L : s;
      if (!r.eliminated) r.progress = (r.lap - 1) * L + effS;

      if (r.isPlayer && this.phase === 'racing' && proj.sample) {
        if (fwdDot(r.car.quat, proj.sample.tangent) < -0.35 && r.car.telemetry.speedAbs > 2.5) {
          if ((this.wrongWayTimer += dt) > 1.8) this.showWrongWay = true;
        } else { this.wrongWayTimer = 0; this.showWrongWay = false; }
        this._updateStyle(dt, r, proj, audio);
      }
    }

    const sorted = this._sorted;
    if (sorted.length !== nRacers) {
      sorted.length = nRacers;
      for (let i = 0; i < nRacers; i++) sorted[i] = racers[i];
    }
    sorted.sort(compareRacers);
    for (let i = 0; i < nRacers; i++) sorted[i].place = i + 1;

    const player = this.getPlayerRacer();
    if (player && this.phase === 'racing' && !player.eliminated) {
      if (this._prevPlace !== null && player.place < this._prevPlace && this.raceTime > 2.5) {
        if (player.car) player.car.ers = Math.min(1, (player.car.ers || 0) + 0.22);
        this._awardBonus(200, '漂亮超车 +200', 'primary', audio, true);
      }
      this._prevPlace = player.place;
    }

    if (this.mode === 'elimination' && this.phase === 'racing') {
      let activeCount = 0;
      while (activeCount < nRacers && !sorted[activeCount].eliminated) activeCount++;
      if (activeCount <= 1) {
        if (activeCount === 1) { sorted[0].finished = true; sorted[0].finishTime = this.raceTime; }
        this.phase = 'finished'; this._buildResults();
      } else if ((this.elimTimer -= dt) <= 0) {
        const victim = sorted[activeCount - 1];
        victim.eliminated = true; victim.finishTime = this.raceTime;
        this._triggerCallout(`淘汰：${victim.name}`, 'danger', 2.4, audio, 'danger');
        this.elimTimer = 26.0;
        if (victim.isPlayer || activeCount - 1 <= 1) {
          if (!victim.isPlayer && activeCount > 0) { sorted[0].finished = true; sorted[0].finishTime = this.raceTime; }
          this.phase = 'finished'; this._buildResults();
        }
      }
    }

    this.recordAccum += dt;
    if (this.recordAccum >= this.recordRate && this.phase === 'racing') {
      this.recordAccum -= this.recordRate;
      if (player) {
        const p = player.car.pos, q = player.car.quat;
        this.currentLapGhost.push([+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), +q.x.toFixed(3), +q.y.toFixed(3), +q.z.toFixed(3), +q.w.toFixed(3)]);
      }
      if (this.replayFrames.length < 7200) {
        this.replayFrames.push({
          t: this.raceTime,
          cars: racers.map((r) => [r.car.pos.x, r.car.pos.y, r.car.pos.z, r.car.quat.x, r.car.quat.y, r.car.quat.z, r.car.quat.w]),
        });
      }
    }
  }

  _updateStyle(dt, r, proj, audio) {
    const tel = r.car.telemetry;
    if (this._driftCd > 0) this._driftCd -= dt;
    if (this._slipCd > 0) this._slipCd -= dt;
    if (this._apexCd > 0) this._apexCd -= dt;
    const strongDrift = tel.isDrifting && Math.abs(tel.driftAngle || 0) >= 15 && tel.speedAbs > 14 && (tel.maxSlip || 0) > 1.15;
    if (strongDrift) {
      this._driftTime += dt; this.score += 80 * dt * this.combo; this.comboTimer = Math.max(this.comboTimer, 4.5);
      if (this._driftTime > 0.95 && this._driftCd <= 0) { this._driftCd = 3.6; this._awardBonus(0, `极速漂移 ×${this.combo}`, 'amber', audio, true); }
    } else this._driftTime = Math.max(0, this._driftTime - dt * 2.5);
    if (tel.slipstream > 0.35 && tel.speedAbs > 20) {
      this._slipTime += dt; this.score += 55 * dt * this.combo;
      if (this._slipTime > 0.75 && this._slipCd <= 0) { this._slipCd = 3.5; this._awardBonus(0, '尾流加速', 'cyan', audio, false); }
    } else this._slipTime = 0;
    const k = proj.sample.curvature, hw = this.track.halfWidth, lat = proj.lateral;
    if (this._apexCd <= 0 && Math.abs(k) > 1 / 150 && tel.speedAbs > 18 && (k > 0 ? lat < -hw * 0.45 : lat > hw * 0.45) && Math.abs(lat) < hw + 0.9) {
      if (r.car) r.car.ers = Math.min(1, (r.car.ers || 0) + 0.15);
      this._apexCd = 4.0; this._awardBonus(120, '完美弯心 +120', 'amber', audio, true);
    }
  }

  sampleGhost(lapTime) {
    const f = this.bestGhostFrames, idx = Math.floor(lapTime * 30);
    if (!f || idx < 0 || idx >= f.length - 1) return null;
    const a = f[idx], b = f[idx + 1], t = lapTime * 30 - idx;
    const out = this._ghostOut;
    out.pos[0] = a[0] + (b[0] - a[0]) * t; out.pos[1] = a[1] + (b[1] - a[1]) * t; out.pos[2] = a[2] + (b[2] - a[2]) * t;
    out.quat[0] = a[3] + (b[3] - a[3]) * t; out.quat[1] = a[4] + (b[4] - a[4]) * t; out.quat[2] = a[5] + (b[5] - a[5]) * t; out.quat[3] = a[6] + (b[6] - a[6]) * t;
    return out;
  }

  _buildResults() {
    const sorted = this.racers.slice().sort((a, b) => a.place - b.place);
    const totalDist = this.totalLaps * this.track.totalLength, pScore = Math.round(this.score);
    this.results = sorted.map((r) => {
      const sc = r.isPlayer ? pScore : Math.max(100, (7 - r.place) * 320);
      const rank = r.place === 1 || sc >= 1600 ? 'S'
        : r.place <= 2 || sc >= 650 ? 'A' : r.place <= 4 || sc >= 250 ? 'B' : 'C';
      return {
        place: r.place, name: r.name, isPlayer: r.isPlayer, color: r.color,
        bestLap: Number.isFinite(r.bestLap) ? r.bestLap : null,
        totalTime: r.finished || r.eliminated ? r.finishTime : this.raceTime + Math.max(0, totalDist - r.progress) / 48,
        finished: r.finished, eliminated: r.eliminated, score: sc, rank,
      };
    });
  }

  getPlayerRacer() { return this._playerRacer || this.racers[0]; }
}

const fwdDot = (q, t) => (-2 * (q.x * q.z + q.w * q.y)) * t.x + (-2 * (q.y * q.z - q.w * q.x)) * t.y - (1 - 2 * (q.x * q.x + q.y * q.y)) * t.z;
