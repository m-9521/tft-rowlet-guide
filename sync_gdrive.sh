#!/usr/bin/env bash
# tft_web → Google Drive 同步备份（rclone sync 增量同步）
#
#   ./sync_gdrive.sh            增量同步（首次为全量上传）
#   ./sync_gdrive.sh --dry-run  仅预览将上传/删除的文件，不做改动
#   ./sync_gdrive.sh --setup    首次一次性 Google OAuth 授权（进入 rclone config）
#   ./sync_gdrive.sh --help
#
# 环境变量覆盖默认值：
#   GDRIVE_SRC     源目录        默认 脚本所在目录（/home/icdesign/tft_web）
#   GDRIVE_REMOTE  rclone 远端名 默认 gdrive
#   GDRIVE_DEST    云端目录名    默认 tft_web
#   GDRIVE_PROXY   本机代理      默认 http://127.0.0.1:7890
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="${GDRIVE_SRC:-$SCRIPT_DIR}"
REMOTE="${GDRIVE_REMOTE:-gdrive}"
DEST="${GDRIVE_DEST:-tft_web}"
PROXY="${GDRIVE_PROXY:-http://127.0.0.1:7890}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/tft-gdrive-sync"
LOG_FILE="$STATE_DIR/sync.log"
LOCK_FILE="${XDG_RUNTIME_DIR:-/tmp}/tft-gdrive-sync.lock"

usage() {
  cat <<'EOF'
用法: ./sync_gdrive.sh [--dry-run | --setup | --help]

  (无参数)      增量同步到 Google Drive: <remote>:tft_web
  -n, --dry-run 只列出将要上传/删除的文件，不实际改动
  --setup       首次一次性授权（设置 GDRIVE_CLIENT_ID/GDRIVE_CLIENT_SECRET 时直达浏览器授权）
  -h, --help    显示本帮助

环境变量: GDRIVE_SRC / GDRIVE_REMOTE / GDRIVE_DEST / GDRIVE_PROXY
          --setup 另用: GDRIVE_CLIENT_ID / GDRIVE_CLIENT_SECRET
日志: ~/.local/state/tft-gdrive-sync/sync.log
EOF
}

MODE=sync
case "${1:-}" in
  ""|--sync) ;;
  -n|--dry-run) MODE=dry-run ;;
  --setup) MODE=setup ;;
  -h|--help) usage; exit 0 ;;
  *) echo "未知参数: $1" >&2; usage >&2; exit 2 ;;
esac

if command -v rclone >/dev/null 2>&1; then
  RCLONE="$(command -v rclone)"
elif [ -x "$HOME/.local/bin/rclone" ]; then
  RCLONE="$HOME/.local/bin/rclone"
else
  cat >&2 <<'EOF'
未找到 rclone。安装到 ~/.local/bin（无需 root）:
  curl -fsSL -o /tmp/rclone.zip https://downloads.rclone.org/rclone-current-linux-amd64.zip
  mkdir -p /tmp/rclone-dl && unzip -j -o /tmp/rclone.zip "*/rclone" -d /tmp/rclone-dl
  install -m 755 /tmp/rclone-dl/rclone ~/.local/bin/rclone
EOF
  exit 1
fi

# Google 在本机直连不通：未显式设置代理时，若本机代理端口在监听就自动走它
if [ -z "${HTTPS_PROXY:-}" ] && [ -z "${https_proxy:-}" ]; then
  hp="${PROXY#*://}"; hp="${hp%%/*}"
  if timeout 1 bash -c "exec 3<>/dev/tcp/${hp%:*}/${hp##*:}" 2>/dev/null; then
    export HTTPS_PROXY="$PROXY" HTTP_PROXY="$PROXY"
  fi
fi

if [ "$MODE" = setup ]; then
  if [ -n "${GDRIVE_CLIENT_ID:-}" ] || [ -n "${GDRIVE_CLIENT_SECRET:-}" ]; then
    if [ -z "${GDRIVE_CLIENT_ID:-}" ] || [ -z "${GDRIVE_CLIENT_SECRET:-}" ]; then
      echo "GDRIVE_CLIENT_ID 和 GDRIVE_CLIENT_SECRET 必须同时提供。" >&2
      exit 2
    fi
    # 重建 [gdrive] 段（清掉旧/错的值），随后直接进入浏览器授权
    if "$RCLONE" listremotes 2>/dev/null | grep -qx "${REMOTE}:"; then
      "$RCLONE" config delete "$REMOTE" >/dev/null
    fi
    "$RCLONE" config create "$REMOTE" drive scope drive \
      client_id "$GDRIVE_CLIENT_ID" client_secret "$GDRIVE_CLIENT_SECRET" --non-interactive >/dev/null
    exec "$RCLONE" config reconnect "${REMOTE}:"
  fi
  # 上次中断留下的残缺远端（无 token）先清掉，否则向导会先进入"编辑已有远端"菜单
  if "$RCLONE" listremotes 2>/dev/null | grep -qx "${REMOTE}:" &&
     ! "$RCLONE" config show "${REMOTE}" 2>/dev/null | grep -q '^token = '; then
    "$RCLONE" config delete "$REMOTE" >/dev/null
  fi
  cat <<'GUIDE'
