const STORAGE_KEY = 'apex_racing_settings_v1';

export const AI_DIFFICULTY_MULT = { rookie: 0.88, pro: 1.00, ace: 1.08 };

export const TOUCH_BUTTON_KEYS = [
  'steerLeft',
  'steerRight',
  'throttle',
  'brake',
  'handbrake',
  'boost',
  'shiftUp',
  'shiftDown',
];

export const DEFAULT_TOUCH_LAYOUT = {
  opacity: 0.55,
  buttons: {
    steerLeft: { x: 0.085, y: 0.80, scale: 1.0 },
    steerRight: { x: 0.215, y: 0.80, scale: 1.0 },
    throttle: { x: 0.915, y: 0.80, scale: 1.0 },
    boost: { x: 0.915, y: 0.55, scale: 1.0 },
    brake: { x: 0.795, y: 0.82, scale: 1.0 },
    handbrake: { x: 0.795, y: 0.59, scale: 1.0 },
    shiftUp: { x: 0.695, y: 0.67, scale: 1.0 },
    shiftDown: { x: 0.695, y: 0.83, scale: 1.0 },
  },
};

const clamp = (v, lo, hi) => (Number.isFinite(v) ? (v < lo ? lo : v > hi ? hi : v) : lo);
const round3 = (v) => Math.round(v * 1000) / 1000;
const round2 = (v) => Math.round(v * 100) / 100;

export function clampTouchLayout(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hasNewButtons = src.buttons && typeof src.buttons === 'object';
  const legacyScale = !hasNewButtons && Number.isFinite(Number(src.scale))
    ? clamp(Number(src.scale), 0.7, 1.5)
    : null;

  const buttons = {};
  for (const key of TOUCH_BUTTON_KEYS) {
    const def = DEFAULT_TOUCH_LAYOUT.buttons[key];
    const b = hasNewButtons && src.buttons[key] && typeof src.buttons[key] === 'object'
      ? src.buttons[key]
      : {};
    const x = Number.isFinite(Number(b.x)) ? Number(b.x) : def.x;
    const y = Number.isFinite(Number(b.y)) ? Number(b.y) : def.y;
    const sc = Number.isFinite(Number(b.scale)) ? Number(b.scale) : (legacyScale ?? def.scale);
    buttons[key] = {
      x: round3(clamp(x, 0.03, 0.97)),
      y: round3(clamp(y, 0.08, 0.94)),
      scale: round2(clamp(sc, 0.7, 1.5)),
    };
  }

  const opacity = Number.isFinite(Number(src.opacity)) ? Number(src.opacity) : DEFAULT_TOUCH_LAYOUT.opacity;
  return {
    opacity: round2(clamp(opacity, 0.25, 1.0)),
    buttons,
  };
}

export const FPS_OPTIONS = [30, 60, 90, 120];
const clampSteerSens = (v) => round2(clamp(Number.isFinite(Number(v)) ? Number(v) : 1.0, 0.6, 1.6));
const clampFps = (v) => { const n = Number(v); return FPS_OPTIONS.includes(n) ? n : 120; };
const QUALITY_KEYS = ['auto', 'low', 'medium', 'high', 'ultra'];
const clampQuality = (v) => (QUALITY_KEYS.includes(v) ? v : 'auto');

