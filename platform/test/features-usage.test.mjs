// 用量与额度：Token 库、额度重置、生图额度、登录过期、本地 Agent
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTree } from '../core/tree.mjs';
import { createChats as createTalks } from '../core/chats.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createTokens } from '../core/tokens.mjs';
import { DatabaseSync } from 'node:sqlite';
import { until } from './_until.mjs';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('Token Meter 数据库（core/tokens.mjs）：三家日志增量统计、Claude 去重、树汇总、断 log 留存与在线快照', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tokens-'));
  const home = path.join(top, 'runtime');
  const projLife = path.join(top, 'life');
  const projTrip = path.join(projLife, 'trip');
  const claudeRoot = path.join(top, 'claude-logs');
  const codexRoot = path.join(top, 'codex-logs');
  const agyRoot = path.join(top, 'agy-logs');
  const codebuddyRoot = path.join(top, 'codebuddy-logs');
  await mkdir(home, { recursive: true });
  await mkdir(projTrip, { recursive: true });
  await mkdir(path.join(claudeRoot, 'proj1'), { recursive: true });
  await mkdir(path.join(codexRoot, '2026', '12', '11'), { recursive: true });
  await mkdir(path.join(agyRoot, 'agy-session-1234', '.system_generated', 'logs'), { recursive: true });
  await mkdir(path.join(codebuddyRoot, 'proj-trip', 'cb-sess-1234', 'subagents'), { recursive: true });

  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: projLife }]));
  await writeFile(path.join(projLife, 'catbox.json'), JSON.stringify({
    name: '生活',
    children: [{ id: 'trip', name: '海边', dir: 'trip' }],
  }));
  await writeFile(path.join(home, 'talks.json'), JSON.stringify({
    catbox: { agent: 'antigravity', natives: { antigravity: 'agy-session-1234' } },
    'life.trip': { agent: 'claude', natives: { claude: 'claude-sess-1234', codex: 'codex-sess-1234' } },
  }));

  // 1. Claude 日志：同一 message.id 两条流式行不应重复计数，带跨月真实时间戳
  const clFile = path.join(claudeRoot, 'proj1', 'claude-sess-1234.jsonl');
  await writeFile(clFile, [
    JSON.stringify({ timestamp: '2026-11-28T20:00:00Z', message: { id: 'msg_1', usage: { input_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 200, output_tokens: 20 } } }),
    JSON.stringify({ timestamp: '2026-11-28T20:00:01Z', message: { id: 'msg_1', usage: { input_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 200, output_tokens: 80 } } }),
    JSON.stringify({ timestamp: '2026-12-10T20:00:00Z', message: { id: 'msg_2', usage: { input_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: 40 } } }),
  ].join('\n') + '\n');

  // 2. Codex 日志：input_tokens=600 包含 cached_input_tokens=400，净输入应拆为 200
  const cxFile = path.join(codexRoot, '2026', '12', '11', 'rollout-codex-sess-1234.jsonl');
  await writeFile(cxFile, JSON.stringify({
    timestamp: '2026-12-11T18:00:00Z',
    payload: { info: { total_token_usage: { input_tokens: 600, cached_input_tokens: 400, cache_write_input_tokens: 0, output_tokens: 50, total_tokens: 650 } } },
  }) + '\n');

  // 3. Antigravity 日志：按步累加并带真实 created_at
  const agFile = path.join(agyRoot, 'agy-session-1234', '.system_generated', 'logs', 'transcript.jsonl');
  await writeFile(agFile, [
    JSON.stringify({ step_index: 1, created_at: '2026-12-10T20:00:00Z', input_tokens: 300, cache_read_tokens: 2000, output_tokens: 60 }),
    JSON.stringify({ step_index: 2, created_at: '2026-12-11T20:00:00Z', input_tokens: 400, cache_read_tokens: 3000, output_tokens: 90 }),
  ].join('\n') + '\n');

  // 4. CodeBuddy 日志：前两行为 session-meta（无 cwd），第 3 行带 cwd；inputTokens=1000 含 cached_tokens=300，净输入应拆为 700；另含 subagents
  const cbFile = path.join(codebuddyRoot, 'proj-trip', 'cb-sess-1234.jsonl');
  await writeFile(cbFile, [
    JSON.stringify({ type: 'session-meta', id: 'm1', timestamp: Date.parse('2026-12-11T19:00:00Z') }),
    JSON.stringify({ type: 'message', role: 'user', cwd: projTrip, timestamp: Date.parse('2026-12-11T19:00:01Z') }),
    JSON.stringify({
      type: 'function_call',
      timestamp: Date.parse('2026-12-11T19:00:02Z'),
      providerData: {
        messageId: 'cb-msg-1',
        usage: { inputTokens: 1000, outputTokens: 150, totalTokens: 1150, inputTokensDetails: [{ cached_tokens: 300 }] },
        rawUsage: { prompt_tokens: 1000, completion_tokens: 150, total_tokens: 1150, prompt_cache_hit_tokens: 300, prompt_cache_miss_tokens: 700 },
      },
    }),
  ].join('\n') + '\n');
  const cbSubFile = path.join(codebuddyRoot, 'proj-trip', 'cb-sess-1234', 'subagents', 'agent-cb-sub-1234.jsonl');
  await writeFile(cbSubFile, [
    JSON.stringify({ type: 'message', role: 'user', cwd: projTrip, timestamp: Date.parse('2026-12-11T19:05:00Z') }),
    JSON.stringify({
      type: 'function_call',
      timestamp: Date.parse('2026-12-11T19:05:01Z'),
      providerData: {
        messageId: 'cb-sub-msg-1',
        usage: { inputTokens: 500, outputTokens: 50, totalTokens: 550, inputTokensDetails: [{ cached_tokens: 100 }] },
        rawUsage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 400 },
      },
    }),
  ].join('\n') + '\n');

  // 5. Goose 本地模型会话库：accumulated_input_tokens=800 含 cache_read=500，净输入应拆为 300
  const gooseDb = path.join(top, 'goose-sessions.db');
  const gdb = new DatabaseSync(gooseDb);
  try {
    gdb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, working_dir TEXT NOT NULL, created_at TIMESTAMP, updated_at TIMESTAMP,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, total_tokens INTEGER,
        accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER, accumulated_cache_read_tokens INTEGER, accumulated_cache_write_tokens INTEGER, accumulated_total_tokens INTEGER
      );
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT);
    `);
    gdb.prepare(`
      INSERT INTO sessions (id, working_dir, created_at, updated_at, accumulated_input_tokens, accumulated_output_tokens, accumulated_cache_read_tokens, accumulated_cache_write_tokens, accumulated_total_tokens)
      VALUES (?, ?, '2026-12-11 19:20:00', '2026-12-11 19:25:00', 800, 120, 500, 0, 920)
    `).run('20261211_1', projTrip);
    gdb.prepare("INSERT INTO messages (session_id, role) VALUES ('20261211_1', 'assistant'), ('20261211_1', 'assistant')").run();
  } finally { gdb.close(); }

  const tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' } });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents: { list: async () => [], model: async () => ({}) } });
  const tokens = createTokens({ home, tree, talks, claudeRoot, codexRoot, agyRoot, codebuddyRoot, gooseDb, refreshMs: 0 });
  try {
    const s1 = await tokens.scan(true);
    // Claude: msg_1 (100+500+200+80=880) + msg_2 (50+1000+0+40=1090) = 1970
    // Codex: 200+400+0+50 = 650
    // CodeBuddy: main (700+300+0+150=1150) + subagent (400+100+0+50=550) = 1700
    // Goose: 300+500+0+120 = 920 (2 turns)
    // life.trip own = 1970 + 650 + 1700 + 920 = 5240
    assert.equal(s1.byId['life.trip'].own.total, 5240, 'Claude 去重 + Codex + CodeBuddy + Goose 汇总应准确');
    assert.equal(s1.byId['life.trip'].own.byAgent.claude.total, 1970);
    assert.equal(s1.byId['life.trip'].own.byAgent.codex.input, 200, 'Codex 净输入应扣除 cached_input_tokens');
    assert.equal(s1.byId['life.trip'].own.byAgent.codex.cacheRead, 400);
    assert.equal(s1.byId['life.trip'].own.byAgent.codebuddy.total, 1700, 'CodeBuddy 主会话 + 子 Agent 应计入对应对话');
    assert.equal(s1.byId['life.trip'].own.byAgent.codebuddy.input, 1100, 'CodeBuddy 净输入应扣除 cached_tokens');
    assert.equal(s1.byId['life.trip'].own.byAgent.codebuddy.cacheRead, 400);
    assert.equal(s1.byId['life.trip'].own.byAgent.codebuddy.output, 200);
    assert.equal(s1.byId['life.trip'].own.byAgent.goose.total, 920, 'Goose 本地模型应计入对应对话');
    assert.equal(s1.byId['life.trip'].own.byAgent.goose.input, 300, 'Goose 净输入应扣除 cache_read_tokens');
    assert.equal(s1.byId['life.trip'].own.byAgent.goose.cacheRead, 500);
    assert.equal(s1.byId['life.trip'].own.byAgent.goose.turns, 2);
    // life 父节点自动汇总子项目
    assert.equal(s1.byId.life.tree.total, 5240, '一级项目应自动汇总子项目 Token');
    // Antigravity catbox: (300+2000+60) + (400+3000+90) = 5850
    assert.equal(s1.byId.catbox.own.total, 5850);
    assert.equal(s1.grandTotal.total, 5240 + 5850, '整棵树总计应等于全库累加');
    assert.ok(s1.daily.length >= 3, '应按日志真实时间戳拆分出多天统计');
    assert.equal(s1.monthly.length, 2, '跨 2026-11 与 2026-12 应拆分出 2 个月度汇总');
    assert.equal(s1.monthly.reduce((a, b) => a + b.total, 0), s1.grandTotal.total, '按月汇总之和应等于总计');

    // 追加一行 Antigravity 日志 + 一行 CodeBuddy 日志 + 更新 Goose 会话，增量追读只加差值
    // 追加让文件变长，增量追读按 (mtime, size) 认没变，size 一变就会读，不用等 mtime 走
    await writeFile(agFile, (await readFile(agFile, 'utf8')) + JSON.stringify({ step_index: 3, input_tokens: 100, cache_read_tokens: 900, output_tokens: 50 }) + '\n');
    await writeFile(cbFile, (await readFile(cbFile, 'utf8')) + JSON.stringify({
      type: 'message',
      timestamp: Date.parse('2026-12-11T19:10:00Z'),
      providerData: { messageId: 'cb-msg-2', usage: { inputTokens: 200, outputTokens: 30, totalTokens: 230 } },
    }) + '\n');
    const gdb2 = new DatabaseSync(gooseDb);
    try {
      gdb2.prepare("UPDATE sessions SET updated_at = '2026-12-11 19:30:00', accumulated_input_tokens = 1100, accumulated_output_tokens = 160, accumulated_cache_read_tokens = 700, accumulated_total_tokens = 1260 WHERE id = '20261211_1'").run();
      gdb2.prepare("INSERT INTO messages (session_id, role) VALUES ('20261211_1', 'assistant')").run();
    } finally { gdb2.close(); }
    const s2 = await tokens.scan(true);
    assert.equal(s2.byId.catbox.own.total, 5850 + 1050, '增量追读应只加新增行');
    assert.equal(s2.byId['life.trip'].own.byAgent.codebuddy.total, 1700 + 230, 'CodeBuddy 增量追读应只加新增行');
    assert.equal(s2.byId['life.trip'].own.byAgent.goose.total, 1260, 'Goose 增量同步应更新到最新累计值');
    assert.equal(s2.byId['life.trip'].own.byAgent.goose.turns, 3);

    // 日志换了地方（被挪走、归档）要从头再读：累计不变，按天统计也不能把读过的再记一遍
    await mkdir(path.join(codexRoot, 'archived'), { recursive: true });
    const { rename } = await import('node:fs/promises');
    await renameRetry(cxFile, path.join(codexRoot, 'archived', path.basename(cxFile)));
    const moved = await tokens.scan(true);
    assert.equal(moved.byId['life.trip'].own.byAgent.codex.total, 650, '挪走的 Codex 日志累计不变');
    assert.equal(moved.monthly.reduce((a, b) => a + b.total, 0), moved.grandTotal.total, '按月汇总之和仍等于总计，没有重复记');

    // 删除原始 CLI 日志后，SQLite 中的历史统计仍应永久保留
    await rm(agFile);
    const s3 = await tokens.scan(true);
    assert.equal(s3.byId.catbox.own.total, 6900, '原日志删除后数据库累计值不应清零');

    // 在线一致性快照导出
    const snap = path.join(top, 'snap.sqlite3');
    await tokens.exportSnapshot(snap);
    const ro = new DatabaseSync(snap, { readOnly: true });
    try {
      const cnt = ro.prepare('SELECT COUNT(*) AS n FROM token_sources').get().n;
      assert.equal(cnt, 6, '快照应完整包含 6 条数据源记录');
    } finally { ro.close(); }
  } finally {
    tokens.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('额度到了重置时间：按已重置显示并马上重拉，不等缓存过期', async () => {
  const { createUsage } = await import('../lib/agent/usage.mjs');
  let clk = new Date(2026, 11, 13, 12, 0, 0).getTime(), calls = 0;
  const reset = clk + 30 * 60000;
  const usage = createUsage({
    now: () => clk,
    run: async () => { calls++; return calls === 1 ? `Current session: 100% used · resets 12:30pm\nCurrent week: 9% used · resets Dec 17 at 6pm` : 'Current session: 2% used · resets 5:30pm\nCurrent week: 9% used · resets Dec 17 at 6pm'; },
  });
  const first = await usage.forModel('claude', 'claude-opus');
  assert.equal(first[0].left, 0);
  assert.ok(first[0].resetAt >= reset - 60000 && first[0].resetAt <= reset + 60000);
  clk = reset + 60000; // 过了重置时间，缓存还没到 3 分钟也算作废
  const after = await usage.forModel('claude', 'claude-opus');
  assert.deepEqual([after[0].left, after[0].resetAt], [100, 0], '旧数据先按已重置显示');
  await until(() => calls === 2, '后台马上重拉');
  assert.equal((await usage.forModel('claude', 'claude-opus'))[0].left, 98);
});
test('额度：Codex 从没登录过（查额度回 authentication required）算要登录，对话页才给「去登录」', async () => {
  const { createUsage } = await import('../lib/agent/usage.mjs');
  const usage = createUsage({ codex: async () => { throw new Error('codex account authentication required to read rate limits'); } });
  assert.equal(await usage.authNeeded('codex'), true);
});

test('Antigravity 按本机帮助选择额度命令，切换 CLI 后重新识别', async () => {
  const { createUsage } = await import('../lib/agent/usage.mjs');
  const now = Date.parse('2026-12-16T00:00:00Z');
  const reset = '2026-12-16T04:00:00Z';
  let help = 'Available subcommands:\n  models  List available models\n';
  const commands = [];
  const usage = createUsage({
    now: () => now, agyReady: () => true,
    run: async (bin, args, options) => {
      assert.equal(bin, 'agy');
      commands.push(args);
      if (args[0] === '--help') {
        assert.equal(options.includeStderr, true);
        return help;
      }
      return `Gemini Models\tFive Hour Limit Remaining\t85%\t${reset}`;
    },
  });
  const windows = [{ key: 'five', label: '5 小时', left: 85, resetAt: Date.parse(reset) }];
  assert.deepEqual(await usage.forModel('antigravity', 'gemini'), windows);
  assert.deepEqual(commands, [['--help'], ['-p', '/usage']]);

  help += '  usage   Show account quota usage\n';
  usage.invalidate('antigravity');
  assert.deepEqual(await usage.forModel('antigravity', 'gemini'), windows);
  assert.deepEqual(commands.slice(2), [['--help'], ['usage']]);
});
test('Antigravity 入口探测超时可以重试，不写入半小时的登录缓存', async () => {
  const { createUsage } = await import('../lib/agent/usage.mjs');
  const commands = [];
  const usage = createUsage({
    agyReady: () => true,
    run: async (bin, args) => {
      commands.push(args);
      if (commands.length === 1) throw new Error(`${bin} 没有回`);
      if (args[0] === '--help') return '  usage   Show account quota usage\n';
      return 'Gemini Models\tWeekly Limit Remaining\t62%';
    },
  });
  await assert.rejects(usage.forModel('antigravity', 'gemini'), /没有回/);
  assert.deepEqual(await usage.forModel('antigravity', 'gemini'), [{ key: 'week', label: '每周', left: 62, resetAt: 0 }]);
  assert.equal(await usage.authNeeded('antigravity'), false);
  assert.deepEqual(commands, [['--help'], ['--help'], ['usage']]);
});
test('Antigravity 生图额度：额度命令未提供，从 agy 日志里的额度用完记录读出几点恢复', async () => {
  const { createUsage, parseAgyExhausted } = await import('../lib/agent/usage.mjs');
  const log = `E1215 18:51:10 generate_image.go:172] error generating image: 429 Too Many Requests, body: {
  "error": { "code": 429, "status": "RESOURCE_EXHAUSTED", "details": [ { "reason": "QUOTA_EXHAUSTED", "metadata": {
    "uiMessage": "true", "model": "gemini-nano-banana-3", "quotaResetDelay": "30m25s", "quotaResetTimeStamp": "2026-12-16T03:21:36Z" } } ] } }`;
  const reset = Date.parse('2026-12-16T03:21:36Z');
  assert.deepEqual(parseAgyExhausted(log), { 'gemini-nano-banana-3': reset });
  let clk = reset - 20 * 60000;
  const agyUsage = 'Gemini Models\tWeekly Limit Remaining\t91%\t2026-12-22T04:27:39Z\nGemini Models\tFive Hour Limit Remaining\t99%\t2026-12-16T07:25:28Z';
  const usage = createUsage({ now: () => clk, run: async () => agyUsage, agyLog: async () => parseAgyExhausted(log), agyReady: () => true });
  const img = await usage.forModel('antigravity', 'nano-banana-pro');
  assert.deepEqual(img.find(w => w.key === 'image'), { key: 'image', label: '生图', left: 0, resetAt: reset });
  assert.deepEqual(img.map(w => w.key), ['image'], '用完了只给生图这一条，不拿聊天的 5 小时、每周充数');
  assert.ok(!(await usage.forModel('antigravity', 'gemini-4-neon-high')).some(w => w.key === 'image'), '聊天模型不带生图那一条');
  clk = reset + 60000;
  const back = await usage.forModel('antigravity', 'nano-banana-pro');
  assert.deepEqual(back, [{ key: 'image', label: '生图', left: null, resetAt: 0 }], '到点恢复只说能用，不拿聊天的额度充数');
});
test('Antigravity 没登录不反复弹登录页：没用过 agy 不问，问了没回半小时内不再问', async () => {
  const { createUsage } = await import('../lib/agent/usage.mjs');
  let clk = 1_000_000, runs = 0, ready = false;
  const usage = createUsage({ now: () => clk, agyReady: () => ready, agyLog: async () => ({}), run: async (_bin, args) => {
    if (args[0] === '--help') return '  usage   Show account quota usage\n';
    runs++;
    throw new Error('agy 没有回');
  } });
  assert.equal(await usage.authNeeded('antigravity'), true, '没用过 agy：当没登录');
  assert.equal(runs, 0, '没用过 agy 就不起它（一起就开浏览器登录页）');
  ready = true; usage.invalidate('antigravity');
  assert.equal(await usage.authNeeded('antigravity'), true, '问了没回：当没登录');
  for (const step of [30e3, 60e3, 5 * 60e3, 20 * 60e3]) { clk += step; await usage.forModel('antigravity', 'gemini-3-pro'); }
  assert.equal(runs, 1, '半小时内不再起 agy（原来每次都重跑，每 45 秒开一页登录）');
  clk += 10 * 60e3;
  await usage.forModel('antigravity', 'gemini-3-pro');
  await until(() => runs === 2, '过了半小时再问一次');
});

test('Antigravity 生图只显示能不能用：能用绿点、用完红点带几点恢复，不画百分比圈和条', async () => {
  const src = await readFile(path.join(platRoot, 'lib/agent/model-picker.js'), 'utf8');
  const mk = tag => ({ tag, className: '', style: { setProperty() {} }, dataset: {}, classList: { add() {} }, children: [], append(...c) { this.children.push(...c); }, setAttribute() {}, set textContent(v) { this.text = v; } });
  const win = {};
  new Function('window', 'document', src)(win, { createElement: mk, createTextNode: t => ({ t }) });
  const P = win.catboxPicker, reset = Date.now() + 20 * 60000;
  const [out] = P.ringsOf([{ key: 'image', label: '生图', left: 0, resetAt: reset }]);
  assert.equal(out.className, 'qdot out', '用完了是红点');
  assert.match(out.dataset.tip, /^生图用完了 · .*恢复/);
  const [ok] = P.ringsOf([{ key: 'image', label: '生图', left: null, resetAt: 0 }]);
  assert.equal(ok.className, 'qdot ok', '能用是绿点');
  const lines = JSON.stringify(P.usageLinesOf([{ key: 'image', label: '生图', left: 0, resetAt: reset }]));
  assert.ok(lines.includes('用完了') && !lines.includes('mp-qbar'), '额度条那里写用完了、不画条');
  const [ring] = P.ringsOf([{ key: 'five', label: '5 小时', left: 40, resetAt: 0 }, { key: 'week', label: '每周', left: 26, resetAt: 0 }]);
  assert.equal(ring.className, 'ring', 'Codex 这种有数的照常画圈');
});
test('额度颜色看剩的比例除以时间剩的比例：0 红，2/3 黄，相等绿，两倍及以上 #00ff99', async () => {
  const src = await readFile(path.join(platRoot, 'lib/agent/model-picker.js'), 'utf8');
  const mk = tag => ({ tag, className: '', style: { setProperty(k, v) { this[k] = v; } }, dataset: {}, classList: { add() {} }, children: [], append(...c) { this.children.push(...c); }, setAttribute() {}, set textContent(v) { this.text = v; } });
  const win = {};
  new Function('window', 'document', src)(win, { createElement: mk, createTextNode: t => ({ t }) });
  const P = win.catboxPicker, week7 = 7 * 86400e3;
  // timeLeft：这一周还剩百分之几的时间
  const week = (left, timeLeft) => ({ key: 'week', label: '每周', left, resetAt: Date.now() + week7 * timeLeft / 100 });
  const hue = (left, timeLeft) => P.paceHue(week(left, timeLeft), 'week');
  const color = (left, timeLeft) => P.paceColor(week(left, timeLeft), 'week');
  assert.equal(hue(50, 50), 145, '剩的和时间一样：绿');
  assert.equal(color(50, 50), 'oklch(0.72 0.17 145)');
  assert.equal(hue(40, 60), 90, '剩的是时间的 2/3：黄');
  assert.ok(hue(50, 60) > 90 && hue(50, 60) < 145, '2/3 到相等之间：黄绿之间');
  assert.ok(hue(20, 60) > 25 && hue(20, 60) < 90, '不到 2/3：黄转红');
  assert.equal(hue(1, 100) <= 27, true, '接近 0：红');
  assert.equal(color(80, 40), '#00ff99', '两倍：#00ff99');
  assert.equal(color(100, 20), '#00ff99', '两倍以上也是 #00ff99');
  assert.match(color(60, 40), /^color-mix\(in oklab, #00ff99 50%, oklch\(0\.72 0\.17 145\)\)$/, '1.5 倍：绿和 #00ff99 各一半');
  assert.equal(hue(0, 10), 25, '用完了红');
  // 时间走了几毫秒，比例差一点点过 1 或差一点点到 2：照样是绿、#00ff99，不出「混 0%」「混 100%」
  const at = (left, until) => P.paceColor({ key: 'week', left, resetAt: Date.now() + until }, 'week');
  assert.equal(at(50, week7 / 2 - 50), 'oklch(0.72 0.17 145)');
  assert.equal(at(99.8, week7 / 2), '#00ff99');
  assert.equal(P.paceHue({ key: 'week', left: 80, resetAt: 0 }, 'week'), Math.round(25 + 80 * 1.2), '不知道几点恢复就只看剩多少');
  // 条和圈都用这个颜色
  const lines = JSON.stringify(P.usageLinesOf([week(37, 60)]));
  assert.ok(lines.includes(color(37, 60)), '额度条按时间比上色');
  const [ring] = P.ringsOf([week(100, 40)]);
  assert.equal(ring.children[0].style['--c'], color(100, 40), '额度圈按时间比上色');
});
test('Claude 恢复时间：日期后面跟 at 还是逗号、带不带年份，都认出是哪一天', async () => {
  const { parseClaude } = await import('../lib/agent/usage.mjs');
  const now = new Date(2026, 11, 26, 3, 38).getTime(), week = s => parseClaude(`Current week (all models): 16% used · resets ${s} (America/Los_Angeles)`, now).week.resetAt;
  for (const s of ['Dec 30, 6pm', 'Dec 30 at 6pm', 'Dec 30, 2026, 6pm', 'Dec 30, 2026 at 6:00pm']) assert.equal(week(s), new Date(2026, 11, 30, 18).getTime(), s);
  assert.equal(week('Jan 1, 7:20am'), new Date(2027, 0, 1, 7, 20).getTime(), '跨年算到明年');
  assert.equal(week('6pm'), new Date(2026, 11, 26, 18).getTime(), '只有钟点的算最近的那个');
});
test('Agent 登录过期检测与一键登录入口（usage.mjs / switch.mjs / chat.js）', async () => {
  const { createUsage, parseClaude } = await import('../lib/agent/usage.mjs');
  const parsedNew = parseClaude(
    'Current session: 89% used · 3h 18m of 5h · resets Dec 12 at 12:10pm (America/Los_Angeles)\n' +
    'Current week (all models): 8% used · day 2 of 7 · resets Dec 17 at 6pm (America/Los_Angeles)',
    Date.parse('2026-12-12T10:00:00-08:00'),
  );
  assert.equal(parsedNew.five?.left, 11);
  assert.ok(parsedNew.five?.resetAt > 0, '应解析含中间耗时段的新版 Claude 5h 恢复时间');
  assert.equal(parsedNew.week?.left, 92);
  assert.ok(parsedNew.week?.resetAt > 0, '应解析含 day X of 7 的新版 Claude 每周恢复时间');
  let loggedIn = false;
  const seenArgs = [];
  const usage = createUsage({
    run: async (bin, args) => {
      if (bin === 'claude' && args[0] === '-p') {
        seenArgs.push(args);
        return loggedIn ? 'Current session: 10% used\nCurrent week: 20% used' : 'Estimated cost: $0.0000';
      }
      if (bin === 'claude' && args[0] === 'auth') {
        return JSON.stringify({ loggedIn });
      }
      return '';
    },
  });
  assert.deepEqual(await usage.forModel('claude', 'claude-sonnet'), []);
  assert.ok(seenArgs[0]?.includes('--strict-mcp-config'), '查 Claude 额度必须带 --strict-mcp-config，不拉起 MCP 服务器');
  assert.equal(await usage.authNeeded('claude'), true, '未登录时应识别 authNeeded=true');

  loggedIn = true;
  usage.invalidate('claude');
  const wins = await usage.forModel('claude', 'claude-sonnet');
  assert.equal(wins.length, 2);
  assert.equal(await usage.authNeeded('claude'), false, '登录并失效缓存后应恢复额度显示');

  // 单独有周额度的模型（Fable）：「全部模型」每周和它自己的每周分开给，两份口径各显示各的
  // 时钟钉死在重置之前：用真实时间的话过了写死的重置时刻，周额度就被当成已重置
  const scoped = createUsage({ now: () => Date.parse('2026-12-13T12:00:00-08:00'), run: async () => 'Current session: 31% used · resets 12:30pm\nCurrent week (all models): 3% used · resets Dec 17 at 6pm\nCurrent week (Fable): 40% used · resets Dec 17 at 6pm' });
  const fable = await scoped.forModel('claude', 'claude-fable-5-2');
  assert.deepEqual(fable.map(w => [w.key, w.label, w.left]), [['five', '5 小时', 69], ['week', '每周', 97], ['model', 'Fable 每周', 60]]);
  assert.deepEqual((await scoped.forModel('claude', 'claude-opus-5-5')).map(w => w.key), ['five', 'week'], '别的模型不带 Fable 那份');

  // 验证 SWR：过期后立即先返回旧缓存，同时后台刷新并触发 onFresh
  let clk = 1000, calls = 0, freshCount = 0;
  const swr = createUsage({
    ttl: 500,
    now: () => clk,
    onFresh: () => { freshCount++; },
    run: async () => { calls++; return `Current session: ${calls * 10}% used`; },
  });
  const first = await swr.forModel('claude', 'claude-opus');
  assert.equal(first[0].left, 90);
  clk += 1000; // 超过 TTL
  const stale = await swr.forModel('claude', 'claude-opus');
  assert.equal(stale[0].left, 90, '过期瞬间应立即返回旧缓存');
  await until(() => freshCount === 1, '后台刷新完成后触发 onFresh 通知前端热更新');
  const next = await swr.forModel('claude', 'claude-opus');
  assert.equal(next[0].left, 80, '刷新后应读到新值');
});
test('对话页：过了恢复时间的额度当场按恢复显示；没登录给登录钮、登录过期的提示旁也给；换模型不清掉已有的额度圈', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: '你好', at: 1 }, { k: 'note', text: 'Claude 登录过期了，需要重新登录', at: 2 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=demo`);
    await page.waitForSelector('.row.note .loginbtn');
    const models = ['opus', 'sonnet'].map(model => ({ agent: 'claude', model, name: model, group: 'Claude' }));
    const post = m => page.evaluate(x => postMessage(x, '*'), m);
    const tune = model => post({ catbox: 'tune', models, agent: 'claude', model, effort: '' });
    const usage = (windows, more = {}) => post({ catbox: 'usage', agent: 'claude', model: 'opus', windows, ...more });
    const tips = () => page.$$eval('#usage [role="img"]', els => els.map(e => e.getAttribute('aria-label')).join());
    await tune('opus');
    await usage([{ key: 'five', label: '5 小时', left: 0, resetAt: Date.now() - 1000 }]);
    await page.waitForSelector('#usage .ring', { state: 'attached' });
    assert.equal(await tips(), '5 小时还剩 100%');
    await usage([{ key: 'image', label: '生图', left: 0, resetAt: Date.now() - 1000 }]);
    await page.waitForSelector('#usage .qdot.ok', { state: 'attached' });
    await usage([{ key: 'five', label: '5 小时', left: 40, resetAt: 0 }]);
    await page.waitForSelector('#usage .ring', { state: 'attached' });
    await tune('sonnet');
    assert.equal(await tips(), '5 小时还剩 40%', '换模型时额度圈还在');
    await usage([], { model: 'sonnet', authNeeded: true });
    const login = await page.waitForSelector('#login-slot .loginbtn', { state: 'attached' });
    assert.equal(await login.evaluate(e => getComputedStyle(e).whiteSpace), 'nowrap', '窄屏上不折行');
  } finally { await page.close(); srv.close(); }
});

