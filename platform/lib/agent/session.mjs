// 一段 Agent 对话：底下是哪个 Agent 由驱动管，这里只管大家都一样的东西——对话条目、要你回答的、现在在干嘛、谁在看。
// 条目：{ k: 'me' | 'ai' | 'tools' | 'note' | 'ask', … }（和手机对话页、Claude 记录解析出来的一样）。「我」那条的 endAt：接这句话的那一轮什么时候完的，还没完、还排着的没有（turn-reply.mjs 用）。
// 状态五种：idle 空闲、run 在干、ask 等你、done 干完了、error 出错；驱动退出了是 gone。
// 不让它卡死：在干活时好几分钟没动静（电脑睡着的时间不算）就告诉页面（stuck），页面给停下、重开；停下等它应答，等不到就收掉，
// 下一句接着原来那段。Agent 报的错归成几种说清楚（plain.mjs），原话和它的退出、认不出的消息都记进日志（CatBox日志）。
import { SESSION_LOST, errorKind, explainError } from './plain.mjs';
import { agentEnv } from './proc.mjs';
import { descendants, etimeMs, processRows } from '../os.mjs';
import { createClaudeDriver } from './drivers/claude.mjs';
import { createCodexDriver } from './drivers/codex.mjs';
import { createAcpDriver } from './drivers/acp.mjs';
import { DEFAULT_LOCAL_MODEL, OLLAMA_URL } from './local.mjs';
import { ACP_AGENTS } from './acp-agents.mjs';
import { namesIn } from './upload-names.mjs';

// FILL：对话页起来时至少给这么多条历史；Agent 自己的记录读出来不够（截图多的会话记录很大，末尾一段装不下几条），从平台档案往前补
// 新开一段时附上的最近往来：总共多少字、每条最多多少字
const RECAP_CHARS = 6000, RECAP_ONE = 1200;
export const FILL = 50;
// 超过 KEEP + SPARE 才一次裁回 KEEP：裁一次要把整份推给所有设备
const KEEP = 600, SPARE = 60, START_MS = 60000, STILL_MS = 5 * 60000, WORK_MS = 30 * 60000, STOP_MS = 15000;
// 启动期要接的那段不存在、或绑死的旧目录已经不在了；发话期只认 SESSION_LOST，不把工具报错的 ENOENT 误判成会话丢失
const BOOT_LOST = new RegExp(`${SESSION_LOST.source}|no such file or directory|enoent|not a directory`, 'i');
// 停下时还没送到 Agent 的话：对话里留着，但以后不再替用户补送
const DROPPED = '已停下，刚才的话没有发给 Agent';
export const NAMES = { antigravity: 'Antigravity', claude: 'Claude', codex: 'Codex', goose: 'Goose (本地)', ...Object.fromEntries(ACP_AGENTS.map(a => [a.id, a.name])) };

// 每个底层 Agent 用哪个驱动、命令是什么。别家会说 ACP 的 Agent 加在 acp-agents.mjs 里
const asks = o => !!(o.askBeforeAct || o.tune?.askBeforeAct);
export const DRIVERS = {
  claude: (o, emit) => createClaudeDriver({ ...o, askBeforeAct: asks(o) }, emit),
  codex: (o, emit) => createCodexDriver({ ...o, askBeforeAct: !!(o.askBeforeAct || o.tune?.askBeforeAct) }, emit),
  antigravity: (o, emit) => createAcpDriver({ bin: 'agy', args: asks(o) ? ['acp'] : ['acp', '--dangerously-skip-permissions'], ...o, askBeforeAct: asks(o) }, emit),
  goose: (o, emit) => createAcpDriver({
    bin: 'goose',
    args: ['acp', '--with-builtin', 'developer'],
    ...o,
    askBeforeAct: asks(o),
    env: agentEnv(o.env || process.env, {
      GOOSE_PROVIDER: 'ollama',
      GOOSE_MODEL: o.model || DEFAULT_LOCAL_MODEL,
      OLLAMA_HOST: OLLAMA_URL,
      GOOSE_MODE: asks(o) ? 'approve' : 'auto',
    }),
  }, emit),
  ...Object.fromEntries(ACP_AGENTS.map(a => [a.id, (o, emit) => createAcpDriver({ bin: a.bin, args: asks(o) && a.auto ? a.acp.filter(x => x !== a.auto) : a.acp, tune: 'config', ...o, askBeforeAct: asks(o) }, emit)])),
};

