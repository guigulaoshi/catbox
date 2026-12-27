// 数据分层：个人数据从 runtime/ 搬到对话目录的 .catbox/；快照不带 runtime/ 和 .local/，.local 里声明要留的拷进 .catbox/keep/ 一起备。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { BACKED_UP, MOVED, movePersonal, settingFile, SETTINGS } from '../core/personal.mjs';
import { excludeArgs, externalRootDirs, keepCopies, resticLiteral, restoreKeeps, snapshotPaths } from '../core/snapshot-plan.mjs';

const put = (f, text = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };

test('个人数据搬出 runtime、老名字改新名：对话清单、归档的对话（trash→archived）、没了的对话的聊天记录（archive→history）搬进 chats/.catbox；目标已有的不覆盖；钥匙和运行态留在 runtime', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-'));
  try {
    const home = path.join(top, 'runtime'), data = path.join(top, 'chats', '.catbox');
    put(path.join(home, 'roots.json'), '[{"id":"a"}]');
    put(path.join(home, 'trash', 'index.json'), '[{"tid":"k1"}]'); put(path.join(home, 'trash', 'k1', 'a.md'));
    put(path.join(home, 'archive', 'gone', '2026-01', 'talk.jsonl'));
    put(path.join(home, 'devices.json'), '{}'); put(path.join(home, 'connections', 'google', 'token.json'));
    put(path.join(data, 'archive', 'old', '2025-01', 'talk.jsonl'));
    put(path.join(data, 'trash', 'index.json'), '[{"tid":"k2"}]'); put(path.join(data, 'trash', 'k2', 'b.md'));
    const moved = await movePersonal(home, data, () => {});
    assert.ok(moved.includes('roots.json') && moved.length > 1, moved.join(','));
    assert.equal(readFileSync(path.join(data, 'roots.json'), 'utf8'), '[{"id":"a"}]');
    assert.ok(existsSync(path.join(data, 'archived', 'k1', 'a.md')) && existsSync(path.join(data, 'archived', 'k2', 'b.md')));
    assert.deepEqual(JSON.parse(readFileSync(path.join(data, 'archived', 'index.json'), 'utf8')).map(x => x.tid).sort(), ['k1', 'k2'], '两边的归档索引合在一起');
    assert.ok(existsSync(path.join(data, 'history', 'gone', '2026-01', 'talk.jsonl')) && existsSync(path.join(data, 'history', 'old')));
    for (const old of ['trash', 'archive']) assert.ok(!existsSync(path.join(data, old)) && !existsSync(path.join(home, old)), `老名字 ${old} 不留`);
    assert.ok(!existsSync(path.join(home, 'roots.json')));
    assert.ok(existsSync(path.join(home, 'devices.json')) && existsSync(path.join(home, 'connections', 'google', 'token.json')), '钥匙和运行态不动');
    assert.deepEqual(await movePersonal(home, data, () => {}), [], '再起一次什么都不搬');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('试用版和测试（运行目录就是个人数据目录）也把老名字改成新名', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-same-'));
  try {
    put(path.join(top, 'trash', 'k1', 'a.md')); put(path.join(top, 'archive', 'x', '2026-01', 'talk.jsonl'));
    await movePersonal(top, top, () => {});
    assert.ok(existsSync(path.join(top, 'archived', 'k1', 'a.md')) && existsSync(path.join(top, 'history', 'x')));
    assert.ok(!existsSync(path.join(top, 'trash')) && !existsSync(path.join(top, 'archive')));
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('用户选的设置（皮肤语言、Agent 设置、置顶）从 runtime 拷进个人数据目录再删旧的：可重复跑，两边都有时不覆盖，拷不成旧份还在；钥匙、登录态、会话编号、配对不跟着挪', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-set-'));
  try {
    const home = path.join(top, 'runtime'), data = path.join(top, 'chats', '.catbox'), text = f => readFileSync(f, 'utf8');
    const old = { 'theme.json': '{"mode":"dark","lang":"en"}', 'agents.json': '{"hiddenModels":["claude:haiku"]}', 'pins.json': '{"ids":["a"]}' };
    assert.deepEqual(Object.keys(old).sort(), [...SETTINGS].sort());
    for (const [n, v] of Object.entries(old)) put(path.join(home, n), v);
    const stay = ['chats.json', 'devices.json', 'seen.json', 'browser-extension-token', 'connections/google/tokens.json', 'run/term.json', 'tls/key.pem'];
    for (const n of stay) put(path.join(home, n), 'mine');
    assert.equal(settingFile(home, data, 'theme.json'), path.join(home, 'theme.json'), '没搬之前还读得到');
    assert.deepEqual((await movePersonal(home, data, () => {})).sort(), Object.keys(old).sort());
    for (const [n, v] of Object.entries(old)) { assert.equal(text(path.join(data, n)), v); assert.ok(!existsSync(path.join(home, n))); }
    for (const n of stay) assert.ok(existsSync(path.join(home, n)) && !existsSync(path.join(data, n)), `${n} 留在 runtime`);
    assert.deepEqual(await movePersonal(home, data, () => {}), [], '再起一次什么都不搬');
    // 新电脑装的时候写过一份、又从备份恢复了：用恢复回来的，旧份不删
    rmSync(path.join(home, MOVED));   // 新电脑没搬过
    put(path.join(home, 'theme.json'), '{"lang":"zh"}');
    const said = [];
    await movePersonal(home, data, l => said.push(l));
    assert.equal(text(path.join(data, 'theme.json')), old['theme.json']);
    assert.ok(existsSync(path.join(home, 'theme.json')) && said.length === 1);
    assert.equal(settingFile(home, data, 'theme.json'), path.join(data, 'theme.json'));
    // 拷不成（那个位置读不出内容）：旧份原样留着，别的照搬，不留半截
    const bad = path.join(top, 'bad'), to = path.join(top, 'to');
    mkdirSync(path.join(bad, 'theme.json'), { recursive: true }); put(path.join(bad, 'pins.json'), '{"ids":[]}');
    assert.deepEqual(await movePersonal(bad, to, () => {}), ['pins.json']);
    assert.ok(existsSync(path.join(bad, 'theme.json')));
    assert.deepEqual(readdirSync(to), ['pins.json']);
    for (const n of SETTINGS) assert.ok(BACKED_UP.includes(n), `${n} 进快照`);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('退回旧版用过一阵再升回来：旧版那阵子改的并进来，旧版没写的照原来；断在哪一步都不丢；两份一起起来也一样', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-back-'));
  try {
    const home = path.join(top, 'runtime'), data = path.join(top, 'chats', '.catbox'), json = n => JSON.parse(readFileSync(path.join(data, n), 'utf8'));
    put(path.join(home, 'theme.json'), '{"mode":"dark","lang":"en"}'); put(path.join(home, 'pins.json'), '{"ids":["a"]}');
    put(path.join(home, 'agents.json'), '{"overrides":{"claude":"c1"},"custom":[{"id":"own","command":"x"}],"window":1,"autoCheck":true}');
    const said = [], go = () => movePersonal(home, data, l => said.push(l));
    await Promise.all([go(), go()]);
    assert.equal(json('theme.json').mode, 'dark'); for (const n of SETTINGS) assert.ok(!existsSync(path.join(home, n)));
    // 旧版第一次打开自己写的：不盖
    put(path.join(home, 'theme.json'), '{"lang":"zh"}'); put(path.join(home, 'agents.json'), '{"overrides":{},"custom":[],"perChat":true}');
    await go();
    assert.deepEqual(json('theme.json'), { mode: 'dark', lang: 'en' });
    assert.deepEqual(json('agents.json'), { overrides: { claude: 'c1' }, custom: [{ id: 'own', command: 'x' }], window: 1, autoCheck: true, perChat: true });
    // 用户在旧版里改的：并进来
    put(path.join(home, 'theme.json'), '{"mode":"light","lang":"zh"}'); put(path.join(home, 'pins.json'), '{"ids":["b"]}'); put(path.join(home, 'agents.json'), '{"overrides":{"codex":"c2"},"custom":[{"id":"new","command":"y"}],"window":0}');
    await go();
    assert.deepEqual(json('theme.json'), { mode: 'light', lang: 'zh' }); assert.deepEqual(json('pins.json').ids, ['a', 'b']);
    assert.deepEqual([json('agents.json').overrides, json('agents.json').custom.map(a => a.id), json('agents.json').window], [{ claude: 'c1', codex: 'c2' }, ['own', 'new'], 0]);
    // 记号写好、旧份还没删时断电
    put(path.join(home, 'theme.json'), '{"mode":"light","lang":"zh"}'); await go(); assert.deepEqual(json('theme.json'), { mode: 'light', lang: 'zh' });
    // 旧份坏了：不动原来的，旧份留着
    put(path.join(home, 'theme.json'), '{"mode'); await go(); assert.equal(json('theme.json').mode, 'light'); assert.ok(existsSync(path.join(home, 'theme.json')));
    assert.deepEqual(readdirSync(data).sort(), [...SETTINGS].sort(), '不留半截');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('两份一起起来搬设置：反复跑，旧份都收掉、新份完整、记号齐、不留半截', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-race-'));
  try {
    await Promise.all(Array.from({ length: 60 }, async (_, i) => {
      const home = path.join(top, `${i}`, 'runtime'), data = path.join(top, `${i}`, 'data'), said = [];
      put(path.join(home, 'theme.json'), '{"mode":"dark"}'); put(path.join(home, 'agents.json'), '{"window":1}'); put(path.join(home, 'pins.json'), '{"ids":["a"]}');
      const go = () => movePersonal(home, data, l => said.push(l));
      await Promise.all([go(), go(), go()]);
      assert.deepEqual(readdirSync(home), ['settings-moved.json'], said.join('；'));
      assert.deepEqual(readdirSync(data).sort(), [...SETTINGS].sort());
      assert.deepEqual(JSON.parse(readFileSync(path.join(data, 'theme.json'), 'utf8')), { mode: 'dark' });
      assert.deepEqual(JSON.parse(readFileSync(path.join(data, 'pins.json'), 'utf8')), { ids: ['a'] });
      assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'settings-moved.json'), 'utf8')).names.sort(), [...SETTINGS].sort());
    }));
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('设置写在个人数据目录、不写运行目录：换皮肤语言、改 Agent 设置、置顶', async () => {
  const { createCatbox } = await import('../server.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-api-')), home = path.join(top, 'runtime'), data = path.join(top, 'chats', '.catbox'), a = path.join(top, 'chats', 'a');
  put(path.join(a, '.catbox', 'chat.json'), '{"id":"a"}'); put(path.join(data, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }]));
  const box = createCatbox({ home, dataDir: data, chatsDir: path.join(top, 'chats'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}), has: () => true } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  try {
    for (const [u, b] of [['/api/theme', { mode: 'dark', lang: 'en' }], ['/api/agents', { autoCheck: true }], ['/api/tree/pin', { id: 'a', on: true }]]) { const r = await post(u, b); assert.equal(r.status, 200, `${u} ${await r.text()}`); }
    const got = Object.fromEntries(SETTINGS.map(n => [n, JSON.parse(readFileSync(path.join(data, n), 'utf8'))]));
    assert.deepEqual(got['theme.json'], { mode: 'dark', lang: 'en' });
    assert.equal(got['agents.json'].autoCheck, true);
    assert.deepEqual(got['pins.json'], { ids: ['a'] });
    for (const n of SETTINGS) assert.ok(!existsSync(path.join(home, n)), `${n} 不写在运行目录`);
    assert.match((await (await fetch(`${base}/api/chat/resolve?id=a`)).json()).spec?.notes || '', /Reply to the user in English/, '开场说明照个人数据目录里的语言');
  } finally { box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('快照不带 runtime/ 和各对话的 .local/', () => {
  const args = excludeArgs('/x/CatBox');
  assert.ok(args.includes(path.join(path.resolve('/x/CatBox'), 'runtime')));
  const i = args.indexOf('.local');
  assert.ok(i > 0 && args[i - 1] === '--exclude');
});

test('.local 里声明不可再生的（模板和对话的 backup.keep）快照前拷进 .catbox/keep：SQLite 拍一致的一份，没声明的不拷，不再声明的旧拷贝清掉', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-keep-'));
  try {
    const chats = path.join(top, 'chats'), templates = path.join(top, 'templates');
    put(path.join(templates, 'demo', 'template.json'), JSON.stringify({ name: 'demo', backup: { keep: ['.local/data/app.sqlite3', '.local/notes/*'] } }));
    const a = path.join(chats, 'a'), b = path.join(chats, 'b');
    put(path.join(a, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', template: 'demo', backup: { keep: ['.local/prefs.json'] } }));
    put(path.join(a, '.local', 'prefs.json'), '{"x":1}');
    put(path.join(a, '.local', 'notes', 'n1.md'), 'n1');
    put(path.join(a, '.local', 'deps', 'big.bin'), 'zzz');
    put(path.join(a, '.local', 'drive-token.json'), 'secret');
    const { DatabaseSync } = await import('node:sqlite');
    mkdirSync(path.join(a, '.local', 'data'), { recursive: true });
    const db = new DatabaseSync(path.join(a, '.local', 'data', 'app.sqlite3'));
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('还在 WAL 里')");
    put(path.join(b, '.catbox', 'chat.json'), JSON.stringify({ id: 'b' }));
    put(path.join(b, '.catbox', 'keep', 'stale.txt'), 'old');
    const done = await keepCopies({ chatsDir: chats, templatesDir: templates });
    db.close();
    assert.deepEqual(done.map(x => x.rel).sort(), ['.local/data/app.sqlite3', '.local/notes/n1.md', '.local/prefs.json']);
    const keep = path.join(a, '.catbox', 'keep');
    const copy = new DatabaseSync(path.join(keep, 'local', 'data', 'app.sqlite3'), { readOnly: true });
    assert.equal(copy.prepare('SELECT v FROM t').get().v, '还在 WAL 里', '写在 WAL 里还没合进主文件的也在');
    copy.close();
    assert.equal(readFileSync(path.join(keep, 'local', 'prefs.json'), 'utf8'), '{"x":1}');
    assert.ok(!existsSync(path.join(keep, 'local', 'deps')) && !existsSync(path.join(keep, 'local', 'drive-token.json')), '没声明的不拷');
    assert.ok(!existsSync(path.join(b, '.catbox', 'keep')), '没声明的对话不留旧拷贝');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('个人数据放哪：start.mjs 把默认的 runtime/ 显式传进来也照样放 chats/.catbox/；试用版、测试指到别处才跟着 CATBOX_HOME；CATBOX_DATA 最优先', async () => {
  const { personalDir, defaultHome, defaultChats } = await import('../server.mjs');
  const keep = { home: process.env.CATBOX_HOME, data: process.env.CATBOX_DATA };
  const set = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  try {
    set('CATBOX_DATA', undefined);
    const chatsData = path.join(defaultChats(), '.catbox');
    set('CATBOX_HOME', undefined);
    assert.equal(personalDir(), chatsData, '没设');
    set('CATBOX_HOME', defaultHome());
    assert.equal(personalDir(), chatsData, 'start.mjs 显式传默认家目录');
    set('CATBOX_HOME', defaultHome() + path.sep);
    assert.equal(personalDir(), chatsData, '多个斜杠也认得');
    set('CATBOX_HOME', path.join(tmpdir(), 'staging-x'));
    assert.equal(personalDir(), path.join(tmpdir(), 'staging-x'), '试用版');
    set('CATBOX_DATA', path.join(tmpdir(), 'data-x'));
    assert.equal(personalDir(), path.join(tmpdir(), 'data-x'));
  } finally { set('CATBOX_HOME', keep.home); set('CATBOX_DATA', keep.data); }
});

test('恢复快照后 .catbox/keep 里的拷回原处：local 回到 .local，原处已有的不覆盖，真叫 local 的目录不动', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'keep-back-'));
  try {
    const a = path.join(base, 'Users', 'x', 'chats', 'a'), b = path.join(a, 'b');
    mkdirSync(path.join(a, '.catbox', 'keep', 'local', 'db'), { recursive: true });
    writeFileSync(path.join(a, '.catbox', 'keep', 'local', 'db', 'one.sqlite'), 'snap');
    mkdirSync(path.join(b, '.catbox', 'keep', 'local'), { recursive: true });
    writeFileSync(path.join(b, '.catbox', 'keep', 'local', 'x.json'), 'snap');
    mkdirSync(path.join(b, '.local'), { recursive: true });
    writeFileSync(path.join(b, '.local', 'x.json'), 'mine');
    const c = path.join(base, 'c');
    mkdirSync(path.join(c, '.catbox', 'keep', 'local'), { recursive: true });
    mkdirSync(path.join(c, 'local'), { recursive: true });
    writeFileSync(path.join(c, '.catbox', 'keep', 'local', 'y.txt'), 'snap');
    restoreKeeps(base);
    assert.equal(readFileSync(path.join(a, '.local', 'db', 'one.sqlite'), 'utf8'), 'snap');
    assert.equal(readFileSync(path.join(b, '.local', 'x.json'), 'utf8'), 'mine');
    assert.equal(readFileSync(path.join(c, 'local', 'y.txt'), 'utf8'), 'snap');
    assert.equal(existsSync(path.join(c, '.local')), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('根外对话（roots.json 里落在 CatBox 根目录外的）一并进快照、一并拷 backup.keep；已在根目录里的不重复', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-ext-'));
  try {
    const root = path.join(top, 'CatBox'), chats = path.join(root, 'chats'), data = path.join(chats, '.catbox'), templates = path.join(root, 'templates');
    const inside = path.join(chats, 'in'), ext = path.join(top, 'outside-proj'), extChild = path.join(ext, 'sub'), missing = path.join(top, 'gone');
    put(path.join(inside, '.catbox', 'chat.json'), JSON.stringify({ id: 'in' }));
    put(path.join(ext, '.catbox', 'chat.json'), JSON.stringify({ id: 'ext', backup: { keep: ['.local/state.json'] } }));
    put(path.join(ext, '.local', 'state.json'), '{"ok":1}');
    put(path.join(extChild, '.catbox', 'chat.json'), JSON.stringify({ id: 'sub', backup: { keep: ['.local/c.json'] } }));
    put(path.join(extChild, '.local', 'c.json'), '{"c":2}');
    put(path.join(data, 'roots.json'), JSON.stringify([
      { id: 'in', dir: 'chats/in' },
      { id: 'ext', dir: ext },
      { id: 'ext-sub', dir: extChild },
      { id: 'missing', dir: missing },
    ]));
    const paths = snapshotPaths({ root, home: path.join(top, 'no-home'), dataDir: data });
    assert.deepEqual(paths, [path.resolve(root), path.resolve(ext)], '只带根目录和根外顶层目录（子目录、根目录里的、不存在的都不重复）');
    const done = await keepCopies({ chatsDir: chats, templatesDir: templates, root, dataDir: data });
    assert.deepEqual(done.map(x => `${path.basename(x.dir)}:${x.rel}`).sort(), ['outside-proj:.local/state.json', 'sub:.local/c.json']);
    assert.equal(readFileSync(path.join(ext, '.catbox', 'keep', 'local', 'state.json'), 'utf8'), '{"ok":1}');
    assert.equal(readFileSync(path.join(extChild, '.catbox', 'keep', 'local', 'c.json'), 'utf8'), '{"c":2}');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('backup.keep：坏的库原样拷一份并记警告，不挡别的对话；声明的是目录时里面的 SQLite 也带上还在 WAL 里的写入', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-bad-'));
  let db;
  try {
    const chats = path.join(top, 'chats'), a = path.join(chats, 'a'), b = path.join(chats, 'b');
    put(path.join(a, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲', backup: { keep: ['.local/bad.sqlite3', '.local/ok.txt'] } }));
    put(path.join(a, '.local', 'bad.sqlite3'), '坏掉的库'); put(path.join(a, '.local', 'ok.txt'), 'ok');
    put(path.join(b, '.catbox', 'chat.json'), JSON.stringify({ id: 'b', backup: { keep: ['.local/data'] } }));
    put(path.join(b, '.local', 'data', 'deep', 'n.txt'), 'n'); put(path.join(b, '.local', 'data', 'other.db'), '别的程序的 .db，不是 SQLite');
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(path.join(b, '.local', 'data', 'deep', 's.sqlite3'));
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('还在 WAL 里')");
    const warnings = [];
    await keepCopies({ chatsDir: chats, templatesDir: path.join(top, 'templates'), onWarn: w => warnings.push(w) });
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0], /^甲\/\.local\/bad\.sqlite3：/);
    const ka = path.join(a, '.catbox', 'keep', 'local'), kb = path.join(b, '.catbox', 'keep', 'local', 'data');
    assert.equal(readFileSync(path.join(ka, 'bad.sqlite3'), 'utf8'), '坏掉的库', '坏的也原样留一份');
    assert.equal(readFileSync(path.join(ka, 'ok.txt'), 'utf8'), 'ok');
    assert.equal(readFileSync(path.join(kb, 'other.db'), 'utf8'), '别的程序的 .db，不是 SQLite');
    assert.ok(existsSync(path.join(kb, 'deep', 'n.txt')) && !existsSync(path.join(kb, 'deep', 's.sqlite3-wal')));
    const copy = new DatabaseSync(path.join(kb, 'deep', 's.sqlite3'), { readOnly: true });
    assert.equal(copy.prepare('SELECT v FROM t').get().v, '还在 WAL 里');
    copy.close();
  } finally { db?.close(); rmSync(top, { recursive: true, force: true }); }
});

test('交给 restic 的字面路径：通配符包成 [x]，两种系统都认；Windows 的反斜杠是分隔符不动，Mac 的反斜杠转义', () => {
  assert.equal(resticLiteral('C:\\猫\\甲[1]', true), 'C:\\猫\\甲[[]1]');
  assert.equal(resticLiteral('/x/甲[1]*?', false), '/x/甲[[]1][*][?]');
  assert.equal(resticLiteral('/x/a\\b', false), '/x/a\\\\b');
  const root = path.resolve('/x/[CatBox]');
  assert.ok(excludeArgs(root).includes(resticLiteral(path.join(root, 'runtime'))), '根目录名带括号也排得掉');
});

// 两种布局：源码仓库（对话、个人数据都在根目录里）和自包含发行版（根目录是应用包，对话在 ~/CatBox/chats，个人数据和钥匙一起在 ~/.catbox）
test('快照的路径：发行版把对话总目录整个带上、个人数据只带认得的几样，钥匙和运行态一样不带；源码仓库还是只有根目录', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-bundle-'));
  try {
    const app = path.join(top, 'App', 'catbox'), home = path.join(top, 'user', '.catbox'), chats = path.join(top, 'user', 'CatBox', 'chats'), ext = path.join(top, 'proj');
    put(path.join(app, 'chats', 'README.md'));
    put(path.join(chats, '猫窝', 'AGENTS.md'));
    put(path.join(ext, 'a.md'));
    const gone = path.join(home, 'archived', 't1', '旧对话');
    put(path.join(gone, '.catbox', 'chat.json'), JSON.stringify({ id: 'old', backup: { keep: ['.local/x.txt'] } })); put(path.join(gone, '.local', 'x.txt'), '归档里的');
    put(path.join(home, 'history', 'gone', '2026-01', 'talk.jsonl'));
    put(path.join(home, 'backup.json'), '{}');
    put(path.join(app, '内置', 'a.md'));
    put(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: path.join(chats, 'a') }, { id: 'ext', dir: ext }, { id: 'in', dir: '内置' }]));
    const secrets = ['devices.json', 'web-password.json', 'tls/key.pem', 'connections/google/token.json', 'secrets/x', 'android.keystore', 'android-keystore.pass', 'chats.json', 'catbox.sqlite3', 'logs/main.log', 'cache/x', 'uploads/x', 'run/x'];
    for (const f of secrets) put(path.join(home, f));
    const got = snapshotPaths({ root: app, home: path.join(top, 'user'), chatsDir: chats, dataDir: home });
    assert.deepEqual([...got].sort(), [app, chats, ext, ...['archived', 'backup.json', 'history', 'roots.json'].map(f => path.join(home, f))].sort());
    for (const f of secrets) assert.ok(!got.some(p => path.join(home, f) === p || path.join(home, f).startsWith(p + path.sep)), `${f} 不备`);
    await keepCopies({ chatsDir: chats, templatesDir: path.join(app, 'templates'), root: app, dataDir: home });
    assert.equal(readFileSync(path.join(gone, '.catbox', 'keep', 'local', 'x.txt'), 'utf8'), '归档里的', '归档的对话声明要留的也拷');

    const repo = path.join(top, 'repo'), own = path.join(repo, 'chats');
    put(path.join(own, '.catbox', 'roots.json'), JSON.stringify([{ id: 'a', dir: 'chats/a' }, { id: 'ext', dir: ext }]));
    assert.deepEqual(snapshotPaths({ root: repo, home: path.join(top, 'user'), chatsDir: own }), [repo, ext]);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('清单里写 ~/ 的对话按用户主目录找，和左栏一个算法', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'tiers-tilde-'));
  try {
    put(path.join(top, 'data', 'roots.json'), JSON.stringify([{ id: 'a', dir: '~/某个对话' }]));
    assert.deepEqual(externalRootDirs(path.join(top, 'root'), path.join(top, 'data'), p => !p.endsWith('.catbox-nobackup')), [path.join(homedir(), '某个对话')]);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('挂在别的对话下面的外部目录也进快照（一层层找、相对路径、绕成环都行）；无痕的和无痕下面的不带', async () => {
  const top = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'tiers-kids-')));
  try {
    const root = path.join(top, 'CatBox'), chats = path.join(root, 'chats'), data = path.join(chats, '.catbox'), out = n => path.join(top, 'out', n);
    const chat = (dir, more = {}, kids = null) => { put(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: path.basename(dir), ...more })); if (kids) put(path.join(dir, 'catbox.json'), `\uFEFF${JSON.stringify({ children: kids })}`); };
    const keep = { backup: { keep: ['.local/s.json'] } };
    put(path.join(data, 'roots.json'), JSON.stringify([{ id: 'a', dir: 'chats/a' }, { id: 'top', dir: out('top') }]));
    chat(path.join(chats, 'a'), {}, [{ id: 'one', dir: out('one') }, { id: 'secret', dir: out('secret') }, { id: 'box', dir: 'box', children: [{ id: 'inline', dir: out('inline') }] }]);
    chat(out('one'), keep, [{ id: 'two', dir: '../two' }]);
    chat(out('two'), keep, [{ id: 'one', dir: out('one') }, { id: 'gone', dir: out('gone') }]);
    chat(out('inline')); put(path.join(out('one'), '.local', 's.json'), '1'); put(path.join(out('two'), '.local', 's.json'), '2');
    chat(out('secret'), { hidden: true }, [{ id: 'under', dir: out('under') }]); put(path.join(out('secret'), '.catbox-nobackup')); chat(out('under'));
    chat(out('top'), {}, [{ id: 'mark', dir: out('mark') }]); chat(out('mark')); put(path.join(out('mark'), '.catbox-nobackup'));
    // 住在外部目录里面的下级，自己又挂着别处的
    chat(path.join(out('top'), 'in'), {}, [{ id: 'far', dir: out('far') }]); chat(out('far'));
    const want = ['far', 'inline', 'one', 'top', 'two'].map(out);
    assert.deepEqual(externalRootDirs(root).sort(), want);
    const home = path.join(top, 'home'), mem = d => path.join(home, '.claude', 'projects', d.replace(/[^a-zA-Z0-9-]/g, '-'), 'memory');
    for (const d of ['one', 'secret', 'under', 'mark']) put(path.join(mem(out(d)), 'MEMORY.md'));
    assert.deepEqual(snapshotPaths({ root, home }).sort(), [root, ...want, mem(out('one'))].sort(), '无痕对话的 Claude 记忆也不带');
    const done = await keepCopies({ chatsDir: chats, templatesDir: path.join(root, 'templates') });
    assert.deepEqual(done.map(x => path.basename(x.dir)).sort(), ['one', 'two']);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('backup.keep 里的软链：指在对话里的照拷链接、恢复时原样回去；指到外面的跳过并报；隔着链接声明的不会写回原件', { skip: process.platform === 'win32' && 'Windows 建软链要特权' }, async () => {
  const top = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'tiers-link-')));
  try {
    const chats = path.join(top, 'chats'), a = path.join(chats, 'a'), at = f => path.join(a, '.local', f);
    put(path.join(a, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', backup: { keep: ['.local/data', '.local/now', '.local/abs', '.local/abs/x.sqlite3', '.local/away', '.local/away/f.txt'] } }));
    put(at('data/v1/f.txt'), 'v1'); put(path.join(top, 'else', 'f.txt'), '外面的');
    symlinkSync('v1', at('data/cur')); symlinkSync('没了', at('data/dangling')); symlinkSync(path.join(top, 'else'), at('data/out'));
    symlinkSync('data/v1', at('now')); symlinkSync(at('data/v1'), at('abs')); symlinkSync(path.join(top, 'else'), at('away'));
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(at('data/v1/x.sqlite3')); db.exec('CREATE TABLE t(v)'); db.close();
    const warnings = [];
    await keepCopies({ chatsDir: chats, templatesDir: path.join(top, 'none'), onWarn: w => warnings.push(w) });
    const k = path.join(a, '.catbox', 'keep', 'local');
    assert.deepEqual(['data/cur', 'data/dangling', 'now', 'abs'].map(f => readlinkSync(path.join(k, f))), ['v1', '没了', 'data/v1', at('data/v1')]);
    assert.ok(existsSync(at('data/v1/x.sqlite3')), '原件还在');
    assert.deepEqual(warnings.map(w => w.split('：')[0]), ['a/.local/data/out', 'a/.local/away', 'a/.local/away/f.txt'], warnings.join('\n'));
    assert.ok(!existsSync(path.join(k, 'data', 'out')) && !existsSync(path.join(k, 'away')));
    // 恢复：链接原样回去，原处已经有的不动
    rmSync(at('now')); put(at('now'), '新的'); rmSync(at('data/cur'));
    restoreKeeps(chats);
    assert.equal(readFileSync(at('now'), 'utf8'), '新的');
    assert.equal(readlinkSync(at('data/cur')), 'v1');
  } finally { rmSync(top, { recursive: true, force: true }); }
});
