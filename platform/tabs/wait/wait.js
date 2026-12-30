// 服务型页面（本机服务的地址）连不上时外壳换成这页：写出是哪个服务没在跑、平台能起的给「启动服务」；
// 服务一有动静（procs 事件）或点了启动，就再探一次，通了就换回真页面。
import { queued } from '../../web/queued.js';
const $ = id => document.getElementById(id);
const q = new URLSearchParams(location.search);
const rawTarget = q.get('url') || '', id = q.get('id') || '';
// 只跳同源站内路径（非 // 或 /\）或本机 http 服务，不接受 data:/javascript:/外站地址
// 带控制字符的不收：浏览器解析时会删掉制表符、换行，/<制表符>/外站 就成了 //外站
const safeTarget = u => (/[\x00-\x1f]/.test(u) ? false : /^\/(?![/\\])/.test(u) || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/i.test(u)) ? u : '';
const target = safeTarget(rawTarget);
const port = (/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(target) || /^\/svc\/(\d+)/.exec(target) || [])[1] || '';
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };

// 通没通：同源 /svc/ 看状态码，跨端口的只看连不连得上。
// probe=1 绕过离线缓存问真的（不然服务停了也拿到存着的 200）；电脑本身连不上时才看有没有存着的页
async function up() {
  try {
    if (target.startsWith('/')) {
      const real = new URL(target, location.origin); real.searchParams.set('probe', '1');
      return (await fetch(real, { cache: 'no-store' }).catch(() => fetch(target, { cache: 'no-store' }))).status !== 502;
    }
    await fetch(target, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(2500) });
    return true;
  } catch { return false; }
}
let svc = null, woke = false, leaving = false;
// 端口用不了（模板服务端口平移后超范围、撞车），或上面是另一套猫窝的服务：写一句原因，不连
const portWhy = q.get('why') || '';
function explain(kind, n) {
  const en = window.catboxLang === 'en';
  const text = {
    range: en ? `This copy of CatBox runs on a different port, and the template service port ${n} is out of range (1024–65535). Set CATBOX_SVC_OFFSET to another offset and restart CatBox.`
      : `这一套猫窝换了端口，模板服务要用的端口 ${n} 超出范围（1024–65535）。设环境变量 CATBOX_SVC_OFFSET 换一个偏移，再重启猫窝。`,
    clash: en ? `The template service port ${n} collides with a CatBox port. Set CATBOX_SVC_OFFSET to another offset and restart CatBox.`
      : `模板服务要用的端口 ${n} 跟猫窝自己的端口撞了。设环境变量 CATBOX_SVC_OFFSET 换一个偏移，再重启猫窝。`,
    offset: en ? 'CATBOX_SVC_OFFSET must be a whole number. Fix it and restart CatBox.' : '环境变量 CATBOX_SVC_OFFSET 要是一个整数。改好后重启猫窝。',
    foreign: en ? `Port ${n} is used by another copy of CatBox, so this page does not connect to it. Stop that copy’s service, or give this copy another offset with CATBOX_SVC_OFFSET.`
      : `端口 ${n} 上是另一套猫窝的服务，没有连它。停掉那一套的服务，或用 CATBOX_SVC_OFFSET 给这一套换个端口偏移。`,
  }[kind];
  $('what').textContent = text || '';
  $('go').hidden = true;
}
const otherSet = async () => !!port && await fetch(`/api/procs/owner?port=${port}`).then(r => (r.ok ? r.json() : null)).then(j => !!j?.foreign).catch(() => false);
let whatWas = null;
// procs 事件、网络恢复、切回前台、点启动都会来问：排队探
const check = queued(checkOnce);
async function checkOnce() {
  whatWas ??= $('what').innerHTML;
  if (portWhy) return explain(portWhy, q.get('port') || '');
  if (await otherSet()) return explain('foreign', port);
  if (whatWas !== $('what').innerHTML) $('what').innerHTML = whatWas;
  if (target && await up()) { leaving = true; location.replace(target); return; }
  const list = id ? (await fetch(`/api/procs?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null))?.services || [] : [];
  svc = list.find(s => String(s.port) === port) || null;
  $('svc').textContent = svc ? svc.name : (port ? `127.0.0.1:${port}` : '');
  $('go').hidden = !svc?.managed;
  // 服务是按需起停、睡着了的：自动叫醒一次，听上就换回真页面
  if (svc?.asleep && !woke) {
    woke = true;
    const r = await fetch('/api/procs/wake', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ port: svc.port, wait: 15000 }) }).then(async x => { const j = await x.json().catch(() => null); return x.ok ? j : (j && typeof j === 'object' ? { ...j, ok: false } : null); }).catch(() => null);
    if (r?.up) void check();   // 排在这一遍后面再探；在里面等它会互相等死
  }
}
const errOf = (x, j, fb = '没起来') => (window.catboxErr ? window.catboxErr(x.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
// 点了启动没起来（平台不让起、起了就退）：写一句为什么，不是点了没反应
const why = text => { $('why').textContent = text || ''; $('why').hidden = !text; };
const pollMs = Math.max(10, Math.min(2000, Number(q.get('pollMs')) || 800));
$('go').onclick = async () => {
  const btn = $('go'), orig = btn.textContent;
  btn.disabled = true; btn.textContent = window.catboxT ? window.catboxT('正在启动…') : '正在启动…'; why('');
  const r = await fetch('/api/procs/start', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ owner: svc.owner, name: svc.name }) }).then(async x => { const j = await x.json().catch(() => null); return x.ok ? j : { ...(j && typeof j === 'object' ? j : {}), ok: false, error: errOf(x, j, '没起来') }; }).catch(() => null);
  let ok = !r?.error;
  if (ok) { ok = false; for (let i = 0; i < 10 && !(ok = await up()); i++) await new Promise(res => setTimeout(res, pollMs)); }
  btn.disabled = false; btn.textContent = orig;
  if (!ok) why(r?.error || '没起来');
  await check();
};
const onEvent = () => void check();
// 全屏铺进挖孔区时外壳发来要让开多少（安卓上框里的 env() 恒为 0）
addEventListener('message', e => {
  if (e.source !== window.parent || e.data?.catbox !== 'safe') return;
  for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`);
});
if ('BroadcastChannel' in window && window.parent !== window) new BroadcastChannel('catbox-events').addEventListener('message', e => { if (e.data?.topic === 'procs') onEvent(); });
else if (typeof EventSource !== 'undefined') new EventSource('/api/events').addEventListener('procs', onEvent);
// 网络恢复、切回前台也再探一次
const recheck = () => { if (!leaving && !document.hidden) void check(); };
window.addEventListener('online', recheck);
document.addEventListener('visibilitychange', recheck);
// 第一次探完（连同睡着的自动叫醒那一次）之前只转圈，确定打不开了再露出说明
await check();
if (!leaving) { $('wait').hidden = true; document.querySelector('main').hidden = false; }