rclone 向导速查（只在这几处需要输入，其余直接回车）:
  n → 名称 gdrive → 存储类型 drive
  client_id 回车留空 → client_secret 回车留空 → scope 选 1
  service_account_file 回车 → Edit advanced config 选 n
  Continue using the shared client_id anyway? 输入 y 回车（直接回车=默认 No，会退回要求 client_id）
  Use web browser ...? 回车（默认 Yes）→ 浏览器登录授权；Shared Drive? 回车；Keep remote? 回车
GUIDE
  exec "$RCLONE" config
fi

if ! "$RCLONE" listremotes 2>/dev/null | grep -qx "${REMOTE}:"; then
  cat >&2 <<EOF
尚未配置 Google Drive 远端 "${REMOTE}:"。首次需一次性授权：
rclone 1.76 起共享 client_id 将在 2026 年内停用，需自建 OAuth 客户端（见
https://rclone.org/drive/#making-your-own-client-id ）:
  1. 打开 https://console.cloud.google.com/ （先开代理）→ 新建项目
  2. 启用 "Google Drive API"
  3. 配置 OAuth 同意屏幕（用户类型"外部"），Data Access 添加
     .../auth/drive、.../auth/docs、.../auth/drive.metadata.readonly 三个 scope
  4. 凭据 → 创建凭据 → OAuth 客户端 ID → 应用类型选 "Desktop app"，得到 Client ID 和 Client secret
  5. 在"受众/Audience"里点"发布应用/Publish"（留在 Testing 的话授权 7 天就过期）
  6. 回来执行:
     GDRIVE_CLIENT_ID='xxxx.apps.googleusercontent.com' GDRIVE_CLIENT_SECRET='GOCSPX-xxxx' $0 --setup
浏览器里登录同意（出现"未验证应用"警告→ 高级 → 转至…（不安全））。
EOF
  exit 1
fi

mkdir -p "$STATE_DIR"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "已有同步任务在运行（$LOCK_FILE），本次退出。" >&2
  exit 1
fi

# 预检：能列出云端根目录 = 代理/网络/授权均可用
if ! "$RCLONE" lsd "${REMOTE}:" --max-depth 1 >/dev/null 2>"$STATE_DIR/preflight.err"; then
  {
    echo "无法访问 ${REMOTE}:（代理=${HTTPS_PROXY:-直连}）——请检查代理/VPN，或重新授权:"
    sed 's/^/  /' "$STATE_DIR/preflight.err"
  } >&2
  exit 1
fi

ARGS=(
  sync "$SRC" "${REMOTE}:${DEST}"
  --checksum                          # 内容级比对（MD5），大小/时间相同也不漏改
  --create-empty-src-dirs
  --fast-list
  --transfers 4
  --checkers 8
  --drive-chunk-size 16M
  --drive-use-trash=true              # 云端被删文件先进 Google Drive 回收站（约 30 天可找回）
  --exclude "**/chrome-profile*/**"   # 81 个浏览器缓存档案（约 1.6 GB）不备份
  --exclude "/截图工具/**"             # 截图工具目录不备份
  --exclude "/HANDOFF.md"              # 云端根目录手动放的文件，保留不删
  --stats 30s
  --stats-one-line
  --log-level INFO
)
[ "$MODE" = dry-run ] && ARGS+=(--dry-run)

{
  echo "=== $(date '+%F %T') start mode=$MODE src=$SRC dst=${REMOTE}:${DEST} proxy=${HTTPS_PROXY:-none} ==="
} | tee -a "$LOG_FILE"

set +e
"$RCLONE" "${ARGS[@]}" 2>&1 | tee -a "$LOG_FILE"
rc=${PIPESTATUS[0]}
set -e

if [ "$rc" -eq 0 ]; then
  echo "=== $(date '+%F %T') OK ===" | tee -a "$LOG_FILE"
else
  echo "=== $(date '+%F %T') FAILED rc=$rc（日志: $LOG_FILE）===" | tee -a "$LOG_FILE" >&2
fi
exit "$rc"
