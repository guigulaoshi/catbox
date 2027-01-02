#!/usr/bin/env node
// setup.mjs 的正文。装猫窝：给 Agent 跑的一条命令（macOS / Windows / Linux）。查依赖 → 缺的说清怎么装 → 都齐了就起服务，再打好桌面外壳（CatBox 应用）并打开它。
// 用法：node platform/bin/setup.mjs           查完、齐了就起服务、打外壳并打开
//       node platform/bin/setup.mjs --check   只查不起
//       --no-app                              不打外壳，只起服务给网址（用 CATBOX_PORT 换了端口的试装也不打）
//       node platform/bin/setup.mjs --json    结果给 JSON（Agent 自己读）
//       --lang zh|en                          界面和 Agent 回话用的语言，写进设置（照用户跟 Agent 说话用的语言传）
// 只查和打印，不替用户装任何东西：要不要装、用哪条命令，由 Agent 看了输出去跑；要密码或要在浏览器里登录的，交给用户自己来。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_MAC, IS_WIN, findCommand, gitBash, openApp, withPath } from '../lib/os.mjs';
import { ACP_AGENTS } from '../lib/agent/acp-agents.mjs';
import { homeDir, homeProblem } from '../lib/home.mjs';
import { personalDir } from '../lib/places.mjs';
import { settingFile, THEME } from '../core/personal.mjs';
import { onlyArgs } from '../lib/args.mjs';
import { cliSay } from '../core/cli-lang.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
if (args.has('--help') || args.has('-h')) {
  console.log('用法：node platform/bin/setup.mjs [--check] [--no-app] [--json] [--lang zh|en]');
  process.exit(0);
}
onlyArgs('node platform/bin/setup.mjs [--check] [--no-app] [--json] [--lang zh|en]', { flags: ['--check', '--no-app', '--json'], values: ['--lang'] });   // 写错的停下：--check 写错就真起服务、打外壳了
// 语言：浏览器报的语言靠不住（手机设成英文、Agent App 的预览栏一律报英文），用户跟 Agent 说话用的语言最准，装的时候就定下来
const argv = process.argv.slice(2), at = argv.indexOf('--lang'), eq = argv.find(a => a.startsWith('--lang='));
const lang = at >= 0 ? argv[at + 1] : eq ? eq.slice(7) : '';
if ((at >= 0 || eq != null) && !['zh', 'en'].includes(lang)) { console.error('--lang 只认 zh（中文）或 en（英文）'); process.exit(2); }
const home = homeDir(plat), T = cliSay({ home, data: personalDir(), lang }), unwritable = homeProblem(home, T) || (lang ? homeProblem(personalDir(), T) : '');
if (lang && !unwritable) {
  // 设置放个人数据目录；还没搬过去的老设置在运行目录里，读它的、写到新地方（选过的皮肤不丢）
  const data = personalDir(), file = path.join(data, THEME);
  let t = {}; try { t = JSON.parse(readFileSync(settingFile(home, data, THEME), 'utf8')) || {}; } catch { /* 还没有 */ }
  writeFileSync(file, JSON.stringify({ ...t, lang }));
  if (path.resolve(data) !== path.resolve(home)) rmSync(path.join(home, THEME), { force: true });
}
// 总仓库带了推送前的钩子（.githooks/pre-push 跑推送档测试）就接上
{
  const root = path.dirname(plat);
  if (existsSync(path.join(root, '.githooks', 'pre-push')) && existsSync(path.join(root, '.git'))) {
    try { execFileSync('git', ['-C', root, 'config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' }); } catch { /* 没装 git 的下面会说 */ }
  }
}
const env = withPath(process.env);
const has = bin => findCommand(bin, env);
const version = (bin, a = ['--version']) => { try { return execFileSync(has(bin) || bin, a, { encoding: 'utf8', env, timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], shell: IS_WIN && /\.(cmd|bat)$/i.test(has(bin)) }).trim().split('\n')[0]; } catch { return ''; } };

const NODE_MIN = [22, 16];
const [maj, min] = process.versions.node.split('.').map(Number);
const nodeOk = maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]);
const brew = IS_MAC ? (has('brew') || '') : '';
const winget = IS_WIN ? (has('winget') || '') : '';
const how = {
  node: IS_WIN ? 'winget install OpenJS.NodeJS.LTS' : brew ? 'brew install node' : T('到 https://nodejs.org 下载 LTS 安装包', 'download the LTS installer from https://nodejs.org'),
  git: IS_WIN ? 'winget install Git.Git' : IS_MAC ? T('xcode-select --install（会弹系统窗口，让用户点安装）', 'xcode-select --install (opens a system dialog; ask the user to click Install)') : T('sudo apt install git（要密码，让用户自己跑）', 'sudo apt install git (needs a password; ask the user to run it)'),
  claude: IS_WIN ? 'powershell -c "irm https://claude.ai/install.ps1 | iex"' : 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
};

const items = [];
const add = (id, ok, have, fix, need = true) => items.push({ id, ok, have, need, fix: ok ? '' : fix });
if (unwritable) add('data-dir', false, '', unwritable);
add('node', nodeOk, process.versions.node, T(`要 Node.js ${NODE_MIN.join('.')} 以上：${how.node}`, `Node.js ${NODE_MIN.join('.')} or later is required: ${how.node}`));
// 有没有要看跑不跑得出版本号：没装命令行工具的 Mac 上 /usr/bin/git、python3 是个占位，找得到但用不了
const gitVersion = version('git');
add('git', !!gitVersion, gitVersion, T(`要 git：${how.git}`, `git is required: ${how.git}`));
if (IS_WIN) add('git-bash', !!gitBash(env), gitBash(env), T(`要 Git 自带的 bash（装 Git for Windows 就有）：${how.git}`, `The bash that ships with Git for Windows is required: ${how.git}`));

