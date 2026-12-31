// 对话档案：平台自己记的对话，按项目按月分块；没变的不重写、在跑的最后一条先不记、贴的文件一起存。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createArchive, monthOf } from '../lib/agent/archive.mjs';
import { parseCodexLog } from '../lib/agent/transcript.mjs';

const run = promisify(execFile);
const rows = async f => (await readFile(f, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l));

test('对话档案：按月追加、去重、贴的文件一起存', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'arch-'));
  try {
    const dir = path.join(root, 'archive');
    const pic = path.join(root, 'uploads', 'p1.png');
    await mkdir(path.dirname(pic), { recursive: true });
    await writeFile(pic, 'PNG');
    const nov = Date.parse('2026-11-20T10:00:00'), dec = Date.parse('2026-12-02T10:00:00');
    const a = createArchive({ dir, uploadsDir: path.join(root, 'uploads') });
    const items = [
      { k: 'me', text: `看这个（贴了一张图：${pic}）`, at: nov },
      { k: 'ai', text: '好的', at: nov + 1 },
      { k: 'me', text: '十二月了', at: dec },
      { k: 'ai', text: '还在写', at: dec + 1 },
    ];
    assert.equal(await a.append('life/trip', items, { agent: 'claude', native: 'n1', running: true }), 3, '在跑的最后一条先不记');
    const novFile = path.join(dir, 'life__trip', '2026-11', 'talk.jsonl');
    const decFile = path.join(dir, 'life__trip', '2026-12', 'talk.jsonl');
    const first = await rows(novFile);
    assert.deepEqual(first.map(x => [x.k, x.seg, x.agent]), [['me', 'claude:n1', 'claude'], ['ai', 'claude:n1', 'claude']]);
    assert.deepEqual(first[0].files, ['files/p1.png']);
    assert.equal(await readFile(path.join(dir, 'life__trip', '2026-11', 'files', 'p1.png'), 'utf8'), 'PNG');
    items[3].text = '写完了';
    assert.equal(await a.append('life/trip', items, { agent: 'claude', native: 'n1' }), 1, '记过没变的跳过');
    assert.equal(await createArchive({ dir }).append('life/trip', items, { agent: 'claude', native: 'n1' }), 0, '重开也认得记过的');
    items[3].text = '写完了，改了一处';
    assert.equal(await a.append('life/trip', items, {}), 1, '内容变了再记一行');
    const decRows = await rows(decFile);
    assert.deepEqual(decRows.map(x => x.text), ['十二月了', '写完了', '写完了，改了一处']);

    assert.equal(monthOf(dec), '2026-12');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Codex 记录转成条目：去掉环境说明，工具连着的并一组', () => {
  const l = (payload, t = '2026-12-01T00:00:00Z') => JSON.stringify({ timestamp: t, type: 'response_item', payload });
  const items = parseCodexLog([
    l({ type: 'message', role: 'developer', content: [{ text: '规则' }] }),
    l({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] }),
    l({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '帮我查一下' }] }),
    l({ type: 'function_call', name: 'shell' }),
    l({ type: 'custom_tool_call', name: 'apply_patch' }),
    l({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '查好了' }] }),
    'not json',
  ]);
  assert.deepEqual(items.map(x => [x.k, x.text || x.list.join(',')]), [['me', '帮我查一下'], ['tools', 'shell,apply_patch'], ['ai', '查好了']]);
  assert.equal(items[0].at, Date.parse('2026-12-01T00:00:00Z'));
});

