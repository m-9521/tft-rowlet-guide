// run_daily.mjs — 每日全量编排（版本探测 → 适配器 → build → 状态文件）
//
// 用法:
//   node collector/run_daily.mjs                 # 真实全量（会请求网络）
//   node collector/run_daily.mjs --dry-run       # 不发起任何网络请求：语法检查适配器 + 本地 build
//   node collector/run_daily.mjs --only=datatft,opgg
//   node collector/run_daily.mjs --no-force --skip-extra --no-build
//   node collector/run_daily.mjs --prune         # 额外执行 raw 轮转：留档保留 3 天，超期删除/归档
//
// 2C2G 约束：所有 node 子进程强制 --max-old-space-size=512；适配器若出现 headless Chrome
// 分支默认拒绝执行（需显式 TFT_ALLOW_CHROME=1 才放行，本机与 ECS 均不应设置）。
//
// build 之后会尝试攻略页重建（可选，E 的 collector/guide/build_guide.mjs）：存在才执行并刷新 .gz，
// stdout 含 SIGNALS_PENDING 只记 warning；失败记 partial_failure；不存在跳过不报错。
//
// 退出码: 0=成功, 1=build/参数致命失败, 2=datatft 42000 限流（其余与 DataTFT 无关的数据源与 build 照常执行，DataTFT 沿用旧快照）, 3=部分源失败或攻略页重建失败（聚合 data 已产出）
//
// 适配器现状（A/B 实现，本脚本不重写）:
//   datatft.mjs        取数 + 归一化（API，串行 ≥450ms，42000 立即停，退出码 3）
//   tactics/opgg/tftlabs  仅 snapshot→normalized；raw 快照的刷新不在适配器内（见 warnings）
//   icons_overseas.mjs 从 CDN 补图标（可选步骤）

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { snapshotRawDaily, pruneRawDaily, RAW_KEEP_DAYS as DAILY_KEEP_DAYS } from './raw_archive.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(HERE, '..');
const WWW_DATA = path.join(SITE_ROOT, 'www', 'data');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (x) => Math.round(x * 10) / 10;

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const NO_FORCE = args.includes('--no-force');
const SKIP_EXTRA = args.includes('--skip-extra');
const NO_BUILD = args.includes('--no-build');
const PRUNE = args.includes('--prune');
const NODE_MAX_OLD_SPACE = '--max-old-space-size=384';
const ALLOW_CHROME = process.env.TFT_ALLOW_CHROME === '1';
const CHROME_RE = /puppeteer|playwright|chrome-launcher|--remote-debugging|headless\s*:\s*(true|['"]?new)/i;
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean) : null;

const STEPS = [
  { name: 'datatft', file: 'adapters/datatft.mjs', fetch_mode: 'api', timeout_ms: 45 * 60 * 1000, rate_sensitive: true },
  { name: 'tactics', file: 'adapters/tactics.mjs', fetch_mode: 'ssr_api', timeout_ms: 20 * 60 * 1000 },
  { name: 'opgg', file: 'adapters/opgg.mjs', fetch_mode: 'ssr_api_regions', timeout_ms: 80 * 60 * 1000 },
  { name: 'tftlabs', file: 'adapters/tftlabs.mjs', fetch_mode: 'ssr_api', timeout_ms: 20 * 60 * 1000 },
  { name: 'metatft', file: 'adapters/metatft.mjs', fetch_mode: 'api', timeout_ms: 10 * 60 * 1000 },
  { name: 'lolchess', file: 'adapters/lolchess.mjs', fetch_mode: 'ssr_next', timeout_ms: 10 * 60 * 1000 },
  { name: 'tftacademy', file: 'adapters/tftacademy.mjs', fetch_mode: 'ssr_svelte', timeout_ms: 10 * 60 * 1000 },
  { name: 'icons_overseas', file: 'adapters/icons_overseas.mjs', fetch_mode: 'cdn', timeout_ms: 20 * 60 * 1000, optional: true },
  { name: 'patch_notes', file: 'adapters/patch_notes.mjs', fetch_mode: 'web_pages', timeout_ms: 8 * 60 * 1000, post_build: true },
];
const selected = only ? STEPS.filter((s) => only.includes(s.name)) : STEPS;
if (only) {
  const unknown = only.filter((n) => n !== 'unit_items' && !STEPS.some((s) => s.name === n));
  if (unknown.length) { console.error('unknown --only source(s):', unknown.join(',')); process.exit(1); }
}

function run(cmd, argv, { timeoutMs = 0, cwd = SITE_ROOT } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    // 2C2G：所有 node 子进程统一 512MB 堆上限，防止 OOM 拖垮整机
    const finalArgv = cmd === process.execPath ? [NODE_MAX_OLD_SPACE, ...argv] : argv;
    const child = spawn(cmd, finalArgv, { cwd, windowsHide: true, env: process.env });
    let stdout = '', stderr = '', timedOut = false;
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch { /* noop */ } }, timeoutMs) : null;
    child.stdout.on('data', (d) => { if (stdout.length < 300000) stdout += d.toString(); });
    child.stderr.on('data', (d) => { if (stderr.length < 300000) stderr += d.toString(); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, signal: null, stdout, stderr: `${stderr}\n${e.message}`, timedOut, duration_ms: Date.now() - started });
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut, duration_ms: Date.now() - started });
    });
  });
}

