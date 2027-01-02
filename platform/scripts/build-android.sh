#!/bin/zsh
# 把 CatBox 打成安卓 App（android/），并装到 USB 连着的手机上带入配对地址和证书指纹：
#   scripts/build-android.sh                      打包并装到 USB 真手机（自动配对正式版 4502）
#   scripts/build-android.sh --apk-only <路径>     只打 APK 不装
#   scripts/build-android.sh --staging <设备号>    打成单独的「猫窝测试」App 装到指定设备/模拟器，经 adb reverse 连这份工作树的试用版；正式 App 不动
#   scripts/build-android.sh --staging-off <设备号> 从那台设备上卸掉「猫窝测试」
# 不用 Gradle：aapt2 + javac + d8 + zipalign + apksigner，几秒打完。
[[ " $* " == *" --help "* || " $* " == *" -h "* ]] && { awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' "$0"; exit 0; }
set -euo pipefail
here="${0:A:h}"; repo="${here:h}"; src="$repo/android"
sdk="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
bt="$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)"
jar="$(ls -d "$sdk"/platforms/android-* | sort -V | tail -1)/android.jar"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}"; export PATH="$JAVA_HOME/bin:$PATH"

default_home="$HOME/.catbox"
[[ "${repo:t}" == platform && -d "${repo:h}/runtime" ]] && default_home="${repo:h}/runtime"
[[ -d "$HOME/CatBox/runtime" ]] && default_home="$HOME/CatBox/runtime"
run="${CATBOX_HOME:-$default_home}"; mkdir -p "$run"

mode="${1:-}"
# 写错的参数停下：走默认分支会打包并装到真手机上
# 后面跟的也查：「--force --staging …」漏看了也会装成正式包
bad="$mode"; rest=()
case "$mode" in ''|--force) bad="" rest=("${@:2}") ;; --apk-only|--staging|--staging-off) bad="" rest=("${@:3}"); [[ "${2:-}" != -* ]] || bad="$2" ;; esac
for arg in "${rest[@]}"; do [[ "$arg" == --force ]] || bad="$arg"; done
[[ -z "$bad" ]] || { echo "不认识的参数「$bad」，什么都没做" >&2; echo "用法：build-android.sh [--apk-only <路径> | --staging <设备号> | --staging-off <设备号>] [--force]" >&2; exit 2; }
force_build=0
for arg in "$@"; do [[ "$arg" == "--force" ]] && force_build=1; done
# 「猫窝测试」：包名另起一个，跟正式 App 并排装，各有各的数据和通知
app_id=local.catbox.workbench; rename=()
if [[ "$mode" == --staging || "$mode" == --staging-off ]]; then
  app_id=local.catbox.workbench.test; rename=(--rename-manifest-package "$app_id")
  dev="${2:?$mode 后面写 adb 设备号}"
fi
if [[ "$mode" == --staging-off ]]; then adb -s "$dev" uninstall "$app_id"; exit; fi
if [[ "$mode" == --staging ]]; then
  command -v adb >/dev/null || { echo "缺 adb，装不上去：node platform/bin/tools.mjs ensure adb" >&2; exit 1; }
  port="$(node "$repo/bin/staging.mjs" info 2>/dev/null | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).port" 2>/dev/null)" || true
  [[ -n "$port" ]] || { echo "试用版没在跑，先跑 node platform/bin/staging.mjs" >&2; exit 1; }
fi

out="$run/CatBox.apk"
[[ "$mode" == "--apk-only" ]] && out="${2:?--apk-only 后面写 apk 放哪}"

# 正式包源码指纹没变、现成 APK 跟元数据的校验码对得上时直接复用（不重复打包、不平白涨 versionCode）；加 --force 才强行重打
reuse_ok=0
if [[ "$mode" != "--staging" && "$force_build" == "0" && -f "$out" && -f "${out}.json" ]]; then
  if node --input-type=module -e '
    import fs from "node:fs";
    import { pathToFileURL } from "node:url";
    import { createHash } from "node:crypto";
    const [apk, metaFile, repoDir] = process.argv.slice(1);
    const { androidSrcStamp } = await import(pathToFileURL(`${repoDir}/core/android-update.mjs`).href);
    const m = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    process.exit(m && m.packageName === "local.catbox.workbench" && m.srcStamp && m.srcStamp === androidSrcStamp(repoDir) && m.sha256 === createHash("sha256").update(fs.readFileSync(apk)).digest("hex") ? 0 : 1);
  ' "$out" "${out}.json" "$repo" 2>/dev/null; then
    reuse_ok=1
    echo "源码未变，复用现成安装包：$out"
  fi
