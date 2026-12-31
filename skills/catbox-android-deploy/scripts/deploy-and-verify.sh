#!/bin/zsh
# CatBox 安卓一键打包、装机配对与真机 WebView DOM 验收脚本
# 用法：
#   deploy-and-verify.sh                     打包并装到 USB 真手机，自动配对并做真机验收
#   deploy-and-verify.sh --verify-only [dev] 仅验收已装好的真机/模拟器，不重打 APK
#   deploy-and-verify.sh --staging <dev>     打成单独的「猫窝测试」App 装到指定设备，连试用版并验收；正式 App 不动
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

  PORT="$port" MODEL="$model" DEV="$dev" MODE="$mode" node -e '
  const port = process.env.PORT, model = process.env.MODEL, dev = process.env.DEV, mode = process.env.MODE;
  (async () => {
    let wsUrl = "";
    for (let i = 0; i < 20; i++) {
      try {
        const list = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json());
        const page = list.find(x => x.type === "page" && x.webSocketDebuggerUrl);
        if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!wsUrl) throw new Error("连不上真机 WebView DevTools（正式包默认关闭调试：请先在手机端「系统 › 设置 › 通用」打开「WebView 调试」，验完再关掉）");

    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0; const pending = new Map();
    // 验到一半 App 崩了、连接断了：在等的要报错，不然 node 没事可做、以退出码 0 走掉，当成验过了
    ws.onclose = () => { for (const p of pending.values()) p.rej(new Error("调试连接断开")); pending.clear(); };
    ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } };
    const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });

    let r = null;
    for (let i = 0; i < 15; i++) {
      const ev = await send("Runtime.evaluate", { returnByValue: true, expression: `(() => {
        const mtop = document.getElementById("mtop");
        const f = document.querySelector("#talks iframe:not([data-off])");
        const d = f?.contentDocument;
        const mmodel = d?.getElementById("mmodel");
        if (!mtop || !d || !mmodel) return null;
        return {
          url: location.href,
          innerW: window.innerWidth,
          mtopVisible: getComputedStyle(mtop).display !== "none",
          topTabs: [...document.querySelectorAll("#mtop .mtop-tabs button")].map(b => b.textContent.trim()),
          hasRefresh: !!document.getElementById("mtop-refresh"),
          dataPhone: d.documentElement.hasAttribute("data-phone"),
          mmodelVisible: getComputedStyle(mmodel).display !== "none",
          mmodelLabel: mmodel.querySelector(".mlabel")?.textContent || "",
          visibleDesktopPicks: [...d.querySelectorAll(".say .pick")].filter(b => getComputedStyle(b).display !== "none").length
        };
      })()` });
      if (ev.result?.value) { r = ev.result.value; break; }
      await new Promise(x => setTimeout(x, 300));
    }
    ws.close();
    if (!r) throw new Error("页面或对话 iframe 未就绪");
    const topKey = r.topTabs.join(",");
    if (!r.mtopVisible || (topKey !== "列表,对话,页面" && topKey !== "Chats,Chat,Tabs") || !r.hasRefresh) throw new Error("手机顶栏异常: " + JSON.stringify(r));
    if (!r.dataPhone || !r.mmodelVisible || r.visibleDesktopPicks !== 0) throw new Error("手机底栏未正确进入单胶囊模式: " + JSON.stringify(r));

    if (mode !== "--staging") {
      const devs = await fetch("http://127.0.0.1:4500/api/devices").then(x => x.json()).catch(() => null);   // 只查正式版
      if (!devs?.devices?.some(x => x.online)) throw new Error("正式版 4500 未检测到在线配对设备");
    }
    console.log(`✅ 真机验收通过：${model} (${dev}) · 宽 ${r.innerW}px · 顶栏 [${r.topTabs.join("/")}] · 底栏单胶囊 [${r.mmodelLabel || "就绪"}]`);
  })().catch(e => { console.error(`❌ ${model} (${dev}) 验收失败：`, e.message); process.exit(1); });
  '

  adb -s "$dev" forward --remove "tcp:$port" >/dev/null 2>&1 || true
done
