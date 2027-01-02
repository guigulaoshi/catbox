#!/usr/bin/env node
// 连上真机 WebView 看首屏对不对，由 deploy-and-verify.sh 调：verify.mjs <转发好的端口> <机型> <设备号> <模式>
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 首屏哪里不对；对了回空串。look 是 null：页面或对话框还没出来
export function wrongWith(look) {
  if (!look) return '页面或对话 iframe 未就绪';
  const tabs = look.topTabs.join(',');
  if (!look.mtopVisible || (tabs !== '列表,对话,页面' && tabs !== 'Chats,Chat,Tabs') || !look.hasRefresh) return `手机顶栏异常: ${JSON.stringify(look)}`;
  if (!look.dataPhone || !look.mmodelVisible || look.visibleDesktopPicks !== 0) return `手机底栏未正确进入单胶囊模式: ${JSON.stringify(look)}`;
  return '';
}
// 对话页的元素先到、脚本后跑，刚出来时还没切成手机样子：一直看到对了为止，到时限还不对才算错，报最后看到的样子
export async function settle(read, { ms = 15000, every = 300, now = Date.now, pause = t => new Promise(r => setTimeout(r, t)) } = {}) {
  const end = now() + ms;
  for (;;) {
    const look = await read(), bad = wrongWith(look);
    if (!bad) return look;
    if (now() >= end) throw new Error(bad);
    await pause(every);
  }
}

const LOOK = `(() => {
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
})()`;

async function main(port, mode) {
  let wsUrl = '';
  for (let i = 0; i < 20 && !wsUrl; i++) {
    try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.webSocketDebuggerUrl)?.webSocketDebuggerUrl || ''; } catch { /* 还没起来 */ }
    if (!wsUrl) await new Promise(r => setTimeout(r, 200));
  }
  if (!wsUrl) throw new Error('连不上真机 WebView DevTools（正式包默认关闭调试：请先在手机端「系统 › 设置 › 通用」打开「WebView 调试」，验完再关掉）');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map();
  // 验到一半 App 崩了、连接断了：在等的要报错，不然 node 没事可做、以退出码 0 走掉，当成验过了
  ws.onclose = () => { for (const p of pending.values()) p.rej(new Error('调试连接断开')); pending.clear(); };
  ws.onmessage = ev => { const m = JSON.parse(ev.data), p = pending.get(m.id); if (!p) return; pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  try {
    const look = await settle(async () => (await send('Runtime.evaluate', { returnByValue: true, expression: LOOK })).result?.value || null);
    if (mode !== '--staging') {
      const devs = await fetch(`${process.env.CATBOX_API || 'http://127.0.0.1:4500'}/api/devices`).then(x => x.json()).catch(() => null);   // 正式 App 配的那一套
      if (!devs?.devices?.some(x => x.online)) throw new Error('正式版未检测到在线配对设备');
    }
    return look;
  } finally { ws.close(); }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [port, model, dev, mode] = process.argv.slice(2);
  main(port, mode).then(r => console.log(`✅ 真机验收通过：${model} (${dev}) · 宽 ${r.innerW}px · 顶栏 [${r.topTabs.join('/')}] · 底栏单胶囊 [${r.mmodelLabel || '就绪'}]`),
    e => { console.error(`❌ ${model} (${dev}) 验收失败：`, e.message); process.exit(1); });
}
