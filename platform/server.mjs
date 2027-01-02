// CatBox 的主服务：把平台层（platform/）和项目树、对话记录、文件、服务拼起来。
// 本机 4500（http，只听 127.0.0.1），外面 4502（https，配过对的设备经 Tailscale 或局域网进来，和本机一样用）。
// 对话在旁边单独一个进程里跑（chat-server.mjs，4501），页面经这里的 /term/ 转过去；重启主服务不打断对话。
// 数据目录默认 ~/.catbox（CATBOX_HOME 可改）：chats.json 每段对话怎么接、devices.json 配对设备（对话清单 roots.json 和用户自己选的设置 theme.json、agents.json、pins.json 在个人数据目录 chats/.catbox/）
// devices.json 配过对的设备、procs.json 和 logs/ 项目的服务、schedules/ 定时任务跑的状态和记录、run/ 对话服务的口令和运行时文件。
// 每个项目目录里的 .catbox/ 是这段对话自己的东西：docs/ 长期文档（规矩和上下文在对话的 AGENTS.md，见 core/chat-agents.mjs）、handoffs/ 换 Agent 的交接稿、uploads/ 贴进来的文件。
import { isolationEnv } from './lib/agent-isolate.mjs';
import { homedir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { existsSync, copyFileSync, mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createPlatform } from './lib/server.mjs';
import { homeTag } from './lib/home-tag.mjs';
import { createDevices } from './lib/devices.mjs';
import { alive, computerName, inTest, spawnAway, trimLog } from './lib/os.mjs';
import { serviceEnv } from './lib/start-plan.mjs';
import { assertIsolated, inside, prodDirs, quitWhenGone, quitWhenIdle } from './lib/isolate.mjs';
import { createTermProxy, SWITCH_MS } from './lib/term-proxy.mjs';
import { processRows } from './lib/os.mjs';
import { createSvcProxy } from './lib/svc-proxy.mjs';
import { selfTls, createTailscaleTls } from './lib/tls.mjs';
import { createSecureContext } from 'node:tls';
import { createAgents } from './lib/agent/agents.mjs';
import { createSwitch } from './lib/agent/switch.mjs';
import { readJson, readJsonStrict, writeJson } from './lib/agent/jsonfile.mjs';
import { createTheme, issueCardOn } from './core/theme.mjs';
import { createFeedback, platformVersion } from './core/feedback.mjs';
import { rescueText } from './lib/rescue.mjs';
import { createTree } from './core/tree.mjs';
import { createSkills } from './core/skills.mjs';
import { createCompat } from './core/compat.mjs';
import { createCluster } from './core/cluster.mjs';
import { createChats } from './core/chats.mjs';
import { createFiles } from './core/files.mjs';
import { busyAtUrl, createProcs } from './core/procs.mjs';
import { createSvcOwner, svcMap } from './core/svc-ports.mjs';
import { bookedPids } from './core/down-plan.mjs';
import { IS_WIN, svcOffset } from './lib/portable.mjs';
import { createRuns } from './core/runs.mjs';
import { createButtonJobs, updateOutput } from './core/button-jobs.mjs';
import { UPDATE_AGENTS } from './bin/agent-update.mjs';
import { HANDS, planText, setState as setUpgrade } from './core/upgrade.mjs';
import { createSelfUpdate, runFile, UPDATE_INTERVAL } from './core/self-update.mjs';
import { ADDONS_INTERVAL, createAddons } from './core/addons.mjs';
import { createAndroidUpdate } from './core/android-update.mjs';
import { createInventory } from './core/inventory.mjs';
import { createMaintenance } from './core/maintenance.mjs';
import { createAgentVersions, VERSION_INTERVAL } from './core/agent-versions.mjs';
import { createTools } from './core/tools.mjs';
import { createSync } from './core/sync.mjs';
import { createSchedules } from './core/schedules.mjs';
import { createAlerts } from './core/alerts.mjs';
import { createNotices } from './core/notices.mjs';
import { CRASH_WINDOW_MS, createCrashGuard } from './core/crash-guard.mjs';
import { findChat } from './core/same-chat.mjs';
import { dropChats } from './lib/agent/chat-files.mjs';
import { createLimits } from './core/limits.mjs';
import { createUidBook, keepOld, oldBooks, oldBooksDir } from './core/uid-book.mjs';
import { createRecycle } from './core/recycle.mjs';
import { moveBack, moveOnce } from './core/agents-move.mjs';
import { createStartSteps } from './core/start-steps.mjs';
import { AGENTS, ARCHIVED, CHAT_MODELS, PINS, THEME } from './core/personal.mjs';
import { HIDDEN_MODELS, HIDDEN_PINS, HIDDEN_ROOTS, mergeList, saveList } from './core/private-list.mjs';
import { findInBackup, pullFromBackup } from './core/snapshot-run.mjs';
import { targetStatus } from './core/backup-target.mjs';
import { platformDrive } from './core/drive.mjs';
import { createRelay } from './core/relay.mjs';
import { createWaiting, waitingOf } from './core/waiting.mjs';
import { restartWaits } from './core/restart-waits.mjs';
import { createActivity } from './core/activity.mjs';
import { createPhoneNotify } from './core/phone-notify.mjs';
import { createLocks } from './core/locks.mjs';
import { ELSEWHERE } from './lib/lock-client.mjs';
import { lockResources } from './core/lock-resources.mjs';
import { readLive } from './core/test-plan.mjs';
import { createBgResume, createTierWatchdog, genOf, ownWaits } from './core/bg-resume.mjs';
import { createHotplug } from './core/hotplug.mjs';
import { createUiWatch } from './core/ui-watch.mjs';
import { createDev, MANUAL_TIERS, TEST_TIERS, pushSpec } from './core/dev.mjs';
import { createConnections } from './core/connections.mjs';
import { createContext } from './core/context.mjs';
import { createTokens } from './core/tokens.mjs';
import { createEvents } from './core/events.mjs';
import { createPrint } from './core/print.mjs';
import { createLocation } from './core/location.mjs';
import { bundleOf, bundleRoot, defaultChats, defaultHome, homeDir, personalDir, toolsEnv } from './lib/places.mjs';
const BOOT = randomBytes(6).toString('hex');   // 这次起来的编号：页面看它变没变，知道服务重启好了没有

const here = path.dirname(fileURLToPath(import.meta.url));
export { defaultHome, homeDir, defaultChats, personalDir };
const defaultSub = (envKey, sub, { requireBundleExists = false, fallback, altEnv = '' } = {}) => () => {
  if (process.env[envKey]) return process.env[envKey];
  if (altEnv && process.env[altEnv]) return process.env[altEnv];
  const r = bundleRoot();
  if (r && (!requireBundleExists || existsSync(path.join(r, sub)))) return path.join(r, sub);
  if (fallback) return fallback();
  const shared = path.join(homedir(), 'CatBox', sub);
  return existsSync(shared) ? shared : path.join(homeDir(), sub);
};
export const defaultTools = defaultSub('CATBOX_TOOLS', 'tools', { requireBundleExists: true });
export const defaultSkills = defaultSub('CATBOX_SKILLS', 'skills');
export const defaultTemplates = defaultSub('CATBOX_TEMPLATES', 'templates');
const jsonStore = file => ({ read: fallback => readJson(file, fallback), readStrict: fallback => readJsonStrict(file, fallback, { check: v => v === null || (typeof v === 'object' && !Array.isArray(v)) }), write: value => writeJson(file, value) });

// 定期清掉运行目录里过期的临时交接稿（handoffs）、贴图/PDF（uploads）、无头浏览器的输出（browser-output）和临时进程的日志（logs/run-*.log），默认留 3 天
export async function cleanTemp(home, { maxAgeMs = 3 * 86400e3, now = Date.now } = {}) {
  const cutoff = now() - maxAgeMs;
  let removed = 0;
  const sweep = async (dir, keepRoot, pick = () => true) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (pick(e.name, true)) await sweep(p, false); continue; }
      if (!pick(e.name, false)) continue;
      const info = await stat(p).catch(() => null);
      if (info && info.mtimeMs < cutoff) { await rm(p, { force: true }).catch(() => {}); removed++; }
    }
    if (!keepRoot) {
      const left = await readdir(dir).catch(() => null);
      if (left && !left.length) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
  for (const sub of ['uploads', 'handoffs', 'browser-output']) await sweep(path.join(home, sub), true);
  await sweep(path.join(home, 'logs'), true, (name, dir) => !dir && /^run-[0-9a-z]+\.log$/.test(name));
  return removed;
}

const safeId = id => String(id || 'misc').replace(/[^\p{L}\p{N}_.-]+/gu, '_');

