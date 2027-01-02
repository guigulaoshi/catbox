// 归档（左栏底下那一行最右边的图标打开）：归档的对话和它的下级对话，能恢复、能马上从本地删；30 天后从本地删掉，留一条记录，写明备份里有没有，
// 点「从备份取回」从快照里取回归档（后台跑，取的时候每几秒刷一次），再恢复到原处。数据来自 /api/trash（core/recycle.mjs）
import { queued } from '../../web/queued.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };
const T = s => (window.catboxT ? window.catboxT(s) : s);
const errOf = (r, j, fb = '没成功') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(errOf(r, j, '没成功')); return j; });
// 归档前的确认框点过「不再提醒」后，在这里再打开（跟外壳一样记在这台设备的 localStorage）
const SKIP = 'catbox.skipArchiveConfirm';
const skipped = () => { try { return JSON.parse(localStorage.getItem(SKIP)) === true; } catch { return false; } };
$('askfirst').checked = !skipped();
$('askfirst').onchange = e => { try { if (e.target.checked) localStorage.removeItem(SKIP); else localStorage.setItem(SKIP, 'true'); } catch { /* 存不了就算了 */ } };
window.addEventListener('storage', e => { if (e.key === SKIP) $('askfirst').checked = !skipped(); });
const pad = n => String(n).padStart(2, '0');
const when = at => { const d = new Date(at); return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const left = until => Math.max(0, Math.ceil((until - Date.now()) / 86400e3));

let poll = 0, pendingErr = '';
// 别处归档、恢复的事件和自己点的按钮可能挤在一起：排队画，不然旧清单回得晚会盖掉新的、轮询定时器也越攒越多
const redraw = queued(async () => { const err = pendingErr; pendingErr = ''; await drawOnce(err); refocus(); });
function draw(err = '') { pendingErr ||= err; return redraw(); }
// 只用键盘时：点过的钮在重画后换了新的（等结果时灰掉的钮还会丢焦点）。记着是哪一条的哪个钮，画完放回去；那一条没了就给下一条
let held = null;
$('list').addEventListener('focusin', e => { const row = e.target.closest('.item'); if (row) held = { tid: row.dataset.tid, i: [...$('list').querySelectorAll('.item')].indexOf(row), main: e.target.classList.contains('main') }; });
document.addEventListener('focusin', e => { if (!$('list').contains(e.target)) held = null; });
function refocus() {
  const a = document.activeElement;
  if (!held || !document.hasFocus() || (a && a !== document.body)) return;
  const rows = [...$('list').querySelectorAll('.item')], row = rows.find(r => r.dataset.tid === held.tid) || rows[Math.min(held.i, rows.length - 1)];
  (row?.querySelector(held.main ? 'button.main:enabled' : 'button.danger:enabled') || row?.querySelector('button:enabled') || $('askfirst')).focus();
}
async function drawOnce(err) {
  clearTimeout(poll);
  const j = await fetch('/api/trash').then(r => (r.ok ? r.json() : null)).catch(() => null);
  const list = $('list');
  list.replaceChildren();
  if (err) list.append(el('p', 'err', err));
  if (!j) { list.append(el('div', 'empty', '没连上，稍后再试')); return; }
  if (!j.items?.length) { list.append(el('div', 'empty', '归档是空的')); return; }
  if (j.items.some(x => x.fetching)) poll = setTimeout(() => void draw(), 3000);
  for (const it of j.items) {
    const row = el('div', 'item'), what = el('div', 'what'), acts = el('div', 'acts');
    const name = el('b', '', it.name); name.translate = false; name.id = `n-${it.tid}`; row.dataset.tid = it.tid;
    const sub = it.count > 1 ? ` · 连同 ${it.count - 1} 个下级对话` : '';
    if (it.gone) {
      row.classList.add('gone');
      const from = el('small', 'from', it.from); from.translate = false;
      what.append(name, el('small', '', it.backup === 'none' ? `${when(it.at)} 归档 · 本地已删除，没设备份，找不回来${sub}`
        : it.backup === 'timemachine' ? `${when(it.at)} 归档 · 本地已删除，要从整机备份里找${sub}` : `${when(it.at)} 归档 · 本地已删除，${it.saved === 'none' ? '没备份过，找不回来' : it.saved === 'full' || it.saved === 'old' ? '只在备份里有' : '备份里有的话能取回'}${sub}`), from);
      if (it.fetching) what.append(el('small', 'busy', '正在从备份取回，可能要几分钟…'));
      else if (it.fetchError) what.append(el('small', 'err', `没取回来：${it.fetchError}`));
      if (it.canFetch) {
        const pull = el('button', 'main', it.fetching ? '取回中…' : '从备份取回'); pull.type = 'button';
        pull.disabled = !!it.fetching;
        if (it.fetching) pull.setAttribute('aria-busy', 'true');
        pull.onclick = async () => {
          if (pull.disabled) return;
          pull.disabled = true; pull.setAttribute('aria-busy', 'true'); pull.textContent = T('取回中…');
          try { await post('/api/trash/fetch', { tid: it.tid }); await draw(); }
          catch (e) { await draw(e.message); }
        };
        acts.append(pull);
      }
      const drop = el('button', 'danger', '移出列表'); drop.type = 'button';
      drop.disabled = !!it.fetching;
      drop.onclick = async () => {
        if (drop.disabled) return;
        drop.disabled = true; drop.setAttribute('aria-busy', 'true'); drop.textContent = T('移出中…');
        try { await post('/api/trash/purge', { tid: it.tid }); await draw(); }
        catch (e) { await draw(e.message); }
      };
      acts.append(drop);
      row.append(what, acts);
      for (const b of acts.children) b.setAttribute('aria-describedby', name.id);   // 读屏念到钮时带上是哪一段
      list.append(row);
      continue;
    }
    what.append(name, el('small', '', `${when(it.at)} 归档 · 本地还留 ${left(it.until)} 天${sub}`));
    const back = el('button', 'main', '恢复到原处'); back.type = 'button';
    back.onclick = async () => {
      if (back.disabled) return;
      back.disabled = true; back.setAttribute('aria-busy', 'true'); back.textContent = T('恢复中…');
      try { await post('/api/trash/restore', { tid: it.tid }); await draw(); }
      catch (e) { await draw(e.message); }
    };
    const gone = el('button', 'danger', '从本地删除'); gone.type = 'button';
    let sureTimer = 0;
    // 点两下才删：第一下先查备份里有没有，再变红问一句；备份里没有、不全、没查成的写出来，一直等着用户定，不自己变回去
    gone.onclick = async () => {
      if (gone.disabled) return;
      if (!gone.classList.contains('sure')) {
        gone.disabled = true; gone.setAttribute('aria-busy', 'true'); gone.textContent = T('正在查备份…');
        const got = await post('/api/trash/check', { tid: it.tid }).catch(() => ({ state: 'unknown' }));
        gone.disabled = false; gone.removeAttribute('aria-busy');
        gone.classList.add('sure'); gone.textContent = T('确认从本地删除');
        const risk = { none: '还没备份过，删了找不回来', unset: '没设备份，删了找不回来', old: `备份里只有 ${when(got.at)} 的，之后改的找不回来`, unknown: '没查到备份里有没有，删了可能找不回来' }[got.state];
        refocus();
        if (risk) { what.append(el('small', 'err', risk)); what.lastChild.setAttribute('role', 'alert'); return; }
        sureTimer = setTimeout(() => { gone.classList.remove('sure'); gone.textContent = T('从本地删除'); }, 4000);
        return;
      }
      clearTimeout(sureTimer);
      gone.disabled = true; gone.setAttribute('aria-busy', 'true'); gone.textContent = T('删除中…');
      try { await post('/api/trash/purge', { tid: it.tid }); await draw(); }
      catch (e) { await draw(e.message); }
    };
    acts.append(back, gone);
    for (const b of acts.children) b.setAttribute('aria-describedby', name.id);
    row.append(what, acts);
    list.append(row);
  }
}
draw();
// 开着的时候别处归档、恢复了对话：列表跟着换
if ('BroadcastChannel' in window) new BroadcastChannel('catbox-events').addEventListener('message', e => { if (e.data?.topic === 'chats') void draw(); });