function snapshotInfo(source) {
  const p = path.join(HERE, 'normalized', `${source}.json`);
  if (!exists(p)) return null;
  const rows = readJson(p);
  return {
    file: path.relative(SITE_ROOT, p).replace(/\\/g, '/'),
    mtime: fs.statSync(p).mtime.toISOString(),
    snapshot_at: rows.length ? rows[0].snapshot_at ?? null : null,
    rows: rows.length,
    patch: rows.length ? rows[0].patch ?? null : null,
  };
}

function adapterRequests(source, stdout) {
  if (source === 'icons_overseas') return null;
  const m = stdout.match(/"api_requests"\s*:\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

// ---- raw 轮转（默认只报告；--prune 才移动） ----
const RAW_DIR = path.join(HERE, 'raw');
const RAW_ROTATE_KEEP_DAYS = 7;
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
const dirBytes = (p) => {
  let n = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const q = path.join(p, e.name);
    n += e.isDirectory() ? dirBytes(q) : fs.statSync(q).size;
  }
  return n;
};
function scanRawRotation({ prune = false, nowMs = Date.now() } = {}) {
  const cutoff = nowMs - RAW_ROTATE_KEEP_DAYS * 86400000;
  const kept = [], expired = [], staleFiles = [];
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      const rp = path.relative(SITE_ROOT, p).replace(/\\/g, '/');
      if (e.isDirectory()) {
        if (depth === 0 && (e.name === '_fetch_probe' || e.name === '_archive' || e.name === '_daily')) continue;
        if (DATE_DIR_RE.test(e.name)) {
          const t = Date.parse(`${e.name}T00:00:00Z`);
          const mt = fs.statSync(p).mtime.toISOString();
          if (Number.isFinite(t) && t < cutoff) expired.push({ path: rp, bytes: dirBytes(p), mtime: mt });
          else kept.push({ path: rp, mtime: mt });
          continue;
        }
        walk(p, depth + 1);
      } else if (!rp.split('/').some((seg) => seg.startsWith('_'))) {
        const mt = fs.statSync(p).mtimeMs;
        if (mt < cutoff) staleFiles.push({ path: rp, bytes: fs.statSync(p).size, mtime: fs.statSync(p).mtime.toISOString() });
      }
    }
  };
  walk(RAW_DIR, 0);
  const actions = [];
  if (prune && expired.length) {
    const archive = path.join(RAW_DIR, '_archive');
    for (const x of expired) {
      const src = path.join(SITE_ROOT, x.path);
      const dst = path.join(archive, path.relative(RAW_DIR, src));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst);
      actions.push({ action: 'moved_to_archive', from: x.path, to: path.relative(SITE_ROOT, dst).replace(/\\/g, '/'), bytes: x.bytes });
    }
  }
  return {
    mode: prune ? 'prune' : 'report_only',
    keep_days: RAW_ROTATE_KEEP_DAYS,
    dated_dirs_kept: kept,
    dated_dirs_expired: expired,
    stale_fixed_files_advisory: { count: staleFiles.length, sample: staleFiles.slice(0, 20), note: '现行 fixed-path 布局（非日期目录）里超期未刷新的文件；只提示不删——它们仍可能是 build 的输入，且 _fetch_probe/_probes/_source 永不参与轮转。' },
    actions,
  };
}

