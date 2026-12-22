# 全球 TFT 数据聚合站 · 初版数据契约 v1

所有会话必须遵守本文件。它是唯一 schema 来源，不要各自发明字段名。
主会话负责方案/调度/验收，实现由各子会话完成。

## 0. 目录与归属（避免并行写冲突）

站点根：`D:\opencode_prj\日常工作\tft-site-v2\`

| 路径 | 归属 | 说明 |
|---|---|---|
| `collector\CONTRACT.md` | 主会话 | 本文件，只读 |
| `collector\adapters\datatft.mjs` | A | DataTFT 适配器 |
| `collector\raw\datatft\` | A | 原始快照 |
| `collector\catalog\` | A | 棋子/羁绊/装备目录 + chessId↔tftCode 映射 |
| `collector\families.datatft.json` | A | DataTFT 侧家族草稿 |
| `collector\adapters\tactics.mjs` / `opgg.mjs` / `tftlabs.mjs` | B | 海外适配器 |
| `collector\raw\tactics\` / `raw\opgg\` / `raw\tftlabs\` | B | 原始快照 |
| `collector\sources.overseas.yaml` | B | 海外源口径登记 |
| `collector\normalize.mjs` `family.mjs` `consensus.mjs` `divergence.mjs` `build.mjs` | C | 引擎 |
| `collector\sources.yaml` | C | 合并 A/B 登记 + 源权重 |
| `www\` | C | 上传即用根 |
| `verify\` | D | 验收证据 |

中间日志/报告放 `D:\opencode_prj\日常工作\.scratch\tft-meta-work\<a|b|c|d>\`。
**只写自己归属的路径**，需要别人的产物就读，不要改。

## 1. observation 行（归一化后的最小单位）

每条 = 一个源、一个口径下、一套阵容的一次观测。

```json
{
  "source": "datatft",
  "source_comp_id": "16346",
  "source_comp_name": "源声明的阵容名，原样保留",
  "family_id": "F001",
  "variant_id": "F001-V03",
  "set": 19,
  "patch": "19.1b",
  "patch_family": "19.1",
  "region": "cn",
  "tier": "emerald",
  "cohort": "all",
  "queue": "ranked",
  "window": "5d",
  "sample_size": 12345,
  "ci": null,
  "metrics": {
    "avg_place": 4.21,
    "top4_rate": 51.2,
    "win_rate": 12.1,
    "pick_rate": 3.4
  },
  "roster": [
    {"chessId": 919103, "unit_key": "TFT19_Ahri", "name": "阿狸", "cost": 4, "star": 2, "items": ["装备名"]}
  ],
  "traits": [{"key": "DA_19_Guardian", "name": "护卫", "count": 6}],
  "augments": [{"name": "强化名", "stage": "3-2", "class": "战力"}],
  "snapshot_at": "2026-12-10T18:00:00+08:00",
  "source_url": "https://...",
  "flags": ["low_sample", "anomaly", "truncated"]
}
```

### 字段纪律
- `source` 枚举：`datatft` / `tactics` / `opgg` / `tftlabs`。
- `region`：`cn`（国服）/ `global` / `kr` / `na` / `euw` / `eune` / `br` / `jp` …；**源没明示就写 `unspecified`，不要猜**。
- `tier`：`all` / `iron` … `challenger`；带 `+` 语义的写 `emerald_plus` 这种形式并在口径登记里说明。
- `cohort`（第六维）：`all` / `high_elo` / `challenger` / `otp`；源没有这个维度就 `null`，**国内源没有的维度留空，不代填**。
- `queue`：`ranked` / `double_up` / `null`（可空行属性）。
- `window`：`24h` / `5d` / `72h` / `7d` / `patch`；照抄源口径，不要换算成别的。
- `sample_size` / `ci`：**必填但可为 null**。源不公开样本量就写 `null` 并在口径登记里注明"不公开"，**绝不估算填数**。
- `metrics` 单位统一：`avg_place` 为名次（越小越好，保留 2 位）；`top4_rate` / `win_rate` / `pick_rate` 为**百分数值**（51.2 表示 51.2%）。
  - DataTFT 的 `playRate/top4/won` **已经是百分数**，不要再乘 100。
  - 海外源若是 0–1 小数，必须乘 100 并在适配器里写明换算；**换算前先实测确认单位**。
  - 源没有的指标写 `null`，不要用别的指标顶替（例如 Win Share ≠ win_rate）。
- `flags`：`low_sample`（样本低于阈值）、`anomaly`（如 pick≈0 但 place≈1）、`truncated`（源结果被截断）、`unclassified`。
- 缺任何字段一律 `null` + 在报告里说明，**禁止编造、禁止静默猜测、禁止丢弃**。拿不准的进"其他/未分类"并给原因。

## 2. 家族 → 变体 两层身份

- **家族** = 主 C + 主羁绊/壳（例：阿狸 + 六护卫 → `阿狸护卫 Flex`）。
- **变体** = 完整棋盘 / 装备 / 等级 / 站位不同的具体构筑。
- 家族 key 优先用**源声明字段**（如 MaomiTFT 的 `mainCarry + "::" + traitApi`、TFTable 的 comp slug）。**客户端不重算前缀**，否则命名漂移、同类不合并。
- 显示名：中文用 DataTFT 目录名（`h5data19` 的 `heros19/races19/jobs19`）；海外源保留原文名 + 一个自己的中文短名。
- 对不上任何家族的观测 → `family_id: "UNCLASSIFIED"`，单独桶展示，**绝不硬合并**。
- 不锁 36 套。初版目标 20–30 家族、各挂 2–5 变体，但**按真实数据来，不凑数**；实际多少就报多少。
- 二级菜单列全部变体，按样本量排序，不丢变体。

## 3. 共识榜算法

1. **源内百分位**：同一 source+口径内，按 `avg_place` 升序算 percentile（0–100，越高越强）。用百分位而非原始值，对异常值更稳健。
2. **加权中位数**：跨源取加权中位数得 `consensus_score`。源权重 = 段位匹配度 × 新鲜度 × 稳定性，权重值写进 `sources.yaml` 可调，**不要在代码里硬编码魔法数而不记录**。
3. **分歧度** `divergence` = 各源 percentile 的 max − min，同时给出 min/max 对应的源名。分歧本身是产品价值，要展示，不要抹平。
4. **小样本闸门**：`sample_size < 50` 或 `pick_rate` 极低（DataTFT 中位数可能只有 0.1%）→ 打 `low_sample`，**默认排除出榜**，前端给开关可显示。
5. **异常值防护**：`pick_rate ≈ 0` 但 `avg_place ≈ 1` / `top4_rate ≈ 96` 这类行打 `anomaly`，不参与排名，如实标注。
6. 只有 1 个源覆盖的家族：`consensus_score` 照算但必须标 `single_source`，前端明示"仅 1 源，无共识"。

## 4. 跨服差异榜算法

- **`region` 是差异榜的分组维度，不是闸门项**（跨服的前提就是 region 不同）。两边 region 必须显式标注。
- **可比性闸门（硬规则）**：`set` / `patch_family` / `tier` / `window` / `cohort` / `queue` 任一不可比 → **不出差值**，只并列展示两边数值 + 不可比原因。
- **`patch` 不同但 `patch_family` 相同**：闸门放行，但每行必须打 `patch_mismatch` 标记并显式写出两边 patch（实测 tactics=19.1d，datatft/opgg=19.1c，tftlabs=19.1C）。
- **差异榜主口径 = 同源同口径按 region 拆**（首选 OP.GG：固定 tier/window/queue，只变 region）。这样除 region 外全可比，Δ 才站得住。跨源跨口径（如 datatft cn/emerald/5d vs opgg global/platinum_plus/72h）**只并列、不出 Δ**，并写明不可比原因。
- 差值只写**客观差值 + 单位 + 口径 + 样本**，例：`Δ前四率 = +3.2 个百分点（opgg kr/platinum_plus/72h, n=… vs opgg na/platinum_plus/72h, n=…）`。
- **禁倾向词**：不写"欧美超前""国服未起""兴起""理解领先""版本答案"等。国服某阵容胜率更高这类事实可以写，但必须带口径与样本。
- 国内没有的维度：留空 + 标"该源未提供"。

## 5. 强化（augment）

- 只回答"**这套阵容适合哪些强化**"，分类：`经济` / `装备` / `战力` / `羁绊` / `英雄` / `特殊`，附阶段标签（`2-1` / `3-2` / `4-2` …）。
- **不做强化胜率排名**（Riot 赛后接口只有最终选中、无三选一备选，跨站差异最大，强排名会造假精度）。
- 源没给强化数据就留空并标注，不要从别处推断填充。

## 6. 前端硬约束

- **零第三方直连**。页面只读同源 `www/data/*.json`。datatft 有 Origin 白名单（ github.io / null Origin 必 403），其他站有限流反爬，前端直连这条路已排除，别再试。
- **零外部请求**：图标全部本地化（复用 `www/assets/`，550 个）。海外源棋子若本地无图标，按 `chessId↔unit_key` 映射复用；映射不上就用文字名 + 费用色占位块，**不要外链 CDN**。
- 设计系统沿用现有两页的"纸上作战室"浅色 token：底 `#f4f0e6`、卡片 `#fdfbf5`、唯一强调色玉青 `#0f6b58`、墨色三级文字、发丝线分层。新页必须与 `index.html`/`editor.html` 看起来是同一个产品。
- 现有 `index.html` / `editor.html` / `assets/` / `download/GameShot.exe` / `favicon.ico` **原样复制、字节不改**（只允许在新页里加互链入口；若要改旧页导航，单独报告并说明改了什么）。
- 移动端 390×844 可用。

## 7. 内容纪律

- 源站攻略行文（DataTFT 的 `core/open/earlyDesc/midDesc/finalDesc`、`tips[].description`，海外站的攻略段落）**只读来理解，不得抄录或近似复述进产出物**。
- 产出只用结构化条件与数值 + 自己的归纳，并外链回原站。
- 例外：`unlockDesc` 属游戏机制规则文本，可原样展示但需署名来源；攻略页已有的"开局定阵信号"（≤30 字自己的归纳）沿用。
- 页脚必须注明：数据源、接口/页面、快照时间、口径（set/patch/region/tier/window/cohort/queue）、样本量可得性、"未收录原文"声明。
- 缺标注处如实留空，不代填。

## 8. 采集纪律

- **只有 A 会话可以碰 `api.datatft.com`**。B/C/D 一律用 A 落盘的缓存与快照。同一出口 IP 共享限流预算。
- DataTFT 遇 `{"code":42000,...}` **立即全停**，最多隔 60s 单探一次，连续 2 次仍封就停下报告。不要重试轰炸（会延长封禁，实测持续 35+ 分钟）。
- 串行 + 间隔（默认 ≥0.4s，预算 ~150 请求；效率优先，但保留"遇封禁立即停"底线）。静态资源（`www.datatft.com/assets/*`、`desktop-shell.json`）不受限流影响。
- 大文件下载用后台 + 长超时（`--max-time 300 --retry`），单条前台 curl 不要阻塞 >60s；下完做完整性校验。
- 浏览器：**不要驱动内置浏览器**（多会话互相打断，且视口可能恒 0×0）。需要渲染时自起 headless Chrome + CDP，用各自独立的 `--user-data-dir`（放自己的 scratch 子目录）。
- 每日 12:00（北京时间）全量一次 + 补丁日额外触发；版本探测每小时只读版本号。初版交付可 cron 的脚本 + 部署说明里的 cron 示例，不做常驻服务。
- 任务结束前**停掉自己启动的全部后台进程**（http.server / headless Chrome / python），含上一轮残留。

## 9. 验收口径（D 会话用，C 会话自检也照这个）

- 数据一致性：`consensus.json` / `families.json` / `divergence.json` 行数与覆盖双向 diff；ID↔名称双向核对。
- 抽样回源核对：至少 5 行数值与源站/源快照逐字段一致。
- 可比性闸门：构造不可比样本，验证确实不出差值。
- 小样本分级：验证 `low_sample` 默认被排除、开关可显示。
- 零外部请求：headless 抓全部网络请求，除同源外必须为 0。
- 交互：筛选、家族二级菜单、排序、开关、移动端；控制台无错。
- 内容纪律：抽查无源站攻略原文泄漏。
- **报告必须按产物核实**：数文件、跑覆盖率、双向 diff。不要采信自述数字。

## 10. 初版实测口径与源定位（2026-12-10，主会话核实后追加，优先级高于前文冲突处）

### 10.1 四源实测口径

| source | 观测数 | patch | region | tier | window | sample_size | 四项 metrics |
|---|---:|---|---|---|---|---|---|
| datatft | 38 | 19.1c | cn | emerald | 5d | 全 null | 全有 |
| tactics | 39 | 19.1d | unspecified | diamond_plus | null | 2–2633 | 全有 |
| opgg | 36 | 19.1c | global | platinum_plus | 72h | 1540–96581 | 全有 |
| tftlabs | 51 | 19.1C | unspecified | null（字母梯度） | null | 全 null | **全 null** |

合计 164 条观测。

### 10.2 源定位（硬规则）
- **tftlabs 是策展源，不是统计源**：51 套只有棋盘（星级/装备/站位）+ 字母梯度（OP/S/A/B/C），无任何率值。
  → **只进家族→变体树**（贡献变体丰富度），**不进共识榜、不进差异榜**。字母梯度**不得当 tier**，可作 `curated_tier` 单独字段展示。
- **opgg 是跨服差异榜的主口径源**：支持按 region 拆且 tier/window 可固定，是唯一能做到"除 region 外全可比"的源。
- **datatft 是国服唯一源**，`sample_size` 不公开，小样本闸门只能用 `pick_rate` 代理，且该代理依赖 §10.3 的语义定案。

### 10.3 `pick_rate` 语义必须实测定案（阻塞级）
主会话实测各源 `pick_rate` 总和：**datatft 4.01% / tactics 58.22% / opgg 83.76%**。差 20 倍，说明三者语义很可能不同。
- 旧结论"datatft `playRate` 已是百分数值（0.03 = 0.03%）"**存疑，必须对照站点 DOM 显示值重新核实**。
- B 已实测 tactics/opgg 卡片上的 "Play Rate / Pick rate" 显示为**每局平均人数**（≈8×board 份额），并换算成份额百分比。
- **datatft 的 `playRate` 到底是份额百分比、每局平均人数、还是别的分母，必须用站点显示文本逐值对照定案**，不能沿用旧记忆。
- 定案前**不要**把 datatft 的 pick_rate 与海外源直接比较或合并排名。定案后在 `sources.yaml` 写明语义、分母、换算式与证据。
- 若语义确实不同且无法换算对齐：`pick_rate` 保留各源原语义 + 新增 `pick_rate_basis` 字段说明，**跨源 pick 对比一律不出 Δ**。

### 10.4 单位/羁绊映射（C 的任务）
- `unit_key` 三套命名：datatft/tactics/opgg 用 `DA_*19`（tactics 78/81、opgg 84/86 直接命中 A 的 catalog）；**tftlabs 用 Riot championKey（如 `NunuWillump`/`Shyvana`/`Jinx`），0/95 命中**，必须建映射表。
- 映射不上的单位进 `unmapped_units` 清单，前端用文字名 + 费用色占位块，**不外链 CDN、不猜**。
- `traits`：datatft/tactics/tftlabs 用 `DA_*19` key，**opgg 用英文名**（Arcanist/Choreographer/Hyperpop/Juggernaut/Beach Pop）。需建 英文↔key↔中文 三向映射（`raw/tactics/set190_traits_units.json` 可能有英文名对照）。
- 图标：本地已有 550 个（datatft chessId 命名）+ B 下载的 `icons-overseas/`（94 units / 36 items，缺 2 units + 15 items）。C 合并进 `www/assets/`，缺失用占位。

### 10.5 家族聚类是 C 的核心任务
- **A 的 `families.datatft.json` 是 38 个家族各挂 1 变体，等于没聚合**（按 carry+主羁绊分组后仍 38 组）。它只是**源侧输入**，不是最终家族树。
- B 三源 `family_id` 全 null。
- **C 必须对 164 条观测做跨源聚类**：家族 = 主 C + 主羁绊/壳，同族不同棋盘/装备/等级/站位 = 变体。目标 20–40 家族、多数家族挂 ≥2 变体（**按真实数据，不凑数**）。
- 聚类依据优先级：源声明字段 > 主 C 单位 key > 主羁绊 key > 棋盘重合度。**客户端不重算源声明的命名前缀**。
- 对不上的进 `UNCLASSIFIED` 桶，绝不硬合并。聚类规则与阈值写进 `family.mjs` 注释与报告，要可复算。