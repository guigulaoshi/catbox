// 「系统 › 任务」页的定时任务：这段对话和下面各级对话的（猫窝看全部），哪段对话的写成那一行标题前的小标签，从最上层写起；立即运行、暂停 / 恢复、去对话、看记录、删除；周期的点栏目抬头或任务名看最近几次（sched-runs.js）。数据见 core/schedules.mjs
// 删除一点就删，原处留一窄行「已删除 xxx · 撤销」；只记在这一页里，不管它的话下次打开就没了
import { openRuns } from './sched-runs.js';
import { byOrder, onceAt, onceOrder } from './sched-order.js';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const errOf = (r, j, fb = '没成功') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = async (u, data) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(data) }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }); const j = await r.json().catch(() => ({})); if (!r.ok || j?.error) throw new Error(errOf(r, j, '没成功')); return j; };
const getJson = u => fetch(u).then(r => (r.ok ? r.json() : null)).catch(() => null);
const T = s => (window.catboxT ? window.catboxT(s) : s);
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = n => String(n).padStart(2, '0');
export function whenText(w, now = Date.now()) {
  if (String(w || '').trim().toLowerCase() === 'nightly') return '每晚 12 点（顺序）';
  if (String(w || '').trim().toLowerCase() === 'monthly') return '每月 1 日零点（顺序）';
  if (String(w || '').trim().toLowerCase() === 'weekly') return '每周五晚 12 点（顺序）';
  if (String(w || '').trim().toLowerCase() === 'thrice-daily') return '每天 05:00、11:00、16:00（顺序）';
  let m;
  if ((m = w.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/))) {
    return +m[1] !== new Date(now).getFullYear()
      ? `${+m[1]}年${+m[2]}月${+m[3]}日 ${m[4]}:${m[5]} 一次`
      : `${+m[2]}月${+m[3]}日 ${m[4]}:${m[5]} 一次`;
  }
  if ((m = w.match(/^(\d+) (\d+) \* \* \*$/))) return `每天 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+(?:,\d+)+) \* \* \*$/))) {
    const times = [...new Set(m[2].split(',').map(Number).filter(h => h >= 0 && h <= 23))].sort((a, b) => a - b).map(h => `${pad2(h)}:${pad2(m[1])}`);
    if (times.length) return `每天 ${times.join('、')}`;
  }
  if ((m = w.match(/^(\d+) (\d+) \* \* ([0-7])$/))) return `每${WEEKDAYS[+m[3] % 7]} ${pad2(m[2])}:${pad2(m[1])}`;
  // 工作日、周末、一周几天、每月几号：用户常定的这几种也写成话，别露 cron
  if ((m = w.match(/^(\d+) (\d+) \* \* 1-5$/))) return `工作日 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+) \* \* (?:0,6|6,0|6,7|6-7)$/))) return `周末 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+) \* \* ([0-7](?:,[0-7])+)$/))) {
    const days = [...new Set(m[3].split(',').map(d => +d % 7))].sort((x, y) => ((x + 6) % 7) - ((y + 6) % 7));
    return `每${days.map(d => WEEKDAYS[d]).join('、')} ${pad2(m[2])}:${pad2(m[1])}`;
  }
  if ((m = w.match(/^(\d+) (\d+) ([1-9]|[12]\d|3[01]) \* \*$/))) return `每月 ${m[3]} 日 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+) ([1-9]|[12]\d|3[01]) ([1-9]|1[0-2]) \*$/))) return `每年${m[4]}月${m[3]}日 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^\*\/(\d+) \* \* \* \*$/))) return `每 ${m[1]} 分钟`;
  if ((m = w.match(/^(\d+) \*\/(\d+) \* \* \*$/))) return `每 ${m[2]} 小时`;
  if (/^\d+ \* \* \* \*$/.test(w)) return '每小时';
  if (w === '* * * * *') return '每分钟';
  return w;
}
// 设了截止的：写明到哪天
export function untilText(until, now = Date.now()) {
  const m = String(until || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return +m[1] === new Date(now).getFullYear() ? `到${+m[2]}月${+m[3]}日为止` : `到${+m[1]}年${+m[2]}月${+m[3]}日为止`;
}
// 列在哪一栏：once 一次性提醒（最上面），hourly 每小时（或更密），thrice 每日三次（共用触发点的，和自己写了三个钟点的），nightly 每晚（别的每天跑的都在这），weekly 每周（共用触发点的，和自己写了周几的），monthly 每月（共用触发点的，和自己写了几号的），other 别的（工作日、周末等）
export function kindOf(w) {
  const s = String(w || '').trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(s)) return 'once';
  if (s.toLowerCase() === 'nightly') return 'nightly';
  if (s.toLowerCase() === 'weekly' || /^\S+ \S+ \* \* [0-7]$/.test(s)) return 'weekly';
  if (s.toLowerCase() === 'thrice-daily' || /^\d+ \d+,\d+,\d+ \* \* \*$/.test(s)) return 'thrice';
  if (/^\S+ \* \* \* \*$/.test(s)) return 'hourly';
  if (/^\S+ \S+ \* \* \*$/.test(s)) return 'nightly';
  if (s.toLowerCase() === 'monthly' || /^\S+ \S+ (?:[1-9]|[12]\d|3[01])(?:,(?:[1-9]|[12]\d|3[01]))* \* \*$/.test(s)) return 'monthly';
  return 'other';
}
// 共用触发点、排着队一件件跑的：能拖着改先后
export const queued = w => ['monthly', 'weekly', 'nightly', 'thrice-daily'].includes(String(w || '').trim().toLowerCase());
// 一栏里怎么排：排队的在前、照跑的先后，自己写了钟点的在后、照原来的
export const inOrder = tasks => [...tasks.filter(t => queued(t.when)).sort(byOrder), ...tasks.filter(t => !queued(t.when))];
// 一次性提醒：默认谁先到谁在上面，拖过的照拖的；已经过了的（跑完、错过的）放最后
const over = (t, now = Date.now()) => onceAt(t.when) <= now && !t.running && !t.next;
export const byTime = (tasks, now = Date.now()) => [...onceOrder(tasks.filter(t => !over(t, now))), ...tasks.filter(t => over(t, now)).sort((a, b) => onceAt(a.when) - onceAt(b.when))];
// 能拖的：排队跑的，和还没到的一次性提醒
const movable = t => !t.gone && t.ok !== false && (queued(t.when) || (kindOf(t.when) === 'once' && !over(t)));
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICONS = {
  once: icon('M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0'),
  thrice: icon('M4 7h9M4 12h9M4 17h9M18 7h2M18 12h2M18 17h2'),
  nightly: icon('M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z'),
  hourly: icon('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4.5V12l3 2'),
  weekly: icon('M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Zm0 4h16M8 2v4M16 2v4M8 15h8'),
  monthly: icon('M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Zm0 4h16M8 2v4M16 2v4'),
};
const KINDS = [['once', '一次性提醒'], ['hourly', '每小时'], ['thrice', '每日三次'], ['nightly', '每晚'], ['weekly', '每周'], ['monthly', '每月'], ['other', '其他时间']];
export function atText(t, now = Date.now()) {
  const d = new Date(t), ref = new Date(now);
  const day = new Date(d).setHours(0, 0, 0, 0), today = new Date(ref).setHours(0, 0, 0, 0), hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (day === today) return `今天 ${hm}`;
  if (day === today + 864e5) return `明天 ${hm}`;
  if (day === today - 864e5) return `昨天 ${hm}`;
  return d.getFullYear() !== ref.getFullYear()
    ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
    : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}
// 合并有效任务与刚删、还能撤销的行（gone，插回原来的位置）
export function summarizeSched(rawTasks, goneEntries = [], { id = '', hides = () => false } = {}) {
  const visible = (Array.isArray(rawTasks) ? rawTasks : []).filter(t => !hides(t.owner));
  const tasks = visible.slice();
  const obsoleteGoneKeys = [];
  for (const [key, g] of goneEntries) {
    if (hides(g.t.owner)) continue;
    if (tasks.some(t => !t.gone && `${t.owner}/${t.id}` === key)) { obsoleteGoneKeys.push(key); continue; }
    let i = 0, k = 0;
    while (i < tasks.length && (tasks[i].owner !== g.t.owner || k++ < g.at)) i++;
    if (i === tasks.length) { const last = tasks.map(t => t.owner).lastIndexOf(g.t.owner); i = last < 0 ? tasks.length : last + 1; }
    tasks.splice(i, 0, { ...g.t, gone: true });
  }
  // 正看着的这段的排前面，别的照原来的先后
  tasks.sort((a, b) => (b.owner === id) - (a.owner === id));
  return { visible, tasks, obsoleteGoneKeys };
}
const BUILT_IN = new Set(['hourly-snapshot', 'daily-snapshot-prune', 'monthly-restore-drill']);   // core/backup-target.mjs 的 SNAPSHOT_TASKS
const builtIn = t => BUILT_IN.has(t.id) && t.owner === 'catbox';   // 平台自己建的那几条，名字跟界面语言走
const nameOf = t => (builtIn(t) ? T(t.name) : t.name);
const go = id => { try { window.parent.postMessage({ catbox: 'go', id }, '*'); } catch { /* 单独打开时不跳 */ } };

// 往 host 里画定时一节；返回 redraw（数据事件来了调它）
// hides(编号)：这段对话的定时先不列（藏起了的无痕对话）
export function mountSched(host, id, hides = () => false) {
  // gone：这一页里刚删的 { t, at }（at 是它在那段对话的定时里排第几），画成一窄行可以撤销
  const logs = new Map(), gone = new Map(), pending = new Map();
  function paintBusy(button, active, label, busyLabel) {
    button.disabled = !!active;
    button.textContent = T(active === busyLabel ? busyLabel : label);
    if (active === busyLabel) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }
  let menuOf = '', soon = 0, soonTimer = 0;   // soon：刚点了「立即运行」，多看几眼跑完没有，不等平台下一圈
  // 点别处或按 Esc 收起「管理」下拉
  const shut = () => { if (!menuOf) return; menuOf = ''; void draw(); };
  document.addEventListener('click', e => { if (!e.target.closest?.('.schedmenu')) shut(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') shut(); });
  let names = new Map(), oops = '', stale = false, focusGripKey = '';
  // 重画排队：正在画的时候又要画（点了按钮、服务那边说变了），等这一遍画完再画一遍，不同时画两遍叠出两份
  let drawing = null, again = false, dragging = false;
  function draw() {
    if (dragging) return Promise.resolve();   // 手里正拖着：松手会再画
    if (drawing) { again = true; return drawing; }
    drawing = (async () => { do { again = false; await drawOnce(); } while (again); })().finally(() => { drawing = null; });
    return drawing;
  }
  async function drawOnce() {
    const renew = stale || !names.size;
    stale = false;
    const [j, tree] = await Promise.all([getJson(`/api/schedules?id=${encodeURIComponent(id)}`), renew ? getJson('/api/tree') : null]);
    if (tree?.nodes) {
      const byId = new Map(tree.nodes.map(n => [n.id, n]));
      // 从最上层一级一级写下来：甲 › 乙
      names = new Map(tree.nodes.map(n => { const up = []; for (let c = n; c && !up.includes(c); c = byId.get(c.parent)) up.unshift(c); return [n.id, up.map(c => c.name).join(' › ')]; }));
      for (const [key, g] of gone) if (!names.has(g.t.owner) && g.t.owner !== id) gone.delete(key);
    }
    const summary = j ? summarizeSched(j.tasks, gone, { id, hides }) : null;
    if (summary) for (const key of summary.obsoleteGoneKeys) gone.delete(key);
    if (dragging) return;
    const keepGrip = focusGripKey || (document.activeElement?.classList?.contains('schedgrip') ? document.activeElement.closest('.sched[data-key]')?.dataset.key : '');
    focusGripKey = '';
    host.textContent = '';
    // 已有「一次性提醒」「每日三次」「每晚」「每月」等分栏抬头，不再额外叠一层「定时」总抬头
    // 没做成的（比如配对的设备不能写命令）在这一节顶上说一句，不弹系统框
    if (oops) host.append(el('div', 'empty schederr', oops));
    if (!j) { host.append(el('div', 'empty', '读不到定时任务')); return; }
    const { visible, tasks } = summary;
    const broken = (j.broken || []).filter(x => !hides(x.id));
    for (const { name } of broken) {
      const line = el('div', 'empty schederr');
      const who = el('b', '', name); who.translate = false;
      line.append(who, el('span', '', '的定时任务文件坏了，里面的任务不会按时跑，原文件没动'));
      host.append(line);
    }
    if (!tasks.length) { if (!broken.length) host.append(el('div', 'empty', '还没有定时任务')); return; }
    const cols = el('div', 'schedcols');
    host.append(cols);
    if (soon > 0 && visible.some(t => t.running && !t.prompt)) { soon--; clearTimeout(soonTimer); soonTimer = setTimeout(() => { if (host.isConnected) void draw(); }, 1000); }
    for (const [kind, title] of KINDS) {
      const mine = (kind === 'once' ? byTime : inOrder)(tasks.filter(t => kindOf(t.when) === kind)), line = mine.filter(movable).length > 1, n = mine.filter(t => !t.gone).length;
      if (!mine.length) continue;
      const col = el('section', 'schedcol'); col.dataset.kind = kind;
      const top = el('h3', 'schedkind'), live = mine.filter(t => !t.gone);
      // 周期的那几栏：点抬头看这一栏最近几轮各跑得怎样、用了多久
      const face = kind !== 'once' && live.length ? el('button', 'schedface') : top;
      if (ICONS[kind]) face.innerHTML = ICONS[kind];
      face.append(el('span', '', title), ...(n ? [el('small', '', String(n))] : []));
      if (face !== top) { face.type = 'button'; face.setAttribute('aria-haspopup', 'dialog'); face.append(el('em', '', '执行情况')); face.onclick = () => openRuns(face, { id, kind, title, tasks: live, nameOf }); top.append(face); }
      col.append(top); cols.append(col);
      for (const t of mine) (t.gone ? tomb : row)(t, col, visible, line && movable(t));
    }
    if (keepGrip) [...host.querySelectorAll('.sched[data-key]')].find(x => x.dataset.key === keepGrip)?.querySelector('.schedgrip')?.focus();
  }
  // 哪段对话的：标题前的小标签，写全层级；就是正看着的这段的不写
  function ownerTag(t) {
    if (t.owner === id) return [];
    const tag = el('span', 'tag owner', names.get(t.owner) || t.ownerName || t.owner); tag.translate = false;
    return [tag];
  }
  // 刚删的：一窄行「已删除 xxx」和「撤销」
  function tomb(t, box) {
    const key = `${t.owner}/${t.id}`, r = el('div', 'sched gone');
    const nm = el('b', '', t.name); nm.translate = false;
    const back = el('button', 'btn'); back.type = 'button';
    const label = '撤销', busyLabel = '撤销中…';
    paintBusy(back, pending.get(key), label, busyLabel);
    back.onclick = async () => {
      if (pending.has(key)) return;
      pending.set(key, busyLabel);
      paintBusy(back, busyLabel, label, busyLabel);
      oops = '';
      try { await post('/api/schedules/save', { owner: t.owner, task: { id: t.id, name: t.name, when: t.when, ...(t.order != null ? { order: t.order } : {}), prompt: t.prompt, command: t.command, ...(t.pack ? { pack: t.pack } : {}), until: t.until, off: t.off, at: gone.get(key)?.at } }); gone.delete(key); }
      catch (err) { oops = T(err.message); }
      finally { pending.delete(key); }
      await draw();
    };
    r.append(el('span', '', '已删除'), ...ownerTag(t), nm, back);
    box.append(r);
  }
  // 拖：按住行首的把手，越过别的行一半就换过去，松手才存；键盘停在把手上按上下键也行。没存上的照原来的重画
  async function saveOrder(box, when, keys, keepKey = '') {
    oops = '';
    box.dataset.saving = '1';
    if (keepKey) focusGripKey = keepKey;
    try { await post('/api/schedules/order', { when: String(when).trim().toLowerCase(), keys }); }
    catch (err) { oops = T(err.message); }
    if (keepKey) focusGripKey = keepKey;
    await draw();
  }
  const lineOf = box => [...box.querySelectorAll(':scope > .sched[data-key]')];
  function dragStart(e, r, box, when, grip) {
    if (e.button || box.dataset.saving) return;
    e.preventDefault();
    const keys = () => lineOf(box).map(x => x.dataset.key), was = keys().join('\n');
    let y = e.clientY;
    dragging = true; grip.setPointerCapture(e.pointerId); r.classList.add('drag');
    const step = ev => {
      if (ev.clientY > innerHeight - 40) scrollBy(0, 10); else if (ev.clientY < 40) scrollBy(0, -10);
      const rows = lineOf(box), i = rows.indexOf(r), up = ev.clientY < y, near = rows[up ? i - 1 : i + 1];
      if (near) {
        const b = near.getBoundingClientRect(), mid = b.top + b.height / 2;
        if (up ? ev.clientY < mid : ev.clientY > mid) { near[up ? 'before' : 'after'](r); grip.setPointerCapture(ev.pointerId); }   // 换位置时节点动过，抓着的会松
      }
      y = ev.clientY;
    };
    const end = ev => {
      for (const [k, f] of [['pointermove', step], ['pointerup', end], ['pointercancel', end]]) grip.removeEventListener(k, f);
      r.classList.remove('drag'); dragging = false;
      const now = keys();
      if (ev.type === 'pointerup' && now.join('\n') !== was) void saveOrder(box, when, now); else void draw();
    };
    for (const [k, f] of [['pointermove', step], ['pointerup', end], ['pointercancel', end]]) grip.addEventListener(k, f);
  }
  function gripOf(t, r, box) {
    const g = el('button', 'schedgrip', '⠿'), key = `${t.owner}/${t.id}`;
    g.type = 'button'; g.title = '拖动改先后'; g.setAttribute('aria-label', `${T('拖动改先后')}：${nameOf(t)}`);
    const group = kindOf(t.when) === 'once' ? 'once' : t.when;
    r.dataset.key = key;
    g.onpointerdown = e => dragStart(e, r, box, group, g);
    g.onkeydown = async e => {
      if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || box.dataset.saving) return;
      e.preventDefault();
      const rows = lineOf(box), near = rows[rows.indexOf(r) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (!near) return;
      near[e.key === 'ArrowUp' ? 'before' : 'after'](r);
      g.focus();
      await saveOrder(box, group, lineOf(box).map(x => x.dataset.key), key);
    };
    return g;
  }
  function row(t, box, all = [], canDrag = false) {
    const key = `${t.owner}/${t.id}`;
    const r = el('div', 'sched');
    r.dataset.state = t.running ? 'run' : t.off ? 'off' : t.last && !t.last.ok ? 'bad' : 'on';
    const what = el('div', 'what'), b = el('b', '', t.name), meta = el('small');
    b.translate = builtIn(t);
    // 周期的：点名字看这一条最近几次
    if (kindOf(t.when) !== 'once') {
      b.tabIndex = 0; b.setAttribute('role', 'button'); b.setAttribute('aria-haspopup', 'dialog');
      b.onclick = () => openRuns(b, { id, kind: 'one', title: nameOf(t), tasks: [t], nameOf });
      b.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); b.click(); } };
    }
    const bits = [t.ok ? whenText(t.when) : '时间写得不对', untilText(t.until), t.off ? '暂停了' : '', t.running ? `${t.prompt ? '正在对话里做' : '正在跑'}（${atText(t.runAt)} 开始）` : t.queued ? '排队中' : t.next ? `下次 ${atText(t.next)}` : !t.off ? '不再跑了' : '', t.last && !t.running ? `上次 ${atText(t.last.at)}` : ''];
    for (const x of bits.filter(Boolean)) meta.append(el('span', '', x));
    what.append(...ownerTag(t), b, meta);
    if (t.last?.summary && !t.running) { const s = el('p', `sum${/^⚠️/.test(t.last.summary) ? ' warn' : ''}`, T(t.last.summary)); s.translate = false; what.append(s); }
    // 操作收进行尾一个「管理」下拉，不占一行
    const acts = el('div', 'acts');
    const toggle = el('button', 'btn more', '管理'); toggle.type = 'button';
    toggle.setAttribute('aria-haspopup', 'menu'); toggle.setAttribute('aria-expanded', String(menuOf === key));
    const menu = el('div', 'schedmenu'); menu.setAttribute('role', 'menu'); menu.hidden = menuOf !== key;
    toggle.onclick = e => { e.stopPropagation(); menuOf = menuOf === key ? '' : key; void draw(); };
    const act = (label, job, cls = '', busyLabel = '') => {
      const x = el('button', cls, label); x.type = 'button'; x.setAttribute('role', 'menuitem');
      if (busyLabel) paintBusy(x, pending.get(key), label, busyLabel);
      x.onclick = async e => {
        e.stopPropagation();
        if (busyLabel && pending.has(key)) return;
        if (busyLabel) {
          pending.set(key, busyLabel);
          paintBusy(x, busyLabel, label, busyLabel);
        }
        oops = '';
        let keep = false;
        try { keep = await job() === 'keep'; }
        catch (err) { oops = T(err.message); }
        finally { if (busyLabel) pending.delete(key); }
        if (!keep && menuOf === key) menuOf = '';
        await draw();
      };
      menu.append(x);
    };
    if (t.running) act('停止', () => post('/api/schedules/stop', { owner: t.owner, id: t.id }), '', '停止中…');
    else act('立即运行', async () => { await post('/api/schedules/run', { owner: t.owner, id: t.id }); if (!t.prompt) { logs.set(key, ''); soon = 8; } }, '', '运行中…');
    act(t.off ? '恢复' : '暂停', () => post('/api/schedules/toggle', { owner: t.owner, id: t.id, off: !t.off }), '', t.off ? '恢复中…' : '暂停中…');
    if (t.prompt) act('去对话', async () => go(t.owner));
    else act(logs.has(key) ? '收起记录' : '记录', async () => { if (logs.has(key)) logs.delete(key); else logs.set(key, ''); });
    // 删除一点就删，原处留一窄行能撤销
    act('删除', async () => {
      const at = all.filter(x => x.owner === t.owner).findIndex(x => x.id === t.id);
      await post('/api/schedules/remove', { owner: t.owner, id: t.id });
      logs.delete(key);
      gone.set(key, { t, at: Math.max(0, at) });
    }, 'bad', '删除中…');
    acts.append(toggle, menu);
    if (!menu.hidden) requestAnimationFrame(() => { if (menu.getBoundingClientRect().bottom > innerHeight - 8) menu.classList.add('up'); });
    r.append(...(canDrag ? [gripOf(t, r, box)] : []), el('span', 'lamp'), what, acts);
    if (t.prompt) logs.delete(key);
    if (!t.prompt && logs.has(key)) {
      const wrap = el('div', 'schedlog'), pre = el('pre', 'schedpre'); pre.translate = false;
      pre.append(el('span', 'cb-loading'));
      getJson(`/api/schedules/log?owner=${encodeURIComponent(t.owner)}&id=${encodeURIComponent(t.id)}&run=${encodeURIComponent(logs.get(key))}`).then(res => {
        if (!res) { pre.textContent = T('没连上，稍后再试'); return; }
        const runs = (res.runs || []).filter(x => x.log);
        if (runs.length > 1 || (res.running && runs.length > 0)) {
          const s = el('select');
          if (res.running) { const o = el('option', '', '正在跑'); o.value = res.run; s.append(o); }
          for (const x of runs) { const o = el('option', '', `${T(atText(x.at))} ${x.ok ? '' : '✗ '}${x.summary ? T(x.summary) : ''}`.slice(0, 80)); o.value = x.log; s.append(o); }
          s.value = res.run; s.onchange = () => { logs.set(key, s.value); void draw(); }; wrap.prepend(s);
        }
        pre.textContent = res.text || T(res.running ? '还没有输出' : res.run ? '没有输出' : '还没跑过'); pre.scrollTop = pre.scrollHeight;
      });
      wrap.append(pre); r.append(wrap);
    }
    box.append(r);
  }
  // 数据回来之前先放转圈
  host.replaceChildren(el('div', 'cb-loading cb-page'));
  void draw();
  // opts.chats：对话树变了，名字、分组重取，对话已经没了的「撤销」行收掉
  return opts => { if (opts?.chats) stale = true; void draw(); };
}
