---
name: physics-check
description: 调整《APEX · 极境竞速》车辆物理手感、漂移、碰撞或防翻车逻辑时使用。
---

# 物理调优与回归检查规范（目标路径：`.agents/skills/physics-check/SKILL.md`）

## 何时使用
仅在修改驾驶手感、漂移特性、碰撞响应、翻车/弹跳问题，或编辑 `src/vehicle/`、`src/world/trackMath.js` 时读取本文件。

## 涉及的核心文件
- `src/vehicle/vehiclePhysics.js` — 车辆动力学、抓地力与碰撞核心逻辑
- `src/vehicle/carSpecs.js` — 车辆性能参数
- `src/core/loop.js` — 固定步长与主循环更新
- `src/world/trackMath.js` — 赛道几何与边界碰撞计算
- `scripts/physicsTest.mjs` — 物理回归测试脚本

## 调优原则与重点关注项
1. **小步调参，不推倒重写**：改动前先说明要调哪些参数、预计对手感有什么影响，经确认再改。
2. **保留可控漂移基础**：维持现有的轮胎侧向抓地力曲线、偏航阻尼与低速纵向牵引力平衡，避免低速打滑或高速瞬间甩尾失控。
3. **重点攻克项**
   - **防翻车 / 防弹飞**：高速过弯、压路肩或撞击时，车身姿态需稳定，不出现莫名翻车或异常弹跳。
   - **护栏碰撞**：撞击或贴擦护栏时平滑减速/滑出，不穿模、不卡死在墙体中。

## 改完必做验证
- 运行 `node scripts/physicsTest.mjs`，确保全部测试通过。
- 输出简短的“改了什么参数 + 测试结果 + 建议在手机上重点试跑哪段路/什么动作”。