export function detectQualityTier(gpuRenderer = '', isSoftware = false, isCoarse = false) {
  if (isSoftware) return 'low';
  const g = String(gpuRenderer || '');
  const cores = Number(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 0) || 0;
  const mem = Number(typeof navigator !== 'undefined' ? navigator.deviceMemory : 0) || 0;
  const dpr = Number(typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;

  // Qualcomm Adreno
  const adreno = g.match(/Adreno\s*(?:\(TM\)\s*)?(\d{3})/i);
  if (adreno) {
    const num = Number(adreno[1]);
    if (num >= 730) return 'ultra';
    if (num >= 640) return 'high';
    if (num >= 610) return 'medium';
    return 'low';
  }
  // ARM Immortalis / Mali
  if (/Immortalis|Mali-G(?:71[05]|72\d|92\d)/i.test(g)) return 'ultra';
  if (/Mali-G(?:7[6-9]|61\d|71\d|68|77|78)/i.test(g)) return 'high';
  if (/Mali-G(?:5[1-9]|6[1-7])/i.test(g)) return 'medium';
  if (/Mali-(?:T|4\d\d|G3\d)/i.test(g)) return 'low';
  // Samsung Xclipse (AMD RDNA mobile)
  if (/Xclipse\s*9[245]\d/i.test(g)) return 'ultra';
  if (/Xclipse/i.test(g)) return 'high';
  // Apple GPU (iOS masks chip name; use DPR/pointer/cores)
  if (/Apple\s*M\d/i.test(g)) return 'ultra';
  if (/Apple\s*GPU/i.test(g)) return !isCoarse ? 'ultra' : (dpr >= 3 ? 'high' : 'medium');
  // Desktop GPUs
  if (/RTX|RX\s*[6789]\d{3}|Radeon\s*PRO|Arc\s*[AB]\d/i.test(g)) return 'ultra';
  if (/GTX\s*(?:10|16)|RX\s*5\d{3}|Iris\s*(?:\(R\)\s*)?Xe|Radeon\s*[678]\d{2}M/i.test(g)) return 'high';
  if (/Intel.*(?:UHD|HD)\s*[456]|PowerVR/i.test(g)) return 'medium';

  // Hardware fallback
  if (mem >= 8 && cores >= 8) return isCoarse ? 'high' : 'ultra';
  if (mem >= 6 || cores >= 6) return 'high';
  if (mem >= 4 || cores >= 4) return 'medium';
  return isCoarse ? 'medium' : 'high';
}

export const DEFAULT_SETTINGS = {
  quality: 'auto',
  maxFps: 120,
  maxFpsVersion: 2,
  showFps: true,
  showFpsVersion: 2,
  aiDifficulty: 'pro',
  touchMode: 'auto',
  touchSteer: 'buttons',
  touchSteerSensitivity: 1.0,
  touchLayout: clampTouchLayout(DEFAULT_TOUCH_LAYOUT),
  assists: { abs: true, tcs: true, esc: true, autoShift: true, steerAssist: true },
  camera: 'chase',
  units: 'kmh',
  masterVolume: 0.7,
  sfxVolume: 0.85,
  timeOfDay: 'auto',
  weather: 'clear',
  selectedCar: 'rosso_gt',
  selectedTrack: 'coastal_gp',
  carColorOverride: null,
};

const clone = (o) => JSON.parse(JSON.stringify(o));

function mergeTouchLayout(prev, patch) {
  const base = clampTouchLayout(prev);
  if (!patch || typeof patch !== 'object') return base;
  const nextButtons = { ...base.buttons };
  if (patch.buttons && typeof patch.buttons === 'object') {
    for (const key of TOUCH_BUTTON_KEYS) {
      if (patch.buttons[key] && typeof patch.buttons[key] === 'object') {
        nextButtons[key] = { ...base.buttons[key], ...patch.buttons[key] };
      }
    }
  }
  return clampTouchLayout({
    opacity: patch.opacity !== undefined ? patch.opacity : base.opacity,
    buttons: nextButtons,
  });
}

class SettingsStore {
  constructor() {
    this.data = clone(DEFAULT_SETTINGS);
    this.listeners = new Set();
    this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (parsed && typeof parsed === 'object') {
        this.data = {
          ...clone(DEFAULT_SETTINGS),
          ...parsed,
          quality: clampQuality(parsed.quality),
          maxFps: parsed.maxFpsVersion >= 2 ? clampFps(parsed.maxFps) : 120,
          maxFpsVersion: 2,
          showFps: parsed.showFpsVersion >= 2 ? Boolean(parsed.showFps) : true,
          showFpsVersion: 2,
          touchSteerSensitivity: clampSteerSens(parsed.touchSteerSensitivity),
          touchLayout: clampTouchLayout(parsed.touchLayout),
          assists: { ...DEFAULT_SETTINGS.assists, ...(parsed.assists || {}) },
        };
      }
    } catch {
      // ignore storage errors
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // ignore storage errors
    }
  }

  get() {
    return this.data;
  }

  update(patch) {
    const { assists, touchLayout, touchSteerSensitivity, quality, maxFps, maxFpsVersion, showFps, showFpsVersion, ...rest } = patch;
    Object.assign(this.data, rest);
    if (quality !== undefined) this.data.quality = clampQuality(quality);
    if (maxFps !== undefined) {
      this.data.maxFps = clampFps(maxFps);
      this.data.maxFpsVersion = 2;
    }
    if (showFps !== undefined) {
      this.data.showFps = Boolean(showFps);
      this.data.showFpsVersion = 2;
    }
    if (touchSteerSensitivity !== undefined) {
      this.data.touchSteerSensitivity = clampSteerSens(touchSteerSensitivity);
    }
    if (assists) this.data.assists = { ...this.data.assists, ...assists };
    if (touchLayout) this.data.touchLayout = mergeTouchLayout(this.data.touchLayout, touchLayout);
    this.save();
    for (const cb of this.listeners) cb(this.data, patch);
  }

  onChange(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export const settings = new SettingsStore();

export const QUALITY_PRESETS = {
  low: { label: '低', pixelRatio: 1.0, minDpr: 0.85, targetLong: 1280, shadowSize: 0, shadowsEnabled: false, postMode: 'off', bloom: false, aa: false, sceneryDensity: 0.45 },
  medium: { label: '中', pixelRatio: 1.75, minDpr: 1.25, targetLong: 1600, shadowSize: 1024, shadowsEnabled: true, postMode: 'aa', bloom: false, aa: true, sceneryDensity: 0.75 },
  high: { label: '高', pixelRatio: 2.25, minDpr: 1.5, targetLong: 1920, shadowSize: 2048, shadowsEnabled: true, postMode: 'full', bloom: true, aa: true, sceneryDensity: 1.0 },
  ultra: { label: '极致', pixelRatio: 2.75, minDpr: 1.75, targetLong: 2560, shadowSize: 2048, shadowsEnabled: true, postMode: 'full', bloom: true, aa: true, sceneryDensity: 1.0 },
};
