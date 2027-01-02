// 设置 › 连接 › 设备：配过对的手机、平板、别的电脑，和「连一台新的」配对面板。
import { queued } from '../../web/queued.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (u, data = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(data) }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }).then(async r => { const j = await r.json().catch(() => null); if (!r.ok) throw new Error(errOf(r, j, '没连上，稍后再试')); return j || {}; });

let pairLinks = [], pairPin = '', pairDigits = '', pairKnown = null, pairTimer = 0, pairHelp = false;
// 收起配对面板：点「收起」、配上了新设备或配对码 10 分钟过期。新设备照清单认（点配对时清单里没有的），不比时间：刚配过一台马上配下一台不算，别的电脑看时钟不准也不影响
const deviceKey = d => `${d.id}:${d.at}`;
const closePair = () => { pairLinks = []; pairPin = ''; pairDigits = ''; pairKnown = null; clearTimeout(pairTimer); };

export const drawDevices = queued(drawDevicesOnce);
async function drawDevicesOnce() {
  const box = $('devices'), acts = $('device-acts');
  if (!box) return;
  const j = await fetch('/api/devices').then(r => (r.ok ? r.json() : null)).catch(() => null);
  const list = j?.devices || [];
  if (pairKnown && list.some(d => !pairKnown.has(deviceKey(d)))) closePair();
  const open = !!pairLinks.length;

  // 「怎么连？」：点开才讲怎么把手机、平板连上，平时不占地方
  const how = el('button', 'int-btn', pairHelp ? '收起说明' : '怎么连？'); how.type = 'button';
  how.setAttribute('aria-expanded', String(pairHelp));
  how.onclick = () => { pairHelp = !pairHelp; void drawDevices(); };
  const pair = el('button', open ? 'int-btn' : 'int-btn main', open ? '收起' : '连一台新的'); pair.type = 'button';
  pair.onclick = async () => {
    pair.disabled = true; pair.setAttribute('aria-busy', 'true');
    if (open) closePair();
    else {
      try {
        const before = await fetch('/api/devices').then(r => (r.ok ? r.json() : null)).catch(() => null);
        const known = new Set((before?.devices || list).map(deviceKey));
        const r = await post('/api/devices/pair', {});
        if (!r.links?.length) throw new Error('外面的口没开，连不了别的设备');
        pairLinks = r.links;
        pairPin = r.pin || '';
        pairDigits = r.digits || '';
        pairKnown = known;
        pairTimer = setTimeout(() => { closePair(); void drawDevices(); }, 10 * 60e3);
      } catch (e) { alert(e.message); }
    }
    await drawDevices();
  };
  acts.replaceChildren(how, pair);

  const out = [];
  if (pairHelp) out.push(pairGuide());
  if (open) {
    // 苹果设备输 6 位码、安卓点第一条；其余地址与给安卓手动输入的长码收进「更多」
    const panel = el('div', 'pairbox');
    if (pairDigits) { const d = el('div', 'pairpin', pairDigits); d.translate = false; panel.append(d); }
    const l = el('div', 'links');
    const first = el('code', '', pairLinks[0]); first.translate = false; l.append(first);
    const rest = [...pairLinks.slice(1), ...(pairPin ? [pairPin] : [])];
    if (rest.length) {
      const more = el('details', 'pairmore');
      more.append(el('summary', '', '更多'));
      const inner = el('div', 'links-rest');
      for (const x of rest) { const c = el('code', '', x); c.translate = false; inner.append(c); }
      more.append(inner);
      l.append(more);
    }
    panel.append(l);
    out.push(panel);
  }
  // 没读到（连不上）不画成「暂无」
  if (!j) out.push(el('div', 'empty', '没连上，稍后再试'));
  else if (!list.length) out.push(el('div', 'empty', '暂无'));
  // 存着的对话要那台再连上一次才清得掉（web/wipe.js）；移除的是最后一台、又没开网页版的，外面的口 10 分钟后就关（lib/devices.mjs 的 needSite）
  const lone = list.length === 1 && !(await fetch('/api/devices/web', { headers: { 'X-Catbox': '1' } }).then(r => (r.ok ? r.json() : null)).catch(() => null))?.enabled;
  const wipeNote = lone ? '它上面存着的对话，要在移除后 10 分钟内再连上一次才清得掉' : '它上面存着的对话，要等它再连上一次才清得掉';
  for (const d of list) {
    const row = el('div', `int-row${d.online ? '' : ' dim'}`);
    const info = el('div', 'int-info');
    const top = el('div', 'int-top');
    const nm = el('b', '', d.name || (window.catboxT ? window.catboxT('未命名设备') : '未命名设备')); nm.translate = false;
    top.append(el('span', `int-dot${d.online ? ' on' : ''}`), nm);
    if (d.me) top.append(el('span', 'dev-me', '这台'));
    const val = el('div', 'int-val');
    if (d.seen) val.append(el('span', '', `上次连 ${new Date(d.seen).toLocaleString(window.catboxLang === 'en' ? 'en-US' : 'zh-CN')}`));
    if (d.tail) val.append(' · ', el('span', '', `地址尾段 ${d.tail}`));   // 有同名的才给，靠它认是哪台
    info.append(top, val);
    const rm = el('button', 'int-btn quiet', '移除'); rm.type = 'button';
    // 不弹系统确认框（Windows 外壳里按钮是英文、样子也跟界面不一样）：第一下变「确认移除」，4 秒内再点才移除
    rm.onclick = async () => {
      if (!rm.classList.contains('sure')) {
        rm.classList.add('sure');
        rm.textContent = window.catboxT ? window.catboxT('确认移除') : '确认移除';
        if (!info.querySelector('.dev-note')) info.append(el('div', 'dev-note', wipeNote));
        setTimeout(() => { if (rm.isConnected) { rm.classList.remove('sure'); rm.textContent = window.catboxT ? window.catboxT('移除') : '移除'; } }, 4000);
        return;
      }
      rm.disabled = true; rm.setAttribute('aria-busy', 'true');
      await post('/api/devices/remove', { id: d.id }).catch(e => alert(e.message));
      await drawDevices();
    };
    row.append(info, rm);
    out.push(row);
  }
  box.replaceChildren(...out);
}

