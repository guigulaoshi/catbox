// 平台的「开发」页后端：统计本仓库未提交改动、未推送 commit、工作树数量、单元测试覆盖率/耗时/各端 E2E 状态，以及平台开发 Todo 清单。
// GET /api/dev → 完整开发状态；POST /api/dev/test → 后台跑一轮带覆盖率的单测；POST /api/dev/e2e → 记一次端到端结果；POST /api/dev/todos → 增删改查开发 Todo。
import { EMPTY_JOB, pushStage } from './button-jobs.mjs';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, rmSync, watch } from 'node:fs';
import { appendFile, copyFile, mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readJson, renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { platformDrive } from './drive.mjs';
import { expandRel, isHiddenDir, sizeOf } from './snapshot-plan.mjs';
import { ARCHIVED, CHAT_MODELS, HISTORY, SETTINGS } from './personal.mjs';
import { runSnapshot } from './snapshot-run.mjs';
import { historyOf, safeId } from '../lib/agent/archive.mjs';
import { applyTarget, belongsToBackupRepo, targetFile, targetStatus } from './backup-target.mjs';
import { EXPORT_REVIEW, listTests, readDurations, readLive, templateTests, coverOf } from './test-plan.mjs';
import { sandboxCsp } from '../lib/csp.mjs';
import { alive, shellDataDir, spawnShell, strayNetPath } from '../lib/os.mjs';
import { jsonFrom } from '../lib/agent/agents.mjs';
import { matchDirectPick, normalizeOptions, normalizeThread, parseTriage } from '../tabs/dev/triage.js';
import { homeDir } from '../lib/home.mjs';
import { releaseStatus } from './release.mjs';
import { RUNTIME_OPEN } from './files.mjs';
import { findManifests } from '../bin/export-oss.mjs';

const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
const normalizeTodo = it => {
  const status = ['todo', 'waiting', 'doing', 'done'].includes(it?.status) ? it.status : (it?.done ? 'done' : 'todo');
  const images = Array.isArray(it?.images) ? it.images.map(String).filter(Boolean) : [];
  const options = normalizeOptions(it?.options);
  const thread = normalizeThread(it?.thread);
  return {
    id: String(it?.id || ''),
    text: String(it?.text || ''),
    status,
    done: status === 'done',
    images,
    at: Number(it?.at || 0),
    startedAt: Number(it?.startedAt || 0),
    doneAt: Number(it?.doneAt || 0),
    // 等别人处理的有期限（waitUntil）：到期自动转成待议要用户了断；waitTimes 是延过几次；到期转成待议的记着原话（overdue）
    ...(status === 'waiting' ? { waitingAt: Number(it?.waitingAt) || Number(it?.at) || 0, waitUntil: Number(it?.waitUntil) || (Number(it?.waitingAt) || Number(it?.at) || 0) + WAIT_DAYS * DAY } : {}),
    ...(Number(it?.waitTimes) > 0 ? { waitTimes: Number(it.waitTimes) } : {}),
    ...(it?.overdue?.text && it?.kind === 'triage' ? { overdue: { text: String(it.overdue.text), waitingAt: Number(it.overdue.waitingAt) || 0 } } : {}),
    // 平台自己报上来的问题（fileProblem）：点选项当场办，不走拍板转待办；title 用来认是不是同一件
    ...(it?.problem?.title && it?.kind === 'triage' ? { problem: { title: String(it.problem.title), times: Number(it.problem.times) || 1, ...(it.problem.ask ? { ask: String(it.problem.ask) } : {}) } } : {}),
    // 点「让 Agent 排查」后留给派发用的内部提示词：只发给 Agent，不写进展示用的 text
    ...(status !== 'done' && it?.problemAsk ? { problemAsk: String(it.problemAsk) } : {}),
    // 待办分两个列表：待办（默认）和待议（要用户拍板，支持选项点击和行内追问）
    ...(it?.kind === 'triage' ? { kind: 'triage' } : {}),
    ...(it?.target ? { target: String(it.target).trim() } : {}),
    // 正在哪段对话里做（只有执行中的留着）
    ...(status === 'doing' && it?.runBy ? { runBy: String(it.runBy) } : {}),
    ...(options.length ? { options } : {}),
    ...(thread.length ? { thread } : {}),
  };
};

// 等别人处理最多等几天（记的时候可以用 waitDays 另定，最长 90 天）；到期后只能再延一次
const DAY = 86400e3;
export const WAIT_DAYS = 7, WAIT_EXTENDS = 1;
const waitDaysOf = v => { const n = Number(v); return n > 0 ? Math.min(90, n) : WAIT_DAYS; };
// 到期转成待议的：正文是平台写的「已经等了 N 天，要怎么了结」。不再按到期办的时候换回原话，去掉那几个选项
const clearOverdue = it => { if (it.overdue) { it.text = it.overdue.text; delete it.overdue; delete it.options; } };
const overdueOptions = times => normalizeOptions([
  { key: 'a', label: '现在解决：查对方回了没有，能了结就了结，没回就催或换个办法', rec: true, reason: '转成待办，点「执行」就去做' },
  { key: 'b', label: '不等了，丢弃', reason: '当场从列表拿掉，算已完成' },
  ...(times < WAIT_EXTENDS ? [{ key: 'c', label: `再等 ${WAIT_DAYS} 天`, reason: '只能延这一次，再到期就得二选一' }] : []),
]);

// 平台报上来的问题怎么办：花不花额度去查由用户点
const problemOptions = () => normalizeOptions([
  { key: 'a', label: '让 Agent 排查', reason: '马上发进对话，会用你的 Agent 额度' },
  { key: 'b', label: '忽略', reason: '当场从列表拿掉，算已完成' },
]);
const clearProblem = it => { if (it.problem) { delete it.problem; delete it.options; } };

// 手写（别的 Agent 应用里直接改文件）的待办：顶层写成数组也认；漏了 id 的按内容算一个（同样内容的加 -2），不悄悄丢掉
const todoItemsOf = book => (Array.isArray(book) ? book : Array.isArray(book?.items) ? book.items : null);
const todoList = raw => {
  const list = raw.map(normalizeTodo).filter(x => x.text), taken = new Set();
  for (const x of list) {
    const stem = x.id || `t${createHash('sha1').update(x.text).digest('hex').slice(0, 10)}`;
    let id = stem;
    for (let i = 2; taken.has(id); i++) id = `${stem}-${i}`;
    taken.add(id); x.id = id;
  }
  return list;
};

const KEEP_RUNS = 30;
const COMMIT_DIFF_MAX = 240 * 1024;
const COMMIT_FILE_DIFF_MAX = 60 * 1024;
const run = (cmd, args, { cwd, timeout = 15000 } = {}) => new Promise(resolve => execFile(cmd, args, { cwd, timeout, maxBuffer: 16 << 20, windowsHide: true }, (err, stdout) => resolve(err && !stdout ? '' : String(stdout || ''))));
// 读取可能很大的 git diff，达到上限立刻截断并停掉子进程，避免大提交撑爆内存或卡住界面
const runCapped = (cmd, args, { cwd, timeout = 15000, maxBytes = COMMIT_DIFF_MAX } = {}) => new Promise(resolve => {
  const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const chunks = [];
  let got = 0, truncated = false, done = false;
  const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve({ text: Buffer.concat(chunks).toString('utf8'), truncated }); };
  const timer = setTimeout(() => { truncated = true; try { child.kill('SIGTERM'); } catch {} finish(); }, timeout);
  child.stdout.on('data', buf => {
    if (done) return;
    if (got + buf.length > maxBytes) {
      const rest = maxBytes - got;
      if (rest > 0) chunks.push(buf.subarray(0, rest));
      got = maxBytes;
      truncated = true;
      try { child.kill('SIGTERM'); } catch {}
      finish();
      return;
    }
    chunks.push(buf);
    got += buf.length;
  });
  child.on('error', finish);
  child.on('close', finish);
});

function classifyPlatform(name) {
  const s = String(name || '');
  if (/安卓|移动端|手机|android/i.test(s)) return 'android';
  if (/\bios\b|苹果|iphone|ipad/i.test(s)) return 'ios';
  return 'mac';
}

// 解析 node --test --experimental-test-coverage 的输出：总耗时、通过/失败数、各端单测分类、覆盖率总览与每文件覆盖率、每条用例耗时
export function parseTestOutput(text = '') {
  const clean = String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const cases = [];
  const tiers = { mac: { pass: 0, fail: 0 }, android: { pass: 0, fail: 0 }, ios: { pass: 0, fail: 0 } };
  let inCov = false;
  let inFailureSummary = false;
  let coverage = null;
  const covFiles = [];
  const dirStack = [];

  for (const line of clean.split('\n')) {
    if (/^[ℹ✖]\s+failing tests:/i.test(line)) { inFailureSummary = true; continue; }
    const m = inFailureSummary ? null : line.match(/^\s*([✔✖])\s+(.+?)\s+\(([\d.]+)\s*(ms|s)\)\s*$/);
    if (m) {
      const ms = m[4] === 's' ? Math.round(Number(m[3]) * 1000) : Math.round(Number(m[3]) * 10) / 10;
      const ok = m[1] === '✔';
      const name = m[2].trim();
      const platform = classifyPlatform(name);
      cases.push({ ok, name, ms, platform });
      tiers[platform][ok ? 'pass' : 'fail']++;
      continue;
    }
    if (/^ℹ\s+start of coverage report/i.test(line)) { inCov = true; continue; }
    if (/^ℹ\s+end of coverage report/i.test(line)) { inCov = false; continue; }
    if (inCov && line.startsWith('ℹ ')) {
      const row = line.slice(2);
      if (/^[-\s]+$/.test(row) || /^\s*file\s*\|/i.test(row)) continue;
      const parts = row.split('|');
      if (parts.length < 4) continue;
      const rawName = parts[0];
      const trimmed = rawName.trim();
      const ln = parts[1].trim(), br = parts[2].trim(), fn = parts[3].trim();
      if (trimmed === 'all files') {
        coverage = { line: Number(ln) || 0, branch: Number(br) || 0, funcs: Number(fn) || 0, files: covFiles };
        continue;
      }
      const indent = rawName.match(/^(\s*)/)[1].length;
      while (dirStack.length && dirStack[dirStack.length - 1].indent >= indent) dirStack.pop();
      if (!ln) {
        dirStack.push({ indent, name: trimmed });
      } else {
        const full = [...dirStack.map(d => d.name), trimmed].join('/');
        covFiles.push({ file: full, line: Number(ln) || 0, branch: Number(br) || 0, funcs: Number(fn) || 0 });
      }
    }
  }
  const num = re => { const m = clean.match(re); return m ? Number(m[1]) : null; };
  const pass = num(/^ℹ\s+pass\s+(\d+)/m) ?? cases.filter(c => c.ok).length;
  const fail = num(/^ℹ\s+fail\s+(\d+)/m) ?? cases.filter(c => !c.ok).length;
  const durationMs = Math.round(num(/^ℹ\s+duration_ms\s+([\d.]+)/m) ?? cases.reduce((t, c) => t + c.ms, 0));
  cases.sort((a, b) => b.ms - a.ms);
  covFiles.sort((a, b) => a.line - b.line);
  return { ok: fail === 0 && pass > 0, pass, fail, durationMs, coverage, tiers, cases };
}

function sumNumstat(out) {
  let added = 0, deleted = 0;
  const byFile = new Map();
  for (const line of String(out || '').split('\n')) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (!m) continue;
    const a = m[1] === '-' ? 0 : Number(m[1]), d = m[2] === '-' ? 0 : Number(m[2]);
    added += a; deleted += d;
    const prev = byFile.get(m[3]) || { added: 0, deleted: 0 };
    byFile.set(m[3], { added: prev.added + a, deleted: prev.deleted + d });
  }
  return { added, deleted, byFile };
}

// 测试分四类，各记一份、测试页一框四排，每类一个技能写怎么跑（skills/<skill>/SKILL.md）：
// 提交、推送是自动跑的脚本（提交：npm test，核心那批两分钟内，合回 main 时自动跑；推送：npm run test:push，全部自动测试，推私有仓库时钩子自动跑）；
// 优化、模拟是用户叫起才跑的 Agent 活，进度用 bin/test-log.mjs 记。
export const TEST_TIERS = [
  { id: 'commit', name: '提交', command: 'npm test', skill: 'catbox-test-commit', file: 'dev-tests.json' },
  { id: 'push', name: '推送', command: 'npm run test:push', skill: 'catbox-test-push', file: 'push-tests.json' },
  { id: 'review', name: '优化', command: 'catbox-test-optimize', skill: 'catbox-test-optimize', file: 'review-tests.json', manual: true },
  { id: 'tester', name: '模拟', command: 'catbox-test-user', skill: 'catbox-test-user', file: 'release-tests.json', manual: true },
  // 只显示在 chat.json 的 tests 里点了名的对话（管导出上线的那段），猫窝的测试框不列
  { id: 'export', name: '导出', command: 'node platform/bin/export-review.mjs', skill: 'catbox-export', file: 'export-tests.json', scoped: true },
];
export const MANUAL_TIERS = TEST_TIERS.filter(t => t.manual);
// 测试记录记在哪：设了 CATBOX_HOME 用它；工作树（<根>/.worktrees/<名>/platform）归主目录；
// 别的跟主服务一样，用这套 CatBox 根目录的 runtime/，没有就 ~/.catbox（导出的仓库克隆在别处跑，不记进这台的主目录）
export function testHome(plat) {
  return homeDir(plat);
}
// 这份代码现在的样子（目录在 Git 里的内容指纹，没提交的改动也算进去）：测完记下，测试页拿它跟现在的比，看测过的是不是现在这份
// 管到的几处（core/test-plan.mjs 的 coverOf）在一棵树里的样子 → 指纹
const stampOf = lines => (lines ? createHash('sha256').update(lines).digest('hex').slice(0, 12) : '');
// 某个提交里的这份代码的指纹：跟工作区的比，看测的是不是就是这个提交
export function commitStamp(dir, ref) {
  try {
    const git = args => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 20000 }).trim();
    const top = git(['rev-parse', '--show-toplevel']), rel = git(['rev-parse', '--show-prefix']).replace(/\/+$/, '');
    return stampOf(git(['-C', top, 'ls-tree', ref, '--', ...coverOf(top, rel)]));
  } catch { return ''; }
}
export function codeStamp(dir) {
  const idx = path.join(os.tmpdir(), `catbox-stamp-${process.pid}-${randomBytes(3).toString('hex')}`);
  try {
    const git = (args, env) => execFileSync('git', args, { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 20000 }).trim();
    const top = git(['rev-parse', '--show-toplevel']);
    // --show-prefix 由 Git 自己按 POSIX 斜杠算相对路径，避免 Windows 上 8.3 短路径与 realpath 长路径对不上
    const rel = git(['rev-parse', '--show-prefix']).replace(/\/+$/, '');
    const env = { GIT_INDEX_FILE: idx };
    git(['-C', top, 'read-tree', 'HEAD'], env);
    const cover = coverOf(top, rel);
    git(['-C', top, 'add', '-A', '--', ...cover], env);
    return stampOf(git(['-C', top, 'ls-tree', git(['-C', top, 'write-tree'], env), '--', ...cover]));
  } catch { return ''; } finally { rmSync(idx, { force: true }); }
}

// 同上，不卡住主服务：主服务里用这个（git add -A 整个平台目录在慢盘、Windows 上要一两秒，同步跑这段时间所有请求都停着）
export async function codeStampAsync(dir) {
  const idx = path.join(os.tmpdir(), `catbox-stamp-${process.pid}-${randomBytes(3).toString('hex')}`);
  const git = (args, env) => new Promise((resolve, reject) => execFile('git', args, { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 20000 }, (e, out) => (e ? reject(e) : resolve(String(out).trim()))));
  try {
    const top = await git(['rev-parse', '--show-toplevel']);
    const rel = (await git(['rev-parse', '--show-prefix'])).replace(/\/+$/, '');
    const env = { GIT_INDEX_FILE: idx };
    await git(['-C', top, 'read-tree', 'HEAD'], env);
    const cover = coverOf(top, rel);
    await git(['-C', top, 'add', '-A', '--', ...cover], env);
    return stampOf(await git(['-C', top, 'ls-tree', await git(['-C', top, 'write-tree'], env), '--', ...cover]));
  } catch { return ''; } finally { await rm(idx, { force: true }).catch(() => {}); }
}

const recordQueues = new Map();
const serialRecord = (file, fn) => {
  const prev = recordQueues.get(file) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  recordQueues.set(file, tail);
  tail.then(() => { if (recordQueues.get(file) === tail) recordQueues.delete(file); });
  return next;
};

export function recordTestRun(file, entry, { keep = KEEP_RUNS } = {}) {
  return serialRecord(file, async () => {
    const book = await readJson(file, { runs: [] });
    const runs = Array.isArray(book?.runs) ? book.runs : [];
    runs.unshift(entry);
    if (runs.length > keep) runs.length = keep;
    await writeJson(file, { runs });
    return runs;
  });
}

export function recordE2eRun(file, entry) {
  return serialRecord(file, async () => {
    const book = await readJson(file, {});
    const p = ['mac', 'android', 'ios'].includes(entry?.platform) ? entry.platform : '';
    if (!p) return book;
    book[p] = {
      at: Number(entry.at) || Date.now(),
      ok: !!entry.ok,
      pass: Number(entry.pass) || 0,
      fail: Number(entry.fail) || 0,
      durationMs: Number(entry.durationMs) || 0,
      target: String(entry.target || ''),
    };
    await writeJson(file, book);
    return book;
  });
}

