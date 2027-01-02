// 离线：开过、刷新过的页面在这台设备上存一份，连不上电脑（出门在外没网、家里电脑关了）时照样能打开。
// 没变的不再问电脑，直接用存着的（见下面 fresh）：平台自己的页面、脚本、图标照外壳报来的代码版本认，带版本号（?v=）的图标照版本号认。
// 别的同源 GET 先问电脑，拿到就存下来（旧的换掉）；电脑连不上就拿存着的（页面和静态文件等 4 秒没回音也拿存着的，手机说没网或已经离线了就直接拿）。
// 接口和模板服务的页（/svc/）慢，不等于电脑连不上：等久了先问一声电脑在不在（reach），在就接着等，不拿旧的充数；页面从头最多等 25 秒（服务卡死了不会有回音），到了拿存着的。
// 生成型页面（对话 .catbox/tabs/<页>/ 里的，比如旅行的行程页）开过一次，就把那一页文件夹里的东西整个存下（登机牌、票没点开过也有）。
// 不存：网页版密码和临时令牌、实时推送（SSE）、对话的整段记录（外壳预取的，旧的会冒充刚出的结果；要留的存在 localStorage，跟着对话清）、正在跑什么（旧的会冒充现在的）、视频音频（分段取）、没配对或出错的回应、「页面还没生成」的占位页。
// 外壳（web/shell.js）只在用名字连进来的设备上注册（手机、iPad），本机桌面不用。
const CACHE = 'catbox-offline-v1';
const WAIT_MS = 4000, API_WAIT_MS = 12000, KEEP_MS = 60000, DOUBT_MS = 1000, PAGE_MAX_MS = 25000;
// 安卓 App 一打开带 ?boot=1：有存货直接 0ms 先给人看，后台同时问电脑刷新缓存（连电脑的事在右上角和离线浮层显示，不再闪错误页或整屏连接页）
const BOOT_WAIT_MS = 0;
let doubt = false;
const SKIP_PATH = /^\/(api\/events|term\/api\/agent\/(?:stream|snapshot)|api\/offline\/files|api\/chat\/waiting|api\/chat\/search|api\/cluster|api\/devices\/(?:web|auth-mode)|api\/connections\/token|api\/page|page|_catbox_local)\b/;
const SKIP_PARAMS = ['_cb', 'v', 't', '_', 'boot'];
// 对话页 HTML 静态内容与 id/tone/phone/hidden 无关，统一按 /term/chat 存一份，离线切换任何对话或深浅色都不漏缓存
const CHAT_PARAMS = ['id', 'tone', 'phone', 'lang', 'hidden', 'mux'];
// 写稿页也一样：没打开过的对话，离线时也得能写
const WRITE_PAGE = '/raw/catbox/tabs/write/index.html';
// 这台设备被移除了（web/wipe.js 做的记号：有没有这个缓存）：记号在就不存（程序自己的文件照存），打开页面只认电脑回的，连不上给说明页；wipedAt 以前就去要的，重新连上以后才回来也不存
const MARK = 'catbox-wiped';
let wipedAt = 0;
// 装好时只预存主服务上的核心外壳静态文件（并行），不碰 /term/ 以免对话服务未起时卡住 install
const CORE_URLS = ['/', '/shell.css', '/shell.js', '/shell-heal.js', '/android-bridge.js', '/i18n.js', '/theme.css', '/logo-small.png', '/cat-default-small.png', '/loading.svg', '/outbox.js', '/wipe.js', '/loading.css', ...['index.html', 'write.js', 'write.css'].map(f => `/raw/catbox/tabs/write/${f}`)];
const NOISY_MS = 5000;   // 接口：同一个地址最多 5 秒存一次，别一直写；这中间来的留着最新那份（held），到点补存、要用存货时当场补存，最后一次改动不丢
const held = new Map();
const PREFETCH_MS = 10 * 60e3;
const lastPut = new Map(), lastPrefetch = new Map(), keeping = new Set();
// 存货有上限：条数超过 MAX_KEYS、或这台设备上占的超过 MAX_BYTES，先删最早存的（再存一遍的算新的），不然几个月下来越积越多（归档了的对话的页也一直留着）
const MAX_KEYS = 1500, MAX_BYTES = 400 * 1048576, TRIM_MS = 60e3;
let trimAt = 0;
async function trim() {
  if (Date.now() - trimAt < TRIM_MS) return;
  trimAt = Date.now();
  const cache = await caches.open(CACHE), keys = await cache.keys();
  let extra = keys.length - MAX_KEYS;
  const est = await self.navigator.storage?.estimate?.().catch(() => null);
  if (est?.usage > MAX_BYTES) extra = Math.max(extra, Math.ceil(keys.length / 5));
  // 平台自己的页面和脚本不删：没变就不再重存，看着总是「最早存的」，其实天天在用
  const core = { has: href => href === STAMP_KEY || ['shell', 'chat'].includes(codeOf(new URL(href))) || new URL(href).pathname === '/theme.css' };
  for (const k of keys) {
    if (extra <= 0) break;
    if (core.has(k.url)) continue;
    await cache.delete(k).catch(() => {});
    extra--;
  }
}

