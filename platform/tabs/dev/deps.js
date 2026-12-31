// 「开发 › 依赖」：把工具（platform/tools.json）和技能（/api/skills/about）合在一页管理。
// 猫窝列全部外部工具与共享技能（含删闲置工具/共享技能）；其余对话只列本模板声明的工具依赖与本对话用到的技能。
import { fileImgUrl, followLink, md } from '../context/md.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (u, data = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(data) }).then(async r => { const j = await r.json().catch(() => null); return r.ok ? j : { ...(j && typeof j === 'object' ? j : {}), ok: false, error: errOf(r, j, '没连上，稍后再试') }; }, e => { if (!(e instanceof TypeError)) throw e; return { ok: false, error: '没连上，稍后再试' }; });
// 装、删没成（装失败、连不上）：说一声为什么，不是点了没反应
const sayFail = m => { const t = !m || /^(\d+|Failed to fetch|Load failed|NetworkError.*)$/.test(m) || /JSON|Unexpected token/.test(m) ? '没连上，稍后再试' : m; alert(window.catboxT ? window.catboxT(t) : t); };
const tryPost = (u, data) => post(u, data).then(j => { if (j?.error) throw new Error(j.error); return j; }).catch(e => { sayFail(e?.message); return null; });
const docName = rel => rel.replace(/\.(md|markdown|txt)$/i, '');
const KIND = { template: '模板', private: '私有', shared: '共享', local: '本对话' };