const tail = (s, n = 2000) => (s || '').length > n ? s.slice(-n) : (s || '');

const startedAt = now();
const t0 = Date.now();
const steps = [];
const failures = [];
const partialFailures = [];
const warnings = [];
let stopped = false, rateLimited = false;

// 1) version probe
let versionProbe = null;
{
  const argv = [path.join(HERE, 'probe_version.mjs')];
  if (DRY) argv.push('--dry-run');
  const r = await run(process.execPath, argv, { timeoutMs: 120000 });
  const stateFile = path.join(HERE, DRY ? 'version_state.dryrun.json' : 'version_state.json');
  const state = exists(stateFile) ? readJson(stateFile) : null;
  versionProbe = {
    exit_code: r.code,
    patch_changed: r.code === 2,
    state_file: path.relative(SITE_ROOT, stateFile).replace(/\\/g, '/'),
    requests: state ? state.requests : null,
    status: r.code === 0 || r.code === 2 ? 'ok' : 'failed',
    patches: state ? state.patches : null,
    stdout_tail: tail(r.stdout),
    stderr_tail: tail(r.stderr),
  };
  if (r.code !== 0 && r.code !== 2) warnings.push(`version probe exited ${r.code}; see last_run.version_probe`);
  if (state && state.patches) {
    const fb = Object.entries(state.patches).filter(([, v]) => v.status === 'fallback_snapshot').map(([k]) => k);
    if (fb.length) warnings.push(`version probe fell back to snapshot for: ${fb.join(',')}`);
  }
}

// 2) adapters (split into pre-build and post-build)
const preBuildSteps = selected.filter((s) => !s.post_build);
const postBuildSteps = selected.filter((s) => s.post_build);

