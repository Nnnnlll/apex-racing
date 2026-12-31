import './ui/style.css';
import * as THREE from 'three';
import { GameLoop } from './core/loop.js';
import { InputManager } from './core/input.js';
import { settings, QUALITY_PRESETS, AI_DIFFICULTY_MULT, detectQualityTier } from './core/settings.js';
import { GameRenderer } from './render/renderer.js';
import { EnvironmentSystem } from './render/environment.js';
import { createTextures, loadPbrSurfaceTextures } from './world/textures.js';
import { TRACK_DEFS, getTrackDef } from './world/trackDefs.js';
import { buildTrack } from './world/track.js';
import { buildTerrainMesh } from './world/terrain.js';
import { buildScenery } from './world/scenery.js';
import { loadCoastalModels } from './world/coastalProps.js';
import { AI_DRIVERS, getCarSpec } from './vehicle/carSpecs.js';
import { VehiclePhysics, resolveCarCollisions } from './vehicle/vehiclePhysics.js';
import { loadCarBaseAsset, CarVisual } from './vehicle/carVisual.js';
import { buildRacingLine, AIDriver } from './vehicle/ai.js';
import { RaceManager } from './game/raceManager.js';
import { CameraController, CAMERA_MODE_LABELS } from './game/cameras.js';
import { ParticleSystem } from './fx/particles.js';
import { SkidmarkSystem } from './fx/skidmarks.js';
import { AudioEngine } from './audio/audio.js';
import { UIScreens } from './ui/screens.js';
import { GameHUD } from './ui/hud.js';

const params = new URLSearchParams(window.location.search);
const AUTO_DRIVE = params.has('autodrive'), DEBUG_MODE = params.has('debug');
const Q_FULLMAT = params.get('fullmat') === '1';
const pick = (k, list) => { const v = params.get(k); return v && list.includes(v) ? v : null; };
const Q_QUAL = pick('quality', ['auto', ...Object.keys(QUALITY_PRESETS)]), Q_TRACK = pick('track', TRACK_DEFS.map((t) => t.id));
const Q_TIME = pick('time', ['noon', 'dusk', 'night']), Q_WEATHER = pick('weather', ['clear', 'rain']);
const Q_SCREEN = pick('screen', ['menu', 'car', 'track']), Q_MODE = pick('mode', ['gp', 'elimination', 'time_trial', 'free']);
const Q_TOUCH = params.get('touch') === '1' ? 'on' : params.get('touch') === '0' ? 'off' : null;
const IS_COARSE = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

const APP = { LOADING: 'LOADING', MENU: 'MENU', CAR_SELECT: 'CAR_SELECT', TRACK_SELECT: 'TRACK_SELECT', RACING: 'RACING', PAUSED: 'PAUSED', RESULTS: 'RESULTS', REPLAY: 'REPLAY' };
const AI_ASSISTS = { abs: true, tcs: true, esc: true, autoShift: true, steerAssist: true };
const HOLD_IN = { throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false, slipstreamFactor: 0, lockFirstGear: true, shiftUp: false, shiftDown: false };
const ELIM_IN = { throttle: 0, brake: 0.65, steer: 0, handbrake: true, boost: false, slipstreamFactor: 0, shiftUp: false, shiftDown: false };