const agents = [
  { id: 'claude', name: 'Claude Code', bin: 'claude', install: how.claude, login: 'claude' },
  { id: 'codex', name: 'Codex', bin: 'codex', install: how.codex, login: 'codex login' },
  { id: 'antigravity', name: 'Antigravity', bin: 'agy' },
  { id: 'goose', name: 'Goose', bin: 'goose' },
  ...ACP_AGENTS.map(a => ({ id: a.id, name: a.name, bin: a.bin })),
].map(a => ({ ...a, path: has(a.bin) }));
const found = agents.filter(a => a.path);
add('agent', found.length > 0, found.map(a => a.name).join(T('、', ', ')),
  T(`至少要一个命令行 Agent（桌面 App 自带的那份猫窝用不了）。推荐 Claude Code：${how.claude}；或 Codex：${how.codex}。装完让用户在终端里跑一次 \`claude\`（或 \`codex login\`）登录，登录要在浏览器里点，Agent 替不了`,
    `At least one command-line agent is required (the copy bundled in a desktop app will not work). Claude Code is recommended: ${how.claude}; or Codex: ${how.codex}. Afterwards ask the user to run \`claude\` (or \`codex login\`) once in a terminal and sign in. Signing in happens in the browser, so an agent cannot do it for them`));
if (!IS_WIN) { const v = version('python3'); add('python3', !!v, v, T('终端方式要 python3（不装也能用对话方式）', 'python3 is only needed for terminal mode (chat mode works without it)'), false); }

const missing = items.filter(i => !i.ok && i.need);
const result = { os: process.platform, ok: !missing.length, items, agents: found.map(a => ({ id: a.id, path: a.path })), brew: !!brew, winget: !!winget };

if (args.has('--json')) { console.log(JSON.stringify(result, null, 2)); }
else {
  const os = IS_WIN ? 'Windows' : IS_MAC ? 'macOS' : 'Linux';
  console.log(T(`猫窝安装检查（${os}）`, `CatBox setup check (${os})`));
  for (const i of items) console.log(`${i.ok ? '✓' : i.need ? '✗' : '·'} ${i.id}${i.have ? `${T('：', ': ')}${i.have}` : ''}${i.fix ? `\n    ${i.fix}` : ''}`);
}
if (missing.length) {
  if (!args.has('--json')) console.log(T('\n先把打 ✗ 的装上或解决掉，再跑一遍这条命令。不要密码的命令直接跑；要密码、要在浏览器里登录的，把命令给用户，让用户自己来。', '\nInstall or fix the items marked ✗, then run this command again. Run commands that need no password yourself; for anything that needs a password or a browser sign-in, give the command to the user.'));
  process.exit(1);
}
if (args.has('--check')) process.exit(0);
// 没起来（端口被占等）start.mjs 已经把原因打出来了，这里不再露堆栈
try { execFileSync(process.execPath, [path.join(plat, 'bin', 'start.mjs')], { stdio: 'inherit', env }); } catch { process.exit(1); }
// 桌面外壳：服务归它管（打开时起、退出时收），用户在应用里用，不在浏览器里开。Linux 还没有外壳；换了端口的试装不打
const wantApp = (IS_WIN || IS_MAC) && !args.has('--no-app') && !process.env.CATBOX_PORT;
let appPath = '', appOpen = false;
if (wantApp) {
  console.log(T('\n打桌面外壳（第一次要下载 Electron，等一两分钟）…', '\nBuilding the desktop app (the first time downloads Electron and takes a minute or two)…'));
  try {
    const out = execFileSync(process.execPath, [path.join(plat, 'scripts', 'build-app.mjs')], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'inherit'] });
    appPath = out.trim().split('\n').pop();
    openApp(appPath);
  } catch (e) {
    appPath = '';
    // 退出码 3：外壳正开着换不了（Windows 文件被占）——服务已经起好，接着用开着的那个；要换新外壳先退出再打
    if (e.status === 3) appOpen = true;
    else console.error(T('桌面外壳没打成，先用浏览器开上面的网址；之后可以再跑 node platform/scripts/build-app.mjs', 'The desktop app was not built. Open the address above in a browser for now; you can run node platform/scripts/build-app.mjs later'));
  }
}
if (!args.has('--json')) {
  if (appPath) console.log(T(`\n装好了，CatBox 应用已经打开（${appPath}）。${IS_WIN ? '开始菜单和桌面上都有 CatBox；关掉窗口它在右下角托盘里，退出在托盘右键菜单。' : '在「应用程序」里，以后从那里开。'}告诉用户在应用里用，不用开浏览器。`,
    `\nInstalled. The CatBox app is open (${appPath}). ${IS_WIN ? 'CatBox is in the Start menu and on the desktop; closing the window keeps it in the tray, and Quit is in the tray’s right-click menu.' : 'It is in Applications; open it from there next time.'} Tell the user to use the app, not a browser.`));
  else if (appOpen) console.log(T('\n服务起好了。CatBox 应用正开着，告诉用户接着在应用里用；外壳本身要换新的话，请用户在托盘右键「退出 CatBox」后再跑 node platform/scripts/build-app.mjs。', '\nThe services are running and the CatBox app is already open; tell the user to keep using it. To replace the app itself, ask the user to choose Quit CatBox from the tray, then run node platform/scripts/build-app.mjs.'));
  else console.log(T('\n装好了。把上面的网址给用户，让用户用浏览器打开（别说已经打开了）。', '\nInstalled. Give the user the address above to open in a browser (do not say it is already open).'));
}
