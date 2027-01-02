// 导出测试的文件级检查（bin/export-review.mjs 用）：审的是导出到本机的那一份，只看会发出去的文件
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renameRetrySync } from '../lib/portable.mjs';

// 导出目录变成自己的 Git 仓库：不然 Git 往上找到外面的总仓库，用它的 .gitignore，盖住公开仓库自己缺的规则
export function ownRepo(dir) {
  if (!existsSync(path.join(dir, '.git'))) execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true });
}

// 会发出去的文件（相对仓库根，用 /）：有 .git 的按 Git 算（跟踪的加没忽略的新文件），没有的整个目录走一遍（跳过 .git）
export function publishFiles(dir) {
  if (existsSync(path.join(dir, '.git'))) {
    const out = execFileSync('git', ['-C', dir, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true });
    return out.split('\0').filter(Boolean).filter(f => lstatSync(path.join(dir, f), { throwIfNoEntry: false }));   // 指向不存在的地方的软链也会发出去
  }
  const files = [];
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (!rel && e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else files.push(r);
    }
  };
  walk(dir, '');
  return files;
}

// 钥匙类文件名：令牌、私钥、签名钥匙、口令、.env
const KEY = /(^|[-_.])(access-)?token(s)?(\.json)?$|(^|[-_])key$|\.(keystore|jks|p12|pfx|pem|key)$|^id_(rsa|ed25519|ecdsa)$|^\.env(\..+)?$|keystore\.pass$|^browser-extension-token$|^client_secret.*\.json$/i;
// 数据库、视频原片、大模型
const DATA = /\.(sqlite3?|db|sqlite3?-(wal|shm)|mp4|mov|mkv|m4v|avi|gguf|safetensors|ckpt|onnx)$/i;
// 个人数据、本机运行态、签名钥匙所在的目录（只有占位的 .gitkeep 可以带）
const DIRS = /(^|\/)(\.catbox|\.local|runtime|signing|node_modules|\.worktrees)\//;
export const MAX_BYTES = 5 << 20;

// 不该发出去的文件：回 [{ file, why }]
export function badFiles(dir, files) {
  const out = [];
  for (const f of files) {
    const name = f.split('/').pop();
    let why = '';
    if (DIRS.test(f) && name !== '.gitkeep') why = '个人数据或本机运行态目录';
    else if (KEY.test(name)) why = '钥匙类文件';
    else if (DATA.test(name)) why = '数据库、视频或模型';
    else {
      try { const st = lstatSync(path.join(dir, f)); if (!st.isSymbolicLink() && statSync(path.join(dir, f)).size > MAX_BYTES) why = '超过 5 MB'; } catch { /* 文件没了 */ }
    }
    if (why) out.push({ file: f, why });
  }
  return out;
}

// gitleaks 的结果去掉压缩过的第三方代码里的误报（generic-api-key 在一行几千字的 vendor 文件里常把变量名当密钥）
export function realLeaks(list, publish) {
  const keep = new Set(publish);
  return (Array.isArray(list) ? list : []).filter(x => {
    const f = String(x.File || '').split(path.sep).join('/');
    const rel = [...keep].find(p => f === p || f.endsWith(`/${p}`));
    if (!rel) return false;
    if (x.RuleID === 'generic-api-key' && /(^|\/)vendor\/|\.min\.js$/.test(rel)) return false;
    return true;
  }).map(x => ({ file: String(x.File), line: x.StartLine, rule: x.RuleID }));
}

// 导出目录相对上次发布提交（origin/main 或 HEAD）是否有改动：不是 Git 仓库、还没有 HEAD、正在合并、本地领先 origin/main 或工作区有变动都算有改动
export function hasRepoChanges(dir) {
  if (!existsSync(path.join(dir, '.git'))) return true;
  if (existsSync(path.join(dir, '.git', 'MERGE_HEAD'))) return true;
  try {
    execFileSync('git', ['-C', dir, 'rev-parse', '--verify', '-q', 'HEAD'], { stdio: 'ignore', windowsHide: true });
  } catch { return true; }
  try {
    const out = execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    if (out.trim().length > 0) return true;
    const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    const orig = execFileSync('git', ['-C', dir, 'rev-parse', '--verify', '-q', 'origin/main'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    if (orig && head !== orig) return true;
    return false;
  } catch { return false; }
}

// 挑出需要跑自测的仓库：默认只测有改动的，all=true 时全测
export function selectTestRepos(repos, dirOf, { all = false } = {}) {
  if (all) return { changed: [...repos], skipped: [] };
  const changed = [], skipped = [];
  for (const r of repos) (hasRepoChanges(dirOf(r)) ? changed : skipped).push(r);
  return { changed, skipped };
}

// 按仓库内容指纹过滤：同指纹已测过的直接跳过（--all-tests 强制全测）
export function filterByStamp(repos, stamps, passed = {}, { all = false } = {}) {
  if (all) return { todo: [...repos], reused: [] };
  const todo = [], reused = [];
  for (const r of repos) {
    if (stamps[r] && stamps[r] === passed[r]) reused.push(r);
    else todo.push(r);
  }
  return { todo, reused };
}

export function readExportCache(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return { tests: { ...(j?.tests || {}) }, windows: { ...(j?.windows || {}) } };
  } catch { return { tests: {}, windows: {} }; }
}

export function writeExportCache(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try { writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`); renameRetrySync(temp, file); }
  finally { rmSync(temp, { force: true }); }
}