async function runAdapterStep(step) {
  const adapterPath = path.join(HERE, step.file);
  const stepStart = now();
  if (!exists(adapterPath)) {
    const rec = { name: step.name, status: 'failed', fetch_mode: step.fetch_mode, reason: 'adapter_missing', started_at: stepStart, finished_at: now() };
    steps.push(rec); failures.push({ name: step.name, reason: 'adapter_missing' });
    return;
  }
  if (!DRY && step.requires_datatft_online && rateLimited) {
    const snap = snapshotInfo(step.name);
    steps.push({
      name: step.name, status: 'skipped_datatft_rate_limit', fetch_mode: step.fetch_mode,
      started_at: stepStart, finished_at: now(), reason: 'datatft_rate_limited',
      fallback: snap ? { using_previous_snapshot: true, ...snap } : { using_previous_snapshot: false, reason: 'no_previous_snapshot' },
    });
    warnings.push(`${step.name} 依赖 DataTFT 在线请求，因 DataTFT 触发 42000 限流已跳过，沿用旧快照`);
    return;
  }
  // 2C2G 红线：适配器不得启动 headless Chrome。扫描到相关代码且未显式授权 → 拒绝执行。
  let chromeHit = null;
  try { const srcTxt = fs.readFileSync(adapterPath, 'utf8'); const m = srcTxt.match(CHROME_RE); if (m) chromeHit = m[0]; } catch { /* ignore */ }
  if (chromeHit && !ALLOW_CHROME) {
    steps.push({
      name: step.name, status: 'skipped_headless_chrome', fetch_mode: step.fetch_mode,
      started_at: stepStart, finished_at: now(), reason: 'headless_chrome_blocked', matched: chromeHit,
      note: '适配器含 headless Chrome 相关代码；2C2G 下默认禁用（TFT_ALLOW_CHROME=1 可放行）',
    });
    failures.push({ name: step.name, reason: 'headless_chrome_blocked' });
    warnings.push(`${step.name} 含 headless Chrome 代码（${chromeHit}），已按默认策略跳过，build 沿用旧快照`);
    return;
  }
  if (DRY) {
    const canDryRun = ['tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy', 'patch_notes'].includes(step.name);
    const r = canDryRun
      ? await run(process.execPath, [adapterPath, '--dry-run'], { timeoutMs: 3 * 60 * 1000 })
      : await run(process.execPath, ['--check', adapterPath], { timeoutMs: 30000 });
    const ok = r.code === 0;
    steps.push({
      name: step.name, status: ok ? 'interface_ok' : 'failed', fetch_mode: step.fetch_mode,
      requests: adapterRequests(step.name, r.stdout), exit_code: r.code,
      dry_run_exec: canDryRun, syntax_ok: !canDryRun && ok,
      raw_refresh: step.fetch_mode === 'cdn' ? 'adapter' : 'adapter',
      started_at: stepStart, finished_at: now(), duration_ms: r.duration_ms,
      stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr),
      note: ok ? (canDryRun ? 'dry_run: adapter executed with --dry-run (zero network, no writes)' : 'dry_run: node --check only; adapter not executed') : 'dry_run check failed',
    });
    if (!ok) failures.push({ name: step.name, reason: canDryRun ? 'adapter_dry_run_failed' : 'syntax_check_failed' });
    return;
  }

  const argv = [adapterPath];
  if (step.name === 'datatft') {
    if (!NO_FORCE) argv.push('--force');
    if (SKIP_EXTRA) argv.push('--skip-extra');
  }
  const beforeSnap = snapshotInfo(step.name);
  const r = await run(process.execPath, argv, { timeoutMs: step.timeout_ms });
  const dl = /code\s*[:=]\s*42000|\[STOP\]/.test(`${r.stdout}\n${r.stderr}`);
  const rate = (step.rate_sensitive && (r.code === 3 || dl));
  const partial = !rate && r.code === 3;
  const ok = r.code === 0 && !r.timedOut && !rate;
  const rec = {
    name: step.name,
    status: ok ? 'ok' : (rate ? 'rate_limited' : (partial ? 'partial_failure' : (r.timedOut ? 'timed_out' : 'failed'))),
    fetch_mode: step.fetch_mode,
    requests: adapterRequests(step.name, r.stdout),
    exit_code: r.code,
    duration_ms: r.duration_ms,
    started_at: stepStart,
    finished_at: now(),
    stdout_tail: tail(r.stdout),
    stderr_tail: tail(r.stderr),
  };
  if (!ok) {
    const snap = beforeSnap;
    rec.fallback = snap ? { using_previous_snapshot: true, partial, ...snap } : { using_previous_snapshot: false, partial, reason: 'no_previous_snapshot' };
    if (partial) {
      rec.partial = true;
      partialFailures.push({ name: step.name, status: 'partial_failure', reason: 'exit_3_partial_fallback', fallback: rec.fallback });
      warnings.push(`${step.name} 本轮部分失败（exit 3），已用 ${snap?.snapshot_at || snap?.mtime || '旧'} 快照写出 normalized`);
    } else {
      failures.push({ name: step.name, status: rec.status, reason: rate ? 'rate_limited_42000' : (r.timedOut ? 'timeout' : `exit_${r.code}`), fallback: rec.fallback });
    }
  }
  steps.push(rec);

  if (rate) {
    rateLimited = true;
    const snapWhen = beforeSnap?.snapshot_at || beforeSnap?.mtime || '旧';
    warnings.push(`${step.name} 触发 42000 限流，已沿用 ${snapWhen} 快照；继续执行其余与 DataTFT 无关的数据源与构建`);
  }
}

for (const step of preBuildSteps) {
  await runAdapterStep(step);
  if (!DRY) await sleep(step.name === 'datatft' ? 600 : 1000);
}