class ApexGame {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.uiRoot = document.getElementById('ui');
    this.state = APP.LOADING;
    this.prevModalOrigin = 'menu';
    const rawQ = Q_QUAL || settings.get().quality || 'auto';
    this.qualityMode = rawQ === 'auto' || QUALITY_PRESETS[rawQ] ? rawQ : 'auto';
    this.sessionQuality = this.qualityMode === 'auto' ? (IS_COARSE ? 'high' : 'high') : this.qualityMode;
    this._autoTimer = 0; this._autoWarmup = 4.0; this._autoCooldown = 0; this._autoDpr = 1.0; this._autoSamples = [];
    this.sessionTrack = Q_TRACK; this.sessionTime = Q_TIME; this.sessionWeather = Q_WEATHER; this.sessionTouch = Q_TOUCH;
    this._savedExposure = null;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.15, 12000);
    this.camCtrl = new CameraController(this.camera);
    this.showroomScene = new THREE.Scene();
    this.showroomScene.background = new THREE.Color(0x0b0e12);
    this.showroomScene.fog = new THREE.FogExp2(0x0b0e12, 0.045);
    this.showroomTurntable = this.showroomCar = null;
    this.showroomDrag = 0;
    this._showroomCenter = new THREE.Vector3(0, 0.75, 0);
    this.racers = []; this._allPhys = []; this._playerRacer = null; this._playerIdx = -1;
    this.input = new InputManager();
    this._inputPolledFrame = -1;
    this.audio = new AudioEngine();
    this.currentMode = Q_MODE || 'gp';
    this._debugTick = 0; this._lastCalloutText = ''; this._lastCorner = null; this._wallScrape = 0; this._probeNeedsFull = true;
    this._v1 = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._v3 = new THREE.Vector3(); this._q1 = new THREE.Quaternion();
    this._skidExtra = { braking: 0, handbrake: 0, throttle: 0, driftAngle: 0, speedAbs: 0, kappa: 0, alpha: 0, isFront: false };
    this._boostIn = {
      throttle: 1, brake: 0, steer: 0, rawSteerInput: 0,
      handbrake: false, boost: false, shiftUp: false, shiftDown: false,
      camera: false, reset: false, pause: false, lookBack: false,
      isKeyboardSteer: true, isAnalogThrottle: false, isAnalogBrake: false,
      steerSensitivity: 1.0, slipstreamFactor: 0,
    };
    this._hudState = { racer: null, racers: null, raceManager: null, units: 'kmh', cameraLabel: '', upcomingCorner: null, isReplay: false, dt: 1 / 60 };
    this._replayHudState = { currentTime: 0, totalTime: 0, playing: false };
    this._probeHide = [null, null, null, null];
    this._audioExtra = { wetFactor: 0, wallScrape: 0, cameraMode: 'chase' };
    this._demoAudioTel = { rpm: 900, throttle: 0, speed: 0, maxSlip: 0 };
    this._autoResetCar = null;
    this._autoResetFn = () => {
      const car = this._autoResetCar;
      if (!car) return;
      const sp = this.track.project(car.pos, car.trackHint).sample;
      this._v1.copy(sp.pos); this._v1.y += 0.81; car.reset(this._v1, sp.tangent);
    };
    this._groundProvider = (x, z, hint, wet) => this.track.getGroundAt(x, z, hint, wet);
  }

  async boot() {
    const s = settings.get();
    this.screens = new UIScreens(this.uiRoot, {
      onStartRace: (m) => this.startRace(m), onEnterCarSelect: () => this.enterCarSelect(),
      onSelectCar: (id) => this.selectCar(id), onSelectColor: (hex) => this.selectCarColor(hex),
      onEnterTrackSelect: () => this.enterTrackSelect(), onSelectTrack: (id) => this.selectTrack(id),
      onOpenSettings: (o) => this.openSettings(o), onResume: () => this.resumeRace(),
      onRestart: () => this.startRace(this.currentMode), onQuitToMenu: () => this.enterMenu(),
      onWatchReplay: () => this.startReplay(), onSettingsChange: (p) => this.applySettingsPatch(p),
      onOpenLayoutEditor: (o) => this.openLayoutEditor(o),
      onUiClick: () => { this.audio.resume(); this.audio.playUiClick(); }, onOrbitDrag: (d) => { this.showroomDrag += d; },
    });
    this.screens.showLoading(0.1, '初始化 WebGL 渲染管线...');
    this.renderer = new GameRenderer(this.canvas, this.scene, this.camera, this.sessionQuality);
    if (!Q_QUAL && this.qualityMode === 'auto') {
      this.sessionQuality = detectQualityTier(this.renderer.gpuRenderer, this.renderer.isSoftwareRenderer, this.renderer.isCoarsePointer);
      this.renderer.applyQuality(this.sessionQuality);
    } else if (!Q_QUAL && this.renderer.isSoftwareRenderer && this.sessionQuality !== 'low') {
      this.sessionQuality = 'low'; this.renderer.applyQuality('low');
    }
    this.env = new EnvironmentSystem(this.scene, this.renderer.renderer, (QUALITY_PRESETS[this.sessionQuality] || QUALITY_PRESETS.high).shadowSize);
    this.env.setShadowSize((QUALITY_PRESETS[this.sessionQuality] || QUALITY_PRESETS.high).shadowSize, IS_COARSE);
    this.env.configureDynamicProbe(this.sessionQuality, IS_COARSE);
    await this._yield();
    this.screens.showLoading(0.32, '加载摄影级 PBR 地表材质...');
    this.textures = createTextures(this.renderer.maxAnisotropy);
    await loadPbrSurfaceTextures(this.textures, this.renderer.maxAnisotropy);
    await this._yield();
    this.screens.showLoading(0.55, '加载 Ferrari 458 3D 模型...');
    const lodOnly = this._useLowMat();
    this.carBaseAsset = await loadCarBaseAsset((p) => this.screens.showLoading(0.55 + p * 0.25, `加载车辆模型 ${Math.round(p * 100)}%...`), { useLod: lodOnly });
    this.carLodAsset = lodOnly ? this.carBaseAsset : await loadCarBaseAsset(null, { useLod: true });
    this.screens.showLoading(0.84, '加载海岸赛道 3D 模型...');
    await loadCoastalModels((p) => this.screens.showLoading(0.84 + p * 0.12, `加载赛道 3D 资产 ${Math.round(p * 100)}%...`));
    this._setupShowroom();
    this.particles = new ParticleSystem(this.scene);
    this.skidmarks = new SkidmarkSystem(this.scene, this.textures.skidTexture);
    this.hud = new GameHUD(this.uiRoot, null, this._isTouchEnabled());
    this.input.setTouchSteerSensitivity(s.touchSteerSensitivity);
    this.hud.setTouchLayout(s.touchLayout);
    this.hud.setTouchHandlers((name, active) => this.input.setTouch(name, active));
    this.hud.setTouchSteerMode(this._touchSteer());
    this.hud.setManualShift(!s.assists?.autoShift);
    this.hud.setShowFps(!!s.showFps);
    this.hud.setActionHandlers({
      onCamera: () => { if (this.state === APP.RACING) { const m = this.camCtrl.cycleMode(); settings.update({ camera: m }); this.hud.showCameraToast(CAMERA_MODE_LABELS[m]); } },
      onReset: () => { if (this.state === APP.RACING) this._resetPlayerToTrack(); },
      onFullscreen: async () => {
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          try { await Promise.resolve(document.exitFullscreen?.() || document.webkitExitFullscreen?.()); } catch { /* unsupported */ }
          return;
        }
        const el = document.documentElement;
        try {
          const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
          if (req) await Promise.resolve(req.call(el));
        } catch { /* unsupported */ }
        try {
          await Promise.resolve(screen.orientation?.lock?.('landscape'));
        } catch {
          try { await Promise.resolve(screen.orientation?.lock?.('landscape-primary')); } catch { /* unsupported */ }
        }
      },
      onPause: () => { if (this.state === APP.RACING) this.pauseRace(); else if (this.state === APP.PAUSED) this.resumeRace(); },
      onReplayToggle: () => { if (this.state === APP.REPLAY && this.raceManager) { this.audio.playUiClick(); this.raceManager.replayPlaying = !this.raceManager.replayPlaying; } },
      onReplayRestart: () => { if (this.state === APP.REPLAY && this.raceManager) { this.audio.playUiClick(); this.raceManager.replayTime = 0; this.raceManager.replayPlaying = true; } },
      onReplayExit: () => { if (this.state === APP.REPLAY) { this.audio.playUiClick(); this.exitReplay(); } },
    });
    if (this._touchSteer() === 'tilt') this.input.setTiltEnabled(true);
    this.hud.show(false);
    this.screens.showLoading(0.88, '构建赛道与 AI 赛车线...');
    await this._yield();
    await this._loadTrack(this.sessionTrack || s.selectedTrack);
    this.audio.setVolumes(s.masterVolume, s.sfxVolume);
    this.camCtrl.setMode(s.camera);
    const unlock = () => { this.audio.resume(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    this.screens.showLoading(0.94, '预编译着色器与反射探针...');
    await this._yield();
    this.loop = new GameLoop((dt) => this._fixedStep(dt), (dt, a, el) => this._render(dt, a, el));
    this.loop.setMaxFps(s.maxFps || 120);
    if (DEBUG_MODE) this._initDebugOverlay();
    if (AUTO_DRIVE) {
      this.startRace(Q_MODE || 'gp', true);
    } else if (Q_SCREEN === 'car') {
      this._warmupSceneRender(false);
      this.enterCarSelect();
    } else if (Q_SCREEN === 'track') {
      this._warmupSceneRender(false);
      this.enterTrackSelect();
    } else {
      this._warmupSceneRender(false);
      this.enterMenu();
    }
    this.loop.start();
  }

  _yield() { return new Promise((r) => requestAnimationFrame(r)); }
  _useLowMat() { return this.sessionQuality === 'low' || (!Q_FULLMAT && !!this.renderer?.isSoftwareRenderer); }
  _getCarAsset(isHero) { return this._useLowMat() || (!isHero && this.sessionQuality === 'medium') ? (this.carLodAsset || this.carBaseAsset) : this.carBaseAsset; }
  _isTouchEnabled() { const m = this.sessionTouch ?? settings.get().touchMode ?? 'auto'; return m === 'on' ? true : m === 'off' ? false : !!this.input?.isTouchDevice; }
  _touchSteer() { return settings.get().touchSteer || 'buttons'; }
  _timeMode() { return this.sessionTime || (settings.get().timeOfDay !== 'auto' ? settings.get().timeOfDay : this.track?.def.timeOfDay || 'dusk'); }
  _isRain() { return (this.sessionWeather ?? settings.get().weather) === 'rain'; }
  _restoreExposure() { if (this._savedExposure !== null && this.renderer) { this.renderer.setExposure(this._savedExposure); this._savedExposure = null; } }
  _uiSettings() {
    const s = settings.get();
    return { ...s, quality: this.qualityMode, _activeQuality: this.sessionQuality, selectedTrack: this.sessionTrack || s.selectedTrack, timeOfDay: this.sessionTime ?? s.timeOfDay, weather: this.sessionWeather ?? s.weather, touchMode: this.sessionTouch ?? s.touchMode ?? 'auto', touchSteer: this._touchSteer(), _isTouch: this._isTouchEnabled() };
  }

  _setupShowroom() {
    this.showroomScene.environment = this.env.createShowroomEnv();
    this.showroomScene.environmentIntensity = 1.35;
    const floor = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 4.1, 0.22, 64), new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.28, metalness: 0.52 }));
    floor.position.y = -0.11; floor.receiveShadow = true;
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.65, 3.74, 64), new THREE.MeshBasicMaterial({ color: 0xf24c27, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.005;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0x0c0f14, roughness: 0.65, metalness: 0.2 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.22;
    const key = new THREE.DirectionalLight(0xfff1dc, 2.8);
    key.position.set(6, 9, 7); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.layers.enable(2);
    Object.assign(key.shadow.camera, { near: 2, far: 26, left: -4.5, right: 4.5, top: 4.5, bottom: -4.5 });
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
    const fill = new THREE.DirectionalLight(0xa3c8f2, 1.35); fill.position.set(-7, 5, 2);
    const rim = new THREE.DirectionalLight(0xff844f, 1.15); rim.position.set(-2, 4.2, -8);
    this.showroomTurntable = new THREE.Group();
    this.showroomScene.add(floor, ring, ground, key, fill, rim, new THREE.HemisphereLight(0xdce7f5, 0x161a22, 0.55), this.showroomTurntable);
    this._rebuildShowroomCar();
  }

  _rebuildShowroomCar() {
    if (this.showroomCar && this.showroomTurntable) this.showroomTurntable.remove(this.showroomCar.root);
    const s = settings.get(), spec = getCarSpec(s.selectedCar);
    this.showroomCar = new CarVisual(this._getCarAsset(true), s.carColorOverride || spec.color, {
      isPlayer: false,
      isShowroom: true,
      lowMaterial: this._useLowMat(),
      accentColor: spec.accentColor,
      hasWing: spec.id === 'nero_gt3',
      lodModel: this.carLodAsset,
    });
    this.showroomCar.root.position.set(0, 0.808, 0.28);
    this.showroomTurntable.add(this.showroomCar.root);
  }
  async _loadTrack(trackId) {
    if (this.track) this.scene.remove(this.track.group);
    if (this.terrainMesh) this.scene.remove(this.terrainMesh);
    if (this.scenery) this.scene.remove(this.scenery.group);
    this.skidmarks?.clear();
    const preset = QUALITY_PRESETS[this.sessionQuality] || QUALITY_PRESETS.high, isRain = this._isRain();
    this.track = buildTrack(getTrackDef(trackId), this.textures, { isRain });
    this.track.isRain = isRain;
    this.terrainMesh = buildTerrainMesh(this.track, this.textures);
    const tm = this._timeMode();
    const treeShadows = this.sessionQuality === 'high' || this.sessionQuality === 'ultra';
    this.scenery = buildScenery(this.track, this.textures, preset.sceneryDensity, tm === 'night', treeShadows);
    this.scene.add(this.track.group, this.terrainMesh, this.scenery.group);
    this.env.apply(tm, isRain, this.renderer); this.scenery?.syncEnvironment?.(this.env); this.particles.setRain(isRain);
    this.particles.setEnvironmentTint(tm === 'night', isRain);
    this._probeNeedsFull = true;
    this.racingLine = buildRacingLine(this.track);
    this.hud?.setTrack(this.track);
    this._spawnCars('gp', true);
    this._syncDebugGUI();
  }
  _spawnCars(mode = 'gp', isDemo = false) {
    for (const r of this.racers) this.scene.remove(r.visual.root);
    this.racers = []; this._allPhys = []; this._playerRacer = null; this._playerIdx = -1;
    if (this.ghostVisual) { this.scene.remove(this.ghostVisual.root); this.ghostVisual = null; }
    const s = settings.get(), pSpec = getCarSpec(s.selectedCar), isNight = this._timeMode() === 'night', isRain = this._isRain();
    const lowMaterial = this._useLowMat(), diffMult = AI_DIFFICULTY_MULT[s.aiDifficulty] || 0.96;
    const isPack = mode === 'gp' || mode === 'elimination', total = isPack ? 6 : 1, pSlot = isPack ? (isDemo ? 0 : 5) : 0;
    let aiIdx = 0;
    for (let slot = 0; slot < total; slot++) {
      const isPlayer = slot === pSlot, aiMeta = isPlayer ? null : AI_DRIVERS[aiIdx++ % AI_DRIVERS.length];
      const spec = isPlayer ? pSpec : getCarSpec(aiMeta.carId), color = isPlayer ? (s.carColorOverride || pSpec.color) : aiMeta.color;
      const name = isPlayer ? '玩家' : aiMeta.name, phys = new VehiclePhysics(spec), start = this.track.getStartGridSlot(slot);
      phys.reset(start.pos, start.tangent); phys.trackHint = start.index;
      const visual = new CarVisual(this._getCarAsset(isPlayer), color, {
        isPlayer,
        lowMaterial,
        accentColor: spec.accentColor,
        hasWing: spec.id === 'nero_gt3',
        envMap: isPlayer ? (this.env?.getDynamicEnvMap?.() || null) : null,
        lodModel: this.carLodAsset,
      });
      visual.setNightMode(isNight, isRain); visual.syncFromPhysics(phys, 1, 0);
      this.scene.add(visual.root);
      const ai = isPlayer ? null : new AIDriver(this.track, this.racingLine, phys, aiMeta.skill, name, diffMult);
      const entry = { isPlayer, name, color, car: phys, visual, ai, handbrake: 0 };
      if (isPlayer) { this._playerRacer = entry; this._playerIdx = slot; }
      this.racers.push(entry);
      this._allPhys.push(phys);
    }

    const pEntry = this._playerRacer;
    this._probeHide[0] = pEntry.visual.root;
    this._probeHide[1] = this.particles.points;
    this._probeHide[2] = this.particles.rainMesh;
    this._probeHide[3] = this.particles.slipMesh;
    this.playerAutoAI = new AIDriver(this.track, this.racingLine, pEntry.car, 0.98, 'Auto', 1.0);
    if (mode === 'time_trial' && !isDemo) {
      this.ghostVisual = new CarVisual(this._getCarAsset(false), '#ffffff', { isGhost: true, lowMaterial });
      this.ghostVisual.root.visible = false;
      this.scene.add(this.ghostVisual.root);
    }
    this.raceManager = new RaceManager(this.track, mode, this.track.def.laps);
    this.raceManager.initRacers(this.racers, pSpec.id);
    this.scenery.setStartLights(0, false);
    if (isDemo) { this.raceManager.phase = 'racing'; }
    this._lastCalloutText = ''; this._wallScrape = 0; this._probeNeedsFull = true;
    this.audio.setCarProfile(pSpec.id);
    this.audio.setWeather(isRain ? 1 : 0);
    this.audio.setCameraMode(this.camCtrl.mode);
    this.camCtrl.snapToCar(pEntry.car);
  }

  _warmupSceneRender(forRace = false) {
    const pR = this._playerRacer;
    if (!pR || !this.renderer) return;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      r.visual.root.visible = true;
      r.visual.syncFromPhysics(r.car, 1, 0);
    }
    this.renderer.setShowroomMode?.(false);
    this.renderer.setSceneCamera(this.scene, this.camera);
    if (forRace) {
      this.camCtrl.snapToCar(pR.car);
      this.camCtrl.updateRace(0, 0, pR.car, false, pR.visual.root, this._groundProvider);
    } else {
      this.camCtrl.updateTV(0, pR.visual.root.position, this.track.tvCameras);
    }
    const camPos = this.camera.position;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      r.visual.updateLod?.(r.visual.root.position.distanceToSquared(camPos));
    }
    this.renderer.setSpeedFX(0, 0, 0);
    this.env.followTarget(pR.visual.root.position);
    this.env.update?.(0, 0);
    this.scenery?.update?.(0);
    // Bake initial 6-face CubeCamera reflection probe & bind envMap BEFORE compiling shaders so Frame 1 never recompiles bodyMaterial live
    this._probeHide[0] = pR.visual.root;
    const dynEnv = this.env.updateDynamicProbe(
      pR.visual.root.position,
      this._probeHide,
      true,
      0
    );
    pR.visual.root.visible = true;
    if (dynEnv) pR.visual.setDynamicEnvMap(dynEnv);
    else if (!this.env._dynEnabled) pR.visual.setDynamicEnvMap(null);
    this._probeNeedsFull = false;
    this.renderer.warmup(this.scene, this.camera);
  }

  enterMenu() { this._restoreExposure(); this.state = APP.MENU; this.audio.mute(false); this._wallScrape = 0; this.renderer.setShowroomMode?.(false); this.renderer.setSceneCamera(this.scene, this.camera); this.hud.setReplayMode(false); this.hud.show(false); this.screens.showMenu(this._uiSettings()); if (!this.racers.length) this._spawnCars('gp', true); this.raceManager.phase = 'racing'; }
  enterCarSelect() {
    if (this.state !== APP.CAR_SELECT && this.renderer) { this._savedExposure = this.renderer.renderer.toneMappingExposure; this.renderer.setExposure(1.05); this.renderer.setSpeedFX(0, 0); }
    this.state = APP.CAR_SELECT; this.audio.silenceDriving(); this.hud.setReplayMode(false); this.hud.show(false); this._rebuildShowroomCar(); this.camCtrl.snapShowroom(this._showroomCenter); this.renderer.setShowroomMode?.(true); this.renderer.setSceneCamera(this.showroomScene, this.camera); this.renderer.warmup(this.showroomScene, this.camera); this.screens.showCarSelect(this._uiSettings());
  }
  selectCar(id) { settings.update({ selectedCar: id, carColorOverride: null }); this.audio.setCarProfile(id); this._rebuildShowroomCar(); this.screens.showCarSelect(this._uiSettings()); }
  selectCarColor(hex) { settings.update({ carColorOverride: hex }); this.showroomCar?.setColor(hex); this.screens.showCarSelect(this._uiSettings()); }
  enterTrackSelect() { this._restoreExposure(); this.state = APP.TRACK_SELECT; this.renderer.setShowroomMode?.(false); this.renderer.setSceneCamera(this.scene, this.camera); this.hud.show(false); this.screens.showTrackSelect(this._uiSettings()); }
  async selectTrack(id) { this.sessionTrack = null; settings.update({ selectedTrack: id }); this.screens.showLoading(0.4, '正在切换赛道...'); await this._yield(); await this._loadTrack(id); this._warmupSceneRender(false); this.screens.showTrackSelect(this._uiSettings()); }
  openSettings(origin) { this.prevModalOrigin = origin; if (origin === 'pause') this.state = APP.PAUSED; this.screens.showSettings(this._uiSettings(), () => { if (this.prevModalOrigin === 'pause') { this.state = APP.PAUSED; this.screens.showPause(this._uiSettings()); } else this.enterMenu(); }); }

  openLayoutEditor(origin = 'pause') {
    const wasHudHidden = this.hud.root.classList.contains('is-hidden');
    this.screens.clear();
    const finish = () => {
      if (wasHudHidden) this.hud.show(false);
      if (origin === 'pause') {
        this.state = APP.PAUSED;
        this.screens.showPause(this._uiSettings());
      } else {
        this.openSettings(this.prevModalOrigin);
      }
    };
    this.hud.enterLayoutEditor(settings.get().touchLayout, {
      onSave: (layout) => { this.applySettingsPatch({ touchLayout: layout }); finish(); },
      onCancel: () => { finish(); },
    });
  }

  applySettingsPatch(patch) {
    if (patch.timeOfDay !== undefined) this.sessionTime = null;
    if (patch.weather !== undefined) this.sessionWeather = null;
    if (patch.touchMode !== undefined) this.sessionTouch = null;
    settings.update(patch);
    const s = settings.get();
    if (patch.quality) {
      this.qualityMode = s.quality;
      this.sessionQuality = s.quality === 'auto'
        ? detectQualityTier(this.renderer.gpuRenderer, this.renderer.isSoftwareRenderer, this.renderer.isCoarsePointer)
        : s.quality;
      this._autoDpr = 1.0; this._autoSamples = []; this._autoWarmup = 4.0; this._autoCooldown = 0;
      this.renderer.applyQuality(this.sessionQuality);
      this.env.setShadowSize((QUALITY_PRESETS[this.sessionQuality] || QUALITY_PRESETS.high).shadowSize, IS_COARSE);
      this.env.configureDynamicProbe(this.sessionQuality, IS_COARSE);
      this._probeNeedsFull = true;
      this.scenery?.setShadows?.(this.sessionQuality === 'high' || this.sessionQuality === 'ultra');
      if (this.track) { this.env.apply(this._timeMode(), this._isRain(), this.renderer); this.scenery?.syncEnvironment?.(this.env); }
      if (!this.renderer.isSoftwareRenderer && this.sessionQuality !== 'low' && this.carBaseAsset === this.carLodAsset) {
        loadCarBaseAsset(null, { useLod: false }).then((a) => { this.carBaseAsset = a; }).catch(() => {});
      }
    }
    if (patch.maxFps !== undefined && this.loop) {
      this.loop.setMaxFps(s.maxFps);
      this._autoWarmup = 3.0; this._autoSamples = [];
    }
    if (patch.camera) { this.camCtrl.setMode(s.camera); this.audio.setCameraMode(s.camera); }
    if (patch.touchMode !== undefined) this.hud?.setTouchEnabled(this._isTouchEnabled());
    if (patch.touchSteer !== undefined) { const m = this._touchSteer(); this.hud?.setTouchSteerMode(m); this.input.setTiltEnabled(m === 'tilt'); }
    if (patch.touchSteerSensitivity !== undefined) this.input.setTouchSteerSensitivity(s.touchSteerSensitivity);
    if (patch.touchLayout !== undefined) this.hud?.setTouchLayout(s.touchLayout);
    if (patch.assists?.autoShift !== undefined) this.hud?.setManualShift(!s.assists.autoShift);
    if (patch.showFps !== undefined) this.hud?.setShowFps(!!s.showFps);
    if (patch.masterVolume !== undefined || patch.sfxVolume !== undefined) this.audio.setVolumes(s.masterVolume, s.sfxVolume);
    if ((patch.timeOfDay !== undefined || patch.weather !== undefined) && this.track) {
      const tm = this._timeMode(), isNight = tm === 'night', isRain = this._isRain();
      this.track.isRain = isRain; this.track.setWetness(isRain); this.scenery.setNightMode(isNight);
      this.env.apply(tm, isRain, this.renderer); this.scenery?.syncEnvironment?.(this.env); this.particles.setRain(isRain);
      this.particles.setEnvironmentTint(isNight, isRain);
      this._probeNeedsFull = true;
      this.audio.setWeather(isRain ? 1 : 0);
      for (const r of this.racers) { r.visual.setNightMode(isNight, isRain); r.ai?.rebuildProfile(isRain); }
      this.playerAutoAI?.rebuildProfile(isRain);
    }
  }

  startRace(mode = 'gp', skipCountdown = false) {
    this._restoreExposure(); this.currentMode = mode; this.state = APP.RACING;
    this._autoWarmup = 4.0; this._autoSamples = [];
    this.audio.mute(false);
    this.renderer.setShowroomMode?.(false);
    this.renderer.setSceneCamera(this.scene, this.camera); this.skidmarks.clear();
    this._spawnCars(mode, false);
    if (skipCountdown) { this.raceManager.phase = 'racing'; this.scenery.setStartLights(0, false); }
    this._warmupSceneRender(true);
    this.screens.clear();
    this.hud.setReplayMode(false);
    this.hud.show(true);
    if (this.loop) this.hud.updateFps(this.loop.fps);
    this.hud.showCameraToast(CAMERA_MODE_LABELS[this.camCtrl.mode]);
  }
  pauseRace() { if (this.state === APP.RACING) { this.state = APP.PAUSED; this.audio.mute(true); this.screens.showPause(this._uiSettings()); } }
  resumeRace() { if (this.state === APP.PAUSED) { this.state = APP.RACING; this.audio.mute(false); this.screens.clear(); } }
  startReplay() {
    if (!this.raceManager || this.raceManager.replayFrames.length < 5) { this.enterMenu(); return; }
    this.state = APP.REPLAY; this.audio.silenceDriving(); this._wallScrape = 0;
    this.raceManager.replayPlaying = true; this.raceManager.replayTime = 0;
    this.screens.clear(); this.hud.setReplayMode(true); this.hud.show(true);
  }
  exitReplay() {
    if (this.raceManager) this.raceManager.replayPlaying = false;
    this.hud.setReplayMode(false); this.hud.show(false);
    this.state = APP.RESULTS; this.audio.silenceDriving();
    this.screens.showResults(this.raceManager);
  }
  _resetPlayerToTrack() {
    const p = this._playerRacer;
    if (!p) return;
    const smp = this.track.project(p.car.pos, p.car.trackHint).sample;
    this._v1.copy(smp.pos); this._v1.y += 0.81; p.car.reset(this._v1, smp.tangent); p.car.trackHint = smp.index;
  }

  _computeSlipstream(idx) {
    const me = this.racers[idx];
    if (!me || me.car.telemetry.speedAbs < 18 || this.raceManager?.racers[idx]?.eliminated) return 0;
    const fwd = this._v1.set(0, 0, -1).applyQuaternion(me.car.quat), right = this._v2.set(1, 0, 0).applyQuaternion(me.car.quat);
    let best = 0;
    for (let j = 0; j < this.racers.length; j++) {
      if (j === idx || this.raceManager?.racers[j]?.eliminated) continue;
      this._v3.subVectors(this.racers[j].car.pos, me.car.pos);
      const ahead = this._v3.dot(fwd), lat = Math.abs(this._v3.dot(right));
      if (ahead >= 3 && ahead <= 28 && lat < 2.4) {
        const f = THREE.MathUtils.clamp((1 - Math.abs(ahead - 12) / 16) * (1 - lat / 2.4), 0, 1);
        if (f > best) best = f;
      }
    }
    return best;
  }

  _fixedStep(dt) {
    if (this.state === APP.PAUSED || this.state === APP.CAR_SELECT || this.state === APP.LOADING) return;
    if (this.state === APP.REPLAY) {
      if (this.raceManager.replayPlaying) {
        this.raceManager.replayTime += dt;
        const maxT = this.raceManager.replayFrames[this.raceManager.replayFrames.length - 1]?.t || 0;
        if (maxT > 0 && this.raceManager.replayTime >= maxT) this.raceManager.replayTime = 0;
      }
      return;
    }

    const s = settings.get(), isDemo = this.state === APP.MENU || this.state === APP.TRACK_SELECT;
    const isRacing = this.state === APP.RACING, isCount = isRacing && this.raceManager.phase === 'countdown', isFin = isRacing && this.raceManager.phase === 'finished';
    const curFrame = this.loop ? this.loop.frameCount : -1;
    const rawIn = (curFrame < 0 || this._inputPolledFrame !== curFrame)
      ? ((this._inputPolledFrame = curFrame), this.input.update())
      : this.input.state;
    if (isRacing && rawIn.pause) { this.input.consumeTransient(); this.pauseRace(); return; }
    if (isRacing && rawIn.camera) { const m = this.camCtrl.cycleMode(); settings.update({ camera: m }); this.audio.setCameraMode(m); this.hud.showCameraToast(CAMERA_MODE_LABELS[m]); }
    if (isRacing && rawIn.reset) this._resetPlayerToTrack();

    const pProg = this.raceManager.getPlayerRacer().progress, wet = this._isRain() ? 1 : 0;
    const boostIn = this._boostIn;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i], rmR = this.raceManager.racers[i];
      let carInput, assists = s.assists;
      if (rmR?.eliminated) { assists = AI_ASSISTS; carInput = ELIM_IN; }
      else if (r.isPlayer && isRacing && !AUTO_DRIVE && !isFin) {
        if (isCount) {
          carInput = HOLD_IN;
        } else if (rawIn.boost && !rawIn.brake && r.car.ers > 0.02) {
          boostIn.throttle = 1;
          boostIn.brake = rawIn.brake;
          boostIn.steer = rawIn.steer;
          boostIn.rawSteerInput = rawIn.rawSteerInput;
          boostIn.handbrake = rawIn.handbrake;
          boostIn.boost = rawIn.boost;
          boostIn.shiftUp = rawIn.shiftUp;
          boostIn.shiftDown = rawIn.shiftDown;
          boostIn.camera = rawIn.camera;
          boostIn.reset = rawIn.reset;
          boostIn.pause = rawIn.pause;
          boostIn.lookBack = rawIn.lookBack;
          boostIn.isKeyboardSteer = rawIn.isKeyboardSteer;
          boostIn.isAnalogThrottle = false;
          boostIn.isAnalogBrake = rawIn.isAnalogBrake;
          boostIn.steerSensitivity = rawIn.steerSensitivity;
          carInput = boostIn;
        } else {
          carInput = rawIn;
        }
      } else {
        assists = AI_ASSISTS;
        if (isCount) carInput = HOLD_IN;
        else {
          const rb = isDemo ? 0 : THREE.MathUtils.clamp((pProg - (rmR?.progress || 0)) / 520, -0.02, 0.055);
          carInput = (r.isPlayer ? this.playerAutoAI : r.ai).computeInput(dt, this._allPhys, rb);
          if (r.isPlayer && AUTO_DRIVE && rawIn.boost) carInput.boost = true;
        }
      }
      if (carInput !== HOLD_IN && carInput !== ELIM_IN) carInput.slipstreamFactor = this._computeSlipstream(i);
      r.handbrake = (carInput && carInput !== HOLD_IN && carInput.handbrake) ? 1 : 0;

      const prevGear = r.car.gear;
      this._autoResetCar = r.car;
      r.car.step(dt, carInput, this._groundProvider, assists, wet, this._autoResetFn);
      if (r.isPlayer && isRacing && !AUTO_DRIVE && !isCount && !isFin && !r.car.telemetry.boosting) r.car.ers = Math.min(1, r.car.ers + 0.08 * dt);
      if (r.isPlayer && isRacing && r.car.gear !== prevGear && r.car.gear > 0) {
        this.audio.playGearShift(r.car.gear > prevGear);
      }
      if (r.isPlayer && isRacing) {
        const wh = r.car.telemetry.wallHit;
        const proj = r.car.lastValidProj;
        const scrapingWall = proj && proj.wallOffset && Math.abs(proj.lateral) >= proj.wallOffset - 1.22 && r.car.telemetry.speedAbs > 2.5;
        const scrapeTarget = wh > 0.02 ? Math.min(1, wh * 1.4) : scrapingWall ? Math.min(0.85, r.car.telemetry.speedAbs / 35) : 0;
        if (scrapeTarget > this._wallScrape) this._wallScrape = scrapeTarget;
        else this._wallScrape *= Math.exp(-dt * 12);
        if (wh > 0.16) { this.audio.playImpact(wh); this.particles.emitSparks(r.car.pos, wh > 0.45 ? 3 : 2); }
      }
    }

    const hits = resolveCarCollisions(this._allPhys);
    for (let hi = 0; hi < hits.length; hi++) {
      const h = hits[hi];
      if (isRacing && h.intensity > 0.1 && (this.racers[h.i].isPlayer || this.racers[h.j].isPlayer)) this.audio.playImpact(h.intensity);
      if (h.intensity > 0.14) this.particles.emitSparks(h.point, 2);
    }

    if (!isDemo && this.state === APP.RACING) {
      const prevPhase = this.raceManager.phase;
      this.raceManager.update(dt, rawIn.throttle, this.scenery, this.audio);
      if (prevPhase === 'racing' && this.raceManager.phase === 'finished') { this.state = APP.RESULTS; this.audio.silenceDriving(); this._wallScrape = 0; this.hud.setReplayMode(false); this.hud.show(false); this.screens.showResults(this.raceManager); }
    }
    this.input.consumeTransient();
  }

  _render(dt, alpha, elapsed) {
    if (this.state === APP.CAR_SELECT) {
      if (this.showroomTurntable) this.showroomTurntable.rotation.y += dt * 0.2;
      this.camCtrl.updateShowroom(dt, this._showroomCenter, this.showroomDrag);
      this.showroomDrag = 0; this.renderer.render(); return;
    }
    const pR = this._playerRacer;
    if (!pR) { this.renderer.render(); return; }

    if (this.state === APP.REPLAY) {
      const frames = this.raceManager.replayFrames, frame = frames[Math.min(frames.length - 1, Math.floor(this.raceManager.replayTime * 30))];
      if (frame) {
        for (let i = 0; i < this.racers.length; i++) { const c = frame.cars[i]; if (c) this.racers[i].visual.setTransform(this._v1.set(c[0], c[1], c[2]), this._q1.set(c[3], c[4], c[5], c[6])); }
        const pc = frame.cars[this._playerIdx];
        if (pc) this.camCtrl.updateTV(dt, this._v1.set(pc[0], pc[1], pc[2]), this.track.tvCameras);
        const camPos = this.camera.position;
        for (let i = 0; i < this.racers.length; i++) {
          this.racers[i].visual.updateLod?.(this.racers[i].visual.root.position.distanceToSquared(camPos));
        }
      }
      const rHud = this._replayHudState;
      rHud.currentTime = this.raceManager.replayTime;
      rHud.totalTime = frames[frames.length - 1]?.t || 0;
      rHud.playing = this.raceManager.replayPlaying;
      this.hud?.updateReplay(rHud);
      if (this.loop) this.hud?.updateFps(this.loop.fps);
      if (this.input.update().pause) { this.input.consumeTransient(); this.exitReplay(); }
      this.renderer.render(); return;
    }

    const dtScale = Math.min(2.5, Math.max(0.05, dt * 60));
    const isLowQ = this.sessionQuality === 'low';
    const isRain = !!this.track?.isRain;
    const pSmoke = 1 - Math.pow(1 - 0.24, dtScale);
    const pCurb = 1 - Math.pow(1 - 0.38, dtScale);
    const pOff = 1 - Math.pow(1 - 0.45, dtScale);
    const pSpray = isRain ? (1 - Math.pow(1 - (isLowQ ? 0.14 : 0.34), dtScale)) : 0;
    const pWakeP = isRain ? (1 - Math.pow(1 - (isLowQ ? 0.15 : 0.55), dtScale)) : 0;
    const pWakeAI = isRain ? (1 - Math.pow(1 - (isLowQ ? 0.15 : 0.25), dtScale)) : 0;

    const skidExtra = this._skidExtra;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      r.visual.syncFromPhysics(r.car, alpha, dt);
      const tel = r.car.telemetry;
      const speedAbs = tel.speedAbs;
      const braking = tel.brake || 0;
      const handbrake = r.handbrake || 0;
      const throttle = tel.throttle || 0;
      const driftAngle = tel.driftAngle || 0;
      const absDrift = Math.abs(driftAngle);
      const isCoasting = braking <= 0.1 && handbrake <= 0.1 && throttle <= 0.15;
      const keyBase = i << 2;
      for (let wi = 0; wi < 4; wi++) {
        const w = r.car.wheels[wi];
        const wheelKey = keyBase | wi;
        const isOffTrack = w.surface === 'grass' || w.surface === 'runoff' || w.surface === 'gravel' || w.surface === 'dirt';
        const allowMarkSpeed = isOffTrack ? speedAbs > 1.2 : (speedAbs > 3.0 || (throttle > 0.75 && w.slip > 0.95 && speedAbs > 1.0));
        if (w.grounded && allowMarkSpeed) {
          skidExtra.braking = braking;
          skidExtra.handbrake = handbrake;
          skidExtra.throttle = throttle;
          skidExtra.driftAngle = driftAngle;
          skidExtra.speedAbs = speedAbs;
          skidExtra.kappa = w.kappa || 0;
          skidExtra.alpha = w.alpha || 0;
          skidExtra.isFront = !!w.isFront;
          this.skidmarks.addWheelMark(wheelKey, w.contactPoint, w.contactNormal, w.slip, w.surface, skidExtra);
          const heavySlip = w.slip > 1.48 || (w.slip > 1.18 && absDrift > 15);
          if (heavySlip && !isCoasting && speedAbs > 10.5 && w.surface === 'asphalt' && Math.random() < pSmoke) {
            this.particles.emitSmoke(w.contactPoint, r.car.vel, false, w.slip);
          }
          if (w.surface === 'curb' && speedAbs > 13 && Math.random() < pCurb) {
            this.particles.emitCurbDust(w.contactPoint, r.car.vel, speedAbs);
          } else if (isOffTrack && speedAbs > 5.5 && Math.random() < pOff) {
            this.particles.emitOffTrackDust(w.contactPoint, r.car.vel, w.surface, speedAbs);
          }
          if (isRain && speedAbs > 11 && Math.random() < pSpray) {
            this.particles.emitWaterSpray(w.contactPoint, r.car.vel, speedAbs);
          }
        } else {
          this.skidmarks.addWheelMark(wheelKey, null);
        }
      }
      if (isRain && speedAbs > 13 && Math.random() < (r.isPlayer ? pWakeP : pWakeAI)) {
        this.particles.emitRainWake(r.visual.root.position, r.visual.root.quaternion, r.car.vel, speedAbs);
      }
    }
    this.skidmarks.flush();
    if (this.ghostVisual && this.currentMode === 'time_trial' && this.raceManager.phase === 'racing') {
      const g = this.raceManager.sampleGhost(this.raceManager.getPlayerRacer().currentLapTime);
      this.ghostVisual.root.visible = !!g;
      if (g) this.ghostVisual.setTransform(this._v1.set(g.pos[0], g.pos[1], g.pos[2]), this._q1.set(g.quat[0], g.quat[1], g.quat[2], g.quat[3]));
    }
    const isDemo = this.state === APP.MENU || this.state === APP.TRACK_SELECT;
    if (isDemo || this.state === APP.RESULTS) { this.camCtrl.updateTV(dt, pR.visual.root.position, this.track.tvCameras); this.renderer.setSpeedFX(0, 0, elapsed); }
    else { this.camCtrl.updateRace(dt, elapsed, pR.car, this.input.state.lookBack, pR.visual.root, this._groundProvider); this.renderer.setSpeedFX(pR.car.telemetry.speedAbs, pR.car.telemetry.boosting ? 1 : 0, elapsed); }
    const camPos = this.camera.position;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      r.visual.updateLod?.(r.visual.root.position.distanceToSquared(camPos));
    }
    this.particles.updateSlipstream(dt, pR.visual.root.position, pR.visual.root.quaternion, pR.car.telemetry.speedAbs, this.state === APP.RACING ? (pR.car.telemetry.slipstream || 0) : 0);
    const updateShadow = this.renderer.prepareShadowStep(dt);
    this.env.followTarget(pR.visual.root.position, updateShadow);
    this.env.update?.(dt, elapsed); this.scenery.update(elapsed); this.particles.update(dt, this.camera.position);
    const wetAudio = this._isRain() ? 1 : 0;
    const audioExtra = this._audioExtra;
    if (this.state === APP.RACING) {
      const ws = pR.car.wheels;
      let surf = 'asphalt';
      for (let wi = 0; wi < 4; wi++) {
        const wsrf = ws[wi].surface;
        if (wsrf === 'grass') { surf = 'grass'; break; }
        if (wsrf === 'curb') surf = 'curb';
        else if (wsrf === 'runoff' && surf === 'asphalt') surf = 'runoff';
      }
      audioExtra.wetFactor = wetAudio;
      audioExtra.wallScrape = this._wallScrape;
      audioExtra.cameraMode = this.camCtrl.mode;
      this.audio.updateCar(pR.car.telemetry, surf, dt, audioExtra);
      let near = null, bestD2 = 3600;
      for (let i = 0; i < this.racers.length; i++) {
        const r = this.racers[i];
        if (!r.isPlayer) { const d2 = r.car.pos.distanceToSquared(pR.car.pos); if (d2 < bestD2) { bestD2 = d2; near = r; } }
      }
      if (near) {
        this._v1.subVectors(near.car.pos, this.camera.position);
        const dist = this._v1.length();
        this._v2.subVectors(near.car.vel, pR.car.vel);
        const closing = dist > 0.5 ? -this._v1.dot(this._v2) / dist : 0;
        this._q1.copy(this.camera.quaternion).invert();
        this._v1.applyQuaternion(this._q1);
        this.audio.updateNearestAI(this._v1, near.car.rpm, near.car.telemetry.speedAbs, closing, near.car.spec.id, dt);
      } else this.audio.updateNearestAI(null, 0, 0, 0, 'rosso_gt', dt);
    } else if (isDemo) {
      audioExtra.wetFactor = wetAudio;
      audioExtra.wallScrape = 0;
      audioExtra.cameraMode = 'chase';
      this.audio.updateCar(this._demoAudioTel, 'asphalt', dt, audioExtra);
      this.audio.updateNearestAI(null, 0, 0, 0, 'rosso_gt', dt);
    } else {
      this.audio.silenceDriving();
    }
    if (this.state === APP.RACING && this.hud) {
      const pProj = pR.car.lastValidProj;
      this._lastCorner = pProj && this.track.getUpcomingCorner ? this.track.getUpcomingCorner(pProj.s, pR.car.telemetry.speedAbs) : null;
      const hs = this._hudState;
      hs.racer = this.raceManager.getPlayerRacer();
      hs.racers = this.raceManager.racers;
      hs.raceManager = this.raceManager;
      hs.units = settings.get().units;
      hs.cameraLabel = CAMERA_MODE_LABELS[this.camCtrl.mode];
      hs.upcomingCorner = this._lastCorner;
      hs.isReplay = false;
      hs.dt = dt;
      this.hud.update(hs);
      if (this.loop) this.hud.updateFps(this.loop.fps);
    }
    this._probeHide[0] = pR.visual.root;
    const dynEnv = this.env.updateDynamicProbe(
      pR.visual.root.position,
      this._probeHide,
      this._probeNeedsFull,
      dt
    );
    pR.visual.root.visible = true;
    if (dynEnv) pR.visual.setDynamicEnvMap(dynEnv);
    else if (!this.env._dynEnabled) pR.visual.setDynamicEnvMap(null);
    this._probeNeedsFull = false;
    this.renderer.render();
    if (this.qualityMode === 'auto' && !this.renderer.isSoftwareRenderer && this.state === APP.RACING && this.loop) {
      if (this._autoCooldown > 0) this._autoCooldown -= dt;
      else if (this._autoWarmup > 0) this._autoWarmup -= dt;
      else if ((this._autoTimer += dt) >= 1.0) {
        this._autoTimer = 0;
        this._autoSamples.push(this.loop.fps);
        if (this._autoSamples.length >= 3) {
          const avg = this._autoSamples.reduce((a, b) => a + b, 0) / this._autoSamples.length;
          this._autoSamples.length = 0;
          const target = this.loop.maxFps || 120;
          const lowMark = target >= 90 ? Math.max(60, target * 0.72) : target === 60 ? 50 : 24;
          if (avg < lowMark) {
            this._autoGoodStreak = 0;
            // Preserve crisp sharpness & full visual features: gently trim DPR to 0.90 floor,
            // and at most step ultra -> high (never silently nuke shadows/N8AO/Bloom/AA down to medium/low).
            if (this._autoDpr > 0.91 && this.sessionQuality !== 'low') {
              this._autoDpr = Math.max(0.90, +(this._autoDpr - 0.05).toFixed(2));
              this.renderer.setDynamicDprScale(this._autoDpr);
              this._autoCooldown = 5.0;
            } else if (this.sessionQuality === 'ultra') {
              this.sessionQuality = 'high';
              this._autoDpr = 1.0;
              this.renderer.applyQuality(this.sessionQuality);
              this.env.configureDynamicProbe(this.sessionQuality, IS_COARSE);
              this.env.setShadowSize((QUALITY_PRESETS[this.sessionQuality] || QUALITY_PRESETS.high).shadowSize, IS_COARSE);
              this.scenery?.setShadows?.(true);
              this._autoCooldown = 8.0;
            }
          } else if (avg >= target * 0.96 && this._autoDpr < 1.0) {
            this._autoGoodStreak = (this._autoGoodStreak || 0) + 1;
            if (this._autoGoodStreak >= 3) {
              this._autoGoodStreak = 0;
              this._autoDpr = Math.min(1.0, +(this._autoDpr + 0.06).toFixed(2));
              this.renderer.setDynamicDprScale(this._autoDpr);
              this._autoCooldown = 8.0;
            }
          } else {
            this._autoGoodStreak = 0;
          }
        }
      }
    }
    if (DEBUG_MODE) {
      this.debugStats?.update();
      if ((this._debugTick += dt) > 0.25 && this.debugInfoEl) {
        this._debugTick = 0; const info = this.renderer.getInfo(), p = pR.car;
        this.debugInfoEl.textContent = `FPS ${Math.round(this.loop.fps)}/${this.loop.maxFps} | ${this.canvas.width}x${this.canvas.height} | ${this.sessionQuality} | ${info.calls}c ${(info.triangles / 1000).toFixed(0)}k | ${(p.telemetry.speedAbs * 3.6).toFixed(0)}km/h G${p.gear}`;
      }
    }
  }

  async _initDebugOverlay() {
    const [{ default: Stats }, { default: GUI }] = await Promise.all([import('stats.js'), import('lil-gui')]);
    this.debugStats = new Stats(); Object.assign(this.debugStats.dom.style, { top: 'auto', bottom: '10px', left: '50%', transform: 'translateX(-120px)' });
    document.body.appendChild(this.debugStats.dom);
    this.debugInfoEl = document.createElement('div'); this.debugInfoEl.className = 'debug-info'; document.body.appendChild(this.debugInfoEl);
    this.gui = new GUI({ title: 'Physics Debug' }); this.gui.close(); this._syncDebugGUI();
  }
  _syncDebugGUI() {
    const p = this.gui && this._playerRacer?.car.params;
    if (!p) return;
    for (const c of [...this.gui.controllers]) c.destroy();
    for (const [k, a, b, st] of [['kFront', 30000, 110000, 1000], ['kRear', 30000, 110000, 1000], ['gripMult', 0.7, 1.5, 0.02], ['claMult', 0, 4, 0.1]]) this.gui.add(p, k, a, b, st);
  }
  getDebugState() {
    const pR = this._playerRacer, pTel = pR?.car.telemetry;
    return {
      state: this.state, mode: this.currentMode, qualityMode: this.qualityMode, quality: this.sessionQuality,
      maxFps: this.loop?.maxFps || 120, pixelRatio: this.renderer?.renderer?.getPixelRatio?.() || 1,
      renderW: this.canvas?.width || 0, renderH: this.canvas?.height || 0,
      touchEnabled: this._isTouchEnabled(),
      isSoftwareRenderer: !!this.renderer?.isSoftwareRenderer, gpuRenderer: this.renderer?.gpuRenderer || 'unknown',
      pbrLoadedCount: this.textures?.pbrLoadedCount ?? 0, isPbrFallback: !!this.textures?.isPbrFallback,
      fps: Math.round(this.loop?.fps || 0), frameMs: +(this.loop?.frameMs || 0).toFixed(2),
      info: this.renderer?.getInfo() || null, track: this.track?.def?.id || null,
      timeOfDay: this._timeMode(), weather: this._isRain() ? 'rain' : 'clear', phase: this.raceManager?.phase || null,
      ers: +(pTel?.ers ?? 0).toFixed(3), boosting: !!pTel?.boosting, score: Math.round(this.raceManager?.score || 0),
      elimTimer: Number.isFinite(this.raceManager?.elimTimer) ? +this.raceManager.elimTimer.toFixed(2) : null, corner: this._lastCorner,
      cars: this.racers.map((r) => ({ name: r.name, isPlayer: r.isPlayer, kmh: +(r.car.telemetry.speedAbs * 3.6).toFixed(1), gear: r.car.gear, rpm: Math.round(r.car.rpm), ers: +(r.car.telemetry.ers ?? 0).toFixed(2), boosting: !!r.car.telemetry.boosting, lateral: +(r.car.lastValidProj?.lateral || 0).toFixed(2), pos: r.car.pos.toArray().map((n) => +n.toFixed(2)) })),
    };
  }
}

const game = new ApexGame();
game.boot().catch((err) => console.error('[APEX Boot Error]', err));
window.__apex = game;
