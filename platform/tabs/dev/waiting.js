// 后台任务详情弹窗（对话页点底部「后台在等 / 测试中」打开）：实时列出该对话所有后台任务、已执行步数、每一步在做什么、测试进展与命令实时输出
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const T = s => (window.catboxT ? window.catboxT(s) : s);
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };

const q = new URLSearchParams(location.search);
const chatId = q.get('id') || '';
const focusRaw = q.get('focus') ?? '';
const focusFg = focusRaw === 'fg';
const focusIdx = focusRaw !== '' && !focusFg ? Number(focusRaw) : -1;

const durText = ms => {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
};
const pad2 = n => String(n).padStart(2, '0');
const timeText = t => {
  if (!t) return '';
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

const KIND_LABEL = {
  fg: '正在做',
  test: '后台 · 测试中',
  job: '后台命令',
  agent: '后台 · 子 Agent',
  wake: '定时回来',
  lock: '等资源',
  restart: '等对话忙完再重启',
};

function openSubPopup(title, url) {
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
  else window.open(url, '_blank', 'noopener');
}

function goChat(targetId) {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ catbox: 'go', id: targetId }, '*');
    window.parent.postMessage({ catbox: 'popup-close' }, '*');
  }
}

function buildStepsList(rows) {
  const ul = el('ul', 'w-steps');
  for (const r of rows) {
    const li = el('li');
    const no = el('span', 'w-no mono', r.no || ''); no.translate = false;
    const dot = el('span', `w-dot ${r.tone || ''}`);
    const detail = el('span', 'w-detail');
    if (r.step && window.catboxStep) window.catboxStep(detail, r.detail || '');
    else { detail.textContent = r.detail || ''; detail.translate = false; }
    const side = el('span', 'mute mono', r.side || ''); side.translate = false;
    li.append(no, dot, detail, side);
    if (r.note) { const n = el('div', 'w-note', r.note); n.translate = false; li.append(n); }
    ul.append(li);
  }
  return ul;
}