// 平台自己的文件归哪个代码版本管：shell 是外壳和系统页（web/、tabs/），chat 是对话页（lib/agent、lib/term），tpl 是模板服务的脚本和样式；不归版本管的回 ''
const codeOf = u => (u.pathname === '/' || (/^\/[\w-]+\.(js|css|svg|png|webmanifest)$/.test(u.pathname) && u.pathname !== '/theme.css' && u.pathname !== '/sw.js') || /^\/(icons|vendor)\//.test(u.pathname) || /^\/raw\/catbox\/(web|tabs)\//.test(u.pathname) ? 'shell'
  : /^\/svc\/\d+\/.+\.(js|css)$/.test(u.pathname) ? 'tpl' : u.pathname === '/term/chat' || /^\/(term|raw\/catbox\/lib\/(agent|term))\/[\w./-]+\.(js|css|svg|png)$/.test(u.pathname) ? 'chat' : '');
const isImage = (req, u) => req.destination === 'image' || /\.(png|jpe?g|webp|gif|svg|ico)$/i.test(u.pathname);
// 现在的代码版本：外壳每次取到左栏清单就报来（{ catbox: 'stamp', code }），存在缓存里，这一层被系统收过再起来还认得
const STAMP_KEY = new URL('/__catbox-stamp', self.location.origin).href;
let stamps = null, themeAt = 0;
// 读存着的那份时外壳可能已经报来新的：读完再看一眼，不盖掉
const loadStamps = async () => { if (!stamps) { const kept = await caches.match(STAMP_KEY).then(r => r?.json()).catch(() => null); stamps ||= kept || {}; } return stamps; };
const setStamps = async next => { const was = await loadStamps(); if (JSON.stringify(was) === JSON.stringify(next)) return; stamps = next; await (await caches.open(CACHE)).put(STAMP_KEY, new Response(JSON.stringify(next))); };
self.addEventListener('message', e => { if (e.data?.catbox === 'stamp') e.waitUntil(setStamps(e.data.code || {}).catch(() => {}).then(() => e.ports[0]?.postMessage(true))); });
// 存的时候记下是哪一版：代码记版本，图片记地址里的 ?v=
const tagOf = async (url, image) => { const u = new URL(url), code = codeOf(u), now = code ? await loadStamps() : null; return code ? (code === 'tpl' && !now.ports?.includes(Number(u.pathname.split('/')[2])) ? '' : String(now[code] || '')) : image ? u.searchParams.get('v') || '' : ''; };
// 现拼的（带 X-Catbox-Live，比如平台开关）代码没变内容也会变：不记版本，每次照问
const tagged = (res, tag) => { if (!tag || res.headers.get('X-Catbox-Live')) return res; const headers = new Headers(res.headers); headers.delete('Content-Encoding'); headers.delete('Content-Length'); headers.set('X-Catbox-Tag', tag); return new Response(res.body, { status: res.status, headers }); };
// 存着的这份还是不是现在这版：是就直接用，一趟都不跑
async function fresh(req, u, key) {
  if (u.pathname === '/i18n.js' && u.searchParams.has('t')) return null;
  const theme = u.pathname === '/theme.css' && !u.searchParams.has('t');
  const tag = theme ? '' : await tagOf(req.url, isImage(req, u));
  if (!tag && !theme) return null;
  const kept = await caches.match(key);
  return kept && (theme || kept.headers.get('X-Catbox-Tag') === tag) ? kept : null;
}

