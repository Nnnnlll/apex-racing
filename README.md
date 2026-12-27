# APEX · 极境竞速

基于 **Three.js r187 + Vite + 原生 ES Modules** 打造的**移动端横屏优先（120 FPS）** 3D 拟真街机赛车游戏（Simcade），内置 240Hz 刚体悬挂与联合滑移 Pacejka 轮胎物理、CC0 摄影级地表 PBR 材质管线、WebAudio 实时合成音效与免服务器单文件离线 HTML 支持。

## 核心特性

- **自研 Simcade 车辆物理引擎**（`src/vehicle/vehiclePhysics.js`）：240Hz 固定时间步 3D 刚体、四轮独立射线悬挂与防倾杆、联合滑移 Pacejka 轮胎模型、分速段可控漂移包络、7 速双离合传动 + LSD 限滑差速器、ABS / TCS / ESC / 转向辅助、空气下压力与车对车双圆碰撞。
- **摄影级 CC0 PBR 地表与光影管线**（`public/textures/`、`src/world/`、`src/render/`）：
  - **风化粗颗粒沥青赛道**：1024 真实法线与粗糙度贴图、4.5m 物理铺设尺度、2-Tap 旋转双尺度防重复采样，以及赛车走线（Racing Groove）胎胶微反光带。
  - **自然草地与砂石缓冲区**：草地近远景双频防瓷砖采样（`25m–80m` 平滑过渡）、砂石缓冲区法线起伏、缓冲区至草皮 `1.2m` 噪声咬合过渡，以及单 Draw Call `InstancedMesh` 路边 3D 交叉草簇（65m 距离平滑淡出剔除）。
  - **全画质移动端保真**：手机与桌面端全档位统一启用完整 PBR 法线/粗糙度与最高 16× 各向异性过滤，配合动态 Sky、PMREM 环境反射、ACESFilmic 色调映射与克制 HDR Bloom。
- **3 条原创赛道**（`src/world/trackDefs.js`）：
  - **海岸大奖赛**（黄昏 / 正午，4.08 km，14m 宽，阳光海滨高速赛道）
  - **阿尔卑斯山脊**（正午，3.81 km，12m 宽，海拔落差与连续 S 弯）
  - **霓虹港湾**（夜晚，3.89 km，13m 宽，湿润反光都市街道赛）
- **3 款差异化调校车型**：Rosso GT、Nero GT3、Bianco Hyper，支持 3D 展厅转台赏车与车漆换色。
- **丰富赛事模式与移动端触控**：大奖赛、淘汰赛、计时赛（30Hz 幽灵车）、自由驾驶；支持独立左右方向键（拇指滑过无缝切换）、8 键全屏自由拖拽缩放布局编辑器、键盘与手柄（Gamepad API）。
- **单文件离线畅玩**：通过 `node scripts/packOffline.mjs` 一键导出 `apex-racing-offline.html`（≤ 5.5 MB），完整内联车模、Draco WASM 与 PBR WebP 贴图，兼容手机 `file://` 与安卓 `content://` 直接打开。

## 操作说明

| 按键 | 功能 |
| --- | --- |
| `W` / `↑` | 油门 |
| `S` / `↓` | 刹车 / 倒车 |
| `A` / `D` 或 `←` / `→` | 左 / 右转向（速度敏感） |
| `Space` | 手刹（起漂 / 控角） |
| `Shift` | ERS 氮气加速 |
| `E` / `Q` | 手动升挡 / 降挡 |
| `C` | 切换视角（追尾 / 车头盖 / 保险杠 / 座舱） |
| `B` | 按住后视 |
| `R` | 复位车辆至赛道中心 |
| `Esc` / `P` | 暂停菜单 |
| **触屏 / 手柄** | 全中文触控 HUD（支持自定义拖拽布局与转向灵敏度 `0.6x–1.6x`）及标准手柄映射 |

## 开发、验证与离线打包命令

```bash
npm install
npm run dev                  # 启动本地开发服务器
npm run build                # 构建生产包 (dist/)
npm run test:physics         # 运行无头物理回归测试套件 (12/12 PASS)
npm run check:tracks         # 验证赛道几何、路肩坡度与俯视高度图
node scripts/packOffline.mjs # 生成手机免服务器单文件 apex-racing-offline.html (≤ 5.5 MB)
```

### 调试参数

- `?autodrive`：跳过菜单，由 AI 自动驾驶玩家车辆
- `?touch=1`：强制开启移动端触控 HUD 布局
- `?track=<id>`：直接加载指定赛道（`coastal_gp` / `alpine_ridge` / `neon_harbor`）
- `?time=<noon|dusk|night>` / `?weather=<clear|rain>` / `?quality=<low|medium|high|ultra>`：指定时段、天气与画质档位
- `?debug`：显示 `lil-gui` 物理调参面板、`stats.js` 与 `renderer.info` 性能数据

## 署名与授权

- **车辆 3D 模型**：Ferrari 458 Italia by **vicent091036**（CC-BY 4.0，来源 three.js 官方示例仓库）
- **地表摄影级 PBR 贴图**（Poly Haven，**CC0 1.0 Public Domain**）：
  - `asphalt_pit_lane` & `stadium_limestone_gravel_floor` by **Dimitrios Savva**
  - `grass_ground` by **Charlotte Baglioni**
- **标识贴花与音频**：路肩、广告牌、制动牌、草簇贴图与 V8 引擎/轮胎音效由 Canvas 2D 与 WebAudio 实时生成
