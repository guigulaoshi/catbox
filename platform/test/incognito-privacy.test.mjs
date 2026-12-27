// 无痕对话隐私增强回归：不撞名的 Claude memory 排除快照（撞名照旧备），彻底删除连同 Agent 附属记录一并清理
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { claudeProjectSlug, excludeArgs, NO_BACKUP_MARK, resticLiteral, snapshotPaths } from '../core/snapshot-plan.mjs';
import { dropAgentFiles } from '../core/agent-files.mjs';
import { createChats } from '../core/chats.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';

test('无痕对话 Claude memory：不撞名的排除出快照，与正常对话撞名的照旧备份', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-incog-mem-'));
  try {
    const root = path.join(top, 'CatBox');
    const home = path.join(top, 'home');
    const chats = path.join(root, 'chats');
    const hiddenOnly = path.join(chats, 'secret-room');
    const normalZh = path.join(chats, '日记');
    const hiddenZh = path.join(chats, '秘密'); // 与「日记」同长中文，Claude 编码后撞成同一 slug
    for (const d of [hiddenOnly, normalZh, hiddenZh]) {
      mkdirSync(path.join(d, '.catbox'), { recursive: true });
      writeFileSync(path.join(d, '.catbox', 'chat.json'), '{"id":"x"}');
    }
    writeFileSync(path.join(hiddenOnly, NO_BACKUP_MARK), '');
    writeFileSync(path.join(hiddenZh, NO_BACKUP_MARK), '');

    const slugHiddenOnly = claudeProjectSlug(hiddenOnly);
    const slugCollided = claudeProjectSlug(normalZh);
    assert.equal(slugCollided, claudeProjectSlug(hiddenZh));

    const memHiddenOnly = path.join(home, '.claude', 'projects', slugHiddenOnly, 'memory');
    const memCollided = path.join(home, '.claude', 'projects', slugCollided, 'memory');
    mkdirSync(memHiddenOnly, { recursive: true });
    mkdirSync(memCollided, { recursive: true });
    writeFileSync(path.join(memHiddenOnly, 'MEMORY.md'), 'secret');
    writeFileSync(path.join(memCollided, 'MEMORY.md'), 'normal');

    const paths = snapshotPaths({ root, home, chatsDir: chats });
    assert.ok(!paths.includes(memHiddenOnly), '不撞名的无痕对话 Claude memory 必须排除');
    assert.ok(paths.includes(memCollided), '与正常对话撞名的 Claude memory 照旧保留备份');
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('归档的对话：记忆在归档前的位置名下，跟无痕对话撞名也照旧备份', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-incog-arch-'));
  try {
    const root = path.join(top, 'CatBox'), home = path.join(top, 'home'), chats = path.join(root, 'chats'), arch = path.join(chats, '.catbox', 'archived');
    const put = (f, text = '') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
    // 归档的「日记」（下面有「甲」）与无痕的「秘密」（下面有「乙」）同长，编码后同名
    put(path.join(chats, '秘密', '.catbox', 'chat.json'), '{"id":"s"}'); put(path.join(chats, '秘密', NO_BACKUP_MARK));
    put(path.join(chats, '密室', '乙', '.catbox', 'chat.json'), '{"id":"k"}'); put(path.join(chats, '密室', '乙', NO_BACKUP_MARK));
    put(path.join(arch, 't1', '日记', '.catbox', 'chat.json'), '{"id":"d"}'); put(path.join(arch, 't1', '日记', '甲', '.catbox', 'chat.json'), '{"id":"j"}');
    const mem = dir => { const d = path.join(home, '.claude', 'projects', claudeProjectSlug(dir), 'memory'); put(path.join(d, 'MEMORY.md'), 'x'); return d; };
    const own = mem(path.join(chats, '日记')), kid = mem(path.join(chats, '日记', '甲'));
    const paths = () => snapshotPaths({ root, home });
    assert.ok(!paths().includes(own) && !paths().includes(kid), '没有归档记录时照无痕的排除');
    put(path.join(arch, 'index.json'), JSON.stringify([{ tid: 't1', id: 'd', from: path.join(chats, '日记'), trashed: path.join(arch, 't1', '日记') }]));
    assert.ok(paths().includes(own) && paths().includes(kid), '归档的连下级都照旧备份');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('无痕对话起 Claude 时关掉自动记忆（自己的、上级是无痕的都算），普通对话不带', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-incog-env-')), KEY = 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', envs = {};
  const driver = opts => { envs[opts.env.CATBOX_EDIT_ID] = opts.env[KEY]; return { kind: 'claude', id: () => 'n', start: async () => {}, history: async () => [], send() {}, close() {} }; };
  const host = createAgentHost({ runtimeDir: path.join(top, 'run'), drivers: { claude: driver }, version: async () => '' });
  try {
    const node = (id, more = {}) => ({ id, name: id, dir: path.join(top, ...id.split('.')), ...more });
    const nodes = [node('plain'), node('hidden', { hidden: true }), node('mark'), node('mark.kid')];
    for (const n of nodes) mkdirSync(n.dir, { recursive: true });
    writeFileSync(path.join(top, 'mark', NO_BACKUP_MARK), '');
    const chats = createChats({ file: path.join(top, 'chats.json'), home: top, agents: { first: async () => ({ id: 'claude', sure: true }), shell: async () => ({ id: 'claude', start: 'claude' }) },
      tree: { find: async id => nodes.find(n => n.id === id), trail: async id => nodes.filter(n => n.id === id || id.startsWith(`${n.id}.`)) } });
    for (const n of nodes) await host.open(n.id, await chats.resolve(n.id));
    assert.deepEqual(envs, { plain: undefined, hidden: '1', mark: '1', 'mark.kid': '1' });
  } finally { host.closeAll(); rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('彻底删除无痕对话：Claude 与 Antigravity 同一会话编号的附属记录一并删除，不误删别的编号', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-incog-drop-'));
  const targetId = '11111111-2222-3333-4444-555555555555';
  const keepId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  try {
    const touch = (rel, dir = false) => {
      const p = path.join(home, rel);
      if (dir) { mkdirSync(p, { recursive: true }); writeFileSync(path.join(p, 'x.txt'), '1'); }
      else { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, '1'); }
      return p;
    };
    const shouldDrop = [
      touch(`.claude/projects/p1/${targetId}.jsonl`),
      touch(`.claude/file-history/${targetId}`, true),
      touch(`.claude/session-env/${targetId}`, true),
      touch(`.claude/tasks/${targetId}`, true),
      touch(`.gemini/antigravity-cli/conversations/${targetId}.pb`),
      touch(`.gemini/antigravity-cli/brain/${targetId}`, true),
      touch(`.gemini/antigravity-cli/annotations/${targetId}.pbtxt`),
    ];
    const shouldKeep = [
      touch(`.claude/projects/p1/${keepId}.jsonl`),
      touch(`.claude/file-history/${keepId}`, true),
      touch(`.gemini/antigravity-cli/brain/${keepId}`, true),
    ];

    const removed = await dropAgentFiles([targetId], { home });
    assert.equal(removed, shouldDrop.length);
    for (const p of shouldDrop) assert.ok(!existsSync(p), `应已删除：${p}`);
    for (const p of shouldKeep) assert.ok(existsSync(p), `不应误删：${p}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('无痕对话漏网的两种：对话总目录是软链（Claude 按真实路径起记忆名）、目录名叫 tools / runtime 的只靠 hidden 标记', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-incog-link-'));
  try {
    const root = path.join(top, 'CatBox'), home = path.join(top, 'home'), realChats = path.join(top, 'elsewhere'), chats = path.join(root, 'chats');
    const put = (f, text = '') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
    put(path.join(realChats, 'x', '.catbox', 'chat.json'), '{"id":"x"}');
    for (const n of ['tools', 'runtime']) put(path.join(realChats, 'x', n, '.catbox', 'chat.json'), '{"id":"y","hidden":true}');
    mkdirSync(root, { recursive: true });
    symlinkSync(realChats, chats, process.platform === 'win32' ? 'junction' : 'dir');
    const mem = path.join(home, '.claude', 'projects', claudeProjectSlug(realpathSync.native(path.join(realChats, 'x', 'tools'))), 'memory');
    put(path.join(mem, 'MEMORY.md'), 'secret');
    assert.ok(!snapshotPaths({ root, home }).includes(mem), '按真实路径起名的记忆也排除');
    const excluded = excludeArgs(root, [realChats]);
    for (const n of ['tools', 'runtime']) assert.ok(excluded.includes(resticLiteral(path.join(realChats, 'x', n))), n);
  } finally { rmSync(top, { recursive: true, force: true }); }
});