// 页面和它的脚本、样式要是同一版：一次打开里页面给的是哪一版（kind 归哪个代码版本管，tag 是哪一版，old：拿的是存着的），记在那个窗口（框）名下，它来要脚本时先给同一版的。
// 只留最近几十个窗口；这一层被系统收掉就没了，页面自己还有 web/shell-heal.js 兜着
const builds = new Map();
const noteBuild = (id, kind, tag, old) => { if (!id || !/^(?:shell|chat)$/.test(kind)) return; builds.delete(id); builds.set(id, { kind, tag, old }); if (builds.size > 60) builds.delete(builds.keys().next().value); };
const tagIs = res => res?.headers.get('X-Catbox-Tag') || '';
// 存着的页面和它的主脚本是不是一版的（有一份没记版本的认不出，当是）：不是一版的不抢先拿出来
const MAIN = { '/': '/shell.js', '/term/chat': '/term/chat.js' };
async function whole(u, kept) {
  const main = MAIN[u.pathname], a = tagIs(kept), b = main && a ? tagIs(await caches.match(new URL(main, self.location.origin).href)) : '';
  return !a || !b || a === b;
}

// 安装阶段立刻 skipWaiting，避免页面刚注册完立刻刷新时撞上 installing 态漏掉接管；激活后先 clients.claim() 接管页面，再并行预存核心外壳文件
self.addEventListener('install', () => { self.skipWaiting(); });
// 以前存下、现在不该存的清掉
const dropSkipped = async () => { const c = await caches.open(CACHE); for (const k of await c.keys()) if (SKIP_PATH.test(new URL(k.url).pathname)) await c.delete(k); };
self.addEventListener('activate', e => e.waitUntil(self.clients.claim().then(dropSkipped).then(async () => { if (await caches.has(MARK)) await wipe(); }).then(() => keep(CORE_URLS.map(u => new URL(u, self.location.origin).href)))));

