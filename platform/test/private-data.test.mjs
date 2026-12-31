// 数据分层的门禁：代码仓库里不许有个人信息；钥匙只许放在 runtime/（不进 Git、不进快照、不导出）；发布签名钥匙放总仓库根目录 signing/（进私有仓库、不导出），这里不扫。
// 私人词表和白名单是个人数据，在猫窝的对话文档里；没有这两份（导出的公开版）就跳过第一条。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
// 工作树里没有 chats/：私人词表和对话目录从主目录取（Git 公共目录的上一级）
let home = root;
try { home = path.dirname(path.resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim())); } catch { /* 不是 Git 仓库 */ }
const docs = path.join(home, 'chats', '猫窝', '.catbox', 'docs');
const lines = f => existsSync(f) ? readFileSync(f, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')) : [];

test('Git 跟踪的代码里没有私人词（白名单里的除外）', { skip: (!existsSync(path.join(docs, '私人词.txt')) || !existsSync(path.join(root, '.git'))) && '独立导出的公开版不含私人词清单' }, () => {
  const words = lines(path.join(docs, '私人词.txt')), allow = lines(path.join(docs, '导出白名单.txt'));
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(f => f && existsSync(path.join(root, f)));
  const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pats = words.map(w => [w, new RegExp(/^[\x00-\x7f]+$/.test(w) ? `(?<=^|[^A-Za-z0-9]|\\\\[ntrfvb0]|\\\\x[0-9A-Fa-f]{2}|\\\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2})${esc(w)}(?![A-Za-z0-9])` : esc(w), 'i')]);
  const hits = [];
  for (const f of files) {
    let text; try { text = readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
    if (text.includes('\0')) continue;
    text.split('\n').forEach((line, i) => {
      if (allow.some(a => line.includes(a))) return;
      for (const [w, re] of pats) if (re.test(line)) hits.push(`${f}:${i + 1} 「${w}」`);
    });
  }
  assert.deepEqual(hits, [], '个人信息挪进对话的 .catbox/docs/，代码和技能里只写通用做法');
});

// 钥匙类文件：令牌、私钥、签名钥匙、推流码、.env
const KEY = /(^|[-_.])(access-)?token(s)?(\.json)?$|(^|[-_])key$|\.(keystore|jks|p12|pem|key)$|^id_(rsa|ed25519|ecdsa)$|^\.env(\..+)?$|^browser-extension-token$/i;
const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'site-packages', 'deps', '__pycache__', '.worktrees', 'runtime', 'tools', 'build', 'dist']);
// 对话目录里的 Keynote 演示稿也叫 .key：它是 zip 包，不是私钥
const isZip = p => { try { const fd = openSync(p, 'r'), head = Buffer.alloc(4); try { readSync(fd, head, 0, 4, 0); } finally { closeSync(fd); } return head.equals(Buffer.from([0x50, 0x4b, 3, 4])); } catch { return false; } };
function* walk(dir, chats, depth = 0) {
  if (depth > 12) return;
  let list; try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list) {
    if (e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walk(p, chats, depth + 1); } else if (KEY.test(e.name) && !(chats && /\.key$/i.test(e.name) && isZip(p))) yield path.relative(home, p);
  }
}

test('钥匙只在 runtime/：代码、模板、技能和对话目录里都没有钥匙类文件', () => {
  const found = [...['platform', 'templates', 'skills'].flatMap(d => [...walk(path.join(root, d), false)]), ...walk(path.join(home, 'chats'), true)].filter(f => !f.includes(`${path.sep}test${path.sep}`) && !f.includes(`${path.sep}fixtures${path.sep}`));
  assert.deepEqual(found, [], '钥匙搬进 ~/CatBox/runtime/（不进 Git、不进快照、不导出），程序从那里读');
});

test('对话目录里的 .key：演示稿（zip）放过，私钥照样认出来；代码目录里一律认', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-key-'));
  try {
    writeFileSync(path.join(dir, '演示.key'), Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
    writeFileSync(path.join(dir, 'server.key'), '-----BEGIN ' + 'PRIVATE KEY-----\n');
    const names = chats => [...walk(dir, chats)].map(f => path.basename(f)).sort();
    assert.deepEqual(names(true), ['server.key']);
    assert.deepEqual(names(false), ['server.key', '演示.key']);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('数据库、视频原片、大模型不进 Git：仓库里没有，.gitignore 兜底拦着', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => /\.(sqlite3?|db|mp4|mov|mkv|gguf|safetensors|ckpt)$/i.test(f));
  assert.deepEqual(tracked, []);
  for (const f of ['x/a.sqlite3', 'x/a.db', 'x/a.mp4', 'x/a.mov', 'x/a.gguf']) {
    let ignored = true;
    try { execFileSync('git', ['check-ignore', '-q', '--no-index', f], { cwd: root }); } catch { ignored = false; }
    assert.ok(ignored, `${f} 该被 .gitignore 拦着`);
  }
});
