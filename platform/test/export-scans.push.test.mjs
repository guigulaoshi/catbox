// 导出技能的两个扫描脚本：逐文件 Agent 扫描（用假的 Agent，不花额度）、Git 全部历史扫描
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 夹具里的私人词都是编的：真实的私人词写进测试，测试本身就把它导出去了
const scripts = path.join(import.meta.dirname, '..', '..', 'skills', 'catbox-export', 'scripts');
const run = (script, args) => spawnSync(process.execPath, [path.join(scripts, script), ...args], { encoding: 'utf8' });

// 假 Agent：从标准输入读提示词，每问一次在 calls 里记一行；文件里有「王小明」就报那一行
const FAKE = `
const fs = require('fs');
let s = ''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => {
  fs.appendFileSync(process.env.CALLS, 'x\\n');
  if (process.env.BROKEN) { console.log('我不回 JSON'); return; }
  const files = [];
  for (const block of s.split('=== 文件 ').slice(1)) {
    const file = block.split(' 第 ')[0], issues = [];
    for (const l of block.split('\\n').slice(1)) { const [n, ...t] = l.split('\\t'); if (t.join('\\t').includes('王小明')) issues.push({ line: Number(n), kind: '个人信息', text: t.join('\\t'), why: '真人名字' }); }
    files.push({ file, issues });
  }
  console.log('好的\\n' + JSON.stringify({ files }));
});`;

test('逐文件 Agent 扫描：每个文本文件都问到、报出行号，二进制和锁文件不问；没改的走缓存；白名单能放过；Agent 出错算没扫成', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agentscan-'));
  try {
    const dir = path.join(top, 'repo'), cache = path.join(top, 'cache.json'), calls = path.join(top, 'calls'), fake = path.join(top, 'fake.cjs');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await mkdir(path.join(dir, 'node_modules', 'x'), { recursive: true });
    await writeFile(fake, FAKE);
    await writeFile(path.join(dir, 'src', 'a.js'), 'const a = 1;\n// 作者王小明\n');
    await writeFile(path.join(dir, 'README.md'), '# 示例\n');
    await writeFile(path.join(dir, 'big.txt'), Array.from({ length: 1500 }, (_, i) => (i === 1200 ? '王小明的电话' : `第 ${i + 1} 行`)).join('\n'));
    await writeFile(path.join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    await writeFile(path.join(dir, 'package-lock.json'), '{"王小明": 1}');
    await writeFile(path.join(dir, 'node_modules', 'x', 'i.js'), '王小明');
    const cmd = `"${process.execPath}" "${fake}"`;
    process.env.CALLS = calls;
    const first = run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]);
    assert.equal(first.status, 1, first.stdout + first.stderr);
    assert.match(first.stdout, /src\/a\.js:2 \[个人信息\]/);
    assert.match(first.stdout, /big\.txt:1201 \[个人信息\]/, '大文件切段后行号照样对');
    assert.doesNotMatch(first.stdout, /package-lock|node_modules|logo\.png/);
    const asked = (await readFile(calls, 'utf8')).split('\n').filter(Boolean).length;
    assert.ok(asked >= 1);

    const again = run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]);
    assert.equal(again.status, 1);
    assert.equal((await readFile(calls, 'utf8')).split('\n').filter(Boolean).length, asked, '都没改，一次都不再问');
    assert.match(again.stdout, /这次问了 0 段/);

    const allow = path.join(top, 'allow.txt');
    await writeFile(allow, '作者王小明\n王小明的电话\n');
    assert.equal(run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache, '--ignore', allow]).status, 0, '白名单里的放过');

    await writeFile(path.join(dir, 'README.md'), '# 改过了\n');
    process.env.BROKEN = '1';
    const broken = run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache, '--ignore', allow]);
    assert.equal(broken.status, 2, '改过的文件 Agent 没回 JSON：算没扫成，不算干净');
    assert.match(broken.stdout, /没扫成 README\.md/);
  } finally { delete process.env.CALLS; delete process.env.BROKEN; await rm(top, { recursive: true, force: true }); }
});

