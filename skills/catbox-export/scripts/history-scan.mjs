#!/usr/bin/env node
// 查一个 Git 仓库的全部历史（所有分支、标签、每个提交里出现过的每个文件版本，加提交说明和作者信息）有没有带出个人信息和密钥。
// 公开之前跑：现在的文件干净不等于历史干净，早先提交过又删掉的照样在历史里。
// 用法：node history-scan.mjs <仓库目录（可以是 --mirror 克隆的裸仓库）> --words <私人词.txt> [--ignore <白名单.txt>] [--allow-author <名字或邮箱>]...
// 退出码：有命中 1，干净 0。命中只打出位置和打码后的片段，不把私人词原样打出来。
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const repo = argv.find(a => !a.startsWith('--') && !['--words', '--ignore', '--allow-author'].includes(argv[argv.indexOf(a) - 1]));
const many = k => argv.flatMap((a, i) => (a === k ? [argv[i + 1]] : []));
if (!repo || !many('--words').length) { console.error('用法：node history-scan.mjs <仓库目录> --words <私人词.txt> [--ignore <白名单.txt>] [--allow-author <名字或邮箱>]'); process.exit(2); }
const lines = f => readFileSync(f, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
const words = [...new Set(many('--words').flatMap(lines))];
// 跟 leak-scan 一样：纯英文数字的词要前后不连着字母数字才算，免得短词在颜色值、base64 里乱中
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pats = words.map(w => [w, new RegExp(/^[\x00-\x7f]+$/.test(w) ? `(?<=^|[^A-Za-z0-9]|\\\\[ntrfvb0]|\\\\x[0-9A-Fa-f]{2}|\\\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2})${esc(w)}(?![A-Za-z0-9])` : esc(w), 'i')]);
const ignore = many('--ignore').flatMap(lines);
const allowAuthors = many('--allow-author');
const user = path.basename(homedir());
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '私钥'],
  [/\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z_-]{30,}|xox[abp]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})/, '疑似令牌'],
  [/"(client_secret|refresh_token|access_token)"\s*:\s*"(?!(?:SECRET|TEST|FAKE|DUMMY|EXAMPLE|x{4})[^"]*")[^"]{8,}"/i, '疑似凭据字段'],
  [new RegExp(`/Users/${user}\\b|/home/${user}\\b|[A-Za-z]:(?:\\\\{1,2}|/)Users(?:\\\\{1,2}|/)${user}\\b`, 'i'), '本机用户目录'],
  [/[A-Za-z0-9._%+-]+@(gmail|qq|163|126|outlook|hotmail|icloud)\.com/i, '个人邮箱'],
];
const mask = s => (s.length <= 2 ? '*'.repeat(s.length) : s[0] + '*'.repeat(s.length - 2) + s.at(-1));
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 512 << 20 });
const findings = [];
const check = (where, text) => {
  for (const [i, line] of text.split('\n').entries()) {
    if (ignore.some(x => line.includes(x))) continue;
    for (const [w, re] of pats) if (re.test(line)) findings.push(`${where}:${i + 1} 私人词「${mask(w)}」`);
    for (const [re, what] of RULES) { const m = re.exec(line); if (m) findings.push(`${where}:${i + 1} ${what}「${mask(m[0])}」`); }
  }
};

// 打出来的路径、引用名里有私人词的也打码
const hide = s => pats.reduce((out, [w, re]) => out.replace(new RegExp(re.source, 'gi'), mask(w)), s);
// 1. 作者、提交者、带注释标签的打标签人
const people = git('log', '--all', '--format=%an <%ae>%n%cn <%ce>') + '\n' + git('for-each-ref', 'refs/tags', '--format=%(taggername) %(taggeremail)');
for (const l of new Set(people.split('\n').map(s => s.trim()).filter(Boolean))) {
  if (allowAuthors.some(a => l.includes(a))) continue;
  check('作者', l);
}
// 2. 提交说明
for (const c of git('log', '--all', '--format=%H%x00%B%x01').split('\x01').filter(s => s.trim())) {
  const [hash, body] = c.trim().split('\0');
  check(`提交说明 ${hash.slice(0, 8)}`, body || '');
}
// 带注释标签的说明文字
for (const t of git('for-each-ref', 'refs/tags', '--format=%(objecttype)%00%(refname:short)%00%(contents)%01').split('\x01')) {
  const [type, name, body] = t.replace(/^\n/, '').split('\0');
  if (type === 'tag') check(`标签说明 ${hide(name)}`, body || '');
}
// 文件和目录的名字（删掉的、改过名的都在内）
const names = new Set(git('log', '--all', '-m', '--no-renames', '--name-only', '-z', '--format=').split('\0').map(s => s.replace(/^\n+/, '')).filter(Boolean));
for (const n of names) if (!ignore.some(x => n.includes(x))) for (const [w, re] of pats) if (re.test(n)) findings.push(`文件名 ${hide(n)} 私人词「${mask(w)}」`);
// 3. 历史里出现过的每个文件版本（同一份内容只查一次）
const paths = new Map();
for (const l of git('rev-list', '--objects', '--all').split('\n')) {
  const [sha, ...p] = l.split(' ');
  if (sha && p.length) { if (!paths.has(sha)) paths.set(sha, new Set()); paths.get(sha).add(p.join(' ')); }
}
const blobs = git('cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)', '--batch-all-objects').split('\n').map(l => l.split(' ')).filter(x => x[1] === 'blob' && paths.has(x[0]));
const at = sha => `${hide([...paths.get(sha)].join('、'))} @${sha.slice(0, 8)}`;
// 太大的不读内容，但要说出来
const types = blobs.filter(x => Number(x[2]) < 5e6), big = blobs.filter(x => Number(x[2]) >= 5e6);
await new Promise((resolve, reject) => {
  const p = spawn('git', ['-C', repo, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = Buffer.alloc(0), i = 0;
  const want = types.map(t => t[0]);
  p.stdout.on('data', d => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const nl = buf.indexOf(10);
      if (nl < 0) return;
      const [sha, , size] = buf.subarray(0, nl).toString().split(' ');
      const n = Number(size);
      if (buf.length < nl + 1 + n + 1) return;
      const body = buf.subarray(nl + 1, nl + 1 + n);
      buf = buf.subarray(nl + 1 + n + 1);
      if (!body.includes(0)) check(at(sha), body.toString('utf8'));
      if (++i === want.length) p.stdin.end();
    }
  });
  // 中途坏了只查了一部分，不能报干净
  p.on('close', code => (code === 0 && i === want.length ? resolve() : reject(new Error(`git cat-file 没读完（${i}/${want.length}，退出码 ${code}）`)))); p.on('error', reject);
  if (!want.length) { p.stdin.end(); return; }
  p.stdin.end(want.join('\n') + '\n');
});
for (const [sha] of big) console.log(`超过 5MB 没查内容：${at(sha)}`);
const uniq = [...new Set(findings)];
for (const f of uniq) console.log(f);
console.log(uniq.length ? `\n${path.basename(repo)}：历史里有 ${uniq.length} 处要处理` : `${path.basename(repo)}：历史干净（${types.length} 个文件版本、全部提交说明和作者都查过）`);
process.exit(uniq.length ? 1 : 0);
