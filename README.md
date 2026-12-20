# APEX · 极境竞速

基于 **Three.js r187 + Vite + 原生 ES Modules** 打造的浏览器 3D 模拟赛车游戏，内置自研 240Hz 刚体悬挂与联合滑移 Pacejka 轮胎物理引擎、WebAudio 实时合成音效与程序化 PBR 贴图。

## 核心特性

- **自研车辆物理引擎**（`src/vehicle/vehiclePhysics.js`）：240Hz 固定时间步 3D 刚体、四轮独立射线悬挂与防倾杆、联合滑移 Pacejka 轮胎模型、7 速双离合传动 + 起步离合 + LSD 限滑差速器、ABS / TCS / ESC / 转向辅助、空气下压力与车对车双圆碰撞。
- **3 条原创赛道**（`src/world/trackDefs.js`）：
  - **海岸大奖赛**（黄昏，4.08 km，14m 宽，海滨高速赛道）
  - **阿尔卑斯山脊**（正午，3.81 km，12m 宽，海拔落差与连续 S 弯）
  - **霓虹港湾**（夜晚，3.89 km，13m 宽，湿润反光都市街道赛）
- **3 款可驾驶车型**：Rosso GT、Nero GT3、Bianco Hyper，支持 3D 展厅转台赏车与车漆配色切换。
- **三种游戏模式**：
  - **大奖赛**：6 车同场发车、F1 式 5 红灯倒计时、AI 赛车线与超车避让
  - **计时赛**：挑战个人最快圈速纪录，30Hz 幽灵车实时对照
  - **自由驾驶**：无圈数限制，自由练习走线
- **视听效果**：ACESFilmic 色调映射、动态 Sky 与 PMREM 环境贴图、正午 / 黄昏 / 夜晚时段切换、晴 / 雨天气与湿地反光、HDR Bloom、速度模糊后处理、轮胎烟 / 草地扬尘 / 护栏火花 / 刹车痕、WebAudio 实时合成 V8 引擎与回火音效。
- **完整中文界面与触屏适配**：支持键盘、手柄（Gamepad API）与移动端触屏控制。

## 操作说明

| 按键 | 功能 |
| --- | --- |
| `W` / `↑` | 油门 |
| `S` / `↓` | 刹车 / 倒车 |
| `A` / `D` 或 `←` / `→` | 左 / 右转向（速度敏感） |
| `Space` | 手刹（漂移） |
| `E` / `Q` | 手动升挡 / 降挡 |
| `C` | 切换视角（追尾 / 车头盖 / 保险杠 / 座舱） |
| `B` | 按住后视 |
| `R` | 复位车辆至赛道中心 |
| `Esc` / `P` | 暂停菜单 |
| **手柄** | RT 油门、LT 刹车、左摇杆转向、RB/LB 换挡、A 手刹、B 切视角 |

## 开发与验证命令

```bash
npm install
npm run dev          # 启动本地开发服务器 (http://localhost:5173)
npm run build        # 构建生产包
npm run test:physics # 运行无头物理验证套件（7/7 PASS）
npm run check:tracks # 验证赛道几何与输出俯视高度图
```

### 调试参数

- `?autodrive`：跳过菜单，由 AI 自动驾驶玩家车辆
- `?track=<id>`：直接加载指定赛道（`coastal_gp` / `alpine_ridge` / `neon_harbor`）
- `?debug`：显示 `lil-gui` 物理调参面板、`stats.js` 与 `renderer.info` 性能数据

## 署名与授权

- **车辆模型**：Ferrari 458 Italia by **vicent091036**（CC-BY 4.0，来源 three.js 官方示例仓库）
- **贴图与音效**：全部由程序化 Canvas 2D 与 WebAudio 实时生成