// 存的时候去掉防缓存的参数（?_cb=时间），离线时才认得出是同一页
function keyOf(url) {
  const u = new URL(url);
  for (const p of SKIP_PARAMS) u.searchParams.delete(p);
  if (u.pathname === '/term/chat' || u.pathname === WRITE_PAGE) for (const p of CHAT_PARAMS) u.searchParams.delete(p);
  u.hash = '';
  return u.href;
}
// 连没连上电脑不归这里判断：外壳只看心跳（/api/ping），判定了发过来（{ catbox: 'net', off }），这里只用它决定离线时不再干等。
// 这里拿了存着的内容顶上时，只提醒外壳马上问一次心跳（每秒最多一次），自己不喊离线
// down：这里自己问出来的（有请求迟迟没回音，再问电脑在不在也没回音；之后电脑回了任何一个请求就清掉），只用来决定有存货时还等不等，不拿去显示
let offline = false, down = false, hintAt = 0, heardN = 0, reaching = null;
const heard = () => { heardN++; down = false; };
// 电脑在不在：同一时刻只问一次。问的工夫里别的请求有回音的，也算在
function reach() {
  const from = heardN;
  return (reaching ||= fetch('/api/ping?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(WAIT_MS - DOUBT_MS) }).then(() => true, () => heardN > from).then(ok => { reaching = null; if (ok) heard(); else down = true; return ok; }));
}
async function hint() {
  if (Date.now() - hintAt < 1000) return;
  hintAt = Date.now();
  for (const c of await self.clients.matchAll()) c.postMessage({ catbox: 'net-hint' });
}
// 大一点的回应边下边看：还有东西过来就是连着的，每秒告诉外壳一次（大图把带宽占满时心跳排不上，别当成断了）
let aliveAt = 0;
async function watch(res) {
  const size = Number(res.headers.get('Content-Length')) || 0;
  if (!res.body || (size && size < 65536) || /text\/event-stream/.test(res.headers.get('Content-Type') || '')) return;
  try {
    for (const r = res.clone().body.getReader(); !(await r.read()).done;) {
      heard();
      if (Date.now() - aliveAt < 1000) continue;
      aliveAt = Date.now();
      for (const c of await self.clients.matchAll()) c.postMessage({ catbox: 'net-alive' });
    }
  } catch { /* 断在半路：不再报 */ }
}
const cacheable = res => res && res.ok && res.status === 200 && res.type === 'basic' && !res.headers.get('X-Catbox-Missing') && !/^(video|audio)\//.test(res.headers.get('Content-Type') || '') && !/text\/event-stream/.test(res.headers.get('Content-Type') || '');

// 补存：页面在接管前就打开了（首页、已经开着的对话页和页面），外壳接管后把这些地址发过来；并行，单项不通不阻塞其余。
// 在后台存，不挡着人：慢网上一个文件要十几秒，等得短了一个都存不下，下次打开还得从头等
async function keep(urls) {
  const asked = Date.now(), cache = await caches.open(CACHE);
  await Promise.allSettled(urls.map(async u => {
    const url = new URL(u, self.location.origin);
    if (url.origin !== self.location.origin || SKIP_PATH.test(url.pathname) || await isIncognito(url)) return;
    const key = keyOf(url.href);
    if (keeping.has(key)) return;
    keeping.add(key);
    try {
      // 存着的就是现在这版（或本来就有、又不归版本管的静态文件，用到时自会更新）：不再下载一遍
      const kept = await cache.match(key), tag = await tagOf(url.href, false);
      if (kept && !/^\/(term\/)?api\//.test(url.pathname) && (!tag || kept.headers.get('X-Catbox-Tag') === tag)) return;
      const res = await fetch(url.href, { credentials: 'same-origin', signal: AbortSignal.timeout(KEEP_MS) }).catch(() => null);
      if (!cacheable(res) || (asked <= wipedAt && !program(key))) return;
      void watch(res);
      await put(cache, key, tagged(res.clone(), tag), asked).catch(() => {});
      // 生成型页面在接管前就开着：它那一页文件夹也得跟着存，不然离线只剩个空架子
      if (/text\/html/.test(res.headers.get('Content-Type') || '')) await prefetchPage(url.href);
    } finally { keeping.delete(key); }
  }));
}
self.addEventListener('message', e => {
  if (e.data?.catbox !== 'net') return;
  offline = !!e.data.off;
  if (!offline) { down = false; doubt = false; }
  e.ports[0]?.postMessage(true);
});
self.addEventListener('message', e => { if (e.data?.catbox === 'keep' && Array.isArray(e.data.urls)) e.waitUntil(keep(e.data.urls.slice(0, 40))); });

// 对话没了（归档、彻底删除、移走换了编号）或标记为无痕（hidden）：它在这台设备上存着的也一律删掉且不再存入缓存。
// 存新的左栏清单前跟存着的那份比，少了谁、谁新变成无痕就清谁（早就是无痕的本来没存，不再扫）：地址里是它编号的、地址带着它目录的（看过的文件）、接口汇总里提到它的（全部待办这类）。
let swept = false, lastNodes = null, treeFrom = 0;
const forgot = { at: 0, ids: new Set(), dirs: new Set() };   // 清掉的那些：清之前就发出去、清完才回来的，不许再存回去
const incognito = { ids: new Set(), dirs: new Set() };       // 无痕对话：一律不存进本机缓存
// 路径是不是这个目录本身或它里面的（同名开头的别的目录不算；Windows 的反斜杠一样认）
const slashed = s => String(s).replace(/\\/g, '/');
const within = (at, d) => { const a = slashed(at).replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, ''), b = slashed(d); return a === b || a.startsWith(`${b}/`); };
const ofGone = u => { try { const id = idOf(u), at = u.searchParams.get('path') || ''; return forgot.ids.has(id) || [...forgot.dirs].some(d => within(at, d)) || /^\/(term\/)?api\//.test(u.pathname); } catch { return false; } };
// 无痕名单只在内存里：这一层被系统收过再起来，先从存着的左栏清单认回来再判断
let recalled = null;
const recall = () => (recalled ||= caches.match(new URL('/api/tree', self.location.origin).href).then(nodesOf).then(kept => { if (kept && !lastNodes) noteIncognito(kept); }).catch(() => {}));
function noteIncognito(list) {
  const shown = new Set(list.filter(n => !n.hidden).map(n => n.dir));
  incognito.ids.clear(); incognito.dirs.clear();
  for (const n of list) if (n.hidden) { incognito.ids.add(n.id); if (n.dir && !shown.has(n.dir)) incognito.dirs.add(n.dir); }
}
const isIncognito = async u => { await recall(); try { const id = idOf(u), at = u.searchParams.get('path') || ''; return (!!id && incognito.ids.has(id)) || (!!at && [...incognito.dirs].some(d => within(at, d))); } catch { return false; } };
const idOf = u => (u.pathname.startsWith('/raw/') && !u.pathname.startsWith('/raw/catbox/') ? decodeURIComponent(u.pathname.split('/')[2] || '')
  : /^\/(?:api|term\/api|raw\/catbox)\//.test(u.pathname) && !/^\/api\/runs\//.test(u.pathname) ? u.searchParams.get('owner') || u.searchParams.get('id') || '' : '');
const nodesOf = async res => { const j = await res?.json().catch(() => null); return Array.isArray(j?.nodes) && j.nodes.some(n => n.id === 'catbox') ? j.nodes : null; };
async function forgetGone(cache, treeKey, res) {
  const now = await nodesOf(res), was = await nodesOf(await cache.match(treeKey)) || lastNodes;
  if (!now) return;
  if (!was) swept = false;   // 不知道上一份是什么：整个扫一遍
  const visible = now.filter(n => !n.hidden), all = new Set(now.map(n => n.id)), hid = new Set((was || []).filter(n => n.hidden).map(n => n.id));
  const ids = new Set(visible.map(n => n.id)), dirs = new Set(visible.map(n => n.dir));
  noteIncognito(now);
  const gone = [...(was || []).filter(n => !all.has(n.id)), ...now.filter(n => n.hidden && !hid.has(n.id))];
  const goneDirs = gone.map(n => n.dir).filter(d => d && !dirs.has(d));
  lastNodes = now;
  for (const id of ids) forgot.ids.delete(id);
  for (const d of dirs) forgot.dirs.delete(d);
  if (gone.length) { forgot.at = Date.now(); for (const n of gone) forgot.ids.add(n.id); for (const d of goneDirs) forgot.dirs.add(d); }
  if (swept && !gone.length) return;
  const names = gone.map(n => JSON.stringify(n.id)), paths = goneDirs.map(d => JSON.stringify(d).slice(1, -1)), offDirs = [...new Set([...goneDirs, ...incognito.dirs])];
  // 正文里提到这个目录：后面紧跟着引号或分隔符的才是它
  const tells = (text, d) => { for (let i = text.indexOf(d); i >= 0; i = text.indexOf(d, i + 1)) if (/["/\\]/.test(text[i + d.length] || '"')) return true; return false; };
  for (const k of await cache.keys()) {
    if (k.url === treeKey) continue;
    const u = new URL(k.url);
    let drop = false;
    try {
      const id = idOf(u), at = u.searchParams.get('path') || '';
      drop = (!!id && !ids.has(id)) || offDirs.some(d => within(at, d));
      if (!drop && gone.length && /^\/(term\/)?api\//.test(u.pathname)) { const text = await (await cache.match(k))?.text() || ''; drop = names.some(m => text.includes(m)) || paths.some(d => tells(text, d)); }
    } catch { /* 认不出的留着 */ }
    if (drop) { await cache.delete(k); lastPut.delete(k.url); }
  }
  swept = true;
}
// 几段对话汇总在一起的接口（全部待办、定时、同步、后台进程、用量）：里面属于无痕对话的几条剔掉再存，别的照存
async function withoutIncognito(u, res) {
  if (!incognito.ids.size || !/^\/(term\/)?api\//.test(u.pathname) || !/json/.test(res.headers.get('Content-Type') || '')) return res;
  const text = await res.clone().text();
  if (![...incognito.ids].some(id => text.includes(JSON.stringify(id)))) return res;
  const theirs = x => !!x && typeof x === 'object' && (incognito.ids.has(x.owner) || incognito.ids.has(x.id) || incognito.ids.has(x.chat) || incognito.ids.has(x.from) || incognito.ids.has(x.target) || incognito.ids.has(x.runBy));
  const clean = v => {
    if (Array.isArray(v)) return v.filter(x => !theirs(x)).map(clean);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (incognito.ids.has(k)) continue;
        out[k] = clean(val);
      }
      return out;
    }
    return v;
  };
  let body;
  try { body = JSON.stringify(clean(JSON.parse(text))); } catch { return res; }
  const headers = new Headers(res.headers);
  headers.delete('Content-Length'); headers.delete('Content-Encoding');
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}
// from：这份是什么时候去要的。一份一份存：清单按去要的先后认，晚到的旧清单不盖新的；清单没清完不存它，下次再清
let line = Promise.resolve();
function put(cache, key, res, from = Date.now()) {
  const run = line.catch(() => {}).then(async () => {
    const u = new URL(key), tree = u.pathname === '/api/tree';
    if (!program(key) && (from <= wipedAt || await caches.has(MARK))) return false;
    if (!tree && await isIncognito(u)) return false;
    if (tree ? from < treeFrom : from <= forgot.at && ofGone(u)) return false;
    if (tree) { await forgetGone(cache, key, res.clone()); treeFrom = from; }
    await cache.put(key, tree ? res : await withoutIncognito(u, res));
    return true;
  });
  line = run;
  return run;
}

// 清掉存着的（页面发来 { catbox: 'wipe' }）：排在正在写的后面，写完的一起清；手上攒着的、还在路上的都不再写。程序自己的文件不含对话，留着（跟 web/wipe.js 的 program 一样）
const program = href => { const u = new URL(href); return !u.search && (!!codeOf(u) || u.pathname === '/theme.css' || u.href === STAMP_KEY); };
function wipe() {
  wipedAt = Date.now();
  held.clear(); lastPrefetch.clear();
  const run = line.catch(() => {}).then(async () => {
    held.clear(); lastPut.clear();
    lastNodes = null; swept = false; treeFrom = 0;
    const cache = await caches.open(CACHE);
    for (const k of await cache.keys()) if (!program(k.url)) await cache.delete(k);
  });
  line = run;
  return run;
}
self.addEventListener('message', e => { if (e.data?.catbox === 'wipe') e.waitUntil(wipe().then(() => e.ports[0]?.postMessage(true))); });

async function save(key, res, from) {
  const u = new URL(key);
  if (u.pathname !== '/api/tree' && await isIncognito(u)) return;
  const now = Date.now();
  // 左栏清单一有变就存（新建的对话马上断网也在里面），别的接口太频繁的隔一阵存一次
  if (/\/api\//.test(u.pathname) && u.pathname !== '/api/tree' && u.pathname !== '/term/api/agent/image' && u.pathname !== '/api/file/read' && now - (lastPut.get(key) || 0) < NOISY_MS) {
    if (!held.has(key)) setTimeout(() => void flush(key).catch(() => {}), NOISY_MS - (now - lastPut.get(key)));
    if (!(held.get(key)?.from > from)) held.set(key, { res, from });
    return;
  }
  // 比这份新的还攒着：到点会存，不倒回去
  if (!(held.get(key)?.from > from)) held.delete(key);
  lastPut.set(key, now);
  const cache = await caches.open(CACHE);
  if (!await put(cache, key, res, from)) lastPut.delete(key);   // 没存进去的不算存过，下一份照样存
  await trim();
}
// 攒着的那份存进去
async function flush(key) {
  const h = held.get(key);
  if (!h) return;
  held.delete(key); lastPut.set(key, Date.now());
  await put(await caches.open(CACHE), key, h.res, h.from);
}
// 生成型页面开过一次：把它那一页文件夹里的都存下
async function prefetchPage(url) {
  const u = new URL(url);
  if (await caches.has(MARK) || await isIncognito(u)) return;
  if (!/^\/raw\/[^/]+\/.*\.catbox\/tabs\//.test(decodeURIComponent(u.pathname))) return;
  if (Date.now() - (lastPrefetch.get(u.pathname) || 0) < PREFETCH_MS) return;
  lastPrefetch.set(u.pathname, Date.now());
  const r = await fetch(`/api/offline/files?page=${encodeURIComponent(u.pathname)}`, { credentials: 'same-origin' }).catch(() => null);
  const files = r?.ok ? (await r.json().catch(() => ({}))).files || [] : [];
  const cache = await caches.open(CACHE);
  for (const f of files) {
    const from = Date.now(), res = await fetch(f, { credentials: 'same-origin' }).catch(() => null);
    if (cacheable(res)) await put(cache, keyOf(new URL(f, self.location.origin).href), res, from).catch(() => {});
  }
  await trim();
}

// 没存过的页面离线时的说明页：语言跟外壳给的 ?lang=，深浅色跟皮肤（没存皮肤时跟系统）
// 说明页自己等电脑回来：回到前台、网络恢复马上问，平时越问越慢（3 秒到 1 分钟），通了就重新打开
const RECONNECT = `(() => { let step = 0, timer = 0, busy = false;
const later = () => { clearTimeout(timer); timer = setTimeout(ask, [3000, 5000, 10000, 20000, 30000, 60000][Math.min(step++, 5)]); };
async function ask() { if (busy || document.hidden) return; busy = true; clearTimeout(timer);
const r = await fetch('/api/ping?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(10000) }).catch(() => null); busy = false;
if (r && (r.ok || r.status === 403)) location.reload(); else later(); }
const now = () => { if (!document.hidden) { step = 0; void ask(); } };
addEventListener('online', now); document.addEventListener('visibilitychange', now); later(); })();`;
function notSaved(url) {
  const en = url.searchParams.get('lang') === 'en';
  const text = en ? "This page isn't saved on this device yet. Open it again once you're connected to your computer." : '这个页面还没存到这台设备上，连上电脑后再打开。';
  const html = `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font:15px/1.6 -apple-system,"PingFang SC",sans-serif;color:var(--mute,#7b7f8c);background:var(--paper,transparent);text-align:center}</style><link rel="stylesheet" href="/theme.css"><p id="catbox-not-saved">${text}</p><script>${RECONNECT}</script></html>`;
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// 这台设备被移除了、又连不上电脑：说明白，不露存着的。顺手把上次没清完的接着清；连上了自己重开，就到登录页
function removedPage() {
  const zh = '这台设备已经从电脑上移除，存着的对话清掉了。没发出去的话和草稿还留着，连上电脑重新登录后接着发。';
  const en = 'This device was removed on your computer, and the chats saved here were cleared. Anything unsent, drafts included, is still here. Connect to your computer and sign in again to send it.';
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CatBox</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font:15px/1.6 -apple-system,"PingFang SC",sans-serif;color:var(--mute,#7b7f8c);background:var(--paper,transparent);text-align:center}p{max-width:26em;text-wrap:balance}</style><link rel="stylesheet" href="/theme.css"><p id="catbox-removed">${zh}</p><script>(() => { let l = new URLSearchParams(location.search).get('lang'); try { l ||= localStorage.getItem('catbox.lang'); } catch { /* 读不到看浏览器 */ } if ((l || navigator.language || '').slice(0, 2) !== 'zh') { document.documentElement.lang = 'en'; document.getElementById('catbox-removed').textContent = ${JSON.stringify(en)}; } })();
import('/wipe.js').then(m => m.wipe()).then(() => { document.documentElement.dataset.wiped = '1'; }, () => {});
${RECONNECT}</script></html>`;
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
// 记号在时打开页面：等电脑回；没回音就问一声它在不在，在就接着等
async function openWiped(req) {
  const net = fetch(req).then(r => (r.status >= 500 ? null : r), () => null);
  const slow = new Promise(r => setTimeout(r, WAIT_MS)).then(async () => (await reach() ? Promise.race([net, new Promise(r => setTimeout(() => r(null), PAGE_MAX_MS))]) : null));
  return await Promise.race([net, slow]) || removedPage();
}

// 存着的左栏清单打上记号：外壳不拿旧清单判断哪些对话没了
async function stale(url, res) {
  if (url.pathname !== '/api/tree') return res;
  const j = await res.clone().json().catch(() => null);
  if (!j || typeof j !== 'object') return res;
  const headers = new Headers(res.headers); headers.delete('Content-Length'); headers.delete('Content-Encoding');
  return new Response(JSON.stringify({ ...j, kept: true }), { status: 200, headers });
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  // ?probe=1：外壳「重试」要真问电脑，不拿存着的
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.searchParams.has('probe') || SKIP_PATH.test(url.pathname) || req.headers.has('range') || /text\/event-stream/.test(req.headers.get('accept') || '')) return;
  const asked = Date.now();   // 页面什么时候来要的：下面真去取之前还要等几步，中间被清掉了的也算清之前要的
  e.respondWith((async () => {
    if (req.mode === 'navigate' && await caches.has(MARK)) return openWiped(req);
    const key = keyOf(req.url), nav = req.mode === 'navigate', code = codeOf(url);
    const open = nav ? null : builds.get(e.clientId), build = open && open.kind === code && /^(?:script|style)$/.test(req.destination) && !url.searchParams.has('t') ? open : null;
    const note = (tag, old) => { if (nav) noteBuild(e.resultingClientId, code, tag, old); };
    const own = build && (build.tag || build.old) && await caches.match(key).then(r => (r && tagIs(r) === build.tag ? r : null));   // 跟这个窗口的页面同一版的（都没记版本的，页面也是存着的才算）
    const same = await fresh(req, url, key).catch(() => null);
    if (same) {
      note(tagIs(same), true);
      // 皮肤没有版本号：先用存着的，后台取一份备下次（换皮肤时外壳带 ?t= 重取，不走这里）
      if (url.pathname === '/theme.css' && Date.now() - themeAt > 5 * 60e3) { themeAt = Date.now(); e.waitUntil(fetch(req).then(r => (cacheable(r) ? save(key, r) : null)).catch(() => {})); }
      return same;
    }
    const tag = await tagOf(req.url, isImage(req, url)).catch(() => '');
    if (req.mode === 'navigate' && url.searchParams.get('boot') === '1') doubt = true;
    const from = Date.now();
    keeping.add(key);
    const rawNet = fetch(req).finally(() => keeping.delete(key));
    let failed = false, settled = false;
    const take = async (res, at = from) => {
      heard();
      try { e.waitUntil(watch(res)); } catch { /* 事件已结束：照样在看 */ }
      // 页面和静态文件：服务端重启等瞬时 5xx 不覆盖缓存，有存货时优先用存货。
      // 接口：电脑明明回了出错，照实给页面（页面自己说没读到），不拿旧数据冒充现在的
      if (res.status >= 500) return /\/api\//.test(url.pathname) ? res : null;
      doubt = false;
      if (cacheable(res) && (asked > wipedAt || program(key))) {
        // 存和顺带存整页文件夹都放后台，不拖慢这次回应（回应先拿了存着的那份时事件已经结束，就不再延寿）
        const later = Promise.all([save(key, tagged(res.clone(), tag), Math.min(asked, at)), /text\/html/.test(res.headers.get('Content-Type') || '') ? prefetchPage(req.url) : null]).catch(() => {});
        try { e.waitUntil(later); } catch { /* 事件已结束：照样在跑 */ }
      }
      return res;
    };
    const net = rawNet.then(r => take(r));
    if (own) { try { e.waitUntil(net.catch(() => null)); } catch { /* 忽略 */ } return own; }   // 页面是旧的那版：脚本也给旧的，新的后台取好，下次打开一起换
    // 电脑那边回了就用它；连不上、返回 5xx 或等太久用存着的；都没有就照旧报错（页面自己显示连不上）
    // 接口（/api/）和模板服务的页慢一点也等它，在线时不拿旧数据充数；手机自己说没网或冷启动（?boot=1）且有存货时直接拿存货，后台刷新
    const kept = caches.match(key);
    const has = !!(await kept), apart = has && !!build && !!build.tag && !!tagIs(await kept);   // apart：存着的跟页面不是一版，多等一会儿新的，实在没有才拿它
    const last = async () => { if (!held.has(key)) return kept; await flush(key).catch(() => {}); return caches.match(key); };   // 存货：先把攒着的补进去
    // 不信任 self.navigator.onLine（安卓 WebView 切网后可能卡在 false），仅以真实心跳同步的 offline、自身探测的 down 与冷启动 doubt 为准
    const instant = ((offline || down) && has) || (doubt && has && !apart && BOOT_WAIT_MS === 0 && (!nav || await whole(url, await kept)));
    if (instant && has) {
      // 后台仍继续刷新缓存；如果这次不是冷启动而是明确离线/失败，提醒外壳查心跳
      try { e.waitUntil(net.catch(() => null)); } catch { /* 忽略 */ }
      if (!doubt) void hint();
      note(tagIs(await kept), true);
      return stale(url, await last());
    }
    const wait = apart ? PAGE_MAX_MS : doubt && has && !nav ? BOOT_WAIT_MS : /\/api\//.test(url.pathname) ? API_WAIT_MS : WAIT_MS;
    const late = new Promise(r => setTimeout(() => r(null), wait)), answer = net.catch(() => { failed = true; return null; }).finally(() => { settled = true; });
    // 一秒还没回音就去问电脑在不在：真连不上时，等完这一个，后面的不用再等
    // 外壳手上还没有左栏清单时（刚打开，带着 X-Catbox-First），问出来不在就马上给存着的：它只等 15 秒，干等满再问一遍就撞线了。
    // 手上有清单的照常等新的：网慢时给它旧的只会被丢掉，反而更晚看到
    const first = url.pathname === '/api/tree' && req.headers.has('x-catbox-first');
    const mute = has ? new Promise(r => setTimeout(() => { if (!settled) void reach().then(ok => { if (!ok && (first || apart)) r(null); }); }, DOUBT_MS)) : late;
    // 模板服务的页最多等到什么时候；接口没有上限，旧的会被当成现在的
    const end = has && !/\/api\//.test(url.pathname) ? new Promise(r => setTimeout(() => r(null), PAGE_MAX_MS)) : null, capped = p => (end ? Promise.race([p, end]) : p);
    let got = await Promise.race([answer, late, mute]);
    if (got) { note(tag, false); return got; }
    // 接口等了这么久、电脑又在：多半是这条连接已经断了（手机睡醒、换了网），等不来回音也等不来报错。原来的留着，另发一次，谁先回用谁的；没存过的也一样
    const again = () => { const at = Date.now(); return fetch(req).then(r => take(r, at)).catch(() => null); }, either = (x, y) => Promise.race([x, y]).then(r => r || Promise.all([x, y]).then(l => l.find(Boolean) || null));
    if (!(has && down && first) && (has ? /\/api\/|^\/svc\//.test(url.pathname) && (failed || !settled) : /\/api\//.test(url.pathname) && !settled) && await reach()) {
      got = await capped(failed ? again() : /\/api\//.test(url.pathname) ? either(answer, again()) : answer);
      if (got) return got;
      if (failed && /\/api\//.test(url.pathname)) return rawNet;   // 电脑在、这个接口就是没读到：照实说
    }
    if (has) { void hint(); note(tagIs(await kept), true); return stale(url, await last()); }
    // 打开页面（含右栏框里的）连不上又没存过：给一张说明页，不露浏览器自己的错误页
    return req.mode === 'navigate' ? rawNet.catch(() => notSaved(url)) : rawNet;
  })());
});