test('逐文件 Agent 扫描：默认只查 4 类出口红线，加 --bugs 才查第 5 类缺陷且缓存隔离', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agentscan-mode-'));
  try {
    const dir = path.join(top, 'repo'), cache = path.join(top, 'cache.json'), prompts = path.join(top, 'prompts.log'), fake = path.join(top, 'fake.cjs');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'a.js'), 'export const x = 1;\n');
    await writeFile(fake, `
const fs = require('fs');
let s = ''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(prompts)}, (s.includes('5. 缺陷') ? 'BUGS' : 'REDLINE') + '\\n');
  const files = s.split('=== 文件 ').slice(1).map(b => ({ file: b.split(' 第 ')[0], issues: [] }));
  console.log(JSON.stringify({ files }));
});`);
    const cmd = `"${process.execPath}" "${fake}"`;
    assert.equal(run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]).status, 0);
    assert.equal(run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]).status, 0);
    assert.equal(run('agent-scan.mjs', [dir, '--bugs', '--cmd', cmd, '--cache', cache]).status, 0);
    assert.equal(run('agent-scan.mjs', [dir, '--bugs', '--cmd', cmd, '--cache', cache]).status, 0);
    const seen = (await readFile(prompts, 'utf8')).trim().split('\n');
    assert.deepEqual(seen, ['REDLINE', 'BUGS'], '默认与 --bugs 提示词和缓存各走各的');

    // 默认 4 类红线模式复用旧版更严格的 agent-scan-2 缓存，并自动过滤掉其中的 [缺陷] 条目
    const { createHash } = await import('node:crypto');
    const raw = 'export const y = 2;\n';
    await writeFile(path.join(dir, 'b.js'), raw);
    const oldKey = createHash('sha256').update(['agent-scan-2', 'claude', 'sonnet', 'b.js', 0, raw].join('\0')).digest('hex');
    const c = JSON.parse(await readFile(cache, 'utf8'));
    c[oldKey] = { file: 'b.js', issues: [{ line: 1, kind: '缺陷', text: 'y', why: '边缘 bug' }] };
    await writeFile(cache, JSON.stringify(c));
    const reused = run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]);
    assert.equal(reused.status, 0, '旧版缓存里的 [缺陷] 被过滤，b.js 复用缓存不重问且通过');
    assert.match(reused.stdout, /这次问了 0 段/);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('历史扫描：删掉的文件、提交说明、作者、标签里的私人信息都查得到；短词不在颜色值里乱中；允许的作者放过', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-histscan-'));
  try {
    const repo = path.join(top, 'r'), words = path.join(top, 'words.txt');
    await mkdir(repo);
    const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@users.noreply.github.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@users.noreply.github.com' } });
    git('init', '-q');
    await writeFile(words, 'zhaoming\nE5E\n');
    await writeFile(path.join(repo, 'a.css'), 'a { color: #e5e5ea; }\n');
    git('add', '.'); git('commit', '-qm', '第一版');
    const ok = run('history-scan.mjs', [repo, '--words', words, '--allow-author', 'dev <dev@users.noreply.github.com>']);
    assert.equal(ok.status, 0, ok.stdout);
    await writeFile(path.join(repo, 'old.txt'), 'path /x/zhaoming/y\n');
    git('add', '.'); git('commit', '-qm', '加了');
    git('rm', '-q', 'old.txt'); git('commit', '-qm', '删掉');
    git('tag', '-a', 'v1', '-m', 'v1');
    const bad = run('history-scan.mjs', [repo, '--words', words, '--allow-author', 'dev <dev@users.noreply.github.com>']);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /old\.txt @\w+:1 私人词「z\*{6}g」/, '删掉的文件也在历史里');
    assert.doesNotMatch(bad.stdout, /zhaoming/, '私人词打码');
    assert.doesNotMatch(bad.stdout, /a\.css/, '短词不在颜色值里乱中');
    const author = run('history-scan.mjs', [repo, '--words', words]);
    assert.doesNotMatch(author.stdout, /作者/, 'noreply 地址本身不算私人信息');
    git('tag', '-a', 'v2', '-m', '给 zhaoming 的版本');
    await writeFile(path.join(repo, 'zhaoming.txt'), 'x\n');
    git('add', '.'); git('commit', '-qm', '名字里带');
    const named = run('history-scan.mjs', [repo, '--words', words, '--allow-author', 'dev <dev@users.noreply.github.com>']);
    assert.match(named.stdout, /标签说明 v2:1 私人词/);
    assert.match(named.stdout, /文件名 z\*{6}g\.txt 私人词/);
    assert.doesNotMatch(named.stdout, /zhaoming/, '路径里的私人词也打码');
    assert.equal(run('leak-scan.mjs', [repo]).status, 2, '没给私人词表不能报 0 处');
    // 假邮箱运行时拼出来：写成字面量的话，这个测试文件自己就会被导出测试和历史扫描当成带了个人邮箱
    git('commit', '-q', '--allow-empty', '-m', '再来', '--author', `Zhaoming <zhaoming@${'gmail'}.com>`);
    const who = run('history-scan.mjs', [repo, '--words', words, '--allow-author', 'dev <dev@users.noreply.github.com>']);
    assert.match(who.stdout, /作者:1 个人邮箱/);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('私人词紧挨着转义（\\n、\\u0020）或 URL 编码（%20）也扫得到；颜色值、长单词里的不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-leakedge-'));
  try {
    const dir = path.join(top, 'repo'), words = path.join(top, 'words.txt');
    await mkdir(dir);
    await writeFile(words, 'E5E\n');
    await writeFile(path.join(dir, 'a.mjs'), "write(f, 'x\\nE5E\\n');\n");
    await writeFile(path.join(dir, 'b.txt'), 'https://x.test/?q=%20E5E\n');
    await writeFile(path.join(dir, 'c.js'), "const s = '\\u0020E5E';\n");
    await writeFile(path.join(dir, 'ok.css'), 'a { color: #e5e5ea; } .xE5E { }\n');
    const r = run('leak-scan.mjs', [dir, '--words', words]);
    for (const f of ['a.mjs', 'b.txt', 'c.js']) assert.match(r.stdout, new RegExp(f.replace('.', '\\.')), `${f} 没扫出来：${r.stdout}`);
    assert.doesNotMatch(r.stdout, /ok\.css/);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('私人词：构建产物、点开头的文件、文件名里的都扫得到；二进制内容不扫，仓库里 Git 忽略的不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-leakscope-'));
  try {
    const dir = path.join(top, 'repo'), words = path.join(top, 'words.txt');
    await mkdir(path.join(dir, 'app', 'dist'), { recursive: true });
    await writeFile(words, '王小明\n');
    await writeFile(path.join(dir, 'app', 'dist', 'index.html'), `${'x'.repeat(5000)}王小明\n`);
    await writeFile(path.join(dir, '.npmrc'), '王小明\n');
    await writeFile(path.join(dir, '王小明.png'), Buffer.from([0x89, 0, 1]));
    await writeFile(path.join(dir, 'logo.png'), Buffer.concat([Buffer.from([0x89, 0, 1]), Buffer.from('王小明')]));
    await writeFile(path.join(dir, 'local.txt'), '王小明\n');
    await writeFile(path.join(dir, '.gitignore'), 'local.txt\n');
    const plain = run('leak-scan.mjs', [dir, '--words', words]);
    assert.equal(plain.status, 1);
    for (const f of ['app/dist/index.html:1', '.npmrc:1', '王小明.png', 'local.txt:1']) assert.ok(plain.stdout.replaceAll('\\', '/').includes(` ${f}`), `${f}：${plain.stdout}`);
    assert.doesNotMatch(plain.stdout, /logo\.png/);
    execFileSync('git', ['init', '-q', dir]);
    const repo = run('leak-scan.mjs', [dir, '--words', words]);
    assert.match(repo.stdout, /\.npmrc:1/);
    assert.doesNotMatch(repo.stdout, /local\.txt/, '不会发出去的不算');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('逐文件 Agent 扫描：漏答的文件只重问它，还漏就算没扫成、不进缓存；很长的行拆开整行都问到', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agentscan-miss-'));
  try {
    const dir = path.join(top, 'repo'), cache = path.join(top, 'cache.json'), log = path.join(top, 'log'), fake = path.join(top, 'fake.cjs');
    await mkdir(dir);
    await writeFile(path.join(dir, 'a.js'), 'ok\n');
    await writeFile(path.join(dir, 'b.js'), 'ok\n');
    await writeFile(fake, `
const fs = require('fs');
let s = ''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => {
  const blocks = s.split('=== 文件 ').slice(1), names = blocks.map(b => b.split(' 第 ')[0]);
  fs.appendFileSync(${JSON.stringify(log)}, names.filter(n => n !== '<路径>').join(',') + '\\n');
  console.log(JSON.stringify({ files: blocks.filter(b => !b.startsWith('b.js')).map(b => ({ file: b.split(' 第 ')[0], issues: b.split('\\n').filter(l => l.includes('王小明')).map(l => ({ line: Number(l.split('\\t')[0]), kind: '个人信息', text: '王小明', why: '真人' })) })) }));
});`);
    const cmd = `"${process.execPath}" "${fake}"`;
    const r = run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stdout, /没扫成 b\.js/);
    assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['a.js,b.js', 'b.js']);
    assert.deepEqual(Object.values(JSON.parse(await readFile(cache, 'utf8'))).map(x => x.file), ['a.js']);

    await rm(path.join(dir, 'b.js'));
    await writeFile(path.join(dir, 'min.js'), `// 头\n${'x'.repeat(70000)}王小明${'y'.repeat(3000)}\n尾\n`);
    const long = run('agent-scan.mjs', [dir, '--cmd', cmd, '--cache', cache]);
    assert.equal(long.status, 1, long.stdout + long.stderr);
    assert.match(long.stdout, /min\.js:2 \[个人信息\]/);
  } finally { await rm(top, { recursive: true, force: true }); }
});