test('外壳：存着的额度过了恢复时间，不等例行的那一轮就重拉', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-usage-due-'));
  const box = createCatbox({ home: top, selfDir: platRoot, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  let asked = 0;
  try {
    await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<p>话</p>' }));
    await page.route('**/api/chat/model?*', r => r.fulfill({ json: { agent: 'claude', model: 'opus', effort: '', tunes: {}, models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude' }] } }));
    await page.route('**/api/chat/image?*', r => r.fulfill({ json: { options: [] } }));
    await page.route('**/api/chat/usage?*', r => { if (r.request().url().includes('models=')) asked++; return r.fulfill({ json: { windows: [{ key: 'five', label: '5 小时', left: 0, resetAt: 1000 }], byModel: {} } }); });
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await until(async () => { await page.clock.runFor(1000); return asked && await page.evaluate(() => !!localStorage.getItem('catbox.usageCache')); }, '打开时取一次额度并写入缓存');
    const first = asked;
    // 例行重拉要隔 170 秒，这里只拨一分钟（分步拨钟，确保缓存落盘后再触发定时重拉）
    await page.clock.runFor(30000);
    await page.clock.runFor(30000);
    await until(() => asked > first, '到点的额度马上重拉');
  } finally { await page.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
});

test('本地 Agent（Goose + Ollama）与本地生图（mflux）接入及切走即时卸载内存', async () => {
  const { BUILTIN_AGENTS, IMAGE_AGENTS, IMAGE_MODELS } = await import('../lib/agent/agents.mjs');
  const { unloadOllama } = await import('../lib/agent/local.mjs');
  const { createAgentHost } = await import('../lib/agent/host.mjs');

  assert.ok(BUILTIN_AGENTS.some(a => a.id === 'goose' && a.local), '应内置本地 Goose Agent');
  assert.ok(IMAGE_AGENTS.includes('local') && IMAGE_MODELS.local.includes('z-image-turbo'), '应内置本地 Z-Image 生图选项');

  // 验证 unloadOllama 向 /api/ps 查到已加载模型并发送 keep_alive: 0
  const calls = [];
  const unloaded = await unloadOllama({
    fetchImpl: async (u, opt) => {
      calls.push({ u, body: opt?.body ? JSON.parse(opt.body) : null });
      if (u.endsWith('/api/ps')) return { ok: true, json: async () => ({ models: [{ name: 'qwen3.5:9b' }] }) };
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.deepEqual(unloaded, ['qwen3.5:9b']);
  assert.equal(calls.find(c => c.u.endsWith('/api/generate'))?.body?.keep_alive, 0);

  // 验证最后一个本地会话 close（如切走 Agent）时立刻触发 unloadLocal，且有其他本地会话时不误卸载
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-local-host-'));
  let ensured = 0, unloadCount = 0;
  const fakeDriver = () => ({
    kind: 'acp',
    id: () => 'local-1',
    async start() {},
    async history() { return []; },
    send() {},
    close() {},
  });
  const host = createAgentHost({
    runtimeDir: top,
    drivers: { goose: fakeDriver, claude: fakeDriver },
    ensureLocal: async () => { ensured++; return true; },
    unloadLocal: async () => { unloadCount++; },
    version: async () => '',
  });
  try {
    await host.open('p1', { cwd: top, spec: { agent: 'goose', tune: { model: 'qwen3.5:9b' } } });
    await host.open('p2', { cwd: top, spec: { agent: 'goose', tune: { model: 'qwen3.5:9b' } } });
    assert.equal(ensured, 2, '打开本地会话前应按需确保 Ollama 就绪');
    host.close('p1');
    assert.equal(unloadCount, 0, '还有 p2 在使用本地模型时不应提前卸载');
    host.close('p2');
    assert.equal(unloadCount, 1, '最后一个本地会话关闭/切走后应立刻卸载 Ollama 模型释放内存');

    // 验证无缝切换：keepHistory=true 时切到另一家 Agent 仍完整保留原有聊天记录，不触发空跑交接轮
    const sA = await host.open('seamless', { cwd: top, spec: { agent: 'goose', tune: { model: 'qwen3.5:9b' } } });
    sA.send('第一句来自旧 Agent');
    host.close('seamless');
    const sB = await host.open('seamless', {
      cwd: top,
      spec: { agent: 'claude', keepHistory: true, notes: '请先读交接稿再回答下一句' },
    });
    const snap = sB.snapshot();
    assert.ok(snap.items.some(x => x.k === 'me' && x.text === '第一句来自旧 Agent'), '无缝切换后应完整保留原对话历史气泡');
    assert.equal(snap.phase, 'idle', '无缝切换不应立刻空跑一轮读交接稿，应直接就绪等待用户发下一句');
  } finally {
    host.closeAll();
    // 关掉时落的缓存是按对话排队的异步写，clearCache 排在同一条队尾：等它完，写盘就都完了，再删目录
    await Promise.all(['p1', 'p2', 'seamless'].map(id => host.clearCache(id)));
    await rm(top, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('CodeBuddy 额度：从会话记录里读这个模型用了多少、几点恢复，共用名单和连字符写法都对得上，没记录的模型不显示', async () => {
  const { parseCodebuddyQuota, codebuddyFor, createUsage } = await import('../lib/agent/usage.mjs');
  const line = q => JSON.stringify({ providerData: { rawUsage: { credit: 0, quota: q, model_calls: [{ model: 'x' }] } } });
  const text = [line({ model: 'demo-free', percent: 10, reset_at: '2000', shared_models: ['demoalt'] }), line(null), line({ model: 'demo-free', percent: 35, reset_at: '2000', shared_models: ['demoalt'] })].join('\n');
  const q = parseCodebuddyQuota(text);
  assert.deepEqual(q, { 'demo-free': { left: 65, resetAt: 2000000, shared: ['demoalt'] } }, '同一模型取最后一条，null 跳过');
  assert.equal(codebuddyFor(q, 'demofree')?.left, 65, '去掉连字符对上');
  assert.equal(codebuddyFor(q, 'demoalt')?.left, 65, '共用名单对上');
  assert.equal(codebuddyFor(q, 'other'), null);
  let clk = 1000000;
  const usage = createUsage({ now: () => clk, cbQuota: async () => q });
  assert.deepEqual(await usage.forModel('codebuddy', 'demo-free'), [{ key: 'model', label: '额度', left: 65, resetAt: 2000000 }]);
  assert.deepEqual(await usage.forModel('codebuddy', 'other'), [], '没用过的模型不显示');
  assert.ok(usage.has('codebuddy'));
});

test('Antigravity 登录过没有：看最近几次日志里有没有登录成功，只有目录或只有「没登录」不算（不然一查额度就弹登录页）', async () => {
  const { agyLoggedIn } = await import('../lib/agent/usage.mjs');
  const fs = await import('node:fs'), os = await import('node:os'), p = await import('node:path');
  const top = fs.mkdtempSync(p.join(os.tmpdir(), 'catbox-agylogin-'));
  try {
    assert.equal(agyLoggedIn(p.join(top, 'nope')), false, '没有目录');
    fs.mkdirSync(p.join(top, 'log'));
    assert.equal(agyLoggedIn(top), false, '只有空目录');
    fs.writeFileSync(p.join(top, 'log', 'cli-20260101_000000.log'), 'You are not logged into Antigravity.\n');
    assert.equal(agyLoggedIn(top), false, '只有没登录的日志');
    fs.writeFileSync(p.join(top, 'log', 'acp-server-20260102_000000-1.log'), 'You are not logged into Antigravity.\nOAuth: authenticated successfully as someone@example.com\n');
    assert.equal(agyLoggedIn(top), true, '登录成功过');
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('会话先记进「其他」、后来认出是哪段对话的：改归属接着数，不数两遍', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-usage-move-'));
  const home = path.join(top, 'home'), codexRoot = path.join(top, 'codex'), day = path.join(codexRoot, '2026', '12', '11');
  await mkdir(day, { recursive: true }); await mkdir(home, { recursive: true });
  const id = '11111111-2222-3333-4444-555555555555';
  await writeFile(path.join(day, `rollout-x-${id}.jsonl`), `${JSON.stringify({ type: 'event_msg', timestamp: '2026-12-11T10:00:00Z', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 }, total_token_usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } } } })}\n`);
  let book = {};
  const none = path.join(top, 'none');
  const tokens = createTokens({ home, tree: { nodes: async () => [{ id: 'x', name: 'x', dir: path.join(top, 'x') }] }, talks: { all: async () => book }, claudeRoot: none, codexRoot, agyRoot: none, codebuddyRoot: none, gooseDb: none, refreshMs: 0 });
  try {
    assert.equal((await tokens.scan(true)).grandTotal.total, 150);
    book = { x: { natives: { codex: id } } };
    const after = await tokens.scan(true);
    assert.equal(after.grandTotal.total, 150, '总数不翻倍');
    assert.equal(after.byId.x.own.total, 150, '算到认出的那段名下');
  } finally { tokens.close?.(); await rm(top, { recursive: true, force: true }); }
});
