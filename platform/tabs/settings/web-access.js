// 设置 › 连接 › 网页版：在本机壳 App 里开启后提供固定连接地址与访问密码，支持一键复制、重置密码与关闭。
import { queued } from '../../web/queued.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const T = s => (window.catboxT ? window.catboxT(s) : s);
const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (u, data = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(data) })
  .catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; })
  .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error(errOf(r, j, '没连上，稍后再试')); return j; });

async function copyText(btn, text) {
  btn.dataset.was ??= btn.textContent;   // 连点时不把「已复制」当成原来的字
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    btn.textContent = T('已复制');
    clearTimeout(btn.back);
    btn.back = setTimeout(() => { btn.textContent = btn.dataset.was; }, 1400);
  } catch { /* 剪贴板不可用时用户可直接选中复制 */ }
}

const WIPE = '退出的设备上存着的对话，要等它再连上一次才清得掉';
let busy = false, told = [];   // told：刚重置完说的几句
export const drawWebAccess = queued(drawWebAccessOnce);
async function drawWebAccessOnce() {
  const box = $('web-access'), acts = $('web-acts');
  if (!box || !acts) return;
  const info = await fetch('/api/devices/web', { headers: { 'X-Catbox': '1' } }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (!info) { box.replaceChildren(el('div', 'empty', '暂不可用')); acts.replaceChildren(); return; }
  const urls = Array.isArray(info.urls) ? info.urls : [];
  const enabled = !!info.enabled;

  const update = async (btn, patch) => {
    if (busy) return;
    busy = true;
    btn.setAttribute('aria-busy', 'true');
    told = [];
    try {
      const r = await post('/api/devices/web', patch);
      if (r.out != null) told = [...(r.out ? [`已重置，${r.out} 台用密码登录的设备退出了`, WIPE] : ['已重置，没有别的设备是用密码登录的']), ...(r.unsure ? [`还有 ${r.unsure} 台是以前连的，分不清是不是用密码登录的，没有动`, '不认得的，到「设备」里移除'] : [])];
    } catch (e) {
      alert(T(e.message || '没连上，稍后再试'));
    } finally {
      busy = false;
      await drawWebAccess();
      btn.removeAttribute('aria-busy');
    }
  };

  if (!enabled) {
    const on = el('button', 'int-btn main', '开启'); on.type = 'button';
    on.onclick = () => update(on, { enabled: true });
    acts.replaceChildren(on);
    const row = el('div', 'int-row dim');
    const infoCol = el('div', 'int-info');
    const top = el('div', 'int-top');
    top.append(el('span', 'int-dot'), el('b', '', '未开启'));
    infoCol.append(top);
    row.append(infoCol);
    box.replaceChildren(row);
    return;
  }

  const copyAll = el('button', 'int-btn main', '复制链接和密码'); copyAll.type = 'button';
  copyAll.disabled = !urls.length || !info.password;
  copyAll.onclick = () => copyText(copyAll, `${urls[0]}\n${info.password}`);
  const off = el('button', 'int-btn', '停用'); off.type = 'button';
  off.onclick = () => update(off, { enabled: false });
  acts.replaceChildren(copyAll, off);

  const rows = [];

  // 第一行：链接地址
  const urlRow = el('div', 'int-row web-row');
  const urlCol = el('div', 'int-info');
  const urlTop = el('div', 'int-top');
  urlTop.append(el('span', `int-dot${urls.length ? ' on' : ' warn'}`), el('b', '', '地址'));
  urlCol.append(urlTop);
  if (urls.length) {
    const mainUrl = el('code', 'web-code', urls[0]); mainUrl.translate = false;
    urlCol.append(mainUrl);
    if (urls.length > 1) {
      const more = el('details', 'pairmore');
      more.append(el('summary', '', '更多地址'));
      const rest = el('div', 'links-rest');
      for (const u of urls.slice(1)) { const c = el('code', 'web-code', u); c.translate = false; rest.append(c); }
      more.append(rest);
      urlCol.append(more);
    }
  } else {
    urlCol.append(el('div', 'int-val', '外网入口未就绪'));
  }
  const urlActs = el('div', 'int-acts');
  if (urls.length) {
    const cp = el('button', 'int-btn', '复制'); cp.type = 'button';
    cp.onclick = () => copyText(cp, urls[0]);
    urlActs.append(cp);
  }
  urlRow.append(urlCol, urlActs);
  rows.push(urlRow);

  // 第二行：访问密码
  const pwRow = el('div', 'int-row web-row');
  const pwCol = el('div', 'int-info');
  const pwTop = el('div', 'int-top');
  pwTop.append(el('b', '', '密码'));
  pwCol.append(pwTop);
  const pwCode = el('code', 'web-code web-pw', info.password); pwCode.translate = false;
  pwCol.append(pwCode);
  const notes = el('div', 'web-notes');
  for (const line of told.length ? told : ['重置后，用密码登录的设备都会退出，要重新输新密码', WIPE]) notes.append(el('div', 'web-note', line));
  const pwActs = el('div', 'int-acts');
  const cpPw = el('button', 'int-btn', '复制'); cpPw.type = 'button';
  cpPw.onclick = () => copyText(cpPw, info.password);
  const reset = el('button', 'int-btn', '重置密码'); reset.type = 'button';
  reset.onclick = () => update(reset, { reset: true });
  pwActs.append(cpPw, reset);
  pwRow.append(pwCol, pwActs, notes);
  rows.push(pwRow);

  box.replaceChildren(...rows);
}