export function createDeps({ scopeId, container }) {
  const openState = new Map();
  const srcs = new Map();
  let busy = false, again = false, openFile = null;
  let lastTools = null, lastSkills = null;

  const go = cid => parent.postMessage({ catbox: 'go', id: cid }, '*');
  const mono = (t, cls = 'dep-path') => { const e = el('span', cls, t); e.translate = false; return e; };

  function hostDots(linked) {
    const dots = el('div', 'dep-dots');
    for (const [k, label] of [['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Antigravity']]) {
      const dot = el('span', `dep-dot${linked?.[k] ? ' on' : ''}`, label);
      dot.translate = false;
      dots.append(dot);
    }
    return dots;
  }

  function renderTools(j) {
    const sec = el('section', 'dep-sec');
    sec.append(el('h2', 'dep-h', '工具'));
    const box = el('div', 'dep-list');
    box.id = 'tools';
    const items = Array.isArray(j?.tools) ? j.tools : [];
    if (!items.length) {
      box.append(el('div', 'empty', '暂无外部工具依赖'));
      sec.append(box);
      return sec;
    }
    const en = document.documentElement.lang === 'en';
    const rank = t => (t.installed ? 0 : t.usedBy?.length ? 1 : 2);
    for (const t of [...items].sort((x, y) => rank(x) - rank(y))) {
      const row = el('div', `dep-row${t.installed || t.usedBy?.length || j.scoped ? '' : ' dim'}`);
      const info = el('div', 'dep-info'), top = el('div', 'dep-top');
      const name = el('b', '', t.name); name.translate = false;
      const state = t.state === 'running' ? ['warn', '正在装'] : t.state === 'failed' ? ['warn', '没装上'] : !t.installed ? ['', '没装'] : t.idle ? ['', '闲置'] : ['on', '已装'];
      top.append(el('span', `dep-led${state[0] ? ` ${state[0]}` : ''}`), name, el('span', 'dep-st', state[1]));
      if (j.scoped && t.optional) top.append(el('span', 'dep-tag', '可选'));
      top.append(el('span', 'dep-st', `约 ${t.size} MB`));
      info.append(top, el('div', 'dep-use', en ? t.en?.use || t.use : t.use));
      if (!j.scoped && t.usedBy?.length) {
        const tags = el('div', 'dep-tags');
        for (const u of t.usedBy) {
          const tag = el('span', 'dep-tag', en ? u.en : u.name);
          if (u.kind === 'template') tag.translate = false;
          tags.append(tag);
        }
        info.append(tags);
      }
      if (!t.installed && t.install?.how === 'user') {
        const text = t.install.then ? `${t.install.text} && ${t.install.then}` : t.install.text;
        const code = el('code', 'dep-cmd', text); code.translate = false;
        info.append(code);
      }
      const acts = el('div', 'dep-acts');
      const button = (label, fn) => { const b = el('button', 'btn dep-btn', label); b.type = 'button'; b.onclick = () => fn(b); acts.append(b); return b; };
      if (!t.installed && t.install?.how === 'auto') {
        const b = button(t.state === 'failed' ? '重试' : '安装', async btn => {
          btn.disabled = true; btn.textContent = '正在装';
          const r = await tryPost('/api/tools/install', { id: t.id });
          if (!r) { btn.disabled = false; btn.textContent = '重试'; }
        });
        if (t.state === 'running') { b.disabled = true; b.textContent = '正在装'; }
      }
      if (t.installed && t.removable) {
        button('删除', async btn => {
          if (!btn.classList.contains('sure')) {
            btn.classList.add('sure');
            btn.textContent = t.idle ? '确认删除' : '在用，确认删除';
            setTimeout(() => { if (btn.isConnected) { btn.classList.remove('sure'); btn.textContent = '删除'; } }, 4000);
            return;
          }
          btn.disabled = true; btn.setAttribute('aria-busy', 'true');
          await tryPost('/api/tools/remove', { id: t.id });
          void render();
        });
      }
      row.append(info, acts);
      box.append(row);
    }
    sec.append(box);
    return sec;
  }

  function renderSkills(k) {
    const sec = el('section', 'dep-sec');
    sec.append(el('h2', 'dep-h', '技能'));
    const box = el('div', 'dep-skills');
    box.id = 'skills';
    const list = Array.isArray(k?.skills) ? k.skills : [];
    srcs.clear();
    for (const x of list) if (x.src) srcs.set(x.src, x);
    if (!list.length) {
      box.append(el('div', 'empty', '暂无技能'));
      sec.append(box);
      return sec;
    }
    for (const s of list) {
      const key = `sk:${s.src || s.id}`;
      const d = el('details', 'dep-card');
      d.open = openState.has(key) ? openState.get(key) : false;
      d.ontoggle = () => openState.set(key, d.open);
      const sum = el('summary');
      const name = el('span', 'dep-name', s.name);
      if (s.kind !== 'template') name.translate = false;
      sum.append(name, el('span', 'dep-tag', KIND[s.kind] || ''));
      if (s.missing) sum.append(el('span', 'dep-tag bad', '没装'));
      else if (s.dir) sum.append(mono(s.dir));
      if (s.kind === 'shared' && !s.missing) {
        const dots = hostDots(s.linked);
        dots.classList.add('right');
        sum.append(dots);
      }
      const body = el('div', 'dep-body');
      if (s.description) { const desc = el('div', 'dep-desc', s.description); if (s.kind !== 'template') desc.translate = false; body.append(desc); }
      if (s.files?.length) {
        const chips = el('div', 'dep-chips');
        chips.append(el('span', 'dep-ck', '文件'));
        for (const rel of s.files) {
          const c = el('button', 'dep-chip', docName(rel));
          c.type = 'button'; c.translate = false;
          c.onclick = () => void showFile(s.src, rel);
          chips.append(c);
        }
        body.append(chips);
      }
      if (k.manage && s.kind === 'shared' && !s.missing) {
        const used = el('div', 'dep-chips');
        used.append(el('span', 'dep-ck', '用在'));
        if (s.chats?.length) {
          for (const c of s.chats) {
            const t = el('button', 'dep-chip', c.name);
            t.type = 'button'; t.translate = false;
            t.onclick = () => go(c.id);
            used.append(t);
          }
        } else used.append(el('span', 'dep-tag', '没人用'));
        body.append(used);
        const acts = el('div', 'dep-sacts');
        const del = el('button', 'btn dep-btn', '删除'); del.type = 'button';
        del.onclick = async () => {
          if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = '确认删除'; del.classList.add('sure'); return; }
          del.disabled = true; del.setAttribute('aria-busy', 'true');
          await tryPost('/api/skills/remove', { id: s.id });
          void render();
        };
        acts.append(el('span'), del);
        body.append(acts);
      }
      d.append(sum, body);
      box.append(d);
    }
    sec.append(box);
    return sec;
  }

  // 点开一份文件：先切到文件视图放转圈，读到了再换上；刷新时（quiet）原样留着不闪
  async function showFile(src, rel, { quiet = false } = {}) {
    if (!quiet) { container()?.replaceChildren(el('div', 'cb-loading cb-page')); scrollTo(0, 0); }
    const j = await fetch(`/api/skills/file?${new URLSearchParams({ src, path: rel })}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (!j || j.error) { openFile = null; paint(); return; }
    openFile = { src, rel: j.rel };
    const s = srcs.get(src);
    const wrap = el('section', 'dep-doc');
    const head = el('header', 'dep-doc-head');
    const back = el('button', 'btn', '返回'); back.type = 'button';
    back.onclick = () => { openFile = null; paint(); };
    const title = el('b', '', `${s?.name || ''} › ${j.rel}`); title.translate = false;
    head.append(back, title);
    const body = el('div', 'dep-md'); body.translate = false;
    body.innerHTML = md(j.text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''), fileImgUrl(j.dir || ''), { github: true });
    body.onclick = e => followLink(e, href => {
      const target = new URL(href.split('#')[0], `file:///x/${j.rel}`).pathname.replace(/^\/x\//, '');
      if (s?.files?.includes(decodeURIComponent(target))) void showFile(src, decodeURIComponent(target));
    });
    wrap.append(head, body);
    const box = container();
    if (!box) return;
    box.replaceChildren(wrap);
    scrollTo(0, 0);
  }

  function offline() {
    const box = el('div', 'empty offline');
    const again = el('button', 'btn sm', '重试'); again.type = 'button';
    again.onclick = () => { box.replaceWith(el('div', 'cb-loading cb-page')); void render(); };
    box.append(el('span', '', '没连上，稍后再试'), ' ', again);
    return box;
  }

  function paint() {
    const box = container();
    if (!box) return;
    box.replaceChildren(renderTools(lastTools), renderSkills(lastSkills));
  }

  async function render({ refreshTools = false } = {}) {
    if (busy) { again = true; return; }
    busy = true;
    try {
      if (refreshTools && location.protocol !== 'https:') {
        await post('/api/tools/refresh', {}).catch(() => null);
      }
      const [t, k] = await Promise.all([
        fetch(`/api/tools?id=${encodeURIComponent(scopeId)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`/api/skills/about?id=${encodeURIComponent(scopeId)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (t || k) { lastTools = t; lastSkills = k; }
      // 两样都读不到（连不上）：说没连上、能重试，不画成「没有工具 / 没有技能」
      if (!t && !k) { const box = container(); if (box && !box.querySelector('.dep-sec, .dep-doc')) box.replaceChildren(offline()); }
      else if (openFile) await showFile(openFile.src, openFile.rel, { quiet: true });
      else paint();
    } finally {
      busy = false;
      if (again) { again = false; void render(); }
    }
  }

  return { render };
}
