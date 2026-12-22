// raw_archive.mjs — 每日原始抓取数据留档（默认保留 3 天供查验，超期删除）
//
// 目录：collector/raw/_daily/YYYY-MM-DD/（Asia/Shanghai 日期）
//   - run_daily 在真实运行结束后调用 snapshotRawDaily()，把本轮 mtime 有更新的 raw 文件
//     （即本轮实际抓取/写入的数据）按原相对路径复制一份；adapter 固定路径覆盖不会冲掉历史。
//   - 同日多次运行（如补丁触发重采）会合并进同一日期目录，_snapshot_manifest.json 记录
//     当次运行时间、各步状态与文件清单。
//   - pruneRawDaily() 删除日期早于「今天 - (keepDays-1)」的目录：保留今天+前 2 天，共 3 天，
//     第 4 天运行时删除。
// 独立排障：node collector/raw_archive.mjs --raw=<collector/raw> --snapshot|--prune [--now=<ms>] [--started=<ms>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAW_KEEP_DAYS = 3;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SKIP_TOP = new Set(['_daily', '_archive', '_fetch_probe']);

export function shanghaiDate(ms = Date.now()) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function snapshotRawDaily({ rawDir, startedMs = 0, nowMs = Date.now(), dateStr, extra = {} } = {}) {
  if (!rawDir) throw new Error('rawDir required');
  const date = dateStr || shanghaiDate(nowMs);
  const outDir = path.join(rawDir, '_daily', date);
  const manifestPath = path.join(outDir, '_snapshot_manifest.json');
  fs.mkdirSync(outDir, { recursive: true });

  const copied = [];
  const walk = (dir, rel = '') => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) {
        if (!rel && SKIP_TOP.has(e.name)) continue;
        walk(p, r);
      } else if (e.isFile()) {
        let st;
        try { st = fs.statSync(p); } catch { continue; }
        if (startedMs && st.mtimeMs + 1000 < startedMs) continue;
        const dst = path.join(outDir, r);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(p, dst);
        try { fs.utimesSync(dst, st.atime, st.mtime); } catch { /* keep copy mtime */ }
        copied.push(r.replace(/\\/g, '/'));
      }
    }
  };
  walk(rawDir);

  // 清单按输出目录现状生成（同日多次运行会合并保留早前抓取的文件）
  const files = [];
  let totalBytes = 0;
  const list = (dir, rel = '') => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) { list(p, r); continue; }
      if (r === '_snapshot_manifest.json') continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      files.push({ path: r.replace(/\\/g, '/'), bytes: st.size, mtime: new Date(st.mtimeMs).toISOString() });
      totalBytes += st.size;
    }
  };
  list(outDir);
  files.sort((a, b) => a.path.localeCompare(b.path));

  const manifest = {
    date,
    timezone: 'Asia/Shanghai',
    captured_at: new Date(nowMs).toISOString(),
    run_started_at: startedMs ? new Date(startedMs).toISOString() : null,
    keep_days: RAW_KEEP_DAYS,
    filter: 'raw files with mtime >= run_started_at (copied this run listed in copied_this_run)',
    run: extra || null,
    copied_this_run: [...new Set(copied)].sort(),
    files_count: files.length,
    total_bytes: totalBytes,
    files,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return {
    date,
    dir: path.relative(path.dirname(rawDir), outDir).replace(/\\/g, '/'),
    copied: manifest.copied_this_run.length,
    files: files.length,
    bytes: totalBytes,
    manifest: path.relative(path.dirname(rawDir), manifestPath).replace(/\\/g, '/'),
  };
}

export function pruneRawDaily({ rawDir, nowMs = Date.now(), keepDays = RAW_KEEP_DAYS, dryRun = false } = {}) {
  const dailyRoot = path.join(rawDir, '_daily');
  const today = shanghaiDate(nowMs);
  const todayMs = Date.parse(today + 'T00:00:00Z');
  let ents = [];
  try { ents = fs.readdirSync(dailyRoot, { withFileTypes: true }); } catch { /* no daily dir yet */ }
  const kept = [], expired = [], actions = [];
  for (const e of ents) {
    if (!e.isDirectory() || !DATE_RE.test(e.name)) continue;
    const t = Date.parse(e.name + 'T00:00:00Z');
    if (!Number.isFinite(t)) continue;
    const ageDays = Math.floor((todayMs - t) / 86400000);
    if (ageDays >= keepDays) {
      expired.push({ date: e.name, age_days: ageDays });
      if (!dryRun) {
        try {
          fs.rmSync(path.join(dailyRoot, e.name), { recursive: true, force: true });
          actions.push({ action: 'deleted', date: e.name, age_days: ageDays });
        } catch (err) {
          actions.push({ action: 'delete_failed', date: e.name, age_days: ageDays, error: err.message });
        }
      }
    } else {
      kept.push({ date: e.name, age_days: ageDays });
    }
  }
  kept.sort((a, b) => b.date.localeCompare(a.date));
  expired.sort((a, b) => b.date.localeCompare(a.date));
  return { mode: dryRun ? 'report_only' : 'prune', keep_days: keepDays, today, kept, expired, actions };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const argOf = (name) => { const hit = args.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : undefined; };
  const rawDir = argOf('raw') ? path.resolve(argOf('raw')) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'raw');
  const nowMs = argOf('now') ? Number(argOf('now')) : Date.now();
  const startedMs = argOf('started') ? Number(argOf('started')) : 0;
  if (args.includes('--snapshot')) console.log(JSON.stringify(snapshotRawDaily({ rawDir, startedMs, nowMs }), null, 2));
  if (args.includes('--prune')) console.log(JSON.stringify(pruneRawDaily({ rawDir, nowMs, dryRun: args.includes('--dry-run') }), null, 2));
}
