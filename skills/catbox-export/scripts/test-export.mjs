#!/usr/bin/env node
// 在导出目录里把每个包的全部测试跑一遍：package.json 里的 test 和所有 test:*（test:all 与别的重复；test:push、test:release 归推送档和模拟，单独跑、模拟还花额度，这里都不跑），
// 加上没被哪个包的测试命令管到的 test/ 目录（node --test）。缺依赖的包先 npm ci --ignore-scripts。
// 汇总每一组的通过、失败、跳过；跳过的逐条列出原因（跳过不等于过了，要逐条看是不是该跳）。加 --strict-skips 时，不在明确平台/导出版边界内的跳过直接算失败。有失败退出码 1。
// 用法：node test-export.mjs [--strict-skips] <导出目录>
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { command } from './portable.mjs';

const argv = process.argv.slice(2);
const strictSkips = argv.includes('--strict-skips');
const targetArg = argv.find(a => !a.startsWith('--'));
const top = path.resolve(targetArg || '');
if (!targetArg || !existsSync(top)) { console.error('用法：node test-export.mjs [--strict-skips] <导出目录>'); process.exit(2); }

// --strict-skips 下只放行明确的平台专属、独立导出版边界或可选大模型边界；
// 只看跳过的原因，不看测试标题；缺核心运行环境（如无头浏览器、Playwright、Chrome、Python、ffmpeg）或没写原因的跳过一律算失败
const ALLOWED_SKIP_RE = /(?:独立导出的|导出的公开版|导出版没有|导出的仓库不带|单独的仓库里没有平台|脱离平台单独用|没有导出清单|没有导出技能的脚本|不含外部模板|没有自媒体模板|没有模板|不随公开版发布|只支持 !?(?:darwin|linux|win32)|Windows 上|Windows 不打安卓包|Windows 不走|Windows 建软链要特权|只在 Windows|只有 Windows|非 macOS|只在 macOS|只在 Mac|只在 mac \/ Linux|不是 macOS|只有 Mac 用|这台不是 Windows|对话没支持 Windows|这里改权限拦不住|这里去掉读权限也照样读得出来|这里用只读目录模拟占用|建软链要权限|打包脚本只在 Mac 上跑|假 .* (?:是|用的是).*脚本|假的 Python 是 sh 写的|假命令是带 #! 的脚本|钩子由 Git 自带的 sh 跑|桩是 shell 脚本|没下找脸的模型|没装防抖的环境|这台没有 \/usr\/bin\/openssl|没装 JDK|本机语音合成|本机没有 whisper-cli|没装官方 OpenTimelineIO)/;
// 导出的仓库不带 tools/（界面测试用的 Playwright 等装在这台机器 CatBox 根目录的 tools/ 里）：指给测试，
// 不然界面测试在导出版里全部跳过、等于没测。已经设了 CATBOX_TOOLS 的照用。
// 在工作树里（<根>/.worktrees/<名>/skills/…）往上找到主目录那份。
const root = path.resolve(import.meta.dirname, '..', '..', '..');
const tools = [path.join(root, 'tools'), path.join(root, '..', '..', 'tools')].find(d => existsSync(d));
// 当成一家 Agent 都没装来测，跟 GitHub 的机器一样：靠本机正好装着才过的测试在这里就露出来
const env = { ...process.env, FORCE_COLOR: '0', CATBOX_NO_AGENTS: '1', ...(!process.env.CATBOX_TOOLS && tools ? { CATBOX_TOOLS: tools } : {}) };
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'vendor']);

function* walk(dir, depth = 0) {
  if (depth > 6) return;
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory() || SKIP_DIRS.has(d.name) || d.name.startsWith('.')) continue;
    const p = path.join(dir, d.name);
    yield p; yield* walk(p, depth + 1);
  }
}
const dirs = [top, ...walk(top)];
const pkgs = dirs.filter(d => existsSync(path.join(d, 'package.json')));
const hasTests = d => existsSync(path.join(d, 'test')) && statSync(path.join(d, 'test')).isDirectory() && readdirSync(path.join(d, 'test')).some(f => /\.test\.[cm]?js$/.test(f));