// 3) build
let buildRec = { status: 'skipped', exit_code: null, counts: null };
if (!NO_BUILD) {
  const r = await run(process.execPath, [path.join(HERE, 'build.mjs')], { timeoutMs: 10 * 60 * 1000 });
  const m = r.stdout.match(/build ok (\{.*\})/);
  let counts = null;
  try { counts = m ? JSON.parse(m[1]) : (exists(path.join(WWW_DATA, 'manifest.json')) ? readJson(path.join(WWW_DATA, 'manifest.json')).counts : null); } catch { counts = null; }
  const dbm = r.stdout.match(/build db ok (\{.*\})/);
  const sm = r.stdout.match(/build stats duration_ms=(\d+) max_rss_kb=(\d+)/);
  buildRec = {
    status: r.code === 0 ? 'ok' : 'failed', exit_code: r.code, counts, duration_ms: r.duration_ms,
    db: (() => { try { return dbm ? JSON.parse(dbm[1]) : null; } catch { return null; } })(),
    rss_peak_kb: sm ? Number(sm[2]) : null,
    stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr),
  };
  if (r.code !== 0) failures.push({ name: 'build', status: 'failed', reason: `exit_${r.code}` });
}

// 3.1) post-build adapters（patch_notes 等依赖最新 catalog.json 的步骤）
const postBuildLiveRan = !DRY && postBuildSteps.length > 0;
for (let i = 0; i < postBuildSteps.length; i++) {
  await runAdapterStep(postBuildSteps[i]);
  if (!DRY && i + 1 < postBuildSteps.length) await sleep(1000);
}

// 3.2) unit-items 产物重建（可选，非阻塞：失败/超时只记 warning，绝不改变 run_daily 退出码）
const unitItemsPath = path.join(HERE, 'build_unit_items.mjs');
let unitItemsRec = { status: 'skipped', reason: 'not_selected' };
if (DRY) {
  unitItemsRec = { name: 'unit_items', status: 'skipped', reason: 'dry_run' };
} else if (NO_BUILD) {
  unitItemsRec = { name: 'unit_items', status: 'skipped', reason: 'build_skipped' };
} else if (buildRec.status !== 'ok') {
  unitItemsRec = { name: 'unit_items', status: 'skipped', reason: 'build_failed' };
} else if (only && !only.includes('unit_items')) {
  unitItemsRec = { name: 'unit_items', status: 'skipped', reason: 'not_in_only' };
} else if (!exists(unitItemsPath)) {
  unitItemsRec = { name: 'unit_items', status: 'skipped', reason: 'script_missing' };
} else {
  const stepStart = now();
  try {
    const r = await run(process.execPath, [unitItemsPath, '--datatft-cache-only'], { timeoutMs: 6 * 60 * 1000 });
    const ok = r.code === 0 && !r.timedOut;
    unitItemsRec = {
      name: 'unit_items', status: ok ? 'ok' : 'warning', exit_code: r.code, timed_out: r.timedOut,
      duration_ms: r.duration_ms, started_at: stepStart, finished_at: now(),
      stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr),
    };
    if (!ok) warnings.push(`unit_items 重建未完成（exit ${r.code}${r.timedOut ? ', timeout' : ''}），主看板数据不受影响`);
  } catch (e) {
    unitItemsRec = { name: 'unit_items', status: 'warning', error: String(e.message || e), started_at: stepStart, finished_at: now() };
    warnings.push(`unit_items 重建异常（非致命）：${e.message || e}`);
  }
  steps.push(unitItemsRec);
}