// 连设备的说明：分 iPhone / iPad、安卓和要知道的几件事
function pairGuide() {
  const box = el('div', 'pairhelp');
  const part = (title, steps, ordered = true) => {
    const sec = el('section', '');
    sec.append(el('h4', '', title));
    const list = el(ordered ? 'ol' : 'ul', '');
    for (const t of steps) list.append(el('li', '', t));
    sec.append(list);
    box.append(sec);
  };
  part('iPhone / iPad', [
    '手机上装 Tailscale，登录和这台电脑同一个账号，打开连接。',
    '在这里点「连一台新的」。',
    '用 Safari 打开下面第一条地址。',
    '输入这里显示的 6 位数字。',
    '点 Safari 的「分享」→「添加到主屏幕」，以后从桌面图标打开。',
  ]);
  part('安卓', [
    '手机上装 Tailscale，登录同一个账号，打开连接。',
    '手机用 USB 线连上电脑，跟 Agent 说「把猫窝 App 装到我手机上」，它会装好并配对（步骤见仓库里的 docs/phone.md）。',
    '不装 App 也行：在这里点「连一台新的」，用手机浏览器打开下面第一条链接。',
  ]);
  part('要知道的', [
    '配对码 10 分钟内有效，只能用一次，过期了再点一次「连一台新的」。',
    '人不在家也能用，只要手机上的 Tailscale 开着。',
    '没装 Tailscale 只能在同一个 Wi‑Fi 里用；浏览器说「不是私密连接」时点「高级」再点「继续前往」。',
    '不用了的设备点「移除」，它就连不上了；它上面存着的对话，要等它再连上一次才清得掉，没发出去的话和草稿会留着。开着网页版时，知道密码的还能再登；要彻底断开，再到「网页版」重置密码。',
  ], false);
  return box;
}
