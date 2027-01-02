// 一段对话换 Agent、换模型：对话页输入框下面选（/api/talk/model），只记进这一段自己的记录，不影响别的对话；启动失败保留原来的。
// 换的是 Agent（Claude ↔ Codex ↔ Antigravity）一律在当前目录新开一段，以本地对话记录（.catbox/history/）为唯一真相源写交接稿，不再停放复接旧会话。
// 读对话：从对话服务要整段（/api/agent/snapshot，哪个 Agent 都行）；终端方式的 Claude 读 ~/.claude/projects，Codex 读 ~/.codex/sessions。
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IMAGE_AGENTS, IMAGE_NAMES, claudeDefaultModel, localImageReady } from './agents.mjs';
import { agentEnv } from './proc.mjs';
import { loginVar, resetLogin } from '../login-env.mjs';
import { createArchive } from './archive.mjs';
import { createUsage } from './usage.mjs';
import { HISTORY_CHARS, LEVELS, claudeWork, codexWork, handoffCommand, handoffPrompt, handoffText, itemsWork, latestCodex, transcript, work } from './handoff.mjs';
import { killTree, spawnCommand } from '../os.mjs';
import { readJson, writeJson } from './jsonfile.mjs';
import { switchedTo } from './go-on.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 保留厂商已经给出的版本名；只有编号里的版本明确时才补到名称里。
export function modelVersionName(id, name) {
  const family = /^(?:(?:claude-(?:fable|opus|sonnet|haiku)|gemini|gpt|step|glm)-|(?:deepseek|kimi|mimo|minimax)-[vkm])(\d+(?:[.-]\d{1,2})?)(?=$|[-_:])/i.exec(id);
  const version = family?.[1].replace('-', '.');
  if (!version) return name;
  const shown = name.match(/\d+(?:\.\d+)?/g) || [];
  if (shown.includes(version)) return name;
  if (/^gemini /i.test(name) && !shown.length) return name.replace(/^gemini /i, prefix => `${prefix}${version} `);
  return `${name} · ${version}`;
}

// 清单读不到时，只列这段对话里已经确认过的模型与强度。
function savedModels(efforts, ...tunes) {
  const list = new Map();
  for (const t of tunes) {
    if (typeof t?.model !== 'string' || !t.model) continue;
    const saved = list.get(t.model) || { id: t.model, efforts: [] };
    if (efforts.includes(t.effort) && !saved.efforts.includes(t.effort)) saved.efforts.push(t.effort);
    list.set(t.model, saved);
  }
  return [...list.values()];
}

const LOGIN_CMD = { claude: ['claude', ['auth', 'login']], codex: ['codex', ['login']] };