// 3.5) 攻略页重建（可选，E 的 collector/guide/build_guide.mjs）
//   存在才执行；SIGNALS_PENDING 只记 warning；失败记 partial_failure（退出码 3），聚合 data 不受影响。
//   guide 可能改写 www/*.html，因此成功执行后立即刷新 .gz，避免 gzip_static 发旧内容。
const guidePath = path.join(HERE, 'guide', 'build_guide.mjs');
let guideRec = { status: 'skipped', reason: 'not_ported_yet' };
let guideFailed = false;
if (NO_BUILD) {
  guideRec = { name: 'guide', status: 'skipped', reason: 'build_skipped', note: '--no-build：攻略页依赖聚合 data，跳过' };
  steps.push(guideRec);
} else if (exists(guidePath)) {
  const stepStart = now();
  if (DRY) {
    const r = await run(process.execPath, ['--check', guidePath], { timeoutMs: 30000 });
    const ok = r.code === 0;
    guideRec = {
      name: 'guide', status: ok ? 'interface_ok' : 'failed', dry_run_exec: false, syntax_ok: ok,
      exit_code: r.code, duration_ms: r.duration_ms, started_at: stepStart, finished_at: now(),
      stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr), note: 'dry_run: node --check only; guide not executed',
    };
    if (!ok) { guideFailed = true; warnings.push(`guide build syntax check failed (exit ${r.code})`); }
  } else {
    const r = await run(process.execPath, [guidePath], { timeoutMs: 10 * 60 * 1000 });
    const signalsPending = /SIGNALS_PENDING/.test(`${r.stdout}\n${r.stderr}`);
    const ok = r.code === 0;
    guideRec = {
      name: 'guide', status: ok ? 'ok' : 'partial_failure', exit_code: r.code,
      signals_pending: signalsPending, duration_ms: r.duration_ms,
      started_at: stepStart, finished_at: now(), stdout_tail: tail(r.stdout), stderr_tail: tail(r.stderr),
      note: ok ? null : '攻略页未更新；聚合 data 已产出',
    };
    if (signalsPending) warnings.push('guide SIGNALS_PENDING：open_signals 无当前 patch 信号，数值已重建、信号列标「待归纳」');
    if (!ok) guideFailed = true;
    // build_guide 可能重写 www/*.html → 立刻重产 .gz（失败只警告）
    const gzr = await run(process.execPath, [path.join(HERE, 'split.mjs'), '--gzip'], { timeoutMs: 3 * 60 * 1000 });
    guideRec.gz_refresh = { status: gzr.code === 0 ? 'ok' : 'failed', exit_code: gzr.code, stdout_tail: tail(gzr.stdout, 400) };
    if (gzr.code !== 0) warnings.push(`guide 后 .gz 刷新失败（exit ${gzr.code}）：nginx 可能发旧 .gz，请手动 node collector/split.mjs --gzip`);
  }
  steps.push(guideRec);
} else {
  guideRec = { name: 'guide', status: 'skipped', reason: 'not_ported_yet', note: 'collector/guide/build_guide.mjs 不存在，跳过（不报错）' };
  steps.push(guideRec);
  console.log('guide: skipped(not ported yet)');
}

if (!DRY && postBuildLiveRan && (NO_BUILD || !exists(guidePath))) {
  const gzr = await run(process.execPath, [path.join(HERE, 'split.mjs'), '--gzip'], { timeoutMs: 3 * 60 * 1000 });
  if (gzr.code !== 0) warnings.push(`post-build 后 .gz 刷新失败（exit ${gzr.code}）：请手动 node collector/split.mjs --gzip`);
}