let scrolledOnce = false;
function draw(items, hadBefore) {
  const root = $('root');
  if (!items.length) {
    root.replaceChildren(el('div', 'empty', T(hadBefore ? '当前任务已全部结束' : '当前没有运行中的任务')));
    return;
  }
  // 往上翻着看的日志框记下翻到哪：重画后停在原处
  const logAt = new Map([...root.querySelectorAll('.w-log')].filter(p => p.scrollTop + p.clientHeight < p.scrollHeight - 4).map(p => [p.dataset.log, p.scrollTop]));
  const frag = document.createDocumentFragment();
  const top = el('div', 'w-top');
  const left = el('div', 'w-top-left');
  left.append(el('i', 'cb-loading inline'), el('span', '', T(`共 ${items.length} 项任务运行中`)));
  const refreshBtn = el('button', 'w-btn', T('刷新'));
  refreshBtn.type = 'button';
  refreshBtn.onclick = async () => { if (refreshBtn.getAttribute('aria-busy') === 'true') return; refreshBtn.setAttribute('aria-busy', 'true'); try { await load(); } finally { refreshBtn.removeAttribute('aria-busy'); } };
  top.append(left, refreshBtn);
  frag.append(top);

  const list = el('div', 'w-list');
  let focusEl = null, bgIdx = 0;
  items.forEach(it => {
    const isFocus = it.kind === 'fg' ? focusFg : (bgIdx === focusIdx);
    if (it.kind !== 'fg') bgIdx++;
    const card = el('section', `w-card${isFocus ? ' focus' : ''}`);
    if (isFocus) focusEl = card;

    const head = el('div', 'w-head');
    const badgeRaw = KIND_LABEL[it.kind] || it.name || '后台任务';
    head.append(el('span', 'w-badge', T(badgeRaw)));
    const testTask = it.kind === 'test' && it.task
      ? it.task.split('、').map(s => T(s)).join(window.catboxLang === 'en' ? ', ' : '、')
      : it.task;
    const isFgStatus = it.kind === 'fg' && ['思考中…', '正在回复', '等你回答'].includes(it.task);
    const fgTask = isFgStatus ? T(it.task) : it.task;
    const titleText = it.kind === 'test'
      ? [it.name ? T(it.name) : '', testTask].filter(Boolean).join(' · ')
      : it.kind === 'fg'
        ? (fgTask || it.name || '')
        : it.kind === 'job'
          ? (it.task || (it.name && it.name !== badgeRaw ? T(it.name) : ''))
          : (it.name || it.task || '');
    const nm = el('span', 'w-name');
    if (it.kind === 'test' || (it.kind === 'job' && !it.task) || isFgStatus) {
      nm.textContent = titleText;
    } else if ((it.kind === 'fg' || it.kind === 'job') && window.catboxStep) {
      window.catboxStep(nm, titleText);
    } else {
      nm.textContent = titleText;
      nm.translate = false;
    }
    head.append(nm);

    const meta = el('div', 'w-meta');
    if (it.model) { const m = el('span', 'mono', it.model); m.translate = false; meta.append(m); }
    if (it.elapsedMs > 0) { const tm = el('span', 'mono', durText(it.elapsedMs)); tm.translate = false; meta.append(tm); }
    if (it.kind === 'wake' && it.remainingMs > 0) {
      const rem = el('span', 'mono', `${T('剩余')} ${durText(it.remainingMs)}`);
      meta.append(rem);
    }
    if (it.runUrl) {
      const btn = el('button', 'w-btn', T('测试详情'));
      btn.type = 'button';
      btn.onclick = () => openSubPopup(titleText || T('测试详情'), it.runUrl);
      meta.append(btn);
    }
    if (it.file) {
      const btn = el('button', 'w-btn', T('完整日志'));
      btn.type = 'button';
      btn.onclick = () => openSubPopup(it.task || it.name || T('完整日志'), `/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(it.file)}`);
      meta.append(btn);
    }
    if (it.chat) {
      const btn = el('button', 'w-btn', T('跳到对话'));
      btn.type = 'button';
      btn.onclick = () => goChat(it.chat);
      meta.append(btn);
    }
    head.append(meta);
    card.append(head);

    const body = el('div', 'w-body');
    if (it.task && !isFgStatus && it.task !== titleText && it.kind !== 'test') {
      const tk = el('div', 'w-task');
      if (window.catboxStep) window.catboxStep(tk, it.task);
      else { tk.textContent = it.task; tk.translate = false; }
      body.append(tk);
    }

    if (it.kind === 'test') {
      if (it.doing?.length) {
        body.append(el('div', 'w-sec', T('正在测')));
        body.append(buildStepsList(it.doing.map((d, i) => ({ no: `#${i + 1}`, tone: 'run', detail: T(d) }))));
      }
      if (it.steps?.length) {
        const doneCount = it.steps.length;
        body.append(el('div', 'w-sec', T(`已完成 ${doneCount} 步`)));
        body.append(buildStepsList(it.steps.map((s, i) => ({
          no: `#${i + 1}`,
          tone: s.skipped ? '' : s.ok ? 'ok' : 'bad',
          detail: T(s.name),
          side: s.durationMs != null ? durText(s.durationMs) : '',
          note: s.note ? T(s.note) : '',
        }))));
      }
    } else if (it.kind === 'fg' || it.kind === 'agent') {
      const stepCount = Number(it.totalSteps) || (it.steps?.length || 0);
      if (it.steps?.length) {
        const sec = el('div', 'w-sec');
        sec.append(el('span', '', T(`已执行 ${stepCount} 步`)));
        if (stepCount > it.steps.length) sec.append(el('span', 'mute', T(`显示最近 ${it.steps.length} 步`)));
        body.append(sec);
        body.append(buildStepsList(it.steps.map(s => ({
          no: `#${s.step}`,
          tone: s.status === 'error' ? 'bad' : s.status === 'run' ? 'run' : 'ok',
          detail: s.detail || s.tool,
          step: true,
          side: timeText(s.at),
        }))));
      } else if (it.step) {
        body.append(el('div', 'w-sec', T('当前步骤')));
        body.append(buildStepsList([{ no: '•', tone: 'run', detail: it.step, step: true }]));
      }
      if (it.latestText) {
        body.append(el('div', 'w-sec', T('最新进展')));
        const lt = el('div', 'w-latest', it.latestText); lt.translate = false;
        body.append(lt);
      }
    } else if (it.kind === 'job') {
      if (it.logTail) {
        body.append(el('div', 'w-sec', T('实时输出')));
        const pre = el('pre', 'w-log', it.logTail); pre.translate = false;
        body.append(pre);
        pre.dataset.log = it.file || it.task || '';
        requestAnimationFrame(() => { pre.scrollTop = logAt.get(pre.dataset.log) ?? pre.scrollHeight; });   // 没翻过的跟到底
      }
    } else if (it.kind === 'wake') {
      const sep = window.catboxLang === 'en' ? ': ' : '：';
      const info = el('div', 'w-task', it.until ? `${T('预定时间')}${sep}${timeText(it.until)}` : (it.task || ''));
      if (!it.until) info.translate = false;
      body.append(info);
    }

    if (body.childElementCount) card.append(body);
    list.append(card);
  });

  frag.append(list);
  root.replaceChildren(frag);
  if (focusEl && !scrolledOnce) {
    scrolledOnce = true;
    if (focusEl !== list.firstElementChild) {
      requestAnimationFrame(() => {
        const r = focusEl.getBoundingClientRect();
        const vh = window.innerHeight || document.documentElement.clientHeight;
        if (r.top < 0 || r.bottom > vh) focusEl.scrollIntoView({ block: 'nearest' });
      });
    }
  }
}

let timer = null, loading = false, hadItems = false, drawn = false;
async function load() {
  if (!chatId) { draw([], false); return; }
  if (loading) return;
  loading = true;
  clearTimeout(timer);
  try {
    const r = await fetch(`/api/chat/waiting/detail?id=${encodeURIComponent(chatId)}`, { cache: 'no-store' }).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    // 连不上：画过的留着，第一次就连不上说没连上，不画成「没有任务」
    if (!j) { if (!drawn) $('root').replaceChildren(el('div', 'empty', T('没连上，稍后再试'))); timer = setTimeout(load, 5000); return; }
    const items = Array.isArray(j?.items) ? j.items : [];
    if (items.length) hadItems = true;
    draw(items, hadItems);
    drawn = true;
    if (items.length) timer = setTimeout(load, 2500);
  } finally {
    loading = false;
  }
}

if ('BroadcastChannel' in window && window.parent !== window) {
  new BroadcastChannel('catbox-events').addEventListener('message', e => {
    const topic = e.data?.topic;
    if (topic === 'tests' || topic === 'procs') void load();
  });
}
void load();
