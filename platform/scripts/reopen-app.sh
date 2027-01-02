#!/bin/zsh
# 重开 CatBox 的 Mac 应用（打包完换上新的）：退出再打开。退出会停掉全部服务、断开所有对话，再打开时重新起、自动接着做；
# 有对话在干活时外壳会弹窗问，所以别在对话里跑，打包完请用户自己退出再打开。
# 用法：scripts/reopen-app.sh [应用在哪，默认 ~/Applications/CatBox.app]
# 有项目在忙（直播中，见 catbox.json 的 busy）就不重开：重开会关掉项目在窗口里开的网页（直播间读评论的那些）。
[[ " $* " == *" --help "* || " $* " == *" -h "* ]] && { awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' "$0"; exit 0; }
[[ $# -le 1 && "${1:-}" != -* ]] || { echo "不认识的参数「$*」，什么都没做" >&2; echo "用法：scripts/reopen-app.sh [应用在哪]" >&2; exit 2; }
set -u
app="${1:-$HOME/Applications/CatBox.app}"
api="${CATBOX_API:-http://127.0.0.1:${CATBOX_PORT:-4500}}"
busy="$(curl -s -m 8 "$api/api/busy" | /usr/bin/python3 -c 'import sys,json; print("、".join(json.load(sys.stdin).get("busy",[])))' 2>/dev/null)"
[[ -z "$busy" ]] || { echo "「$busy」正在忙（直播中），不重开" >&2; exit 1; }
osascript -e 'tell application id "local.catbox.workbench" to quit' >/dev/null 2>&1
for i in {1..50}; do pgrep -f "$app/Contents/MacOS/" >/dev/null || break; sleep 0.2; done
if pgrep -f "$app/Contents/MacOS/" >/dev/null; then echo "CatBox 还没退出（可能在问要不要打断正在干活的对话）。退出后再打开它，新的才换上" >&2; exit 1; fi
open "$app"
