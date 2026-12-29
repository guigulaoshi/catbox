// 可选卡片的页面一半：按用户的选择画卡片，「编辑卡片」里开关、排序。服务端一半是 lib/cards.mjs，约定见 docs/cards.md。
// 开关里也管功能包（带后台接口、每晚任务的）：打开前说明会跑什么、缺什么，关了能删数据。
// createCards({ root, button, api, assets, packs, ctx, headers, lang })
//   root 放卡片的容器；button 打开编辑的按钮（有没看过的新卡片时带 data-cards-fresh）；api 取和存设置的地址；assets 卡片目录的地址；
//   packs 功能包自己接口的地址（后面接 /<编号>/<路径>），卡片里用 ctx.api(路径, { method, body }) 调；ctx.t(中文) 照它自己的 lang.json 翻译；
//   ctx 交给每张卡的东西（取数据的函数之类）；headers 存的时候多带的请求头；lang 返回 'zh' 或 'en' 的函数。
// 关掉的卡片不载入、不取数据；一张卡出错只影响它自己。模板用的是同步过去的拷贝（platform/lib/portable.json）。
(() => {
  const WORDS = {
    zh: { title: '编辑卡片', done: '完成', up: '上移', down: '下移', drag: '拖动排序', fresh: '新', broken: '这张卡片暂时显示不了', none: '卡片都关着，点「编辑卡片」打开', fail: '没存上，稍后再试', offline: '没连上，稍后再试', retry: '重试',
      local: '本机写的', wipe: '删除数据', wipeAsk: '删掉「{}」存的数据？删了找不回来。', yes: '打开', del: '删除', no: '取消', openAsk: '打开「{}」？', isLocal: '这是在这台电脑上写的，没有随版本审过，能在你的电脑上运行代码。', tasks: '打开后会在后台跑：', ai: '用 AI 额度', noai: '不用 AI', service: '用到时会在后台开一个服务，闲了自动关。', alone: '后台任务在 CatBox 里才会按时跑；单独用时，打开这一页会补跑，要用 AI 的不跑。', lack: '还缺：', install: '去安装', connect: '到「设置 › 连接」授权', nightly: '每天半夜', daily: '每天 {}', weekly: '每{} {}', days: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] },
    en: { title: 'Edit cards', done: 'Done', up: 'Move up', down: 'Move down', drag: 'Drag to reorder', fresh: 'New', broken: 'This card can’t be shown right now', none: 'All cards are off. Turn some on in Edit cards', fail: 'Couldn’t save. Try again later', offline: 'Couldn’t connect. Try again later', retry: 'Retry',
      local: 'Made here', wipe: 'Delete data', wipeAsk: 'Delete the data saved by “{}”? This can’t be undone.', yes: 'Turn on', del: 'Delete', no: 'Cancel', openAsk: 'Turn on “{}”?', isLocal: 'This was made on this computer and hasn’t been reviewed with a release. It can run code on your computer.', tasks: 'Runs in the background once on:', ai: 'uses AI quota', noai: 'no AI', service: 'Starts a background service when needed and stops it when idle.', alone: 'Background tasks run on schedule only inside CatBox. On its own, opening this page catches up; tasks that need AI don’t run.', lack: 'Still missing:', install: 'Install', connect: 'Authorize it in Settings › Connections', nightly: 'every night', daily: 'daily at {}', weekly: 'every {} at {}', days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] },
  };
  const CSS = `
.cards-dlg { width: min(520px, calc(100vw - 24px)); max-height: min(80dvh, 720px); padding: 0; border: 1px solid var(--line, #d9dbe1); border-radius: 14px; background: var(--paper, var(--bg, Canvas)); color: var(--ink, CanvasText); overflow: hidden; }
.cards-dlg[open] { display: flex; flex-direction: column; }
.cards-dlg::backdrop { background: rgb(0 0 0 / .4); }
.cards-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--line, #d9dbe1); font-weight: 600; }
.cards-list { list-style: none; margin: 0; padding: 0; overflow-y: auto; overscroll-behavior: contain; }
.cards-item { display: grid; grid-template-columns: auto 72px minmax(0, 1fr) auto auto; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--line, #d9dbe1); background: inherit; }
.cards-item.drag { position: relative; z-index: 1; box-shadow: 0 4px 14px rgb(0 0 0 / .22); }
.cards-item img { width: 72px; height: 48px; object-fit: contain; }
.cards-item b { display: block; font-size: 14px; } .cards-item small { display: block; color: var(--mute, GrayText); font-size: 12.5px; line-height: 1.45; }
.cards-new { margin-left: 6px; padding: 0 6px; border-radius: 99px; background: var(--honey, #f5b92e); color: #14151a; font-size: 11px; font-weight: 600; white-space: nowrap; }
.cards-dlg button { min-width: 34px; min-height: 34px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; white-space: nowrap; cursor: pointer; }
.cards-dlg button:active { opacity: .6; } .cards-dlg button:disabled { opacity: .3; cursor: default; }
.cards-dlg .cards-grip { touch-action: none; cursor: grab; color: var(--mute, GrayText); }
.cards-move { display: flex; flex-direction: column; } .cards-dlg .cards-move button { min-height: 26px; }
.cards-dlg input[type=checkbox] { width: 20px; height: 20px; margin: 0; accent-color: var(--honey, #f5b92e); }
.cards-tag { margin-left: 6px; padding: 0 6px; border: 1px solid var(--line, #d9dbe1); border-radius: 99px; color: var(--mute, GrayText); font-size: 11px; font-weight: 500; white-space: nowrap; }
.cards-dlg .cards-wipe { min-height: 26px; margin: 2px 0 0 -8px; color: var(--bad, #c62828); font-size: 12.5px; }
.cards-ask { padding: 14px 16px; overflow-y: auto; font-size: 14px; line-height: 1.55; } .cards-ask p { margin: 0 0 10px; } .cards-ask ul { margin: 0 0 10px; padding-left: 20px; }
.cards-acts { display: flex; justify-content: flex-end; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--line, #d9dbe1); } .cards-dlg .cards-yes { padding: 0 16px; background: var(--honey, #f5b92e); color: #14151a; font-weight: 600; }
.cards-err { padding: 8px 14px; color: var(--bad, #c62828); font-size: 13px; } .cards-err:empty { display: none; }
.card-slot > h2 { margin: 0 0 8px; font-size: 15px; } .card-msg { padding: 18px 0; color: var(--mute, GrayText); font-size: 13.5px; }
.card-wait { display: grid; place-items: center; min-height: 96px; } .card-wait::before { content: ""; width: 20px; height: 20px; border: 2.4px solid rgb(245 185 46 / .24); border-top-color: #f5b92e; border-radius: 50%; animation: cards-spin .9s linear infinite; }
@keyframes cards-spin { to { transform: rotate(1turn); } } @media (prefers-reduced-motion: reduce) { .card-wait::before { animation: none; } }
[data-cards-fresh] { position: relative; } [data-cards-fresh]::after { content: ""; position: absolute; top: 3px; right: 3px; width: 7px; height: 7px; border-radius: 50%; background: var(--honey, #f5b92e); }
@media (max-width: 480px) { .cards-item { grid-template-columns: auto 44px minmax(0, 1fr) auto auto; gap: 8px; padding: 10px; } .cards-item img { width: 44px; height: 32px; } }`;
  let styled = false;
  // 不插 <style>：有的页面的 CSP 不许内联样式
  const style = () => { if (styled) return; styled = true; try { const s = new CSSStyleSheet(); s.replaceSync(CSS); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; } catch { const s = document.createElement('style'); s.textContent = CSS; document.head.append(s); } };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) { e.textContent = text; e.translate = false; } return e; };   // 字都是选好语言的，页面自己的翻译不再碰

  window.createCards = ({ root, button, api, assets, packs = '', ctx = {}, headers = {}, lang = () => (document.documentElement.lang === 'en' ? 'en' : 'zh') }) => {
    style();
    const w = (k, ...a) => { const s = WORDS[lang() === 'en' ? 'en' : 'zh'][k]; return a.length ? s.replace(/\{\}/g, () => a.shift()) : s; }, nameOf = c => (lang() === 'en' ? c.en.name : c.name), textOf = c => (lang() === 'en' ? c.en.description : c.description);
    const live = new Map();   // 编号 → { slot, stop }
    let cards = [], dlg = null, list = null, err = null, line = Promise.resolve(), asked = 0, saving = 0;
    const base = String(assets).replace(/\/$/, '');

    function stop(id) { const x = live.get(id); if (!x) return; live.delete(id); x.stop(); x.slot.remove(); }
    function start(c) {
      const slot = el('section', 'card-slot'), body = el('div', 'card-body'), halt = new AbortController();
      slot.dataset.card = c.id;
      if (c.title) slot.append(el('h2', '', nameOf(c)));
      slot.append(body);
      const wait = el('div', 'card-wait'); body.append(wait);
      let undo = null;
      const x = { slot, stop() { halt.abort(); try { undo?.(); } catch (e) { console.error(e); } undo = null; } };
      live.set(c.id, x);
      // 载入、取数据、画，哪一步不成都只在这张卡里说一句
      (async () => {
        const en = lang() === 'en', dict = c.lang && en ? await fetch(`${base}/${c.id}/lang.json`, { signal: halt.signal }).then(r => (r.ok ? r.json() : {})) : {};
        const mod = await import(`${base}/${c.id}/card.js${c.v ? `?v=${c.v}` : ''}`);
        if (halt.signal.aborted) return;
        const got = await mod.default(body, {
          ...ctx, id: c.id, lang: en ? 'en' : 'zh', signal: halt.signal,
          t: (s, ...a) => { const said = String(dict[s] ?? s); return a.length ? said.replace(/\{\}/g, () => a.shift()) : said; },
          async api(at = '', { method = 'GET', body: send } = {}) {
            await line;   // 刚点开的：先等「打开」存下，不然服务端当它还关着
            const r = await fetch(`${packs}/${c.id}/${String(at).replace(/^\//, '')}`, { method, signal: halt.signal, ...(send === undefined ? {} : { headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(send) }) });
            const j = await r.json().catch(() => null);
            if (!r.ok) throw Object.assign(new Error(j?.error || `${c.id} ${r.status}`), { status: r.status, body: j });
            return j;
          },
        });
        if (typeof got === 'function') { if (halt.signal.aborted) got(); else undo = got; }
        wait.remove();
      })().catch(e => {
        if (halt.signal.aborted) return;
        console.error(`卡片 ${c.id}：`, e);
        const again = el('button', '', w('retry')); again.type = 'button';
        again.onclick = () => { stop(c.id); draw(); };
        const msg = el('div', 'card-msg'); msg.append(el('span', '', w('broken')), ' ', again);
        body.replaceChildren(msg);
      });
      return x;
    }
    function draw() {
      const want = cards.filter(c => c.on && c.ui !== false);
      for (const id of [...live.keys()]) if (!want.some(c => c.id === id)) stop(id);
      root.querySelector(':scope > .card-msg')?.remove(); root.querySelector(':scope > .card-wait')?.remove();
      let prev = null;
      for (const c of want) {
        const { slot } = live.get(c.id) || start(c);
        const at = prev ? prev.nextSibling : root.firstChild;
        if (at !== slot) root.insertBefore(slot, at);   // 位置对的不动：动一下里面的滚动和播放就没了
        prev = slot;
      }
      if (!want.length && cards.length) root.append(el('div', 'card-msg', w('none')));
      button?.toggleAttribute('data-cards-fresh', cards.some(c => c.fresh));
    }
    const ask = async (method, body) => {
      const r = await fetch(api, method === 'GET' ? { cache: 'no-store' } : { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(j?.cards)) throw Object.assign(new Error(`卡片设置 ${r.status}`), { said: r.status < 500 || r.status === 502 ? j?.error : '', ask: j?.ask });
      return j.cards;
    };
    async function load() {
      const no = ++asked;
      if (!cards.length && !root.childElementCount) root.append(el('div', 'card-wait'));
      try {
        const got = await ask('GET');
        if (no !== asked || saving) return;   // 读的时候又改了：以改的为准
        cards = got; draw(); if (dlg?.open) drawList();
      } catch (e) {
        console.error(e);
        if (cards.length || no !== asked) return;
        const again = el('button', '', w('retry')), msg = el('div', 'card-msg'); again.type = 'button';
        again.onclick = () => { msg.remove(); void load(); };
        msg.append(el('span', '', w('offline')), ' ', again); root.replaceChildren(msg);
      }
    }
    // 先照改的画，按先后一个个存；没存上就取回电脑上的，说一声
    function save(change) {
      saving++; asked++;
      if (err) err.textContent = '';
      line = line.then(() => ask('POST', change)).then(got => { if (--saving === 0) { cards = got; draw(); } }, e => {
        saving--;
        if (e.ask) askOpen(e.ask, change); else { console.error(e); if (err) err.textContent = (lang() !== 'en' && e.said) || w('fail'); }
        if (!saving) void load();
      });
      return line;
    }
    const whenOf = t => { const [m, h, , , d] = t.split(' '), hm = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; return t === 'nightly' ? w('nightly') : d === '*' ? w('daily', hm) : w('weekly', w('days')[d % 7], hm); };
    // 弹一个确认框：lines 是正文里的几段，点了确认才做
    function confirm(title, lines, yes, act) {
      const d = el('dialog', 'cards-dlg'), top = el('div', 'cards-top'), body = el('div', 'cards-ask'), acts = el('div', 'cards-acts'), no = el('button', '', w('no')), ok = el('button', 'cards-yes', yes);
      no.type = ok.type = 'button'; no.onclick = () => d.close(); ok.onclick = () => { d.close(); act(); };
      d.onclose = () => d.remove(); d.setAttribute('aria-label', title);
      top.append(el('span', '', title)); body.append(...lines); acts.append(no, ok); d.append(top, body, acts); document.body.append(d); d.showModal(); no.focus();
    }
    // 打开前要用户点头的：后台会跑什么、几点、花不花 AI 额度，缺什么，是不是本机写的
    function askOpen(asks, change) {
      const lines = [];
      for (const a of asks) {
        if (a.local) lines.push(el('p', '', w('isLocal')));
        if (a.tasks.length) { const ul = el('ul'); for (const t of a.tasks) ul.append(el('li', '', `${nameOf(t)}（${whenOf(t.when)}，${w(t.ai ? 'ai' : 'noai')}）`.replace(/（(.*)）$/, (m, x) => (lang() === 'en' ? ` (${x.replace('，', ', ')})` : m)))); lines.push(el('p', '', w('tasks')), ul); }
        if (a.service) lines.push(el('p', '', w('service')));
        if (a.alone && a.tasks.length) lines.push(el('p', '', w('alone')));
        if (a.lacking.length) {
          const ul = el('ul');
          for (const x of a.lacking) {
            const li = el('li', '', x.name);
            if (x.kind === 'connection') li.append(el('small', '', ` ${w('connect')}`));
            else if (!a.alone && window.parent !== window) { const b = el('button', '', w('install')); b.type = 'button'; b.onclick = () => window.parent.postMessage({ catbox: 'popup', title: x.name, url: `/raw/catbox/tabs/need/index.html?${new URLSearchParams({ tools: x.id, lang: lang() === 'en' ? 'en' : 'zh' })}` }, '*'); li.append(' ', b); }
            ul.append(li);
          }
          lines.push(el('p', '', w('lack')), ul);
        }
      }
      confirm(w('openAsk', asks.map(nameOf).join('、')), lines, w('yes'), () => { for (const a of asks) { const c = cards.find(x => x.id === a.id); if (c) c.on = true; } draw(); if (dlg?.open) drawList(); void save({ ...change, confirm: [...(change.confirm || []), ...asks.map(a => a.id)] }); });
    }
    function move(id, to) {
      const from = cards.findIndex(c => c.id === id);
      if (from < 0 || to < 0 || to >= cards.length || from === to) return false;
      cards.splice(to, 0, ...cards.splice(from, 1));
      return true;
    }
    const order = () => save({ order: cards.map(c => c.id) });
    function drawList(focus = '') {
      list.replaceChildren(...cards.map((c, i) => {
        const li = el('li', 'cards-item'), grip = el('button', 'cards-grip', '⠿'), img = el('img'), what = el('label'), sw = el('input'), mv = el('div', 'cards-move');
        li.dataset.card = c.id;
        grip.type = 'button'; grip.tabIndex = -1; grip.setAttribute('aria-label', `${w('drag')}：${nameOf(c)}`);
        img.src = `${base}/${c.id}/${c.preview}`; img.alt = ''; img.loading = 'lazy'; img.onerror = () => { img.style.visibility = 'hidden'; };
        const nm = el('b', '', nameOf(c)); if (c.fresh) nm.append(el('span', 'cards-new', w('fresh'))); if (c.local) nm.append(el('span', 'cards-tag', w('local')));
        sw.type = 'checkbox'; sw.setAttribute('role', 'switch'); sw.checked = c.on; sw.id = `cards-sw-${c.id}`; what.htmlFor = sw.id;
        sw.onchange = () => {
          // 要用户点头的先不画成开着，等确认了再开
          if (sw.checked && (c.local || c.tasks?.length)) { sw.checked = false; void save({ on: { [c.id]: true } }); return; }
          // 存过一次后清单换成了新的，这一行手里还是旧的：两边都改，才当场画得出来
          c.on = sw.checked; const now = cards.find(x => x.id === c.id); if (now) now.on = c.on;
          draw(); void save({ on: { [c.id]: c.on } }).then(() => { if (dlg?.open) drawList(); });
        };
        what.append(nm, el('small', '', textOf(c)));
        const cell = el('div'); cell.append(what);
        if (c.hasData && !c.on) { const b = el('button', 'cards-wipe', w('wipe')); b.type = 'button'; b.onclick = () => confirm(w('wipe'), [el('p', '', w('wipeAsk', nameOf(c)))], w('del'), () => { c.hasData = false; drawList(); void save({ wipe: c.id }).then(() => { if (dlg?.open) drawList(); }); }); cell.append(b); }
        for (const [key, sign, to] of [['up', '↑', i - 1], ['down', '↓', i + 1]]) {
          const b = el('button', '', sign); b.type = 'button'; b.dataset.move = key; b.disabled = to < 0 || to >= cards.length;
          b.setAttribute('aria-label', `${w(key)}：${nameOf(c)}`);
          b.onclick = () => { if (move(c.id, to)) { draw(); drawList(`${c.id}/${key}`); void order(); } };
          mv.append(b);
        }
        grip.onpointerdown = e => dragStart(e, li, c.id, grip);
        li.append(grip, img, cell, mv, sw);
        return li;
      }));
      if (focus) { const [id, key] = focus.split('/'), li = list.querySelector(`[data-card="${id}"]`), b = li?.querySelector(`[data-move="${key}"]`); (b && !b.disabled ? b : li?.querySelector('[data-move]:not(:disabled)'))?.focus(); }
    }
    // 拖：手指或鼠标按住左边的把手，越过别的行一半就换过去；松手才存
    function dragStart(e, li, id, grip) {
      if (e.button) return;
      e.preventDefault();
      const was = cards.map(c => c.id).join();
      let y = e.clientY;
      grip.setPointerCapture(e.pointerId); li.classList.add('drag');
      const step = ev => {
        const box = list.getBoundingClientRect();
        if (ev.clientY > box.bottom - 40) list.scrollTop += 10; else if (ev.clientY < box.top + 40) list.scrollTop -= 10;
        const near = ev.clientY < y ? li.previousElementSibling : li.nextElementSibling;
        if (near) {
          const r = near.getBoundingClientRect(), mid = r.top + r.height / 2;
          if (near === li.previousElementSibling ? ev.clientY < mid : ev.clientY > mid) {
            near === li.previousElementSibling ? near.before(li) : near.after(li);
            grip.setPointerCapture(ev.pointerId);   // 换位置时节点动过，抓着的会松
          }
        }
        y = ev.clientY;
      };
      const end = () => {
        grip.removeEventListener('pointermove', step); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
        li.classList.remove('drag');
        const ids = [...list.children].map(x => x.dataset.card);
        cards.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        if (ids.join() !== was) { draw(); void order(); }
        drawList();
      };
      grip.addEventListener('pointermove', step); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
    }
    function open() {
      if (!cards.length || dlg?.open) return;
      dlg?.remove();
      dlg = el('dialog', 'cards-dlg'); list = el('ul', 'cards-list'); err = el('div', 'cards-err'); err.setAttribute('role', 'alert');
      const top = el('div', 'cards-top'), done = el('button', '', w('done')); done.type = 'button'; done.onclick = () => dlg.close();
      dlg.setAttribute('aria-label', w('title'));
      top.append(el('span', '', w('title')), done); dlg.append(top, err, list);
      dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
      dlg.onclose = () => button?.focus();
      drawList(); document.body.append(dlg); dlg.showModal();
      // 打开看过就算知道了：小点灭掉，这一回里「新」字还留着
      if (cards.some(c => c.fresh)) void save({ seen: true });
    }
    button?.addEventListener('click', open);
    // 在别处改过（另一台设备、Agent）：回到这一页时取一次
    const back = () => { if (!document.hidden) void (saving ? line.then(load) : load()); };   // 正在存的等存完再取，不丢掉这一次
    document.addEventListener('visibilitychange', back);
    addEventListener('message', e => { if (e.source === window.parent && e.data?.catbox === 'shown' && e.data.on) back(); });
    void load();
    return { reload: load, open, relang() { for (const id of [...live.keys()]) stop(id); draw(); if (dlg?.open) dlg.close(); } };
  };
})();