// 「设置 › 数据」：快照要备的个人数据各有多大（范围见 core/snapshot-plan.mjs）
const CHAT_FILES = ['chat.json', 'AGENTS.md', 'docs', 'tabs', 'schedules.json', 'todos.json', 'todo-assets'];
export async function backupSizes(data, nodes) {
  const sum = async list => { let n = 0; for (const f of list) n += await sizeOf(f); return n; };
  const skip = n => !!(n?.hidden || (n?.dir && isHiddenDir(n.dir)));
  const backed = nodes.filter(n => !skip(n));
  const skippedIds = new Set(nodes.filter(skip).map(n => safeId(n.id)));
  const platform = [
    { name: '对话清单与归档的对话', size: await sum(['roots.json', ARCHIVED].map(f => path.join(data, f))) },
    { name: '你选的设置', size: await sum([...SETTINGS, CHAT_MODELS].map(f => path.join(data, f))) },
    { name: '各对话的上下文、文档、定时、待办', size: await sum(backed.flatMap(n => [...CHAT_FILES.map(f => path.join(n.dir, '.catbox', f)), ...(existsSync(path.join(n.dir, '.git')) ? [] : [path.join(n.dir, 'AGENTS.md')])])) },
  ];
  const names = new Map(backed.map(n => [safeId(n.id), n.name || n.id]));
  // 聊天记录：各对话目录的 .catbox/history/，加上个人数据目录 history/ 里留着的（对话已经没了的；无痕/不备份对话绝不计入或展示）
  const archive = [];
  const places = [...backed.filter(n => n.dir && !n.missing).map(n => [safeId(n.id), historyOf(n.dir)])];
  for (const id of await readdir(path.join(data, HISTORY)).catch(() => [])) if (!skippedIds.has(id) && !places.some(([k]) => k === id)) places.push([id, path.join(data, HISTORY, id)]);
  for (const [id, dir] of places) {
    const months = (await readdir(dir).catch(() => [])).filter(m => /^\d{4}-\d{2}(?:\.tar\.gz)?$/.test(m));
    if (!months.length) continue;
    // root：猫窝这一段的名字是平台给的，页面要照界面语言译（别的对话名是用户内容，不译）
    archive.push({ name: names.get(id) || id, ...(id === 'catbox' && { root: true }), size: await sizeOf(dir), months: new Set(months.map(m => m.slice(0, 7))).size });
  }
  // 对话 .local/ 里声明要备的（backup.keep）
  const chats = [];
  for (const n of backed) {
    const keep = Array.isArray(n.backup?.keep) ? n.backup.keep : [];
    if (!keep.length || !n.dir || !existsSync(n.dir)) continue;
    const parts = [];
    for (const pat of keep) { let size = 0; for (const rel of expandRel(n.dir, pat)) size += await sizeOf(path.join(n.dir, rel)); parts.push({ path: pat, size }); }
    chats.push({ name: n.name || n.id, size: parts.reduce((a, x) => a + x.size, 0), parts: parts.sort((a, b) => b.size - a.size) });
  }
  return { platform, archive, chats };
}

// 开发页拿到的历次测试只要画柱子和一行小结用的几项：每次运行连各测试用例的明细一起给有好几 MB，手机走远程时取一次要很久
const slimRuns = runs => (Array.isArray(runs) ? runs : []).map(r => ({ at: r.at, ok: r.ok, pass: r.pass, fail: r.fail, durationMs: r.durationMs, ...(r.coverage ? { coverage: { line: r.coverage.line } } : {}) }));
// swarm it!：开几段子对话分着做待办。这台机器能同时扛几段：核数和内存（每段约 2 GB）取小，至少 1
export const swarmMax = ({ cpus = os.availableParallelism(), mem = os.totalmem() } = {}) => Math.max(1, Math.min(cpus, Math.floor(mem / 2 ** 31)));

// 推送没成时给人看的原因：去掉 git 自己收尾的几行（failed to push、To <地址>、hint），留最后几行真原因（钩子里哪条测试没过）
export function pushError(text) {
  const lines = String(text || '').split('\n').map(l => l.trimEnd()).filter(l => l.trim() && !/^(error: failed to push|To |hint:|husky|remote:\s*$)/.test(l.trim()));
  let out = lines.slice(-6).join('\n');
  if (out.length > 400) out = '…' + out.slice(-400);
  return out;
}

// 「推送远端」怎么看进度、怎么说错（点按钮时和主服务重启后接回来时共用）
export const pushSpec = { summarize: pushStage, explain: pushError };

