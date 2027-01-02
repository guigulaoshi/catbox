// 复盘：一轮从上次全过之后算到这次全过；几趟、卡在哪、只挂 Windows 几趟、同一条反复没过、跟平时比；上次存的结论带出来；发布按次算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishText, roundFacts, roundsOf, roundText, since } from '../core/retro.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const M = 60e3, T0 = new Date(2026, 5, 1, 9).getTime();
const step = (id, ok, ms, names = [], note = '') => ({ id, name: id === 'windows' ? 'Windows 实机' : `步骤${id}`, ok, skipped: false, note, durationMs: ms, ...(ok ? {} : { failures: names.map(name => ({ name })) }) });
const run = (min, ok, steps, more = {}) => ({ at: T0 + min * M, durationMs: Math.max(...steps.map(s => s.durationMs)), ok, steps, ...more });
const RUNS = [
  run(0, true, [step('unit', true, 2 * M), step('windows', true, 8 * M)], { head: 'aaa' }),
  run(60, false, [step('unit', true, 2 * M), step('windows', false, 10 * M, ['删不掉目录'])]),
  run(75, true, [step('unit', true, M)], { partial: true }),
  run(80, false, [step('unit', false, 2 * M, ['算错了']), step('windows', false, 10 * M, ['删不掉目录'])]),
  run(100, true, [step('unit', true, 400, [], '这份代码已经测过、全过'), step('windows', true, 12 * M)], { head: 'bbb' }),
].reverse();

test('一轮的事实：只跑几步的不算一趟，认过的步不算花时间', () => {
  assert.deepEqual(roundsOf(RUNS).map(r => [r.done, r.tries.length]), [[true, 3], [true, 1]]);
  const f = roundFacts(RUNS);
  assert.deepEqual([f.done, f.tries, f.testMs / M, (f.to - f.from) / M, f.onlyWindows, f.head, f.prevHead], [true, 3, 32, 52, 1, 'bbb', 'aaa']);
  assert.deepEqual(f.repeated, [['删不掉目录', 2]]); assert.deepEqual(f.failedSteps, [['Windows 实机', 2], ['步骤unit', 1]]); assert.deepEqual(f.cost.map(s => s.name), ['Windows 实机']);
  assert.deepEqual(f.usual, { rounds: 1, tries: 1, firstPass: 1, lastMs: 8 * M });
  const text = roundText(f, '推送测试').join('\n');
  assert.match(text, /^推送测试：跑了 3 趟才全过，从头到尾 52 分钟，其中机器在测 32 分钟（前 1 轮：一趟就过的 1 轮，通常 1 趟）/); assert.match(text, /只挂在 Windows 上的 1 趟/); assert.match(text, /最后一趟 12 分钟（通常 8 分钟）/);
  assert.match(roundText(roundFacts(RUNS.slice(-1)), '推送测试')[0], /^推送测试：一趟就过，/);
  assert.match(roundText(roundFacts(RUNS.slice(1)), '推送测试')[0], /跑了 2 趟，还没全过/); assert.equal(roundFacts([]), null);
});

test('发布：上次发成之后的几次算一轮，没成的写原因；导出测试只算上次发成之后的', () => {
  const pub = (min, ok, more = {}) => ({ at: T0 + min * M, durationMs: 20 * M, ok, stages: [{ name: '等 GitHub 测试', ms: 15 * M }], ...more }), list = [pub(300, true), pub(200, false, { why: '安装包没打出来\n细节' }), pub(0, true)];
  const text = publishText(list).join('\n');
  assert.match(text, /^发布：跑了 2 次，发出去了，共 40 分钟（通常一次 20 分钟）/); assert.match(text, /没成（20 分钟）：安装包没打出来$/m); assert.match(text, /最后一次各段：等 GitHub 测试 15 分钟/);
  assert.deepEqual(since([{ at: T0 - M }, { at: T0 + M }], list), [{ at: T0 + M }]); assert.deepEqual(publishText([]), []);
});

test('命令行：打出这一轮，存下的结论下次带出来；没有记录、写错参数都不崩', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-retro-'));
  const cli = (...a) => execFileSync(process.execPath, [path.join(plat, 'bin', 'retro.mjs'), ...a], { env: { ...process.env, CATBOX_HOME: home }, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    assert.match(cli('push'), /还没有记录/);
    await writeFile(path.join(home, 'push-tests.json'), JSON.stringify({ runs: RUNS }));
    assert.match(cli('push', '--save', '先在 Windows 上跑一遍再推'), /记下了/);
    assert.match(cli('push'), /跑了 3 趟才全过[\s\S]*上次复盘（.+，3 趟、机器在测 32 分钟）定的：\n {2}先在 Windows 上跑一遍再推/);
    assert.doesNotMatch(cli('release'), /先在 Windows/);
    assert.equal(JSON.parse(await readFile(path.join(home, 'retros.json'), 'utf8')).list.length, 1);
    assert.throws(() => cli('别的'));
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
