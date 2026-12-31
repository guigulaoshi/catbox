// 设置 › 连接 › 电脑：只在桌面外壳（window.catbox.hosts）里显示，不管当前连本机还是远端都能切电脑、加远端、移除已配对远端。
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function desktopHostsApi() {
  try {
    if (window.catbox?.hosts?.list) return window.catbox.hosts;
    if (window.parent && window.parent !== window && window.parent.catbox?.hosts?.list) return window.parent.catbox.hosts;
  } catch { /* 跨域忽略 */ }
  return null;
}

let formOpen = false, draftUrl = '', draftPin = '', errMsg = '', busy = false;

export async function drawHosts() {
  const sec = $('sec-hosts'), box = $('hosts'), acts = $('host-acts');
  const api = desktopHostsApi();
  if (!sec || !box || !acts) return;
  if (!api) { sec.hidden = true; return; }
  sec.hidden = false;

  const data = await api.list().catch(() => null);
  const list = Array.isArray(data?.list) ? data.list : [];
  const current = data?.current || 'local';

  const toggle = el('button', formOpen ? 'int-btn' : 'int-btn main', formOpen ? '收起' : '连接远端电脑');
  toggle.type = 'button';
  toggle.dataset.act = 'toggle-host-form';
  toggle.onclick = () => { formOpen = !formOpen; errMsg = ''; void drawHosts(); };
  acts.replaceChildren(toggle);

  const out = [];
  if (formOpen) {
    const form = el('form', 'host-form');
    const urlIn = el('input', 'host-in');
    urlIn.type = 'text';
    urlIn.name = 'url';
    urlIn.autocomplete = 'off';
    urlIn.spellcheck = false;
    urlIn.placeholder = '配对链接或远端地址（如 https://host:4502/p/...）';
    urlIn.value = draftUrl;
    urlIn.oninput = () => { draftUrl = urlIn.value; if (errMsg) { errMsg = ''; const er = form.querySelector('.int-err'); if (er) er.textContent = ''; } };

    const row2 = el('div', 'host-form-row');
    const pinIn = el('input', 'host-in host-pin');
    pinIn.type = 'text';
    pinIn.name = 'pin';
    pinIn.inputMode = 'numeric';
    pinIn.autocomplete = 'off';
    pinIn.maxLength = 6;
    pinIn.placeholder = '6 位配对码（贴链接可不填）';
    pinIn.value = draftPin;
    pinIn.oninput = () => { draftPin = pinIn.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6); pinIn.value = draftPin; };

    const go = el('button', 'int-btn main', busy ? '正在连接…' : '连接电脑');
    go.type = 'submit';
    go.disabled = busy;
    row2.append(pinIn, go);

    form.append(urlIn, row2);
    const err = el('div', 'int-err', errMsg);
    if (!errMsg) err.hidden = true;
    form.append(err);

    form.onsubmit = async e => {
      e.preventDefault();
      if (busy) return;
      const u = draftUrl.trim(), p = draftPin.trim();
      if (!u) { errMsg = '请输入配对链接或远端地址'; err.textContent = errMsg; err.hidden = false; urlIn.focus(); return; }
      busy = true; errMsg = ''; go.disabled = true; go.textContent = '正在连接…';
      const r = await api.add({ url: u, pin: p }).catch(x => ({ error: x?.message || '没连上，稍后再试' }));
      busy = false;
      if (r?.error) {
        errMsg = r.error;
        err.textContent = errMsg;
        err.hidden = false;
        go.disabled = false;
        go.textContent = '连接电脑';
        return;
      }
      draftUrl = ''; draftPin = ''; formOpen = false;
      await drawHosts();
    };
    out.push(form);
  }

  for (const h of list) {
    const isCur = h.id === current;
    const row = el('div', 'int-row');
    row.dataset.hostId = h.id;
    const info = el('div', 'int-info');
    const top = el('div', 'int-top');
    const nm = el('b', '', h.name || h.origin); nm.translate = false;
    top.append(el('span', `int-dot${isCur ? ' on' : ''}`), nm);
    if (h.local) top.append(el('span', 'int-tag', '本机'));
    if (isCur) top.append(el('span', 'int-status', '当前'));
    const val = el('div', 'int-val', h.origin || ''); val.translate = false; val.title = h.origin || '';
    info.append(top, val);

    const rowActs = el('div', 'int-acts');
    if (!isCur) {
      const sw = el('button', 'int-btn main', '切换'); sw.type = 'button'; sw.dataset.act = 'use';
      sw.onclick = async () => {
        sw.disabled = true; sw.setAttribute('aria-busy', 'true');
        try {
          const r = await api.use(h.id);
          if (r && r.ok === false) throw new Error(r.error || '切换失败');
        } catch (e) {
          sw.disabled = false; sw.removeAttribute('aria-busy');
          alert(e?.message || '没连上，稍后再试');
        }
      };
      rowActs.append(sw);
    }
    if (!h.local) {
      const rm = el('button', 'int-btn', '移除'); rm.type = 'button'; rm.dataset.act = 'remove';
      rm.onclick = async () => {
        if (!rm.classList.contains('sure')) {
          rm.classList.add('sure');
          rm.textContent = '确认移除';
          setTimeout(() => { if (rm.isConnected) { rm.classList.remove('sure'); rm.textContent = '移除'; } }, 4000);
          return;
        }
        rm.disabled = true; rm.setAttribute('aria-busy', 'true');
        await api.remove(h.id).catch(() => {});
        await drawHosts();
      };
      rowActs.append(rm);
    }
    row.append(info, rowActs);
    out.push(row);
  }

  box.replaceChildren(...out);
}
