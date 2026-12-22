# TFT S19 多源聚合攻略站（tft-rowlet-guide）

纯静态、零构建、零外部 CDN/字体的云顶之弈（TFT）S19 攻略与多源聚合站。每日从 7 个数据源采集并归一化 → 家族聚类 → 加权共识 → 拆分为按需加载的静态 JSON，直接由 Nginx 托管。

> 本仓库仅保存**核心代码、配置与静态资源**，不含原始抓包缓存（`collector/raw/`）、本地数据库（`collector/tft.db`）、预压缩产物（`*.gz`）、大体积二进制（`*.exe` / `*.zip`）以及任何服务器凭据或 IP。

---

## 目录结构

```text
.
├─ www/                  # 最新主力前端（六边形棋盘风格）
│  ├─ index.html         # 阵容共识榜（首屏仅加载最小 JSON）
│  ├─ items.html         # 装备查询（已穿 1–2 件补第 3 件，按英雄懒加载）
│  ├─ diff.html          # 跨服风向与客观差异（OP.GG 15 区 Δ）
│  ├─ emblems.html       # 转职 / 纹章推荐
│  ├─ augments.html      # 强化符文统计
│  ├─ opening.html       # 开局树与过渡路径
│  ├─ mechanics.html     # 赛季机制速查
│  ├─ patches.html       # 补丁更新说明
│  ├─ smeech.html        # 专项攻略页
│  ├─ editor.html        # S19 阵容编辑器（导出阵容码）
│  ├─ sources.html       # 数据源、口径说明与未接入平台登记
│  ├─ meta.html          # 历史聚合入口兼容页
│  ├─ assets/            # 样式、脚本与本地/海外图标
│  └─ data/              # 构建产物 JSON（consensus / families / unit-items 等）
├─ collector/            # Node 采集与构建引擎（零 npm 依赖，使用 Node 24 内置 node:sqlite）
│  ├─ run_daily.mjs      # 每日全量采集入口
│  ├─ probe_version.mjs  # 每小时版本探针（退出码 0/1/2）
│  ├─ ingest.mjs         # 归一化与入库
│  ├─ mapping.mjs        # 棋子 / 羁绊 / 装备键映射
│  ├─ family.mjs         # 家族 → 变体聚类
│  ├─ consensus.mjs      # 加权共识计算
│  ├─ divergence.mjs     # 跨服客观差异
│  ├─ derive.mjs         # 派生数据构建
│  ├─ build.mjs          # 输出 www/data/*
│  ├─ build_unit_items.mjs # 生成装备查询按英雄拆分载荷
│  ├─ opening_tree.mjs   # 开局树构建
│  ├─ augment_registry.mjs # 强化符文注册与中文名映射
│  ├─ split.mjs          # 载荷拆分与 .gz 预压缩（部署时执行）
│  ├─ adapters/          # 各平台适配器（datatft/tactics/opgg/metatft/tftlabs/lolchess/tftacademy/patch_notes）
│  ├─ catalog/           # 目录与桥梁映射（含 item-key-bridge.json）
│  ├─ guide/             # 攻略与纹章页生成脚本
│  └─ normalized/        # 各源归一化快照
├─ nginx-tft.conf        # Nginx 站点配置模板（gzip_static、缓存策略与安全头）
├─ tft-s18-guide/        # 早期独立攻略页与编辑器存档
├─ tft-ui-demos/         # 四套 UI 风格 Demo（broadcast / lineup / hexboard / swiss）
├─ tft评分体系/           # Python 评分体系源码、配置、样例与设计文档
└─ sync_gdrive.sh        # 可选 Google Drive 备份脚本（凭据走环境变量）
```

---

## 数据源与当前口径（补丁 `19.2`）

基于仓库当前 `www/data/manifest.json`（构建时间 `2026-12-22T03:31:42Z`）：**333 条观测 / 114 个家族 / 74 套进共识主榜 / `unmapped_units = 0`、`unmapped_traits = 0`、`unmapped_items = 0`**。