test('旧记录转进档案：chat-cache 和拷下来的 Claude 原始记录，转完可删原始记录', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'arch-imp-'));
  try {
    const home = path.join(root, 'runtime');
    const raw = path.join(home, 'archive', 'p1', 'claude');
    await mkdir(raw, { recursive: true });
    await writeFile(path.join(raw, 'n0.jsonl'), [
      JSON.stringify({ type: 'user', timestamp: '2026-10-03T00:00:00Z', message: { role: 'user', content: '十月的话' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-10-03T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: '十月的答' }] } }),
    ].join('\n'));
    await writeFile(path.join(home, 'archive', 'p1', 'index.json'), JSON.stringify([{ agent: 'claude', native: 'n0', files: ['n0.jsonl'] }, { agent: 'antigravity', native: 'g', files: ['g.db'] }]));
    await mkdir(path.join(home, 'run', 'chat-cache'), { recursive: true });
    await writeFile(path.join(home, 'run', 'chat-cache', 'p1.json'), JSON.stringify({ agent: 'goose', native: 'gs', items: [{ k: 'me', text: '本地模型', at: Date.parse('2026-12-05T00:00:00Z') }] }));
    const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'archive-import.mjs');
    const { stdout } = await run(process.execPath, [bin, home, '--drop-raw']);
    assert.match(stdout, /2 段/);
    const oct = await rows(path.join(home, 'archive', 'p1', '2026-10', 'talk.jsonl'));
    assert.deepEqual(oct.map(x => [x.agent, x.k, x.text]), [['claude', 'me', '十月的话'], ['claude', 'ai', '十月的答']]);
    const decRows = await rows(path.join(home, 'archive', 'p1', '2026-12', 'talk.jsonl'));
    assert.deepEqual(decRows.map(x => [x.agent, x.text]), [['goose', '本地模型']]);
    assert.ok(!existsSync(raw) && !existsSync(path.join(home, 'archive', 'p1', 'index.json')), '原始记录删掉');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('对话档案跟着对话走：给了对话目录就记在它的 .catbox/history/，没给的记在档案目录', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'arch-home-'));
  try {
    const dir = path.join(root, 'archive'), life = path.join(root, 'chats', 'life');
    await mkdir(life, { recursive: true });
    const at = Date.parse('2026-12-02T10:00:00'), a = createArchive({ dir });
    await a.append('gone', [{ k: 'me', text: '没了的对话', at }]);
    await a.append('life', [{ k: 'me', text: '在的对话', at }], { home: life });
    assert.ok(existsSync(path.join(dir, 'gone', monthOf(at), 'talk.jsonl')));
    assert.ok(existsSync(path.join(life, '.catbox', 'history', monthOf(at), 'talk.jsonl')));
    assert.deepEqual((await a.recent('life', { home: life })).map(x => x.text), ['在的对话']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('对话档案：同一时刻的几条不互相顶掉、不越记越多，以前重复记的行打开时去掉', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'arch-same-'));
  try {
    const dir = path.join(root, 'archive'), at = Date.parse('2026-12-03T10:00:00');
    const file = path.join(dir, 'x', '2026-12', 'talk.jsonl');
    // 以前留下的：同一行记了三遍
    const old = JSON.stringify({ key: 'me|1', h: 'h', seg: 'claude:n0', agent: 'claude', k: 'me', at: 1, text: '旧的' });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${old}\n${old}\n${old}\n`);
    const a = createArchive({ dir, uploadsDir: path.join(root, 'uploads') });
    const items = [{ k: 'ai', text: '第一条', at }, { k: 'ai', text: '第二条', at }, { k: 'ai', text: '第三条', at }];
    assert.equal(await a.append('x', items, { agent: 'claude', native: 'n1' }), 3);
    for (let i = 0; i < 5; i++) assert.equal(await a.append('x', items, { agent: 'claude', native: 'n1' }), 0, '没变的不再记');
    const got = await rows(file);
    assert.deepEqual(got.map(x => x.text), ['旧的', '第一条', '第二条', '第三条'], '旧的重复行去掉，同一时刻的三条都在');
    assert.equal(new Set(got.map(x => x.key)).size, 4, '各有各的编号');
    // 换个进程重新读也一样
    assert.equal(await createArchive({ dir }).append('x', items, { agent: 'claude', native: 'n1' }), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('对话档案：贴文件只拷指定 uploadsDir 或本对话目录内的普通文件，拒绝别处 uploads、符号链接和密钥文件', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'arch-keep-'));
  try {
    const dir = path.join(root, 'archive'), home = path.join(root, 'chat'), uploads = path.join(root, 'uploads');
    const fakeUploads = path.join(root, 'other', 'uploads');
    const secret = path.join(root, 'secret.txt'), fakeUp = path.join(fakeUploads, 'fake.txt');
    const okUp = path.join(uploads, 'a.txt'), okOwn = path.join(home, 'b.txt');
    const localFile = path.join(home, '.local', 'cache.txt');
    const envFile = path.join(home, '.env'), tokenFile = path.join(home, 'tokens.json'), pemFile = path.join(home, 'priv.pem');
    const symFile = path.join(home, 'link.txt'), symUp = path.join(uploads, 'up-link.txt');
    await mkdir(home, { recursive: true });
    await mkdir(uploads, { recursive: true });
    await mkdir(fakeUploads, { recursive: true });
    await mkdir(path.dirname(localFile), { recursive: true });
    await writeFile(secret, 'TOPSECRET');
    await writeFile(fakeUp, 'FAKEUP');
    await writeFile(okUp, 'UP');
    await writeFile(okOwn, 'OWN');
    await writeFile(localFile, 'LOCAL');
    await writeFile(envFile, 'SECRET=1');
    await writeFile(tokenFile, '{"token":"x"}');
    await writeFile(pemFile, '-----BEGIN ' + 'PRIVATE KEY-----');
    await symlink(secret, symFile);
    await symlink(secret, symUp);
    const a = createArchive({ dir, uploadsDir: uploads }), at = Date.parse('2026-12-03T10:00:00');
    await a.append('c1', [{
      k: 'me',
      at,
      text: [
        '看',
        `（贴了一个文件：${secret}）`,
        `（贴了一个文件：${fakeUp}）`,
        `（贴了一个文件：${okUp}）`,
        `（贴了一个文件：${okOwn}）`,
        `（贴了一个文件：${localFile}）`,
        `（贴了一个文件：${envFile}）`,
        `（贴了一个文件：${tokenFile}）`,
        `（贴了一个文件：${pemFile}）`,
        `（贴了一个文件：${symFile}）`,
        `（贴了一个文件：${symUp}）`,
      ].join('\n'),
    }], { home });
    const filesDir = path.join(home, '.catbox', 'history', '2026-12', 'files');
    assert.equal(existsSync(path.join(filesDir, 'secret.txt')), false, '目录外文件不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'fake.txt')), false, '非平台 uploadsDir 下同名 uploads 目录不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'cache.txt')), false, '对话内 .local/ 不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, '.env')), false, '对话内 .env 不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'tokens.json')), false, '对话内 tokens.json 不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'priv.pem')), false, '对话内密钥文件不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'link.txt')), false, '对话内符号链接不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'up-link.txt')), false, 'uploadsDir 内符号链接不得拷进归档');
    assert.equal(existsSync(path.join(filesDir, 'a.txt')), true, 'uploadsDir 里的普通文件正常归档');
    assert.equal(existsSync(path.join(filesDir, 'b.txt')), true, '本对话目录里的普通文件正常归档');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('talk.jsonl 末尾有不带换行的半截坏行时，追加新消息先补换行不粘连丢失', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'arch-trunc-'));
  try {
    const dir = path.join(root, 'archive'), at1 = Date.parse('2026-12-03T10:00:00'), at2 = at1 + 5000;
    const file = path.join(dir, 'c1', '2026-12', 'talk.jsonl');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ key: `me|${at1}`, h: 'h1', seg: 'claude:n0', agent: 'claude', k: 'me', at: at1, text: '第一句' })}\n{"k":"ai","text":"截断`);
    const a = createArchive({ dir });
    assert.equal(await a.append('c1', [{ k: 'me', text: '追加的新消息', at: at2 }], { agent: 'claude', native: 'n1' }), 1);
    const items = await createArchive({ dir }).recent('c1');
    assert.deepEqual(items.map(x => x.text), ['第一句', '追加的新消息']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
