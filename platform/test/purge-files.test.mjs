// 无痕对话彻底删除：各家 Agent 自己存的会话记录只按编号删那几个，别的不动；目录里有文件被占着就留着这一条、说清楚
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropAgentFiles, nativeIds } from '../core/agent-files.mjs';
import { createRecycle } from '../core/recycle.mjs';
import { otherInstance } from '../lib/start-plan.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const id = n => `0000000${n}-1111-4222-8333-444444444444`;

test('会话编号从登记和聊天档案里来；只删这几个编号的文件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-purge-')), put = async p => { await mkdir(path.dirname(path.join(top, p)), { recursive: true }); await writeFile(path.join(top, p), 'x'); };
  try {
    await mkdir(path.join(top, 'chat', '.catbox', 'history', '2026-01'), { recursive: true });
    await writeFile(path.join(top, 'chat', '.catbox', 'history', '2026-01', 'talk.jsonl'), `{"seg":"codex:${id(3)}","k":"me"}\n`);
    const ids = await nativeIds({ natives: { claude: id(1) }, past: [{ natives: { antigravity: id(2) } }] }, path.join(top, 'chat'));
    assert.deepEqual(ids.sort(), [id(1), id(2), id(3)]);
    const mine = [`.claude/projects/-a--/${id(1)}.jsonl`, `.claude/projects/-a--/${id(1)}/sub.json`, `.gemini/antigravity-cli/conversations/${id(2)}.db`, `.codex/sessions/2026/01/02/rollout-x-${id(3)}.jsonl`];
    const others = [`.claude/projects/-a--/${id(9)}.jsonl`, `.codex/sessions/2026/01/02/rollout-x-${id(8)}.jsonl`];
    for (const f of [...mine, ...others]) await put(f);
    await dropAgentFiles([...ids, '', '../..'], { home: top });
    const left = (await readdir(top, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => e.name).sort();
    assert.deepEqual(left, [`${id(9)}.jsonl`, `rollout-x-${id(8)}.jsonl`, 'talk.jsonl'].sort());
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('删不掉的无痕对话：清单里留着、说清原因，能再删', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && '这里用只读目录模拟占用' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-purge-busy-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home); await mkdir(chats); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const post = async (p, b) => { const r = await fetch(`http://127.0.0.1:${box.server.address().port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }); return { code: r.status, ...await r.json() }; };
  const h = (await post('/api/tree/add', { name: '悄悄', hidden: true })).id, dir = (await box.tree.find(h)).dir, locked = path.join(dir, '占着');
  await mkdir(locked); await writeFile(path.join(locked, 'a.txt'), 'x'); await chmod(locked, 0o500);
  try {
    const r = await post('/api/tree/remove', { id: h });
    assert.ok(r.code >= 400); assert.match(r.error, /没删完/);
    assert.ok(await box.tree.find(h), '还在清单里');
    await chmod(locked, 0o700);
    assert.equal((await post('/api/tree/remove', { id: h })).purged, true);
    assert.ok(!await box.tree.find(h));
  } finally { await chmod(locked, 0o700).catch(() => {}); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('在另一套猫窝的对话里跑起停命令：认得出会动到别的那套、什么都不做；指明了端口、外壳调的照常', async () => {
  const api = 'http://127.0.0.1:4999';
  assert.equal(otherInstance({ CATBOX_API: api }, 4500), 4999);
  for (const env of [{}, { CATBOX_API: 'http://127.0.0.1:4500' }, { CATBOX_API: api, CATBOX_PORT: '4510' }, { CATBOX_API: api, CATBOX_FROM_SHELL: '1' }]) assert.equal(otherInstance(env, 4500), 0);
  // 用一个不认识的命令试：把关没了也只会报不认识，碰不到任何服务
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-other-'));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CATBOX_')));
  try {
    const got = await new Promise(r => execFile(process.execPath, [path.join(plat, 'bin', 'start.mjs'), 'nothing'], { env: { ...clean, CATBOX_HOME: home, CATBOX_API: api } }, (e, out, err) => r({ code: e?.code ?? 0, err })));
    assert.equal(got.code, 2);
    assert.match(got.err, /4999/, '在认命令之前就拦下了');
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
});

test('发给 Agent 的说明里，带中文的请求体都从标准输入给（Windows 上写在参数里会乱码），地址用它自己那一套的', () => {
  for (const f of ['../skills/todo/SKILL.md', '../skills/catbox-triage/SKILL.md', 'oss/root/AGENTS.md']) {
    const file = path.join(plat, f);
    if (!existsSync(file)) continue;   // 导出的仓库里没有这几份
    const s = readFileSync(file, 'utf8');
    assert.match(s, /--data-binary @-/, f);
    assert.doesNotMatch(s, /(?<!:-)http:\/\/127\.0\.0\.1:4500\/api/, f);
    assert.doesNotMatch(s, /\s-d '\{/, f);
  }
});

test('无痕对话里有从别的对话拷来的目录：别的对话还在用的会话编号不删；不是装的那一套（试用版）不碰用户目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-purge-copy-')), user = path.join(top, 'user'), logs = path.join(user, '.claude', 'projects', '-a-');
  const dirs = { h: path.join(top, 'h'), keep: path.join(top, 'keep') };
  try {
    await mkdir(logs, { recursive: true });
    for (const n of [1, 2, 3, 4]) await writeFile(path.join(logs, `${id(n)}.jsonl`), 'x');
    const seg = async (dir, ...ns) => { const d = path.join(dir, '.catbox', 'history', '2026-01'); await mkdir(d, { recursive: true }); await writeFile(path.join(d, 'talk.jsonl'), ns.map(n => `{"seg":"claude:${id(n)}"}`).join('\n')); };
    await seg(dirs.h, 1, 2, 3, 4); await seg(dirs.keep, 3);
    const nodes = [{ id: 'h', hidden: true, dir: dirs.h }, { id: 'keep', dir: dirs.keep }];
    const make = ownsAgents => createRecycle({ dir: path.join(top, 'archived'), agentHome: user, ownsAgents, tree: { nodes: async () => nodes, remove: async () => ({ ids: ['h'] }) }, talks: { all: async () => ({ h: { natives: { claude: id(1) } }, keep: { natives: { claude: id(2) } } }), forget: async () => {} } });
    await make(false).put('h');
    assert.equal((await readdir(logs)).length, 4, '试用版：一个不动');
    await make(true).put('h');
    assert.deepEqual((await readdir(logs)).sort(), [`${id(2)}.jsonl`, `${id(3)}.jsonl`], '登记里的、档案里的都算在用');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('彻底删除的无痕对话目录本身是软链：只删链接，指着的东西不动', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-purge-link-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), outside = path.join(top, 'outside');
  await mkdir(home); await mkdir(chats); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const post = async (p, b) => { const r = await fetch(`http://127.0.0.1:${box.server.address().port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }); return r.json(); };
  try {
    const h = (await post('/api/tree/add', { name: '悄悄', hidden: true })).id, dir = (await box.tree.find(h)).dir;
    await renameRetry(dir, outside); await writeFile(path.join(outside, 'keep.txt'), 'x');
    await symlink(outside, dir, 'junction');
    assert.equal((await post('/api/tree/remove', { id: h })).purged, true);
    assert.equal(existsSync(path.join(outside, 'keep.txt')), true);
    assert.equal(existsSync(dir), false);
  } finally { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('彻底删除无痕对话：被篡改的 uid（如 .. 或 ../..）绝不越界删除 runtime 目录外的文件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-purge-safe-')), home = path.join(top, 'runtime'), keep = path.join(home, 'keep.txt');
  await mkdir(path.join(home, 'uploads'), { recursive: true });
  await mkdir(path.join(home, 'handoffs'), { recursive: true });
  await mkdir(path.join(home, 'schedules'), { recursive: true });
  await writeFile(keep, 'safe');
  try {
    for (const badUid of ['..', '../..', 'a/../../keep.txt', '..\\..']) {
      const nodes = [{ id: 'h', uid: badUid, hidden: true, dir: path.join(top, 'h') }];
      const bin = createRecycle({ home, dir: path.join(top, 'archived'), tree: { nodes: async () => nodes, remove: async () => ({ ids: ['h'] }) }, talks: { all: async () => ({}), forget: async () => {} } });
      await bin.put('h');
      assert.equal(existsSync(keep), true, `uid=${badUid} 不得删到 runtime 根目录`);
    }
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