export function createDev({ home, dataDir = home, selfDir, catboxDir = selfDir, tree, chat, buttonJobs, agents = null, talks = null, swarmCap = swarmMax, triageDecide = null, triagePollMs = 1000, triageWaitMaxMs = 600000, events = null, schedules = null, tools = null, todoFile = path.join(catboxDir, '.catbox', 'todos.json'), now = Date.now }) {
  const pushJob = () => buttonJobs?.state('push') || EMPTY_JOB;
  // 若按钮推送失败之后已经通过命令行等途径成功推上远端（或本地已无未推送提交），不再继续展示过期的失败红条
  const freshPushJob = (job, { unpushedCount = null, pushes = null } = {}) => {
    if (!job || job.running || job.ok !== false) return job || EMPTY_JOB;
    if (unpushedCount === 0) return EMPTY_JOB;
    const latestPushMs = Array.isArray(pushes) && pushes.length ? Number(pushes[0].at || 0) * 1000 : 0;
    if (latestPushMs && latestPushMs >= Number(job.at || 0)) return EMPTY_JOB;
    return job;
  };
  const testFile = path.join(home, 'dev-tests.json');
  const localBackupSizes = async () => ({ at: Date.now(), ...(await backupSizes(dataDir, await tree.nodes())) });
  const e2eFile = path.join(home, 'dev-e2e.json');
  const uploadsRoot = path.resolve(path.join(home, 'uploads'));
  const testingById = new Map();
  // 正在选定对话里思考回复的待议条目（`${id}:${itemId}` → { sessionId, sessionLabel }）：刷新页面或切设备也能看到「思考中…」
  const triageThinking = new Map();
  // 后台思考失败时的最近报错（`${id}:${itemId}` → 简短原因）：不在静默里消失，下次发送或删除时清掉
  const triageErrors = new Map();
  const safeKey = id => String(id || 'catbox').replace(/[^a-zA-Z0-9._-]/g, '_');
  const testFileOf = id => (!id || id === 'catbox' ? testFile : path.join(home, 'dev-tests', `${safeKey(id)}.json`));

  async function resolveTestSpec(id = 'catbox') {
    if (!id || id === 'catbox') {
      return { id: 'catbox', name: '猫窝', configured: true, builtin: true, command: 'npm test', cwd: selfDir };
    }
    const nodes = (await tree?.nodes?.().catch(() => [])) || [];
    const n = nodes.find(x => x.id === id);
    if (!n) return null;
    // 模板自己配的测试：同一个模板的对话共用一份记录（dev-tests/<模板>.json），跑的是 bin/test.mjs --template，提交、推送两档
    const tt = n.template && templateTests(path.dirname(selfDir)).find(x => x.template === n.template);
    if (tt) return { id: n.id, name: n.name || n.id, configured: true, builtin: false, template: tt.template, templateDir: tt.dir, command: tt.command, cwd: tt.cwd, file: path.join(home, tt.file) };
    if (n.test?.command) {
      return { id: n.id, name: n.name || n.id, configured: true, builtin: false, command: n.test.command, cwd: n.test.cwd || n.dir };
    }
    // 兜底检查项目目录或模板目录是否有带 scripts.test 的 package.json
    for (const dir of [n.dir, n.templateDir].filter(Boolean)) {
      const pkg = await readJson(path.join(dir, 'package.json'), null);
      const t = String(pkg?.scripts?.test || '').trim();
      if (t && !/no test specified/i.test(t)) {
        return { id: n.id, name: n.name || n.id, configured: true, builtin: false, command: 'npm test', cwd: dir };
      }
    }
    return { id: n.id, name: n.name || n.id, configured: false, builtin: false, command: '', cwd: n.dir || '' };
  }

  async function resolveTodoTarget(id = '') {
    if (!id || id === 'catbox') return { id: 'catbox', name: '猫窝', dir: catboxDir, file: todoFile };
    const nodes = (await tree?.nodes?.().catch(() => [])) || [];
    const n = nodes.find(x => x.id === id);
    if (!n?.dir) return null;
    return { id: n.id, name: n.name || n.id, dir: n.dir, file: path.join(n.dir, '.catbox', 'todos.json') };
  }

  async function readTodos(id = '') {
    const t = await resolveTodoTarget(id);
    if (!t) return [];
    const book = await readJson(t.file, { items: [] });
    return todoList(todoItemsOf(book) || []);
  }

  // 要改、要写回的读法：文件在但读不懂（手改坏了）就停下，不拿新的一条盖掉原来全部的待办（连带把它们的图当没人用删掉）
  const REMOVED_MAX = 20, REMOVED_MS = 24 * 3600e3;
  async function readRemoved(t) {
    const book = await readJson(t.file, null).catch(() => null);
    return (Array.isArray(book?.removed) ? book.removed : []).filter(x => x?.id && x.text && now() - (Number(x.removedAt) || 0) < REMOVED_MS).slice(0, REMOVED_MAX);
  }
  async function readTodosToWrite(t) {
    // 没有这个文件才算空；读不出来（没权限、被占着）就停下，不拿新的一条盖掉原来全部的
    const raw = await readFile(t.file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw new Error('这段对话的待办文件暂时读不了，稍后再试'); });
    if (!raw.trim()) return [];
    let book = null; try { book = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { /* 下面报 */ }
    if (!todoItemsOf(book)) throw new Error('这段对话的待办文件坏了，先修好再改');
    return todoList(todoItemsOf(book));
  }

  async function readScopeTodos(scopeId = 'catbox') {
    const out = [];
    const seenFiles = new Set();
    const broken = [];
    const pushTarget = async (id, name, file) => {
      const key = path.resolve(file);
      if (seenFiles.has(key)) return;
      seenFiles.add(key);
      // 读不懂的（手改坏了）报出名字，页面上说一声，不当成没有待办
      if (await todosBroken(file)) broken.push({ id, name });
      const book = await readJson(file, { items: [] });
      for (const it of todoList(todoItemsOf(book) || [])) {
        const tkey = `${id}:${it.id}`;
        const thinking = triageThinking.get(tkey);
        const thinkError = triageErrors.get(tkey);
        out.push({ ...it, owner: id, ownerName: name, ownerPath: pathOf(id), ...(thinking ? { thinking } : {}), ...(thinkError ? { thinkError } : {}) });
      }
    };
    const isRoot = !scopeId || scopeId === 'catbox';
    const nodes = (await tree?.nodes?.().catch(() => [])) || [];
    // 待办所在项目在这一层下面的层级名（「生活 › 里斯本之旅」）：本层自己的为空
    const names = new Map(nodes.filter(n => n?.id).map(n => [n.id, n.name || n.id]));
    const pathOf = id => {
      if (id === scopeId || id === 'catbox') return [];
      const out = [];
      for (let i = id.indexOf('.'); ; i = id.indexOf('.', i + 1)) {
        const pre = i < 0 ? id : id.slice(0, i);
        if (isRoot || pre.length > scopeId.length) if (names.has(pre)) out.push(names.get(pre));
        if (i < 0) break;
      }
      return out;
    };
    if (isRoot) await pushTarget('catbox', '猫窝', todoFile);
    for (const n of nodes) {
      if (!n?.id || n.id === 'catbox' || n.missing || !n.dir) continue;
      if (!isRoot && n.id !== scopeId && !n.id.startsWith(`${scopeId}.`)) continue;
      await pushTarget(n.id, n.name || n.id, path.join(n.dir, '.catbox', 'todos.json'));
    }
    out.sort((a, b) => (b.at || 0) - (a.at || 0));
    out.broken = broken;
    return out;
  }
  async function todosBroken(file) {
    const raw = await readFile(file, 'utf8').catch(() => '');
    if (!raw.trim()) return false;
    try { return !todoItemsOf(JSON.parse(raw.replace(/^\uFEFF/, ''))); } catch { return true; }
  }
  const readAllTodos = () => readScopeTodos('catbox');

  // 配图持久化：对话目录外的（临时 uploads 3 天自动清理、桌面截图会被删）和对话 .local/ 里的拷进本对话 .catbox/todo-assets/。
  // 新配的图哪一张用不了就报出来、整条不存，不悄悄丢；had 是这一条原来就配着的，图已经没了的照旧拿掉
  async function persistImages(targetDir, rawImages, had = []) {
    const list = Array.isArray(rawImages) ? rawImages.map(s => String(s || '').trim()).filter(Boolean) : [];
    const out = [], picks = [];
    const assetsDir = path.join(targetDir, '.catbox', 'todo-assets');
    const targetReal = await realpath(targetDir).catch(() => path.resolve(targetDir));
    const homeReal = await realpath(home).catch(() => path.resolve(home));
    const dirs = [targetDir, ...((await tree?.nodes?.().catch(() => [])) || []).map(n => n?.dir)].filter(Boolean);
    const chatReals = await Promise.all(dirs.map(d => realpath(d).catch(() => path.resolve(d))));
    const within = (top, f) => f.startsWith(`${top}${path.sep}`);
    // 运行目录只放行看得到的那几处；对话目录放在运行目录里的（自包含安装）不算
    const shut = f => within(homeReal, f) && !RUNTIME_OPEN.has(path.relative(homeReal, f).split(path.sep)[0]) && !chatReals.some(d => !within(d, homeReal) && d !== homeReal && within(d, f));
    for (const raw of list) {
      const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(targetDir, raw);
      const stray = strayNetPath(resolved, [home, ...dirs]);
      const real = stray ? '' : await realpath(resolved).catch(() => ''), info = real ? await stat(real).catch(() => null) : null;
      const norm = real.split(path.sep).join('/');
      const why = stray ? '这张图在不给看的目录里，不能当配图' : !info?.isFile() ? '没找到这张配图' : !IMG_MIME[path.extname(resolved).toLowerCase()] || !IMG_MIME[path.extname(real).toLowerCase()] ? '配图只能是图片文件'
        : /(^|\/)(\.ssh|\.gnupg|signing)(\/|$)/i.test(norm) || shut(real) ? '这张图在不给看的目录里，不能当配图' : '';
      if (why && had.includes(raw)) continue;
      if (why) throw new Error(why);
      const copy = !within(targetReal, real) || PRIVATE_DIR.test(path.relative(targetReal, real).split(path.sep).join('/'));
      if (copy && info.size > 30 * 1048576) throw new Error('配图太大（最多 30 MB）');
      picks.push({ real, copy });
    }
    for (const { real, copy } of picks) {
      if (copy) {
        await mkdir(assetsDir, { recursive: true });
        const name = `${Date.now()}-${randomBytes(2).toString('hex')}-${path.basename(real)}`;
        const dest = path.join(assetsDir, name);
        await copyFile(real, dest);
        out.push(path.relative(targetDir, dest).split(path.sep).join('/'));
      } else {
        out.push(path.relative(targetReal, real).split(path.sep).join('/'));
      }
    }
    return out;
  }

  // 待办删了、清掉了、换了图：它拷进 todo-assets 的图没人用了就删，不越积越多（还跟着进备份）
  async function sweepAssets(dir, items) {
    const assetsDir = path.join(dir, '.catbox', 'todo-assets');
    const names = await readdir(assetsDir).catch(() => null);
    if (!names) return;
    const used = new Set(items.flatMap(it => it.images || []).map(img => path.resolve(dir, img)));
    for (const n of names) { const f = path.join(assetsDir, n); if (!used.has(f)) await rm(f, { force: true }).catch(() => {}); }
  }

  // 跟 /raw 一样：按真实路径算（软链指到外面的不给），对话里的 .local（模板放钥匙和本机数据的地方）、.ssh 这类不给
  const PRIVATE_DIR = /(^|\/)(\.local|\.ssh|\.gnupg)(\/|$)/;
  async function resolveImagePath(target, raw) {
    if (!target || !raw) return '';
    const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(target.dir, raw);
    if (strayNetPath(resolved, [target.dir, uploadsRoot])) return '';
    const real = await realpath(resolved).catch(() => '');
    if (!real || !IMG_MIME[path.extname(real).toLowerCase()]) return '';
    const under = async dir => { const top = await realpath(dir).catch(() => ''); return top && real.startsWith(`${top}${path.sep}`) ? top : ''; };
    const top = await under(target.dir);
    if (top ? PRIVATE_DIR.test(path.relative(top, real).split(path.sep).join('/')) : !(await under(uploadsRoot))) return '';
    const ok = await stat(real).then(s => s.isFile(), () => false);
    return ok ? real : '';
  }

  // 待办是一棵树：各项目只记自己的，上级页面汇总自己和下级的。从下级对话往上级记的（带 from），照样记回下级自己
  const isUnder = (child, parent) => child !== parent && (parent === 'catbox' || child.startsWith(`${parent}.`));
  // 改待办排着队来：读、改、写回之间不让别的插进来，同时记几条不互相盖掉
  let todoQueue = Promise.resolve();
  const inLine = fn => (todoQueue = todoQueue.catch(() => {}).then(fn));
  const mutateTodo = payload => inLine(() => mutateTodoNow(payload));
  // 接口进来的先验：什么都没改却回成功，记的人（Agent 多半是照技能拼的请求）会以为记下了、勾掉了
  const TODO_ACTIONS = ['add', 'status', 'toggle', 'kind', 'target', 'edit', 'remove', 'restore', 'clearDone'];
  async function todoRefusal(b) {
    const act = String(b?.action || '');
    if (!TODO_ACTIONS.includes(act)) return [400, '不认识的待办操作'];
    if ((act === 'add' || (act === 'edit' && !Array.isArray(b?.images))) && !String(b?.text || '').trim()) return [400, '待办内容是空的'];
    if (act === 'status' && b?.status && !['todo', 'waiting', 'doing', 'done'].includes(String(b.status))) return [400, '不认识的待办状态'];
    if (act !== 'status' && act !== 'edit') return null;
    const t = await resolveTodoTarget(String(b?.id || 'catbox'));
    const itemId = b?.itemId || (b?.id !== t?.id ? b?.id : '');
    return t && !(await readTodosToWrite(t)).some(x => x.id === itemId) ? [404, '这条待办已经不在了'] : null;
  }
  async function mutateTodoNow(payload = {}) {
    let id = String(payload?.id || 'catbox');
    const from = String(payload?.from || '').trim();
    if (payload?.action === 'add' && from && isUnder(from, id) && await resolveTodoTarget(from)) id = from;
    const t = await resolveTodoTarget(id);
    if (!t) return null;
    const items = await readTodosToWrite(t);
    // 刚删的留一份（连贴图）：页面上能撤销；放一天、最多 20 条，过了图才清掉
    let removed = await readRemoved(t);
    const act = String(payload?.action || '');
    if (act === 'add') {
      const text = String(payload?.text || '').trim();
      if (text) {
        const images = await persistImages(t.dir, payload?.images);
        const tgt = String(payload?.target || '').trim();
        const target = tgt && tgt !== id && await resolveTodoTarget(tgt) ? tgt : '';
        const initStatus = payload?.status === 'waiting' ? 'waiting' : 'todo';
        const ts = now();
        items.unshift(normalizeTodo({ id: `t_${randomBytes(4).toString('hex')}`, text, status: initStatus, images, at: ts, ...(initStatus === 'waiting' ? { waitingAt: ts, waitUntil: ts + waitDaysOf(payload?.waitDays) * DAY } : {}), kind: initStatus === 'waiting' ? undefined : payload?.kind, target, options: payload?.options }));
      }
    } else if (act === 'status' || act === 'toggle') {
      const targetItem = payload?.itemId || (payload?.id !== id ? payload?.id : '');
      const it = items.find(x => x.id === targetItem);
      if (it) {
        let next = String(payload?.status || '');
        if (!['todo', 'waiting', 'doing', 'done'].includes(next)) {
          next = typeof payload?.done === 'boolean' ? (payload.done ? 'done' : 'todo') : (it.status === 'done' ? 'todo' : 'done');
        }
        if (next === 'doing') {
          if (it.kind === 'triage') throw Object.assign(new Error('这条待议需要先拍板，才能开始执行'), { status: 400 });
          // Agent 自己开工时标的：带 from 就记下是哪段对话在做，没带的照选定的执行对话算
          const by = from && await resolveTodoTarget(from) ? from : it.target && await resolveTodoTarget(it.target) ? it.target : id;
          if (it.status === 'doing' && it.runBy && it.runBy !== by) throw Object.assign(new Error(`这条待办已经在「${it.runBy}」里做了`), { status: 409 });
          it.status = 'doing';
          it.done = false;
          it.startedAt = now(); it.runBy = by; delete it.waitingAt; delete it.waitUntil; delete it.waitTimes; delete it.kind; delete it.options;
        } else {
          if (it.problem) { clearProblem(it); delete it.kind; }
          // 到期转成待议的，挪去别处时换回原话；又放回去等就算延过一次
          const late = it.overdue, waited = (it.waitTimes || 0) + 1;
          if (late) { clearOverdue(it); delete it.kind; }
          it.status = next;
          it.done = next === 'done';
          delete it.runBy;
          if (next !== 'waiting') { delete it.waitUntil; delete it.waitTimes; }
          if (next === 'waiting') { it.waitingAt = now(); it.waitUntil = now() + waitDaysOf(payload?.waitDays) * DAY; it.startedAt = 0; delete it.waitTimes; delete it.kind; delete it.options; if (late) { it.waitingAt = late.waitingAt || now(); it.waitTimes = waited; } }
          if (next === 'done') { it.doneAt = now(); delete it.waitingAt; }
          if (next === 'todo') { it.startedAt = 0; it.doneAt = 0; delete it.waitingAt; }
        }
      }
    } else if (act === 'kind') {
      // 在「待办 / 待议」之间挪
      const it = items.find(x => x.id === payload?.itemId);
      if (it) { if (payload?.kind === 'triage') it.kind = 'triage'; else { clearOverdue(it); clearProblem(it); delete it.waitTimes; delete it.kind; } }
    } else if (act === 'target') {
      // 选定这条待办在哪个对话里执行 / 思考
      const it = items.find(x => x.id === payload?.itemId);
      if (it) {
        const next = String(payload?.target || '').trim();
        if (next && next !== id && await resolveTodoTarget(next)) it.target = next;
        else delete it.target;
      }
    } else if (act === 'edit') {
      const targetItem = payload?.itemId || (payload?.id !== id ? payload?.id : '');
      const it = items.find(x => x.id === targetItem);
      const text = String(payload?.text || '').trim();
      if (it && text) { if (it.overdue) { clearOverdue(it); delete it.waitTimes; } it.text = text; }   // 到期的改了正文：照普通待议办
      if (it && Array.isArray(payload?.images)) it.images = await persistImages(t.dir, payload.images, it.images);
    } else if (act === 'remove') {
      const targetItem = payload?.itemId || payload?.id;
      const idx = items.findIndex(x => x.id === targetItem);
      if (idx >= 0) { const [gone] = items.splice(idx, 1); removed = [{ ...gone, removedAt: now(), index: idx }, ...removed.filter(x => x.id !== gone.id)].slice(0, REMOVED_MAX); }
    } else if (act === 'restore') {
      const targetItem = payload?.itemId || payload?.id;
      const i = removed.findIndex(x => x.id === targetItem);
      if (i >= 0 && !items.some(x => x.id === targetItem)) {
        const [{ removedAt, index, ...back }] = removed.splice(i, 1);
        items.splice(Math.min(Number(index) || 0, items.length), 0, normalizeTodo(back));
      }
    } else if (act === 'clearDone') {
      if (payload?.all === true) {
        const targets = [{ id: 'catbox', file: todoFile, dir: catboxDir }];
        const nodes = (await tree?.nodes?.().catch(() => [])) || [];
        for (const n of nodes) if (n?.id && n.id !== 'catbox' && !n.missing && n.dir) targets.push({ id: n.id, file: path.join(n.dir, '.catbox', 'todos.json'), dir: n.dir });
        for (const tg of targets) {
          const book = await readJson(tg.file, { items: [] }), cur = todoItemsOf(book);
          if (!cur?.length) continue;
          const next = todoList(cur).filter(x => x.status !== 'done');
          const keep = await readRemoved(tg);
          if (next.length !== cur.length) { await writeJson(tg.file, keep.length ? { items: next, removed: keep } : { items: next }); if (tg.dir) await sweepAssets(tg.dir, [...next, ...keep]); }
        }
        return readAllTodos();
      }
      for (let i = items.length - 1; i >= 0; i--) if (items[i].status === 'done') items.splice(i, 1);
    }
    await writeJson(t.file, removed.length ? { items, removed } : { items });
    if (act === 'remove' || act === 'clearDone' || act === 'edit') await sweepAssets(t.dir, [...items, ...removed]);
    return items;
  }

  async function chatChoices() {
    const nodes = (await tree?.nodes?.().catch(() => [])) || [];
    const byId = new Map(nodes.filter(n => n?.id).map(n => [n.id, n]));
    const labelOf = n => {
      const parts = [];
      let cur = n;
      for (let i = 0; cur && i < 10; i++) {
        parts.unshift(cur.name || cur.id);
        cur = cur.parent ? byId.get(cur.parent) : null;
      }
      return parts.join(' › ');
    };
    const out = [], seen = new Set();
    const push = (cid, name, label, hidden = false) => { if (seen.has(cid)) return; seen.add(cid); out.push({ id: cid, name, label, ...(hidden ? { hidden: true } : {}) }); };
    const root = byId.get('catbox');
    push('catbox', root?.name || '猫窝', root?.name || '猫窝');
    for (const n of nodes) if (n?.id && !n.missing) push(n.id, n.name || n.id, labelOf(n), !!n.hidden);
    return out;
  }

  function buildTriagePrompt(item, input, mark = '') {
    const lines = mark
      ? [`${mark} 用户在「待办 › 待议」里针对以下条目发起行内小讨论（先只讨论分析，不要动手改代码或执行）：`, `问题：${item.body}`]
      : ['你在帮用户处理一条「待议」待办的行内小讨论。', `问题：${item.body}`];
    if (item.options.length) {
      lines.push('当前选项：');
      for (const o of item.options) lines.push(`- ${o.key}：${o.label}${o.rec ? `（推荐${o.reason ? `：${o.reason}` : ''}）` : ''}`);
    }
    if (item.thread.length > 1) {
      lines.push('前面的讨论：');
      for (const m of item.thread.slice(0, -1)) lines.push(`${m.role === 'ai' ? '助手' : '用户'}：${m.text}`);
    }
    lines.push(
      `用户刚说：${input}`,
      '',
      '请判断用户是否已经拍板：',
      '- 若用户已经给出明确决定（选了某个方案、组合了方案、给出了具体做法或拍板结论）：decided 为 true；todoText 写成一条完整、可直接发给 Agent 执行的中文待办（保留原问题背景并写明最终决定）；reply 用一句简短中文确认。',
      '- 若用户还在追问、表示不确定、想了解取舍或方案细节：decided 为 false；reply 用 1~3 句简短中文直接回答他的疑问；如讨论出了新方案或更清晰的选项，可附上 options 数组（每项 { key, label, rec?, reason? }）。',
      mark
        ? '请在回复末尾附一段 JSON 代码块（平台会自动回写进待办卡片）：\n```json\n{"decided":true|false,"reply":"…","todoText":"…","options":[...]}\n```'
        : '只输出一段 JSON，不要其它文字：{"decided":true|false,"reply":"…","todoText":"…","options":[...]}',
    );
    return lines.join('\n');
  }

  function parseSessionVerdict(raw) {
    const s = String(raw || '').trim();
    if (!s) return { decided: false, reply: '', todoText: '', options: [] };
    const blocks = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
    for (let i = blocks.length - 1; i >= 0; i--) {
      try {
        const j = jsonFrom(blocks[i][1]);
        if (j && typeof j === 'object' && typeof j.decided === 'boolean') {
          const prose = s.slice(0, blocks[i].index).trim();
          return { decided: j.decided, reply: String(j.reply || prose || '').trim(), todoText: String(j.todoText || '').trim(), options: normalizeOptions(j.options) };
        }
      } catch { /* 试下一个 */ }
    }
    try {
      const j = jsonFrom(s);
      if (j && typeof j === 'object' && typeof j.decided === 'boolean') {
        return { decided: j.decided, reply: String(j.reply || '').trim(), todoText: String(j.todoText || '').trim(), options: normalizeOptions(j.options) };
      }
    } catch { /* 没给 JSON：按普通讨论回复展示，留在待议 */ }
    return { decided: false, reply: s.slice(0, 1200), todoText: '', options: [] };
  }

  async function applyTriageVerdict({ id, itemId, t, input, verdict }) {
    const decided = !!verdict?.decided;
    const reply = String(verdict?.reply || '').trim();
    const todoText = String(verdict?.todoText || '').trim();
    const nextOpts = normalizeOptions(verdict?.options);
    return inLine(async () => {
      const items = await readTodosToWrite(t);
      const it = items.find(x => x.id === itemId);
      if (!it) return { status: 200, id, decided, reply, item: null, todos: items };
      if (it.status !== 'todo' || it.kind !== 'triage') return { status: 200, id, decided: it.kind !== 'triage', already: true, reply: '', item: it, todos: items };
      const parsed = parseTriage(it);
      if (reply) it.thread = normalizeThread([...(it.thread || []), { role: 'ai', text: reply, at: now() }]);
      if (decided) {
        const said = it.overdue?.text || '';
        clearOverdue(it); delete it.waitTimes;
        delete it.kind;
        delete it.options;
        it.text = todoText || (said ? `${said}\n已定：${input}` : parsed.body ? `${parsed.body}\n已定：${input}` : `${it.text}\n已定：${input}`);
      } else {
        it.kind = 'triage';
        // 换了一套选项：不再是到期那几个「解决、丢弃、再等」，照普通待议办
        if (nextOpts.length) { if (it.overdue) { clearOverdue(it); delete it.waitTimes; } clearProblem(it); it.options = nextOpts; }
      }
      const removed = await readRemoved(t);
      await writeJson(t.file, removed.length ? { items, removed } : { items });
      return { status: 200, id, decided, reply, item: it, todos: items };
    });
  }

  async function decideWithAgent({ item, input, dir, chatId }) {
    if (triageDecide) return triageDecide({ item, input, dir });
    if (!agents?.ask) throw new Error('没有可用的 Agent');
    // 用选定的那段对话的 Agent、模型和强度
    const agent = await talks?.ownAgent(chatId) || '', tune = (await talks?.ownTunes(chatId))?.[agent];
    const out = await agents.ask(buildTriagePrompt(item, input), { cwd: dir, timeoutMs: 90e3, agent, tune });
    return jsonFrom(out);
  }

  // 在选定对话里等本轮思考完成：若目标对话正在跑上一轮，先等上一轮结束再发，避免排队串回复；
  // 看到我们带标记的那条发出且拿到后续回复后，回写进待办（转待办或继续留在待议）；出错/超时写明原因不静默消失
  async function watchTriageSession({ id, itemId, tkey, sessionId, mark, prompt, alreadySent = true, input, t }) {
    const startedAt = now();
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const phaseOf = async () => {
      const sr = await chat.term('sessions').catch(() => null);
      const sj = sr?.ok ? await sr.json().catch(() => null) : null;
      return (sj?.sessions || []).find(s => s.id === sessionId)?.phase || '';
    };
    let sent = alreadySent, seenAt = 0, lastReply = '', failReason = '';
    const graceMs = Math.min(8000, Math.max(triagePollMs * 3, 200));
    try {
      // 阶段 1：目标对话正在跑上一轮时先等它空下来再发，绝不把上一轮的回复误当成本条待议的回答
      while (!sent && now() - startedAt <= triageWaitMaxMs) {
        const p = await phaseOf();
        if (p === 'ask') { failReason = '选定的对话正在等你回答，先处理完或换一个对话'; break; }
        if (p !== 'run') {
          const ens = await chat.ensure(sessionId, false, { bg: true }).catch(e => ({ ok: false, error: e.message }));
          if (!ens?.ok || ens.kind !== 'chat') {
            failReason = ens?.busy ? '选定的对话正开在 Claude 应用里，没发进去' : '没能发进选定的对话';
            break;
          }
          const r = await chat.term('agent/send', { method: 'POST', id: sessionId, body: { text: prompt } }).catch(() => null);
          if (!r?.ok) { failReason = '没能发进选定的对话'; break; }
          sent = true;
          break;
        }
        await sleep(triagePollMs);
      }
      if (!sent && !failReason) failReason = '等待回应超时，可重试或换一个对话';

      // 阶段 2：等本轮带标记的消息发出并收完最终回复
      while (sent && now() - startedAt <= triageWaitMaxMs) {
        const [phase, snapR] = await Promise.all([
          phaseOf(),
          chat.term('agent/snapshot', { id: sessionId }).catch(() => null),
        ]);
        const snap = snapR?.ok ? await snapR.json().catch(() => null) : null;
        const list = Array.isArray(snap?.items) ? snap.items : [];
        const idx = list.map(x => x?.k === 'me' && String(x.text || '').startsWith(mark)).lastIndexOf(true);
        if (idx >= 0) {
          if (!seenAt) seenAt = now();
          const nextMe = list.findIndex((x, i) => i > idx && x?.k === 'me');
          const after = nextMe >= 0 ? list.slice(idx + 1, nextMe) : list.slice(idx + 1);
          const aiText = after.filter(x => x?.k === 'ai' && x.text).map(x => String(x.text).trim()).filter(Boolean).pop() || '';
          if (aiText) lastReply = aiText;
          if (nextMe >= 0) break;   // 下一条用户消息已进入，本轮必已结束，不再等下一轮或串取下一轮回复
          if ((phase === 'done' || phase === 'idle') && (lastReply || now() - seenAt >= graceMs)) break;
          if (phase === 'ask') { failReason = '选定的对话正在等你回答，先处理完或换一个对话'; break; }
          if (phase === 'error' || phase === 'gone') { if (!lastReply) failReason = '选定的对话出错或已关闭，未收到回应'; break; }
        } else if (snapR?.status === 404 && now() - startedAt > graceMs) {
          failReason = '选定的对话出错或已关闭，未收到回应';
          break;
        }
        await sleep(triagePollMs);
      }

      if (lastReply) {
        triageErrors.delete(tkey);
        await applyTriageVerdict({ id, itemId, t, input, verdict: parseSessionVerdict(lastReply) });
      } else {
        triageErrors.set(tkey, failReason || '等待回应超时，可重试或换一个对话');
      }
    } catch {
      triageErrors.set(tkey, '选定的对话出错或已关闭，未收到回应');
    } finally {
      triageThinking.delete(tkey);
      events?.emit('todos', { id });
      events?.emit('tree');
    }
  }

  // 待议行内小讨论：点选项直接拍板转待办；打字提交在选定的对话里思考，已拍板则转待办、仍在讨论则留在待议并追加回应与选项
  // 平台自己发现的问题（alerts.mjs 报来的）记成一条待议：左栏亮黄点，用户点了才叫 Agent。同一件还没处理的更新那条，不越记越多。记上了回 true
  const fileProblem = ({ id = 'catbox', title = '', text = '', ask = '' }) => inLine(async () => {
    const t = await resolveTodoTarget(id), body = String(text || '').trim();
    if (!t || !body) return false;
    const items = await readTodosToWrite(t), name = String(title || body.split('\n')[0]).trim();
    const had = items.find(x => x.problem?.title === name && x.status === 'todo');
    const it = normalizeTodo({ id: had?.id || `t_${randomBytes(4).toString('hex')}`, text: body, status: 'todo', kind: 'triage', at: now(), options: problemOptions(), problem: { title: name, times: (had?.problem.times || 0) + 1, ...(ask ? { ask } : {}) }, ...(had?.target ? { target: had.target } : {}), ...(had?.thread ? { thread: had.thread } : {}) });
    const removed = await readRemoved(t), next = [it, ...items.filter(x => x !== had)];
    await writeJson(t.file, removed.length ? { items: next, removed } : { items: next });
    events?.emit('todos', { id });
    return true;
  });

  async function replyTriage(payload = {}) {
    const id = String(payload?.id || 'catbox');
    const itemId = String(payload?.itemId || '').trim();
    const pick = String(payload?.pick || '').trim().toUpperCase();
    const pickLabel = String(payload?.pickLabel || '').trim();
    const text = String(payload?.text || '').trim();
    const wantTarget = String(payload?.target || '').trim();
    const isEn = String(payload?.lang || '').trim().toLowerCase() === 'en';
    if (!itemId) return { status: 400, error: '缺少待办编号' };
    if (!pick && !text) return { status: 400, error: '请先选一个选项或输入想法' };
    const tkey = `${id}:${itemId}`;
    if (triageThinking.has(tkey)) return { status: 409, error: '正在思考中，请稍等' };
    let handedOff = false, thinkingLocked = false;
    if (!pick) { triageThinking.set(tkey, { sessionId: wantTarget || id, sessionLabel: '' }); thinkingLocked = true; }
    try {
      const t = await resolveTodoTarget(id);
      if (!t) return { status: 404, error: '没有这段对话' };
      const validTarget = wantTarget && await resolveTodoTarget(wantTarget) ? wantTarget : '';
      triageErrors.delete(tkey);
      // 点选项是拍板：已经拍过（不再是待议）的再点一次什么都不改，不重复记「已定」（网慢时页面没跟上，用户会连点几下）
      if (pick) {
        const cur = (await readTodos(id)).find(x => x.id === itemId);
        if (!cur) return { status: 404, error: '没有这条待办' };
        if (cur.kind !== 'triage') return { status: 200, id, decided: true, already: true };
      }

      // 若要在选定对话里思考，且目标对话正停在「等你回答」，先挡住（不把待议消息误塞进对方提问里）
      if (!pick && !triageDecide && chat) {
        const curList = await readTodos(id);
        const curIt = curList.find(x => x.id === itemId);
        const preSession = validTarget || curIt?.target || id;
        const sr = await chat.term('sessions').catch(() => null);
        const sj = sr?.ok ? await sr.json().catch(() => null) : null;
        const prePhase = (sj?.sessions || []).find(s => s.id === preSession)?.phase || '';
        if (prePhase === 'ask') return { status: 409, id, decided: false, error: '选定的对话正在等你回答，先处理完或换一个对话' };
      }

      const step1 = await inLine(async () => {
        const items = await readTodosToWrite(t);
        const it = items.find(x => x.id === itemId);
        if (!it) return { status: 404, error: '找不到这条待办' };
        if (pick && it.kind !== 'triage') return { status: 200, done: true, decided: true, already: true, reply: '', item: it, todos: items };
        if (it.status !== 'todo') return { status: 400, error: '这条待办已不在待议里' };
        if (validTarget) {
          if (validTarget !== id) it.target = validTarget;
          else delete it.target;
        }
        const sessionId = it.target || id;
        const parsed = parseTriage(it);
        const direct = pick
          ? (parsed.options.find(o => o.key === pick) || (pickLabel ? { key: pick, label: pickLabel } : null))
          : matchDirectPick(text, parsed.options);
        // 平台报上来的问题：点「让 Agent 排查」就是用户同意花额度，马上发；忽略的当场了结
        if (direct && it.problem) {
          if (direct.key === 'A' && it.problem.ask) it.problemAsk = it.problem.ask;
          clearProblem(it); delete it.kind; delete it.thread;
          if (direct.key !== 'A') Object.assign(it, { status: 'done', done: true, doneAt: now() });
          const removed = await readRemoved(t);
          await writeJson(t.file, removed.length ? { items, removed } : { items });
          return { status: 200, done: true, decided: true, reply: '', item: it, todos: items, run: direct.key === 'A' };
        }
        // 等别人处理到期的：丢弃、再等当场照办，不另记一条待办
        if (direct && it.overdue && direct.key !== 'A') {
          it.text = it.overdue.text;
          delete it.kind; delete it.options; delete it.thread;
          if (direct.key === 'C') Object.assign(it, { status: 'waiting', waitingAt: it.overdue.waitingAt, waitUntil: now() + WAIT_DAYS * DAY, waitTimes: (it.waitTimes || 0) + 1 });
          else Object.assign(it, { status: 'done', done: true, doneAt: now() });
          delete it.overdue;
          const removed = await readRemoved(t);
          await writeJson(t.file, removed.length ? { items, removed } : { items });
          return { status: 200, done: true, decided: true, reply: '', item: it, todos: items };
        }
        if (direct) {
          const decLine = `${direct.key} ${direct.label}`.trim();
          const thread = normalizeThread([...(it.thread || []), { role: 'user', text: isEn ? `Pick ${direct.key}: ${direct.label}` : `选 ${direct.key}：${direct.label}`, at: now() }]);
          const said = it.overdue ? it.overdue.text : parsed.body;
          it.text = said ? `${said}\n${isEn ? 'Decided: ' : '已定：'}${decLine}` : `${isEn ? 'Decided: ' : '已定：'}${decLine}`;
          it.thread = thread;
          delete it.overdue; delete it.waitTimes;
          delete it.kind;
          delete it.options;
          const removed = await readRemoved(t);
          await writeJson(t.file, removed.length ? { items, removed } : { items });
          return { status: 200, done: true, decided: true, reply: '', item: it, todos: items };
        }
        it.kind = 'triage';
        it.thread = normalizeThread([...(it.thread || []), { role: 'user', text, at: now() }]);
        const removed = await readRemoved(t);
        await writeJson(t.file, removed.length ? { items, removed } : { items });
        return {
          status: 200,
          done: false,
          sessionId,
          snapshot: { body: parsed.body, rawText: it.text, options: parsed.options, thread: [...it.thread] },
        };
      });
      if (step1.error) return step1;
      if (step1.done) {
        if (step1.already) return { status: 200, id, decided: true, already: true };
        events?.emit('todos', { id });
        events?.emit('tree');
        if (step1.run) { const r = await runTodos({ id, itemIds: [itemId] }); return r.error ? { status: r.status, id, error: r.error, todos: r.todos } : { status: 200, id, decided: true, reply: '', todos: r.todos }; }
        return { status: 200, id, decided: true, reply: step1.reply, item: step1.item, todos: step1.todos };
      }
      const sessionId = step1.sessionId || id;
      const choices = await chatChoices();
      const sessionLabel = choices.find(c => c.id === sessionId)?.name || sessionId;

      // 选定了对话且对话服务可用（且未注入单测桩）：发进那个选定的对话里思考，不阻塞 HTTP，完成后由后台监听回写
      if (!triageDecide && chat) {
        const ens = await chat.ensure(sessionId, false, { bg: true }).catch(e => ({ ok: false, error: e.message }));
        if (!ens?.ok || ens.kind !== 'chat') {
          events?.emit('todos', { id });
          return { status: 502, id, decided: false, error: ens?.busy ? '选定的对话正开在 Claude 应用里，没发进去' : `对话打不开：${ens?.error || ens?.kind || ens?.status || ''}`.replace(/：$/, '') };
        }
        const sr = await chat.term('sessions').catch(() => null);
        const sj = sr?.ok ? await sr.json().catch(() => null) : null;
        const curPhase = (sj?.sessions || []).find(s => s.id === sessionId)?.phase || '';
        if (curPhase === 'ask') {
          events?.emit('todos', { id });
          return { status: 409, id, decided: false, error: '选定的对话正在等你回答，先处理完或换一个对话' };
        }
        const tag = randomBytes(3).toString('hex');
        const mark = `【待议讨论 #${tag}】`;
        const prompt = buildTriagePrompt(step1.snapshot, text, mark);
        const info = { sessionId, sessionLabel };
        triageThinking.set(tkey, info);
        thinkingLocked = true;
        events?.emit('todos', { id });
        let alreadySent = false;
        if (curPhase !== 'run') {
          const sent = await chat.term('agent/send', { method: 'POST', id: sessionId, body: { text: prompt } }).catch(() => null);
          if (!sent?.ok) {
            events?.emit('todos', { id });
            return { status: 502, id, decided: false, error: '没能发进选定的对话' };
          }
          alreadySent = true;
        }
        handedOff = true;
        void watchTriageSession({ id, itemId, tkey, sessionId, mark, prompt, alreadySent, input: text, t });
        return { status: 200, id, pending: true, thinking: info, sessionId, sessionLabel };
      }

      triageThinking.set(tkey, { sessionId, sessionLabel });
      thinkingLocked = true;
      events?.emit('todos', { id });
      let verdict;
      try {
        verdict = await decideWithAgent({ item: step1.snapshot, input: text, dir: t.dir, chatId: sessionId });
      } catch (e) {
        console.error(`待议思考失败：${e?.message || e}`);
        events?.emit('todos', { id });
        return { status: 502, id, decided: false, error: '暂时连不上 Agent，可点「转待办」手动确认' };
      }
      const step3 = await applyTriageVerdict({ id, itemId, t, input: text, verdict });
      events?.emit('todos', { id });
      events?.emit('tree');
      return step3;
    } finally {
      if (thinkingLocked && !handedOff) triageThinking.delete(tkey);
    }
  }

  // swarm it!：在这些待办关联的对话下面新开 n 段子对话（用那段对话的模型），把待办平均分给它们，照常执行。
  // 关联的对话：选的待办都指向同一段（target，没选就是它所在的对话）用它，不然用待办页所在的那段
  const swarming = new Set();
  async function swarmTodos(payload = {}) {
    const scope = String(payload?.id || 'catbox');
    const picks = (Array.isArray(payload?.items) ? payload.items : []).map(x => ({ owner: String(x?.owner || ''), id: String(x?.id || '') })).filter(x => x.owner && x.id);
    if (!tree?.add) return { status: 500, error: '建不了子对话' };
    // 创建子对话前先原子校验并占位，防止并发重复开空子对话
    const claimed = [];
    const { found, taken } = await inLine(async () => {
      const found = [], seen = new Set();
      let taken = false;
      for (const p of picks) {
        const key = `${p.owner}:${p.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (swarming.has(key)) { taken = true; continue; }
        const t = await resolveTodoTarget(p.owner);
        const list = t ? await readTodosToWrite(t) : [];
        const it = list.find(x => x.id === p.id && x.status === 'todo' && x.kind !== 'triage');
        taken ||= list.some(x => x.id === p.id && x.status === 'doing');
        if (it) {
          swarming.add(key);
          claimed.push(key);
          found.push({ ...p, key, prevTarget: it.target || '', target: it.target && await resolveTodoTarget(it.target) ? it.target : p.owner });
        }
      }
      return { found, taken };
    });
    if (!found.length) return { status: 400, error: taken ? '选的待办已经在做了' : '请先选择待办' };
    const n = Math.max(1, Math.min(Math.round(Number(payload?.n) || 1), swarmCap(), found.length));
    const targets = new Set(found.map(x => x.target));
    const parent = targets.size === 1 ? [...targets][0] : scope;
    const kids = [];
    const cleanupKids = async list => {
      for (const kid of list) await tree.remove?.(kid, { purge: true }).catch(() => {});
    };
    try {
      // 编号接着这段下面已有的「并行 k」往后排，名字不重
      const had = ((await tree.nodes?.().catch(() => [])) || []).filter(x => x.parent === parent).map(x => Number(/^并行 (\d+)$/.exec(x.name || '')?.[1]) || 0);
      const base = Math.max(0, ...had);
      for (let k = base + 1; k <= base + n; k++) {
        const kid = await tree.add({ parent, name: `并行 ${k}` });
        try { await talks?.born(kid); } catch { /* 第一次打开时再沿用上级的 */ }
        kids.push(kid);
      }
      // 原子校验并分配 target：若期间有待办被外部抢占，只给仍可执行的分配并清理空子对话
      const { assigned, usedKids } = await inLine(async () => {
        const byOwner = new Map(), assigned = [], usedKids = new Set();
        for (const x of found) {
          if (!byOwner.has(x.owner)) byOwner.set(x.owner, []);
          byOwner.get(x.owner).push(x);
        }
        let slot = 0;
        for (const [owner, list] of byOwner) {
          const t = await resolveTodoTarget(owner);
          if (!t) continue;
          const items = await readTodosToWrite(t);
          let changed = false;
          for (const x of list) {
            const it = items.find(y => y.id === x.id && y.status === 'todo' && y.kind !== 'triage');
            if (!it) continue;
            const kid = kids[slot++ % kids.length];
            it.target = kid;
            usedKids.add(kid);
            assigned.push({ ...x, kid });
            changed = true;
          }
          if (changed) {
            const removed = await readRemoved(t);
            await writeJson(t.file, removed.length ? { items, removed } : { items });
          }
        }
        return { assigned, usedKids };
      });
      const unusedKids = kids.filter(k => !usedKids.has(k));
      if (unusedKids.length) await cleanupKids(unusedKids);
      const activeKids = kids.filter(k => usedKids.has(k));
      if (!assigned.length) {
        events?.emit('tree');
        return { status: 400, error: '选的待办已经在做了' };
      }
      const byOwner = new Map();
      for (const x of assigned) { if (!byOwner.has(x.owner)) byOwner.set(x.owner, []); byOwner.get(x.owner).push(x.id); }
      const errs = [];
      for (const [owner, itemIds] of byOwner) { const r = await runTodos({ id: owner, itemIds }); if (r?.error) errs.push(r.error); }
      events?.emit('tree');
      return { status: errs.length ? 502 : 200, chats: activeKids, parent, ...(errs.length ? { error: [...new Set(errs)].join('；') } : {}) };
    } catch (e) {
      await cleanupKids(kids);
      events?.emit('tree');
      throw e;
    } finally {
      for (const key of claimed) swarming.delete(key);
    }
  }

  async function runTodos(payload = {}) {
    const id = String(payload?.id || 'catbox');
    const t = await resolveTodoTarget(id);
    if (!t) return { status: 404, error: '没有这段对话' };
    const want = new Set((Array.isArray(payload?.itemIds) ? payload.itemIds : []).map(String));
    const { items, chosen } = await inLine(async () => {
      const items = await readTodosToWrite(t);
      const chosen = items.filter(x => want.has(x.id) && x.status === 'todo' && x.kind !== 'triage');
      if (chosen.length) {
        const ts = now();
        // runBy：发给哪段对话去做（待办页在执行中那行写出来）
        for (const it of chosen) { it.status = 'doing'; it.done = false; it.startedAt = ts; it.runBy = it.target && await resolveTodoTarget(it.target) ? it.target : id; }
        const removed = await readRemoved(t);
        await writeJson(t.file, removed.length ? { items, removed } : { items });
      }
      return { items, chosen };
    });
    if (!chosen.length) return { status: 400, error: items.some(x => want.has(x.id) && x.status === 'doing') ? '选的待办已经在做了' : '请先选择待办' };
    // 标成执行中就告诉各页：发进对话要先把对话打开，对话在忙时要等一阵，不能等发完才变
    events?.emit('todos', { id });

    const rollbackIds = async (badIds, why) => {
      const bad = new Set(badIds);
      const cur = await inLine(async () => {
        const cur = await readTodosToWrite(t);
        const back = cur.filter(it => bad.has(it.id) && it.status === 'doing');
        for (const it of back) { it.status = 'todo'; it.startedAt = 0; delete it.runBy; }
        // 一条都找不着（这段对话中途归档、移走了）：不写，免得在旧位置又建出一个目录
        if (!back.length) return cur;
        const removed = await readRemoved(t);
        await writeJson(t.file, removed.length ? { items: cur, removed } : { items: cur });
        return cur;
      });
      events?.emit('todos', { id });
      return { status: 502, error: why, todos: cur };
    };

    if (!chat) return rollbackIds(chosen.map(x => x.id), '对话服务没起来');
    // 按每条待办选定的执行对话分组派发（未单独选则发给待办所在对话），完成后仍回写原待办文件
    const bySession = new Map();
    for (const it of chosen) {
      const execId = it.runBy || id;
      if (!bySession.has(execId)) bySession.set(execId, []);
      bySession.get(execId).push(it);
    }
    const failed = [], errs = [];
    for (const [execId, group] of bySession) {
      const lines = [`【执行待办（共 ${group.length} 项）】用户从「任务」页面勾选了以下事项，请按顺序逐项完成：`, ''];
      group.forEach((it, idx) => {
        const body = it.problemAsk ? `${it.text}\n\n${it.problemAsk}` : it.text;
        lines.push(`${idx + 1}. [${it.id}] ${body}`);
        for (const img of it.images || []) {
          const abs = path.isAbsolute(img) ? img : path.resolve(t.dir, img);
          lines.push(`   （配图：${abs}）`);
        }
      });
      lines.push(
        '',
        `每完成一项，请立刻把该项标为已完成：POST http://127.0.0.1:${process.env.CATBOX_PORT || 4500}/api/dev/todos（带请求头 X-Catbox: 1，body：{"id":"${id}","action":"status","itemId":"<项id>","status":"done"}），或直接更新 ${t.file} 中对应条目的 status 为 "done"。`,
      );
      const r = await chat.ensure(execId).catch(e => ({ ok: false, error: e.message }));
      if (!r.ok || r.kind !== 'chat') {
        failed.push(...group.map(x => x.id));
        errs.push(r.busy ? '这段对话正开在 Claude 应用里，没发进去' : `对话打不开：${r.error || r.kind || r.status || ''}`.replace(/：$/, ''));
        continue;
      }
      const sent = await chat.term('agent/send', { method: 'POST', id: execId, body: { text: lines.join('\n') } }).catch(() => null);
      if (!sent?.ok) {
        failed.push(...group.map(x => x.id));
        errs.push('没能发进对话');
      }
    }
    if (failed.length) return rollbackIds(failed, errs.join('；'));
    return { status: 200, started: chosen.length, todos: items };
  }

  async function repoRoot() {
    const top = (await run('git', ['-C', selfDir, 'rev-parse', '--show-toplevel'])).trim();
    return top || selfDir;
  }

  async function status() {
    const repo = await repoRoot();
    const branch = (await run('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
    const wtOut = await run('git', ['-C', repo, 'worktree', 'list', '--porcelain']);
    const worktrees = wtOut.split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9).trim());

    // 未提交改动：工作区 + 暂存区 + 未跟踪文件
    const porcelain = await run('git', ['-C', repo, '-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-uall']);
    const unstaged = sumNumstat(await run('git', ['-C', repo, '-c', 'core.quotePath=false', 'diff', '--numstat']));
    const staged = sumNumstat(await run('git', ['-C', repo, '-c', 'core.quotePath=false', 'diff', '--cached', '--numstat']));
    let added = unstaged.added + staged.added, deleted = unstaged.deleted + staged.deleted;
    const list = [];
    for (const line of porcelain.split('\n').filter(Boolean)) {
      const code = line.slice(0, 2);
      const raw = line.slice(3);
      const unquote = s => s.replace(/^"|"$/g, '');
      const file = raw.includes(' -> ') ? unquote(raw.split(' -> ').pop()) : unquote(raw);
      if (code === '??') {
        let lines = 0;
        try {
          const full = path.join(repo, file);
          const st = await stat(full);
          if (st.isFile() && st.size < 2 << 20) {
            const buf = await readFile(full);
            // 跟 git 一样数：换行符几个就几行，最后一行没换行符也算一行
            if (!buf.includes(0)) { const text = buf.toString('utf8'); lines = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0; }
          }
        } catch { /* 跳过 */ }
        added += lines;
        list.push({ file, status: '新文件', added: lines, deleted: 0 });
      } else {
        const u = unstaged.byFile.get(file) || { added: 0, deleted: 0 };
        const s = staged.byFile.get(file) || { added: 0, deleted: 0 };
        list.push({ file, status: code.trim(), added: u.added + s.added, deleted: u.deleted + s.deleted });
      }
    }

    // 未推送提交：对比 @{u}..HEAD
    const upstream = (await run('git', ['-C', repo, 'rev-parse', '--abbrev-ref', '@{u}'])).trim();
    const hasUpstream = !!upstream;
    let unpushedCommits = [], unpushedAdded = 0, unpushedDeleted = 0;
    const parseLog = out => out.split('\n').filter(Boolean).map(l => {
      const [hash, ts, ...msg] = l.split('\t');
      return { hash, at: Number(ts) * 1000 || 0, message: msg.join('\t') };
    });
    if (hasUpstream) {
      unpushedCommits = parseLog(await run('git', ['-C', repo, 'log', `${upstream}..HEAD`, '--format=%h\t%ct\t%s']));
      const diff = sumNumstat(await run('git', ['-C', repo, 'diff', '--numstat', `${upstream}..HEAD`]));
      unpushedAdded = diff.added; unpushedDeleted = diff.deleted;
    }
    const unpushedSet = new Set(unpushedCommits.map(c => c.hash));
    const commits = await readCommitTimes(repo);
    const totalCommits = commits.length;
    const recent = parseLog(await run('git', ['-C', repo, 'log', '-n', '10', '--format=%h\t%ct\t%s'])).map(c => ({ ...c, unpushed: unpushedSet.has(c.hash) }));

    const book = await readJson(testFile, { runs: [] });
    const e2e = await readJson(e2eFile, {});
    const todos = await readAllTodos();
    const [pushTests, pushes] = await Promise.all([readTierRuns(TEST_TIERS.find(t => t.id === 'push')), readPushes(repo, upstream)]);
    const [tiers, pushPending, pushOverview] = await Promise.all([
      tiersNow(null, commits),
      pendingPushTests(repo, upstream, unpushedCommits.length, pushTests),
      summarizePushes(pushes, pushTests, commits),
    ]);
    return {
      at: now(),
      repo,
      branch,
      totalCommits,
      worktrees: worktrees.length,
      uncommitted: { files: list.length, added, deleted, list: list.slice(0, 40) },
      push: freshPushJob(pushJob(), { unpushedCount: unpushedCommits.length, pushes }),
      unpushed: { hasUpstream, upstream, commits: unpushedCommits.length, added: unpushedAdded, deleted: unpushedDeleted, list: unpushedCommits.slice(0, 20) },
      recent,
      todos,
      chats: await chatChoices(),
      tests: { configured: true, command: 'npm test', running: testingById.has('catbox'), runs: slimRuns(book?.runs), e2e: { mac: e2e.mac || null, android: e2e.android || null, ios: e2e.ios || null }, tiers, pushPending, pushOverview },
    };
  }

  // 解析 git --name-status -z 与 --numstat -z，完整保留中文路径、空格与重命名
  function parseNameStatusZ(out) {
    const tokens = String(out || '').split('\0'), list = [];
    for (let i = 0; i < tokens.length; ) {
      const code = tokens[i++];
      if (!code) continue;
      const st = code[0];
      if (st === 'R' || st === 'C') {
        const oldPath = tokens[i++] || '', filePath = tokens[i++] || '';
        if (filePath) list.push({ status: st, oldPath, path: filePath });
      } else {
        const filePath = tokens[i++] || '';
        if (filePath) list.push({ status: st, path: filePath });
      }
    }
    return list;
  }
  function parseNumstatZ(out) {
    const tokens = String(out || '').split('\0'), byPath = new Map();
    for (let i = 0; i < tokens.length; ) {
      const tok = tokens[i++];
      if (!tok) continue;
      const parts = tok.split('\t');
      if (parts.length < 3) continue;
      const [a, d, rest] = parts;
      let filePath = rest, oldPath = '';
      if (!rest) { oldPath = tokens[i++] || ''; filePath = tokens[i++] || ''; }
      if (!filePath) continue;
      const binary = a === '-' || d === '-';
      byPath.set(filePath, { added: binary ? 0 : (Number(a) || 0), deleted: binary ? 0 : (Number(d) || 0), binary, ...(oldPath ? { oldPath } : {}) });
    }
    return byPath;
  }
  // 按 `diff --git ` 切分单文件补丁并提取 hunk 正文
  function splitFileDiffs(patchText) {
    const byPath = new Map();
    if (!patchText) return byPath;
    const rawBlocks = patchText.split(/^diff --git /m).slice(1);
    for (const block of rawBlocks) {
      const lines = block.split('\n');
      const head = lines[0] || '';
      let filePath = '', isBin = false;
      const body = [];
      let inHunk = false;
      for (let i = 1; i < lines.length; i++) {
        const l = lines[i];
        if (!inHunk) {
          if (l.startsWith('+++ b/')) filePath = l.slice(6).replace(/\t$/, '');
          else if (!filePath && l.startsWith('--- a/')) filePath = l.slice(6).replace(/\t$/, '');
          else if (l.startsWith('rename to ')) filePath = l.slice(10);
          else if (l.startsWith('Binary files ') || l === 'GIT binary patch') isBin = true;
          else if (l.startsWith('@@ ')) { inHunk = true; body.push(l); }
        } else {
          body.push(l);
        }
      }
      if (!filePath) {
        const m = head.match(/^a\/(.+) b\/(.+)$/);
        if (m) filePath = m[2];
      }
      if (!filePath) continue;
      let text = body.join('\n').replace(/\n+$/, '');
      let truncated = false;
      if (Buffer.byteLength(text, 'utf8') > COMMIT_FILE_DIFF_MAX) {
        text = Buffer.from(text, 'utf8').subarray(0, COMMIT_FILE_DIFF_MAX).toString('utf8');
        truncated = true;
      }
      byPath.set(filePath, { diff: text, binary: isBin, truncated });
    }
    return byPath;
  }

  async function commitDetail(rawHash) {
    const hash = String(rawHash || '').trim();
    if (!/^[0-9a-f]{4,40}$/i.test(hash)) return { status: 400, error: '提交编号不对' };
    const repo = await repoRoot();
    const full = (await run('git', ['-C', repo, 'rev-parse', '--verify', `${hash}^{commit}`])).trim();
    if (!full) return { status: 404, error: '找不到这条提交' };
    const metaRaw = await run('git', ['-C', repo, 'show', '-s', '--format=%H%x00%h%x00%ct%x00%an%x00%s%x00%b', full]);
    const [fullHash = full, shortHash = hash.slice(0, 7), ts = '0', author = '', subject = '', ...restBody] = metaRaw.split('\0');
    const bodyText = restBody.join('\0').trim();
    const upstream = (await run('git', ['-C', repo, 'rev-parse', '--abbrev-ref', '@{u}'])).trim();
    let unpushed = false;
    if (upstream) {
      unpushed = await new Promise(resolve => execFile('git', ['-C', repo, 'merge-base', '--is-ancestor', fullHash, upstream], { timeout: 5000, windowsHide: true }, err => resolve(!!err)));
    }
    const [nsOut, numOut, patchRes] = await Promise.all([
      run('git', ['-C', repo, '-c', 'core.quotepath=false', 'show', '--first-parent', '--format=', '--name-status', '-z', fullHash]),
      run('git', ['-C', repo, '-c', 'core.quotepath=false', 'show', '--first-parent', '--format=', '--numstat', '-z', fullHash]),
      runCapped('git', ['-C', repo, '-c', 'core.quotepath=false', 'show', '--first-parent', '--format=', '--patch', '--no-color', '--unified=3', fullHash]),
    ]);
    const nsList = parseNameStatusZ(nsOut);
    const numMap = parseNumstatZ(numOut);
    const diffMap = splitFileDiffs(patchRes.text);
    const files = [];
    const seen = new Set();
    let totalAdded = 0, totalDeleted = 0;
    for (const item of nsList) {
      seen.add(item.path);
      const st = numMap.get(item.path) || { added: 0, deleted: 0, binary: false };
      const df = diffMap.get(item.path) || { diff: '', binary: false, truncated: false };
      totalAdded += st.added;
      totalDeleted += st.deleted;
      files.push({
        path: item.path,
        ...(item.oldPath ? { oldPath: item.oldPath } : {}),
        status: item.status,
        added: st.added,
        deleted: st.deleted,
        binary: !!(st.binary || df.binary),
        diff: df.diff,
        ...(df.truncated ? { truncated: true } : {}),
      });
    }
    for (const [p, st] of numMap) {
      if (seen.has(p)) continue;
      const df = diffMap.get(p) || { diff: '', binary: false, truncated: false };
      totalAdded += st.added;
      totalDeleted += st.deleted;
      files.push({ path: p, ...(st.oldPath ? { oldPath: st.oldPath } : {}), status: 'M', added: st.added, deleted: st.deleted, binary: !!(st.binary || df.binary), diff: df.diff, ...(df.truncated ? { truncated: true } : {}) });
    }
    return {
      hash: shortHash,
      fullHash,
      at: Number(ts) * 1000 || 0,
      author,
      subject,
      body: bodyText,
      unpushed,
      stats: { files: files.length, added: totalAdded, deleted: totalDeleted },
      files,
      ...(patchRes.truncated ? { truncated: true } : {}),
    };
  }

  // 各档各自的历次（最近 30 次）和最近一次，带上测的是不是现在这份代码（stamp 对得上）
  let stampCache = { at: 0, stamp: '' }, rootStampCache = { at: 0, stamp: '' };
  async function readTierRuns(tier) {
    const book = await readJson(path.join(home, tier.file), { runs: [] });
    return Array.isArray(book) ? book : Array.isArray(book?.runs) ? book.runs : [];
  }

  async function readPushes(repo, upstream) {
    const ref = upstream ?? (await run('git', ['-C', repo, 'rev-parse', '--abbrev-ref', '@{u}'])).trim();
    if (!ref) return null;
    const log = await run('git', ['-C', repo, 'reflog', 'show', '--date=unix', '--format=%gD%x09%H%x09%gs', ref]);
    return log.split('\n').map(line => /^.+@\{(\d+)\}\t([0-9a-f]+)\tupdate by push$/.exec(line)).filter(Boolean)
      .map(([, at, head]) => ({ at: Number(at), head }));
  }

  const doneTesting = r => !r.running && !r.partial && !String(r.note || '').startsWith('中断：');
  // 单独执行的长程验收也写进模拟历史，groups 标记脚本覆盖了哪些分组。
  const automatedRelease = r => Array.isArray(r.groups);
  const finishTime = r => r.at + (r.durationMs || 0);
  async function readCommitTimes(repo) {
    const log = await run('git', ['-C', repo, 'log', '--no-show-signature', '--format=%ct', 'HEAD']);
    return log.trim().split(/\s+/).filter(Boolean).map(at => Number(at) * 1000);
  }
  const commitsSinceTest = (commits, history) => {
    const last = history.filter(doneTesting).reduce((latest, r) => Math.max(latest, finishTime(r)), 0);
    return last ? commits.filter(at => at > last).length : null;
  };
  async function commitsSinceExportPush() {
    const state = await readJson(path.join(home, 'release', 'state.json'), null);
    const pub = state?.published;
    if (!pub) return null;
    const repo = await repoRoot();
    if (pub.commit) {
      const count = (await run('git', ['-C', repo, 'rev-list', '--count', `${pub.commit}..HEAD`])).trim();
      if (/^\d+$/.test(count)) return Number(count);
    }
    if (Number.isFinite(pub.at)) {
      const commits = await readCommitTimes(repo);
      return commits.filter(at => at > pub.at).length;
    }
    return null;
  }

  async function pushTrees(ref) {
    const rev = async cwd => {
      const git = async (...a) => (await run('git', a, { cwd })).trim();
      const [top, rel] = [await git('rev-parse', '--show-toplevel'), (await git('rev-parse', '--show-prefix')).replace(/\/+$/, '')];
      return top ? stampOf(await git('-C', top, 'ls-tree', ref, '--', ...coverOf(top, rel))) : '';
    };
    return Promise.all([rev(selfDir), rev(path.join(path.dirname(selfDir), 'templates'))]);
  }

  async function pendingPushTests(repo, upstream, count, history) {
    if (!count) return 0;
    const passed = history.filter(r => r.ok && !r.partial);
    const last = passed[0];
    // 旧记录只有代码指纹，也能判断这批提交是不是全测过。
    if (last?.stamp) {
      const [platform, templates] = await pushTrees('HEAD');
      if (last.stamp === platform && (last.tplStamp || '') === templates) return 0;
    }
    // 用已测过的提交作为边界，推送过的提交也不列入待测。
    const heads = [...new Set(passed.map(r => r.head).filter(head => /^[0-9a-f]{40,64}$/.test(head || '')))];
    if (!heads.length) return count;
    const pending = (await run('git', ['-C', repo, 'rev-list', '--ignore-missing', '--count', 'HEAD', '--not', upstream, ...heads])).trim();
    return pending ? Number(pending) : count;
  }

  async function summarizePushes(pushes, history, commits) {
    const overview = { testRuns: history.length, commitsSinceTest: commitsSinceTest(commits, history), untestedPushes: null };
    if (!pushes) return overview;
    const passed = history.filter(r => r.ok && doneTesting(r));
    // 引用日志精确到秒，同一秒内完成测试后发生的推送也要核对。
    const lastPass = Math.floor(passed.reduce((latest, r) => Math.max(latest, finishTime(r)), 0) / 1000);
    const sincePass = pushes.filter(p => p.at >= lastPass);
    const heads = new Set(passed.map(r => r.head));
    const stamps = new Set(passed.filter(r => r.stamp).map(r => `${r.stamp}:${r.tplStamp || ''}`));
    const covered = new Set(heads);
    if (stamps.size) {
      for (const sha of new Set(sincePass.map(p => p.head))) {
        if (!covered.has(sha) && stamps.has((await pushTrees(sha)).join(':'))) covered.add(sha);
      }
    }
    overview.untestedPushes = sincePass.filter(p => !covered.has(p.head)).length;
    return overview;
  }

  async function pushHistory(before = Infinity) {
    const pageSize = 20;
    const history = await readTierRuns(TEST_TIERS.find(t => t.id === 'push'));
    const page = history.filter(r => r.at < before).sort((a, b) => b.at - a.at).slice(0, pageSize + 1);
    const runs = slimRuns(page.slice(0, pageSize)).map((r, i) => ({ ...r, partial: !!page[i].partial }));
    const result = { runs, next: page.length > pageSize ? runs.at(-1).at : null };
    if (before === Infinity) {
      const repo = await repoRoot();
      const [pushes, commits] = await Promise.all([readPushes(repo), readCommitTimes(repo)]);
      result.overview = await summarizePushes(pushes, history, commits);
    }
    return result;
  }

  // only：要哪几档（不给就是猫窝测试框的那几档，scoped 的不列）
  async function tiersNow(only = null, commits = null) {
    if (now() - stampCache.at > 10000) stampCache = { at: now(), stamp: await codeStampAsync(selfDir) };
    // 导出那档测的是整个仓库要公开的（平台、模板、技能）：比的是整个仓库的指纹
    if (only?.some(id => TEST_TIERS.find(t => t.id === id)?.scoped) && now() - rootStampCache.at > 10000) rootStampCache = { at: now(), stamp: await codeStampAsync(path.dirname(selfDir)) };
    const out = [], live = readLive(home, alive);
    for (const t of TEST_TIERS.filter(x => (only ? only.includes(x.id) : !x.scoped))) {
      const all = await readTierRuns(t);
      // 历次只带画历史要的几样（提交那档的记录里有每条用例，太大）
      const slim = r => ({
        at: r.at, durationMs: r.durationMs, ok: r.ok, pass: r.pass, fail: r.fail, skipped: r.skipped,
        failed: [...new Set(Array.isArray(r.failed) ? r.failed : (Array.isArray(r.cases) ? r.cases : []).filter(c => !c.ok).map(c => c.name))].slice(0, 6),
        stamp: r.stamp, platform: r.platform,
        ...(r.partial ? { partial: true } : {}),
        ...(r.running ? { running: true } : {}),
        ...(Array.isArray(r.bugs) ? { bugs: r.bugs.length } : {}),
        ...(t.id === 'tester' && automatedRelease(r) ? { automated: true } : {}),
      });
      const runs = all.slice(0, 30).map(slim);
      const scopedRuns = t.id === 'tester' ? all.filter(r => !automatedRelease(r)) : all;
      // 只跑了一部分的不算：看最近一次跑全的是不是这份代码
      const full = scopedRuns.find(doneTesting);
      const last = t.manual && full ? slim(full) : runs[0] || null;
      // 正在测什么：审核、模拟记在跑着的那次里，提交、推送记在 tests-live.json
      const going = all[0]?.running ? { at: all[0].at, doing: all[0].doing || [], ...(all[0].stopWhen ? { stopWhen: all[0].stopWhen } : {}) } : live[t.id] ? { at: live[t.id].at, doing: live[t.id].doing } : null;
      const commitStats = t.manual && commits
        ? { commitsSinceTest: commitsSinceTest(commits, scopedRuns) }
        : t.id === 'export'
          ? { commitsSincePush: await commitsSinceExportPush() }
          : {};
      out.push({ id: t.id, name: t.name, command: t.command, last, runs, current: !!(full?.stamp && full.stamp === (t.scoped ? rootStampCache : stampCache).stamp), ...commitStats, ...(going ? { live: going } : {}) });
    }
    return out;
  }

  // 一档测些什么（测试页点档名弹窗看）：分几组，每组几条；提交、推送列测试文件和上次各花多久，审核、模拟照各自技能里列了条目的几节
  async function tierPlan(tierId, id = 'catbox') {
    const root = path.dirname(selfDir), ms = readDurations(home);
    const files = (list, dir = '') => list.map(f => ({ name: dir + f, ...(ms[f] != null ? { ms: Math.round(ms[f]) } : {}) }));
    const testFiles = async dir => (await readdir(dir).catch(() => [])).filter(f => f.endsWith('.test.mjs')).sort();
    if (tierId === 'export') {
      const t = TEST_TIERS.find(x => x.id === tierId);
      return { tier: { id: t.id, name: t.name, command: t.command }, commitsSincePush: await commitsSinceExportPush(), sections: [{ title: '各项检查', note: '审的是导出到本机的那一份，只看会发出去的文件', items: EXPORT_REVIEW.map(c => ({ name: c.name, note: c.desc })) }] };
    }
    if (id && id !== 'catbox') {
      const spec = await resolveTestSpec(id);
      const tt = spec?.template && templateTests(root).find(x => x.template === spec.template);
      if (!tt || !['commit', 'push'].includes(tierId)) return null;
      const all = await testFiles(path.join(tt.dir, 'test')), push = tierId === 'push';
      return { tier: { id: tierId, name: push ? '推送' : '提交', command: push ? tt.push : tt.command }, sections: [
        { title: '测试文件', items: (push ? all : all.filter(f => !f.endsWith('.push.test.mjs'))).map(f => ({ name: `test/${f}` })) },
      ] };
    }
    const t = TEST_TIERS.find(x => x.id === tierId);
    if (!t) return null;
    const tier = { id: t.id, name: t.name, command: t.command };
    if (!t.manual) {
      const { commit, push } = listTests(selfDir);
      if (t.id === 'commit') return { tier, sections: [
        { title: '核心那批', note: '一起跑、计时，按上次耗时从长到短排', items: files(commit, 'test/') },
        { title: '跟着跑的推送档测试（不计时）', note: '这次改动碰到的推送档测试', items: [] },
      ] };
      return { tier, sections: [
        { title: '提交档', items: [{ name: 'npm test', note: `test/*.test.mjs × ${commit.length}` }] },
        { title: '推送档自动测试', items: files(push, 'test/') },
        { title: '模板的推送档', items: templateTests(root).map(x => ({ name: x.name, note: x.push })) },
      ] };
    }
    // 审核、模拟：从技能里读列了条目的几节（「规矩」除外），每条是「1. **名**：说明」或「- **名**：说明」
    const md = await readFile(path.join(root, 'skills', t.skill, 'SKILL.md'), 'utf8').catch(() => '');
    const sections = [];
    for (const part of md.split(/^## /m).slice(1)) {
      const [head, ...lines] = part.split('\n');
      const title = head.replace(/（.*$/, '').trim();
      if (title === '规矩') continue;
      const items = lines.map(l => /^(?:\d+\.|-) \*\*(.+?)\*\*[：:]?\s*(.*)$/.exec(l)).filter(Boolean).map(m => ({ name: m[1], note: m[2].replace(/`/g, '') }));
      if (items.length) sections.push({ title, note: (/（(.+)）/.exec(head) || [])[1] || '', items });
    }
    const [history, commits] = await Promise.all([readTierRuns(t), repoRoot().then(readCommitTimes)]);
    return { tier, sections, commitsSinceTest: commitsSinceTest(commits, t.id === 'tester' ? history.filter(r => !automatedRelease(r)) : history) };
  }

  // 某一档里某一次的详情（测试页点柱子弹窗看）：提交档的用例只带没过的和最慢的几条；正在跑的那次（tests-live.json）也能点开实时看
  async function tierRun(tierId, at, id = 'catbox') {
    let t = TEST_TIERS.find(x => x.id === tierId), file = t && path.join(home, t.file), liveKey = tierId;
    // 配了测试的模板：提交、推送两档都在它自己那份记录里（只在点名的对话里显示的档不分对话，记录就一份）
    if (id && id !== 'catbox' && !t?.scoped) {
      const spec = await resolveTestSpec(id);
      if (!spec?.template || !['commit', 'push'].includes(tierId)) return null;
      t = { id: tierId, name: tierId === 'push' ? '推送' : '提交', command: tierId === 'push' ? 'npm run test:push' : 'npm test' };
      file = spec.file;
      liveKey = `tpl:${spec.template}:${tierId}`;
    }
    if (!t) return null;
    const book = await readJson(file, { runs: [] });
    const all = Array.isArray(book) ? book : Array.isArray(book?.runs) ? book.runs : [];
    const atNum = Number(at) || 0;
    let r = all.find(x => String(x.at) === String(at));
    if (!r) {
      const live = readLive(home, alive)[liveKey];
      if (live && (at === 'live' || !at || Math.abs((Number(live.at) || 0) - atNum) < 10000)) {
        const steps = Array.isArray(live.steps) ? live.steps : [];
        return {
          tier: { id: t.id, name: t.name, command: t.command },
          at: live.at,
          durationMs: Math.max(0, now() - (live.at || now())),
          running: true,
          ok: true,
          pass: steps.filter(s => s.ok).length,
          fail: steps.filter(s => !s.ok && !s.skipped).length,
          skipped: steps.filter(s => s.skipped).length,
          doing: live.doing || [],
          ...(steps.length ? { steps } : {}),
        };
      }
      // 刚点开时测试恰好跑完写进了历史文件（at 与 live.at 差几秒内）：无缝切到刚落盘的那一条
      if (atNum) {
        r = all.find(x => Math.abs((Number(x.at) || 0) - atNum) <= 10000
          || ((Number(x.at) || 0) >= atNum && (Number(x.at) || 0) - (x.durationMs || 0) <= atNum + 10000));
      }
    }
    if (!r) return null;
    const { cases, coverage, ...rest } = r;
    const out = { tier: { id: t.id, name: t.name, command: t.command }, ...rest };
    if (t.manual && doneTesting(r)) out.commitsSinceRun = commitsSinceTest(await readCommitTimes(await repoRoot()), [r]);
    if (Array.isArray(cases)) {
      out.failedCases = cases.filter(c => !c.ok).map(c => ({ name: c.name, ms: c.ms, push: !!c.push }));
      out.slowest = cases.filter(c => !c.push).slice().sort((a, b) => b.ms - a.ms).slice(0, 10).map(c => ({ name: c.name, ms: c.ms }));
      out.caseCount = cases.length;
    }
    if (coverage) out.coverage = { line: coverage.line, branch: coverage.branch, funcs: coverage.funcs };
    return out;
  }

  async function projectStatus(id = 'catbox') {
    if (!id || id === 'catbox') return status();
    const spec = await resolveTestSpec(id);
    if (!spec) return null;
    const book = await readJson(spec.file || testFileOf(id), { runs: [] });
    const all = Array.isArray(book?.runs) ? book.runs : [];
    // 配了测试的模板：提交、推送两档（推送档那几次记着 tier: 'push'），测的是不是现在这份模板代码看 stamp
    let tiers;
    if (spec.template) {
      const stamp = await codeStampAsync(spec.templateDir).catch(() => ''), live = readLive(home, alive);
      const slim = r => ({ at: r.at, durationMs: r.durationMs, ok: r.ok, pass: r.pass, fail: r.fail, skipped: r.skipped, failed: [...new Set((r.cases || []).filter(c => !c.ok).map(c => c.name))].slice(0, 6), stamp: r.stamp });
      tiers = [['commit', '提交', 'npm test', x => x.tier !== 'push'], ['push', '推送', 'npm run test:push', x => x.tier === 'push']].map(([tid, name, command, pick]) => {
        const runs = all.filter(pick).slice(0, 30).map(slim), going = live[`tpl:${spec.template}:${tid}`];
        return { id: tid, name, command, last: runs[0] || null, runs, current: !!(runs[0]?.stamp && runs[0].stamp === stamp), ...(going ? { live: { at: going.at, doing: going.doing } } : {}) };
      });
    }
    // chat.json 的 tests 点了名的平台测试档（如导出），接在后面
    const node = ((await tree?.nodes?.().catch(() => [])) || []).find(x => x.id === id);
    const named = node?.dir ? (await readJson(path.join(node.dir, '.catbox', 'chat.json'), {}))?.tests : null;
    const extra = Array.isArray(named) ? named.filter(x => TEST_TIERS.some(t => t.scoped && t.id === x)) : [];
    if (extra.length) tiers = [...(tiers || []), ...(await tiersNow(extra))];
    const todos = await readScopeTodos(id);
    return {
      at: now(),
      id: spec.id,
      name: spec.name,
      todos,
      todosBroken: todos.broken,
      chats: await chatChoices(),
      tests: {
        configured: spec.configured,
        command: spec.command,
        running: testingById.has(id),
        runs: slimRuns(all),
        e2e: {},
        ...(tiers ? { tiers } : {}),
      },
    };
  }

  async function runTests(id = 'catbox') {
    const key = id || 'catbox';
    if (testingById.has(key)) return testingById.get(key);
    const job = (async () => {
      const spec = await resolveTestSpec(key);
      if (!spec?.configured) {
        testingById.delete(key);
        return null;
      }
      const started = now();
      const targetFile = spec.file || testFileOf(key);
      events?.emit('tests', { id: key, running: true });
      return new Promise(resolve => {
        const chunks = [];
        // 模板配的测试交给 bin/test.mjs --template 去跑、去记，这里不再记一份
        const selfRecord = !!spec.template || spec.builtin;
        const child = spec.template
          ? spawn(process.execPath, ['bin/test.mjs', '--template', spec.template], { cwd: selfDir, env: { ...process.env }, windowsHide: true })
          : spec.builtin
          ? spawn(process.execPath, ['bin/test.mjs'], { cwd: selfDir, env: { ...process.env }, windowsHide: true })
          : spawnShell(spec.command, { cwd: spec.cwd, env: { ...process.env, CATBOX_HEADLESS: '1', CATBOX_TEST: '1' } });
        child.stdout.on('data', d => chunks.push(d));
        child.stderr.on('data', d => chunks.push(d));
        child.on('close', async code => {
          const text = Buffer.concat(chunks).toString('utf8');
          const parsed = parseTestOutput(text);
          const hasCounts = (parsed.pass + parsed.fail) > 0;
          const entry = {
            at: started,
            ok: code === 0 && (hasCounts ? parsed.ok : true),
            pass: hasCounts ? parsed.pass : (code === 0 ? 1 : 0),
            fail: hasCounts ? parsed.fail : (code === 0 ? 0 : 1),
            durationMs: parsed.durationMs || (now() - started),
            coverage: parsed.coverage,
            tiers: parsed.tiers,
            cases: parsed.cases,
          };
          if (!selfRecord) await recordTestRun(targetFile, entry).catch(() => {});
          testingById.delete(key);
          events?.emit('tests', { id: key, running: false });
          resolve(entry);
        });
        child.on('error', async () => { testingById.delete(key); events?.emit('tests', { id: key, running: false }); resolve(null); });
      });
    })();
    testingById.set(key, job);
    return job;
  }

  async function inspectSqlite(file, meta = {}) {
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return null;
    const tables = [];
    let totalRows = 0;
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const list = db.prepare("SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND substr(name, 1, 7) <> 'sqlite_' ORDER BY type, name").all();
      for (const row of list.slice(0, 40)) {
        const tname = String(row.name || '');
        if (!tname) continue;
        let rows = 0;
        let columns = [];
        try { rows = Number(db.prepare(`SELECT COUNT(*) AS c FROM "${tname.replace(/"/g, '""')}"`).get()?.c || 0); } catch { /* 跳过 */ }
        try { columns = db.prepare('SELECT name, type, pk FROM pragma_table_info(?)').all(tname).map(c => ({ name: String(c.name || ''), type: String(c.type || ''), pk: Number(c.pk || 0) })); } catch { /* 跳过 */ }
        totalRows += rows;
        tables.push({ name: tname, type: String(row.type || 'table'), rows, columns });
      }
    } catch { /* 非标准 SQLite 或被锁时仅展示文件信息 */ }
    finally { if (db) { try { db.close(); } catch { /* ignore */ } } }
    return {
      name: path.basename(file),
      path: file,
      size: st.size,
      mtimeMs: st.mtimeMs,
      tables,
      totalRows,
      ...meta,
    };
  }

  async function walkDbs(dir, skipDirs, out, depth = 0) {
    if (depth > 4) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (/^(node_modules|\.git|\.worktrees|tools)$/i.test(e.name) || /backup/i.test(e.name)) continue;
        if (skipDirs.has(path.resolve(p))) continue;
        await walkDbs(p, skipDirs, out, depth + 1);
      } else if (e.isFile() && /\.(sqlite3?|db)$/i.test(e.name)) {
        out.push(p);
      }
    }
  }

  async function ownDbFiles(scopeId = 'catbox') {
    if (!scopeId || scopeId === 'catbox') {
      const mainDb = path.join(home, 'catbox.sqlite3');
      const ok = await stat(mainDb).then(s => s.isFile(), () => false);
      return ok ? [{ file: mainDb, rel: 'runtime/catbox.sqlite3' }] : [];
    }
    const nodes = (await tree?.nodes?.().catch(() => [])) || [];
    const cur = nodes.find(x => x.id === scopeId);
    if (!cur?.dir) return [];
    // 只扫描本项目自己的目录，跳过所有下属子项目目录
    const skipDirs = new Set(
      nodes
        .filter(x => x.id !== cur.id && x.dir && (x.parent === cur.id || x.id.startsWith(`${cur.id}.`)))
        .map(x => path.resolve(x.dir)),
    );
    const found = [];
    await walkDbs(cur.dir, skipDirs, found);
    const seen = new Set();
    const out = [];
    for (const f of found) {
      const rf = path.resolve(f);
      if (seen.has(rf)) continue;
      seen.add(rf);
      out.push({ file: rf, rel: path.relative(cur.dir, rf) });
    }
    return out;
  }

  async function listDatabases(scopeId = 'catbox') {
    const id = scopeId || 'catbox';
    const list = await ownDbFiles(id);
    const dbs = [];
    for (const { file, rel } of list) {
      const info = await inspectSqlite(file, { rel });
      if (info) dbs.push(info);
    }
    dbs.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
    return { id, dbs };
  }

  const DB_QUERY_WORK = `
const { DatabaseSync } = require('node:sqlite');
const { db, sql, max } = JSON.parse(process.argv[1]);
const d = new DatabaseSync(db, { readOnly: true });
try {
  const t0 = performance.now(), st = d.prepare(sql);
  const columns = st.columns().map(c => c.name), rows = [];
  // 按位置取：两张表连起来查（a.id、b.id）列名一样，按名字取会两列都是后一个的值
  const byPos = typeof st.setReturnArrays === 'function';
  if (byPos) st.setReturnArrays(true);
  // 大整数（19 位的平台编号、纳秒时间）超出 JS 数字范围：按 BigInt 读，放得下的还是数字，放不下的写成字符串，不让整个查询报错
  if (typeof st.setReadBigInts === 'function') st.setReadBigInts(true);
  const cell = v => (v instanceof Uint8Array ? '<' + v.length + ' 字节>' : typeof v === 'bigint' ? (v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : String(v)) : v);
  let truncated = false;
  for (const r of st.iterate()) {
    if (rows.length >= max) { truncated = true; break; }
    rows.push(byPos ? r.map(cell) : columns.map(c => cell(r[c])));
  }
  process.stdout.write(JSON.stringify({ columns, rows, truncated, ms: Math.round(performance.now() - t0) }));
} catch (e) {
  process.stdout.write(JSON.stringify({ error: e.message }));
} finally { d.close(); }
`;

  async function queryDatabase({ id = 'catbox', db = '', sql = '', timeout = 10000 } = {}) {
    const querySql = String(sql || '').trim();
    if (!querySql) return { status: 400, error: '没有 SQL' };
    // 只给读：只读连接挡不住 VACUUM INTO（照样能往任意位置写文件）、ATTACH，只认查询类的语句开头，并拦下 CTE/多语句里的写操作
    const head = querySql.replace(/^(?:\s+|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/, '');
    const stripped = head.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
    const roPragma = /^pragma\s+(?:(?:table_info|table_xinfo|index_list|index_info|index_xinfo|foreign_key_list)\s*\([^)]*\)|(?:table_list|database_list|compile_options|journal_mode|user_version|schema_version|page_count|page_size))\s*;?\s*$/i;
    if ((!(/^(?:select|with|explain|values)\b/i.test(head)) && !roPragma.test(head)) || /\b(?:insert|update|delete|replace\s+into|create|drop|alter|attach|detach|vacuum|reindex)\b/i.test(stripped)) {
      return { status: 400, error: '只能查询（SELECT），不能改' };
    }
    const allowed = await ownDbFiles(id || 'catbox');
    const target = db ? allowed.find(x => x.file === path.resolve(db) || x.rel === db) : allowed[0];
    if (!target) return { status: 404, error: '找不到数据库' };
    return new Promise(resolve => {
      const job = spawn(process.execPath, ['--no-warnings', '-e', DB_QUERY_WORK, JSON.stringify({ db: target.file, sql: querySql, max: 1000 })], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const chunks = [];
      let bytes = 0, done = false;
      const MAX_OUT = 16 * 1024 * 1024;
      const end = m => { if (!done) { done = true; clearTimeout(tm); resolve({ status: 200, ...m }); } };
      const tm = setTimeout(() => { job.kill('SIGKILL'); end({ error: `查询超过 ${timeout / 1000} 秒，已停止` }); }, timeout);
      job.stderr.resume();
      job.stdout.on('data', d => {
        bytes += d.length;
        if (bytes > MAX_OUT) { job.kill('SIGKILL'); end({ error: '查询结果太大，请加上 LIMIT' }); return; }
        chunks.push(d);
      });
      job.on('error', e => end({ error: e.message }));
      job.on('close', () => { try { end(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { end({ error: '查询没有结果' }); } });
    });
  }

  let fsWatchers = [];
  let watchStarting = false;
  let gitTimer = 0;
  let testTimer = 0;

  function emitCommitsSoon() {
    clearTimeout(gitTimer);
    gitTimer = setTimeout(() => events?.emit('commits'), 180);
  }
  function emitTestsSoon() {
    clearTimeout(testTimer);
    testTimer = setTimeout(() => events?.emit('tests'), 200);
  }

  async function startFileWatchers() {
    if (fsWatchers.length || watchStarting || !events) return;
    watchStarting = true;
    try {
      const repo = await repoRoot();
      const gitDir = (await run('git', ['-C', repo, 'rev-parse', '--git-common-dir'])).trim();
      const resolvedGit = gitDir ? path.resolve(repo, gitDir) : path.join(repo, '.git');
      if (!events.clientCount()) return;
      const gitTargets = [
        resolvedGit,
        path.join(resolvedGit, 'refs', 'heads'),
        path.join(resolvedGit, 'refs', 'remotes'),
      ];
      for (const dir of gitTargets) {
        if (!existsSync(dir)) continue;
        try {
          const w = watch(dir, { recursive: dir !== resolvedGit }, (_ev, name) => {
            if (dir === resolvedGit && name && !/^(HEAD|packed-refs|ORIG_HEAD|FETCH_HEAD)$/.test(String(name))) return;
            emitCommitsSoon();
          });
          w.on('error', () => {});
          fsWatchers.push(w);
        } catch { /* 平台不支持递归 watch 时忽略 */ }
      }
      // 监听 home 下的 dev-tests.json / dev-e2e.json，Agent 在终端直接跑 npm test 也能即时刷新测试页
      if (existsSync(home)) {
        try {
          const w = watch(home, (_ev, name) => {
            if (name && /^(dev-(tests|e2e)|push-tests|review-tests|release-tests|export-tests|tests-live)\.json$/.test(String(name))) emitTestsSoon();
          });
          w.on('error', () => {});
          fsWatchers.push(w);
          // 模板自己的测试记录（dev-tests/<模板>.json）：命令行跑完写进来，开着的「开发」页跟着刷新
          mkdirSync(path.join(home, 'dev-tests'), { recursive: true });
          const wt = watch(path.join(home, 'dev-tests'), (_ev, name) => { if (name && /\.json$/.test(String(name))) emitTestsSoon(); });
          wt.on('error', () => {});
          fsWatchers.push(wt);
        } catch { /* 忽略 */ }
      }
    } finally {
      watchStarting = false;
    }
  }

  function stopFileWatchers() {
    clearTimeout(gitTimer);
    clearTimeout(testTimer);
    for (const w of fsWatchers) { try { w.close(); } catch { /* ignore */ } }
    fsWatchers = [];
  }

  events?.addWatcher(startFileWatchers, stopFileWatchers);

  // 本地异常日志：汇总 macOS 崩溃报告（.ips/.diag）、Electron 外壳 app.log 与 runtime/logs/*.log，仅保留 crash / error / warn
  const NOISE_RE = /没处理的更新\s+config_option_update|没处理的通知\s+(remoteControl\/status\/changed|mcpServer\/startupStatus\/updated)/;
  const SETTINGS_RE = /level=SETTINGS|\bSETTINGS\b/;
  const CRASH_RE = /\b(FATAL|SIGSEGV|SIGABRT|SIGTRAP|OOM|panic|UnhandledPromiseRejection|uncaughtException)\b|out of memory|未捕获异常/i;
  const ERROR_RE = /level=ERROR|\b(ERROR|TypeError|ReferenceError|SyntaxError|RangeError|EADDRINUSE|ECONNREFUSED|ENOENT|EACCES)\b|Error:|失败|出错|装不上|开不了|没能|接不上|崩溃|异常/i;
  const WARN_RE = /level=WARN|\bWARN(?:ING)?\b|没动静|超时|timeout|重连|中断|没读全|没处理的/i;
  // Agent 进程退出：码 0、143 / SIGTERM 是正常结束或平台自己收掉（换模型、热重载、重启、空闲回收），不记；SIGKILL 是关不掉强收，算提醒；其余非零码算错误。都不算崩溃
  function agentExit(line) {
    const m = line.match(/\] 退出：退出码 (\S+?)(?:，信号 (\w+))?(?:；|$)/);
    if (!m) return null;
    if (m[2] === 'SIGKILL') return 'warn';
    if (m[1] === '0' || m[1] === '143' || m[2] === 'SIGTERM') return '';
    return 'error';
  }
  function classifyLine(line) {
    if (!line || NOISE_RE.test(line)) return '';
    if (SETTINGS_RE.test(line)) return 'settings';
    const exit = agentExit(line);
    if (exit !== null) return exit;
    if (CRASH_RE.test(line)) return 'crash';
    if (ERROR_RE.test(line)) return 'error';
    if (WARN_RE.test(line)) return 'warn';
    return '';
  }
  function parseTimestamp(line) {
    const iso = line.match(/(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/);
    if (iso) { const t = Date.parse(iso[1]); if (Number.isFinite(t)) return t; }
    const slash = line.match(/(\d{4}\/\d{2}\/\d{2}\s*-\s*\d{2}:\d{2}:\d{2})/);
    if (slash) { const t = Date.parse(slash[1].replace(/\//g, '-').replace(/\s*-\s*(?=\d{2}:)/, 'T')); if (Number.isFinite(t)) return t; }
    return 0;
  }
  async function readTailText(file, maxBytes = 120 * 1024) {
    let fh;
    try {
      const st = await stat(file);
      const len = Math.min(st.size, maxBytes);
      if (!len) return { text: '', mtime: st.mtimeMs || 0 };
      fh = await open(file, 'r');
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, Math.max(0, st.size - len));
      return { text: buf.subarray(0, bytesRead).toString('utf8'), mtime: st.mtimeMs || 0 };
    } catch { return null; }
    finally { await fh?.close().catch(() => {}); }
  }
  async function parseDiagReport(file, name) {
    try {
      const st = await stat(file);
      const raw = await readFile(file, 'utf8');
      if (name.endsWith('.ips')) {
        const nl = raw.indexOf('\n');
        const hdr = nl > 0 ? JSON.parse(raw.slice(0, nl)) : {};
        const body = nl > 0 ? JSON.parse(raw.slice(nl + 1)) : {};
        const isJetsam = /^JetsamEvent/i.test(name);
        const at = Date.parse(String(hdr.timestamp || body.date || '').replace(/\.00\s+/, ' ')) || st.mtimeMs || 0;
        if (isJetsam) {
          const mp = body.memoryStatus?.memoryPages || {};
          return {
            level: 'warn', at, source: 'macOS 内存压力', file: name,
            message: `${name} · 系统内存压力事件（Jetsam）`,
            detail: `时间: ${hdr.timestamp || ''}\n活跃页: ${mp.active ?? '-'} / 匿名页: ${mp.anonymous ?? '-'} / 压缩页: ${body.memoryStatus?.compressorSize ?? '-'}`,
          };
        }
        const appName = hdr.app_name || body.procName || 'CatBox';
        const exc = body.exception ? `${body.exception.type || ''} (${body.exception.signal || ''})` : '';
        const term = body.termination?.indicator || '';
        const ft = body.threads?.[body.faultingThread ?? 0];
        const imgs = body.usedImages || [];
        const frames = (ft?.frames || []).slice(0, 10).map((f, i) => `  #${i} ${f.symbol || `+${f.imageOffset}`} (${imgs[f.imageIndex]?.name || ''})`);
        return {
          level: 'crash', at, source: 'macOS 崩溃报告', file: name,
          message: `${appName} 崩溃：${[exc, term].filter(Boolean).join(' · ') || name}`,
          detail: [`文件: ${file}`, ft?.name ? `线程: ${ft.name}` : '', ...frames].filter(Boolean).join('\n'),
        };
      }
      const head = raw.split('\n').slice(0, 22);
      const dt = head.find(l => l.startsWith('Date/Time:'))?.replace('Date/Time:', '').trim() || '';
      const ev = head.find(l => l.startsWith('Event:'))?.replace('Event:', '').trim() || 'diagnostic';
      const wr = head.find(l => l.startsWith('Writes:'))?.trim() || '';
      const at = Date.parse(dt) || st.mtimeMs || 0;
      return {
        level: 'warn', at, source: 'macOS 诊断报告', file: name,
        message: `${name} · ${ev}${wr ? `（${wr}）` : ''}`,
        detail: head.join('\n'),
      };
    } catch { return null; }
  }
  async function scanTextLog(file, source, defaultLevel = '') {
    const got = await readTailText(file);
    if (!got?.text) return [];
    const lines = got.text.split(/\r?\n/);
    const out = [];
    // 行里没写时间的跟上一条有时间的走；前面一条都没有（老日志）就记成时间不明，不拿文件修改时间顶（不然一堆旧记录全挤到最后写入那一刻）
    let lastAt = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      lastAt = parseTimestamp(line) || lastAt;
      if (/^\s+(at |Caused by|\.\.\.\s+\d+ more)/.test(line) && out.length) {
        out[out.length - 1].detail = out[out.length - 1].detail ? `${out[out.length - 1].detail}\n${line}` : line;
        continue;
      }
      const lvl = classifyLine(line) || defaultLevel;
      if (!lvl) continue;
      const at = lastAt;
      out.push({ level: lvl, at, source, file: path.basename(file), message: line.trim().slice(0, 320), detail: line.length > 320 ? line : '' });
    }
    return out;
  }
  async function listLogs(scopeId = 'catbox', level = 'all') {
    const isRoot = !scopeId || scopeId === 'catbox';
    const items = [];
    const homeDir = os.homedir();
    const customAppData = process.env.CATBOX_APP_DATA || '';
    const isolated = Boolean(process.env.CATBOX_STAGING || (process.env.CATBOX_HOME && path.resolve(home) !== path.resolve(path.dirname(selfDir), 'runtime')));

    // 1. macOS 崩溃与诊断报告（仅正式版平台视图；试用版或自定义 CATBOX_HOME 隔离实例不串读宿主机系统报告）
    if (isRoot && !isolated) {
      const dirs = [path.join(homeDir, 'Library/Logs/DiagnosticReports'), '/Library/Logs/DiagnosticReports'];
      const cand = [];
      for (const d of dirs) {
        try {
          for (const name of await readdir(d)) {
            if (!/^(CatBox|JetsamEvent)/i.test(name) || !/\.(ips|diag)$/.test(name)) continue;
            const full = path.join(d, name);
            const st = await stat(full).catch(() => null);
            if (st?.isFile()) cand.push({ full, name, mtime: st.mtimeMs || 0 });
          }
        } catch { /* 无权限或目录不存在 */ }
      }
      cand.sort((a, b) => b.mtime - a.mtime);
      for (const c of cand.slice(0, 12)) {
        const rec = await parseDiagReport(c.full, c.name);
        if (rec) items.push(rec);
      }
    }

    // 2. Electron 外壳 app.log（隔离实例仅在显式指定 CATBOX_APP_DATA 时读取对应目录，不串读宿主机正式版外壳日志）
    const appDataDir = customAppData || (isolated ? '' : shellDataDir({ home: homeDir }));
    if (appDataDir) {
      if (isRoot) {
        items.push(...await scanTextLog(path.join(appDataDir, 'app.log'), 'CatBox 外壳', 'warn'));
        items.push(...await scanTextLog(path.join(appDataDir, 'restart.log'), 'CatBox 外壳 · 起停服务'));
        try {
          for (const p of await readdir(path.join(appDataDir, 'chats'))) {
            items.push(...await scanTextLog(path.join(appDataDir, 'chats', p, 'app.log'), `外壳 · ${p}`, 'warn'));
          }
        } catch { /* 无目录 */ }
      } else {
        // 对话编号（可以是中文）不许带斜杠、空段，免得拼出 ../ 读到别处的 app.log
        if (!/[\/\\\0]/.test(scopeId) && !scopeId.split('.').includes('')) items.push(...await scanTextLog(path.join(appDataDir, 'chats', scopeId, 'app.log'), `外壳 · ${scopeId}`, 'warn'));
      }
    }

    // 3. runtime/logs/*.log
    const logsDir = path.join(home, 'logs');
    try {
      for (const name of await readdir(logsDir)) {
        if (!name.endsWith('.log')) continue;
        if (!isRoot && !name.startsWith(`${scopeId}_`) && !name.startsWith(`${scopeId}.`)) continue;
        items.push(...await scanTextLog(path.join(logsDir, name), name));
      }
    } catch { /* 无日志目录 */ }

    items.sort((a, b) => (b.at || 0) - (a.at || 0));
    const counts = { crash: 0, error: 0, settings: 0, warn: 0, total: items.length };
    for (const it of items) if (counts[it.level] != null) counts[it.level]++;
    const filtered = ['crash', 'error', 'settings', 'warn'].includes(level) ? items.filter(x => x.level === level) : items;
    return { items: filtered.slice(0, 150), counts };
  }

  // 页面陷进出错循环（每帧报一次）时同一条一分钟只记一次，文件过了上限换新：不让日志无限涨、事件一直发
  const uiSeen = new Map();
  const UI_REPEAT_MS = 60e3, UI_LOG_MAX = 5 * 1024 ** 2;
  async function recordClientError({ id = 'catbox', source = '界面', message = '', detail = '', level = 'error' } = {}) {
    const project = String(id || 'catbox').replace(/[^\p{L}\p{N}_.-]/gu, '_').slice(0, 80) || 'catbox';
    const clean = value => String(value || '').replace(/[\r\n\0]+/g, ' ').slice(0, 1600);
    const key = `${project}\0${clean(source)}\0${clean(message)}`, t = now();
    if (t - (uiSeen.get(key) || -Infinity) < UI_REPEAT_MS) return false;
    for (const [k, at] of uiSeen) if (t - at >= UI_REPEAT_MS) uiSeen.delete(k);
    uiSeen.set(key, t);
    const kind = ['crash', 'error', 'settings', 'warn'].includes(String(level)) ? String(level) : 'error';
    const marker = kind === 'settings' ? 'SETTINGS' : kind.toUpperCase();
    const stack = clean(detail);
    const line = `${new Date(now()).toISOString()} ${marker} [${clean(project)}] [${clean(source) || '界面'}] ${clean(message)}${stack ? `\n    ${/^at\s/.test(stack) ? '' : 'at '}${stack}` : ''}\n`;
    const file = path.join(home, 'logs', `${project}.ui.log`);
    await mkdir(path.dirname(file), { recursive: true });
    if (((await stat(file).catch(() => null))?.size || 0) > UI_LOG_MAX) await renameRetry(file, `${file}.1`).catch(() => {});
    await appendFile(file, line, 'utf8');
    return true;
  }

  let releaseCache = null;
  async function handle({ req, res, url, send, body, remote = false }) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/dev') {
      const id = url.searchParams.get('id') || 'catbox';
      const st = await projectStatus(id);
      if (!st) { send(404, { error: '没有这段对话' }); return true; }
      send(200, st);
      return true;
    }
    // 「发布」页：要公开的各仓库本机导出克隆和 GitHub 上各到哪一版、正在导出没有（问 GitHub 慢，一分钟内的直接给上次的；?fresh=1 重问）
    if (req.method === 'GET' && p === '/api/dev/release') {
      const fresh = url.searchParams.get('fresh') === '1';
      if (fresh || !releaseCache || now() - releaseCache.at > 60000) {
        const root = path.dirname(selfDir);
        const manifests = findManifests(root);
        const repos = [...new Set(manifests.map(m => m.repo).filter(Boolean))];
        releaseCache = await releaseStatus({ root, home, repos, alive, manifests });
      }
      const live = readLive(home, alive).export || null;
      send(200, { ...releaseCache, export: { ...releaseCache.export, live: live ? { doing: live.doing || [], since: live.at || 0, steps: live.steps || [] } : null } });
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/test-tier') {
      const r = await tierPlan(url.searchParams.get('tier') || '', url.searchParams.get('id') || 'catbox');
      if (!r) { send(404, { error: '没有这一档' }); return true; }
      send(200, r);
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/test-run') {
      const r = await tierRun(url.searchParams.get('tier') || '', url.searchParams.get('at') || '', url.searchParams.get('id') || 'catbox');
      if (!r) { send(404, { error: '没有这一次的记录' }); return true; }
      send(200, r);
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/push-history') {
      send(200, await pushHistory(Number(url.searchParams.get('before')) || Infinity));
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/commit') {
      const r = await commitDetail(url.searchParams.get('hash') || '');
      if (r.error) { send(r.status || 400, { error: r.error }); return true; }
      send(200, r);
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/logs') {
      const id = url.searchParams.get('id') || 'catbox';
      const level = url.searchParams.get('level') || 'all';
      send(200, await listLogs(id, level));
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/logs/report') {
      const j = await body();
      if (await recordClientError(j)) events?.emit('logs', { id: String(j?.id || 'catbox') });
      send(200, { ok: true });
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/dbs') {
      const id = url.searchParams.get('id') || 'catbox';
      send(200, await listDatabases(id));
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/db/query') {
      const r = await queryDatabase(await body());
      send(r.status || 200, r);
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/todos') {
      const id = url.searchParams.get('id') || 'catbox';
      const t = await resolveTodoTarget(id);
      if (!t) { send(404, { error: '没有这段对话' }); return true; }
      // scope=1：连下级对话的一起（和「任务」页看到的一样；外壳拿它算新待议的黄点）
      const todos = url.searchParams.get('scope') === '1' ? await readScopeTodos(id) : await readTodos(id);
      const broken = todos.broken || (await todosBroken(t.file) ? [{ id: t.id, name: t.name }] : []);
      send(200, { id: t.id, name: t.name, todos, todosBroken: broken });
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/todo-img') {
      const id = url.searchParams.get('id') || 'catbox';
      const raw = url.searchParams.get('p') || '';
      const t = await resolveTodoTarget(id);
      const file = await resolveImagePath(t, raw);
      if (!file || !res) { send(404, { error: '找不到图片' }); return true; }
      const buf = await readFile(file).catch(() => null);
      if (!buf) { send(404, { error: '找不到图片' }); return true; }
      const ext = path.extname(file).toLowerCase();
      const headers = { 'Content-Type': IMG_MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (ext === '.svg') headers['Content-Security-Policy'] = sandboxCsp(remote);
      res.writeHead(200, headers);
      res.end(buf);
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/test') {
      const b = await body().catch(() => ({}));
      const id = String(b?.id || 'catbox');
      const spec = await resolveTestSpec(id);
      if (!spec?.configured) { send(400, { error: '暂未配置测试' }); return true; }
      void runTests(id);
      send(200, { id, running: true });
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/e2e') {
      const e2e = await recordE2eRun(e2eFile, await body());
      events?.emit('tests', { id: 'catbox' });
      send(200, { e2e });
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/todos') {
      const b = await body();
      const refused = await todoRefusal(b);
      if (refused) { send(refused[0], { error: refused[1] }); return true; }
      let todos;
      try { todos = await mutateTodo(b); }
      catch (e) { send(e?.status || 400, { error: String(e?.message || e).slice(0, 200) }); return true; }
      if (!todos) { send(404, { error: '没有这段对话' }); return true; }
      const id = String(b?.id || 'catbox');
      events?.emit('todos', { id });
      events?.emit('tree');
      send(200, { id, todos });
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/todos/reply') {
      const b = await body();
      const r = await replyTriage(b);
      send(r.status || 200, r);
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/swarm') { send(200, { max: swarmCap() }); return true; }
    if (req.method === 'POST' && p === '/api/dev/todos/swarm') {
      const b = await body();
      const r = await swarmTodos(b);
      if (!r.error || r.chats) events?.emit('todos', { id: String(b?.id || 'catbox') });
      send(r.status || 200, r);
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/todos/run') {
      const b = await body();
      const r = await runTodos(b);
      if (!r.error) { events?.emit('todos', { id: String(b?.id || 'catbox') }); events?.emit('tree'); }
      send(r.status || 200, r);
      return true;
    }
    // 点按钮后平台直接运行 Git，钩子仍按仓库自己的规则执行。
    if (p === '/api/dev/push' && req.method === 'GET') {
      const job = pushJob();
      if (job.ok === false && !job.running) {
        const repo = await repoRoot();
        const pushes = repo ? await readPushes(repo) : null;
        send(200, freshPushJob(job, { pushes }));
      } else send(200, job);
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/push') {
      if (process.env.CATBOX_STAGING || process.env.CATBOX_TEST === '1' && !buttonJobs) { send(403, { ok: false, error: '试用版不推送' }); return true; }
      if (!buttonJobs) { send(503, { ok: false, error: '平台任务服务未连接' }); return true; }
      const b = await body().catch(() => ({}));
      const r = await buttonJobs.start('push', {
        chatId: String(b?.id || 'catbox'), title: '推送远端', cwd: await repoRoot(),
        command: ['git', 'push'], ...pushSpec,
      });
      send(r.status || 202, r);
      return true;
    }
    // 「设置 › 备份」：快照要备的个人数据各有多大（范围见 core/snapshot-plan.mjs）
    if (req.method === 'GET' && p === '/api/dev/backup-local') {
      send(200, await localBackupSizes());
      return true;
    }
    // 「设置 › 备份」：存在哪、上次几次跑得怎样、仓库多大、留着哪些快照、占用怎么涨（bin/snapshot.mjs 每次拍完、清理完写的 backup-stats.json）
    if (req.method === 'GET' && p === '/api/dev/backup-stats') {
      const drive = await platformDrive({ home, rootDir: await repoRoot() }).catch(() => null);
      const target = await targetStatus({ dataDir, driveAuthorized: !!(await drive?.status().catch(() => null))?.authorized });
      const runs = await readJson(path.join(home, 'snapshot-status.json'), {});
      const stats = await readJson(path.join(dataDir, 'backup-stats.json'), null);
      const selectedAt = (await stat(targetFile(dataDir)).catch(() => null))?.mtimeMs || 0;
      const current = entry => belongsToBackupRepo(entry, target.repo, selectedAt) ? entry : null;
      const tilde = f => { const h = os.homedir(); return f && h && f.startsWith(h + path.sep) ? `~${f.slice(h.length)}` : String(f || ''); };
      send(200, { target: { kind: target.kind, configured: target.configured, folder: tilde(target.folder) }, runs: { backup: current(runs.backup), prune: current(runs.prune), drill: current(runs.drill) }, stats: current(stats) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/backup-stats') {
      if (process.env.CATBOX_STAGING) { send(403, { error: '试用版不碰备份' }); return true; }
      const r = await runSnapshot(['stats'], { timeoutMs: 5 * 60e3 });
      send(r.ok ? 200 : 502, r.ok ? { ok: true } : { error: r.error || '没算成' });
      return true;
    }
    if (req.method === 'GET' && p === '/api/dev/integrations') {
      const repo = await repoRoot();
      // 和快照同一个来源：平台 Google 连接里有 Drive 授权就用它，没有再找老地方
      const drive = await platformDrive({ home, rootDir: repo }).catch(() => null);
      const driveConfigured = !!(await drive?.status().catch(() => null))?.authorized;
      const authDir = drive?.status ? (await drive.status().catch(() => ({}))).dir || '' : '';
      const remoteUrl = (await run('git', ['-C', repo, 'remote', 'get-url', 'origin'])).trim();
      const safeRemoteUrl = remoteUrl.replace(/^(https?:\/\/)[^/@]+@/i, '$1');
      const branch = (await run('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'])).trim() || 'main';
      const gitProvider = /github\.com/i.test(safeRemoteUrl) ? 'GitHub' : /gitlab/i.test(safeRemoteUrl) ? 'GitLab' : /bitbucket/i.test(safeRemoteUrl) ? 'Bitbucket' : (safeRemoteUrl ? 'Git' : '未配置');
      const shortRepo = safeRemoteUrl.replace(/^(?:https?:\/\/[^/]+\/|git@[^:]+:)/, '').replace(/\.git$/, '');
      // 上次快照的结果（bin/snapshot.mjs 写的）：成没成、什么时候
      const last = await readFile(path.join(home, 'snapshot-status.json'), 'utf8').then(JSON.parse).then(j => j.backup || null).catch(() => null);
      const target = await targetStatus({ dataDir, driveAuthorized: driveConfigured });
      const selectedAt = (await stat(targetFile(dataDir)).catch(() => null))?.mtimeMs || 0;
      const tilde = p => { const h = os.homedir(); return p && h && (p === h || p.startsWith(h + path.sep)) ? `~${p.slice(h.length)}` : String(p || ''); };
      send(200, {
        backup: {
          kind: target.kind,
          folder: tilde(target.folder),
          last: belongsToBackupRepo(last, target.repo, selectedAt) ? last : null,
          configured: target.configured,
          driveAuthorized: driveConfigured,
          authDir: tilde(authDir),
        },
        git: {
          provider: gitProvider,
          repo: shortRepo,
          url: safeRemoteUrl,
          branch,
          configured: !!safeRemoteUrl,
        },
      });
      return true;
    }
    // 「设置 › 连接 › 备份与仓库」选备份存到哪（core/backup-target.mjs）：文件夹是这台电脑上的
    if (req.method === 'POST' && p === '/api/dev/backup-target') {
      if (process.env.CATBOX_STAGING) { send(403, { error: '试用版不改备份设置' }); return true; }
      if (!schedules) { send(500, { error: '定时任务没起来' }); return true; }
      const b = (await body()) || {};
      try {
        const extraRoots = [process.env.CATBOX_CHATS, process.env.CATBOX_HOME].filter(Boolean);
        const t = await applyTarget({ dataDir, root: path.dirname(selfDir), extraRoots, schedules, catboxDir, platformDir: selfDir, kind: String(b.kind || ''), folder: b.folder });
        events?.emit('connections');
        // 拍快照要的工具顺手装上（不大，不用问）；装不上的，到点拍快照时报进猫窝
        for (const id of t.kind === 'drive' ? ['restic', 'rclone'] : t.kind === 'folder' ? ['restic'] : []) tools?.install(id).catch(() => {});
        send(200, { ok: true, kind: t.kind });
      } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); }
      return true;
    }
    if (req.method === 'POST' && p === '/api/dev/integrations/change') {
      const b = (await body()) || {};
      if (b.kind !== 'git') { send(400, { error: '备份在设置里直接选' }); return true; }
      const kind = 'git';
      if (!chat) { send(502, { error: '对话服务没起来' }); return true; }
      const ensured = await chat.ensure('catbox').catch(e => ({ ok: false, error: e.message }));
      if (!ensured?.ok) { send(502, { error: ensured?.error || '对话打不开' }); return true; }
      const text = '【更改设置】用户点了「设置 › 代码仓库 › 更改」，要换或配代码仓库。先看 CatBox 根目录现在的 git remote。代码仓库不是备份（每小时快照已经带着程序和 .git），只在要多台电脑同步、或者自己改了平台、模板、技能想存到网上时才配。origin 还指着别人的公开仓库（推不上去）的，建议：在 GitHub 上建一个自己的私有仓库，把它设成 origin，原来的公开仓库改名成 upstream，以后从 upstream 拉更新、往 origin 推自己的改动。用简短的中文问用户想怎么配，再帮着配好；推送前要用户当次同意。';
      const sent = await chat.term('agent/send', { method: 'POST', id: 'catbox', body: { text } }).catch(e => ({ ok: false, error: e.message }));
      if (!sent?.ok) { send(502, { error: sent?.error || '发送到对话失败' }); return true; }
      send(200, { ok: true, kind });
      return true;
    }
    return false;
  }

  // 等别人处理的到期了：转成待议，要用户了断（现在解决、丢弃，或再等一次），不无限期挂着
  const expireWaiting = () => inLine(async () => {
    const seen = new Set();
    let count = 0;
    for (const n of [{ id: 'catbox' }, ...await tree.nodes()]) {
      const t = await resolveTodoTarget(n.id);
      if (!t || n.missing || seen.has(t.file)) continue;
      seen.add(t.file);
      const book = await readJson(t.file, null).catch(() => null), items = todoList(todoItemsOf(book) || []);
      // 手写的没记时间：从现在起算
      const blank = items.filter(x => x.status === 'waiting' && !x.waitingAt);
      for (const x of blank) { x.waitingAt = now(); x.waitUntil = now() + WAIT_DAYS * DAY; }
      const due = items.filter(x => x.status === 'waiting' && x.waitUntil <= now());
      if (!due.length && !blank.length) continue;
      for (const it of due) {
        const days = Math.max(1, Math.round((now() - it.waitingAt) / DAY));
        Object.assign(it, { status: 'todo', done: false, kind: 'triage', at: now(), overdue: { text: it.text, waitingAt: it.waitingAt }, options: overdueOptions(it.waitTimes || 0), text: `等别人处理的这件事已经等了 ${days} 天，到期了，要怎么了结？\n\n${it.text}` });
        delete it.waitingAt; delete it.waitUntil;
        count++;
      }
      const removed = await readRemoved(t);
      await writeJson(t.file, removed.length ? { items, removed } : { items });
      events?.emit('todos', { id: t.id });
    }
    return count;
  });

  // 对话换了编号：各处待办指定的「在哪做」「谁在做」跟着改（按改之后的对话树找文件）
  const remapTodos = map => inLine(async () => {
    const seen = new Set();
    for (const n of [{ id: 'catbox' }, ...await tree.nodes()]) {
      const t = await resolveTodoTarget(n.id);
      if (!t || n.missing || seen.has(t.file)) continue;
      seen.add(t.file);
      const book = await readJson(t.file, null).catch(() => null);
      const lists = [todoItemsOf(book), book?.removed].filter(Array.isArray);
      let hit = false;
      for (const it of lists.flat()) for (const k of ['target', 'runBy']) if (map[it?.[k]]) { it[k] = map[it[k]]; hit = true; }
      if (hit) await writeJson(t.file, book);
    }
  });

  return { remapTodos, expireWaiting, status, projectStatus, tierPlan, tierRun, runTests, mutateTodo, fileProblem, replyTriage, runTodos, swarmTodos, readScopeTodos, listDatabases, queryDatabase, handle };
}
