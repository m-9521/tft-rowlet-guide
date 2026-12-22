# 采集调度（2C2G ECS · Alibaba Cloud Linux 3.2104 LTS）

适用于：华北2北京 / ecs.e-c1m1.large（2 vCPU · 2 GiB）· ESSD Entry 40 GiB · 固定带宽 3 Mbps。
站根示例 `/srv/tft-site`（含 `collector/`、`www/`）。Node ≥ 22.5（需要 `node:sqlite`），ECS 上装 Node 24 LTS。

## 0. 硬约束（先读）

- **不要与 headless Chrome、npm install、大型编译并发**。2 核 2 GiB 下这些会同时挤占 CPU/内存，
  采集脚本可能被 OOM/超时打断。`run_daily.mjs` 已给所有 node 子进程加 `--max-old-space-size=512`，
  且默认**拒绝执行含 headless Chrome 代码的适配器**（除非显式 `TFT_ALLOW_CHROME=1`，正常部署不要设）。
- 实测：本机跑一次 build（引擎 + ingest + 拆分载荷 + 全站 .gz）约 **1.6 s**，峰值 RSS 约 **95–100 MB**；
  全链主要耗时在网络适配器（datatft 串行限速）。2 GiB 机器余量充足。
- 用 `flock` 保证**同一时刻只有一份全量**（补丁探测触发的全量与 12:00 定时不会重叠）。
- 版本探测每小时只发 4 个 GET（datatft 静态 bootstrap + 3 个入口页），不碰 `api.datatft.com`，很轻。
- 站点是纯静态：cron 只更新 `www/`，不需要重启任何服务。
- build 之后会执行可选的攻略页重建 `collector/guide/build_guide.mjs`（E 维护）：存在才跑并立即刷新 `.gz`；
  stdout 出现 `SIGNALS_PENDING` 只记 warning（数值照常重建、信号列标「待归纳」）；失败记 partial_failure
  （退出码 3，聚合 data 仍已产出）；文件不存在则跳过不报错；`--dry-run` 下只做语法检查。

## 1. crontab（Asia/Shanghai）

```cron
CRON_TZ=Asia/Shanghai
SHELL=/bin/bash
PATH=/usr/local/bin:/usr/bin:/bin
# 日志目录先建好：mkdir -p /var/log/tft

# 每日 12:00 全量：版本探测 → 4 源适配器 → build/ingest/拆分载荷/.gz → raw 轮转
0 3 * * * cd /srv/tft-site && flock -n /tmp/tft-daily.lock \
  node --max-old-space-size=512 collector/run_daily.mjs --prune >> /var/log/tft/daily.log 2>&1

# 每小时第 7 分版本探测；退出码 2 = 补丁变化 → 立刻补一次全量（同一把锁，日任务在跑就跳过）
7 * * * * cd /srv/tft-site && node collector/probe_version.mjs >> /var/log/tft/probe.log 2>&1; \
  [ $? -eq 2 ] && flock -n /tmp/tft-daily.lock node --max-old-space-size=512 collector/run_daily.mjs >> /var/log/tft/daily.log 2>&1
```

注意：
- `probe_version.mjs` 退出码 `0`=无变化/成功、`2`=PATCH_CHANGED、`1`=探测失败（失败不会触发全量，次日 12:00 兜底）。
- `run_daily.mjs` 每次真实运行结束会把本轮更新过的 raw 文件复制到 `collector/raw/_daily/YYYY-MM-DD/`（Asia/Shanghai，含 `_snapshot_manifest.json`），默认保留今天+前 2 天共 **3 天**；`--prune` 时删除第 4 天及更早的 `_daily` 目录（以及超期的 `raw/.../YYYY-MM-DD` 旧布局日期目录），不加 `--prune` 只把清单写进 `collector/last_run.json` 不删除。
- cron 的 `;` 分隔命令时 `$?` 取的是上一个命令的退出码；若你的 crontab 对多行命令处理异常，
  把这两条包成 `/usr/local/bin/tft-probe.sh` 再调用（内容同上，加 `#!/bin/bash`）。
- 日志轮转（可选）：

```
/var/log/tft/*.log {
    weekly
    rotate 8
    compress
    missingok
    notifempty
}
```

## 2. systemd timer 备选