fi

if [[ "$reuse_ok" == "0" ]]; then
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
[[ "$mode" == "--staging" ]] && out="$tmp/CatBox-test.apk"
cp -R "$src/res" "$tmp/res"; mkdir -p "$tmp/res/drawable-nodpi"
[[ "$mode" != --staging ]] || sed -i '' 's#<string name="app">[^<]*</string>#<string name="app">猫窝测试</string>#' "$tmp/res/values/strings.xml"
swift "$here/icon.swift" "$repo/web/logo.svg" "$tmp/res/drawable-nodpi/icon_front.png" 432 inset=0.63
"$bt/aapt2" compile --dir "$tmp/res" -o "$tmp/res.zip"
ver_code="$(( $(date +%s) / 10 ))"
ver_name="$(date +%Y.%m.%d)"
cp "$src/AndroidManifest.xml" "$tmp/AndroidManifest.xml"
[[ "$mode" != --staging ]] || sed -i '' "s#android:authorities=\"local.catbox.workbench.files\"#android:authorities=\"${app_id}.files\"#" "$tmp/AndroidManifest.xml"
"$bt/aapt2" link -o "$tmp/base.apk" -I "$jar" --manifest "$tmp/AndroidManifest.xml" ${rename[@]+"${rename[@]}"} --java "$tmp/gen" "$tmp/res.zip" \
  --min-sdk-version 29 --target-sdk-version 34 --version-code "$ver_code" --version-name "$ver_name"
mkdir -p "$tmp/classes" "$tmp/dex"
# 编译出错要停下：只滤掉警告再显示，退出码照 javac 的（以前被 || true 吞了，编译失败也打出一个空壳 APK 说「打好了」）
javac_ok=0
java_files=("$tmp/gen"/**/*.java(N) "$src/src"/**/*.java(N))
javac -nowarn -source 11 -target 11 -cp "$jar" -d "$tmp/classes" "${java_files[@]}" >"$tmp/javac.log" 2>&1 || javac_ok=$?
grep -v '^警告\|^warning\|^注\|^Note' "$tmp/javac.log" || true
(( javac_ok == 0 )) || { echo "安卓编译出错，没打包" >&2; exit 1; }
class_files=("$tmp/classes"/**/*.class(N))
"$bt/d8" --lib "$jar" --min-api 29 --output "$tmp/dex" "${class_files[@]}"
(cd "$tmp/dex" && zip -q -j "$tmp/base.apk" classes.dex)
"$bt/zipalign" -f 4 "$tmp/base.apk" "$tmp/aligned.apk"

# 签名钥匙：总仓库根目录 signing/ 里有发布钥匙就用它（发 Release、自己手机升级都是同一把）；没有（开源用户）用这台机器运行目录里的，没有就生成一把
ks="$run/android.keystore"
[[ "${repo:t}" == platform && -f "${repo:h}/signing/android.keystore" ]] && ks="${repo:h}/signing/android.keystore"
[[ "$mode" != "--apk-only" || -f "$ks" ]] || ks="$tmp/android.keystore"
# 签名口令不写死在脚本里：优先环境变量 CATBOX_ANDROID_KEYSTORE_PASS，其次运行目录 android-keystore.pass（权限 600）；
# 首次自动生成本地钥匙时随机生成并写入 android-keystore.pass；已有钥匙但缺少口令则报错退出。
ks_pass_file="$run/android-keystore.pass"
ks_pass="${CATBOX_ANDROID_KEYSTORE_PASS:-}"
if [[ -z "$ks_pass" && -f "$ks_pass_file" ]]; then
  ks_pass="$(head -n 1 "$ks_pass_file" | tr -d '\r\n')"
