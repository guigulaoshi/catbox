#!/bin/zsh
# CatBox 安卓一键打包、装机配对与真机 WebView DOM 验收脚本
# 用法：
#   deploy-and-verify.sh                     打包并装到 USB 真手机，自动配对并做真机验收
#   deploy-and-verify.sh --verify-only [dev] 仅验收已装好的真机/模拟器，不重打 APK
#   deploy-and-verify.sh --staging <dev>     打成单独的「猫窝测试」App 装到指定设备，连试用版并验收；正式 App 不动

# 写错的参数停下：走默认分支会给 USB 真手机打包、装正式 App
self="$0"   # 函数里的 $0 是函数名
usage() { awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' "$self"; }
case "${1:-}" in
  --help|-h) usage; exit 0 ;;
  '') [[ $# == 0 ]] && bad="" || bad="''" ;;
  --staging|--verify-only) bad=""; [[ "${2:-}" != -* ]] || bad="$2"; [[ $# -le 2 ]] || bad="$3" ;;
  *) bad="$1" ;;
esac
[[ -z "$bad" ]] || { echo "不认识的参数「$bad」，什么都没做" >&2; usage >&2; exit 2; }
set -euo pipefail

here="${0:A:h}"
catbox_root="${here:h:h:h}"
plat="$catbox_root/platform"
mode="${1:-deploy}"
target_dev="${2:-}"
app_id=local.catbox.workbench; [[ "$mode" != --staging ]] || app_id=local.catbox.workbench.test

pick_usb_phones() {
  adb devices 2>/dev/null | awk -F'\t' '$2=="device" && $1 !~ /^emulator-/ {print $1}'
}

if [[ "$mode" == "--staging" ]]; then
  [[ -n "$target_dev" ]] || { echo "用法：deploy-and-verify.sh --staging <adb设备号>" >&2; exit 2; }
  "$plat/scripts/build-android.sh" --staging "$target_dev"
  devs=("$target_dev")
  sleep 2.5
elif [[ "$mode" == "--verify-only" ]]; then
  if [[ -n "$target_dev" ]]; then
    devs=("$target_dev")
  else
    devs=(${(f)"$(pick_usb_phones)"})
  fi
  (( ${#devs} )) || { echo "未检测到 USB 真手机，请连接手机或指定设备号" >&2; exit 1; }
else
  "$plat/scripts/build-android.sh"
  devs=(${(f)"$(pick_usb_phones)"})
  (( ${#devs} )) || { echo "未检测到 USB 真手机，已仅完成 APK 打包" >&2; exit 1; }
  sleep 3
fi

port=19341
for dev in $devs; do
  model="$(adb -s "$dev" shell getprop ro.product.model 2>/dev/null | tr -d '\r' || echo "$dev")"
  pid=""
  for i in {1..10}; do
    pid="$(adb -s "$dev" shell pidof "$app_id" 2>/dev/null | tr -d '\r' || true)"
    [[ -n "$pid" ]] && break
    sleep 0.5
  done
  [[ -n "$pid" ]] || { echo "❌ $model ($dev)：CatBox 进程未启动" >&2; exit 1; }

  adb -s "$dev" forward "tcp:$port" "localabstract:webview_devtools_remote_$pid" >/dev/null
  trap 'adb -s "$dev" forward --remove "tcp:$port" >/dev/null 2>&1 || true' EXIT

  node "$here/verify.mjs" "$port" "$model" "$dev" "$mode"

  adb -s "$dev" forward --remove "tcp:$port" >/dev/null 2>&1 || true
done