// agents：createAgents 造的；chat：{ term(接口, { method, id, body }) 调对话服务, ensure(id) 把这一段开起来, logFor(id) 终端方式的 Claude 记录文件 }；
// store：每段对话的记录（resolve、find、settle、setHandoff、doneHandoff、parkedOf、ownAgent、ownTunes、setAgent、setTune）；dir：交接稿存哪
// 最后一轮是用户点了停下的（broke 记在那句话上，见 session.mjs 的 endTurn）
const haltedBy = items => { const i = items.findLastIndex(x => x?.k === 'me' && !x.queued); return i >= 0 && (items[i].broke === 'stop' || items.slice(i).some(x => x?.k === 'note' && x.text === '已停下')); };
export function createSwitch({ agents, chat, store: edit, dir, codexRoot, wait = 1500, holdMs = 30000, usage = null, pendingFile = '', io = { read: readJson, write: writeJson }, claudeNames = async () => ({}), onUsageChange = null, lang = async () => 'zh', localImage = localImageReady, limits = null }) {
  const talkArchive = createArchive({ dir: path.join(tmpdir(), 'catbox-history-unused') });   // 只按对话目录读（recent 带 home），不往这里写
  usage ||= createUsage({ onFresh: agent => onUsageChange?.(agent) });
  let limitsRef = limits;
  const bindLimits = l => { limitsRef = l; };
  const loginJobs = new Map();
  function startLogin(agent) {
    const cmd = LOGIN_CMD[agent];
    if (!cmd) throw new Error('这个 Agent 不支持命令行一键登录');
    if (loginJobs.has(agent)) return { ok: true, agent, running: true };
    const [bin, args] = cmd;
    const child = spawnCommand(bin, args, { cwd: tmpdir(), env: agentEnv(), stdio: ['ignore', 'ignore', 'ignore'], group: true });
    const tm = setTimeout(() => { killTree(child.pid, 'SIGTERM'); }, 5 * 60000);
    tm.unref?.();
    loginJobs.set(agent, child);
    const done = code => {
      clearTimeout(tm);
      if (loginJobs.get(agent) === child) loginJobs.delete(agent);
      if (code === 0) {
        // 靠环境变量登录的人刚登上订阅：开着的对话重起，别接着按量计费
        if (agent === 'claude' && Object.keys(process.env).some(loginVar)) {
          resetLogin();
          Promise.resolve(chat.term('reload', { method: 'POST', body: { agent, reason: '登录状态变了' } })).catch(() => {});
        }
        usage.invalidate?.(agent);
        onUsageChange?.(agent);
      }
    };
    child.once('exit', code => done(code));
    child.once('error', () => done(1));
    return { ok: true, agent, started: true };
  }
  // 一个会话现在这段对话：读出来的东西和它在底下那个 Agent 里的会话编号（按换之前的 Agent 读）
  async function read(s, from, snap = null) {
    const where = await edit.resolve(s.id);
    const cwd = where?.cwd || '';
    if (s.kind === 'chat') {
      let j = snap, none = false;   // none：对话服务明说这一段没开过
      if (!j) {
        const r = await chat.term('agent/snapshot', { id: s.id }).catch(() => null);
        j = r?.ok ? await r.json() : null;
        none = r?.status === 404;
      }
      // 这一段没开着：读对话自己目录里的档案
      const kept = j?.items?.length || !cwd ? [] : await talkArchive.recent(s.id, { since: Number(where?.spec?.clearedAt) || 0, limit: 600, home: cwd }).catch(() => null), items = j?.items?.length ? j.items : kept || [];
      // blank：真的一句没聊过（开着的那段和档案都说没有；从没开过的只看档案）；读不出来的不算
      return { cwd, native: j?.native || s.native || '', blank: (!!j || (none && !s.native && !where?.spec?.resume)) && !!kept && !!cwd && !items.length, halted: haltedBy(items), ...itemsWork(items) };
    }
    if (!where) return { cwd, native: '', ...work() };
    if (from === 'claude') {
      const f = await chat.logFor(s.id);
      return { cwd, native: f ? path.basename(f, '.jsonl') : '', ...claudeWork(f ? await readFile(f, 'utf8').catch(() => '') : '') };
    }
    if (from === 'codex') { const w = codexWork(await latestCodex(cwd, codexRoot)); return { ...w, cwd, native: w.id }; }
    return { cwd, native: '', ...work() };
  }
  async function open() {
    const r = await chat.term('sessions').catch(() => null);
    return r?.ok ? ((await r.json()).sessions || []).map(s => ({ ...s, kind: s.kind || 'term' })) : [];
  }
  // 把一段对话从 before 交给 shell：以本地完整对话记录为唯一真相源写交接稿，一律在当前目录新开一段，不再停放复接旧会话
  async function handOver({ id, phase }, item, w, before, shell, fromName, toName, fromId = before.id) {
    // dir 可以是函数：每一段的交接稿存在它自己的目录里
    const into = typeof dir === 'function' ? await dir(id) : dir;
    await mkdir(into, { recursive: true });
    const base = path.join(into, `handoff-${Date.now()}`), file = `${base}.md`, history = `${base}.history.md`;
    const all = transcript(w.turns, fromName, HISTORY_CHARS);
    if (w.turns.length) await writeFile(history, `# ${item?.title || item?.project} · 和 ${fromName} 的全部原话\n\n${all.text}\n`);
    const halted = !!w.halted && phase !== 'run' && phase !== 'ask';
    await writeFile(file, handoffText({ from: fromName, to: toName, project: item?.title || item?.project, cwd: w.cwd, turns: w.turns, files: w.files, commands: w.commands, history, back: false, earlier: [], cut: phase === 'run' || phase === 'ask', halted }));
    const cli = shell.id === 'claude' ? randomUUID() : '';
    // 换 Agent 不替用户立刻自动发消息：交接稿放进 handoff，等用户下一次说话时随那句一起带给新 Agent
    const go = '';
    await edit.setHandoff(id, { to: shell.id, from: fromId, fromName, command: handoffCommand(shell, file, cli, ''), prompt: handoffPrompt(file, halted), cli, file, resume: '', go });
  }
  // 收掉这一段，照库里记的（新 Agent、交接、模型强度）再开；换 Agent 时后台秒开（bg: true），不等 1.5s，用户立刻可继续发消息。
  // 正在干活（whenIdle）或后台还等着东西（whenFree）：对话服务不收，等跑完再换过去，绝不终止正在运行的对话。
  const holding = new Map();
  const pendingMoves = new Map();
  // 每段对话最近一次要换的序号：等着换的时候又改了主意，前一次问完回来发现序号变了就作罢
  const turns = new Map();
  const handing = new Set();   // 交接稿写好了、换过去的 Agent 还没开起来的对话
  // 页面选好、已经答复「换成了」的：{ want, job }，job 是后面真去换的那一趟（见 mark）
  const marks = new Map();
  // 正在真去换的那几趟（等到能换了再来的、额度用完自动换的也算）：对话 → job
  const moving = new Map();
  const nextTurn = id => { const n = (turns.get(id) || 0) + 1; turns.set(id, n); return n; };
  // 等着换的落盘：只重启主服务时接着等（resume）
  let saving = Promise.resolve();
  const savePending = () => {
    if (!pendingFile) return saving;
    const all = Object.fromEntries([...pendingMoves].map(([id, { to, model, effort, label, say }]) => [id, { to, model, effort, label, say }]));
    for (const [id, { want }] of marks) all[id] = { to: want.agent, model: want.model, effort: want.effort, marked: true };
    return (saving = saving.then(() => io.write(pendingFile, all)).catch(e => console.error(`等着换的 Agent 没记上：${e.message || e}`)));
  };
  function dropHold(id) {
    if (holding.has(id)) { clearTimeout(holding.get(id)); holding.delete(id); }
    if (pendingMoves.has(id)) { clearTimeout(pendingMoves.get(id).timer); pendingMoves.delete(id); void savePending(); }
  }
  function cancelHold(id, notify = true) {
    const turn = nextTurn(id);
    dropHold(id);
    if (notify) void chat.term('agent/switching', { method: 'POST', id, body: { clear: true } }).catch(() => {});
    return turn;
  }
  async function rollbackTune(id, turn, agent, before) {
    if (turns.get(id) !== turn) return;
    try { await edit.setTune(id, agent, before); } catch { /* 仍收起这次切换提示 */ }
    if (turns.get(id) !== turn) return;
    await chat.term('agent/switching', { method: 'POST', id, body: { clear: true } }).catch(() => {});
    if (turns.get(id) === turn) onUsageChange?.('models');
  }
  async function sayAfterLimit(id, text) {
    await limitsRef?.clear?.(id).catch?.(() => {});
    const stepMs = wait ? Math.min(wait, 1500) : 20;
    for (let i = 0; i < 10; i++) {
      await chat.ensure?.(id).catch(() => null);
      const r = await chat.term('agent/send', { method: 'POST', id, body: { text } }).catch(() => null);
      if (r?.ok) return true;
      await sleep(stepMs);
    }
    return false;
  }
  async function reopen(id, handed, { bg = false, lazy = false, alreadyClosed = false, label = '', say = '', turn = nextTurn(id), onFail = null } = {}) {
    const superseded = () => turns.get(id) !== turn;
    if (superseded()) return { held: false, dropped: true };
    if (!alreadyClosed) {
      const r = await chat.term('close', { method: 'POST', id, body: { whenFree: true, whenIdle: true, ...(label ? { label } : {}) } }).catch(() => null);
      const res = await r?.json?.().catch(() => null);
      if (res?.held) {
        if (turns.get(id) !== turn) return { held: false, dropped: true };
        if (holding.has(id)) clearTimeout(holding.get(id));
        const delay = res.reason === 'run' ? Math.min(holdMs, 2000) : holdMs;
        const t = setTimeout(() => {
          holding.delete(id);
          reopen(id, handed, { bg: true, lazy, label, say, turn, onFail }).catch(async e => {
            console.error(`换过去没成（${id}）：${e.message || e}`);
            await onFail?.(e);
          });
        }, delay);
        t.unref?.();
        holding.set(id, t);
        return { held: true, reason: res.reason || 'bg' };
      }
    }
    if (!bg && !lazy && wait) await sleep(wait);
    if (superseded()) return { held: false, dropped: true };
    let ok = await chat.ensure(id, true, { bg, lazy });
    // 立刻起进程（非延迟待命）：界面先接上（bg），这里再等它真起来，起不来好退回原来的；
    // 延迟待命（ok.lazy）：不起新进程，秒切完成，等用户下一次发消息时再启动并把交接稿与新消息一起发过去
    if (!ok.lazy && ok.ok && ok.warming) ok = await chat.ensure(id, false);
    if (superseded()) return { held: false, dropped: true };
    if (!ok.ok) { const e = new Error(ok.error || `开不起来（${ok.status}）`); e.status = ok.status; throw e; }
    // 延迟待命时交接稿留着，等下一次发消息真正启动新 Agent 送出交接稿后由会话收尾（onHandoffDone）；
    // 立刻起进程的（额度恢复续跑或旧式热启）照旧在这里收尾
    if (handed || handing.has(id)) {
      if (!ok.lazy) await edit.doneHandoff(id);
      if (!superseded()) handing.delete(id);
    }
    if (superseded()) return { held: false, dropped: true };
    const said = say ? await sayAfterLimit(id, say) : false;
    if (superseded()) return { held: false, dropped: true };
    onUsageChange?.('models');
    return { held: false, lazy: !!ok.lazy, said };
  }
  const nameOf = async id => ((await agents.names()).find(a => a.id === id) || {}).name || id;
  // 一段对话现在用的 Agent
  const shellOf = async id => agents.shell(await edit.ownAgent(id), await edit.ownTunes(id));
  // 只换这一段对话的 Agent：正在干活或后台有任务时不终止，等跑完再读最新对话写交接稿并切过去；回 { agent, moved, held? }
  // 闲着时立刻切换（lazy: !say），不等新 Agent 冷启动，下一次发真实消息时把交接稿连同新消息一起发出
  // say：换好以后替用户说的那句（额度用完接着做）
  function move(id, to, how) {
    const job = moveNow(id, to, how), done = job.catch(() => {}).then(() => { if (moving.get(id) === done) moving.delete(id); });
    moving.set(id, done);
    return job;
  }
  async function moveNow(id, to, { model, effort = '', label = '', say = '', fromPending = false } = {}) {
    const turn = nextTurn(id);
    const item = await edit.find(id);
    if (!item) throw new Error('清单里没有这一条');
    if (!(await agents.names()).some(a => a.id === to)) throw new Error('没有这个 Agent');
    await edit.settle?.();
    const before = await shellOf(id);
    if (before.id === to) { cancelHold(id); await edit.setAgent(id, to); return { agent: to, moved: false }; }
    const targetLabel = label || await nameOf(to);
    // 原子检查空闲、抓快照并收掉旧会话：正在干活或后台在等就不中断、也不提前写残缺交接稿；
    // 闲着时当场收掉旧会话，彻底消灭「查完空闲 → 写交接稿 → 关旧会话」之间被新消息抢跑的竞态空窗
    const probe = await chat.term('close', { method: 'POST', id, body: { whenFree: true, whenIdle: true, snapshot: true, label: targetLabel } }).catch(() => null);
    let probed = await probe?.json?.().catch(() => null);
    if (turns.get(id) !== turn) return { agent: before.id, moved: false, dropped: true };
    // 对话服务没回话（正在重启）：不知道能不能收，跟在忙一样等着，隔一会儿再问
    if (!probe) probed = { held: true, reason: 'run' };
    if (probed?.held) {
      if (holding.has(id)) { clearTimeout(holding.get(id)); holding.delete(id); }
      const prev = pendingMoves.get(id);
      if (prev) clearTimeout(prev.timer);
      const delay = probed.reason === 'run' ? Math.min(holdMs, 2000) : holdMs;
      const entry = { to, model, effort, label: targetLabel, say, timer: null };
      entry.timer = setTimeout(() => {
        if (pendingMoves.get(id) !== entry || turns.get(id) !== turn) return;
        // 还没走到收掉旧的那一步就出错（对话删了、目标卸了）：记号和对话页的「等待切换」一起收掉
        const job = move(id, to, { model, effort, label: targetLabel, say, fromPending: true }), mine = turns.get(id);
        job.catch(async e => { console.error(`换过去没成（${id}）：${e.message || e}`); if (turns.get(id) !== mine) return; if (pendingMoves.get(id) === entry) cancelHold(id); if (!e?.told) await tellFailed(id, targetLabel, e); });
      }, delay);
      entry.timer.unref?.();
      pendingMoves.set(id, entry);
      void savePending();
      return { agent: before.id, moved: false, held: true, reason: probed.reason || 'bg', pending: { agent: to, model, effort, label: targetLabel, reason: probed.reason || 'bg' } };
    }
    dropHold(id);
    if (say || fromPending) void chat.term('agent/switching', { method: 'POST', id, body: { label: targetLabel, state: 'switching' } }).catch(() => {});
    const prevTune = { model: before.tune?.model || '', effort: before.tune?.effort || '' };
    const targetTune = (await edit.ownTunes(id))?.[to];
    const prevHandoff = await edit.handoffOf?.(id).catch(() => null);
    let switched = false;
    // 目标起不来：这一段照旧用原来的 Agent、模型，交接稿作废
    const rollback = async () => {
      if (turns.get(id) !== turn) return;
      if (switched) {
        await Promise.resolve().then(() => edit.setAgent(id, before.id)).catch(() => {});
        await Promise.resolve().then(() => edit.setTune(id, before.id, prevTune)).catch(() => {});
        if (targetTune) await Promise.resolve().then(() => edit.setTune(id, to, targetTune)).catch(() => {});
        await Promise.resolve().then(() => edit.setHandoff?.(id, prevHandoff || null)).catch(() => {});
        handing.delete(id);
      }
      await chat.term('agent/switching', { method: 'POST', id, body: { clear: true } }).catch(() => {});
    };
    // 回到原来的 Agent 后把这段开回来，在对话里说一声
    const revive = async e => {
      if (!switched || turns.get(id) !== turn) return;
      await chat.ensure(id, true, { bg: true }).catch(() => null);
      await chat.term('agent/note', { method: 'POST', id, body: { text: `${targetLabel} 没启动起来（${String(e?.message || e).slice(0, 120)}），这段照旧用原来的 Agent。` } }).catch(() => {});
      if (e && typeof e === 'object') e.told = true;
    };
    const failed = async e => { await rollback(); await revive(e); };
    try {
      const snap = probed?.snapshot || null;
      const s = snap ? { id, kind: 'chat', phase: snap.phase || 'idle', native: snap.native || '' } : ((await open()).find(x => x.id === id) || { id, kind: 'chat' });
      // 换之前先把对话读出来（优先用关旧会话瞬间抓到的快照）
      const w = await read(s, before.id, snap).catch(() => ({ cwd: '', native: '', ...work() }));
      if (turns.get(id) !== turn) return { agent: before.id, moved: false, dropped: true };
      await edit.setAgent(id, to);
      switched = true;
      if (model !== undefined) await edit.setTune(id, to, { model, effort });
      // 上一次延迟切换还没发过新消息，又切回原 Agent：直接清掉未发出的交接稿，接着原会话
      const unconsumed = prevHandoff && prevHandoff.to === before.id;
      const hasHandoff = !(w.blank || (unconsumed && prevHandoff.from === to));
      if (!hasHandoff) {
        await edit.setHandoff(id, null);
      } else {
        const fromId = unconsumed && prevHandoff.from ? prevHandoff.from : before.id;
        const fromName = (unconsumed && prevHandoff.fromName) || await nameOf(fromId);
        await handOver(s, item, w, before, await shellOf(id), fromName, await nameOf(to), fromId);
        handing.add(id);
      }
      const rr = await reopen(id, hasHandoff, { bg: true, lazy: !say, alreadyClosed: true, label: targetLabel, say, turn, onFail: failed });
      // 聊过的换成了就在对话里留一句，往回翻看得出从哪句起换了人（同一家换模型由 session.mjs 的 retune 留）；替用户说了「已换成…」的不重复
      if (!w.blank && !say && !rr?.held && turns.get(id) === turn) await chat.term('agent/note', { method: 'POST', id, body: { text: `换成 ${targetLabel}` } }).catch(() => {});
      return { agent: to, moved: !rr?.held, ...(rr?.lazy ? { lazy: true } : {}), ...(rr?.said ? { said: true } : {}), ...(rr?.held ? { held: true, reason: rr.reason } : {}) };
    } catch (e) {
      await failed(e);
      throw e;
    }
  }
  // 主服务起来时：上次还等着换的接着换；换不成的把对话里「等待切换」的提示收掉
  async function resume() {
    if (!pendingFile) return;
    for (const [id, x] of Object.entries((await io.read(pendingFile, {})) || {})) {
      if (pendingMoves.has(id) || !x?.to) continue;
      if (x.marked) await mark(id, { agent: x.to, model: x.model || '', effort: x.effort || '' }).catch(e => console.error(`接着换没成（${id}）：${e.message || e}`));
      else await move(id, x.to, x).catch(e => { console.error(`接着换没成（${id}）：${e.message || e}`); cancelHold(id); });
    }
    await savePending();
  }
  // 只换这一段的模型、强度（Agent 不变）：记进库，收掉照原来那段接着开；回 { agent, tune }
  // say：换好以后替用户说的那句
  async function retune(id, want, { say = '' } = {}) {
    if (!(await edit.find(id))) throw new Error('清单里没有这一条');
    await edit.settle?.();
    const before = await shellOf(id), agent = before.id, { models } = await agents.choices(agent);
    const prevTune = { model: before.tune?.model || '', effort: before.tune?.effort || '' };
    const model = String(want.model || ''), known = models.find(m => m.id === model);
    if (model && models.length && !known) throw new Error('没有这个模型');
    // 这个模型不能选的强度不给（agy 给了对不上会报错）
    const effort = known && !known.efforts.includes(want.effort) ? '' : String(want.effort || '');
    const turn = cancelHold(id, pendingMoves.has(id));
    const rollback = () => rollbackTune(id, turn, agent, prevTune);
    await edit.setTune(id, agent, { model, effort });
    try {
      const r = await reopen(id, false, { say, turn, onFail: rollback });
      return { agent, tune: { model, effort }, ...(r.held ? { held: true } : {}), ...(r.said ? { said: true } : {}), ...(r.dropped ? { dropped: true } : {}) };
    } catch (e) {
      await rollback();
      throw e;
    }
  }
  // 先选 Agent、再选它下面的模型：各个 Agent 能用的模型列成一张清单（按 Agent 分组）。回 [{ agent, group: Agent 名字, model, name, efforts }]
  async function catalog({ includeHidden = false, keep = null, tunes = null } = {}) {
    const hidden = includeHidden ? new Set() : new Set((await agents.hiddenModels?.().catch(() => [])) || []);
    const claudeModels = await claudeNames().catch(() => ({}));
    const savedTunes = tunes || {};
    const out = [];
    for (const a of await agents.names()) {
      const { models: found, efforts } = await agents.choices(a.id);
      const models = found.length ? found : savedModels(efforts, keep?.agent === a.id ? keep : null, savedTunes[a.id]);
      // 拿不到模型清单的（自定义的，或装了但还没跑过一次、清单还没生成的，比如新装的 Codex）也列一项「默认」：
      // 不然选单里没有这一家，这段明明在用它，输入框底下却落到排第一的那家、写「默认模型」
      if (!models.length) {
        const key = `${a.id}:`;
        const isKeep = keep && keep.agent === a.id && !keep.model;
        if (includeHidden || !hidden.has(key) || isKeep) {
          out.push({ agent: a.id, group: a.name || a.id, model: '', name: '默认', efforts: a.builtin === false ? [] : efforts || [] });
        }
        continue;
      }
      for (const m of models) {
        const key = `${a.id}:${m.id}`;
        const isKeep = keep && keep.agent === a.id && keep.model === m.id;
        if (!includeHidden && hidden.has(key) && !isKeep) continue;
        const name = a.id === 'claude' && /^[a-z]+$/.test(m.id)
          ? claudeModels[m.id] || `${m.id[0].toUpperCase()}${m.id.slice(1)}`
          : modelVersionName(m.id, m.name || m.id);
        out.push({ agent: a.id, group: a.name || a.id, model: m.id, name, efforts: Array.isArray(m.efforts) ? m.efforts : efforts || [] });
      }
    }
    return out;
  }
  // 这一段现在用的模型：自己选过的，没选跟设置；Claude 没写模型的照 Claude 自己设置里的
  async function current(id) {
    const shell = await shellOf(id);
    let model = shell.tune?.model || '';
    if (!model && shell.id === 'claude') model = claudeDefaultModel().replace(/\[1m\]$/, '');
    return { agent: shell.id, model, effort: shell.tune?.effort || '' };
  }
  // 要换成的：说好了还没换过去的（刚记下的、等这一轮结束的）算换过去之后的那个；页面显示照它
  function chosen(id) {
    const m = marks.get(id), p = pendingMoves.get(id);
    return m ? { ...m.want } : p ? { agent: p.to, model: p.model || '', effort: p.effort || '' } : null;
  }
  // 页面上选：记下要换成谁（落盘）就答复，收旧会话、写交接稿都在后面做，不让人等。
  // 后面这一趟没做完时发来的话先等着（settled），不会落到旧的那家；没换成的在对话里说一声、照旧用原来的
  async function mark(id, want) {
    if (!(await edit.find(id))) throw new Error('清单里没有这一条');
    const from = chosen(id) || await current(id);
    const entry = (await catalog({ keep: from, tunes: await edit.ownTunes(id) })).find(m => m.agent === want.agent && m.model === want.model);
    if (!entry) throw new Error('没有这个模型');
    const to = { agent: entry.agent, model: entry.model, effort: entry.efforts.includes(want.effort) ? want.effort : '' };
    const prev = marks.get(id)?.job, m = { want: to, job: null };
    marks.set(id, m);
    const saved = savePending();
    m.job = (async () => {
      await saved; await prev;
      if (marks.get(id) !== m) return;   // 又改了主意：只做最后选的那次
      await choose(id, to);
    })().catch(async e => {
      console.error(`换过去没成（${id}）：${e.message || e}`);
      if (e?.told || marks.get(id) !== m) return;
      await tellFailed(id, `${entry.group} ${entry.name}`, e);
    }).then(async () => {
      if (marks.get(id) !== m) return;
      marks.delete(id);
      await savePending();
      onUsageChange?.('models');
    });
    await saved;
    return { ...to, marked: true };
  }
  // 没换成：把这段开回来（还是原来的），在对话里说一声；对话已经没了的不管
  async function tellFailed(id, label, e) {
    if (!(await edit.find(id).catch(() => null))) return;
    await chat.ensure(id, false, { bg: true }).catch(() => null);
    await chat.term('agent/note', { method: 'POST', id, body: { text: `没换成 ${label}（${String(e?.message || e).slice(0, 120)}），这段照旧用原来的。` } }).catch(() => {});
  }
  // 说好要换的真换过去了（或说清没换成）才往下走；在等本轮结束、还没动手换的不等
  const settled = async id => { for (let job; (job = marks.get(id)?.job || moving.get(id));) await job; };
  // 选 Agent、模型、强度：同一个 Agent 的尽量当场换，跨 Agent 的走交接（见 move）；
  // 正在运行绝不终止当前回复；如果上一次是因为额度/流量用完而停止的，换完模型立刻自动接着做。
  async function choose(id, want) {
    if (!(await edit.find(id))) throw new Error('清单里没有这一条');
    await edit.settle?.();
    const beforeCur = await current(id);
    const entry = (await catalog({ keep: beforeCur, tunes: await edit.ownTunes(id) })).find(m => m.agent === want.agent && m.model === want.model);
    if (!entry) throw new Error('没有这个模型');
    const effort = entry.efforts.includes(want.effort) ? want.effort : '';
    const before = beforeCur.agent;
    const curSession = (await open()).find(x => x.id === id);
    const wasLimit = Boolean((curSession?.limit && curSession.phase !== 'run') || (!curSession && await limitsRef?.isLimited?.(id).catch(() => false)));
    const modelChanged = before !== entry.agent || beforeCur.model !== entry.model;
    const shouldResume = wasLimit && modelChanged;
    const shortLabel = `${entry.name}${effort ? `，强度${LEVELS[effort] || effort}` : ''}`;
    const fullLabel = `${entry.group} ${shortLabel}`, en = (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';
    const goOn = shouldResume ? switchedTo(en ? `${entry.group} ${entry.name}${effort ? ` (${effort} effort)` : ''}` : fullLabel, en) : '';
    if (before !== entry.agent) {
      const moved = await move(id, entry.agent, { model: entry.model, effort, label: fullLabel, say: goOn });
      return { ...moved, model: entry.model, effort, resumed: shouldResume && !moved.held };
    }
    const turn = cancelHold(id, pendingMoves.has(id));
    const rollback = () => rollbackTune(id, turn, entry.agent, { model: beforeCur.model, effort: beforeCur.effort });
    await edit.setTune(id, entry.agent, { model: entry.model, effort });
    // 同一个 Agent：开着的对话当场换，页面不动（live）；没开着、或者是终端方式的才收掉重开
    const r = await chat.term('agent/retune', { method: 'POST', id, body: { model: entry.model, effort, label: shortLabel } }).catch(() => null);
    if (turns.get(id) !== turn) return { agent: entry.agent, model: entry.model, effort, moved: false, dropped: true };
    if (r?.ok) {
      if (shouldResume) await sayAfterLimit(id, goOn);
      onUsageChange?.('models');
      return { agent: entry.agent, model: entry.model, effort, moved: false, live: true, resumed: shouldResume };
    }
    try {
      const rr = await reopen(id, false, { lazy: !shouldResume, label: fullLabel, say: goOn, turn, onFail: rollback });
      return { agent: entry.agent, model: entry.model, effort, moved: false, ...(rr?.held ? { held: true, reason: rr.reason } : {}), ...(rr.dropped ? { dropped: true } : {}), resumed: shouldResume && !rr.held && !rr.dropped };
    } catch (e) {
      await rollback();
      throw e;
    }
  }
  // 生图用哪家与模型：每家使用设置页单选确定的生图模型与质量
  async function imageOf(id) {
    const names = new Map([...(await agents.names()).map(a => [a.id, a.name]), ...Object.entries(IMAGE_NAMES).filter(([k]) => k !== 'local' || localImage())]);
    const talk = await current(id);
    const options = await Promise.all(IMAGE_AGENTS.filter(a => names.has(a)).map(async a => {
      const cur = await agents.image(talk.agent, a);
      const eff = cur.effort || 'high';
      return { key: `${a}:${cur.model || ''}:${eff}`, agent: a, vendorName: names.get(a), model: cur.model || '', effort: eff, modelLabel: cur.model || '', name: names.get(a) };
    }));
    const own = (await edit.ownImage?.(id)) || '';
    const ownAg = own.split(':')[0];
    const matchedOwn = own ? (options.find(o => o.key === own) || options.find(o => o.agent === ownAg)) : null;
    const defImg = await agents.image(talk.agent, '');
    const pickOpt = matchedOwn || options.find(o => o.agent === defImg.id) || options[0];
    const img = await agents.image(talk.agent, pickOpt ? pickOpt.agent : '');
    const eff = img.effort || 'high';
    const key = `${img.id}:${img.model || ''}:${eff}`;
    // 没给这一段专门选过的：换到哪家 Agent，生图会跟着变成哪家（选 Agent 的面板当场照着显示）
    const follow = matchedOwn ? {} : Object.fromEntries(await Promise.all((await agents.names()).map(async a => [a.id, (await agents.image(a.id, '')).id])));
    return { key, agent: img.id, name: pickOpt?.name || names.get(img.id) || img.id, model: img.model || '', effort: eff, command: img.command || '', own: !!matchedOwn, follow, options };
  }
  async function handle({ req, url, send, body, remote }) {
    const p = url.pathname.replace(/^\/api\/talk(\/|$)/, '/api/chat$1');
    // 生图用哪家：GET ?id= 回这一段的（Agent 生图之前读）；POST { id, agent } 选（支持 "agent" 或 "agent:model:effort"），空的是回到设置里的
    if (p === '/api/chat/image' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!(await edit.find(id))) { send(404, { error: '没有这个对话' }); return true; }
      const { options, follow, ...now } = await imageOf(id);
      send(200, url.searchParams.has('options') ? { ...now, follow, options } : now);
      return true;
    }
    if (p === '/api/chat/image' && req.method === 'POST') {
      const j = (await body()) || {}, id = String(j.id || ''), want = String(j.key || j.agent || '');
      if (!(await edit.find(id))) { send(400, { error: '没有这个对话' }); return true; }
      const opts = (await imageOf(id)).options;
      const wantAg = want.split(':')[0];
      const hit = want ? (opts.find(o => o.key === want) || opts.find(o => o.agent === wantAg)) : null;
      if (want && !hit) { send(400, { error: '这一家不会生图' }); return true; }
      await edit.setImage(id, hit ? hit.agent : '');
      send(200, await imageOf(id));
      return true;
    }
    // 对话页底下的 Agent 和模型按钮：GET ?id= 回能选的和这一段现在用的；POST { id, agent, model, effort } 换
    if (p === '/api/chat/model' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      const cur = chosen(id) || await current(id);
      // 当前对话的配置在 cur。切换厂商时照这段对话上次在那家用的模型和强度。
      const tunes = await edit.ownTunes(id) || {};
      send(200, { models: await catalog({ keep: cur, tunes }), tunes, ...cur });
      return true;
    }
    if (p === '/api/agents/models' && req.method === 'GET') {
      const [all, hidden] = await Promise.all([catalog({ includeHidden: true }), agents.hiddenModels?.() || []]);
      const hset = new Set(hidden);
      send(200, { models: all.map(m => ({ ...m, enabled: !hset.has(`${m.agent}:${m.model}`) })), hidden });
      return true;
    }
    if (p === '/api/agents/models' && req.method === 'POST') {
      const j = (await body()) || {};
      const hidden = Array.isArray(j.hidden) ? j.hidden : [];
      await agents.save({ hiddenModels: hidden });
      onUsageChange?.('models');
      send(200, { ok: true, hidden: await agents.hiddenModels?.() || [] });
      return true;
    }
    if (p === '/api/chat/usage' && req.method === 'GET') {
      const agent = url.searchParams.get('agent') || '', many = (url.searchParams.get('models') || '').split(',').filter(Boolean).slice(0, 40);
      try {
        const windows = await usage.forModel(agent, url.searchParams.get('model') || '');
        const byModel = Object.fromEntries(await Promise.all(many.map(async m => [m, await usage.forModel(agent, m)])));
        const authNeeded = !!(await usage.authNeeded?.(agent));
        send(200, { windows, byModel, authNeeded });
      } catch { send(200, { windows: [], byModel: {}, authNeeded: false, error: '暂时读不到用量' }); }
      return true;
    }
    const answer = async run => { const j = (await body()) || {}; try { send(200, await run(j)); } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); } return true; };
    if (p === '/api/agent/login' && req.method === 'POST') {
      return answer(j => startLogin(String(j.agent || '')));
    }
    if (p === '/api/chat/model' && req.method === 'POST') return answer(j => mark(String(j.id || ''), { agent: String(j.agent || ''), model: String(j.model || ''), effort: String(j.effort || '') }));
    return false;
  }
  // 对话换了编号或彻底删除：先递增 turn 作废进行中的切换，再把内存和落盘里的旧记号一并清掉
  const forget = async ids => {
    const drop = new Set(ids || []);
    if (!drop.size) return;
    let changed = false;
    for (const id of drop) {
      nextTurn(id); handing.delete(id);
      if (marks.delete(id)) changed = true;
      if (holding.has(id)) { clearTimeout(holding.get(id)); holding.delete(id); }
      if (pendingMoves.has(id)) { clearTimeout(pendingMoves.get(id).timer); pendingMoves.delete(id); changed = true; }
    }
    if (changed) { await savePending(); return; }
    if (!pendingFile) return;
    await (saving = saving.then(async () => {
      const saved = await io.read(pendingFile, null);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
      let hit = false;
      for (const id of drop) if (Object.prototype.hasOwnProperty.call(saved, id)) { delete saved[id]; hit = true; }
      if (hit) await io.write(pendingFile, saved);
    }).catch(e => console.error(`等着换的 Agent 没清掉：${e.message || e}`)));
  };
  return { forget, move, resume, retune, choose, mark, settled, catalog, current, handle, usage, bindLimits };
}
