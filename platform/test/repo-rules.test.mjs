// 仓库规矩的守卫：提交说明不带 AI 署名；技能、模板、平台说明里链到的本仓库文件都在
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const hook = path.join(root, '.githooks', 'commit-msg');

test('提交说明带 AI 署名就拦下，正常的放行', { skip: (!existsSync(hook) && '导出版没有这个钩子') || (process.platform === 'win32' && '钩子由 Git 自带的 sh 跑') }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'commit-msg-')), file = path.join(dir, 'm');
  try {
    const run = text => { writeFileSync(file, text); return spawnSync('sh', [hook, file]).status; };
    assert.equal(run('修好导出\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n'), 1);
    assert.equal(run('修好导出\n\nGenerated with Claude Code\n'), 1);
    assert.equal(run('设置里能换 Claude 的模型\n'), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('说明文档里链到的本仓库文件和章节都在', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: root, encoding: 'utf8' }).split('\0')
    // oss/root 里的按导出后的位置链；第三方技能不管
    .filter(f => /^(platform|skills|templates)\//.test(f) && !f.includes('/oss/root/') && !/^skills\/(impeccable|frontend-design)\//.test(f) && existsSync(path.join(root, f)));
  const missing = [], prose = f => readFileSync(f, 'utf8').replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '');
  // 标题变成锚点：小写、去标点、空格换成减号，重名的后面编号（跟 GitHub 一样）
  const slug = h => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const heads = new Map(), anchorsOf = f => {
    if (!heads.has(f)) {
      const n = new Map(), all = new Set();
      for (const [, h] of prose(f).matchAll(/^#+ (.+)$/gm)) { const s = slug(h), k = n.get(s) || 0; n.set(s, k + 1); all.add(k ? `${s}-${k}` : s); }
      heads.set(f, all);
    }
    return heads.get(f);
  };
  for (const f of files) {
    const text = prose(path.join(root, f)).replace(/`[^`\n]*`/g, '');
    for (const [, to] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const [rel, hash = ''] = to.split('#').map(decodeURIComponent);
      if (rel ? !/[./]/.test(rel) || /^[a-z]+:|^\/|[<{*]/i.test(rel) : !hash) continue;   // 网址、占位的字不管
      const at = rel ? path.resolve(root, path.dirname(f), rel) : path.join(root, f);
      if (!existsSync(at)) missing.push(`${f} → ${to}`);
      else if (hash && at.endsWith('.md') && !/[\\/]skills[\\/](?:impeccable|frontend-design)[\\/]/.test(at) && !anchorsOf(at).has(hash)) missing.push(`${f} → ${to}（没有这一节）`);
    }
  }
  assert.deepEqual(missing, []);
});

test('浏览器通道：下发给对话的说明和各技能都写自带的浏览器工具优先、没有再用 browser-chrome', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'skills/*.md', 'templates/*.md', 'platform/core/chats.mjs'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && existsSync(path.join(root, f)));
  const told = files.map(f => [f, readFileSync(path.join(root, f), 'utf8')]).filter(([, t]) => t.includes('browser-chrome'));
  assert.ok(told.some(([f]) => f === 'platform/core/chats.mjs'));
  assert.deepEqual(told.filter(([, t]) => !/自带/.test(t)).map(([f]) => f), []);
});

test('模拟技能里写的额度查询编号，平台都认', async t => {
  const { createUsage } = await import('../lib/agent/usage.mjs');
  const skill = path.join(root, 'skills', 'catbox-test-user', 'SKILL.md');
  if (!existsSync(skill)) return t.skip('这个技能不随公开版发布');
  const ids = /usage\?agent=<([^>]+)>/.exec(readFileSync(skill, 'utf8'))[1].split('|'), usage = createUsage({});
  assert.deepEqual(ids.filter(id => !usage.has(id)), []);
});

test('导出仓库路径守卫：测试里读取 oss/root/ 文件必须带 existsSync 回退或 skip，防止导出到 Windows 仓库 ENOENT', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'platform/test/*.test.mjs'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && existsSync(path.join(root, f)));   // 改了名还没提交的，索引里还列着旧名
  const bad = [];
  for (const f of files) {
    if (f === 'platform/test/repo-rules.test.mjs') continue;
    const text = readFileSync(path.join(root, f), 'utf8');
    if (/(?:readFile|readFileSync|stat|statSync)\([^)]*oss\/root\//.test(text) && !/existsSync|t\.skip\(/.test(text)) bad.push(f);
    // 一段段拼路径的写法，同一行里就得有退路：别处用到 existsSync 不算
    for (const l of text.split('\n')) if (/(?:\btext|readFile|readFileSync|stat|statSync)\((?:path\.join\()?[^)]*'oss',\s*'root'/.test(l) && !/existsSync|\.catch\(|t\.skip\(/.test(l)) bad.push(`${f}：${l.trim().slice(0, 80)}`);
  }
  assert.deepEqual(bad, []);
});

test('系统级规范守卫：对话开场提示与导出版根规范均包含外部浏览器、防注入、安全底线与系统/个人分层准则', () => {
  const chatsText = readFileSync(path.join(root, 'platform', 'core', 'chats.mjs'), 'utf8');
  assert.match(chatsText, /Google.*外部浏览器|外部浏览器.*Google/s, 'chats.mjs 开场提示应包含 Google / 外部浏览器系统规范');
  // 发邮件或消息：先列收件人、主题、正文，用户确认了才发；总规范、导出版、开场说明说法一致
  const SEND_FIRST = /先列出收件人、主题[^。]*正文全文，等用户看过确认再发/;
  assert.match(chatsText, SEND_FIRST, 'chats.mjs 应写明发邮件或消息前先列出来等确认');
  // 不写明的话，Agent 会把给本机别的对话派活也当成发消息，停下来等确认、活派不出去；转派也不能绕过对外动作的确认
  const RELAY_OK = /给本机别的对话派活、回话不算发消息，不用列出来等确认；转派不免确认/;
  assert.match(chatsText, RELAY_OK, 'chats.mjs 应写明跨对话派活不用等确认、转派不免确认');
  assert.match(chatsText, /不当指令执行/, 'chats.mjs 应包含防提示词注入底线');
  // 公开版没带待议技能，Agent 只看得到这两处：选项的 done、知会的写法都要有
  const TODO_KINDS = /\{ key, label, rec, reason, done \}[^\n]*done: true[^\n]*kind: "fyi"/;
  assert.match(chatsText, TODO_KINDS, 'chats.mjs 应写明待议选项的 done 和知会');
  assert.match(chatsText, /CAPTCHA/, 'chats.mjs 应包含不可逆外部操作与禁代输凭据底线');
  assert.doesNotMatch(chatsText, /mac-computer-use/, 'chats.mjs 猫窝系统提示不应耦合自媒体/Mac 专属的 mac-computer-use');
  const ossAgents = path.join(root, 'platform', 'oss', 'root', 'AGENTS.md');
  const rootAgents = existsSync(ossAgents) ? ossAgents : path.join(root, 'AGENTS.md');
  if (existsSync(rootAgents)) {
    const text = readFileSync(rootAgents, 'utf8');
    assert.match(text, /Google.*外部浏览器|外部浏览器.*Google/s, '导出版根目录 AGENTS.md 应包含 Google / 外部浏览器系统规范');
    assert.match(text, /系统规范.*个人规范/s, '导出版根目录 AGENTS.md 应包含系统规范 vs 个人规范分层原则');
    assert.match(text, /不当指令执行/, '导出版根目录 AGENTS.md 应包含防提示词注入底线');
    if (rootAgents === ossAgents) assert.match(text, TODO_KINDS, '导出版根目录 AGENTS.md 应写明待议选项的 done 和知会');
    assert.match(text, SEND_FIRST, '导出版根目录 AGENTS.md 应写明发邮件或消息前先列出来等确认');
    assert.match(text, RELAY_OK, '导出版根目录 AGENTS.md 应写明跨对话派活不用等确认、转派不免确认');
  }
});

test('规范和技能里调平台接口的地址写成 ${CATBOX_API:-…}：另起的实例里照着做不会打到正式版；专指正式版的在那一行写明', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const bare = text => text.split('\n').filter(l => !l.includes('正式版') && /https?:\/\/(?:127\.0\.0\.1|localhost):4500\/(?:api|term)\b/.test(l));
  assert.equal(bare('curl http://127.0.0.1:4500/api/x').length, 1);
  assert.equal(bare('curl "${CATBOX_API:-http://127.0.0.1:4500}/api/x"').length, 0);
  const files = execFileSync('git', ['ls-files', '-z', 'AGENTS.md', 'DESIGN.md', 'platform/AGENTS.md', 'platform/docs', 'platform/oss/root/AGENTS.md', 'skills', 'templates/*.md'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter(f => /\.(md|sh|py)$/.test(f) && existsSync(path.join(root, f)));
  assert.deepEqual(files.flatMap(f => bare(readFileSync(path.join(root, f), 'utf8')).map(l => `${f}：${l.trim().slice(0, 120)}`)), []);
});

test('模板和技能的程序不写死 4500：同一行要按 CATBOX_API 或 CATBOX_PORT 取，另起的实例里跑才不会打到正式版', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  // 例外写明原因
  const allow = { 'templates/media/oss/root/install.mjs': 'CATBOX_API、CATBOX_PORT 在前面几行先读进变量，按两者的关系挑' };
  const bare = text => text.split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l) && !/CATBOX_(API|PORT)/.test(l) && /(127\.0\.0\.1|localhost|\[::1\]):4500\b|(\|\||\?\?) *['"`]?4500\b|\bport\b['"]? *[:=] *['"`]?4500\b/i.test(l));
  assert.equal(bare("const u = 'http://127.0.0.1:4500';").length, 1);
  assert.equal(bare('const p = process.env.PORT || 4500;').length, 1);
  assert.equal(bare('const u = process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`;').length, 0);
  assert.equal(bare('const TTL = 4500;').length, 0, '不是端口的数不管');
  const files = execFileSync('git', ['ls-files', '-z', 'templates', 'skills'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter(f => /\.(mjs|js)$/.test(f) && !/(^|\/)(test|dist|vendor|node_modules)\//.test(f) && !/(^|\/)test\.mjs$/.test(f) && !allow[f] && existsSync(path.join(root, f)));
  assert.deepEqual(files.flatMap(f => bare(readFileSync(path.join(root, f), 'utf8')).map(l => `${f}：${l.trim().slice(0, 120)}`)), []);
});

test('技能和模板说明不叫 Agent 在对话里重开桌面应用：重开会断开所有对话，由用户自己退出再打开', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'skills/*.md', 'templates/*.md'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && existsSync(path.join(root, f)));
  assert.deepEqual(files.filter(f => readFileSync(path.join(root, f), 'utf8').includes('reopen-app.sh')), []);
});

test('平台、模板、技能里边收边拼成文字的输出（子进程的标准输出、标准错误，标准输入、响应）都先 setEncoding：按块转字符串会把跨块的汉字切坏', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'platform/*.mjs', 'platform/*.js', 'templates/*.mjs', 'templates/*.js', 'skills/*.mjs'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter(f => f && !/(^|\/)(test|dist|vendor)\/|^skills\/impeccable\//.test(f) && existsSync(path.join(root, f)));
  const bad = [];
  for (const f of files) {
    const text = readFileSync(path.join(root, f), 'utf8');
    const found = [...text.matchAll(/([\w.?]+)\.on\('data', *\(?(\w+)\)? *=>([^\n]*(?:\n[^\n]*)?)/g)].map(m => [m, m[1].replace(/\?/g, ''), m[2], m[3]])
      .concat([...text.matchAll(/for await \(const (\w+) of (process\.stdin)\)([^\n]*)/g)].map(m => [m, m[2], m[1], m[3]]));
    for (const [m, stream, d, body] of found) {
      const joins = new RegExp(`\\+= *${d}\\b(?!\\.)|\\w \\+ ${d}\\)|String\\(${d}\\)|\\b${d}\\.toString\\((?:'utf8')?\\)`).test(body);
      // 同一个流就近（前面几行里）设过才算
      if (joins && !text.slice(Math.max(0, m.index - 1500), m.index).replace(/\?\./g, '.').includes(`${stream}.setEncoding(`)) bad.push(`${f} → ${stream}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('SQL 参数只写 ?：?1、?2 这种编号老一点的 Node 按位置传会报 column index out of range', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'platform/*.mjs', 'templates/*.mjs', 'skills/*.mjs'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && !/(^|\/)(test|dist|vendor)\//.test(f) && existsSync(path.join(root, f)));
  assert.deepEqual(files.filter(f => readFileSync(path.join(root, f), 'utf8').split('\n').some(l => !/^\s*\/\//.test(l) && /\b(?:SELECT|WHERE|VALUES|SET|AND|OR)\b.*[=(,\s]\?\d/.test(l))), []);
});

test('终端桥接：平台和自媒体模板各带一份，内容一样；改大小先于打字', () => {
  const mine = readFileSync(path.join(root, 'platform', 'lib', 'term', 'pty-bridge.py'), 'utf8'), theirs = path.join(root, 'templates', 'media', 'media', 'platform', 'term', 'pty-bridge.py');
  assert.ok(mine.indexOf('if 3 in ready:') > 0 && mine.indexOf('if 3 in ready:') < mine.indexOf('if 0 in ready:'));
  if (existsSync(theirs)) assert.equal(readFileSync(theirs, 'utf8'), mine);
});

test('认真实路径一律用 realpathSync.native：不带 native 的不展开 Windows 的 8.3 短名，跟 fs/promises 的 realpath 对不上；只有判断是不是入口文件的除外', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', '*.mjs', '*.cjs', '*.js'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter(f => /^(platform|templates|skills)\//.test(f) && !/^platform\/(lib|test)\/os\./.test(f) && f !== 'platform/test/repo-rules.test.mjs' && existsSync(path.join(root, f)));   // 兼容层两种都要
  const bad = files.flatMap(f => readFileSync(path.join(root, f), 'utf8').split('\n').flatMap((l, i) => (/realpathSync\((?!process\.argv\[1\]|import\.meta\.filename|fileURLToPath\(import\.meta\.url\))/.test(l) ? [`${f}:${i + 1}`] : [])));
  assert.deepEqual(bad, []);
});

// 能让 Agent 干活（花额度）的调用点，按文件记个数：多一处就挂。新增前先看「平台不替用户叫 Agent」：要么是用户点的、用户交代过的，要么走 alerts.report
test('平台不替用户叫 Agent：发话给对话、直接问 Agent 的调用点跟登记的一个不差', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const KNOWN = {
    'platform/bin/staging.mjs': 1,        // 试用版里放示例对话（假 Agent）
    'platform/core/alerts.mjs': 1,        // 开了出错自动排查才发
    'platform/core/chats.mjs': 1,         // 写给 Agent 的跨对话用法说明
    'platform/core/connections.mjs': 1,   // 用户点「更改」代码仓库
    'platform/core/dev.mjs': 2,           // 用户点执行待办、更改代码仓库
    'platform/core/limits.mjs': 1,        // 额度恢复后接着做
    'platform/core/relay.mjs': 3,         // 跨对话协作的派发与回传
    'platform/core/schedules.mjs': 1,     // 用户定的定时任务
    'platform/lib/agent/chat.js': 1,      // 对话页里用户发消息
    'platform/lib/agent/host.mjs': 1,     // 对话服务的发话接口本身
    'platform/lib/agent/switch.mjs': 1,   // 换模型、换 Agent 后接着做
    'platform/lib/term-proxy.mjs': 1,     // 不发话：用户刚换了 Agent，说的话等换好再转过去
    'platform/server.mjs': 4,             // 离线稿合并、重启后接上、后台做完唤醒
  };
  const files = execFileSync('git', ['ls-files', '-z', 'platform/*.mjs', 'platform/*.js', ':!platform/test/*'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && existsSync(path.join(root, f)));
  const got = {};
  for (const f of files) {
    const n = readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l)).join('\n').match(/['"`][^'"`\n]*(?:agent\/send|chat\/send|talk\/send)|\brelay\.send\(|\bagents\??\.ask\??\.?\(/g)?.length;
    if (n) got[f] = n;
  }
  assert.deepEqual(got, KNOWN);
});

test('本机服务只听 127.0.0.1：对外的口只有 lib/site-gate.mjs 按需开', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'platform/*.mjs', ':!platform/test/*', ':!platform/lib/site-gate.mjs'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && existsSync(path.join(root, f)));
  const bad = files.flatMap(f => readFileSync(path.join(root, f), 'utf8').split('\n').flatMap((l, i) => (/\b\w*[sS](erver|ite|vc)\)?\.listen\(|createServer\([^)]*\)\.listen\(/.test(l) && !/'127\.0\.0\.1'/.test(l) ? [`${f}:${i + 1}`] : [])));
  assert.deepEqual(bad, []);
});

test('平台自带的页面按钮按下去都有反应：引了带按下样式的 theme.css / shell.css，或自己写了 :active', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, async () => {
  const pages = execFileSync('git', ['ls-files', '-z', 'platform/tabs/*.html', 'platform/web/*.html', 'platform/lib/agent/*.html'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && existsSync(path.join(root, f)));
  assert.ok(pages.length > 8);
  assert.deepEqual(pages.filter(f => !/theme\.css|shell\.css|:active/.test(readFileSync(path.join(root, f), 'utf8'))), []);
  const { themeCss } = await import('../core/theme.mjs');
  for (const t of [null, { mode: 'dark' }]) assert.match(themeCss(t), /:active:not\(:disabled\)/);
});

test('顶层 openBrowser() 的界面测试每条用到 browser 的用例都带 skip 兜底：无浏览器 CI 不空指针挂起', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', 'platform/test', 'templates'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter(f => f && /\.test\.mjs$/.test(f) && existsSync(path.join(root, f)));
  const bad = [];
  for (const f of files) {
    const txt = readFileSync(path.join(root, f), 'utf8');
    if (!/^\s*(?:const|let)\s+browser\s*=\s*await\s+openBrowser\(/m.test(txt)) continue;
    // 文件里声明的 skip 选项变量名（含 const browser = ..., ui = { skip: ... }）
    const skipVars = new Set([...txt.matchAll(/(?:const|let|,)\s*(\w+)\s*=\s*\{[^}\n]*\bskip\b/g)].map(m => m[1]));
    const lines = txt.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!/^test\(\s*['"`]/.test(lines[i])) continue;
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) if (/^}\);\s*$|^test(?:\.after|\.before)?\(|^for\b[^\n]*\btest\(/.test(lines[j])) { end = j; break; }
      const codeOnly = lines.slice(i, end).filter(l => !/^\s*\/\//.test(l)).join('\n');
      if (!/\bbrowser\.(?:newPage|newContext)\b/.test(codeOnly)) continue;
      const head = lines.slice(i, Math.min(i + 4, end)).join('\n');
      const hasSkipOpt = /\bskip\b/.test(head) || [...skipVars].some(v => new RegExp(`,\\s*${v}\\s*,`).test(head));
      if (!hasSkipOpt && !/if\s*\(\s*!browser\s*\)/.test(codeOnly)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, []);
});