`/etc/systemd/system/tft-daily.service`
```ini
[Unit]
Description=TFT daily collect (probe + adapters + build + ingest + gz)

[Service]
Type=oneshot
WorkingDirectory=/srv/tft-site
ExecStart=/usr/bin/node --max-old-space-size=512 collector/run_daily.mjs --prune
Nice=10
IOSchedulingClass=idle
MemoryMax=600M
CPUQuota=150%
```

`/etc/systemd/system/tft-daily.timer`
```ini
[Unit]
Description=Daily TFT collect at 12:00 Asia/Shanghai

[Timer]
OnCalendar=*-*-* 12:00:00 Asia/Shanghai
Persistent=true
RandomizedDelaySec=600

[Install]
WantedBy=timers.target
```

`/etc/systemd/system/tft-probe.service`（探测 + 补丁日补跑）
```ini
[Unit]
Description=TFT hourly version probe

[Service]
Type=oneshot
WorkingDirectory=/srv/tft-site
ExecStart=/bin/bash -lc 'node collector/probe_version.mjs; rc=$?; if [ $rc -eq 2 ]; then exec flock -n /tmp/tft-daily.lock node --max-old-space-size=512 collector/run_daily.mjs; fi; exit $rc'
SuccessExitStatus=0 2
MemoryMax=300M
```

`/etc/systemd/system/tft-probe.timer`
```ini
[Unit]
Description=Hourly TFT version probe

[Timer]
OnCalendar=hourly
RandomizedDelaySec=120

[Install]
WantedBy=timers.target
```

启用：`systemctl daemon-reload && systemctl enable --now tft-daily.timer tft-probe.timer`
（二选一：用了 systemd timer 就不要再加同样的 crontab，否则会重复采集。）

## 3. nginx：预压缩与下载带宽

- 本站 build 已为 `www/data/**/*.json`、`www/*.html`、`www/assets/site.js|css` 生成同名 `.gz`
  （gzip level 6，源文件更新则重产）。nginx 需要：

```nginx
gzip on;
gzip_static on;          # ← 关键：直接发预压缩 .gz，省 2C 的实时压缩 CPU
gzip_vary on;
```

  若不想动全局，可在 `location ^~ /data/` 和 `location ~* \.html$` 内单独加 `gzip_static on;`。
- 3 Mbps 固定带宽 ≈ **375 KB/s** 上限。`download/GameShot.exe` = 31,281,748 B ≈ 29.8 MiB：
  满速约 **83 s**；若在下载时给页面留 ~125 KB/s，把下载限到 250 KB/s ≈ **125 s（约 2 分钟）**，
  个人站可接受。nginx 配置：

```nginx
location = /download/GameShot.exe {
    limit_rate_after 2m;   # 前 2 MB 不限速，先开跑
    limit_rate 250k;       # 之后 250 KB/s（≈2 Mbit/s），给页面留带宽
    # ...
}
```

  **单位提醒**：nginx 的 `limit_rate 2m` 表示 **2 MB/s**（兆字节/秒），会超过 3 Mbps 线路、等于没限；
  要按“2 Mbit/s”限速请写 `limit_rate 250k`。若后续要彻底分流下载，再考虑对象存储/OSS 单独域名。

## 4. 轮转与内存（脚本行为）

- `collector/raw/` 下**日期命名的快照目录**（`YYYY-MM-DD`）保留最近 7 天；更早的在 `--prune` 时移入
  `collector/raw/_archive/<原相对路径>`。`raw/_fetch_probe/`、`raw/*/_source/`（h5 基础数据）、
  `raw/*/_probes/` 永不参与轮转；现行 fixed-path 布局（如 `raw/tftlabs/comps.json`）只统计超期文件写进
  `last_run.json → raw_rotation.stale_fixed_files_advisory`，**不自动删除**（它们仍是 build 的输入）。
- 每次运行在 `collector/last_run.json` 记录：`node_options`、`headless_chrome`、`raw_rotation`
  （保留/超期清单、动作）、`build.rss_peak_kb`、库内计数。
- SQLite 文件 `collector/tft.db`（WAL）。建议随站点一起备份；日常只由 build 写入，无需常驻进程。
  磁盘占用很小（当前数据 < 5 MB，年度运行日志可忽略；如需可定期 `VACUUM`）。