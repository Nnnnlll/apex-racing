export const CAR_SPECS = [
  {
    id: 'rosso_gt',
    name: 'Rosso GT',
    subtitle: '公路超跑',
    description: '均衡的 V8 中置后驱公路超跑，转向锐利、易于掌控。',
    color: '#c81d25',
    accentColor: '#e8e8e8',
    palette: ['#c81d25', '#d97706', '#1e40af', '#0f766e', '#e5e7eb', '#18181b'],
    mass: 1480, powerPS: 570, torqueScale: 1.0, ClA: 0.8, CdA: 0.72, grip: 1.0, shiftTime: 0.12,
    brakeScale: 1.0, rearGripBias: 0.95, steerQuick: 1.02, trailRotate: 1.0,
    stats: { speed: 82, accel: 78, handling: 74, braking: 76, downforce: 42 },
    specsText: { weight: '1,480 kg', power: '570 PS', layout: 'MR / RWD', gearbox: '7速双离合' },
  },
  {
    id: 'nero_gt3',
    name: 'Nero GT3',
    subtitle: '赛道竞速',
    description: '极高空气下压力与赛事光头胎抓地力，弯道速度冠绝全场。',
    color: '#17191c',
    accentColor: '#f97316',
    palette: ['#17191c', '#ea580c', '#dc2626', '#2563eb', '#16a34a', '#d4d4d8'],
    mass: 1300, powerPS: 600, torqueScale: 1.05, ClA: 2.6, CdA: 0.85, grip: 1.18, shiftTime: 0.06,
    brakeScale: 1.15, rearGripBias: 0.99, steerQuick: 1.10, trailRotate: 0.85,
    stats: { speed: 78, accel: 86, handling: 98, braking: 96, downforce: 96 },
    specsText: { weight: '1,300 kg', power: '600 PS', layout: 'MR / RWD', gearbox: '7速序列式' },
  },
  {
    id: 'bianco_hyper',
    name: 'Bianco Hyper',
    subtitle: '极限超跑',
    description: '800 匹狂暴动力搭配轻量车身，直道加速令人窒息。',
    color: '#f0efe9',
    accentColor: '#e63926',
    palette: ['#f0efe9', '#b91c1c', '#ca8a04', '#0f172a', '#0369a1', '#3f3f46'],
    mass: 1400, powerPS: 800, torqueScale: 1.4, ClA: 1.8, CdA: 0.76, grip: 1.12, shiftTime: 0.09,
    brakeScale: 1.10, rearGripBias: 0.93, steerQuick: 1.06, trailRotate: 1.12,
    stats: { speed: 98, accel: 97, handling: 88, braking: 90, downforce: 78 },
    specsText: { weight: '1,400 kg', power: '800 PS', layout: 'MR / RWD', gearbox: '7速赛用DCT' },
  },
];

export const AI_DRIVERS = [
  { name: '林锐', color: '#f59e0b', carId: 'nero_gt3', skill: 0.99 },
  { name: 'L. Rossi', color: '#2563eb', carId: 'bianco_hyper', skill: 0.97 },
  { name: '佐藤翔', color: '#10b981', carId: 'rosso_gt', skill: 0.95 },
  { name: 'M. Weber', color: '#e5e7eb', carId: 'nero_gt3', skill: 0.94 },
  { name: '陈羽', color: '#dc2626', carId: 'rosso_gt', skill: 0.92 },
];

export function getCarSpec(id) {
  return CAR_SPECS.find((c) => c.id === id) || CAR_SPECS[0];
}
