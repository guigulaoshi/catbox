#!/bin/zsh
# 把 CatBox 的外壳（app/，和 Windows 共用一份代码）打成 Mac 应用：scripts/build-app.sh [放在哪个文件夹，默认 ~/Applications]（scripts/build-app.mjs 在 Mac 上就是调它）
# 要先在 app/ 里装好依赖（cd app && npm install；electron 和打包器只在 app/node_modules 里，不进 Git）。打出来的应用不进 Git。
# 应用里记着这份程序在哪（起服务用），程序挪了地方要重新打包。
[[ " $* " == *" --help "* || " $* " == *" -h "* ]] && { awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' "$0"; exit 0; }
[[ $# -le 1 && "${1:-}" != -* ]] || { echo "不认识的参数「$*」，什么都没做" >&2; echo "用法：scripts/build-app.sh [放在哪个文件夹]" >&2; exit 2; }
set -euo pipefail
here="${0:A:h}"; repo="${here:h}"; out="${1:-$HOME/Applications}"
packager="$repo/app/node_modules/.bin/electron-packager"
[[ -x "$packager" ]] || { echo "先在 $repo/app 里 npm install" >&2; exit 1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

# 图标：标志 web/logo.svg 垫上奶油色圆角方块（scripts/icon.swift 的 tile，按程序坞图标的版心留边），画成各个尺寸打成 icns
swift "$here/icon.swift" "$repo/web/logo.svg" "$tmp/icon.png" 1024 tile
set="$tmp/icon.iconset"; mkdir -p "$set"
for s in 16 32 128 256 512; do
  sips -z $s $s "$tmp/icon.png" --out "$set/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$tmp/icon.png" --out "$set/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$set" -o "$tmp/icon.icns"

# 程序在哪、用哪个 node 起服务（从程序坞打开时 PATH 里没有 Homebrew）
echo "{ \"dir\": [\"$repo\"], \"node\": \"$(command -v node)\" }" > "$tmp/repo.json"
"$packager" "$repo/app" "CatBox" --platform=darwin --arch="$(uname -m)" --out "$tmp/out" --overwrite --prune=true \
  --app-bundle-id=local.catbox.workbench --app-version=0.1.0 --icon="$tmp/icon.icns" --extend-info="$here/app-info.plist" \
  --extra-resource="$tmp/repo.json" --ignore='^/node_modules/\.cache' >/dev/null
built="$(ls -d "$tmp/out"/*/CatBox.app)"

# 签名：有本机那个自签名证书（钥匙串 catbox-signing 或 cupcat-signing，口令在 ~/Library/Application Support/CatBox/signing.pass）就用它，再打包还是同一个应用，系统给过的权限不用重新给；没有就临时签名。
signed=""
pass="$HOME/Library/Application Support/CatBox/signing.pass"
for kc in "$HOME/Library/Keychains/catbox-signing.keychain-db" "$HOME/Library/Keychains/"*-signing.keychain-db(N); do
  if [[ -f "$kc" && -f "$pass" ]] && security unlock-keychain -p "$(<"$pass")" "$kc" 2>/dev/null; then
    id="$(security find-identity -p codesigning "$kc" | sed -n 's/.*"\(.*\)".*/\1/p' | head -1)"
    [[ -n "$id" ]] && codesign --force --deep --keychain "$kc" -s "$id" "$built" && signed=1 && break
  fi
done
[[ -n "$signed" ]] || codesign --force --deep -s - "$built" >/dev/null 2>&1 || true

mkdir -p "$out"
rm -rf "$out/Catbox.app" "$out/CatBox.app"
mv "$built" "$out/CatBox.app"
echo "$out/CatBox.app"