// chatsDir：新建最上层对话时目录默认放在哪（CATBOX_CHATS，不给就是 ~/CatBox/chats 或 ~/Workspace）
// catboxDir：猫窝这段对话的目录（它的 .catbox 个人数据、Agent 在哪干活、下级对话放哪），默认 <chatsDir>/猫窝；
// 平台代码（selfDir）只放程序，猫窝的清单 catbox.json 跟着代码走。测试另给 selfDir 又没给 chatsDir 时就用 selfDir，免得碰到真数据
export const catboxHome = (chatsDir = defaultChats()) => path.join(chatsDir, '猫窝');
export function createCatbox({ home = homeDir(), dataDir = home, selfDir = here, bundleDir = '', tls = null, sitePort = 4502, hosts = () => [], fetchImpl = fetch, agentOptions = {}, devOptions = {}, tokenOptions = {}, toolsOptions = {}, chatsDir = '', catboxDir = '', toolsDir = defaultTools(), skillsDir = defaultSkills(), templatesDir = '', onDevices = () => {}, clusterOptions = {}, restartServices = null, selfUpdateOptions = {}, ownsAgents = false } = {}) {
  // 测试或隔离实例（自定义 home 或 CATBOX_TEST）未显式传 chatsDir 且未设 CATBOX_CHATS 时，绝不回落到正式版 chats/
  const isolatedHome = path.resolve(home) !== path.resolve(homeDir());
  const topChats = chatsDir || ((isolatedHome || inTest()) && !process.env.CATBOX_CHATS ? path.join(home, 'chats') : defaultChats());
  const nestDir = catboxDir || (chatsDir || selfDir === here ? catboxHome(topChats) : selfDir);
  if (!existsSync(nestDir)) mkdirSync(nestDir, { recursive: true });
  const tplDir = templatesDir || defaultTemplates();
  const run = path.join(home, 'run');
  const logError = async (error, context = {}) => {
    const message = String(error?.stack || error?.message || error || '未知错误').replace(/[\r\n\0]+/g, ' ').slice(0, 3000);
    const route = `${context.method || ''} ${context.path || ''}${context.status ? ` [HTTP ${context.status}]` : ''}`.trim();
    const line = `${new Date().toISOString()} ERROR${route ? ` ${route}` : ''} ${message}\n`;
    let wrote = false;
    try { const dir = path.join(home, 'logs'); await mkdir(dir, { recursive: true }); await appendFile(path.join(dir, 'main.log'), line, 'utf8'); wrote = true; } catch { /* 留给进程 stderr */ }
    // start.mjs 已将后台主服务 stderr 重定向到 main.log，写盘成功且非交互终端时不再重复打到 stderr，避免日志页每条错误重复两遍
    if (!wrote || process.stderr.isTTY) console.error(line.trim());
  };
  const filesRoot = bundleDir || bundleOf(selfDir);
  let tree, hotplug;
  const events = createEvents();
  const compat = createCompat({ templatesDir: tplDir, agentsFile: path.join(here, 'lib', 'agent', 'drivers', 'compat.json') });
  const skills = createSkills({ skillsDir, templatesDir: tplDir, selfDir, ownsAgents, bundleDir: filesRoot, tree: { nodes: () => tree.nodes() }, onChange: reason => { events.emit('skills', { reason }); void hotplug?.trigger({ reason, refresh: true }); },
    // 模板写坏了：报进猫窝；修好了，没人动过的那条了结
    onTemplate: async ({ id, dir, problems, changed }) => {
      if (changed || !problems.length) await alerts.clear(`template:${id}:`);   // 一直坏着的，服务重启不再报一遍
      const title = `模板「${id}」写得有问题`, titleEn = `The template "${id}" has problems`;
      if (!problems.length) return dev.settleProblem({ titles: [title, titleEn] });
      const check = `node platform/bin/template-check.mjs ${JSON.stringify(dir)}`, list = k => problems.map(p => `- ${p[k]}`).join('\n');
      return alerts.report({ key: `template:${id}:${list('zh')}`, title, text: `${path.join(dir, 'template.json')} 有这些问题，用它的对话可能少页面、起不了服务：\n${list('zh')}`, ask: `照 platform/docs/templates.md 修好，再跑 ${check} 查到没有问题。`,
        en: { title: titleEn, text: `${path.join(dir, 'template.json')} has these problems. Chats that use it may miss pages or fail to start services:\n${list('en')}`, ask: `Fix it following platform/docs/templates.md, then run ${check} until it reports no problems.` } });
    } });
  tree = createTree({ home, rootsFile: path.join(dataDir, 'roots.json'), hiddenRootsFile: path.join(home, HIDDEN_ROOTS), self: { id: 'catbox', dir: nestDir, name: '猫窝', manifest: path.join(selfDir, 'catbox.json'), ports: { 4500: Number(process.env.CATBOX_PORT) || 4500, 4501: Number(process.env.CATBOX_CHAT_PORT) || 4501 } }, rootDir: filesRoot, chatsDir: chatsDir || (selfDir === here ? topChats : ''), skills,
    deny: dir => (process.env.CATBOX_STAGING && prodDirs(here).some(d => inside(dir, d)) ? '试用版不能挂正式版的对话' : ''),
    // 对话的 chat.json 手改坏了：列表里先当空对话挂着，报进猫窝让 Agent 修
    onBroken: ({ dir, file, why }) => void Promise.resolve().then(() => alerts.report({ key: `chat-json:${file}`, title: '对话清单文件坏了', text: `${file} 不是有效的 JSON（${why}）。它管的对话在列表里不见了或只按目录名当空对话显示，模板和页面都没了；在页面上新建、改名、归档也会停下。原来的内容还在文件里。`, ask: '照原来的意思把这个文件修好。',
      en: { title: 'A chat list file is broken', text: `${file} is not valid JSON (${why}). The chats it describes are missing from the list, or shown as empty chats named after their folder, without their template and pages; creating, renaming and archiving on the page also stop. The original content is still in the file.`, ask: 'Repair this file so it means what it did before.' } })).catch(() => {}),
    // 对话写着的模板不在了：报进猫窝，让 Agent 查是改了名还是删了
    onNoTemplate: ({ id, dir, template, name }) => void Promise.resolve().then(() => alerts.report({ key: `no-template:${dir}:${template}`, title: '对话用的模板不在了', text: `对话「${name}」（编号 ${id}，目录 ${dir}）的 .catbox/chat.json 写着用模板「${template}」，可模板目录里没有它（改了名、删了，或这台电脑没装）。这段对话现在只当空对话显示，模板的页面和技能都没了。`, ask: '查一下：模板改了名就把 chat.json 的 template 改成新名字；真删了就跟用户说一声。',
      en: { title: 'The template of a chat is missing', text: `The chat "${name}" (ID ${id}, folder ${dir}) uses the template "${template}" according to its .catbox/chat.json, but that template is not in the templates folder (renamed, deleted, or not installed on this computer). The chat now shows as an empty chat, without the pages and skills of the template.`, ask: 'Check it: if the template was renamed, change template in chat.json to the new name; if it was really deleted, tell the user.' } })).catch(() => {}) });
  // 按对话记的东西落盘用 uid，程序里照旧用编号（core/uid-book.mjs）；头一回换之前把旧的留一份
  const uids = createUidBook({ nodes: () => tree.nodes() });
  keepOld(oldBooks(home, dataDir), oldBooksDir(home));
  // 自动化单测里没显式传 models / usage 时不探测本机真实 Agent CLI，避免每开一个测试外壳就拉起一堆 claude / agy / codex 进程
  const testMode = inTest();
  const agents = createAgents({ store: jsonStore(path.join(dataDir, AGENTS)), workDir: run, onSave: () => events.emit('agents'), onSessionChange: () => { void hotplug?.trigger({ reason: '对话设置改了' }); }, ...(testMode && !agentOptions.models ? { models: async () => ({}) } : {}), ...agentOptions });
  const chatsFile = path.join(home, 'chats.json');
  const oldTalksFile = path.join(home, 'talks.json');
  if (!existsSync(chatsFile) && existsSync(oldTalksFile)) { try { copyFileSync(oldTalksFile, chatsFile); } catch { /* 忽略 */ } }
  const location = createLocation({ home, onChange: () => events.emit('location') });
  const chats = createChats({ file: chatsFile, modelsFile: path.join(dataDir, CHAT_MODELS), lang: () => uiLang(), issueCard: async () => issueCardOn(await readJson(path.join(dataDir, THEME), null)), tree, agents, loggedIn: async id => !(await switcher.usage.authNeeded(id)), guide: path.join(selfDir, 'AGENTS.md'), chatsDir: topChats, rootDir: filesRoot, location, uids });
  const talks = chats;
  const tokens = createTokens({ home, tree, talks: chats, archivedUids: () => recycle.uids(), ...tokenOptions,
    // 用量库坏了：已挪到一边、建了新的，报进猫窝
    onCorrupt: ({ moved, why }) => void Promise.resolve().then(() => alerts.report({ key: `tokens-db:${moved}`, title: '用量库坏了，已重建', text: `Token 用量库读不了（${why}），坏的那份挪到了 ${moved}，已经建了新的，各家 Agent 日志还在的用量会重新数回来；更早的可以从快照备份里找回（snapshot.mjs restore）。`,
      en: { title: 'The usage database was broken and has been rebuilt', text: `The token usage database could not be read (${why}). The broken one was moved to ${moved} and a new one was created. Usage still in the Agent logs will be counted again; older usage can be restored from a snapshot backup (snapshot.mjs restore).` } })).catch(() => {}) });
  const files = createFiles({ tree, roots: filesRoot ? { catbox: filesRoot } : {}, code: { catbox: selfDir }, home, chatsDir: topChats, deviceAlive: async id => (await devices.list()).some(d => d.id === id) });
  // 对话服务没开：确定一段都没有，回空；开着却没答上来：回 null，用的地方当「不知道」
  const liveSessions = async () => {
    let r;
    try { r = await chat.term('sessions'); } catch (e) { return e.status === 503 || e.cause?.code === 'ECONNREFUSED' ? [] : null; }
    const j = r?.ok ? await r.json().catch(() => null) : null;
    return Array.isArray(j?.sessions) ? j.sessions : null;
  };
  const cluster = createCluster({ tree, selfDir, waits: () => Object.values(liveTests() || {}).map(r => r?.chat).filter(Boolean), ...clusterOptions, sessions: liveSessions });
  const uiLang = async () => ((await readJson(path.join(dataDir, THEME), null))?.lang === 'en' ? 'en' : 'zh');
  let crashGuard = null;
  // 模板服务：这一套的标识和端口偏移带给起的服务；端口上是别套的服务就不连（core/svc-ports.mjs）
  const svcEnv = { CATBOX_SET: homeTag(home), ...toolsEnv() };
  try { svcEnv.CATBOX_SVC_OFFSET = String(svcOffset()); } catch (e) { console.error(e.message); }
  const owner = createSvcOwner({
    tag: svcEnv.CATBOX_SET, fetchImpl,
    dirs: async () => [dataDir, ...(await tree.nodes()).map(n => n.dir)],
    booked: async () => { const table = await processRows(); return [...await bookedPids({ home, file: 'procs.json', rows: table }), ...await bookedPids({ home, file: 'runs.json', rows: table })]; },
  });
  const procs = createProcs({
    home, tree, env: svcEnv, foreign: owner.foreign, canStart: !process.env.CATBOX_STAGING || process.env.CATBOX_PROCS === '1', busy: () => busyTalks(),
    onChange: info => events.emit('procs', info || {}),
    onCrash: async ({ owner, name, port, code, signal, logFile = '' }) => {
      if (!crashGuard) return;
      const kind = `svc:${owner}/${name}`;
      const en = (await uiLang()) === 'en';
      const detail = en
        ? (port ? `Managed service "${name}" (port ${port}) exited unexpectedly` : `Managed service "${name}" exited unexpectedly`)
        : (port ? `托管服务「${name}」（端口 ${port}）意外退出` : `托管服务「${name}」意外退出`);
      const label = en ? `Service "${name}"` : `服务「${name}」`;
      const rec = await crashGuard.record(kind, { detail, code, signal });
      if (rec.tripped) procs.halt(owner, name, CRASH_WINDOW_MS);
      let restarted = false;
      if (rec.shouldRestart) {
        try { await procs.start(owner, name); restarted = true; } catch { /* 启动失败照样报 */ }
      }
      const logTail = await procs.tail(owner, name, 1500).catch(() => '');
      await crashGuard.report({ kind, label, to: owner, detail, code, signal, logTail, logFile, restarted, counted: rec });
    },
  });
  const inventory = createInventory({ home, tree, toolsDir, codeDir: selfDir === here ? selfDir : '', onChange: () => events.emit('inventory') });
  const tools = createTools({ toolsDir, home, templatesDir: tplDir, templateManifest: id => skills.templateManifest(id), nodes: () => tree.nodes(), onChange: () => events.emit('tools'), ...toolsOptions });
  const devices = createDevices({ file: path.join(home, 'devices.json'), onChange: () => { events.emit('devices'); onDevices(); }, onCode: () => onDevices() });
  // 跨端已读时间戳（runtime/seen.json）：桌面端或手机端任意一端看过已完成对话，其它端 1.5 秒内同步消掉黄点
  const seenFile = path.join(home, 'seen.json');
  let seenBook = null, seenLoading = null;
  const seenIo = uids.io({ keys: true });
  const loadSeen = async () => {
    if (seenBook) return seenBook;
    seenLoading ||= seenIo.read(seenFile, {}).then(j => { seenBook = j && typeof j === 'object' && !Array.isArray(j) ? j : {}; return seenBook; }).finally(() => { seenLoading = null; });
    return seenLoading;
  };
  const markSeen = async (id, at) => {
    // 已经删掉、归档的不记：别的设备晚到的一拍不能把清掉的又写回来
    if (!id || !(await tree.find(id))) return 0;
    const book = await loadSeen();
    const next = Math.max(Number(book[id] || 0), Number(at || 0) || Date.now());
    if (next > Number(book[id] || 0)) { book[id] = next; await seenIo.write(seenFile, book); }
    return book[id];
  };
  // 置顶、隐藏的名单读改写排队：同时点几个不互相盖掉
  let marksQueue = Promise.resolve();
  const marksLine = fn => (marksQueue = marksQueue.catch(() => {}).then(fn));
  // 置顶（个人数据目录的 pins.json：按置顶先后的项目编号）：只在自己那一层排最前，猫窝固定最上；手机电脑共用
  const pinFile = path.join(dataDir, PINS);
  // 无痕对话的置顶另记在运行目录（hidden-pins.json），编号不进快照
  const hiddenPinFile = path.join(home, HIDDEN_PINS);
  const openPins = async () => { const j = await readJson(pinFile, { ids: [] }); return (await uids.decode(Array.isArray(j?.ids) ? j.ids.map(String) : [], { items: true })).map(id => ({ id })); };
  const secretPins = async () => { const j = await readJson(hiddenPinFile, { ids: [] }); return (await uids.decode(Array.isArray(j?.ids) ? j.ids : [], { fields: ['id', 'after'] })).filter(x => typeof x?.id === 'string'); };
  const loadPins = async () => mergeList(await openPins(), await secretPins()).map(x => x.id);
  const savePins = async ids => {
    const nodes = new Map((await tree.nodes()).map(n => [n.id, n])), secretWas = await secretPins(), was = new Set(secretWas.map(x => x.id));
    await saveList({ list: ids.map(id => ({ id })), isSecret: x => (nodes.has(x.id) ? !!nodes.get(x.id).hidden : was.has(x.id)), secretWas, writeOpen: async l => writeJson(pinFile, { ids: await uids.encode(l.map(x => x.id), { items: true }) }), writeSecret: async l => writeJson(hiddenPinFile, { ids: await uids.encode(l, { fields: ['id', 'after'] }) }) });
  };
  // 老数据里无痕对话的名字还在进快照的那几份清单里：起来时搬一次
  const settlePrivate = async () => {
    await tree.settleRoots();
    // 每段对话都有自己的 uid；归档里的也补上
    await tree.settleUids().catch(e => console.error(`补 uid：${e.message}`)); await recycle.uids().catch(e => console.error(`归档补 uid：${e.message}`));
    await marksLine(async () => {
      const pins = await openPins(); if (!pins.length) return;
      const hidden = new Set((await tree.nodes()).filter(n => n.hidden).map(n => n.id));
      if (pins.some(x => hidden.has(x.id))) await savePins(await loadPins());
    });
  };
  const setPin = (id, on) => marksLine(async () => {
    const ids = (await loadPins()).filter(x => x !== id);
    if (on) ids.push(id);
    await savePins(ids);
    return ids;
  });
  // 同一个父项目下：置顶的按置顶先后排在前，其余保持原顺序；整棵树仍按先父后子排
  const pinOrder = (list, pins) => {
    const rank = new Map(pins.map((id, i) => [id, i]));
    const kids = new Map();
    for (const n of list) { const k = n.parent || ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(n); }
    const out = [], seen = new Set();
    const walk = parent => {
      const sibs = [...(kids.get(parent) || [])].map((n, i) => [n, i]).sort(([a, i], [b, j]) => (a.id === 'catbox' ? -1 : b.id === 'catbox' ? 1 : 0) || (rank.has(a.id) ? rank.get(a.id) : 1e9) - (rank.has(b.id) ? rank.get(b.id) : 1e9) || i - j);
      for (const [n] of sibs) { if (seen.has(n.id)) continue; seen.add(n.id); out.push(n); walk(n.id); }
    };
    walk('');
    for (const n of list) if (!seen.has(n.id)) out.push(n);
    return out;
  };
  // 对话服务在哪、口令是什么：它起来时写在运行目录里
  const termInfo = async () => { const t = await readJson(path.join(run, 'term.json'), null); return t?.port && t?.token ? t : null; };
  events.setTermInfo(termInfo);
  const term = async (api, { method = 'GET', id, body, wait = 5000 } = {}) => {
    const t = await termInfo();
    if (!t) throw Object.assign(new Error('对话服务没起来'), { status: 503 });
    if (api === 'agent/send' && !body.mid) body = { ...body, by: 'platform' };   // 用户自己打的直接发给对话服务，经主服务的都是平台代发（带 mid 的是用户离线时写的）
    return fetchImpl(`http://127.0.0.1:${t.port}/api/${api}${id ? `?id=${encodeURIComponent(id)}` : ''}`, { method, headers: { Authorization: `Bearer ${t.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(wait) });
  };
  // 换 Agent 的自己用 rawChat；别处替用户打开、发话的一律用 chat：正在换的先等换好（最多十秒），不把旧的那家又打开
  const rawChat = {
    term,
    async ensure(id, take, { bg = false, lazy = false } = {}) { const r = await term('open', { method: 'POST', id, body: { page: 'chat', take: !!take, bg: !!bg, lazy: !!lazy }, wait: 100000 }); const j = await r.json().catch(() => ({})); return r.ok ? { ok: true, kind: j.kind || 'chat', warming: !!j.warming, lazy: !!j.lazy } : { ok: false, status: r.status, ...j }; },
    logFor: async () => null,
  };
  const switched = async id => { let t; await Promise.race([switcher.settled(id), new Promise(r => { t = setTimeout(r, SWITCH_MS); })]); clearTimeout(t); };
  const chat = { ...rawChat, ensure: async (id, ...how) => { await switched(id); return rawChat.ensure(id, ...how); } };
  const notices = createNotices({ home, chat, uids, onChange: () => events.emit('tree') });
  const alerts = createAlerts({ home, chat, uids, lang: uiLang, auto: () => agents.autoCheck(), isIncognito: async id => !!(await tree.find(id).catch(() => null))?.hidden, file: async p => { const ok = await dev.fileProblem(p); if (ok) await notices.mark(p.id, p.text).catch(() => {}); return ok; }, ...(process.env.CATBOX_STAGING ? { notify: () => {} } : {}) });
  crashGuard = createCrashGuard({ home, alerts, lang: uiLang });
  const schedules = createSchedules({ home, tree, chat, uids, alerts, notices, lang: uiLang, wake: id => procs.wakeFor(id), onChange: () => events.emit('schedules') });
  const contextDocs = createContext({ tree, chatsDir: topChats, rootDir: path.dirname(selfDir), skillsDir, platformDir: selfDir, events, chat });
  const connections = createConnections({ home, dataDir, chat, rootDir: selfDir, tree, skills, events, staging: !!process.env.CATBOX_STAGING, fetch: fetchImpl, alerts, lang: uiLang, onGoogle: () => void dev.firstShot().catch(e => console.error(`授权后没能开始拍快照：${e.message}`)) });
  const relay = createRelay({ home, tree, talks, chat, uids });
  const liveTests = () => readLive(home, alive);
  // 测试平时要多久：这一档最近 5 次跑全的耗时中位数（任务页估还要多久用）；读不到给 0
  const tierExpect = async tier => {
    const t = TEST_TIERS.find(x => x.id === tier);
    if (!t) return 0;
    try {
      const book = JSON.parse(await readFile(path.join(home, t.file), 'utf8'));
      const ms = (Array.isArray(book) ? book : book?.runs || []).filter(r => !r.partial && r.durationMs > 0).slice(0, 5).map(r => r.durationMs).sort((a, b) => a - b);
      return ms.length ? ms[Math.floor(ms.length / 2)] : 0;
    } catch { return 0; }
  };
  // 独享资源的锁（Windows 实机、USB 手机、模拟器）：「开发 › 资源」页看谁占着、谁在等；在等的对话算后台忙
  const locks = createLocks({ chatBusy: async id => { if (id.startsWith(ELSEWHERE)) return true; const p = (await phases()).get(id)?.phase; return p === 'run' || p === 'ask' || relay.isBusy(id); }, resources: () => lockResources({ home }), file: path.join(home, 'locks.json'), onChange: () => events.emit('procs', { locks: true }) });   // 「开发」的后台、资源页都听 procs
  // 统一后台忙单一事实来源：左栏闪烁、对话页底条、详情弹窗、防误报卡住与手机通知全部读这一份
  // 给人看的排队说明里写占着的那段对话叫什么；无痕的不带名字和在干什么
  const lockWaits = async () => {
    const byId = new Map((await tree.nodes()).map(n => [n.id, n]));
    return locks.waits().map(w => { const n = byId.get(w.holder?.chat); return n ? { ...w, holder: { ...w.holder, ...(n.hidden ? { name: '别的对话', what: '' } : { name: n.name }) } } : w; });
  };
  const activity = createActivity({ cluster, liveTests, locks: () => locks.waits(), namedLocks: lockWaits, more: () => restartWaits(home), onChange: () => events.emit('tree') });
  const waiting = createWaiting({ cluster, liveTests, term, expect: tierExpect, locks: lockWaits, extra: () => activity.claimedList(), keep: () => bgResume.keep() });
  const bgBusyNow = () => activity.busyChats();
  // 手机通知栏：左栏同一份忙闲，加上每段在做的那一步（core/phone-notify.mjs）
  const phoneList = async () => {
      const [live, seen, bg, all] = await Promise.all([phases(), loadSeen(), bgBusyNow(), tree.nodes(), notices.load()]);
      const by = new Map(all.map(n => [n.id, n])), secret = n => { for (let c = n, i = 0; c && i < 32; c = by.get(c.parent), i++) if (c.hidden) return true; return false; };
      return all.map(n => { const s = live.get(n.id), p = s?.phase || ''; const seenAt = Number(seen[n.id] || 0); return { id: n.id, name: n.name, hidden: secret(n), ...notices.over(n.id, { phase: p === 'run' || p === 'ask' ? p : relay.isBusy(n.id) ? 'run' : p, doneAt: s?.doneAt || 0, seenAt, hidden: n.hidden }), seenAt, bg: bg.has(n.id) }; });
  };
  const phoneNotify = createPhoneNotify({
    list: phoneList,
    snapshot: async id => { const r = await term('agent/snapshot', { id, wait: 3000 }); return r.ok ? r.json() : null; },
    lang: uiLang,
  });
  // 对话服务重启时后台的活跟着没了：记下各对话在后台等什么，对话服务换了就叫它们接着做（core/bg-resume.mjs）
  const sendResume = async (id, text) => {
    if (!(await tree.find(id).catch(() => null))) return true; // 对话没了就不发了
    const ens = await chat.ensure(id, false, { bg: true }).catch(() => null);
    if (!ens?.ok || ens.kind !== 'chat') return false;
    const r = await term('agent/send', { method: 'POST', id, body: { text } }).catch(() => null);
    return !!r?.ok;
  };
  const bgResume = createBgResume({
    io: uids.io({ inside: ['chats', 'owed', 'wakes'] }),
    file: path.join(home, 'bg-waiting.json'),
    // 对话服务连不上时回空：这一圈不记，免得拿空清单盖掉
    gen: async () => { const info = await termInfo(); return info && (await term('sessions').catch(() => null))?.ok ? genOf(info.boot || info.token) : ''; },
    waitingAll: async () => { const nodes = ownWaits((await cluster.snapshot('catbox')).nodes); return Object.fromEntries(nodes.filter(n => n.kind === 'talk').map(n => [n.id, waitingOf(nodes, n.id)])); },
    lang: uiLang,
    pendingWakes: () => cluster.pendingWakes(),
    busy: async id => { const ph = (await phases()).get(id)?.phase; return ph === 'run' || ph === 'ask' || relay.isBusy(id); },
    send: sendResume,
  });
  // 审核、模拟各一只看门狗：跑着没收尾、负责的对话却停住了，推它接着做
  const tierWatchdogs = MANUAL_TIERS.map(tier => createTierWatchdog({
    tier,
    file: path.join(home, tier.file),
    busy: async id => { const ph = (await phases()).get(id)?.phase; return ph === 'run' || ph === 'ask' || relay.isBusy(id); },
    // 读不出后台（进程表读失败）：当它还在等，不去推它
    waiting: async id => { const snap = await cluster.snapshot(id).catch(() => null); return !snap || waitingOf(snap.nodes, id, liveTests(), locks.waits(), activity.claimedList()).length > 0; },
    limited: async id => {
      if ((await phases()).get(id)?.limit) return true;
      return limits.isLimited(id);
    },
    replies: async id => relay.isOpen(id),   // 派给别的对话的活还没回来：回来时自己会接着做
    send: sendResume,
  }));

  hotplug = createHotplug({ skillsDir, tokenFile: path.join(home, 'browser-extension-token'), chat, onSkillsChange: reason => { events.emit('skills', { reason }); if (ownsAgents) void skills.sync({ quiet: true }).catch(e => console.error(`链共享技能出错：${e.message}`)); } });
  const uiWatch = createUiWatch({ tree, files, skills, onChange: () => events.emit('tree') });
  const printer = createPrint({ files });
  const agentVersions = createAgentVersions({ home, onChange: () => {
    events.emit('agent-update');
    events.emit('usage', { agent: 'models' });
  } });
  const testUsage = testMode ? { forModel: async () => [], authNeeded: async () => false, invalidate() {}, has: () => false } : null;
  const switcher = createSwitch({ agents, chat: rawChat, store: talks, pendingFile: path.join(home, 'pending-moves.json'), io: uids.io({ keys: true }), dir: async id => path.join(home, 'handoffs', safeId((await uids.names()).key(id))), usage: testUsage, claudeNames: async () => (await agentVersions.read()).agents?.claude?.models || {}, onUsageChange: agent => events.emit('usage', { agent }), lang: uiLang });
  // 额度用完时：按设置停着、等恢复接着做或换备用模型（core/limits.mjs）
  // 归档：归档的项目和对话先进这里，能恢复，30 天后从本地删掉、留记录标「只在备份里有」（core/recycle.mjs）
  const marks = {
    take: ids => marksLine(async () => {
      const pins = await loadPins(), pinned = pins.filter(x => ids.includes(x));
      if (!pinned.length) return null;
      await savePins(pins.filter(x => !ids.includes(x)));
      return { pinned };
    }),
    give: async ({ pinned = [] } = {}) => { for (const id of pinned) await setPin(id, true); },
  };
  const backupTarget = async () => { const drive = await platformDrive({ home, rootDir: path.dirname(selfDir) }).catch(() => null); return targetStatus({ dataDir, driveAuthorized: !!(await drive?.status().catch(() => null))?.authorized }); };
  const recycle = createRecycle({ home, dir: path.join(dataDir, ARCHIVED), tree, talks, marks, ownsAgents, wipe: (ids, uidList) => wipeIds(ids, uidList),
    leaving: () => uids.names({ fresh: true }),
    away: async pairs => { await notices.park(pairs); const book = uids.park(await loadSeen(), pairs); await seenIo.write(seenFile, book); },
    returning: pairs => uids.expect(pairs),
    returned: async dir => { if (dir) for (const m of await moveBack({ home, chatsDir: topChats, dir })) if (m.error) console.error(`对话的长期上下文没搬成：${m.from}：${m.error}`); await notices.revive(); await seenIo.write(seenFile, await uids.revive(await loadSeen())); },
    closeTalk: id => term('close', { method: 'POST', id, body: { archive: true } }), pull: pullFromBackup, saved: findInBackup, backup: async () => (await backupTarget()).kind, alerts });
  if (!process.env.NODE_TEST_CONTEXT) recycle.start();
  // 第一次用的清单
  const startSteps = createStartSteps({ dataDir, checks: {
    agent: async () => (await agents.first(async id => !(await switcher.usage.authNeeded(id)))).sure,
    chat: async () => (await tree.nodes()).some(n => n.id !== 'catbox'),
    phone: async () => devices.hasPhone(),
    backup: async () => (await backupTarget()).configured,
  } });
  const limits = createLimits({ chat, agents, switcher, lang: uiLang, store: talks, file: path.join(home, 'limit-waits.json'), alerts, uidOf: id => tree.uidFor(id),
    // 拷出来的目录带着同一个 uid：编号也对得上的那段优先
    idOf: async (uid, was) => findChat(await tree.nodes(), { uid, id: was })?.id || '' });
  switcher.bindLimits(limits);
  if (!process.env.NODE_TEST_CONTEXT) limits.start();
  // 开着的对话现在在干嘛（左栏的光和点）
  const phases = async () => { const r = await term('sessions').catch(() => null); const j = r?.ok ? await r.json().catch(() => null) : null; return new Map((j?.sessions || []).map(s => [s.id, s])); };

  // 临时进程：对话在后台起的东西都经这里起或认领，对话闲了、没了、目录没了就收；每分钟兜底扫一遍没人认领的（core/runs.mjs）
  const busyTalks = async () => { const live = await phases(); const out = new Set(); for (const n of await tree.nodes()) { const ph = live.get(n.id)?.phase; if (ph === 'run' || ph === 'ask' || relay.isBusy(n.id)) out.add(n.id); } return out; };
  // 收对话起的临时进程时，在后台还等着东西的对话也不算闲（这一轮说完了、在等后台命令跑完的，接着还要用它起的东西）
  // 读不出后台（进程表读失败）：这一轮当所有对话都不闲，一个都不收，免得把正在跑测试、等后台命令的对话起的东西收掉
  const busyOrWaiting = async ({ skip = [] } = {}) => { const out = await busyTalks(); const snap = await cluster.snapshot('catbox').catch(() => null); if (!snap) { for (const n of await tree.nodes()) out.add(n.id); return out; } for (const id of await activity.busyChats(snap.nodes, { skip })) out.add(id); return out; };
  const ownPorts = async () => [Number(process.env.CATBOX_PORT) || 4500, sitePort, (await termInfo())?.port].filter(Boolean);
  const runs = createRuns({ home, tree, rootDir: filesRoot || path.dirname(selfDir), busy: busyOrWaiting, ownPorts, alerts, sweepEmulators: ownsAgents, onChange: () => events.emit('procs', {}) });
  const buttonJobs = createButtonJobs({ runs, tree, chat, alerts, activity, file: path.join(home, 'button-jobs.json'), io: uids.io({ fields: ['chat'] }), onChange: key => events.emit(key === 'push' ? 'commits' : key === 'self-update' ? 'self-update' : 'agent-update') });
  // 更新 Agent 怎么看进度、做完干什么
  const updateSpec = agent => ({
    ...updateOutput,
    changed: async () => {
      agents.refreshModels();
      await hotplug.trigger({ agent, reason: `更新 ${UPDATE_AGENTS[agent]}完成` });
      await agentVersions.refresh(agent);
    },
  });
  // 更新猫窝自己：代码换好后，脱开本服务去等对话空下来、重启、换外壳（bin/self-update.mjs finish）
  const selfUpdate = createSelfUpdate({ root: path.dirname(selfDir), home, onChange: () => events.emit('self-update'), report: x => alerts.report(x), settle: (titles, before) => dev.settleProblem({ titles, before }), ...selfUpdateOptions });
  // 别人做的模板和技能：贴 GitHub 链接装、更新、删
  const addons = createAddons({
    templatesDir: tplDir, skillsDir, root: path.dirname(path.resolve(tplDir)), file: path.join(home, 'addons.json'), nodes: () => tree.nodes(),
    removeSkill: id => skills.remove(id), syncSkills: async () => { if (ownsAgents) await skills.sync({ quiet: true }); },
    // 更新了代码：正在跑的服务换新，在直播、导出的由它自己拒绝，等睡下再起就是新的
    restart: async id => { const all = await tree.nodes(); for (const s of (await procs.list('catbox')).filter(x => x.managed && x.up && all.find(n => n.id === x.owner)?.template === id)) await procs.restart({ owner: s.owner, name: s.name }).catch(e => console.error(`更新模板后重启服务：${e.message}`)); },
    onChange: what => { events.emit('addons'); if (what) { events.emit('skills', { reason: '模板和技能换了' }); events.emit('tree'); } },
  });
  let updating = false;
  // 更新由谁来做：「猫窝」这段用的那家排第一，再是别的登录着、能自己动手的
  const upgradeHands = async () => {
    if ((await agents.askFirst())) return [];   // 用户要每步先问的：不起没人看着、自己动手的 Agent，走脚本
    const own = await chats.ownAgent('catbox').catch(() => ''), tunes = await chats.ownTunes('catbox').catch(() => ({})), here = new Set((await agents.names()).map(a => a.id)), out = [];
    for (const id of new Set([own, ...Object.keys(HANDS)])) if (HANDS[id] && here.has(id) && !(await switcher.usage.authNeeded(id))) out.push({ id, ...(id === own && tunes[id] ? { tune: tunes[id] } : {}) });
    return out;
  };
  const androidUpdate = createAndroidUpdate({ selfDir, home, onChange: () => events.emit('android-update') });
  // 本地源码比现成 APK 新时后台静默打好最新正式包，不阻塞启动、也不在客户端点更新时现打
  if (!testMode && !process.env.CATBOX_STAGING) void androidUpdate.ensureBuilt().catch(e => console.error(`本地刷新安卓安装包出错：${e.message}`));
  const selfUpdateSpec = {
    ...updateOutput,
    changed: async () => {
      if (!await selfUpdate.takeFinish()) return;
      mkdirSync(path.join(home, 'logs'), { recursive: true });
      spawnAway([path.join(selfDir, 'bin', 'self-update.mjs'), 'finish'], { cwd: path.dirname(selfDir), env: serviceEnv({ ...process.env, CATBOX_HOME: home }), log: path.join(home, 'logs', 'self-update.log') });
    },
  };
  if (!testMode && !process.env.CATBOX_STAGING) void (async () => {
    // 上次合代码、收尾做到一半被收掉的（电脑重启、进程被杀）：收拾好接着做完
    if (!await buttonJobs.pending('self-update')) {
      await (await import('./bin/self-update.mjs')).recover(home).catch(e => console.error(e.message));
      if (await selfUpdate.leftover()) await selfUpdateSpec.changed();
    }
    await selfUpdate.reportFailure();
  })().catch(e => console.error(`更新结果没报上：${e.message}`));
  // 主服务重启前还在跑的推送、更新接回来
  if (!testMode && !process.env.CATBOX_STAGING) void buttonJobs.resume(key => key === 'push' ? pushSpec : key === 'self-update' ? selfUpdateSpec : Object.hasOwn(UPDATE_AGENTS, key.replace(/^update-/, '')) ? updateSpec(key.replace(/^update-/, '')) : null).catch(e => console.error(`接回平台任务出错：${e.message}`));
  const dev = createDev({ lang: uiLang, home, dataDir, selfDir, catboxDir: nestDir, tree, uids, chat, agents, events, schedules, tools, talks, buttonJobs: testMode ? null : buttonJobs, ...devOptions });
  // 离线写作补交（core/sync.mjs）。能离线改的文稿由模板声明：template.json 的 offline.docs = [{ path, name, also }]（also：同一份稿子可能放的别处，第一个存在的就是）
  const sync = createSync({
    lang: uiLang,
    dataDir, tree, computer: homeTag(home),
    docsFor: async n => {
      const list = n.template ? (await skills.templateManifest(n.template).catch(() => null))?.config?.offline?.docs : null;
      const ok = p => typeof p === 'string' && p && !path.isAbsolute(p) && !p.split(/[\\/]/).some(x => !x || x.startsWith('.'));
      return (Array.isArray(list) ? list : []).filter(d => ok(d?.path)).map(d => {
        const paths = [d.path, ...(Array.isArray(d.also) ? d.also.filter(ok) : [])];
        return { path: paths.find(p => existsSync(path.join(n.dir, p))) || d.path, paths, name: String(d.name || path.basename(d.path)) };
      });
    },
    create: async x => { const { from, ...node } = x; const id = await tree.add({ ...node, fresh: y => talks.markAdopted(y) }); await talks.born(id, { from }); events.emit('tree'); return id; },
    // 设备最后看到的那条以后，对话里又有人说过话，或 Agent 正等着回答：先问。只是把断网前那句答完了的不算
    // mine：这一句自己（头一个，直接发时其实送到了）和同一页刚发成的几句，不算别人说的
    itemsAfter: async (n, at, mine = []) => { const r = await relay.read(n.id, 50); return !r.items.some(x => x.mid && x.mid === mine[0]) && (r.phase === 'ask' || r.items.some(x => x.k === 'me' && (x.at || 0) > at && !mine.includes(x.mid))); },
    say: async (id, text, mid) => {
      const ens = await chat.ensure(id, false, { bg: true }).catch(() => null);
      if (!ens?.ok || ens.kind !== 'chat') return false;
      return !!(await term('agent/send', { method: 'POST', id, body: { text, mid } }).catch(() => null))?.ok;
    },
    askAgent: async (n, text) => {
      const ens = await chat.ensure(n.id, false, { bg: true }).catch(() => null);
      return !!ens?.ok && ens.kind === 'chat' && !!(await term('agent/send', { method: 'POST', id: n.id, body: { text } }).catch(() => null))?.ok;
    },
    emit: () => events.emit('sync'),
  });
  const updateState = () => ({
    running: buttonJobs.active('agent-update'),
    agents: Object.fromEntries(Object.keys(UPDATE_AGENTS).map(agent => [agent, buttonJobs.state(`update-${agent}`)])),
  });
  async function agentUpdateReady(agent, note) {
    const until = Date.now() + 10 * 60e3;
    for (;;) {
      const response = await term('sessions').catch(() => null);
      if (!response?.ok) throw new Error('对话服务没起来');
      const { sessions = [] } = await response.json();
      const active = await Promise.all(sessions.map(async s => s.kind === 'term' && !s.agent ? { ...s, agent: (await switcher.current(s.id)).agent } : s));
      const related = active.filter(s => s.agent === agent);
      if (!related.length) break;
      // 这次更新自己也登记成了发起对话的后台任务：不算它，否则在 Antigravity 对话里点更新 Antigravity 会自己等自己直到超时
      const busy = await busyOrWaiting({ skip: [`btn:update-${agent}`] });
      const waiting = related.some(s => s.kind === 'term' || s.phase === 'run' || s.phase === 'ask' || busy.has(s.id) || s.queued?.length);
      if (!waiting) break;
      if (Date.now() >= until) throw new Error('等待 Agent 空闲超时');
      note('等待正在工作的会话空下来');
      await wait(3000, undefined, { ref: false });
    }
    return [process.execPath, path.join(here, 'bin', 'agent-update.mjs'), agent];
  }
  const maintenance = createMaintenance({
    tasks: [
      { id: 'agent-versions', name: '检查 Agent 版本', nameEn: 'Check Agent versions', offline: true, interval: VERSION_INTERVAL, delay: 5000, run: agentVersions.check },
      { id: 'self-update', name: '检查猫窝版本', nameEn: 'Check for a new CatBox version', offline: true, interval: UPDATE_INTERVAL, delay: 8000, run: selfUpdate.check },
      { id: 'addons', name: '检查模板和技能有没有新版', nameEn: 'Check templates and skills for updates', offline: true, interval: ADDONS_INTERVAL, delay: 12000, run: addons.check },
      { id: 'waiting-todos', name: '等别人处理的到期了断', nameEn: 'Close waiting to-dos that are due', interval: 3600e3, delay: 30000, run: () => dev.expireWaiting() },
      { id: 'sync-tidy', name: '收拾交完的离线稿原件', nameEn: 'Tidy up submitted offline drafts', interval: 24 * 3600e3, delay: 60000, run: () => sync.tidy() },
      { id: 'artifacts', name: '清理临时附件', nameEn: 'Clean up temporary attachments', interval: 6 * 3600e3, delay: 15000, run: () => cleanTemp(home) },
      { id: 'logs', name: '剪短太大的日志', nameEn: 'Trim large logs', interval: 60000, delay: 25000, run: async () => { const dir = path.join(home, 'logs'); let bad; for (const f of await readdir(dir).catch(() => [])) if (f.endsWith('.log')) try { trimLog(path.join(dir, f)); } catch (e) { bad = e; } if (bad) throw bad; } },   // 一份剪不了不挡后面的
      { id: 'runs', name: '清扫临时进程', nameEn: 'Clean up temporary processes', interval: 60000, delay: 20000, run: runs.sweep },
      { id: 'services', name: '维护按需服务', nameEn: 'Look after on-demand services', interval: 30000, delay: 15000, run: procs.tick },
    ],
    onChange: () => events.emit('maintenance'),
    streak: t => alerts.streak(`maintenance:${t.id}`, `「${t.name}」一直不成`, '平台在后台定时做的这件事停摆了。', { title: `"${t.nameEn}" keeps failing`, what: 'CatBox does this in the background, and it has stalled.' }),
  });
  async function startMaintenance() {
    const { checkedAt } = await agentVersions.read();
    maintenance.start({ 'agent-versions': Math.max(5000, (checkedAt || 0) + VERSION_INTERVAL - Date.now()) }, { 'agent-versions': checkedAt });
  }
  // 开着的对话：这一轮照旧回完，系统说明重起时换新的，下一句话先带上这一句
  const theme = createTheme({ dataDir, root: selfDir, templatesDir: tplDir, events, onLang: lang => { void hotplug?.trigger({ reason: '界面语言换了', tell: lang === 'en'
    ? 'The user just switched the interface language to English: reply in English from this turn on. This overrides earlier instructions about the reply language.'
    : '用户刚把界面语言改成中文：从这一轮起回复一律用中文，盖过之前关于回复语言的说明。' }); } });
  const feedback = createFeedback({ root: path.dirname(selfDir), nodes: () => tree.nodes(), logFile: path.join(home, 'logs', 'main.log') });
  // 平台自己的页面更新的时间，/api/tree 带着：shell 是外壳和系统页（含主服务重启），变了外壳亮刷新钮；
  // chat 是对话页（lib/agent、lib/term 的前端文件），变了外壳等对话页空下来自动换成新的（草稿存在设备上，重载不丢）
  const bootStamp = Date.now();
  // code 是文件本身的指纹（不含主服务重启），给手机的离线缓存认「没变就不重取」：tpl 是各模板自己的脚本和样式，ports 是它们的服务
  // 两秒内用同一份；正在算的时候又来问的等这一次算完，不拿空的充数
  let stampAt = 0, stampJob = null;
  function stamp() {
    if (!stampJob || Date.now() - stampAt >= 2000) { stampAt = Date.now(); const job = stampJob = readStamp(); job.catch(() => { if (stampJob === job) stampJob = null; }); }
    return stampJob;
  }
  async function readStamp() {
    const look = async (dirs, pick) => {
      let top = 0;
      const h = createHash('sha256');
      const walk = async dir => { for (const e of (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))) { if (/^\.|^(node_modules|test|venv|__pycache__)$/.test(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) await walk(p); else if (pick.test(e.name)) { const st = await stat(p).catch(() => null); if (!st) continue; top = Math.max(top, st.mtimeMs); h.update(`${p}\0${st.size}\0${st.mtimeMs}\n`); } } };
      for (const d of dirs) await walk(d);
      return { top: Math.round(top), code: h.digest('base64url').slice(0, 16) };
    };
    const page = /\.(html|js|css|svg|png|webp|json|webmanifest)$/, at = d => path.join(selfDir, d);
    const used = [...new Set((await tree.nodes()).map(n => n.template).filter(Boolean))].sort(), tpls = (await Promise.all(used.map(t => skills.templateManifest(t).catch(() => null)))).filter(Boolean);
    const [shell, chat, tpl] = await Promise.all([look(['web', 'tabs'].map(at), page), look(['lib/agent', 'lib/term'].map(at), page), look(tpls.map(t => t.dir), /\.(js|css)$/)]);
    const ports = tpls.flatMap(t => (Array.isArray(t.config?.services) ? t.config.services : []).map(s => Number(s?.port)).filter(Boolean).map(p => svcMap(p).port));
    return { shell: Math.max(bootStamp, shell.top), chat: chat.top, code: { shell: shell.code, chat: chat.code, tpl: tpl.code, ports } };
  }
  // 各对话的 busy 地址：回 live 或 busy 是 true 的，这个对话在忙
  async function busy() {
    const out = [];
    for (const n of await tree.nodes()) if (n.busy && !await owner.foreign(Number(/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(n.busy)?.[1])) && await busyAtUrl(n.busy, fetchImpl)) out.push(n.name);
    return out;
  }
  // 移动过的对话：旧编号 → 新编号，留 30 天，随左栏清单给各台设备，设备上按编号存的草稿、离线记录照着搬
  const renamedFile = path.join(home, 'renamed-ids.json');
  let renamedBook = null;
  const loadRenamed = async () => (renamedBook ||= await readJson(renamedFile, {}).then(j => (j && typeof j === 'object' && !Array.isArray(j) ? j : {})));
  const saveRenamed = map => marksLine(async () => {
    const book = await loadRenamed(), at = Date.now();
    for (const [old, x] of Object.entries(book)) if (at - x.at > 30 * 86400e3) delete book[old]; else if (map[x.to]) x.to = map[x.to];
    for (const [a, b] of Object.entries(map)) { book[a] = { to: b, at }; delete book[b]; }
    await writeJson(renamedFile, book);
  });
  const renamedNow = async nodes => { const on = new Set(nodes.map(n => n.id)); return Object.fromEntries(Object.entries(await loadRenamed()).filter(([a, x]) => !on.has(a) && on.has(x.to)).map(([a, x]) => [a, x.to])); };
  // 对话换了编号：按编号记着东西的各处一起改。一处没改成不挡别处，写进日志
  async function remapIds(map, dirs) {
    switcher.forget(Object.keys(map));
    const jobs = {
      改名表: () => saveRenamed(map), 临时进程: () => runs.remap(map), 会话: () => talks.remap(map), 用量: () => tokens.remap(map), 定时任务: () => schedules.remap(map), 待办: () => dev.remapTodos(map), 额度: () => limits.remap(map), 服务: () => procs.align(), 归档: () => recycle.remap(map, dirs), 回传: () => relay.remap(map), 留痕: () => notices.remap(map), 占用: () => locks.remap(map),
      置顶: () => marksLine(async () => { const pins = await loadPins(); if (pins.some(x => map[x])) await savePins(pins.map(x => map[x] || x)); }),
      已读: async () => { const book = await loadSeen(); let hit = false; for (const [a, b] of Object.entries(map)) if (book[a]) { book[b] = Math.max(book[a], book[b] || 0); delete book[a]; hit = true; } if (hit) await seenIo.write(seenFile, book); },
    };
    for (const [name, job] of Object.entries(jobs)) await Promise.resolve().then(job).catch(e => logError(e, { method: '移动对话', path: name }));
  }
  // 彻底删掉的无痕对话：本机各处按编号记的一起清（用量只留总数）
  async function wipeIds(ids, pairs = []) {
    const gone = pairs.filter(Boolean), who = ids.map((id, i) => pairs[i] || id);
    uids.bury(gone);
    const jobs = [
      () => marksLine(async () => { const book = await loadRenamed(); for (const [a, x] of Object.entries(book)) if (ids.includes(a) || ids.includes(x.to)) delete book[a]; await writeJson(renamedFile, book); }),
      () => sync.forget({ ids, uids: gone }), () => relay.forget(ids), () => notices.forget(ids), () => alerts.forget([...ids, ...gone]), () => locks.forget(ids),
      () => switcher.forget(ids), () => limits.forget(gone), () => runs.forget(ids, pairs), () => procs.forget(who), () => bgResume.forget(ids),
      () => schedules.forget(ids, gone), () => tokens.forget([...ids, ...gone]), () => dev.forgetDocs(gone), () => talks.forget(ids), () => tree.dropUids(gone),
      async () => { const book = await loadSeen(); for (const id of ids) delete book[id]; await seenIo.write(seenFile, book); },
      async () => { for (const id of [...ids, ...gone]) for (const ext of ['', '.1']) await rm(path.join(home, 'logs', `${safeId(id).slice(0, 80)}.ui.log${ext}`), { force: true }); },
      // 对话服务按对话存的几份：开着由它自己清，没开着直接改文件
      async () => { const r = await term('forget', { method: 'POST', body: { ids, uids: gone } }).catch(() => null); if (!r?.ok) dropChats(run, { ids, uids: gone }); },
      async () => { for (const id of ids) await rm(path.join(home, 'run', 'chat-cache', `${safeId(id)}.json`), { force: true }); },
    ];
    for (const job of jobs) await Promise.resolve().then(job).catch(e => logError(e, { method: '彻底删除' }));
  }
  const answer = async (send, job) => { try { send(200, (await job()) || {}); } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); } return true; };
  const redirect = (res, to, cache = 'no-store') => { res.writeHead(302, { Location: to, 'Cache-Control': cache }); res.end(); return true; };
  // 主服务自己的接口：「方法 地址」→ 处理（ctx 同 lib/server.mjs 的 handlers）；/api/talk/* 是 /api/chat/* 的旧名
  // 左栏的忙闲（谁在干活、在后台忙、刚干完、用哪家）和代码版本不靠外壳轮询：有外壳连着时隔 2 秒算一份指纹，变了才发 tree，外壳收到再来取
  let pulseTimer = null, pulseWas = '', pulseJob = null, pulseTick = 0, pulseStamp = null;
  const pulse = async () => {
    const needStamp = !pulseStamp || pulseTick++ % 5 === 0;
    const [live, bg, s, all] = await Promise.all([phases(), bgBusyNow(), needStamp ? stamp() : pulseStamp, tree.nodes()]);
    pulseStamp = s;
    const sig = JSON.stringify([
      [...live].map(([id, x]) => [id, x.phase || '', x.doneAt || 0, x.agent || '']).sort(),
      [...bg].sort(), all.filter(n => relay.isBusy(n.id)).map(n => n.id),
      all.map(n => [n.id, n.group, !!n.missing]), s.shell, s.chat,
    ]);
    if (pulseWas && sig !== pulseWas) { events.emit('tree'); await schedules.settle().catch(e => console.error(`定时任务没结上：${e.message}`)); }
    pulseWas = sig;
  };
  events.addWatcher(() => {
    pulseWas = ''; pulseTick = 0; pulseStamp = null;
    if (!pulseJob) pulseJob = pulse().catch(() => {}).finally(() => { pulseJob = null; });
    pulseTimer ??= setInterval(() => { if (!pulseJob) pulseJob = pulse().catch(() => {}).finally(() => { pulseJob = null; }); }, 2000);
    pulseTimer.unref?.();
    uiWatch.start();
  }, () => { clearInterval(pulseTimer); pulseTimer = null; pulseStamp = null; uiWatch.stop(); });
  let activeConns = () => [], recentConns = () => [];
  const clientLogs = [];
  const routes = {
    'GET /api/dev/conns': ({ send }) => {
      const now = Date.now();
      send(200, { conns: activeConns().map(c => ({ ...c, ageMs: now - c.at })), recent: recentConns(), clientLogs });
      return true;
    },
    'POST /api/dev/client-log': async ({ body, send, device, remote }) => {
      const j = await body();
      const at = Date.now(), who = device || 'local', plain = (v, max) => String(v || '').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, max);
      if (clientLogs.filter(x => x.device === who && at - x.at < 60e3).length >= 10) { send(200, { ok: true }); return true; }   // 一台设备一分钟最多记十条
      const entry = { at, remote, device: who, kind: plain(j.kind, 60), detail: plain(j.detail, 1200) };
      clientLogs.push(entry);
      if (clientLogs.length > 30) clientLogs.shift();
      console.error(`[客户端] ${entry.device} ${entry.kind}: ${entry.detail}`);
      send(200, { ok: true });
      return true;
    },
    'GET /api/tree': async ({ send }) => {
      const [live, book, allNodes, tok, seen, bg] = await Promise.all([phases(), chats.all(), tree.nodes(), tokens.summary().catch(() => null), loadSeen(), bgBusyNow(), notices.load()]);
      const outNodes = await Promise.all(allNodes.map(async n => {
        const { iconStamp, uiStamps } = await uiWatch.stampsFor(n);
        const tk = tok?.byId?.[n.id] || null;
        const lp = live.get(n.id)?.phase || '';
        const seenAt = Number(seen[n.id] || 0), { phase, doneAt } = notices.over(n.id, { phase: lp === 'run' || lp === 'ask' ? lp : (relay.isBusy(n.id) ? 'run' : lp), doneAt: live.get(n.id)?.doneAt || 0, seenAt, hidden: n.hidden });
        const tabs = n.tabs.map(({ emptyFile: _e, ...u }) => u);
        return {
          id: n.id, ...(n.uid ? { uid: n.uid } : {}), name: n.name, parent: n.parent, depth: n.depth, group: n.group,
          location: !!n.location,
          ...(n.hidden ? { hidden: true } : {}),
          ...(n.tplRequires?.length ? { tplRequires: n.tplRequires } : {}),
          ...(n.tplLimit ? { tplLimit: n.tplLimit } : {}),
          icon: n.icon || '', ...(n.iconMotion ? { iconMotion: n.iconMotion } : {}), iconStamp,
          dir: n.dir, missing: n.missing, ...tree.dirFate(n, allNodes),
          template: n.template || '',
          ...(n.welcomeKey ? { welcomeKey: n.welcomeKey } : {}),
          childrenIn: n.childrenIn || '', suggests: n.suggests || [],
          ...(n.chat ? { chat: true } : {}),
          tabs,
          uiStamps, app: n.app, services: n.services.length, phase,
          ...(bg.has(n.id) ? { bg: true } : {}),
          doneAt, seenAt,
          agent: live.get(n.id)?.agent || book[n.id]?.agent || '',
          talked: !!(book[n.id]?.natives && Object.keys(book[n.id].natives).length),
          tokens: tk ? { own: tk.own, tree: tk.tree } : null,
        };
      }));
      const pins = await loadPins();
      for (const n of outNodes) if (pins.includes(n.id)) n.pinned = true;
      send(200, { renamed: await renamedNow(allNodes), nodes: pinOrder(outNodes, pins), tokensTotal: tok?.grandTotal || null, home: homedir(), chats: topChats, ...(s => ({ stamp: s.shell, chatStamp: s.chat, code: s.code }))(await stamp()), staging: !!process.env.CATBOX_STAGING, computer: computerName() });
      return true;
    },
    // 对话的图标（模板的，或对话自己在 chat.json 写的）：模板页面要显示这段对话的图标就引用这个地址，图标换了各处跟着换
    'GET /api/chat/icon': async ({ res, url }) => {
      const id = url.searchParams.get('id') || '';
      const n = id && id !== 'catbox' ? await tree.find(id).catch(() => null) : null;
      const raw = id === 'catbox' ? '/logo-small.png' : n?.icon || '/cat-default-small.png';
      const safe = /^\/(?![/\\])/.test(raw) && !/[\x00-\x1f]/.test(raw) ? raw : '/cat-default-small.png';
      return redirect(res, safe, 'no-cache');
    },
    'GET /settings': ({ res }) => redirect(res, '/raw/catbox/tabs/settings/index.html'),
    // 反馈问题：拼好预填 issue 的内容、抹掉个人信息；不往外发，提交由用户在 GitHub 上点
    'POST /api/feedback/draft': ({ send, body }) => answer(send, async () => {
      const j = await body() || {}, chatId = String(j.chat || '');
      const theme = await readJson(path.join(dataDir, THEME), null);
      const lang = j.lang === 'en' || j.lang === 'zh' ? j.lang : theme?.lang === 'en' ? 'en' : 'zh';
      const agent = chatId ? await chats.ownAgent(chatId) : '';
      const text = k => String(j[k] || '').slice(0, 20000);
      return feedback.draft({ title: text('title'), problem: text('problem'), fixed: text('fixed'), log: text('log'), agent, lang, recent: !chatId });
    }),
    // 设置里的重启（手机、浏览器里用）：「重启服务」是这台电脑上这一套服务全部停掉再起来，跟 start.mjs restart 一样；「重启猫窝」通知电脑上的桌面外壳退出再打开。
    // 起一个跟服务脱开的进程去做（它会把本服务也收掉），先回话再动手
    // what: 'app' 让电脑上开着的桌面外壳退出再打开（没开着就退回只重启服务）；'services' 只重启服务
    'POST /api/system/restart': async ({ send, body }) => {
      const what = String((await body().catch(() => ({})))?.what || 'services');
      if (what === 'app' && events.emitApp('relaunch') > 0) { send(202, { ok: true, how: 'app' }); return true; }
      send(202, { ok: true, how: 'services' });
      setTimeout(() => {
        try {
          if (restartServices) return void restartServices();
          if (inTest()) return;   // 测试里没给替身时不真去重启
          mkdirSync(path.join(home, 'logs'), { recursive: true });
          spawnAway([path.join(here, 'bin', 'start.mjs'), 'restart'], { cwd: path.dirname(here), log: path.join(home, 'logs', 'restart.log') });
        } catch (e) { console.error(`重启服务没起来：${e.message}`); }
      }, 300);
      return true;
    },
    // 桌面外壳上报崩溃/非正常退出事件：记录滑动窗口并经 alerts 告诉用户（默认只记进「待办」页，不叫 Agent）
    'POST /api/system/crash': ({ send, body }) => answer(send, async () => {
      const j = await body().catch(() => ({}));
      return crashGuard.report({
        kind: String(j.kind || 'app'),
        label: String(j.label || 'CatBox 外壳'),
        to: String(j.to || 'catbox'),
        toName: String(j.toName || ''),
        detail: String(j.detail || ''),
        code: j.code ?? null,
        signal: String(j.signal || ''),
        logTail: String(j.logTail || ''),
        logFile: String(j.logFile || ''),
        restarted: !!j.restarted,
      });
    }),
    'POST /api/tree/pin': ({ send, body }) => answer(send, async () => { const j = await body(); const id = String(j.id || ''); if (!id || id === 'catbox' || !(await tree.find(id))) throw new Error('没有这个对话'); const ids = await setPin(id, !!j.on); events.emit('tree'); return { ids }; }),
    'POST /api/chat/seen': ({ send, body }) => answer(send, async () => { const j = await body(); const seenAt = await markSeen(String(j.id || ''), Number(j.at || 0)); phoneNotify.stale(); events.emit('tree'); return { seenAt }; }),
    // 心跳：外壳判断连没连上电脑只看它（绕过离线缓存），什么都不做、不发事件；tag 给 start.mjs 认是不是自己这一套
    'GET /api/maintenance': ({ send }) => { send(200, maintenance.view()); return true; },
    'GET /api/agents/update': async ({ send }) => { send(200, { ...updateState(), versions: await agentVersions.read() }); return true; },
    'POST /api/agents/update': async ({ send, body }) => {
      if (process.env.CATBOX_STAGING || testMode) { send(403, { error: '试用版不更新 Agent' }); return true; }
      const j = await body().catch(() => ({})), agent = String(j.agent || '');
      if (!Object.hasOwn(UPDATE_AGENTS, agent) || !(await agents.names()).some(a => a.id === agent && a.builtin)) {
        send(400, { error: '这个 Agent 没有可用的更新入口' }); return true;
      }
      const title = `更新 ${UPDATE_AGENTS[agent]}`, titleEn = `Update ${UPDATE_AGENTS[agent]}`;
      const r = await buttonJobs.start(`update-${agent}`, {
        chatId: String(j.id || 'catbox'), title, titleEn, cwd: selfDir, group: 'agent-update',
        prepare: note => agentUpdateReady(agent, note),
        ...updateSpec(agent),
      });
      send(r.status || 202, r);
      return true;
    },
    // 猫窝自己的版本：GET 只读缓存；POST 换到公开仓库的最新版；finished 是收尾脚本做完了叫一声
    'GET /api/update': async ({ send }) => { const job = buttonJobs.state('self-update'), v = await selfUpdate.view(), hand = v.available ? (await upgradeHands())[0]?.id : ''; send(200, { ...v, hand: HANDS[hand]?.name || '', running: job.running || !!v.upgrade?.active, error: job.running ? '' : v.error || (job.ok === false ? job.error : '') }); return true; },
    'GET /api/update/plan': ({ send }) => answer(send, async () => ({ text: await planText(home) })),
    'POST /api/update': async ({ send, body }) => {
      if (process.env.CATBOX_STAGING || testMode) { send(403, { error: '试用版不更新猫窝' }); return true; }
      const v = await selfUpdate.view();
      if (v.source) { send(400, { error: '开发版不从公开仓库更新' }); return true; }
      if (updating || v.restarting || v.upgrade?.active || buttonJobs.state('self-update').running) { send(409, { error: '已有同类任务在运行' }); return true; }
      updating = true;   // 两台设备差不多同时点：查登录要几秒，这段时间里后点的让开
      try {
      const j = await body().catch(() => ({}));
      // 换代码由 Agent 来做；只差收尾的（代码已经是新的）、没有能用的 Agent 的，走脚本
      const hands = v.available || (v.upgrade?.stopped && ['look', 'agent'].includes(v.upgrade.phase)) ? await upgradeHands() : [];
      if (hands.length) {
        const goOn = !!v.upgrade?.stopped && ['look', 'agent'].includes(v.upgrade.phase);
        await setUpgrade(home, { phase: 'look', since: goOn ? 0 : Date.now(), was: v.upgrade?.phase || '', hands, hand: hands[0], lang: await uiLang(), pid: 0, pidAt: 0 });
        mkdirSync(path.join(home, 'logs'), { recursive: true });
        spawnAway([path.join(selfDir, 'bin', 'upgrade.mjs'), 'run'], { cwd: path.dirname(selfDir), env: serviceEnv({ ...process.env, CATBOX_HOME: home }), log: path.join(home, 'logs', 'upgrade.log') });
        send(202, { ok: true, running: true });
        return true;
      }
      const r = await buttonJobs.start('self-update', { chatId: String(j.id || 'catbox'), title: '更新猫窝', titleEn: 'Update CatBox', cwd: path.dirname(selfDir), command: [process.execPath, path.join(selfDir, 'bin', 'self-update.mjs'), 'apply'], ...selfUpdateSpec });
      send(r.status || 202, r);
      return true;
      } finally { updating = false; }
    },
    'POST /api/update/finished': ({ send }) => answer(send, async () => { events.emit('self-update'); if (!testMode) await selfUpdate.reportFailure(); return {}; }),
    // 别人做的模板和技能（core/addons.mjs）：装、更新、移除都是开始了就回，做完发 addons 事件，结果在 GET 的 last 里
    'GET /api/start': ({ send }) => answer(send, () => startSteps.view()),
    'POST /api/start': ({ send, body }) => answer(send, async () => ((await body())?.off ? startSteps.off() : startSteps.view())),
    'GET /api/addons': async ({ send }) => { send(200, await addons.view()); return true; },
    'POST /api/addons/install': ({ send, body }) => answer(send, async () => { const { target } = await addons.install((await body()).url); return { ok: true, target }; }),
    'POST /api/addons/update': ({ send, body }) => answer(send, async () => { const { target } = await addons.update(String((await body()).key || '')); return { ok: true, target }; }),
    'POST /api/addons/remove': ({ send, body }) => answer(send, async () => { const { target } = await addons.remove(String((await body()).key || '')); return { ok: true, target }; }),
    // 安卓 App 原地更新：GET 只读返回本地已打好的正式包状态；GET /apk 经配对认证流式下发
    'GET /api/android/update': async ({ send }) => { send(200, await androidUpdate.status()); return true; },
    'GET /api/android/apk': async ({ req, res, send }) => { await androidUpdate.streamApk(req, res, send); return true; },
    'HEAD /api/android/apk': async ({ req, res, send }) => { await androidUpdate.streamApk(req, res, send); return true; },
    'GET /api/ping': ({ send }) => { send(200, { ok: true, tag: homeTag(home), boot: BOOT }); return true; },
    'GET /api/busy': async ({ send }) => { send(200, { busy: await busy() }); return true; },
    'POST /api/tree/add': ({ send, body }) => answer(send, async () => { const j = await body(); const id = await tree.add({ parent: String(j.parent || ''), name: String(j.name || ''), dir: String(j.dir || ''), group: String(j.group || ''), id: String(j.id || ''), template: String(j.template || j.skill || ''), plain: !!j.plain, hidden: !!j.hidden, fresh: x => talks.markAdopted(x) }); await talks.born(id, { from: String(j.from || '') }); events.emit('tree'); return { id }; }),
    'POST /api/tree/rename': ({ send, body }) => answer(send, async () => { const j = await body(); const done = await tree.rename(String(j.id || ''), String(j.name || '')); events.emit('tree'); return done; }),
    'POST /api/tree/location': ({ send, body }) => answer(send, async () => { const j = await body(); const done = await tree.setLocation(String(j.id || ''), !!j.on); events.emit('tree'); return done; }),
    'POST /api/tree/move': ({ send, body }) => answer(send, async () => {
      const j = await body();
      const id = String(j.id || ''), parent = String(j.parent || ''), beforeId = String(j.beforeId || '');
      const allBefore = await tree.nodes();
      const cur = allBefore.find(x => x.id === id);
      const cross = !!(cur && cur.parent !== parent);
      const under = cross ? allBefore.filter(x => x.id === id || x.id.startsWith(`${id}.`)) : [];
      const ids = under.map(x => x.id);
      let back = async () => {};
      const done = await tree.move({
        id,
        parent,
        beforeId,
        beforeMove: async () => {
          // 移动要收掉对话再开：在干活、后台还在等、跨对话任务没回传、定时任务正跑着的，等做完再移
          const busy = await busyOrWaiting();
          const on = under.find(u => busy.has(u.id) || relay.isOpen(u.id));
          if (on || await schedules.running(ids)) throw new Error(`「${(on || cur).name}」正在干活，等做完再移动`);
          for (const u of under) await term('close', { method: 'POST', id: u.id, body: { clearCache: true } }).catch(() => null);
          back = await procs.unpin([cur.dir]);
        },
      }).catch(async e => { await back(); throw e; });
      if (done.moved && done.idMap && Object.keys(done.idMap).length) {
        await remapIds(done.idMap, done.dirs);
      }
      await back();
      events.emit('tree');
      return done;
    }),
    'POST /api/tree/remove': ({ send, body }) => answer(send, async () => { const id = String((await body()).id || ''), under = (await tree.nodes()).filter(n => n.id === id || n.id.startsWith(`${id}.`)); await recycle.check(id); for (const n of under) await term('close', { method: 'POST', id: n.id, body: { clearCache: true, archive: true } }).catch(() => null); await procs.release(under.map(n => n.id)); const back = await procs.unpin(under.map(n => n.dir)); try { const done = await recycle.put(id); events.emit('tree'); return done; } finally { await back(); } }),
    'GET /api/chat/resolve': async ({ url, send }) => {
      const id = url.searchParams.get('id') || '';
      try { const where = await chats.resolve(id); send(where ? 200 : 404, where || { error: '没有这个对话' }); }
      // 电脑上一个 Agent 都没装：不是故障，对话页照这个教人装
      catch (e) { if (e?.code === 'NO_AGENT') { send(503, { noAgent: true, win: IS_WIN, error: e.message }); return true; } console.error(`打开对话 ${id} 出错：${e?.stack || e}`); send(500, { error: `打开对话时出错：${String(e?.message || e).slice(0, 160)}` }); }
      return true;
    },
    // 猫窝自己出了毛病、在猫窝里又叫不动 Agent 时，给用户一段能发给命令行 Agent 的话
    'GET /api/rescue': async ({ url, send }) => {
      const root = filesRoot || path.dirname(selfDir), q = k => url.searchParams.get(k) || '';
      send(200, { text: rescueText({ problem: q('problem'), detail: q('detail'), root, home, version: await platformVersion(path.dirname(selfDir)).catch(() => '') }, q('lang') === 'en' ? 'en' : 'zh') });
      return true;
    },
    // 对话服务按 uid 存记录，拿编号来问（没有这段对话回空）
    'GET /api/chat/uid': async ({ url, send }) => { send(200, { uid: await tree.uidFor(url.searchParams.get('id') || '') }); return true; },
    'GET /api/chat/location': async ({ url, send }) => { send(200, await chats.locationState(url.searchParams.get('id') || '')); return true; },
    'POST /api/chat/native': ({ send, body, remote }) => { return answer(send, async () => { const j = await body(), id = String(j.id || ''), agent = String(j.agent || ''), native = String(j.native || ''), cwd = String(j.cwd || ''); if (j.handoffDone) { if (native) await chats.setNative(id, agent, native, cwd); await chats.doneHandoff(id); return {}; } if (!(await chats.setNative(id, agent, native, cwd))) throw new Error('没有这个对话'); return {}; }); },
    // 对话服务重启前正在干活的那几段（chat-server.mjs 起来后报过来）：挨个在后台打开，打开时对话服务自动接着做
    'POST /api/chat/resume': async ({ send, body, remote }) => { const raw = (await body())?.ids; const ids = [...new Set(Array.isArray(raw) ? raw : [])].map(String); send(200, { ok: true }); void (async () => { for (const k of ids) { const nodes = await tree.nodes(), n = nodes.find(x => x.uid === k) || nodes.find(x => x.id === k); if (n) await chat.ensure(n.id, false, { bg: true }).catch(() => null); } events.emit('tree'); })(); return true; },
    'POST /api/chat/reset': ({ send, body }) => answer(send, async () => { const id = String((await body()).id || ''); if (!(await tree.find(id))) throw new Error('没有这个对话'); await term('close', { method: 'POST', id, body: { clearCache: true } }).catch(() => null); await chats.reset(id); }),
  };
  // 改了左栏能看到的东西（页面戳、归档）的模块：成功后让左栏重画
  const treeAfter = (send, when) => (code, data) => { send(code, data); if (code === 200 && when()) events.emit('tree'); };
  // 各模块自己认地址（handle(ctx) 接了回真），按顺序问
  const modules = [
    events, relay, hotplug,
    { handle: ctx => uiWatch.handle({ ...ctx, send: treeAfter(ctx.send, () => true) }) },
    switcher, limits, sync,
    { handle: ctx => recycle.handle({ ...ctx, send: treeAfter(ctx.send, () => ctx.req.method === 'POST') }) },
    agents, procs, runs, locks, inventory, tools, dev, connections, contextDocs, tokens, skills, compat, cluster, waiting, phoneNotify, schedules, printer, location, theme, files.outPages,
  ];
  async function app(ctx) {
    const route = routes[`${ctx.req.method} ${ctx.url.pathname.replace(/^\/api\/talk(\/|$)/, '/api/chat$1')}`];
    if (route) return route(ctx);
    for (const m of modules) if (await m.handle(ctx)) return true;
    return false;
  }
  const allowedPorts = async () => {
    const ports = new Set();
    for (const n of await tree.nodes()) {
      for (const s of n.services || []) if (s.port) ports.add(Number(s.port));
      for (const u of n.tabs || []) {
        const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(u.url || '');
        if (m) ports.add(Number(m[1]));
      }
    }
    return ports;
  };
  const { server, site, activeConns: connsOf, recentConns: recentOf } = createPlatform({
    devices, term: createTermProxy({ termInfo, settled: switched }), svc: createSvcProxy({ allowedPorts, ownPorts, onUse: port => procs.touch(port), wake: (port, wait) => procs.wake({ port, wait }), foreign: async port => (await tree.nodes()).some(n => n.services.some(s => s.port === port)) && owner.foreign(port) }), handlers: [app], files: [ctx => files.handle(ctx)], outPages: files.outPages, root: here, tls, sitePort,
    pages: { '/': 'web/shell.html', '/shell.js': 'web/shell.js', '/android-bridge.js': 'web/android-bridge.js', '/outbox.js': 'web/outbox.js', '/sw.js': 'web/sw.js', '/shell.css': 'web/shell.css', '/cat-default.svg': 'web/cat-default.svg', '/cat-default-small.png': 'web/cat-default-small.png', '/loading.svg': 'web/loading.svg', '/loading.css': 'web/loading.css', '/logo-box.png': 'web/logo-box.png', '/logo-head.png': 'web/logo-head.png', '/unsupported.html': 'web/unsupported.html' },
    // 没配对也能拿的：配对页的脚本、图标、主屏幕 App 的 manifest（iPhone「添加到主屏幕」要用）
    hosts,
    pairPage: 'web/pair.html',
    open: { '/pair.js': 'web/pair.js', '/wipe.js': 'web/wipe.js', '/outbox.js': 'web/outbox.js', '/android-bridge.js': 'web/android-bridge.js', '/sw.js': 'web/sw.js', '/logo.svg': 'web/logo.svg', '/logo-small.png': 'web/logo-small.png', '/manifest.webmanifest': 'web/manifest.webmanifest', '/icons/apple-touch-icon.png': 'web/icons/apple-touch-icon.png', '/icons/icon-192.png': 'web/icons/icon-192.png', '/icons/icon-512.png': 'web/icons/icon-512.png', '/icons/icon-maskable-512.png': 'web/icons/icon-maskable-512.png' },
    onError: (error, context) => { void logError(error, context); },
    pageHeaders: () => ({ 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'self' http://127.0.0.1:* http://localhost:* https:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }),
  });
  activeConns = connsOf;
  recentConns = recentOf;
  // 服务关了把用量库、定时器与文件监听器立刻同步关上（不等 keep-alive 连接全断后才触发 close 事件，防止 Windows 上 unlink catbox.sqlite3 报 EBUSY）
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(pulseTimer);
    tokens.close?.(); contextDocs.close?.(); inventory.close?.(); locks.close();
    maintenance.stop(); recycle.stop?.(); limits.stop?.(); hotplug.stop?.(); uiWatch.close?.(); relay.stopAll?.(); connections.stop?.();
  };
  const origClose = server.close.bind(server);
  server.close = (...a) => { cleanup(); return origClose(...a); };
  server.once('close', cleanup);
  return { server, site, events, limits, activity, notices, androidUpdate, tree, chats, talks, tokens, agents, files, procs, runs, alerts, schedules, relay, bgResume, tierWatchdogs, hotplug, uiWatch, devices, switcher, skills, connections, contextDocs, location, startMaintenance, sync, noteDone: phoneList, settlePrivate };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // 从图形程序、计划任务里起来时 PATH 不全：补上常见位置（Homebrew、npm 全局、Git 自带的工具……）
  { const { pathKey, withPath } = await import('./lib/os.mjs'); process.env[pathKey()] = withPath(process.env)[pathKey()]; }
  (await import('./lib/stamp.mjs')).stampConsole();
  const home = homeDir(), port = Number(process.env.CATBOX_PORT || 4500), sitePort = Number(process.env.CATBOX_SITE_PORT || 4502);
  const tls = await selfTls(path.join(home, 'tls')).catch(e => { console.error(`外面的口开不了：${e.message}`); return null; });
  // 用 Tailscale 名字（*.ts.net）连进来的给正规证书（iPhone 直接信任），别的照旧自签；每 12 小时看一次要不要续
  let tsHost = '', tsCtx = null;
  const tsTls = createTailscaleTls({ dir: path.join(home, 'tls') });
  // Tailscale 晚开时没证书：每 5 分钟补领一次；有了以后 12 小时查一次续期
  const tsRefresh = async () => { const r = await tsTls.get().catch(e => { console.error(`Tailscale 证书：${e.message}`); return null; }); if (r) { tsCtx = createSecureContext({ key: r.key, cert: r.cert }); tsHost = r.host; } };
  if (tls && !process.env.CATBOX_STAGING) { await tsRefresh(); setInterval(() => void tsRefresh(), 12 * 3600e3).unref(); setInterval(() => { if (!tsCtx) void tsRefresh(); }, 5 * 60e3).unref(); tls.SNICallback = (name, cb) => cb(null, tsCtx && name === tsHost ? tsCtx : undefined); }
  if (process.env.CATBOX_BUNDLED === '1') {
    const { linkBuiltins } = await import('./lib/builtins.mjs');
    for (const [kind, to] of [['templates', process.env.CATBOX_TEMPLATES], ['skills', process.env.CATBOX_SKILLS]]) if (to) await linkBuiltins(path.join(path.dirname(here), kind), to, kind).catch(e => console.error(`自带的${kind === 'skills' ? '技能' : '模板'}没链好：${e.message}`));
  }
  const dataDir = personalDir();
  // 查模型、查额度这类会在主服务里起 Agent：上次没收掉的先清，这次起的记一笔；被叫停时走正常退出，连它们一起收
  { const { reapStale, usePidBook } = await import('./lib/agent/proc.mjs'), pids = path.join(home, 'run', 'agent-pids-main.json');
    await mkdir(path.dirname(pids), { recursive: true });
    const taken = () => new Promise(r => { const s = net.connect({ host: '127.0.0.1', port }); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
    // 端口上已经有一份主服务：数据和那本账都是它的，不搬、不收，等它退；一直不退就不起了
    let busy = await taken();
    for (let i = 0; busy && i < 20; i++) { await new Promise(r => setTimeout(r, 250)); busy = await taken(); }
    if (busy) { console.error(`端口 ${port} 被占着，主服务没起`); process.exit(1); }
    const n = reapStale(pids); if (n) console.log(`收掉上次留下的 Agent 进程 ${n} 个`); usePidBook(pids);
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => process.exit(0)); }
  Object.assign(process.env, isolationEnv(process.env));
  if (process.env.CATBOX_STAGING) assertIsolated({ prod: prodDirs(here), home, dataDir, chatsDir: defaultChats() });
  if (process.env.CATBOX_STAGING) quitWhenGone(home);
  for (const m of await (await import('./core/personal.mjs')).movePersonal(home, dataDir).catch(e => { console.error(`搬个人数据出错：${e.message}`); return []; })) console.log(`个人数据搬进 ${dataDir}：${m}`);
  // 老版本的对话长期上下文搬到现在的位置：得在对话开起来以前
  const moved = await moveOnce({ home, dataDir, chatsDir: defaultChats() }).catch(e => { console.error(`搬对话的长期上下文出错：${e.message}`); return []; });
  for (const m of moved) console.log(`对话的长期上下文${m.how}：${m.to}${m.error ? `（${m.error}）` : ''}`);
  // 三家 Agent 在用户目录里的东西（全局技能目录、会话记录）只归这台电脑上装的那一套：试用版、另起的实例（数据目录不是默认的）不碰
  const ownsAgents = !process.env.CATBOX_STAGING && !process.env.CATBOX_ISOLATED && (process.env.CATBOX_BUNDLED === '1' || path.resolve(homeDir()) === path.resolve(defaultHome()));
  let gate = null;
  const box = createCatbox({ home, dataDir, tls, sitePort, hosts: () => (tsHost ? [tsHost] : []), onDevices: () => void gate?.sync(), ownsAgents });
  { const bad = moved.filter(m => m.error); if (bad.length) void box.alerts.report({ key: 'agents-move', title: '有对话的长期上下文没搬过来', text: `老版本的长期上下文写在 .catbox/context.md，新版改用对话自己的 AGENTS.md。这几份没搬成，下次起来会再试：\n${bad.map(m => `${m.from}（${m.error}）`).join('\n')}`, ask: '查这几个文件为什么读不了、写不了，处理好后跑 node platform/bin/chat-agents-migrate.mjs --write。',
    en: { title: 'The long-term context of some chats was not moved', text: `Older versions kept the long-term context in .catbox/context.md; now it is in the AGENTS.md of each chat. These could not be moved and will be tried again at the next start:\n${bad.map(m => `${m.from} (${m.error})`).join('\n')}`, ask: 'Find out why these files cannot be read or written, fix it, then run node platform/bin/chat-agents-migrate.mjs --write.' } }).catch(() => {}); }
  await box.settlePrivate().catch(e => console.error(`搬无痕对话的条目出错：${e.message}`));
  await new Promise((resolve, reject) => { box.server.once('error', reject); box.server.listen(port, '127.0.0.1', resolve); });
  // 外面的口：没配过设备、没开网页版、也没有在等的配对码时不监听（lib/site-gate.mjs）
  if (box.site && (!process.env.CATBOX_STAGING || process.env.CATBOX_SITE === '1')) {
    gate = (await import('./lib/site-gate.mjs')).createSiteGate({ server: box.site, port: sitePort, need: () => box.devices.needSite(), watch: box.alerts.streak('site', '手机连不进来', `给手机和别的电脑用的端口 ${sitePort} 开不了。`, { title: 'Phones cannot connect', what: `Port ${sitePort}, used by phones and other computers, could not be opened.` }) });
    await gate.sync(); setInterval(() => void gate.sync(), 60e3).unref();
  }
  if (!process.env.CATBOX_STAGING) await box.startMaintenance();
  else if (process.env.CATBOX_PROCS === '1') {
    const keep = () => box.procs.tick().catch(e => console.error(`看服务出错：${e.message}`));
    setTimeout(keep, 15000); setInterval(keep, 30000);
  }
  // 没有外壳、手机连着时也隔一分钟记一次「干完了还没看」：对话进程闲久了会被收掉、对话服务会重启，只靠有人来问会漏
  setInterval(() => void box.noteDone().catch(e => console.error(`记对话状态出错：${e.message}`)), 60e3).unref();
  // 定时任务：每 20 秒看一眼到点的；试用版不跑（正式版跑着，两边一起跑就重了），页面上的「立即运行」照样能用
  if (!process.env.CATBOX_STAGING) { const bgWatch = box.alerts.streak('bg-resume', '后台的活接不上', '重启后没法叫对话接着做后台的活。', { title: 'Background work cannot resume', what: 'After the restart, chats could not be told to continue their background work.' }); const look = () => { void box.bgResume.tick().then(bgWatch.ok, e => { console.error(`后台的活接着做出错：${e.message}`); bgWatch.fail(e); }); for (const wd of box.tierWatchdogs) void wd.tick().catch(e => console.error(`审核、模拟测试看门狗出错：${e.message}`)); }; setTimeout(look, 20000); setInterval(look, 30000); }
  if (!process.env.CATBOX_STAGING) { const schedWatch = box.alerts.streak('schedules', '定时任务停摆了', '平台看不了哪些定时任务到点，都没按时跑。', { title: 'Scheduled tasks have stopped', what: 'CatBox cannot check which scheduled tasks are due, so none of them ran on time.' }); const tick = () => box.schedules.tick().then(schedWatch.ok, e => { console.error(`定时任务出错：${e.message}`); schedWatch.fail(e); }); setTimeout(tick, 5000); setInterval(tick, 20000); }
  // 没记着 Agent 的对话定下来（老数据按以前的全局值补一次）
  void box.chats.settle().catch(e => console.error(`给对话补 Agent 出错：${e.message}`));
  // 只重启主服务时：等着换的 Agent、等着回传的跨对话任务接着等
  if (!process.env.CATBOX_STAGING) { void box.switcher.resume().catch(e => console.error(`接着换 Agent 出错：${e.message}`)); void box.relay.resume().catch(e => console.error(`接着等回传出错：${e.message}`)); }
  // MCP / 技能热插拔监控：每 5 秒检查三家 MCP 配置与技能目录变化，自动无感重载活跃对话
  if (!process.env.CATBOX_STAGING) box.hotplug.start();
  // 共享技能（skills/ 下的）链进三家 Agent 的技能目录：开机链一遍，之后技能目录变了热插拔那边再链
  if (ownsAgents) setTimeout(() => void box.skills.sync({ quiet: true }).catch(e => console.error(`链共享技能出错：${e.message}`)), 3000);
  // 主服务在跑时插着电不睡（屏幕照常关）：睡着了手机从外面连不进来、定时任务也不跑
  if (!process.env.CATBOX_STAGING) (await import('./lib/os.mjs')).keepAwake();
  else quitWhenIdle(box.server, { busy: async () => { const r = await fetch(`http://127.0.0.1:${port}/api/busy`); return !r.ok || (await r.json()).busy.length > 0; }, idleMs: (Number(process.env.CATBOX_STAGING_IDLE_MIN) || 60) * 60e3 });
  console.log(`CatBox：http://127.0.0.1:${port}/`);
}
