// 「系统 › 任务」页的定时任务：这段对话和下面各级对话的（猫窝看全部），按下级对话分组可收起；立即运行、暂停 / 恢复、去对话、看记录、删除。数据见 core/schedules.mjs
// 删除一点就删，原处留一窄行「已删除 xxx · 撤销」；只记在这一页里，不管它的话下次打开就没了
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const errOf = (r, j, fb = '没成功') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = async (u, data) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(data) }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }); const j = await r.json().catch(() => ({})); if (!r.ok || j?.error) throw new Error(errOf(r, j, '没成功')); return j; };
const getJson = u => fetch(u).then(r => (r.ok ? r.json() : null)).catch(() => null);
const T = s => (window.catboxT ? window.catboxT(s) : s);
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = n => String(n).padStart(2, '0');
export function whenText(w, now = Date.now()) {
  if (String(w || '').trim().toLowerCase() === 'nightly') return '每天半夜（顺序）';
  let m;
  if ((m = w.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/))) {
    return +m[1] !== new Date(now).getFullYear()
      ? `${+m[1]}年${+m[2]}月${+m[3]}日 ${m[4]}:${m[5]} 一次`
      : `${+m[2]}月${+m[3]}日 ${m[4]}:${m[5]} 一次`;
  }
  if ((m = w.match(/^(\d+) (\d+) \* \* \*$/))) return `每天 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+) \* \* ([0-7])$/))) return `每${WEEKDAYS[+m[3] % 7]} ${pad2(m[2])}:${pad2(m[1])}`;
  // 工作日、周末、一周几天、每月几号：用户常定的这几种也写成话，别露 cron
  if ((m = w.match(/^(\d+) (\d+) \* \* 1-5$/))) return `工作日 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+) \* \* (?:0,6|6,0|6,7|6-7)$/))) return `周末 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^(\d+) (\d+) \* \* ([0-7](?:,[0-7])+)$/))) {
    const days = [...new Set(m[3].split(',').map(d => +d % 7))].sort((x, y) => ((x + 6) % 7) - ((y + 6) % 7));
    return `每${days.map(d => WEEKDAYS[d]).join('、')} ${pad2(m[2])}:${pad2(m[1])}`;
  }
  if ((m = w.match(/^(\d+) (\d+) ([1-9]|[12]\d|3[01]) \* \*$/))) return `每月 ${m[3]} 日 ${pad2(m[2])}:${pad2(m[1])}`;
  if ((m = w.match(/^\*\/(\d+) \* \* \* \*$/))) return `每 ${m[1]} 分钟`;
  if ((m = w.match(/^(\d+) \*\/(\d+) \* \* \*$/))) return `每 ${m[2]} 小时`;
  if (/^\d+ \* \* \* \*$/.test(w)) return '每小时';
  return w;
}
// 列在哪一栏：nightly 每晚（半夜顺序跑的、每天夜里 22 点到早上 6 点跑一次的），hourly 每小时（或更密），other 别的（一次的、每周、每月、白天每天一次、隔几小时）
export function kindOf(w) {
  const s = String(w || '').trim();
  if (s.toLowerCase() === 'nightly') return 'nightly';
  if (/^\S+ \* \* \* \*$/.test(s)) return 'hourly';
  const m = /^\d+ (\d+) \* \* \*$/.exec(s);
  return m && (+m[1] >= 22 || +m[1] <= 6) ? 'nightly' : 'other';
}
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICONS = { nightly: icon('M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z'), hourly: icon('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4.5V12l3 2') };
const KINDS = [['nightly', '每晚'], ['hourly', '每小时'], ['other', '其他时间']];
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
// 合并有效任务与待撤销行，统一计算顶部总计数与各分组有效计数（均排除 gone 条目）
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
  const activeCount = tasks.filter(t => !t.gone).length;
  const groupOf = owner => (owner === id ? '' : owner.startsWith(`${id}.`) ? `${id}.${owner.slice(id.length + 1).split('.')[0]}` : owner.split('.')[0]);
  const groups = new Map([['', []]]);
  for (const t of tasks) { const g = groupOf(t.owner); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(t); }
  const groupCounts = new Map([...groups].map(([g, list]) => [g, list.filter(t => !t.gone).length]));
  return { visible, tasks, activeCount, groups, groupCounts, obsoleteGoneKeys };
}
const foldKey = 'catbox-sched-fold';
const readFold = () => { try { return JSON.parse(localStorage.getItem(foldKey) || '{}') || {}; } catch { return {}; } };
const writeFold = f => { try { localStorage.setItem(foldKey, JSON.stringify(f)); } catch { /* 忽略 */ } };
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
  let menuOf = '';
  // 点别处或按 Esc 收起「管理」下拉
  const shut = () => { if (!menuOf) return; menuOf = ''; void draw(); };
  document.addEventListener('click', e => { if (!e.target.closest?.('.schedmenu')) shut(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') shut(); });
  let names = new Map(), hiddenGroups = new Set(), oops = '', stale = false;
  const memFold = {};
  // 重画排队：正在画的时候又要画（点了按钮、服务那边说变了），等这一遍画完再画一遍，不同时画两遍叠出两份
  let drawing = null, again = false;
  function draw() {
    if (drawing) { again = true; return drawing; }
    drawing = (async () => { do { again = false; await drawOnce(); } while (again); })().finally(() => { drawing = null; });
    return drawing;
  }
  async function drawOnce() {
    const renew = stale || !names.size;
    stale = false;
    const [j, tree] = await Promise.all([getJson(`/api/schedules?id=${encodeURIComponent(id)}`), renew ? getJson('/api/tree') : null]);
    if (tree?.nodes) {
      names = new Map(tree.nodes.map(n => [n.id, n.name]));
      for (const [key, g] of gone) if (!names.has(g.t.owner) && g.t.owner !== id) gone.delete(key);
      const byId = new Map(tree.nodes.map(n => [n.id, n]));
      const isHid = nid => { for (let c = byId.get(nid), seen = new Set(); c && !seen.has(c.id); c = byId.get(c.parent)) { seen.add(c.id); if (c.hidden) return true; } return false; };
      hiddenGroups = new Set(tree.nodes.filter(n => isHid(n.id)).map(n => n.id));
      const f = readFold();
      let changed = false;
      for (const k of Object.keys(f)) if (!k.includes('/') || hiddenGroups.has(k.split('/')[1])) { delete f[k]; changed = true; }
      if (changed) writeFold(f);
    }
    const summary = j ? summarizeSched(j.tasks, gone, { id, hides }) : null;
    if (summary) for (const key of summary.obsoleteGoneKeys) gone.delete(key);
    host.textContent = '';
    const head = el('div', 'gname');
    head.append(el('span', '', '定时'));
    if (summary?.activeCount) head.append(el('small', '', String(summary.activeCount)));
    host.append(head);
    // 没做成的（比如配对的设备不能写命令）在这一节顶上说一句，不弹系统框
    if (oops) host.append(el('div', 'empty schederr', oops));
    if (!j) { host.append(el('div', 'empty', '读不到定时任务')); return; }
    const { visible, tasks, groups } = summary;
    const broken = (j.broken || []).filter(x => !hides(x.id));
    for (const { name } of broken) {
      const line = el('div', 'empty schederr');
      const who = el('b', '', name); who.translate = false;
      line.append(who, el('span', '', '的定时任务文件坏了，里面的任务不会按时跑，原文件没动'));
      host.append(line);
    }
    if (!tasks.length) { if (!broken.length) host.append(el('div', 'empty', '还没有定时任务')); return; }
    const folded = readFold(), cols = el('div', 'schedcols');
    host.append(cols);
    for (const [kind, title] of KINDS) {
      const mine = [...groups].map(([g, list]) => [g, list.filter(t => kindOf(t.when) === kind)]).filter(([, list]) => list.length), n = mine.reduce((sum, [, list]) => sum + list.filter(t => !t.gone).length, 0);
      if (kind === 'other' && !mine.length) continue;
      const col = el('section', 'schedcol'); col.dataset.kind = kind;
      const top = el('h3', 'schedkind'); if (ICONS[kind]) top.innerHTML = ICONS[kind]; top.append(el('span', '', title), ...(n ? [el('small', '', String(n))] : []));
      col.append(top); cols.append(col);
      if (!mine.length) col.append(el('div', 'empty', '没有'));
      for (const [g, list] of mine) group(kind, col, g, list, visible, folded);
    }
  }
  function group(kind, host, g, list, visible, folded) {
    let box = host;
    const foldAt = `${kind}/${g}`;
    if (g) {
      const isHidGroup = hiddenGroups.has(g);
      const d = el('details', 'sgroup'); d.open = !(isHidGroup ? memFold[foldAt] : folded[foldAt]);
      const sum = el('summary'), nm = el('b', '', names.get(g) || list[0]?.ownerName || g); nm.translate = false;
      const cnt = list.filter(t => !t.gone).length;
      sum.append(nm, ...(cnt ? [el('small', '', String(cnt))] : []));
      d.ontoggle = () => {
        if (isHidGroup) { if (d.open) delete memFold[foldAt]; else memFold[foldAt] = 1; return; }
        const f = readFold(); if (d.open) delete f[foldAt]; else f[foldAt] = 1; writeFold(f);
      };
      d.append(sum); host.append(d); box = d;
    }
    for (const t of list) (t.gone ? tomb : row)(t, box, g, visible);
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
    r.append(el('span', '', '已删除'), nm, back);
    box.append(r);
  }
  function row(t, box, g, all = []) {
    const key = `${t.owner}/${t.id}`;
    const r = el('div', 'sched');
    r.dataset.state = t.running ? 'run' : t.off ? 'off' : t.last && !t.last.ok ? 'bad' : 'on';
    const what = el('div', 'what'), b = el('b', '', t.name), meta = el('small');
    b.translate = false;
    const owner = t.owner !== id && t.owner !== g ? el('span', '', t.ownerName) : null;
    if (owner) { owner.translate = false; meta.append(owner); }
    const bits = [t.ok ? whenText(t.when) : '时间写得不对', t.off ? '暂停了' : '', t.running ? `${t.prompt ? '正在对话里做' : '正在跑'}（${atText(t.runAt)} 开始）` : t.queued ? '排队中' : t.next ? `下次 ${atText(t.next)}` : !t.off ? '不再跑了' : '', t.last && !t.running ? `上次 ${atText(t.last.at)}` : ''];
    for (const x of bits.filter(Boolean)) meta.append(el('span', '', x));
    what.append(b, meta);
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
    else act('立即运行', async () => { await post('/api/schedules/run', { owner: t.owner, id: t.id }); if (!t.prompt) logs.set(key, ''); }, '', '运行中…');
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
    r.append(el('span', 'lamp'), what, acts);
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
        pre.textContent = res.text || (res.running ? '' : T('还没跑过')); pre.scrollTop = pre.scrollHeight;
      });
      wrap.append(pre); r.append(wrap);
    }
    box.append(r);
  }
  // 数据回来之前先放转圈
  host.replaceChildren(el('div', 'cb-loading'));
  void draw();
  // opts.chats：对话树变了，名字、分组重取，对话已经没了的「撤销」行收掉
  return opts => { if (opts?.chats) stale = true; void draw(); };
}