// bgBusy()：这段在后台还等着什么（后台命令、Monitor、定好的回来时间……），平台要重起底下的 Agent 前先问，等着的不重起；holdMs：等着时隔多久再问一次；
// log：写日志（终端服务的输出进CatBox日志）；stillMs：在干活时多久没动静算卡住；stopMs：停下以后等它应答多久；
// onFarewell：自己收掉时留的话（为什么收），宿主下次开这一条时放在最后
// onLeft：收掉、Agent 自己退出时还排着没送的 [{ text, at, by }]，宿主重新打开这一条接着送
// refresh()：重起底下的 Agent 前重新问这段该带什么（系统说明、每步先问、上下文窗口），设置改过的照新的起
// 没给 bgBusy（单测、不在对话服务里）：不问后台，照原来当场收
const NO_BG = async () => false;
export function createSession({ id, agent, options = {}, drivers = DRIVERS, cachedItems = [], limit = null, onLimit = () => {}, onNative = () => {}, onHandoffDone = () => {}, beforeBoot = null, onChange = () => {}, onFarewell = () => {}, onLeft = () => {}, onItems = null, refresh = null, bgBusy = NO_BG, rows = processRows, holdMs = 30000, bgSettleMs = Math.min(holdMs, 15000), log = line => console.error(line), stillMs = STILL_MS, stopMs = STOP_MS, secret = false }) {
  const make = drivers[agent];
  if (!make) throw Object.assign(new Error(`${agent} 还不能用对话方式`), { code: 'NO_DRIVER' });
  const seed = Array.isArray(cachedItems) && cachedItems.length ? cachedItems : (Array.isArray(options.earlier) ? options.earlier : []);
  const initial = seed.slice(-KEEP).map(x => (x?.k === 'ask' && !x.done ? { ...x, done: true, skipped: true } : { ...x }));
  // 上回停下时还排着的：起好以后由 options.rest 重新排上，先不算排着
  const unqueue = x => (x?.queued ? (({ queued: _q, ...y }) => y)(x) : x);
  // 意外停了的（没来得及记下 rest）：照存着的记录认出还排着的几句
  if (options.crash && !options.rest?.length) options.rest = initial.filter(x => x?.k === 'me' && x.queued).map(x => ({ text: x.text, at: x.at, by: x.by || '' }));
  const items = initial.map(unqueue), listeners = new Set();
  let phase = options.prompt || options.rest?.length ? 'run' : 'idle', error = '', startedAt = Date.now(), outAt = Date.now(), doneAt = 0, driver = null;
  // waiting：这一轮在干时又发进来的话（不管是排在这边还是交给命令行自己排），这一轮结束就清；换 Agent 时带给新的那一段
  // queue、waiting 里一项是 { text, msg, alone }：msg 是对话里的哪一条（同样的话说两遍也分得清；重发的没有），alone 是要单独一轮的
  const queue = [], warmQueue = [], waiting = [], SETTLE_MS = 3000;
  const onQueue = msg => queue.some(q => q.msg === msg), texts = list => list.map(q => q.text);
  // 预热时就停下、上回没做完不再做的几条：起好以后显示换成档案那份，照着再标一遍
  const marked = [];
  let settleAt = 0;   // 这一轮答的时候又发来过话：命令行自己排着的，答完要隔一下才接着做
  // owed：说了、接它的那一轮还没完的话 { msg, cut }；cut：这一轮跑着时插进去的
  const owed = [];
  // 日志不跟着对话删：无痕对话的不写编号，话里带的编号和目录也抹掉
  const hush = text => (secret ? [options.cwd, id].filter(Boolean).reduce((t, x) => t.split(x).join('…'), text) : text);
  const say = text => log(`[对话 ${secret ? '无痕' : id} ${agent}] ${hush(String(text)).slice(0, 2000)}`);
  const plain = (raw, kind = '') => explainError(raw, { resetAt, agent: NAMES[agent] || agent, kind });
  // gen：第几个驱动（接不上时换一个）；fresh：接不上原来那段、新开了一段时说的话
  // swapping：正在底下重起驱动；laterTune：在干活或预热时换的模型强度，完事再重起；laterReload：配置更新待这一轮完了无感重载
  // switching：前端可见的「等待切换 / 正在切换」状态（同 Agent 换模型或跨 Agent 等待本轮/后台结束）
  let gen = 0, fresh = '', swapping = null, laterTune = false, tuneLabel = '', switching = null, laterReload = false, reloadReason = '', warming = false, ready = false, saveTimer = null, reportedNative = '', pendingSleep = false;
  // asleep：配置更新时这一段正闲着，底下的进程先收掉、不马上重起（免得一堆没人用的 Agent 同时起来、冷不丁弹系统权限框）；
  // 下次说话（或换模型强度后说话）再起，接着原来那段。sleepNative：收掉前记下的原会话编号
  let asleep = '', sleepNative = '', sleepTalked = false;
  // held：平台要重起底下的 Agent（换模型强度、配置更新），但这段在后台还等着东西：先不重起，隔 holdMs 再看，空了、后台也等完了再重起。
  // 重起 = 收掉 Agent 进程，它在后台起的命令、Monitor 会跟着被它自己收掉
  let held = null, holdTimer = null;
  // dry：旧模型额度用完、正等着换过去。这期间说的话排着，换好再送，不发给旧模型
  let dry = false;
  // talked：这一段在当前 Agent 底下真说过话（交接过来的别家记录不算），决定重起时要不要接着原来的编号
  // limitAt：这一段最近一次因为额度用完停下的时间（再说话就清掉），主服务据此按设置停着、等恢复接着做或换备用模型；
  // 宿主把它落盘（limit 带进来的是重启前记下的），变了用 onLimit 报出去
  let limitAt = Number(limit?.at) || 0;
  const tellLimit = () => { try { onLimit(limitAt ? { at: limitAt, resetAt: resetOf() } : null); } catch { /* 报不出去不影响对话 */ } };
  // 几点恢复：只认停下以后才到的时间（停下之前就过了的是上一回的，不算），过了也照报，主服务据此马上接着做
  const resetOf = () => (resetAt > limitAt ? resetAt : 0);
  // 额度用完怎么认：先看驱动照 Agent 给的记号标的 kind（rate_limit_event、错误代号），没标才退回去看原话
  const seeLimit = (raw, kind = '') => { if (!dry && (kind || errorKind(raw)) === 'limit') { limitAt = Date.now(); onChange(); tellLimit(); } };
  let talked = false, resetAt = Number(limit?.resetAt) || 0, retried = false, stopping = false, stopTimer = null, runAt = options.prompt ? Date.now() : 0, stopAt = 0, stuck = false, quiet = 0, lookAt = 0, checking = false, tickAt = Date.now(), ticker = null;
  // inFlight：本轮刚送给底层驱动、还没收到任何回复的原始用户文本；recoverTried：防发话期会话丢失死循环（每轮最多自动新开重发一次）
  let inFlight = '', recoverTried = 0;

  const persist = (now = false, as = phase) => {
    if (!onItems || warming) return;
    if (now) {
      clearTimeout(saveTimer); saveTimer = null;
      Promise.resolve(onItems(items.slice(), { native: driver?.id?.() || options.resume || '', phase: as, cut: cutState() })).catch(() => {});
      return;
    }
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; persist(true); }, 400);
    saveTimer.unref?.();
  };
  // 预热期说的话马上存：Agent 起不来、服务停了也还在
  const keepWarm = () => { Promise.resolve(onItems?.(items.slice(), { native: options.resume || '', phase: 'gone', warm: true, cut: cutState() })).catch(() => {}); };
  const broadcast = msg => { for (const fn of listeners) fn(msg); };
  const setSwitching = val => {
    const next = val ? { label: String(val.label || ''), state: val.state === 'switching' ? 'switching' : 'wait', reason: String(val.reason || ''), ...(val.external ? { external: true } : {}) } : null;
    if (JSON.stringify(switching) === JSON.stringify(next)) return;
    switching = next;
    broadcast({ op: 'switching', switching });
  };
  const put = (i, item) => { broadcast({ op: 'put', i, item }); persist(false); };
  // 这一段对话自己的钟：只往前走，「我」的每一句、每一轮开始的时刻都比前面的晚（重启前后靠它认是哪一句，取回话靠它分前后两轮），档案按时刻排也不会颠倒
  let last = Math.max(0, ...items.map(x => Number(x?.at) || 0).filter(t => t < Date.now() + 1000));
  const clock = (step = 0, at = Date.now()) => (last = Math.max(at, last + step));
  const push = item => {
    if (item.k === 'me' && !item.names) { const names = namesIn(item.text); if (names) item.names = names; }   // 贴的文件存盘时改过名：带上原名给人看
    item.at = clock(item.k === 'me' ? 1 : 0, Number(item.at) || Date.now());
    items.push(item);
    if (items.length > KEEP + SPARE) { items.splice(0, items.length - KEEP); broadcast(snapshot()); persist(false); return; }
    put(items.length - 1, item);
  };
  // 一轮完了：这一轮接到的话记上完的时间。还排着没送到的归下一轮；插进去的话后面一句回话都没有，说明这一轮没看到它，也归下一轮（all：停下或出错的，不再等）
  // 这一轮给右栏加了新的一页：对话里留一行，点了就过去（页面不自动切，免得打断正在看的）
  let hadPages = phase === 'run' ? options.pages?.() || null : null;
  function tellPages() {
    if (!hadPages) return;
    const had = hadPages; hadPages = null;
    for (const page of new Set(options.pages?.() || [])) if (!had.includes(page)) push({ k: 'note', text: `新页面：${page}`, page, at: Date.now() });
  }
  // broke：这一轮不是做完的（'stop' 停下、'error' 出错）：记在那句话上，等结果的（turn-reply.mjs）不把半截的话当结论
  // keep：另有去处的（重新打开后接着送），不算完
  function endTurn(all = false, broke = '', keep = []) {
    const at = clock(), lastAi = items.findLastIndex(x => x.k === 'ai');
    for (const x of owed.splice(0)) {
      const i = items.indexOf(x.msg);
      if (keep.includes(x.msg)) continue;
      if (onQueue(x.msg) || (x.cut && !all && i > lastAi)) { owed.push({ ...x, cut: false }); continue; }
      x.msg.endAt = at;
      if (broke) x.msg.broke = broke;
      if (i >= 0) put(i, x.msg);
    }
  }
  // 上回排着的那句在对话里是哪一条
  const findRest = x => { const text = String(x?.text || '').trim(); return items.findLast(y => y?.k === 'me' && y.text === text && !y.endAt && (!x.at || y.at === x.at)); };
  // 被打断的是哪几句：记下了的照记的，没记下的认最后一句
  const cutOpen = (list, open) => (open ? list.filter(x => x?.k === 'me' && !x.endAt && open.includes(x.at)) : list.filter(x => x?.k === 'me').slice(-1).filter(x => !x.endAt));
  // 连着断了两次、不再自己接着做的（options.lost）：写明没做完、没送到，等结果的不干等
  function giveUp() {
    const lost = options.lost;
    if (!lost) return;
    options.lost = null;
    const end = (msg, more) => { if (!items.includes(msg)) items.push(msg); Object.assign(msg, { broke: 'error', endAt: clock(), ...more }); delete msg.queued; marked.push(msg); };
    for (const msg of cutOpen(items, lost.open || [])) end(msg);
    for (const x of lost.rest || []) end(findRest(x) || { k: 'me', text: String(x.text || ''), at: x.at || Date.now(), ...(x.by ? { by: x.by } : {}) }, { unsent: true });
  }
  const pendingAsks = () => items.filter(x => x.k === 'ask' && !x.done);
  // 正在回的权限卡片点的是哪个钮（提问编号 → 选项编号）：收起时记成已允许 / 已拒绝
  const replied = new Map();
  function verdictOf(card, option) {
    if (card.kind === 'question' || !option) return '';
    const o = (card.options || []).find(x => x.id === option);
    const kind = String(o?.kind || option);
    return /^allow|^always/i.test(kind) ? 'allowed' : /^(reject|deny)/i.test(kind) ? 'denied' : '';
  }
  // gone 是终点：退出以后迟到的事件（被拒掉的请求、出错）不能把它改回活的
  const setPhase = (p, err = '') => {
    if (phase === 'gone') return;
    if (p === 'gone') { clearInterval(ticker); clearTimeout(stopTimer); }
    if (p !== 'run') { quiet = lookAt = 0; if (stuck) setStuck(false); }
    if (p === 'done' && waiting.length) settleAt = Date.now() + SETTLE_MS;
    if (p !== 'run' && p !== 'ask') waiting.length = 0;
    const next = pendingAsks().length && p !== 'gone' ? 'ask' : p;
    if (next === phase && err === error) return;
    const busy = x => x === 'run' || x === 'ask';
    if (busy(next) && !busy(phase)) { runAt = Date.now(); hadPages = options.pages?.() || null; }
    else if (!busy(next)) { runAt = 0; stopping = false; }
    phase = next; error = err;
    broadcast({ op: 'phase', phase, error, runAt, stopping, now: Date.now() });
    onChange();
  };

  const setStuck = v => { stuck = v; broadcast({ op: 'stuck', stuck: v }); if (v) say(`${Math.round(quiet / 60000)} 分钟没动静`); };
  // 在干活时数没动静的时间（quiet）；两次之间隔得太久是电脑睡着了，那一段不算。lookAt：查过进程、还在跑的，数到这么久再看
  const tick = Math.max(20, Math.min(15000, stillMs / 4));
  function watch() {
    const now = Date.now(), dt = now - tickAt;
    tickAt = now;
    if (phase !== 'run' || stuck || dt > tick * 3) return;
    quiet += dt;
    // 手头还没出结果的几步 [{ at, ms }]。本来就要跑很久的（长命令、子 Agent）：它的期限 ms 加一分钟之内不算没动静
    const steps = driver?.steps?.() || [], limit = driver?.sparse ? stillMs * 2 : stillMs, pid = driver?.pid?.() || 0;
    if (steps.some(x => x.ms && now < x.at + x.ms + 60000)) return;
    if (quiet < Math.max(limit, lookAt) || checking) return;
    if (!steps.length || !pid || quiet > WORK_MS) { setStuck(true); return; }
    checking = true;
    void working(pid, Math.min(...steps.map(x => x.at))).then(yes => {
      checking = false;
      if (phase !== 'run' || stuck || quiet < limit) return;
      if (yes) lookAt = quiet + 60000; else setStuck(true);   // 还在跑：过一分钟再看
    });
  }
  // 没动静不等于卡住：手头这一步起的命令还在跑，就是在等它，最多认半小时。这一步之前就起了的（MCP 服务、放到后台的）不算；进程表没拿到当不知道，照没动静算
  async function working(pid, from) {
    const table = await rows().catch(() => []), by = new Map(table.map(r => [r.pid, r])), most = Date.now() - from + 1000;
    return descendants(table, pid).some(k => { const ms = etimeMs(by.get(k).etime); return ms >= 0 && ms <= most; });
  }
  // 收掉这一段（停不下来、你点了重开）：留话给下次开的那一段，页面重新接上原来那段
  function hard(why) {
    say(why);
    const left = queue.filter(q => q.msg), rest = [...(warming ? options.rest || [] : []), ...left.map(restOf)];
    queue.length = 0;
    endTurn(true, 'stop', left.map(q => q.msg));
    onFarewell(why);
    close();
    if (rest.length) onLeft(rest);
  }
  function close({ persist: wantPersist = true } = {}) {
    // 收掉就不会再变了：按已经停下存，最后一条（说到一半的回复、刚发还没回的话）也进档案
    if (wantPersist && ready && items.length) persist(true, 'gone');
    clearTimeout(saveTimer); saveTimer = null;
    clearTimeout(holdTimer); holdTimer = null; held = null;
    if (phase !== 'gone') { clearInterval(ticker); clearTimeout(stopTimer); warming = false; phase = 'gone'; broadcast({ op: 'phase', phase, error: '', closed: true }); onChange(); }
    if (!asleep) driver?.close();
    listeners.clear();
  }

  // 要接的那段新开以后一句都没说过：接不上就安静地再开一段，记录都在这边，没丢什么
  const lostWasBlank = () => !!options.resume && options.blank?.get() === options.resume;
  function emit(ev) {
    outAt = Date.now();
    quiet = lookAt = 0;
    if (stuck) setStuck(false);
    if (ev.t === 'log') { say(ev.text); return; }
    // 已主动收掉（phase === 'gone'）后，底层进程迟到的 exit / 报错只记日志，绝不再往对话条目或缓存里塞「退出码 143」
    if (phase === 'gone') return;
    if (ev.t === 'alive') return;
    // 驱动答应当场换、Agent 却不认：照不能当场换的办，重起接着
    if (ev.t === 'retune-lost') {
      if (phase === 'run' || phase === 'ask' || warming || swapping) { laterTune = true; setSwitching({ label: tuneLabel || options.model || '新模型', state: 'wait', reason: 'run' }); } else void swapWhenFree('', tuneLabel);
      return;
    }
    if (ev.t === 'limit') { resetAt = ev.resetAt; if (limitAt) tellLimit(); return; }
    if (ev.t === 'retry') { say(`在重试：${ev.text}`); if (!retried) { retried = true; push({ k: 'note', text: '出错了，正在重试…', at: Date.now() }); } return; }
    if (ev.t === 'err') { seeLimit(ev.text, ev.kind); say(`出错：${ev.text}`); push({ k: 'note', text: plain(ev.text, ev.kind), at: Date.now() }); return; }
    if (ev.t === 'id') { reportedNative = ev.id || ''; if (ev.id && ev.id !== options.resume && !talked) options.blank?.set(ev.id); onNative(ev.id); return; }
    // 驱动自己接不上原来那段、新开了（Codex、ACP）
    if (ev.t === 'fresh') { say(`接不上原来那段，新开了：${ev.text || ''}`); fresh = lostWasBlank() ? '' : '原来那段对话接不上，新开了一段'; return; }
    if (ev.t === 'ai') {
      inFlight = ''; recoverTried = 0;
      const lastOne = items.at(-1);
      if (ev.append && lastOne?.k === 'ai' && lastOne.key === ev.key) { lastOne.text += ev.text; put(items.length - 1, lastOne); return; }
      push({ k: 'ai', text: ev.text, key: ev.key, at: Date.now() });
      return;
    }
    if (ev.t === 'me') { push({ k: 'me', text: ev.text, at: Date.now() }); return; }
    if (ev.t === 'tool') {
      inFlight = ''; recoverTried = 0;
      const now = Date.now();
      const lastOne = items.at(-1);
      if (lastOne?.k === 'tools') {
        const prevAts = Array.isArray(lastOne.ats) && lastOne.ats.length === lastOne.list.length
          ? lastOne.ats
          : lastOne.list.map((_, i) => (i === lastOne.list.length - 1 ? Number(lastOne.at) || 0 : 0));
        lastOne.list = [...lastOne.list, ev.label].slice(-30);
        lastOne.ats = [...prevAts, now].slice(-30);
        lastOne.n++;
        lastOne.at = now;
        put(items.length - 1, lastOne);
      } else push({ k: 'tools', list: [ev.label], ats: [now], n: 1, at: now });
      return;
    }
    if (ev.t === 'note') { push({ k: 'note', text: ev.text, at: Date.now() }); return; }
    if (ev.t === 'ask') { push({ k: 'ask', ...ev.ask, done: false, at: Date.now() }); setPhase('ask'); onChange(); return; }
    if (ev.t === 'asked') {
      const i = items.findIndex(x => x.k === 'ask' && x.id === ev.id && !x.done);
      if (i >= 0) { const verdict = !ev.skipped && verdictOf(items[i], replied.get(ev.id)); items[i] = { ...items[i], done: true, ...(ev.skipped && { skipped: true }), ...(verdict && { verdict }) }; put(i, items[i]); }
      replied.delete(ev.id);
      setPhase(phase === 'ask' ? 'run' : phase);
      return;
    }
    if (ev.t === 'turn') {
      let { phase: p, error: err = '' } = ev;
      const broke = stopping ? 'stop' : p === 'error' ? 'error' : '';
      // 发话期会话/轨迹失效（如 ACP 的 session/load 乐观返回成功，到 session/prompt 才报 trajectory not found）：
      // 自动清掉失效会话编号、新开一段并附上本地对话摘要重发刚才那句，不把原始错误露给用户
      if (p === 'error' && !stopping && SESSION_LOST.test(err) && recoverTried < 1) {
        recoverTried++;
        say(`会话已失效，自动新开一段继续：${err}`);
        options.resume = ''; options.sessionId = ''; options.last = false;
        if (handoffSent) { options.handoff = handoffSent; handoffSent = ''; }
        onNative('');
        if (inFlight) { queue.unshift({ text: inFlight, msg: null, alone: false }); inFlight = ''; }
        push({ k: 'note', text: '原来那段对话已失效，已自动新开一段继续', at: Date.now() });
        setPhase('run');
        void swap('会话已失效', '', { fresh: true });
        return;
      }
      if (p !== 'run') {
        if (p === 'done') { inFlight = ''; handoffSent = ''; recoverTried = 0; }
        else { inFlight = ''; handoffSent = ''; }
        doneAt = Date.now(); retried = false;
        // 这一轮完了，还挂着的提问没人等了，收起来（不然一直停在等你）
        for (const [i, x] of items.entries()) if (x.k === 'ask' && !x.done) { items[i] = { ...x, done: true, skipped: true }; put(i, items[i]); }
        // 你点的停下：不算出错
        if (stopping) { stopping = false; clearTimeout(stopTimer); if (p === 'error') say(`停下时它说：${err}`); p = 'done'; err = ''; push({ k: 'note', text: '已停下', at: Date.now() }); }
      }
      if (p === 'error') { seeLimit(err, ev.kind); say(`这一轮出错：${err}`); err = plain(err, ev.kind); if (!(items.at(-1)?.k === 'note' && items.at(-1).text === err)) push({ k: 'note', text: err, at: Date.now() }); }
      if (p !== 'run') { endTurn(!!broke, broke); tellPages(); }
      setPhase(p, err);
      if (p !== 'run') persist(true);
      if (p !== 'run' && laterTune) { const lbl = tuneLabel; laterTune = false; laterReload = false; reloadReason = ''; void swapWhenFree('', lbl); }
      else if (p !== 'run' && laterReload) { const r = reloadReason; laterReload = false; reloadReason = ''; void swapWhenFree(r); }
      else if (p !== 'run' && held) void swapWhenFree(held.why, held.label);
      else if (p !== 'run') {
        if (switching && !switching.external && switching.state === 'wait' && switching.reason === 'run') { tuneLabel = ''; setSwitching(null); }
        if (queue.length) flush();
      }
      return;
    }
    if (ev.t === 'exit') { seeLimit(ev.error); const err = ev.error ? plain(ev.error) : ''; if (err) push({ k: 'note', text: err, at: Date.now() });
      // 手头这件没做完；它还没看到的几句留给重新打开以后接着送
      const left = pendingItems().filter(q => q.msg);
      endTurn(true, stopping ? 'stop' : 'error', left.map(q => q.msg));
      setPhase('gone', err);
      persist(true);
      if (left.length && !warming) onLeft(left.map(restOf));   // 还在打开的算没起成，由宿主按 unstarted 留着
    }
  }
  // 说了还没轮到的：排在这边的（queue）和交给命令行自己排的（waiting）合起来，两边可以互不包含；按说的先后排，重发的（没有 msg）最前
  const pendingItems = () => [...queue, ...waiting.filter(w => !queue.some(q => q === w || (w.msg && q.msg === w.msg)))].sort((a, b) => (a.msg?.at || 0) - (b.msg?.at || 0));
  const restOf = q => ({ text: q.text, at: q.msg?.at || 0, by: q.msg?.by || '' });
  const busyNow = () => phase === 'run' || phase === 'ask';
  // 手头这件是不是正在做、起来先说哪句、手头这件是哪几句（open）、排着没送的（rest）
  function cutState() {
    const left = pendingItems(), open = owed.filter(x => !left.some(q => q.msg === x.msg)).map(x => x.msg.at);
    const early = warming ? options.rest || [] : [];
    return { doing: !warming && !swapping && !asleep && busyNow(), go: warming ? String(options.prompt || '') : '', open: warming ? options.open || [] : open, rest: [...early, ...left.map(restOf)] };
  }
  // 换还要等，排着的话不跟着等；旧模型没额度的除外
  const letGo = () => { if (queue.length && !dry && !busyNow()) flush(); };
  // 不能插话的（ACP）：在干活时说的话先排着，这一轮完了一起送
  // 平台代发的（跨对话派活、执行待办、定时）一条一轮：并在一起、插进别的轮次，回话会认错是答谁的，几批活也会漏做
  const flush = () => {
    let n = queue.length ? 1 : 0;
    if (n && !queue[0].alone) while (n < queue.length && !queue[n].alone) n++;
    const part = queue.splice(0, n);
    if (!part.length) return;
    // 真正送给它的时刻：之前屏上那几句是答别人的
    for (const { msg } of part) if (msg?.queued) { delete msg.queued; msg.startAt = clock(1); const i = items.indexOf(msg); if (i >= 0) put(i, msg); }
    toAgent(texts(part).join('\n\n'));
  };
  // 起来后第一次往 Agent 发话：前面附上按本地对话记录要补的（见 leadFrom），只附一次
  let lead = '', aside = '', handoffSent = '', lastLocFp = String(options.locationFingerprint || '');
  // aside：设置改了要当场让它知道的一句（换语言），随下一句话带给它
  const toAgent = text => {
    if (options.blank?.get()) options.blank.set('');
    inFlight = text;
    const hadHandoff = !!options.handoff && lead.includes(options.handoff);
    if (hadHandoff) { handoffSent = options.handoff; options.handoff = ''; }
    const pre = [aside && `【平台补充】\n${aside}`, lead].filter(Boolean).join('\n\n');
    lead = ''; aside = '';
    driver.send(pre ? `${pre}\n\n【用户这次说的】\n${text}` : text);
    if (hadHandoff) onHandoffDone();
  };
  // 本地对话记录里最后一次回复之后、还没人回的话：换过 Agent、上一家退出或被打断时，这家 Agent 多半没收到，原话补上；换过 Agent 的再写明交接稿在哪。
  // 它自己的记录（own）里已经有的不补：被打断的那一轮它收到过，再补一遍它会把那件事（比如一条重启命令）从头再做
  function leadFrom(history, own = [], { skipTexts = [], forceRecap = false } = {}) {
    const lastAi = history.findLastIndex(x => x?.k === 'ai' && String(x.text || '').trim());
    const heard = own.filter(x => x?.k === 'me').map(x => String(x.text || ''));
    const skip = new Set(skipTexts.map(t => String(t || '').trim()).filter(Boolean));
    const dropped = new Set();
    history.forEach((x, i) => { if (x?.k === 'note' && x.text === DROPPED) while (history[--i]?.k === 'me') dropped.add(history[i]); });
    const missed = history.slice(lastAi + 1).filter(x => x?.k === 'me' && x.broke !== 'stop' && !x.unsent && !dropped.has(x) && String(x.text || '').trim()).map(x => String(x.text).trim()).filter(t => !skip.has(t) && !heard.some(h => h.includes(t)) && !String(options.prompt || '').includes(t));
    const parts = [];
    if (options.handoff) parts.push(options.handoff);
    // 新开的一段（原来那段接不上、没记下编号）又没有交接稿，或发话期会话失效被迫从零新开：把本地记录最近的往来附上，不然它会当成一段新对话
    if ((!own.length && !options.handoff) || forceRecap) { const r = recapOf(history.slice(0, lastAi + 1)); if (r) parts.push(r); }
    if (missed.length) parts.push(`按本地对话记录，上次回复之后用户还说了这几句，还没人回（可能没送到你这里），一并处理：\n${missed.map((t, i) => `${i + 1}. ${t}`).join('\n')}`);
    return parts.length ? `【平台补充】\n${parts.join('\n\n')}` : '';
  }
  // 最近的往来（用户和 Agent 说的话，不带工具步骤）：从后往前取，总长不超过 RECAP_CHARS，每条过长的截断
  function recapOf(list) {
    const lines = [];
    let size = 0;
    for (const x of [...list].reverse()) {
      if (x?.k !== 'me' && x?.k !== 'ai') continue;
      let t = String(x.text || '').trim();
      if (!t) continue;
      if (t.length > RECAP_ONE) t = `${t.slice(0, RECAP_ONE)}…`;
      const line = `${x.k === 'me' ? '用户' : '你'}：${t}`;
      if (size + line.length > RECAP_CHARS) break;
      lines.unshift(line); size += line.length;
    }
    if (!lines.length) return '';
    return `这是这段对话新开的一段，你不记得前面的事。按本地对话记录，最近的往来是（更早的在这段对话目录的 .catbox/history/ 里）：\n${lines.join('\n\n')}`;
  }

  // 起一个驱动（一分钟没起来就算起不来）；换掉的那个驱动迟到的事件不再算数（日志照记）
  async function boot(opts) {
    // 起的时候它退出了不算没了（起不来由 start 报，接不上时还要换一个）
    const g = ++gen;
    let up = false;
    // 还没起好时它报的一轮出错（如 --resume 接不上时 Claude 先吐一条 error_during_execution 再退出）：只记日志，
    // 接不上由下面降级新开，起不来由 start 报，都不往对话里塞原始错误
    driver = make(opts, ev => {
      if (ev.t === 'log') return emit(ev);
      if (g !== gen) return;
      if (!up && ev.t === 'turn') { if (ev.phase === 'error') say(`起的时候它说：${ev.error || ''}`); return; }
      if (up || ev.t !== 'exit') emit(ev);
    });
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('Agent 一分钟没起来')), START_MS); });
    try { await Promise.race([driver.start(), late]); up = true; } finally { clearTimeout(timer); }
  }
  // 换模型强度或 MCP/技能热插拔时：在底下无感重起驱动、接着同一段，页面不动；
  // 换的时候说的话先排着，起好了一起送
  // 接不上、新开了一段，而新的这段还没有编号（Claude 说第一句话才给）：让宿主把记着的旧编号划掉，下次别再去接
  function forgetLost() { if (!driver?.id?.()) onNative(''); }
  // 平台要重起时走这里：正在干活、预热、重起中的等这一轮完了再看；后台还等着的先挂起，隔 holdMs 再看；
  // 后台任务刚结束时留一个 bgSettleMs 观察期，避免抢在 Agent 收到后台完成通知、自主唤醒继续干活之前把进程杀掉
  async function swapWhenFree(why = '', label = '') {
    const prevHeld = held;
    held = {
      why,
      label: label || prevHeld?.label || '',
      noted: !!prevHeld?.noted,
      wasBgBusy: !!prevHeld?.wasBgBusy,
      bgClearAt: prevHeld?.bgClearAt || 0,
      bgClearOutAt: prevHeld?.bgClearOutAt || 0,
    };
    clearTimeout(holdTimer); holdTimer = null;
    if (phase === 'gone') { held = null; return; }
    if (warming || swapping || phase === 'run' || phase === 'ask') { held.bgClearAt = 0; return; }
    // 睡着的：Agent 进程已经收了，重起不会断掉什么
    if (!asleep && await bgBusy().catch(() => true)) {
      if (phase === 'gone' || !held) return;
      held.wasBgBusy = true;
      held.bgClearAt = 0;
      if (!why) {
        const lbl = held.label || tuneLabel || options.model || '新模型';
        setSwitching({ label: lbl, state: 'wait', reason: 'bg' });
        if (!held.noted) { held.noted = true; push({ k: 'note', text: `后台还有任务在跑，等任务结束后换成 ${lbl}`, at: Date.now() }); }
      }
      holdTimer = setTimeout(() => { if (held) void swapWhenFree(held.why, held.label); }, holdMs);
      holdTimer.unref?.();
      letGo();
      return;
    }
    if (!held || phase === 'gone' || warming || swapping || phase === 'run' || phase === 'ask') return;
    if (!asleep && held.wasBgBusy && bgSettleMs > 0) {
      const now = Date.now();
      if (!held.bgClearAt || held.bgClearOutAt !== outAt) {
        held.bgClearAt = now;
        held.bgClearOutAt = outAt;
        holdTimer = setTimeout(() => { if (held) void swapWhenFree(held.why, held.label); }, bgSettleMs);
        holdTimer.unref?.();
        letGo();
        return;
      }
      const left = bgSettleMs - (now - held.bgClearAt);
      if (left > 0) {
        holdTimer = setTimeout(() => { if (held) void swapWhenFree(held.why, held.label); }, left);
        holdTimer.unref?.();
        letGo();
        return;
      }
    }
    const w = held.why, lbl = held.label; held = null;
    return swap(w, lbl);
  }
  // 闲着时的配置更新：底下的进程先收掉，下次说话再起
  function sleep(why) {
    sleepNative = driver?.id?.() || ''; sleepTalked = talked;
    asleep = why;
    say(`${why}，先收掉，下次说话再起`);
    // 换一代：收掉的驱动迟到的退出事件不算这一段没了
    gen++;
    driver?.close();
  }
  function swap(why = '', label = '', { fresh: forceFresh = false } = {}) {
    const native = forceFresh ? '' : ((asleep ? sleepNative : driver?.id?.()) || '');
    // 睡着的那个驱动已经收掉了，不用再关；收掉之前没真说过话的，醒来也不去接预分配的编号（叫醒它的那句不算）
    const old = asleep ? null : driver, said = asleep ? sleepTalked : talked;
    asleep = ''; sleepNative = '';
    const whyLabel = why || '换模型强度';
    if (!why) setSwitching({ label: label || tuneLabel || options.model || '新模型', state: 'switching' });
    const hasTurns = !forceFresh && !!(options.resume || said);
    let nextOpts;
    const go = async () => {
      // 问设置的这会儿这一段可能已经关了
      if (phase === 'gone') return null;
      if (beforeBoot) await Promise.resolve(beforeBoot()).catch(() => {});
      if (phase === 'gone') return null;
      nextOpts = forceFresh
        ? { ...options, resume: '', sessionId: '', last: false, prompt: '' }
        : (native && hasTurns ? { ...options, resume: native, sessionId: '', last: false, prompt: '' } : { ...options, prompt: '' });
      say(`${whyLabel}，重起${forceFresh ? '新开一段' : `接着 ${native || '原来那段'}`}`);
      return boot(nextOpts);
    };
    // 换一代：正在收掉的旧驱动迟到的退出事件不算这一段没了
    gen++;
    swapping = (refresh ? renew().then(go) : Promise.resolve(go()))
      .catch(e => {
        if (!nextOpts.resume || !BOOT_LOST.test(String(e?.message || e)) || phase === 'gone') throw e;
        say(`${whyLabel}接不上 ${nextOpts.resume}：${e.message}；新开一段`);
        driver?.close();
        return boot({ ...options, resume: '', sessionId: '', last: false, prompt: '' }).then(forgetLost);
      })
      .then(async () => {
        if (phase === 'gone') { swapping = null; driver?.close(); return; }
        const nat = driver?.id?.() || '';
        if (nat && nat !== reportedNative) { reportedNative = nat; onNative(nat); }
        // 重起后落到了新的一段（接不上新开、或它自己换了编号）：它的记录是空的，下一句前附上最近的往来
        const own = await driver.history().catch(() => []);
        if (phase === 'gone') { swapping = null; driver?.close(); return; }
        if (!own.length && (items.some(x => x?.k === 'ai') || options.handoff)) lead = leadFrom(items.slice(), own, { skipTexts: texts(queue), forceRecap: forceFresh });
        swapping = null;
        // 重起的时候又换了一次或配置又改了：再重起一次
        if (laterTune) { const lbl = tuneLabel; laterTune = false; laterReload = false; reloadReason = ''; return swap('', lbl); }
        if (laterReload) { const r = reloadReason; laterReload = false; reloadReason = ''; return swap(r); }
        dry = false;
        if (!switching?.external) { tuneLabel = ''; setSwitching(null); }
        if (queue.length) flush();
        else if (forceFresh && phase === 'run') setPhase('idle');
      }, e => { swapping = null; if (!switching?.external) { tuneLabel = ''; setSwitching(null); } say(`${whyLabel}后起不来：${e.message || e}`); driver?.close();
        if (phase === 'gone') return;
        // 刚说的、排着的留到下回打开再送；不自己马上重开，免得反复起不来
        const left = pendingItems().filter(q => q.msg);
        endTurn(true, 'error', left.map(q => q.msg));
        setPhase('gone', plain(e.message || e));
        persist(true);
        if (left.length) onLeft(left.map(restOf), { later: true });
      });
    old?.close();
    return swapping;
  }

  // 设置改过的换上新的；问不到（主服务正在重启）照原来的起。模型强度归这一段自己管，不动
  async function renew() {
    const got = await refresh().catch(() => null);
    if (!got) return;
    options.notes = got.notes || '';
    if (typeof got.locationFingerprint === 'string') lastLocFp = got.locationFingerprint;
    for (const k of ['askBeforeAct', 'window', 'context']) options[k] = got.tune?.[k];
    if (options.tune) options.tune = { ...options.tune, askBeforeAct: !!got.tune?.askBeforeAct };
  }

  const snapshot = () => ({ op: 'reset', items: items.slice(), phase, error, agent, stuck, warming, hasResume: !!options.resume, runAt, stopping, switching, now: Date.now() });

  return {
    id, agent, cwd: options.cwd || '',
    cachedCount: initial.length,
    watchers: () => listeners.size,
    get warming() { return warming; },
    get phase() { return phase; },
    get startedAt() { return startedAt; },
    get outAt() { return outAt; },
    get doneAt() { return doneAt; },
    get runAt() { return runAt; },
    native: () => (asleep ? sleepNative : driver?.id?.()) || '',
    // 这一轮在干时又发进来、还没轮到的几句：换 Agent 时带给新的那一段
    // （预热、重起、等换模型时说的第一句只在 queue 里，那时它比 waiting 全；预热时要自动发的那句也算）
    queued: () => [...(warming && options.prompt ? [String(options.prompt).trim()] : []), ...(warming ? (options.rest || []).map(x => x.text) : []), ...texts(pendingItems())],
    cutState,
    // 没起成时：等着起好再送的，留给下回打开
    unstarted: () => ({ go: options.again ? String(options.prompt || '') : '', open: options.open || null, rest: [...(options.rest || []), ...pendingItems().filter(q => q.msg).map(restOf)] }),
    get asleep() { return !!asleep; },
    settling: () => Date.now() < settleAt,
    limit: () => (limitAt ? { at: limitAt, resetAt: resetOf() } : null),
    async start({ lazy = false } = {}) {
      if (lazy) {
        const arch = options.earlier || [];
        const base = (options.keepHistory && initial.length)
          ? initial
          : arch.slice(-(options.keepHistory ? KEEP : FILL)).map(x => (x?.k === 'ask' && !x.done ? { ...x, done: true, skipped: true } : x));
        const notes = [options.greet].filter(Boolean).map(text => ({ k: 'note', text, at: Date.now() }));
        const next = [...base.slice(-KEEP).map(unqueue), ...notes].slice(-KEEP);
        items.splice(0, items.length, ...next);
        giveUp();
        asleep = options.handoff ? '换 Agent' : '待命';
        sleepNative = options.resume || '';
        sleepTalked = false;
        warming = false;
        ready = true;
        startedAt = Date.now();
        tickAt = Date.now();
        ticker = setInterval(watch, tick);
        ticker.unref?.();
        setPhase('idle');
        broadcast(snapshot());
        persist(true);
        return;
      }
      warming = true;
      try {
        try { await boot({ ...options }); } catch (e) {
          // 要接的那段找不到了或旧目录已不在：新开一段，告诉你，新编号由宿主记下
          if (!options.resume || !BOOT_LOST.test(String(e.message || e)) || phase === 'gone') throw e;
          say(`接不上 ${options.resume}：${e.message}；新开一段`);
          driver.close();
          fresh = lostWasBlank() ? '' : '原来那段对话找不到了，新开了一段';
          options.resume = '';
          await boot({ ...options, resume: '', sessionId: '', last: false });
          forgetLost();
        }
      } catch (e) { warming = false; say(`起不来：${e.message || e}`); driver?.close(); setPhase('gone', plain(e.message || e)); throw e; }
      const old = (await driver.history().catch(() => [])).map(x => (x?.k === 'me' ? { ...x, text: String(x.text || '').replace(/^【平台补充】[\s\S]*?\n【用户这次说的】\n/, '') } : x));
      // 起的时候被关掉了：不再往下走
      if (phase === 'gone') { warming = false; throw new Error('对话已经关了'); }
      // 原来那段一句都没说过（开过、没发过话，Codex 这种没发话不落盘的重启后就接不上）：新开就是了，不提「接不上」吓人
      const said = [...(options.earlier || []), ...old].some(x => x?.k === 'me' || x?.k === 'ai');
      // 没有「新开了还没说过话」记号的（以前的版本没记）：照档案认
      if (fresh && said && await Promise.resolve(options.unsaid?.()).catch(() => false)) fresh = '';
      if (phase === 'gone') { warming = false; throw new Error('对话已经关了'); }
      const notes = [said ? fresh : '', options.greet].filter(Boolean).map(text => ({ k: 'note', text, at: Date.now() }));
      // 显示和接着记的历史以本地对话记录（平台档案 options.earlier）为准：哪家 Agent 都一样，换过 Agent 也全。
      // Agent 自己的记录（old）只补本地记录最后一条之后、带时间、内容又没有的（在 CatBox 外头接着聊过，比如 Claude 应用）；
      // 没时间的重放（ACP、Codex）不掺进来——它常常重复、顺序也对不上，掺进来会按现在的时间再记一遍（昨晚的话显示成今早）
      const arch = options.earlier || [];
      let base;
      if (options.keepHistory && initial.length) base = initial;
      else if (arch.length) {
        // 末尾的说明行（平台在对话关着时写的留痕）不算「最后一条」：不然在它之前、CatBox 外头聊的就补不进来；只有说明行的，Agent 自己的记录全收
        const at = x => Number(x.at) || 0, end = arch.findLastIndex(x => x?.k !== 'note') + 1, last = Math.max(0, ...arch.slice(0, end).map(at));
        const sig = x => `${x.k}|${String(x.text || '').trim()}`, seen = new Set(arch.slice(-40).map(sig));
        // 档案里没答完的提问：新起的进程里没有能回答它的那一头，当答过了，不然一直停在「问你问题」
        // 按停停下的，档案里已经写了「已停下」：Agent 自己记的那次打断是同一回事，不再补一行（CatBox 外头后来打断的时间更晚，照补）
        const halts = arch.filter(x => x?.k === 'note' && x.text === '已停下').map(at), halted = x => x?.k === 'note' && x.text === '已打断' && halts.some(t => at(x) <= t + 5000);
        const more = (end ? old.filter(x => at(x) > last && !seen.has(sig(x))) : old).filter(x => !halted(x)), tail = [...more, ...arch.slice(end)].sort((a, b) => at(a) - at(b));
        base = [...arch.slice(0, end), ...tail].slice(-(options.keepHistory ? KEEP : FILL) - more.length).map(x => (x?.k === 'ask' && !x.done && !more.includes(x) ? { ...x, done: true, skipped: true } : x));
      } else base = old;
      giveUp();
      if (marked.length) {
        const same = (x, y) => x?.k === 'me' && y.at === x.at && y.text === x.text;
        base = base.map(x => { const m = marked.find(y => same(x, y)); return m ? { ...x, endAt: m.endAt, broke: m.broke, ...(m.unsent ? { unsent: true } : {}) } : x; });
        // 一直排着的还没进档案：补在后面，不能悄悄没了
        base = [...base, ...marked.filter(m => !warmQueue.includes(m) && !base.some(x => same(x, m)))];
      }
      const rest = options.rest || [], was = options.open;
      options.rest = []; options.open = null;
      lead = leadFrom(base, old, { skipTexts: rest.map(x => x.text) });
      const next = [...base.slice(-KEEP).map(unqueue), ...notes, ...warmQueue].slice(-KEEP);
      const same = items.length === next.length && items.every((x, i) => x.k === next[i].k && x.text === next[i].text && x.n === next[i].n);
      warming = false;
      ready = true;
      warmQueue.length = 0;
      startedAt = Date.now();
      tickAt = Date.now();
      ticker = setInterval(watch, tick);
      ticker.unref?.();
      if (!same) {
        items.splice(0, items.length, ...next);
        broadcast(snapshot());
      } else {
        broadcast({ op: 'warm', warming: false });
      }
      if ((!queue.length && !rest.length) || dry) setPhase('idle');
      if (laterTune) {
        const lbl = tuneLabel;
        laterTune = false; laterReload = false; reloadReason = '';
        if (driver?.retune?.({ model: options.model, effort: options.effort })) { dry = false; tuneLabel = ''; setSwitching(null); }
        else void swapWhenFree('', lbl);
      } else if (laterReload) {
        const r = reloadReason; laterReload = false; reloadReason = '';
        void swapWhenFree(r);
      }
      const initPrompt = options.prompt;
      options.prompt = '';
      if (initPrompt) {
        const text = String(initPrompt).trim();
        if (text) {
          talked = true;
          // 被打断的那几句还没答完：接着做的这一轮完了才算完（没记下是哪几句的，认最后一句）
          if (options.again) aside = [aside, '上一轮正在跑的命令在重启时被停掉了，可能只做了一半：先看它做到哪了，已经做过的（发出去的、写进去的、装上的）别再做一遍。'].filter(Boolean).join('\n');
          if (options.again) for (const msg of cutOpen(items, was)) owed.push({ msg, cut: false });
          const msg = { k: 'me', text, at: Date.now(), ...(options.again ? { by: 'platform' } : {}) };
          push(msg); owed.push({ msg, cut: false });
          queue.unshift({ text, msg, alone: false });
        }
      }
      // 停之前排着没送的：用户说的跟着第一轮一起，平台代发的照旧一条一轮
      if (rest.length) {
        talked = true;
        const back = [];
        for (const x of rest) {
          const text = String(x?.text || '').trim();
          if (!text) continue;
          let msg = findRest(x);
          if (!msg) { msg = { k: 'me', text, at: Date.now(), ...(x.by ? { by: x.by } : {}) }; push(msg); }
          const alone = x.by === 'platform' && !text.startsWith('【跨对话回复 ');
          if (x.by === 'platform') { msg.queued = true; put(items.indexOf(msg), msg); }
          owed.push({ msg, cut: false });
          back.push({ text, msg, alone });
        }
        queue.splice(initPrompt ? 1 : 0, 0, ...back.filter(x => !x.alone), ...back.filter(x => x.alone));
      }
      if (queue.length && !swapping && !dry) flush();
      persist(true);   // 要接着做的都排回去了再存：先存的话，这当口又断了就不知道还有哪些
    },
    // by：'platform' 是平台代发的（执行待办、报错、跨对话），不是用户打的
    // mid：离线补交的操作编号，同一条再交一遍不说第二次
    // location：{ enabled, fingerprint, summary }：开启位置共享且位置变化（或首次生效）时只附给 Agent，不污染用户气泡
    send(text, { by = '', mid = '', location = null } = {}) {
      text = String(text || '').trim();
      if (!text || phase === 'gone') return false;
      if (mid && items.some(x => x?.mid === mid)) return true;
      if (location && typeof location === 'object') {
        if (!location.enabled) {
          lastLocFp = '';
        } else if (location.summary && location.fingerprint && location.fingerprint !== lastLocFp) {
          lastLocFp = location.fingerprint;
          const locNote = `当前手机同步的位置与当地时区：${location.summary}（可查 GET \${CATBOX_API:-http://127.0.0.1:4500}/api/location 获取完整坐标与实时当地时间）。`;
          aside = [aside, locNote].filter(Boolean).join('\n');
        }
      }
      recoverTried = 0;
      const msg = { k: 'me', text, at: Date.now(), ...(by ? { by } : {}), ...(mid ? { mid } : {}) };
      talked = true;
      if (limitAt) { limitAt = 0; tellLimit(); }
      push(msg);
      const due = { msg, cut: false };
      owed.push(due);
      // 排着：平台代发的写明还没轮到它（turn-reply.mjs 用）
      // 平台代发的（定时、报错、执行待办、跨对话……）不是用户在回答，也不是用户在插话：对方正忙就排着，等这一轮完了再送，自己单独一轮。
      // 别的对话送回来的结果不用认是答谁的，几条一起到的可以并成一轮
      const item = { text, msg, alone: by === 'platform' && !text.startsWith('【跨对话回复 ') };
      const later = () => { if (by === 'platform') { msg.queued = true; put(items.indexOf(msg), msg); } queue.push(item); return true; };
      if (by === 'platform' && !warming && !swapping && !asleep && busyNow()) { waiting.push(item); return later(); }
      // 在等你回答时直接打字：驱动能拿它当回答的（Claude），就当回答，不另排一条（排着的要等提问答完才送得到）
      if (phase === 'ask' && !swapping && !warming && driver?.answerText) {
        // 拿打字当回答：挂着的权限请求等于没放行
        for (const x of pendingAsks()) replied.set(x.id, 'deny');
        if (driver.answerText(text)) { due.cut = true; return true; }
        replied.clear();
      }
      if (phase === 'run' || phase === 'ask') waiting.push(item);
      if (warming) { warmQueue.push(msg); later(); keepWarm(); setPhase('run'); return true; }
      // 睡着的：这会儿才起，起好了把这句送过去
      if (asleep && !swapping) { later(); setPhase('run'); void swap(asleep); return true; }
      if (swapping) { later(); setPhase('run'); return true; }
      if (pendingSleep) return later();
      // 这一轮完了要重起（换模型、设置改了）：这句等起好了再送，免得交给马上要收掉的那个进程
      // 等着换 Agent 的也排着：答完这一轮马上接着做，做完再换
      if (dry || ((driver.kind === 'acp' || laterTune || laterReload || switching?.external) && busyNow())) return later();
      due.cut = busyNow();
      toAgent(text);
      return true;
    },
    // 驱动那边已经没有这个提问了（过期的卡片）：收起来，别一直停在等你
    answer(askId, reply) {
      replied.set(askId, reply?.option);
      if (driver?.answer(askId, reply)) return true;
      replied.delete(askId);
      emit({ t: 'asked', id: askId, skipped: true });
      return false;
    },
    // 停下：让它停，等它应答；等不到就收掉，下一句接着原来那段。
    // 停下就全停：用户中途补的、它还没看到的那几句也不送，在那句底下写明没送到；回这几句的原话，按停下的那一头放回输入框。
    // 平台代发的（派活、待办）排在后面的不受影响，照旧一件件做；手头正要送的就是它（正在打开、叫醒），停的就是这一件
    interrupt() {
      const back = [];
      const drop = (msg, unsent = true) => {
        if (!msg || msg.unsent) return;
        const i = items.indexOf(msg);
        if (i < 0) return;
        if (unsent) msg.unsent = true;
        msg.broke = 'stop'; msg.endAt ||= clock(); delete msg.queued; put(i, msg);
        if (warming) marked.push(msg);
        if (unsent && msg.by !== 'platform') back.push(msg.text);
      };
      // 从排着的里拿掉几项，标上没送到
      const off = pick => {
        const out = queue.filter(pick);
        for (const q of out) {
          queue.splice(queue.indexOf(q), 1);
          if (!q.msg) continue;
          for (const list of [waiting, owed]) { const i = list.findIndex(x => x.msg === q.msg); if (i >= 0) list.splice(i, 1); }
          drop(q.msg);
        }
        return out.length;
      };
      const mine = q => q.msg?.by !== 'platform';
      if (warming) {
        // 重启前排着、要等起好才重新排上的（options.rest），跟这会儿说的一样算
        const offRest = pick => { const all = options.rest || [], out = all.filter(pick); options.rest = all.filter(x => !out.includes(x)); for (const x of out) { const msg = findRest(x); if (msg) drop(msg); else if (x.by !== 'platform') back.push(x.text); } return out.length; };
        const go = String(options.prompt || '').trim(), said = warmQueue.some(m => m.k === 'me' && m.by !== 'platform');
        if (go && options.again) for (const msg of cutOpen(items, options.open)) drop(msg, false); else if (go) back.push(go);
        options.prompt = ''; options.open = null;
        const n = offRest(x => x.by !== 'platform') + off(mine);
        if (!go && !n && !offRest((_x, i) => !i)) off((_q, i) => !i);
        if (said) { const note = { k: 'note', text: DROPPED, at: Date.now() }; push(note); warmQueue.push(note); }
        endTurn(true, 'stop');
        keepWarm();
        if (queue.length || options.rest?.length) broadcast({ op: 'stopping', stopping: false }); else setPhase('idle');
        return Promise.resolve(back);
      }
      const n = off(mine);
      if (phase !== 'run' && phase !== 'ask') { if (n) persist(true); return Promise.resolve(back); }
      // 底下正在重起：话还排着没送到，撤掉就是停下
      if (swapping) {
        if (!n) off((_q, i) => !i);
        push({ k: 'note', text: DROPPED, at: Date.now() });
        endTurn(true, 'stop');
        if (queue.length) broadcast({ op: 'stopping', stopping: false }); else setPhase('done');
        persist(true);
        return Promise.resolve(back);
      }
      // 已经在停、又按了一次（隔了一会儿，不是手抖连点）：不再等它应答，当场收掉
      if (stopping && Date.now() - stopAt > 1500) { hard('停不下来，收掉了；再说话接着原来那段'); return Promise.resolve(back); }
      if (!stopping) stopAt = Date.now();
      stopping = true;
      broadcast({ op: 'stopping', stopping: true });
      const cut = owed.filter(x => x.cut && x.msg.by !== 'platform').map(x => x.msg), got = driver?.interrupt();
      const settle = typeof got?.then === 'function'
        // 它说得清撤回了哪几句
        ? got.then(texts => { for (const raw of texts || []) { const t = raw.replace(/^【平台补充】[\s\S]*?\n【用户这次说的】\n/, ''); drop(items.findLast(x => x?.k === 'me' && x.text === t && !x.unsent)); } }, () => {})
        // 说不清的：插进去以后它什么都没说、什么都没做，就是没看到
        : Promise.resolve().then(() => { for (const m of cut) { const i = items.indexOf(m); if (i >= 0 && !items.slice(i + 1).some(x => x?.k === 'ai' || x?.k === 'tools')) drop(m); } });
      clearTimeout(stopTimer);
      stopTimer = setTimeout(() => { if (stopping && (phase === 'run' || phase === 'ask')) hard('停不下来，收掉了；再说话接着原来那段'); }, stopMs);
      stopTimer.unref?.();
      return settle.then(() => back);
    },
    // 换模型、强度（同一个 Agent 里）：驱动能当场换的当场换，不能的在底下重起接着同一段。驱动回 'now' 是已经生效（Claude 换强度，干着活也算），
    // 别的在干活或预热时绝不打断当前回复，等这一轮完了再生效，并给前端明确提示。label：对话里说一句换成了什么
    retune({ model = '', effort = '', label = '' } = {}) {
      if (phase === 'gone') return false;
      options.model = model; options.effort = effort;
      tuneLabel = label || model || '';
      const busy = phase === 'run' || phase === 'ask';
      if (limitAt && !asleep) dry = true;
      if (warming) {
        laterTune = true;
        if (label) push({ k: 'note', text: `将在就绪后换成 ${label}`, at: Date.now() });
        setSwitching({ label: tuneLabel || '新模型', state: 'wait', reason: 'run' });
        return true;
      }
      // 睡着的：记下就行，下次起的时候就用新的
      if (asleep) {
        if (label) push({ k: 'note', text: `换成 ${label}`, at: Date.now() });
        tuneLabel = ''; setSwitching(null);
        return true;
      }
      const live = !swapping && driver?.retune?.({ model, effort });
      if (live) {
        dry = laterTune = false;
        if (busy && live !== 'now') {
          if (label) push({ k: 'note', text: `将在本轮结束后换成 ${label}`, at: Date.now() });
          setSwitching({ label: tuneLabel || '新模型', state: 'wait', reason: 'run' });
        } else {
          if (label) push({ k: 'note', text: `换成 ${label}`, at: Date.now() });
          tuneLabel = ''; setSwitching(null);
        }
        return true;
      }
      if (busy || swapping) {
        laterTune = true;
        if (label) push({ k: 'note', text: `将在本轮结束后换成 ${label}`, at: Date.now() });
        setSwitching({ label: tuneLabel || '新模型', state: 'wait', reason: 'run' });
      } else {
        if (label) push({ k: 'note', text: `换成 ${label}`, at: Date.now() });
        // 闲着时换模型/强度：没有排着的话就不立刻起新进程，先收掉旧进程待命（零延迟）；
        // 问后台空档里若有话排进来（如额度用完后刚发了续跑），立刻重起送出
        if (bgBusy === NO_BG) {
          if (queue.length) { void swap('换模型强度', tuneLabel); return true; }
          sleep('换模型强度');
          tuneLabel = ''; setSwitching(null);
          return true;
        }
        pendingSleep = true;
        void bgBusy().catch(() => true).then(bg => {
          pendingSleep = false;
          if (phase === 'gone' || asleep) return;
          if (bg) return swapWhenFree('', tuneLabel);
          if (warming || swapping) {
            laterTune = true;
            setSwitching({ label: tuneLabel || '新模型', state: 'wait', reason: 'run' });
            return;
          }
          if (queue.length) { setPhase('run'); void swap('换模型强度', tuneLabel); return; }
          if (phase === 'run' || phase === 'ask') {
            laterTune = true;
            setSwitching({ label: tuneLabel || '新模型', state: 'wait', reason: 'run' });
            return;
          }
          sleep('换模型强度');
          tuneLabel = ''; setSwitching(null);
        });
      }
      return true;
    },
    setSwitching,
    // 无感重载（MCP / 技能热插拔）：干活/等回答/预热中记下，等这一轮完了再重起；
    // 闲着的只把底下的进程收掉，下次说话再起（不替没人用的对话提前起 Agent）
    // tell：下一句话带给 Agent 的一句（换语言：系统说明重起后才换，后台还等着重起不了时也靠它）
    reload(reason = '配置更新', { tell = '' } = {}) {
      if (phase === 'gone') return { ok: false, deferred: false };
      if (tell) aside = [aside, tell].filter(Boolean).join('\n');
      const why = String(reason || '配置更新');
      if (warming || swapping || phase === 'run' || phase === 'ask') {
        laterReload = true;
        reloadReason = why;
        return { ok: true, deferred: true };
      }
      if (asleep) { asleep = why; return { ok: true, deferred: false, asleep: true }; }
      if (held) { held = { ...held, why: held.why || why }; return { ok: true, deferred: true }; }
      if (bgBusy === NO_BG) { sleep(why); return { ok: true, deferred: false, asleep: true }; }
      // 先问后台：还等着的不收，挂起等空了再重起；问完这段已经又干上活了，等这一轮完了再说
      void bgBusy().catch(() => true).then(busy => {
        if (phase === 'gone' || asleep) return;
        if (busy) return swapWhenFree(why);
        if (warming || swapping || phase === 'run' || phase === 'ask') { laterReload = true; reloadReason = why; return; }
        sleep(why);
      });
      // 多半当场就收了；真在后台等着的会自己挂起，不另报
      return { ok: true, deferred: false, asleep: true };
    },
    // 在对话里说一句（版本太旧这类）
    note(text, at = Date.now()) { if (!text || phase === 'gone') return at; push({ k: 'note', text: String(text), at }); return last; },
    // 重开：直接收掉，页面重新接上原来那段
    restart() { if (phase !== 'gone') hard('重开了'); },
    get stuck() { return stuck; },
    // 关掉：先告诉看着的页面（closed：是我们关的，页面重新接；不是 Agent 自己退出）
    close,
    snapshot,
    listen(fn) { listeners.add(fn); fn(snapshot()); return () => listeners.delete(fn); },
    why() {
      const a = pendingAsks().at(-1);
      if (!a) return '';
      return a.kind === 'question' ? '问你问题' : a.kind === 'plan' ? '等你批计划' : a.kind === 'other' ? `等你看：${a.title || ''}`.slice(0, 60) : `等你批准：${a.title || ''}`.slice(0, 60);
    },
  };
}
