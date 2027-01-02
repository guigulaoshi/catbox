#!/bin/zsh
# 试用版（Mac 命令行入口）：做法在跨平台的 bin/staging.mjs，对话、数据、端口全是临时的，不碰正式版。
#   scripts/staging.sh [--copy <对话编号>] [--real-agent] [--keep]   重新起一套，打出网址
#   scripts/staging.sh shell    再起一个连试用版的 Mac 外壳（默认无头；要看得见窗口加 CATBOX_HEADLESS=0）
#   scripts/staging.sh stop     停掉试用版，连同外壳
[[ " $* " == *" --help "* || " $* " == *" -h "* ]] && { awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' "$0"; exit 0; }
set -u
# 参数不认识的先报用法，不动正在跑的外壳
need=0
for a in "$@"; do
  if (( need )); then [[ "$a" == --* ]] && break; need=0; continue; fi
  case "$a" in
    --copy) need=1 ;;
    --real-agent|--keep) ;;
    start|shell|stop|info) [[ "$a" == "$1" ]] || { echo "不认识「$a」，什么都没做（用法：scripts/staging.sh --help）" >&2; exit 2; } ;;
    *) echo "不认识「$a」，什么都没做（用法：scripts/staging.sh --help）" >&2; exit 2 ;;
  esac
done
(( need )) && { echo "--copy 后面写对话编号，什么都没做" >&2; exit 2; }
here="${0:A:h:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
run="$here/bin/catbox-run.mjs"
info() { node "$here/bin/staging.mjs" info 2>/dev/null | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))['$1'] ?? ''" 2>/dev/null; }
name="$(info name)"; shellname="试用版外壳 $name"
shellpid="$(info home)/shell.pid"
# 按记下的进程号收（还得是 Electron，免得进程号被别人复用）
stop_shell() {
  [[ -n "$name" && -f "$shellpid" ]] || return 0
  local pid=$(<"$shellpid")
  node "$run" --stop "$shellname" >/dev/null 2>&1
  [[ -n "$pid" ]] && ps -o command= -p "$pid" 2>/dev/null | grep -qi electron && kill "$pid" 2>/dev/null
  rm -f "$shellpid"
}
if [[ "${1:-}" == shell ]]; then
  port="$(info port)"
  [[ -n "$port" ]] || { echo "试用版没在跑，先跑 scripts/staging.sh" >&2; exit 1; }
  stop_shell
  app="$here/app"
  [[ -e "$app/node_modules" ]] || ln -s "$HOME/CatBox/platform/app/node_modules" "$app/node_modules"
  data="${CATBOX_APP_DATA:-$(info home)/shell-data}"
  headless="${CATBOX_HEADLESS:-1}"
  out=$(node "$run" --name "$shellname" --cwd "$app" -- "CATBOX_PORT=${(q)port} CATBOX_APP_DATA=${(q)data} CATBOX_DEV=1 CATBOX_HEADLESS=${(q)headless} exec ./node_modules/.bin/electron ." 2>&1) || { echo "$out" >&2; exit 1; }
  echo "$out" | sed -n 's/.*进程 \([0-9]*\).*/\1/p' | head -1 > "$shellpid"
  echo "试用版外壳：$out"
  exit 0
fi
# 只是问一句的不动外壳
[[ "${1:-}" == info || "${1:-}" == --help || "${1:-}" == -h ]] || stop_shell
exec node "$here/bin/staging.mjs" "$@"
