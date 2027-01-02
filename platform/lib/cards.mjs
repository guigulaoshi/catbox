// 可选卡片和功能包的服务端一半：读出有哪些、存取用户的开关和排序；后台接口放单独的进程里跑；后台任务打开才登记进平台定时、关掉就撤。
// 页面一半是 web/cards.js，后台进程是 pack-run.mjs，约定见 docs/cards.md。模板用同步过去的拷贝，三个文件（连 portable.mjs）放在一起。
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree, renameRetry, which, withFileLock } from './portable.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/, LOCAL = 'my-';
const WHEN = /^(?:nightly|[0-5]?\d (?:1?\d|2[0-3]) \* \* (?:\*|[0-7]))$/;   // 每天半夜排队、每天几点、每周几几点
const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pack-run.mjs');
const text = v => String(v ?? '').trim();
const oops = (message, status = 400, more = {}) => Object.assign(new Error(message), { status, more });
const words = v => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const both = x => ({ name: text(x?.name), en: { name: text(x?.en?.name) } });

// 一个目录里的功能：<目录>/<编号>/{ card.json, card.js, api.mjs, lang.json, 预览图 }。写得不对的不列、写进 problems，别的照常
export async function readCards(dir, { local = false } = {}) {
  const cards = [], problems = [];
  // 自动测试逐个拿掉功能包，看别的还照不照常
  const without = process.env.CATBOX_TEST === '1' ? text(process.env.CATBOX_PACKS_WITHOUT).split(',') : [];
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory() && !e.name.startsWith('.') && !without.includes(e.name)).map(e => e.name).sort();
  for (const id of names) {
    let c = null;
    try { c = JSON.parse((await readFile(path.join(dir, id, 'card.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch { /* 下面说 */ }
    if (!c || typeof c !== 'object') { problems.push(`${id}：card.json 读不了`); continue; }
    const has = f => existsSync(path.join(dir, id, f));
    const tasks = (Array.isArray(c?.tasks) ? c.tasks : []).map(t => ({ id: text(t?.id), ...both(t), when: text(t?.when), prompt: text(t?.prompt), minutes: Math.min(85, Number(t?.minutes) || 30) }));
    const service = Array.isArray(c?.service) && c.service.length && c.service.every(x => typeof x === 'string' && x) ? c.service : null;
    const card = {
      id, ...both(c), description: text(c?.description), preview: text(c?.preview), data: words(c.data),
      on: c?.on === true, order: Number.isFinite(c?.order) ? c.order : 100, title: c?.title !== false, local,
      ui: has('card.js'), api: has('api.mjs'), lang: has('lang.json'), tasks, service,
      needs: { tools: words(c.needs?.tools), connections: words(c.needs?.connections) },
      idle: Math.min(60, Math.max(1, Number(c?.idle) || 2)), timeout: Math.min(120, Math.max(1, Number(c?.timeout) || 15)),
    };
    card.en.description = text(c?.en?.description);
    card.v = card.ui ? Math.round((await stat(path.join(dir, id, 'card.js'))).mtimeMs).toString(36) : '';
    const lack = [
      !ID.test(id) && '编号只能用小写字母、数字和短横线', local !== id.startsWith(LOCAL) && (local ? `本机写的编号要以 ${LOCAL} 开头` : `编号不能以 ${LOCAL} 开头，那是留给本机写的`),
      !card.name && '缺 name', !card.description && '缺 description', !card.en.name && '缺 en.name', !card.en.description && '缺 en.description',
      !/^[\w-]+\.(?:svg|png|webp)$/.test(card.preview) ? '缺 preview（同目录的 svg、png、webp）' : !has(card.preview) && '预览图不在',
      [c.needs?.tools, c.needs?.connections].some(x => x != null && !Array.isArray(x)) && 'needs 里的 tools、connections 要写成数组',
      !card.ui && !tasks.length && '缺 card.js', c?.service && !service && 'service 要写成 ["命令", "参数", …]', service && !card.api && '有 service 就要有 api.mjs',
      on(c) && (tasks.length || service || local) && '有后台任务、常驻服务的和本机写的不能默认打开',
      ...tasks.map(t => (!ID.test(t.id) || t.id.length > 20 || !t.name || !t.en.name ? '后台任务缺 id（20 字以内）、name 或 en.name' : !WHEN.test(t.when) ? `${t.id} 的 when 只能写 nightly、每天几点或每周几几点` : !t.prompt && !card.api && `${t.id} 既没有 prompt 也没有 api.mjs`)),
    ].filter(Boolean);
    if (lack.length) problems.push(`${id}：${lack.join('，')}`); else cards.push(card);
  }
  return { cards: cards.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)), problems };
}
const on = c => c?.on === true;

// file：存用户选择的文件（对话里是 .catbox/cards.json），几页共用一份，各记各的：{ <页>: { on: { 编号: 开关 }, order: [编号…], seen: [编号…], tasks: { "<编号>.<任务>": 登记时的样子，空的是还没登记成 } } }
// shared：给功能包用的公共接口（一个模块的路径，只导出读数据的函数）；chat：在 CatBox 里跑时写对话目录，独立运行不写
export function createCards({ dir, file, page, shared = '', chat = '', platform = process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`, fetchImpl = fetch, now = Date.now, log = m => console.error(m) }) {
  if (!ID.test(page)) throw new Error('页编号不对');
  const home = path.dirname(file), localDir = path.join(home, 'my-packs', page), dataOf = id => path.join(home, 'packs', page, id);
  const load = async () => {
    const raw = await readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    if (!raw.trim()) return {};
    const book = JSON.parse(raw);
    if (!book || typeof book !== 'object' || Array.isArray(book)) throw new Error('卡片设置文件坏了');
    return book;
  };
  const obj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  const mine = book => { const s = obj(book[page]); return { on: obj(s.on), order: Array.isArray(s.order) ? s.order : [], seen: Array.isArray(s.seen) ? s.seen : [], tasks: obj(s.tasks) }; };
  const update = fn => withFileLock(file, async () => {
    const book = await load(), next = fn(mine(book));
    if (!Object.keys(next.tasks).length) delete next.tasks;
    book[page] = next;
    await mkdir(home, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(book, null, 2)}\n`);
    await renameRetry(tmp, file);
  });
  const all = async () => [...(await readCards(dir)).cards, ...(await readCards(localDir, { local: true })).cards];
  const dirOf = c => path.join(c.local ? localDir : dir, c.id);
  const isOn = (c, set) => (typeof set.on[c.id] === 'boolean' ? set.on[c.id] : c.on);
  // 设置文件坏了照默认算，不动那个文件
  const now_ = async () => ({ cards: await all(), set: mine(await load().catch(() => ({}))) });

  // 用户排过的在前，没排过的（新来的）按 card.json 的 order 接在后面；没选过的用它自己的默认
  async function list() {
    const { cards, set } = await now_(), at = id => { const i = set.order.indexOf(id); return i < 0 ? Infinity : i; };
    const out = cards.map(c => ({
      id: c.id, name: c.name, description: c.description, en: c.en, preview: c.preview, data: c.data, title: c.title, on: isOn(c, set),
      fresh: !c.on && typeof set.on[c.id] !== 'boolean' && !set.seen.includes(c.id),
      ui: c.ui, lang: c.lang, v: c.v, local: c.local, tasks: c.tasks.map(t => ({ ...t, prompt: undefined, ai: !!t.prompt, minutes: undefined })), hasData: existsSync(dataOf(c.id)),
    }));
    // 服务起来后头一次来取时对一遍定时：升级后任务改了、包没了、对话搬了家的都在这里补上
    if (chat && !synced) { synced = true; void sync({ full: true }).catch(e => { synced = false; log(`功能包的定时没对上：${e?.message || e}`); }); }
    if (!chat) void catchUp(cards.filter(c => isOn(c, set)));
    return { cards: out.map((c, i) => [c, i]).sort((a, b) => (at(a[0].id) === at(b[0].id) ? a[1] - b[1] : at(a[0].id) - at(b[0].id))).map(x => x[0]) };
  }

  // —— 平台：定时、工具、账号。独立运行（没写 chat）都没有 ——
  const ask = async (p, body) => {
    const r = await fetchImpl(`${platform}${p}`, { signal: AbortSignal.timeout(8000), ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error || `平台回了 ${r.status}`);
    return j;
  };
  const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
  // 对话改名、移动后编号会变：每次照目录找
  async function owner() {
    const n = (await ask('/api/tree')).nodes?.find(x => x.dir && real(x.dir) === real(chat));
    if (!n) throw new Error('平台里没找到这段对话');
    return n.id;
  }
  const schedId = (c, t) => `pack.${page}.${c}.${t}`;
  // 对话目录里的路径写成相对的（定时就在对话目录里跑）：对话改名、移动以后照样找得到
  const fromChat = p => { const r = p ? path.relative(chat, p) : ''; return !p || r.startsWith('..') || path.isAbsolute(r) ? p : r.split(path.sep).join('/') || '.'; };
  function row(c, t) {
    const arg = Buffer.from(JSON.stringify({ file: fromChat(file), page, dir: fromChat(dir), shared: fromChat(shared), chat: '.', id: c.id, task: t.id })).toString('base64');
    return { id: schedId(c.id, t.id), name: `${c.name} · ${t.name}`, when: t.when, pack: fromChat(dirOf(c)), ...(t.prompt ? { prompt: t.prompt } : { command: `node '${RUNNER.replace(/\\/g, '/').replaceAll("'", "'\\''")}' task ${arg}` }) };
  }
  // 让平台上登记的跟开着的功能对上。用户在「系统 › 任务」里自己改时间、暂停、删掉的不动它；这一版的写法变了、平台当包没了自己撤的（withdrawn）才重登记。
  // full：不管有没有变都问一遍平台
  let line = Promise.resolve(), synced = false;
  const sync = ({ full = false } = {}) => (line = line.catch(() => {}).then(async () => {
    if (!chat) return;
    const { cards, set } = await now_(), want = new Map();
    for (const c of cards) if (isOn(c, set)) for (const t of c.tasks) { const r = row(c, t); want.set(`${c.id}.${t.id}`, { r, sig: createHash('sha1').update(JSON.stringify(r)).digest('hex').slice(0, 12) }); }
    const gone = Object.keys(set.tasks).filter(k => !want.has(k)), put = [...want].filter(([k, x]) => set.tasks[k] !== x.sig);
    if (!gone.length && !put.length && !(full && want.size)) return;
    const id = await owner(), got = await ask(`/api/schedules?id=${encodeURIComponent(id)}`), of = l => new Map((l || []).filter(t => t.owner === id).map(t => [t.id, t]));
    const had = of(got.tasks), dropped = of(got.withdrawn);
    // 这一页名下、现在不要的都撤，包括上次登记到一半剩下的
    for (const sid of had.keys()) if (sid.startsWith(`pack.${page}.`) && !want.has(sid.slice(`pack.${page}.`.length))) await ask('/api/schedules/remove', { owner: id, id: sid });
    // 先记一笔再登记：登记到一半断了，下次还知道有它，能补上或撤掉
    const fresh = put.filter(([k]) => !set.tasks[k]);
    if (fresh.length) await update(s => { for (const [k] of fresh) s.tasks[k] ||= ''; return s; });
    for (const [k, x] of want) {
      const old = had.get(x.r.id), back = !old && set.tasks[k] && dropped.get(x.r.id);
      if (back || (set.tasks[k] !== x.sig && (old || !set.tasks[k]))) await ask('/api/schedules/save', { owner: id, task: { ...x.r, ...((old || back)?.off ? { off: true } : {}) } });
    }
    await update(s => { for (const k of gone) delete s.tasks[k]; for (const [k, x] of put) s.tasks[k] = x.sig; return s; });
  }));
  // 打开前要让用户知道的：后台会跑什么、几点、花不花 AI 额度，缺什么工具和账号，是不是本机写的
  async function notes(c) {
    const lacking = [];
    if (c.needs.tools.length) {
      const miss = chat ? (await ask(`/api/tools/missing?tools=${encodeURIComponent(c.needs.tools.join(','))}`)).missing.map(t => ({ id: t.id, name: t.name })) : c.needs.tools.filter(t => !which(t)).map(t => ({ id: t, name: t }));
      lacking.push(...miss.map(t => ({ kind: 'tool', ...t })));
    }
    if (c.needs.connections.length) {
      const have = chat ? (await ask('/api/connections')).list : [];
      for (const id of c.needs.connections) { const x = have.find(y => y.id === id); if (!x?.connected) lacking.push({ kind: 'connection', id, name: x?.name || id }); }
    }
    return c.tasks.length || c.service || c.local || lacking.length ? { id: c.id, name: c.name, en: { name: c.en.name }, local: c.local, service: !!c.service, alone: !chat, tasks: c.tasks.map(t => ({ name: t.name, en: t.en, when: t.when, ai: !!t.prompt })), lacking } : null;
  }

  // change：{ on: { 编号: true|false } }、{ order: [编号…] }、{ seen: true }，可以一起给；confirm: [编号…] 是用户看过说明、同意打开的；
  // { wipe: 编号 } 删掉这个功能存的数据（要先关掉）。这一版没有的，原来的选择留着，以后回来了还照旧
  async function save(change) {
    const cards = await all(), ids = new Set(cards.map(c => c.id)), bad = () => { throw oops('卡片设置写得不对'); };
    if (!change || typeof change !== 'object') bad();
    const flip = change.on ?? {}, order = change.order ?? null, agreed = change.confirm ?? [], wipe = change.wipe ?? '';
    if (typeof flip !== 'object' || Object.entries(flip).some(([id, v]) => !ids.has(id) || typeof v !== 'boolean') || !Array.isArray(agreed)) bad();
    if (order && (!Array.isArray(order) || new Set(order).size !== order.length || order.some(id => !ids.has(id)))) bad();
    const before = mine(await load());
    if (wipe) {
      const c = cards.find(x => x.id === wipe);
      if (!c) bad();
      if (isOn(c, before) || flip[wipe]) throw oops('先关掉这个功能再删数据');
      stopProc(wipe);
      // 定时在别的进程里跑着的：发现关了会自己停，等它停了再删，不然边删边又写出来
      for (const end = Date.now() + 5000; await busy(wipe); await new Promise(r => setTimeout(r, 100))) if (Date.now() > end) throw oops('后台任务还在收尾，过一会儿再删', 409);
      await rm(dataOf(wipe), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    const opening = cards.filter(c => flip[c.id] === true && !isOn(c, before));
    const need = (await Promise.all(opening.filter(c => !agreed.includes(c.id)).map(notes))).filter(Boolean);
    if (need.length) throw oops('打开前要先让用户确认', 409, { ask: need });
    await update(s => ({
      ...s, on: { ...s.on, ...flip },
      order: order ? [...order, ...s.order.filter(id => !order.includes(id))] : s.order,
      seen: change.seen === true ? [...new Set([...s.seen, ...ids])] : s.seen,
    }));
    for (const [id, v] of Object.entries(flip)) if (!v) stopProc(id);
    if (cards.some(c => c.id in flip && c.tasks.length)) {
      try { await sync(); } catch (e) {
        // 任务没登记上就不算打开；关的时候没撤成不要紧：到点时发现关着，它自己会撤
        log(`功能包的定时没对上：${e?.message || e}`);
        const back = opening.filter(c => c.tasks.length).map(c => c.id);
        if (back.length) { await update(s => { for (const id of back) s.on[id] = false; return s; }); await sync().catch(x => log(`登记了一半的定时还没撤掉，下次再撤：${x?.message || x}`)); throw oops('没连上猫窝，后台任务没登记上，所以没打开', 502); }
      }
    }
    return list();
  }

  // —— 后台接口：每个功能包一个进程，有人用才起，闲了收，超时或崩了只停它自己 ——
  const procs = new Map(), crashed = new Map();
  // 看门的：这个服务被强行收掉时（来不及 close），把还开着的功能包进程连同它们的服务一起收。有功能包在跑才开着
  let guard = null;
  function watch(pid, on) {
    if (!pid) return;
    if (!guard && on) {
      const g = guard = fork(RUNNER, ['watch'], { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: [] });
      g.on('error', e => { if (guard === g) guard = null; log(`功能包的看门进程：${e.message}`); }); g.on('exit', () => { if (guard === g) guard = null; });
      g.unref(); g.channel?.unref();
    }
    if (guard?.connected) guard.send({ pid, on }, () => {});
    if (!on && !procs.size && guard) { const g = guard; guard = null; if (g.connected) g.disconnect(); }
  }
  function stopProc(id) { const p = procs.get(id); if (p) { procs.delete(id); clearTimeout(p.timer); killTree(p.child.pid, 'SIGKILL'); if (p.service) killTree(p.service, 'SIGKILL'); watch(p.child.pid, false); for (const w of p.wait.values()) w.no(oops('这个功能停下了', 503)); p.wait.clear(); } }
  function proc(c) {
    if (procs.has(c.id)) return procs.get(c.id);
    // 接连崩的歇一会儿，不一直重起
    const falls = (crashed.get(c.id) || []).filter(t => now() - t < 60e3);
    if (falls.length >= 3) throw oops('这个功能接连出错，歇一分钟再试', 503);
    const has = f => process.allowedNodeEnvironmentFlags.has(f) && !process.versions.electron;
    // 只许写自己的数据目录、不许起别的程序（写了 service 的除外）；老版本的 Node 没有这个开关，就只靠进程隔开
    const limits = has('--permission') ? ['--permission', '--allow-fs-read=*', `--allow-fs-write=${dataOf(c.id)}`, ...(has('--allow-net') ? ['--allow-net'] : []), ...(c.service ? ['--allow-child-process'] : [])] : [];
    const child = fork(RUNNER, [], {
      cwd: dirOf(c), detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: ['--max-old-space-size=512', '--disable-warning=ExperimentalWarning', ...limits],
      env: { ...process.env, CATBOX_PACK: JSON.stringify({ id: c.id, dir: dirOf(c), data: dataOf(c.id), shared, chat, service: c.service }) },
    });
    const p = { child, wait: new Map(), no: 0, timer: 0, service: 0 };
    procs.set(c.id, p); watch(child.pid, true);
    // service：它起的常驻服务的进程号；包自己先崩了的（Windows 上收不到它下面的）照这个号收
    child.on('message', m => { if ('service' in m) { p.service = m.service; return; } const w = p.wait.get(m.no); if (!w) return; p.wait.delete(m.no); if (m.error) { log(`功能包 ${c.id}：${m.error}`); w.no(oops('这个功能出错了', 500)); } else w.ok(m.out); });
    const over = why => { if (procs.get(c.id) !== p) return; log(`功能包 ${c.id} 停了：${why}`); crashed.set(c.id, [...falls, now()]); stopProc(c.id); };
    child.on('error', e => over(e.message)); child.on('exit', code => over(`退出码 ${code}`));
    child.unref(); child.channel?.unref();
    return p;
  }
  async function send(c, msg, seconds) {
    await mkdir(dataOf(c.id), { recursive: true });
    const p = proc(c), no = ++p.no;
    clearTimeout(p.timer);
    let limit = 0;
    try {
      return await new Promise((ok, fail) => {
        p.wait.set(no, { ok, no: fail });
        limit = setTimeout(() => { log(`功能包 ${c.id}：${seconds} 秒没做完，停掉了`); p.wait.delete(no); fail(oops('这个功能太久没回应，已经停掉了', 504)); if (procs.get(c.id) === p) stopProc(c.id); }, seconds * 1000);
        p.child.send({ no, ...msg }, e => { if (e) { p.wait.delete(no); fail(oops('这个功能停下了', 503)); } });
      });
    } finally {
      clearTimeout(limit);
      if (!p.wait.size && procs.get(c.id) === p) { p.timer = setTimeout(() => stopProc(c.id), c.idle * 60e3); p.timer.unref?.(); }
    }
  }
  const opened = async id => { const { cards, set } = await now_(), c = cards.find(x => x.id === id); if (!c || !isOn(c, set)) throw oops('这个功能没打开', 404); return c; };
  // 页面调功能包自己的接口：req 是 { method, path, query, body }；功能包回 { status, body } 或直接回数据
  async function call(id, req) {
    try {
      const c = await opened(id);
      if (!c.api) throw oops('这个功能没有接口', 404);
      const out = await send(c, { req: { method: req?.method || 'GET', path: req?.path || '/', query: { ...req?.query }, body: req?.body ?? null } }, c.timeout);
      return Number.isInteger(out?.status) ? { status: out.status, body: out.body ?? null } : { status: 200, body: out };
    } catch (e) { return { status: e.status || 500, body: { error: e.status ? e.message : '这个功能出错了' } }; }
  }
  const wants = (id, task) => opened(id).then(c => c.tasks.some(t => t.id === task && !t.prompt), () => false);
  async function run(id, task) {
    const c = await opened(id), t = c.tasks.find(x => x.id === task && !x.prompt);
    if (!t) throw oops('没有这个后台任务', 404);
    // 正在跑的记号，隔一秒摸一下：别的进程看得出它还在跑；跑着时功能被关了就停
    const mark = path.join(home, 'packs', page, `.${id}.${task}`);
    await mkdir(path.dirname(mark), { recursive: true });
    await writeFile(mark, '');
    const beat = setInterval(() => void (async () => {
      const at = new Date();
      await utimes(mark, at, at).catch(() => {});
      if (!await stillOn(id)) stopProc(id);
    })(), 1000);
    try {
      await opened(id);   // 记号放好前刚被关掉的
      return await send(c, { task }, t.minutes * 60);
    } finally {
      clearInterval(beat);
      await writeFile(path.join(dataOf(id), `.last-${task}`), String(now())).catch(() => {});
      await rm(mark, { force: true });
    }
  }
  // 设置一时读不出来的不当成关了
  const stillOn = async id => { try { const c = (await all()).find(x => x.id === id); return !c || isOn(c, mine(await load())); } catch { return true; } };
  // 有没有任务正在跑（记号 10 秒没动的是进程早没了）
  const busy = async id => {
    const runs = path.join(home, 'packs', page), names = (await readdir(runs).catch(e => { if (e.code === 'ENOENT') return []; throw e; })).filter(n => n.startsWith(`.${id}.`));
    const at = await Promise.all(names.map(n => stat(path.join(runs, n)).then(s => s.mtimeMs, () => 0)));
    return at.some(t => Date.now() - t < 10e3);
  };
  // 独立运行没有平台定时：打开这一页时，离上次跑超过 20 小时的补跑一次；要 AI 做的那种不跑
  const chasing = new Set();
  async function catchUp(cards) {
    for (const c of cards) for (const t of c.tasks.filter(x => !x.prompt)) {
      const key = `${c.id}.${t.id}`;
      if (chasing.has(key)) continue;
      chasing.add(key);
      try { if (now() - (Number(await readFile(path.join(dataOf(c.id), `.last-${t.id}`), 'utf8').catch(() => 0)) || 0) > 20 * 3600e3) await run(c.id, t.id); } catch (e) { log(`功能包 ${key}：${e?.message || e}`); } finally { chasing.delete(key); }
    }
  }
  // 页面要的文件在哪：只给看界面用的几种，没有回 ''
  async function asset(id, name) {
    if (!ID.test(text(id)) || !/^[\w-]+\.(?:js|json|css|svg|png|webp)$/.test(text(name))) return '';
    const f = path.join(id.startsWith(LOCAL) ? localDir : dir, id, name);
    return existsSync(f) ? f : '';
  }
  // 给模板服务直接用：GET 取清单，POST 改；回 { status, body }
  async function handle(method, body) {
    try {
      if (method === 'GET') return { status: 200, body: await list() };
      if (method === 'POST') return { status: 200, body: await save(body) };
      return { status: 405, body: { error: '不支持这种请求' } };
    } catch (e) {
      if (!e.status) log(`卡片设置：${e?.message || e}`);
      return { status: e.status || 500, body: { error: e.status ? e.message : '没存上，稍后再试', ...e.more } };
    }
  }
  const close = () => { for (const id of [...procs.keys()]) stopProc(id); };
  return { list, save, handle, call, asset, run, wants, sync, close };
}
