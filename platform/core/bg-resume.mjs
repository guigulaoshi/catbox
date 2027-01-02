// 重启后接着做后台的活：对话服务一停，挂在后台的东西（后台命令、Monitor、工作流、后台子 Agent、定好的回来时间）跟着 Agent 一起没了，
// 也不会再有完成通知把对话叫醒。这一轮已经说完、只在后台等着的对话，不在「被打断的对话」里（那只记正在说话的），得另外接上。
// 主服务每 30 秒记一次（重启前起停脚本再叫它当场记一次，刚做完的不当成没做完）各对话在后台等什么、当时是哪一个对话服务（term.json 的 boot 每次启动都换）；
// 发现对话服务换了，就给记录里还在等的对话发一句，让它查做到哪了、接着做完。只重启主服务时对话服务没换，后台的东西还在，不发。
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { BG_STOPPED, goOnText, WAKE } from '../lib/agent/go-on.mjs';

const KINDS = new Set(['job', 'agent', 'wake']);
const MAX_AGE = 24 * 3600e3;

// 后台命令自己又起的 Agent 进程（测试里临时起的也在内）跟着那条命令算，不另列一条；nodes 是 cluster.snapshot 的
export const ownWaits = nodes => {
  const held = new Set(nodes.filter(n => n.kind === 'job' && n.phase !== 'wait').map(n => n.talk));
  return nodes.filter(n => !(n.kind === 'agent' && /^p\d+$/.test(n.id) && held.has(n.talk)));
};

export const genOf = token => (token ? createHash('sha1').update(String(token)).digest('hex').slice(0, 12) : '');

const EN_NAMES = { '后台命令': 'Background command', '后台任务': 'Background task', '子 Agent': 'Subagent', '盯着': 'Watching', '工作流': 'Workflow' };
// 发给对话的那句，跟着界面语言写
export function resumeText(items, en = false) {
  if (en) return [goOnText(BG_STOPPED, true), ...items.map(it => (it.kind === 'wake' ? `- Due back at ${it.task || 'a set time'} to continue` : `- ${EN_NAMES[it.name] || it.name || 'Background task'}${it.task ? `: ${it.task}` : ''}`)), '', 'First check how far each one got (do not redo finished work), finish what is left, then carry on with the original plan.'].join('\n');
  const lines = items.map(it => (it.kind === 'wake' ? `- 定好 ${it.task || '某个时间'} 回来接着干` : `- ${it.name || '后台任务'}：${it.task || ''}`.replace(/：$/, '')));
  return [BG_STOPPED, ...lines, '', '先查一下做到哪了（做完的别重做），把没做完的接着做完，再照原来的计划往下走。'].join('\n');
}