| 数据源 | 类型 | 观测数 | 口径说明 |
|---|---|---:|---|
| **DataTFT** | 统计源 | 41 | 国服 · 翡翠+ · 滚动 5 天（不公开 `sample_size`） |
| **Tactics.tools** | 统计源 | 34 | 外服 · 钻石+ · 当前补丁累计 |
| **OP.GG** | 统计源 | 42 | 全球 · 铂金+ · 近 72h（另拆 15 个地区做同口径 Δ） |
| **MetaTFT** | 统计源 | 68 | 外服 · 钻石+ · 近 2 天 |
| **TFT Labs** | 策展源 | 51 | 无率值，仅进家族 → 变体树 |
| **LoLCHESS** | 策展源 | 40 | 韩服策展，无率值 |
| **TFT Academy** | 策展源 | 57 | 全球策展，无率值 |

未接入平台（已登记于 `collector/sources.yaml` 的 `not_consumed`）：Mobalytics、DAK.GG、Riot API、TFTable、MaomiTFT 等，遵循数据诚信与反爬边界，不做绕过。

### 数据诚信原则

- 不公开样本量的平台标记「不公开」，不估算。
- 跨段位/跨时间窗口径只并排展示，不硬算差值。
- 不伪造缺失字段（如 OP.GG 两件套统计），不搬运外部攻略正文。
- 阵容码按棋子顺序编码（`02` + 逐棋子 3 位 hex + 补零 + `TFTSet19`），仅含棋子不含装备/星级/站位。

---

## 本地运行

### 1. 静态预览前端

页面通过 `fetch` 读取同源 `data/*.json`，不能直接用 `file://` 打开：

```bash
cd www
python3 -m http.server 8000
# 浏览器访问 http://localhost:8000/
```

### 2. 采集与构建（Node 24）

采集链无 npm 依赖，使用 Node 24 内置 `node:sqlite`。建议先用 `--dry-run` 验证：

```bash
node collector/run_daily.mjs --dry-run   # 不联网：语法检查 + 本地 build
node collector/probe_version.mjs         # 版本探针（0=无变化, 2=PATCH_CHANGED, 1=失败）
node collector/build.mjs                 # 仅重建 www/data/*
node collector/split.mjs --gzip          # 拆分载荷并生成 .gz（供 nginx gzip_static 使用）
```

> 运行真实采集 `node collector/run_daily.mjs` 会联网抓取并更新本地 `collector/raw/`、`collector/tft.db` 与 `www/data/`，请按需备份后再执行。

---

## 部署要点（Nginx）

1. 将 `www/` 部署到 Web 根目录（如 `/var/www/tft`），`collector/` 与配置文件放在 Web 根之外。
2. 部署 `nginx-tft.conf` 到 `/etc/nginx/conf.d/tft.conf`，将 `server_name` 替换为你的域名或 `_`，执行：
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```
3. **预压缩说明**：仓库不再提交 `*.gz`。同步前端或更新数据后，务必在服务器上执行：
   ```bash
   node collector/split.mjs --gzip
   ```
   防止 `gzip_static on` 返回旧的预压缩文件。
4. 定时任务建议（低配服务器示例）：
   - 每日 12:00 全量采集：`node --max-old-space-size=384 collector/run_daily.mjs --prune`
   - 每小时整点调用 `collector/probe_version.mjs`，仅退出码为 `2`（`PATCH_CHANGED`）时触发额外重采。

---

## 其他子模块

- **`tft-s18-guide/`**：早期攻略页与编辑器存档（含 `.nojekyll`）。
- **`tft-ui-demos/`**：四套视觉风格原型（`a-broadcast`、`b-lineup`、`c-hexboard`、`d-swiss`）。
- **`tft评分体系/`**：独立的 Python 赛后/实时评分原型（`scoring_core.py`、`tft_scorer.py`、`realtime.py`、`postmatch.py`）与配置、样例、设计文档。
- **`sync_gdrive.sh`**：基于 `rclone` 的备份脚本，OAuth 凭据通过环境变量（`GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET`）传入，不写入仓库。
