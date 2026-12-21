const STORAGE_KEY = 'apex_racing_settings_v1';

export const AI_DIFFICULTY_MULT = { rookie: 0.84, pro: 0.96, ace: 1.04 };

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

const clampSteerSens = (v) => round2(clamp(Number.isFinite(Number(v)) ? Number(v) : 1.0, 0.6, 1.6));

export const DEFAULT_SETTINGS = {
  quality: 'high',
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
    const { assists, touchLayout, touchSteerSensitivity, ...rest } = patch;
    Object.assign(this.data, rest);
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
  low: { label: '低', pixelRatio: 1.0, shadowSize: 0, shadowsEnabled: false, postMode: 'off', aa: false, sceneryDensity: 0.45 },
  medium: { label: '中', pixelRatio: 1.25, shadowSize: 1024, shadowsEnabled: true, postMode: 'partial', aa: false, sceneryDensity: 0.7 },
  high: { label: '高', pixelRatio: 1.5, shadowSize: 2048, shadowsEnabled: true, postMode: 'full', aa: true, sceneryDensity: 1.0 },
  ultra: { label: '极致', pixelRatio: 2.0, shadowSize: 4096, shadowsEnabled: true, postMode: 'full', aa: true, sceneryDensity: 1.0 },
};