fi
if [[ ! -f "$ks" ]]; then
  if [[ -z "$ks_pass" ]]; then
    ks_pass="$(openssl rand -hex 24 2>/dev/null || node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
    if [[ "$ks" != "$tmp/"* ]]; then
      (umask 077 && print -r -- "$ks_pass" > "$ks_pass_file")
      chmod 600 "$ks_pass_file"
    fi
  fi
  CATBOX_KS_PASS="$ks_pass" keytool -genkeypair -keystore "$ks" -storepass:env CATBOX_KS_PASS -keypass:env CATBOX_KS_PASS -alias catbox -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=CatBox" >/dev/null 2>&1
elif [[ -z "$ks_pass" ]]; then
  print -r -- "缺少安卓签名钥匙口令（$ks）：请设置环境变量 CATBOX_ANDROID_KEYSTORE_PASS，或将口令写入 $ks_pass_file（chmod 600）" >&2
  exit 1
fi
# 先签到旁边的临时名，成了再换上：签失败时上一个好包还在，手机正在下的也不会读到半截
signing="${out}.signing.apk"
CATBOX_KS_PASS="$ks_pass" "$bt/apksigner" sign --ks "$ks" --ks-pass env:CATBOX_KS_PASS --key-pass env:CATBOX_KS_PASS --out "$signing" "$tmp/aligned.apk" || { rm -f "$signing" "${signing}.idsig"; exit 1; }
rm -f "${signing}.idsig" "${out}.idsig"
mv -f "$signing" "$out"
if [[ "$mode" != "--staging" ]]; then
  node --input-type=module -e '
    import fs from "node:fs";
    import crypto from "node:crypto";
    import { pathToFileURL } from "node:url";
    const [out, pkg, code, name, repoDir] = process.argv.slice(1);
    const { androidSrcStamp } = await import(pathToFileURL(`${repoDir}/core/android-update.mjs`).href);
    const buf = fs.readFileSync(out);
    const meta = {
      packageName: pkg,
      versionCode: Number(code),
      versionName: name,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      size: buf.length,
      builtAt: Date.now(),
      srcStamp: androidSrcStamp(repoDir),
    };
    fs.writeFileSync(`${out}.json.tmp`, `${JSON.stringify(meta, null, 2)}\n`);
    fs.renameSync(`${out}.json.tmp`, `${out}.json`);
  ' "$out" "$app_id" "$ver_code" "$ver_name" "$repo"
fi
echo "打好了：$out"
fi

[[ "$mode" != "--apk-only" ]] || exit 0
command -v adb >/dev/null || exit 0
# 装机时占住这台手机：别的对话也在用它就排队
with_phone() { local dev="$1"; shift; node "$repo/bin/lock.mjs" "adb:$dev" --what "装安卓 App" -- "$@"; }

if [[ "$mode" == "--staging" ]]; then
  adb -s "$dev" reverse "tcp:$port" "tcp:$port" >/dev/null
  with_phone "$dev" adb -s "$dev" install -r "$out" >/dev/null
  echo "「猫窝测试」装到 $dev 上了（试用版 $port）"
  adb -s "$dev" shell am start -n "$app_id/local.catbox.workbench.Pair" --es direct "http://127.0.0.1:$port/" >/dev/null
  exit 0
fi

phones=(${(f)"$(adb devices 2>/dev/null | awk -F'\t' '$2=="device" && $1 !~ /^emulator-/ {print $1}')"})
(( ${#phones} )) || { echo "没检测到 USB 真手机，APK 在 $out"; exit 0; }
for phone in $phones; do
  with_phone "$phone" adb -s "$phone" install -r "$out" >/dev/null
  echo "装到手机 $phone 上了"
  api="${CATBOX_API:-http://127.0.0.1:${CATBOX_PORT:-4500}}"
  info="$(curl -s --max-time 3 -X POST -H 'X-Catbox: 1' "$api/api/devices/pair" || true)"
  links="$(print -r -- "$info" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log((d.links||[]).join(','));" 2>/dev/null || true)"
  pin="$(print -r -- "$info" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.pin||'');" 2>/dev/null || true)"
  if [[ -n "$links" && -n "$pin" ]]; then
    adb -s "$phone" shell am start -n local.catbox.workbench/.Pair --es links "$links" --es pin "$pin" >/dev/null
    echo "配对地址和证书指纹已带入 $phone"
  else
    echo "正式版服务没开或没配证书，未自动带入地址" >&2
  fi
done