// file：记录放哪；gen()：现在的对话服务是哪一个（没起来回空）；waitingAll()：{ 对话编号: [{ kind, name, task }] }；send(id, text)：发进那段对话
// pendingWakes()（可选）：{ 对话编号: { at } }，检出后台任务已完成并写入记录但 Agent（如 agy acp）未自动续跑的对话，超时后自动发一句唤醒
export function createBgResume({ file, gen, waitingAll, send, pendingWakes = null, busy = async () => false, lang = async () => 'zh', wakeGraceMs = 15e3, now = Date.now, io = { read: readJson, write: writeJson } }) {
  const isEn = async () => (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';
  const read = () => io.read(file, null);
  const save = j => io.write(file, j);
  // 一圈没走完（打开对话可能要等一会儿）不再起下一圈；forget 与 tick 共用串行锁，防删无痕对话期间被新 tick 读旧盘复活
  let busyTick = null, chain = Promise.resolve();
  const serial = fn => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
  const tick = () => (busyTick ||= serial(step).finally(() => { busyTick = null; }));
  async function step() {
    const g = await gen();
    if (!g) return [];
    const saved = await read(), sent = [];
    // owed：上一圈没发出去的，单独存着接着发，不耽误记新的
    const left = {}, owed = saved?.owed && now() - (saved.owedAt || 0) < MAX_AGE ? saved.owed : {};
    const wakes = saved?.wakes && typeof saved.wakes === 'object' ? { ...saved.wakes } : {};
    for (const [k, t] of Object.entries(wakes)) if (!t || now() - t >= MAX_AGE) delete wakes[k];
    const changed = !!saved?.gen && saved.gen !== g && now() - (saved.at || 0) < MAX_AGE;
    let owedAt = Object.keys(owed).length ? saved.owedAt : 0;
    if (changed || owedAt) {
      if (changed) owedAt = saved.at;
      for (const [id, items] of Object.entries({ ...owed, ...(changed ? saved.chats : {}) })) {
        if (!items?.length) continue;
        left[id] = items;
      }
      // 先记下「这个对话服务已经处理过、还欠哪几段」，每发成一段划掉一段：半路出错、主服务被重启，都不会从头再发一遍
      const note = () => save({ gen: g, at: now(), chats: {}, ...(Object.keys(left).length ? { owed: left, owedAt } : {}), ...(Object.keys(wakes).length ? { wakes } : {}) });
      await note();
      for (const [id, items] of Object.entries({ ...left })) {
        if (!(await send(id, resumeText(items, await isEn())).catch(() => false))) continue;
        sent.push(id); delete left[id];
        await note();
      }
    }
    if (pendingWakes) {
      const pw = await pendingWakes().catch(() => ({}));
      const tNow = now();
      for (const [id, info] of Object.entries(pw || {})) {
        const at = Number(info?.at) || 0;
        if (!at || tNow - at < wakeGraceMs || tNow - at >= MAX_AGE) continue;
        if (wakes[id] === at || sent.includes(id)) continue;
        if (await busy(id).catch(() => true)) continue;
        if (!(await send(id, goOnText(WAKE, await isEn())).catch(() => false))) continue;
        wakes[id] = at;
        sent.push(id);
        await save({ gen: g, at: now(), chats: saved?.chats || {}, ...(Object.keys(left).length ? { owed: left, owedAt } : {}), wakes });
      }
    }
    const chats = {};
    for (const [id, items] of Object.entries(await waitingAll())) {
      const keep = (items || []).filter(it => KINDS.has(it.kind));
      if (keep.length) chats[id] = keep;
    }
    await save({ gen: g, at: now(), chats, ...(Object.keys(left).length ? { owed: left, owedAt } : {}), ...(Object.keys(wakes).length ? { wakes } : {}) });
    return sent;
  }
  function forget(ids) {
    const drop = new Set(ids || []);
    if (!drop.size) return Promise.resolve();
    return serial(async () => {
      const saved = await read();
      if (!saved || typeof saved !== 'object') return;
      let hit = false;
      for (const key of ['chats', 'owed', 'wakes']) {
        const map = saved[key];
        if (!map || typeof map !== 'object') continue;
        for (const id of drop) if (Object.prototype.hasOwnProperty.call(map, id)) { delete map[id]; hit = true; }
      }
      if (!hit) return;
      const next = { gen: saved.gen || '', at: saved.at || now(), chats: saved.chats || {} };
      if (saved.owed && Object.keys(saved.owed).length) { next.owed = saved.owed; if (saved.owedAt) next.owedAt = saved.owedAt; }
      if (saved.wakes && Object.keys(saved.wakes).length) next.wakes = saved.wakes;
      await save(next);
    });
  }
  // keep：不管有没有一圈正在走，都重新记一次现在的
  return { tick, keep: () => serial(step), forget };
}

// 审核、模拟（用户叫起、一直做到做完或喊停）停住了推一句的话；tier 是 core/dev.mjs TEST_TIERS 里那一类
export const tierWatchdogText = (cur, tier = { id: 'tester', name: '模拟', file: 'release-tests.json' }) => [
  `${tier.name}测试还没收尾（${tier.file} 仍在进行中），但当前对话已经停下、后台也没有在跑的任务。`,
  ...(cur?.doing?.length ? [`记录里正在做：${cur.doing.join('、')}`] : []),
  ...(cur?.stopWhen ? [`用户定的停止条件：${cur.stopWhen}。先查到没到：到了就把手上这一项收个尾、运行 \`finish\` 收掉起的东西并回报告；没到接着做。`] : []),
  `请先看 \`node platform/bin/test-log.mjs --tier ${tier.id} show\` 核对进度，立刻在同一轮调用工具接着做下一项（不要只写计划就结束回合）；如果已经做完或用户已经喊停，请运行 \`finish\` 收尾。`,
].join('\n');

// 审核、模拟的看门狗（各类一只）：记录里有 running: true 且记了负责对话（chat），但该对话既不在干活/等确认、也没在等额度、没在等派出去的对话回话（replies）、后台也没挂任何任务，
export function createTierWatchdog({ file, tier, busy, waiting, limited = async () => false, replies = async () => false, send, stallMs = 60e3, cooldownMs = 5 * 60e3, maxNudges = 3, now = Date.now }) {
  let runAt = 0, progress = '', stalledAt = 0, lastNudge = 0, nudges = 0, pending = null;
  const reset = () => { runAt = 0; progress = ''; stalledAt = 0; lastNudge = 0; nudges = 0; };
  const tick = () => (pending ||= step().finally(() => { pending = null; }));
  async function step() {
    let book = null;
    try { book = JSON.parse(await readFile(file, 'utf8').catch(() => 'null') || 'null'); } catch { book = null; }
    const cur = Array.isArray(book?.runs) ? book.runs.find(r => r?.running) : null;
    if (!cur?.chat || now() - (Number(cur.at) || 0) >= MAX_AGE) { reset(); return false; }
    const prog = `${cur.updatedAt || 0}:${(cur.items || []).length}:${(cur.bugs || []).length}:${(cur.doing || []).length}`;
    if (cur.at !== runAt || prog !== progress) {
      if (cur.at !== runAt) lastNudge = 0;
      runAt = cur.at; progress = prog; stalledAt = 0; nudges = 0;
    }
    const id = cur.chat;
    if (await busy(id).catch(() => true) || await waiting(id).catch(() => true) || await limited(id).catch(() => true) || await replies(id).catch(() => true)) {
      stalledAt = 0;
      return false;
    }
    const t = now();
    if (!stalledAt) { stalledAt = t; return false; }
    if (t - stalledAt < stallMs) return false;
    if (nudges >= maxNudges || (lastNudge && t - lastNudge < cooldownMs)) return false;
    if (await send(id, tierWatchdogText(cur, tier)).catch(() => false)) {
      lastNudge = t; stalledAt = 0; nudges++;
      return true;
    }
    return false;
  }
  return { tick };
}
