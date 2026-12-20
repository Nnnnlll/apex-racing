const STORAGE_KEY = 'apex_racing_settings_v1';

export const AI_DIFFICULTY_MULT = { rookie: 0.84, pro: 0.96, ace: 1.04 };

export const DEFAULT_SETTINGS = {
  quality: 'high',
  aiDifficulty: 'pro',
  touchMode: 'auto',
  touchSteer: 'buttons',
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
    if (patch.assists) {
      this.data.assists = { ...this.data.assists, ...patch.assists };
      const { assists, ...rest } = patch;
      Object.assign(this.data, rest);
    } else {
      Object.assign(this.data, patch);
    }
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