// 4) real-run manifest caveats for failed sources / stale snapshots
if (!DRY && exists(path.join(WWW_DATA, 'manifest.json')) && (failures.length || partialFailures.length)) {
  try {
    const mp = path.join(WWW_DATA, 'manifest.json');
    const manifest = readJson(mp);
    manifest.caveats = manifest.caveats || [];
    for (const f of failures) {
      if (f.name === 'build') continue;
      const fb = f.fallback;
      const when = fb?.snapshot_at || fb?.mtime || 'unknown';
      manifest.caveats.push(`run_daily @${startedAt}: ${f.name} 本轮未更新（${f.reason}），沿用 ${when} 快照。`);
    }
    for (const p of partialFailures) {
      const when = p.fallback?.snapshot_at || p.fallback?.mtime || 'unknown';
      manifest.caveats.push(`run_daily @${startedAt}: ${p.name} 本轮部分失败（exit 3），沿用 ${when} 快照写出 normalized。`);
    }
    fs.writeFileSync(mp, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    // manifest.json 已更新：立刻重产 .gz，避免 gzip_static 在失败/降级日吐出不含 caveat 的旧 manifest
    const gzr = await run(process.execPath, [path.join(HERE, 'split.mjs'), '--gzip'], { timeoutMs: 120 * 1000 });
    if (gzr.code !== 0) warnings.push(`manifest caveat 后 .gz 刷新失败（exit ${gzr.code}）`);
  } catch (e) {
    warnings.push(`failed to append manifest caveats: ${e.message}`);
  }
}

// 4.4) 每日 raw 留档：本轮抓取/写入的 raw 文件复制到 raw/_daily/YYYY-MM-DD/（保留 3 天供查验）
let rawArchive = null;
if (!DRY) {
  try {
    rawArchive = snapshotRawDaily({
      rawDir: RAW_DIR,
      startedMs: t0,
      nowMs: Date.now(),
      extra: { run_id: `run-${startedAt}`, mode: 'live', steps: steps.filter((x) => x.name !== 'guide').map((x) => ({ name: x.name, status: x.status })) },
    });
  } catch (e) {
    warnings.push(`raw archive failed: ${e.message}`);
  }
}

// 4.5) raw 轮转：默认只列清单写进 last_run；--prune 才清理超期日期快照（含 _daily 3 天留档）
let rawRotation = null;
try {
  const doPrune = PRUNE && !DRY;
  rawRotation = scanRawRotation({ prune: doPrune });
  rawRotation.daily_retention = pruneRawDaily({ rawDir: RAW_DIR, keepDays: DAILY_KEEP_DAYS, dryRun: !doPrune });
  if (doPrune && rawRotation.actions.length) warnings.push(`raw rotation: moved ${rawRotation.actions.length} expired dated snapshot dir(s) to raw/_archive/`);
  if (doPrune && rawRotation.daily_retention.actions.length) warnings.push(`raw daily retention: deleted ${rawRotation.daily_retention.actions.length} snapshot dir(s) older than ${DAILY_KEEP_DAYS} days`);
} catch (e) {
  warnings.push(`raw rotation failed: ${e.message}`);
}

// 5) last_run
const counts = buildRec.counts || (exists(path.join(WWW_DATA, 'manifest.json')) ? readJson(path.join(WWW_DATA, 'manifest.json')).counts : null);
const knownRequests = (versionProbe.requests || 0) + steps.reduce((s, x) => s + (Number.isFinite(x.requests) ? x.requests : 0), 0);
const lastRun = {
  run_id: `run-${startedAt}`,
  mode: DRY ? 'dry_run' : 'live',
  dry_run: DRY,
  only: only || STEPS.map((s) => s.name),
  fetch_sources: Object.fromEntries(selected.map((s) => [s.name, s.fetch_mode])),
  started_at: startedAt,
  finished_at: now(),
  duration_ms: Date.now() - t0,
  version_probe: versionProbe,
  steps,
  counts: counts ? {
    observations: counts.observations, families: counts.families, variants: counts.variants,
    unclassified: counts.unclassified, consensus_ranked: counts.consensus_ranked,
    divergence_pairs: counts.divergence_pairs, divergence_side_by_side: counts.divergence_side_by_side,
    augment_entries: counts.augment_entries,
  } : null,
  build: buildRec,
  unit_items: unitItemsRec,
  guide: guideRec,
  node_options: NODE_MAX_OLD_SPACE,
  headless_chrome: ALLOW_CHROME ? 'allowed_by_env' : 'blocked',
  raw_archive: rawArchive,
  raw_rotation: rawRotation,
  failures,
  partial_failures: partialFailures,
  warnings,
  stopped,
  rate_limited: rateLimited,
  network_requests: {
    total_known: knownRequests,
    note: 'version probe + adapters 的 [done].api_requests 已计入；icons_overseas 的 CDN 请求数适配器未输出，记 null。',
  },
};
const outFile = path.join(HERE, DRY ? 'last_run.dryrun.json' : 'last_run.json');
fs.writeFileSync(outFile, JSON.stringify(lastRun, null, 2) + '\n', 'utf8');
console.log(`run_daily ${lastRun.mode} build=${buildRec.status} steps=${steps.length} failures=${failures.length} requests_known=${knownRequests} -> ${path.relative(SITE_ROOT, outFile)}`);

if (buildRec.status === 'failed') process.exitCode = 1;
else if (rateLimited) process.exitCode = 2;
else if (guideFailed) process.exitCode = 3;
else if (failures.some((f) => f.name !== 'icons_overseas' && f.name !== 'build')) process.exitCode = 3;
else process.exitCode = 0;