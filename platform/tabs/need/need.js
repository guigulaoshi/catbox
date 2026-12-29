// 对话的模板要的工具（template.json 的 requiresTools，必须的）没装时，外壳把这一页换成这里：列出缺的、多大；
// 平台能直接装的给「安装」，要密码或手动下载的给出命令（能复制）或下载地址。都装好了换回真页面。
const $ = id => document.getElementById(id);
const q = new URLSearchParams(location.search);
const target = q.get('url') || '', chat = q.get('id') || '';
const named = q.get('tools') || '';   // 点名要哪几样（弹窗里开的）：装好了关掉弹窗
const en = document.documentElement.lang === 'en';
const T = s => (window.catboxT ? window.catboxT(s) : s);
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (p, body) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(async r => { const j = await r.json().catch(() => ({})); return r.ok ? j : { ...(j && typeof j === 'object' ? j : {}), error: errOf(r, j, '没连上，稍后再试') }; }, () => ({ error: '没连上' }));   // 连不上（服务在重启、手机断网）也回个错，按钮变回「重试」，不一直卡在「正在装」

function row(t) {
  const li = el('li'), top = el('div', 'top'), why = el('div', 'err');
  why.hidden = true;
  const name = el('span', 'name', t.name); name.translate = false;
  top.append(name, el('span', 'size', `约 ${t.size} MB`));
  if (t.install.how === 'auto') {
    const b = el('button', '', t.state === 'running' ? (t.progress ? `正在装 ${t.progress}%` : '正在装') : t.state === 'failed' ? '重试' : '安装');
    b.type = 'button'; b.disabled = t.state === 'running';
    // 没装起来（装失败、连不上）：按钮回到「重试」，下面写为什么
    b.onclick = async () => {
      b.disabled = true; b.textContent = '正在装'; why.hidden = true;
      const r = await post('/api/tools/install', { id: t.id });
      if (r.error) { b.disabled = false; b.textContent = '重试'; why.textContent = T(r.error === '没连上' ? '没连上，稍后再试' : r.error); why.hidden = false; }
    };
    top.append(b);
  }
  li.append(top, el('div', 'use', en ? t.en?.use || t.use : t.use));
  if (t.install.how === 'user') {
    const text = t.install.then ? `${t.install.text} && ${t.install.then}` : t.install.text;
    const cmd = el('div', 'cmd');
    const isLink = /^https?:\/\//.test(text);
    if (isLink) { const a = el('a', '', '去下载'); a.href = text; a.target = '_blank'; a.rel = 'noopener'; cmd.append(a); }
    else {
      const code = el('code', '', text); code.translate = false;
      const c = el('button', '', '复制'); c.type = 'button';
      c.onclick = async () => { const ok = await (async () => navigator.clipboard.writeText(text))().then(() => true, () => false); c.textContent = T(ok ? '已复制' : '没复制上'); };
      cmd.append(code, c);
    }
    if (!isLink) li.append(el('div', 'use', '要在终端里跑'));
    li.append(cmd);
  }
  if (t.state === 'failed') { const e = el('div', 'err', `没装上：${t.error}`); li.append(e); }
  li.append(why);
  return li;
}
let busy = false, again = false, timer = 0;
async function check() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    const r = await fetch(`/api/tools/missing?${named ? `tools=${encodeURIComponent(named)}` : `id=${encodeURIComponent(chat)}`}`, { cache: 'no-store' }).then(x => (x.ok ? x.json() : null)).catch(() => null);
    const missing = r?.missing || [];
    // 正在装的隔两秒看一次进度
    clearTimeout(timer);
    if (missing.some(t => t.state === 'running')) timer = setTimeout(check, 2000);
    if (r && !missing.length && named) { window.parent.postMessage({ catbox: 'popup-close' }, '*'); $('list').replaceChildren(el('li', 'fail', '装好了')); return; }
    if (r && !missing.length && target) {
      // 本机服务的页：交给等待页，服务没起来它先叫醒，起来了自己换过去
      const svc = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+/.test(target) || /^\/svc\/\d+/.test(target);
      // 只跳 http(s) 和本站路径：javascript: 之类的不跳
      if (!svc && !/^(?:https?:\/\/|\/(?![\/\\]))/i.test(target)) return;
      location.replace(svc ? `/raw/catbox/tabs/wait/index.html?${new URLSearchParams({ id: chat, url: target, lang: document.documentElement.lang === 'en' ? 'en' : 'zh' })}` : target);
      return;
    }
    // 没问到（连不上）：说一声，不画成空的
    if (!r) { $('list').replaceChildren(el('li', 'fail', '没连上，稍后再试')); return; }
    $('list').replaceChildren(...missing.map(row));
  } finally { busy = false; if (again) { again = false; void check(); } }
}
const onEvent = () => void check();
// 全屏铺进挖孔区时外壳发来要让开多少（安卓上框里的 env() 恒为 0）
addEventListener('message', e => {
  if (e.source !== window.parent || e.data?.catbox !== 'safe') return;
  for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`);
});
if ('BroadcastChannel' in window && window.parent !== window) new BroadcastChannel('catbox-events').addEventListener('message', e => { if (e.data?.topic === 'tools') onEvent(); });
else if (typeof EventSource !== 'undefined') new EventSource('/api/events').addEventListener('tools', onEvent);
await check();
