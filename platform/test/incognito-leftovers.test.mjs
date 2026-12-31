// 彻底删除无痕对话后，带名字的零碎也不留：报警记事键、删空的会话目录；对话服务的日志不写无痕对话的名字
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createAlerts } from '../core/alerts.mjs';
import { dropAgentFiles } from '../core/agent-files.mjs';
import { alive, killTree } from '../lib/os.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { createCatbox } from '../server.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('忘掉对话时，报警的记事键一起去掉，别的对话的留着', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-leftover-'));
  try {
    const alerts = createAlerts({ home, file: async () => true, notify: () => {} });
    await alerts.report({ key: 'schedule:secret:job', to: 'secret', text: '示例' });
    await alerts.report({ key: 'schedule:plain:job', to: 'plain', text: '示例' });
    await alerts.forget(['secret']);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(home, 'alerts.json'), 'utf8'))), ['schedule:plain:job']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('会话记录删空的目录一起删，还有别的东西的留着', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-leftover-'));
  const id = '11111111-2222-3333-4444-555555555555', other = '99999999-2222-3333-4444-555555555555';
  const at = (...p) => path.join(home, '.claude', 'projects', ...p);
  try {
    for (const d of ['only', 'shared']) { mkdirSync(at(d), { recursive: true }); writeFileSync(at(d, `${id}.jsonl`), ''); }
    writeFileSync(at('shared', `${other}.jsonl`), '');
    await dropAgentFiles([id], { home });
    assert.equal(existsSync(at('only')), false);
    assert.equal(existsSync(at('shared', `${other}.jsonl`)), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('无痕对话的日志不带名字和目录', async () => {
  const lines = [];
  const drivers = { claude: (o, emit) => ({ start: async () => emit({ t: 'log', text: `出错 secret-room /x/secret-room/a` }), history: async () => [], send() {}, stop() {}, close() {}, native: () => '' }) };
  const s = createSession({ id: 'secret-room', agent: 'claude', secret: true, drivers, options: { cwd: '/x/secret-room' }, log: l => lines.push(l) });
  await s.start();
  s.close();
  assert.ok(lines.length > 0);
  assert.ok(!lines.join('\n').includes('secret-room'), lines.join('\n'));
});

test('彻底删除无痕对话后，catbox.sqlite3 / limit-waits.json / bg-waiting.json / pending-moves.json 零编号与路径残留', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-wipe-e2e-'));
  const home = path.join(top, 'home'), nest = path.join(top, 'nest'), chatsDir = path.join(top, 'chats');
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(nest, '.catbox'), { recursive: true });
  mkdirSync(chatsDir, { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, chatsDir, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
    body: JSON.stringify(body),
  });
  const pids = [];
  try {
    const added = await (await post('/api/tree/add', { name: '绝密房间', hidden: true })).json();
    const sid = added.id;
    const keep = await (await post('/api/tree/add', { name: '普通房间' })).json();
    const kid = keep.id;

    // 1. 往 catbox.sqlite3 写入无痕对话和普通对话的 token_sources / token_claude_msgs / token_daily
    await box.tokens.summary();
    const db = new DatabaseSync(box.tokens.dbFile);
    const secretNative = 'sec-native-8888-9999';
    const secretPath = `/secret/vault/${sid}/session.jsonl`;
    try {
      db.prepare(`INSERT INTO token_sources (source_key, talk_id, agent, native_id, file_path, input_tokens, output_tokens, total_tokens, turns, updated_at) VALUES (?, ?, 'claude', ?, ?, 100, 50, 150, 2, 1000)`).run(`${sid}|claude|${secretNative}`, sid, secretNative, secretPath);
      db.prepare(`INSERT INTO token_claude_msgs (msg_id, source_key, talk_id, day, input_tokens, output_tokens) VALUES ('msg-sec-1', ?, ?, '2026-01-02', 100, 50)`).run(`${sid}|claude|${secretNative}`, sid);
      db.prepare(`INSERT INTO token_daily (day, talk_id, agent, input_tokens, output_tokens, total_tokens, turns, updated_at) VALUES ('2026-01-02', ?, 'claude', 100, 50, 150, 2, 1000)`).run(sid);
      db.prepare(`INSERT INTO token_sources (source_key, talk_id, agent, native_id, file_path, input_tokens, output_tokens, total_tokens, turns, updated_at) VALUES (?, ?, 'claude', 'keep-nat', '/keep/a.jsonl', 200, 100, 300, 3, 1000)`).run(`${kid}|claude|keep-nat`, kid);
      db.prepare(`INSERT INTO token_daily (day, talk_id, agent, input_tokens, output_tokens, total_tokens, turns, updated_at) VALUES ('2026-01-02', ?, 'claude', 200, 100, 300, 3, 1000)`).run(kid);
    } finally { db.close(); }

    // 2. 写入 limit-waits.json / bg-waiting.json / pending-moves.json
    writeFileSync(path.join(home, 'limit-waits.json'), JSON.stringify({
      [sid]: { at: Date.now(), due: Date.now() + 60e3 },
      [kid]: { at: Date.now(), due: Date.now() + 60e3 },
    }));
    writeFileSync(path.join(home, 'bg-waiting.json'), JSON.stringify({
      gen: 'g1', at: Date.now(),
      chats: { [sid]: [{ kind: 'job', name: 'x' }], [kid]: [{ kind: 'job', name: 'y' }] },
      owed: { [sid]: [{ kind: 'job', name: 'x' }], [kid]: [{ kind: 'job', name: 'y' }] },
      owedAt: Date.now(),
      wakes: { [sid]: Date.now(), [kid]: Date.now() },
    }));
    writeFileSync(path.join(home, 'pending-moves.json'), JSON.stringify({
      [sid]: { to: 'codex', model: 'm' },
      [kid]: { to: 'codex', model: 'm' },
    }));

    // 后台命令的日志：无痕的一份已经跑完（登记划掉了）、一份还在跑；普通对话的一份
    const cwd = chatsDir;
    const ended = await box.runs.start({ from: sid, name: '绝密任务', command: 'echo 绝密输出', cwd });
    await until(() => /绝密输出/.test(readFileSync(ended.log, 'utf8')), '后台命令写出输出');
    const { [ended.id]: _ended, ...left } = JSON.parse(readFileSync(path.join(home, 'runs.json'), 'utf8'));
    writeFileSync(path.join(home, 'runs.json'), JSON.stringify(left));
    const going = await box.runs.start({ from: sid, name: '绝密服务', command: `"${process.execPath.replace(/\\/g, '/')}" -e "setInterval(() => {}, 1e3)"`, cwd });
    pids.push(going.pid);
    const plain = await box.runs.start({ from: kid, name: '普通任务', command: 'echo 普通输出', cwd });
    // 对话服务没开着：按对话存的几份由主服务直接清
    const uidOf = async id => (await box.tree.find(id)).uid, [su, ku] = [await uidOf(sid), await uidOf(kid)];
    mkdirSync(path.join(home, 'run'), { recursive: true });
    for (const f of ['limits.json', 'interrupted.json', 'agent-modes.json']) writeFileSync(path.join(home, 'run', f), JSON.stringify({ [su]: { uid: su }, [ku]: { uid: ku } }));

    // 3. 彻底删除无痕对话
    const del = await post('/api/tree/remove', { id: sid, purge: true });
    assert.equal(del.status, 200);

    // 4. 验证四处零无痕对话编号/路径/会话号残留，且普通对话数据完好
    const limitsJson = JSON.parse(readFileSync(path.join(home, 'limit-waits.json'), 'utf8'));
    assert.equal(sid in limitsJson, false, 'limit-waits.json 不应残留无痕对话');
    assert.equal(sid in limitsJson || Object.values(limitsJson).some(v => v.id === sid), false);
    assert.equal(Object.values(limitsJson).some(v => v.id === kid), true, 'limit-waits.json 保留普通对话');

    const bgJson = JSON.parse(readFileSync(path.join(home, 'bg-waiting.json'), 'utf8'));
    for (const k of ['chats', 'owed', 'wakes']) {
      assert.equal(sid in (bgJson[k] || {}) || su in (bgJson[k] || {}), false, `bg-waiting.json.${k} 不应残留无痕对话`);
      assert.equal(ku in (bgJson[k] || {}), true, `bg-waiting.json.${k} 保留普通对话`);
    }

    const movesJson = JSON.parse(readFileSync(path.join(home, 'pending-moves.json'), 'utf8'));
    assert.equal(sid in movesJson || su in movesJson, false, 'pending-moves.json 不应残留无痕对话');
    assert.equal(ku in movesJson, true, 'pending-moves.json 保留普通对话');

    assert.equal(existsSync(ended.log) || existsSync(going.log), false, '跑完的、还在跑的日志都删了');
    assert.equal(alive(going.pid), false, '还在跑的收掉了');
    assert.equal(existsSync(plain.log), true, '别的对话的日志不动');
    for (const f of ['runs.json', 'run-logs.json']) assert.ok(!readFileSync(path.join(home, f), 'utf8').includes(sid), f);
    for (const f of ['limits.json', 'interrupted.json', 'agent-modes.json']) assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(home, 'run', f), 'utf8'))), [ku], f);

    const db2 = new DatabaseSync(box.tokens.dbFile);
    try {
      const srcs = db2.prepare('SELECT * FROM token_sources').all();
      const msgs = db2.prepare('SELECT * FROM token_claude_msgs').all();
      const days = db2.prepare('SELECT * FROM token_daily').all();
      assert.equal(srcs.some(r => r.talk_id === sid || r.source_key.includes(sid) || r.file_path.includes(sid) || r.native_id === secretNative), false, 'token_sources 零残留');
      assert.equal(msgs.some(r => r.talk_id === sid || r.source_key.includes(sid) || r.source_key.includes(secretNative)), false, 'token_claude_msgs 零残留');
      assert.equal(days.some(r => r.talk_id === sid), false, 'token_daily 零残留');
      const otherSrc = srcs.find(r => r.talk_id === '_other' && r.agent === 'claude');
      assert.equal(otherSrc?.total_tokens, 150, '无痕对话总量汇总进 _other');
      const otherDay = days.find(r => r.talk_id === '_other' && r.agent === 'claude' && r.day === '2026-01-02');
      assert.equal(otherDay?.total_tokens, 150, '按天统计汇总进 _other');
    } finally { db2.close(); }

    const rawDb = readFileSync(box.tokens.dbFile).toString('latin1');
    assert.equal(rawDb.includes(sid), false, 'SQLite 文件字节中不留无痕对话编号');
    assert.equal(rawDb.includes(secretNative), false, 'SQLite 文件字节中不留无痕对话会话号');
    assert.equal(rawDb.includes(secretPath), false, 'SQLite 文件字节中不留无痕对话路径');
  } finally {
    for (const pid of pids) killTree(pid, 'SIGKILL');
    await until(() => !pids.some(alive), '后台命令退出');
    box.server.closeAllConnections(); box.server.close();
    rmSync(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
