# 云顶之弈 S19 数据聚合站 · 初版 README

这是一个**纯静态、无需后端**的个人数据站：把 DataTFT（国服）、Tactics.tools、OP.GG 三个统计源与 TFT Labs 一个策展源合成一张共识榜，并给出跨服客观差异、家族→变体树与数据源证据链。

## 版本关系（先看）

- **攻略页 `index.html` 已刷新到 19.1c**：38 套阵容、365 条聚合纹章行、快照 **2026-12-10 16:54**。它与聚合三页不再有“19.1b vs 19.1c”的代差。
- **编辑器 `editor.html` 是赛季级 S19 数据，不随小版本刷新**。逐字段实测（编辑器 gamedata vs 19.1c 目录）：棋子 94=94（id、名称、费用、tftCode 0 差异）；装备 153 件共有项名称/key 0 差异（19.1c 多出的 32311/32312/32314 均为 `type2=remove` 的宝箱/打捞术，编辑器排除正确）；羁绊 49=49（key、名称、层级阈值 0 差异）；可解锁 32=32。
- 编辑器与 19.1c **唯一差异是 5 个羁绊的平衡描述文本**：大触打击乐（3 级 15→16 分贝、4 级混音加成 65%→50%）；离子火花（专属礼物 22%→25%）；五杀乐队（3 敌 30%→35%、4 敌 35%→40%）；K/DA（法力降低 10%→8%）；合成器浪潮（护盾 6 秒→4 秒、50%→40%）。按用户规则编辑器不随小版本刷新，**本轮保持字节不动**；这 5 处是已知且已记录的偏差。
- 聚合页内部仍有**源与源之间**的补丁差异：DataTFT 19.1c、OP.GG 19.1c、Tactics 19.1d、TFT Labs 19.1C（同 patch_family），页面继续打 `patch_mismatch` 并写出两边 patch。

## 本地怎么点开

双击 **`www/assets/start-local.cmd`**：校验 Python、自动挑端口（8787 被占则 8788…）、等页面真正返回 200 后再打开 `meta.html`；已有本站服务会直接复用。

> 不能直接双击 html：页面用 `fetch` 读取同源 `data/*.json`，`file://` 会被浏览器 CORS 拦截。手动启动：在本站根目录（含 `index.html` 与 `data/` 的 `www/`）执行 `python -m http.server 8787`，访问 `http://localhost:8787/meta.html`。

## 五个页面各回答什么

| 页面 | 回答的问题 |
|---|---|
| `index.html` | S19 攻略（已刷新 19.1c）：强势阵容、纹章筛选、棋子解锁 |
| `editor.html` | 阵容编辑器：拼棋盘、导出可导入码（赛季级数据，字节未动） |
| `meta.html` | 全球共识榜：三源百分位共识、分歧度、家族展开全部变体、适配强化、复制阵容码 |
| `diff.html` | 跨服客观差异：opgg 同源同口径各地区 Δ（region − global），不可比只并列 |
| `sources.html` | 数据源与口径：四源口径、pick_rate 语义、可比性闸门、留空与未采源 |

## 初版覆盖了什么

- **4 个源**：DataTFT（cn / emerald / 5d）、Tactics.tools（unspecified / diamond_plus / patch）、OP.GG（global / platinum_plus / 72h）、TFT Labs（策展，无率值）；OP.GG 另拆 15 个地区，me 因样本塌缩整区排除。
- 家族 **82** / 变体 **158** / UNCLASSIFIED **6**；共识榜 **63** 行；差异 **377** 条；强化 **273** 条。
- 数据快照：**2026-12-10 17:xx**（DataTFT 17:42 / Tactics 16:45 / OP.GG 17:10·分区 17:24 / TFT Labs 17:04），构建于 **2026-12-11 09:38**。数据为滚动窗口，跨日重抓数值与阵容集合会变。
- 海外阵容名统一显示 `源原文名（中文名）`（全角括号，原文与中文相同时不重复）；装备映射 94/94（100%），1390 个装备槽全部有本地图标与中文名。映射用 `equips16.5` + `equips16` 两套独立库 + `equips19`/本地图标双重校核（如 Rapid Firecannon→624 红霸符），`collector/catalog/item-key-bridge.json` 562 条桥梁保留可重跑。
- 每个变体提供 40 位阵容码复制：`02` + 逐棋子 `tftCode`（3 位 hex，按 roster 顺序去重）+ 补零至 30 位 + `TFTSet19`；最多 10 个唯一棋子，**只编码棋子**，不含装备/星级/站位。
- **码与棋子顺序有关**：28 组同棋子集合但顺序不同的变体产生 28 个不同码（0 组相同），同阵容在不同来源的码可能不同——这是预期行为，不是 bug。datatft 38 套生成码与源 `tftCode` 38/38 全等；**导入游戏后是否等价未经客户端验证**（本机无游戏客户端）。唯一棋子超过 10 个时无码，按钮置灰并给原因。

## 没覆盖 / 未做

- 未采源 7 个（MetaTFT、LoLCHESS.GG、DAK.GG、Mobalytics、TFTable、MaomiTFT，Riot API 可选未启用），见 `sources.html` 第 06 节；**不是全源覆盖**。
- TFT Labs 无率值，只进变体树；DataTFT 不公开 sample_size；Tactics/OP.GG 强化字段为空。
- Tactics 的 planner code 跨日不稳定（同 code 数值与套数会变），阵容身份以名称/主 C/主羁绊匹配，不把 code 当唯一键。
- 纹章榜因 19.1c 样本塌缩不发布。
- **尚未购买 ECS、未备案、未推 GitHub Pages**；本机采集的初版数据，非线上常驻。

## 重跑与更新

```bash
node collector/run_daily.mjs            # 全量：版本探测 → 适配器 → build → last_run.json
node collector/run_daily.mjs --dry-run  # 不联网：语法检查 + 本地 build
node collector/probe_version.mjs        # 只读版本探测；变化时输出 PATCH_CHANGED，退出码 2
node collector/build.mjs                # 只重建 www/data/*
```

部署、缓存、备案、定时任务与验收清单见 **`部署说明.md`**。