const suites = [];
// 测试命令管着的包：它的 test/ 不再单独跑；没写测试命令的包的 test/ 照样跑
const testedBy = new Set(pkgs);
for (const dir of pkgs) {
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  // package.json 的 os 写了只支持哪些系统（npm 的写法：列出能用的，或 !系统 排除），这台不在里面就不测，照实列为跳过
  const os = Array.isArray(pkg.os) ? pkg.os : [];
  if (os.includes(`!${process.platform}`) || (os.some(o => !o.startsWith('!')) && !os.includes(process.platform))) {
    suites.push({ name: `${path.relative(top, dir) || '.'}`, pass: 0, fail: 0, out: '', skips: [{ why: `只支持 ${os.join('、')}，这台是 ${process.platform}`, text: `只支持 ${os.join('、')}，这台是 ${process.platform}` }] });
    continue;
  }
  const names = Object.keys(pkg.scripts || {}).filter(k => k === 'test' || (k.startsWith('test:') && !['test:all', 'test:push', 'test:release'].includes(k)));
  if (!names.length) { testedBy.delete(dir); if (!hasTests(dir)) continue; }
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length;
  if (deps && !existsSync(path.join(dir, 'node_modules'))) {
    const lock = existsSync(path.join(dir, 'package-lock.json'));
    const r = spawnSync(...command('npm', [lock ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund']), { cwd: dir, stdio: 'ignore', timeout: 10 * 60000 });
    if (r.status !== 0) { suites.push({ name: `${path.relative(top, dir) || '.'} 装依赖`, fail: 1, pass: 0, skips: [], out: '' }); continue; }
  }
  for (const n of names) suites.push({ dir, name: `${path.relative(top, dir) || '.'} npm run ${n}`, cmd: command('npm', ['run', n, '--silent']) });
}
// 没有 package.json 管着的 test/ 目录（比如只有脚本的模板）
for (const dir of dirs) {
  if (!hasTests(dir) || testedBy.has(dir)) continue;
  // 文件逐个列给 node：Node 22 不认只给目录（test/）的写法
  const files = readdirSync(path.join(dir, 'test')).filter(f => /\.test\.[cm]?js$/.test(f)).sort().map(f => path.join('test', f));
  suites.push({ dir, name: `${path.relative(top, dir) || '.'} node --test test/`, cmd: [process.execPath, ['--test', ...files]] });
}

let failed = 0;
for (const s of suites) {
  if (s.cmd) {
    // 被信号杀掉、起不来、输出太多时 status 是 null：也算挂
    // 卡住的不能一直等：一套最多 20 分钟，到点收掉、算挂，已经打出来的照样留着
    const r = spawnSync(s.cmd[0], s.cmd[1], { cwd: s.dir, encoding: 'utf8', maxBuffer: 256 << 20, env, timeout: 20 * 60000, killSignal: 'SIGKILL' });
    if (r.error?.code === 'ETIMEDOUT') console.log(`    ${s.name} 跑了 20 分钟还没完，收掉了`);
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    // 默认的 spec 输出：最后的「ℹ pass N」等是汇总；跳过的那一行是「﹣ 名字 (耗时) # 原因」
    // Node 22 往管道里打的是 TAP（「# pass N」「ok 1 - 名字 # SKIP 原因」「not ok 1 - 名字」），新版是 spec，两种都认；Windows 的行尾带 \r
    const num = k => Number([...out.matchAll(new RegExp(`^(?:ℹ|#) ${k} (\\d+)\r?$`, 'gm'))].at(-1)?.[1] || 0);
    Object.assign(s, { pass: num('pass'), fail: num('fail') || (r.status === 0 ? 0 : 1), out,
      skips: [...new Map([...out.matchAll(/^\s*﹣ (.*?) \([\d.]+m?s\) # (.*?)\r?$/gm), ...out.matchAll(/^\s*ok \d+ - (.*?) # SKIP(?: (.*?))?\r?$/gm)].map(m => { const why = m[2] || '没写原因', text = `${m[1]}（${why}）`; return [text, { why, text }]; })).values()] });
  }
  const badSkips = strictSkips ? s.skips.filter(k => !ALLOWED_SKIP_RE.test(k.why)) : [];
  const suiteFail = s.fail + badSkips.length;
  failed += suiteFail;
  console.log(`${suiteFail ? '✖' : '✔'} ${s.name}：过 ${s.pass}，挂 ${s.fail}，跳过 ${s.skips.length}${badSkips.length ? `（其中 ${badSkips.length} 条不允许跳过）` : ''}`);
  for (const k of s.skips) console.log(`    ${badSkips.includes(k) ? '✖ 不允许的跳过' : '跳过'}：${k.text}`);
  if (s.fail) {
    const names = [...new Set([...s.out.matchAll(/^\s*✖ (.*?) \([\d.]+m?s\)\r?$/gm), ...s.out.matchAll(/^\s*not ok \d+ - (.*?)\r?$/gm)].map(m => m[1]))];
    for (const m of names) console.log(`    挂了：${m}`);
    // 原始输出里每条挂了的后面那几十行（断言、报错、退出码）一起打出来：在别的电脑上跑时看不到整份输出，只靠名字查不出原因
    const lines = s.out.split(/\r?\n/);
    for (const m of names.slice(0, 5)) {
      // 认测试框架报这条挂了的那一行（带耗时，或 TAP 的 not ok），后面跟着报错；不认汇总里只列名字的那行
      const at = lines.findLastIndex(l => l.includes(m) && (/✖ .*\([\d.]+m?s\)\s*$/.test(l) || /not ok \d+ - /.test(l)));
      if (at < 0) continue;
      console.log(`    ── ${m}`);
      for (const l of lines.slice(at + 1, at + 26)) if (l.trim()) console.log(`      ${l.slice(0, 300)}`);
    }
    // 测试完了才冒出来的报错：哪条都没挂、整个文件算挂，原因只在这几行里
    for (const i of lines.flatMap((l, n) => l.includes('asynchronous activity after the test ended') ? [n] : []).slice(0, 3)) {
      console.log('    ── 测试完了才冒出来的报错');
      for (const l of lines.slice(i, i + 15)) if (l.trim()) console.log(`      ${l.slice(0, 300)}`);
    }
  }
}
if (!suites.length) { console.log('没找到任何测试'); process.exit(1); }
console.log(failed ? `\n有 ${failed} 处失败：回源码修好、重新导出再跑，不在导出目录里改。` : '\n全部通过。跳过的逐条看是不是这个仓库本来就该跳。');
process.exit(failed ? 1 : 0);
