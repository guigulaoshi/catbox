// 崩溃自愈、10 分钟 3 次滑动窗口熔断、clean-exit 标记与托管服务异常退出检测测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCrashGuard, crashPrompt } from '../core/crash-guard.mjs';
import { checkAndMarkRunning, createWindowBreaker, isPlannedRestart, markCleanExit } from '../app/crash-watch.mjs';
import { decideWatchdogAction } from '../bin/app-watchdog.mjs';
import { createProcs } from '../core/procs.mjs';

test('crash-guard：10 分钟内前 3 次允许自动拉起，第 4 次触发熔断；30 分钟内同类去重但熔断必报，窗口外恢复', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'crash-guard-'));
  let t = 1_700_000_000_000;
  const sent = [];
  const alerts = { report: async payload => { sent.push(payload); return { sent: payload.to }; } };
  const guard = createCrashGuard({ home, alerts, now: () => t, windowMs: 10 * 60e3, maxRetries: 3, alertCooldownMs: 30 * 60e3 });
  try {
    // 第 1 次：允许重启，发告警
    const r1 = await guard.report({ kind: 'main-server', label: '主服务', detail: 'killed', code: 15, restarted: true, logTail: 'err line 1' });
    assert.equal(r1.count, 1);
    assert.equal(r1.shouldRestart, true);
    assert.equal(r1.tripped, false);
    assert.equal(sent.length, 1);
    assert.match(sent[0].ask, /开 worktree 修好.*合回 main/);
    assert.doesNotMatch(sent[0].text, /worktree/, '对 Agent 的要求不混在给用户看的话里');
    assert.match(sent[0].text, /已自动拉起/);

    // 第 2、3 次（1 分钟后）：允许重启，冷却期内不重复刷屏派查
    t += 60e3;
    const r2 = await guard.report({ kind: 'main-server', label: '主服务', restarted: true });
    assert.equal(r2.count, 2);
    assert.equal(r2.shouldRestart, true);
    assert.equal(sent.length, 1);

    t += 60e3;
    const r3 = await guard.report({ kind: 'main-server', label: '主服务', restarted: true });
    assert.equal(r3.count, 3);
    assert.equal(r3.shouldRestart, true);
    assert.equal(sent.length, 1);

    // 第 4 次：触发熔断（不再自动拉起），且熔断通知必发
    t += 60e3;
    const r4 = await guard.report({ kind: 'main-server', label: '主服务', restarted: false });
    assert.equal(r4.count, 4);
    assert.equal(r4.tripped, true);
    assert.equal(r4.shouldRestart, false);
    assert.equal(sent.length, 2, '首次触发熔断必须发出通知');
    assert.match(sent[1].text, /已停止自动拉起/);

    // 第 5 次（仍在熔断冷却期内）：继续保持熔断，不再刷屏
    t += 60e3;
    const r5 = await guard.report({ kind: 'main-server', label: '主服务', restarted: false });
    assert.equal(r5.tripped, true);
    assert.equal(sent.length, 2);

    // 过 35 分钟（超出 10 分钟熔断窗口且超出 30 分钟冷却）：恢复可自动拉起，重新告警
    t += 35 * 60e3;
    const r6 = await guard.report({ kind: 'main-server', label: '主服务', restarted: true });
    assert.equal(r6.count, 1);
    assert.equal(r6.tripped, false);
    assert.equal(r6.shouldRestart, true);
    assert.equal(sent.length, 3);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('crash-watch：滑动窗口熔断器与 clean-exit 标记准确识别非正常退出', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'crash-watch-'));
  let t = 1_700_000_000_000;
  try {
    const b = createWindowBreaker({ windowMs: 10 * 60e3, maxRetries: 3, now: () => t });
    assert.equal(b.hit('renderer').shouldRestart, true);
    assert.equal(b.hit('renderer').shouldRestart, true);
    assert.equal(b.hit('renderer').shouldRestart, true);
    const fourth = b.hit('renderer');
    assert.equal(fourth.tripped, true);
    assert.equal(fourth.shouldRestart, false);
    t += 60e3;
    assert.equal(b.hit('renderer').repeated, true, '熔断期间的轮询不重复告警或延长窗口');
    t += 60 * 60e3;
    assert.deepEqual([b.hit('renderer').shouldRestart, b.hit('renderer').repeated], [false, true], '停手以后过多久都不自己再起、不再报');
    b.revive('renderer');
    assert.equal(b.hit('renderer').shouldRestart, true, '真的又起来过了才从头数');
    b.revive('renderer');
    assert.equal(b.hit('renderer').count, 2, '没停手时起来了不清数：反复崩照样累计');

    // 首次启动：无旧记录，不算异常退出
    assert.equal(checkAndMarkRunning(dir, () => t).unclean, false);
    // 未调用 markCleanExit 就再次启动：识别为上次非正常退出
    t += 1000;
    assert.equal(checkAndMarkRunning(dir, () => t).unclean, true);
    // 正常退出后再启动：不算异常退出
    t += 1000;
    markCleanExit(dir, () => t);
    t += 1000;
    assert.equal(checkAndMarkRunning(dir, () => t).unclean, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('procs onCrash：托管服务异常退出触发回调，平台主动 stop 不触发', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'procs-crash-'));
  const crashScript = path.join(home, 'boom.mjs');
  const stayScript = path.join(home, 'stay.mjs');
  const readyFile = path.join(home, 'stay.ready');
  await writeFile(crashScript, 'process.exit(2);\n');
  await writeFile(stayScript, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(readyFile)}, String(process.pid));\nsetInterval(() => {}, 60000);\n`);
  const crashes = [];
  let onBoom;
  const boomDone = new Promise(r => { onBoom = r; });
  const cmdOf = f => `"${process.execPath.replace(/\\/g, '/')}" "${f.replace(/\\/g, '/')}"`;
  const node = {
    id: 'demo', name: '演示',
    services: [
      { name: '会崩的', port: 0, command: cmdOf(crashScript), cwd: home },
      { name: '正常的', port: 0, command: cmdOf(stayScript), cwd: home },
    ],
  };
  const procs = createProcs({
    home,
    tree: { nodes: async () => [node], find: async id => (id === 'demo' ? node : null), trail: async () => [node] },
    onCrash: info => { crashes.push(info); if (info.name === '会崩的') onBoom(info); },
  });
  let keep;
  try {
    // procs.start 内部对子进程调用了 unref()，Windows 下启动稍慢时需保活事件循环直到 onCrash 触发
    const timeout = new Promise((_, rej) => { keep = setTimeout(() => rej(new Error('等待 onCrash 超时')), 15000); });
    await procs.start('demo', '会崩的');
    const got = await Promise.race([boomDone, timeout]);
    clearTimeout(keep);
    assert.equal(got.owner, 'demo');
    assert.equal(got.name, '会崩的');
    assert.equal(got.code, 2);
    assert.ok(got.logFile && got.logFile.endsWith('.log'), 'onCrash 应携带托管服务日志路径');

    await procs.start('demo', '正常的');
    for (let i = 0; i < 200 && !existsSync(readyFile); i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(existsSync(readyFile), true, '常驻子进程启动就绪后再停，避免 Windows 下刚起壳就被拆成孤儿');
    await procs.stop('demo', '正常的');
    assert.equal(crashes.filter(x => x.name === '正常的').length, 0, '主动 stop 不触发 onCrash');
    assert.match(crashPrompt({ label: '测试', count: 1, restarted: true }), /已自动拉起/);
  } finally {
    clearTimeout(keep);
    await procs.stop('demo', '正常的', { hold: false }).catch(() => {});
    try { const p = Number(readFileSync(readyFile, 'utf8')); if (p > 0) process.kill(p); } catch { /* 已退出 */ }
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('procs onCrash：停得慢、最后被强行结束的服务，主动重启时不算异常退出', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'procs-slow-')), script = path.join(home, 'slow.mjs'), ready = path.join(home, 'ready');
  await writeFile(script, `import { writeFileSync } from 'node:fs';\nprocess.on('SIGTERM', () => {});\nwriteFileSync(${JSON.stringify(ready)}, String(process.pid));\nsetInterval(() => {}, 60000);\n`);
  const q = f => `"${f.replace(/\\/g, '/')}"`, crashes = [];
  const node = { id: 'demo', name: '演示', services: [{ name: '停得慢', port: 0, command: `${q(process.execPath)} ${q(script)}`, cwd: home }] };
  let changes = 0;
  const procs = createProcs({
    home, tree: { nodes: async () => [node], find: async () => node, trail: async () => [node] },
    onChange: () => { changes++; }, onCrash: info => { crashes.push(info); },
  });
  const until = async (cond, what) => { for (let i = 0; i < 300; i++) { if (cond()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`等不到：${what}`); };
  try {
    await procs.start('demo', '停得慢');
    await until(() => existsSync(ready), '服务起来');
    const before = changes;
    await procs.stop('demo', '停得慢', { hold: false });
    // 停完报一次、进程退出的消息到了再报一次
    await until(() => changes >= before + 2, '进程退出的消息');
    await new Promise(r => setImmediate(r));
    assert.deepEqual(crashes, []);
  } finally {
    await procs.stop('demo', '停得慢').catch(() => {});
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('app-watchdog：正常退出不拉起，非正常崩溃 10 分钟内前 3 次拉起、第 4 次熔断，窗口过期恢复', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'app-watchdog-'));
  let t = 1_700_000_000_000;
  try {
    // 正常退出：clean-exit >= running → 不拉起
    checkAndMarkRunning(dir, () => t);
    t += 500;
    markCleanExit(dir, () => t);
    assert.equal(decideWatchdogAction({ userData: dir, now: () => t }).action, 'clean');

    // 非正常崩溃：前 3 次 relaunch，第 4 次 trip
    t += 1000;
    checkAndMarkRunning(dir, () => t);
    assert.equal(decideWatchdogAction({ userData: dir, now: () => t }).action, 'relaunch');
    t += 60e3;
    assert.equal(decideWatchdogAction({ userData: dir, now: () => t }).action, 'relaunch');
    t += 60e3;
    assert.equal(decideWatchdogAction({ userData: dir, now: () => t }).action, 'relaunch');
    t += 60e3;
    const fourth = decideWatchdogAction({ userData: dir, now: () => t });
    assert.equal(fourth.action, 'trip');
    assert.equal(fourth.tripped, true);

    // 超过 10 分钟窗口后恢复可拉起
    t += 11 * 60e3;
    assert.equal(decideWatchdogAction({ userData: dir, now: () => t }).action, 'relaunch');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('isPlannedRestart：start.mjs 写下 restarting.json 期间看门狗静默跳过，过期后恢复监测', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'planned-restart-'));
  let t = 1_700_000_000_000;
  try {
    assert.equal(isPlannedRestart(dir, () => t), false);
    await mkdir(path.join(dir, 'run'), { recursive: true });
    await writeFile(path.join(dir, 'run', 'restarting.json'), JSON.stringify({ at: t, until: t + 60000, cmd: 'all' }));
    assert.equal(isPlannedRestart(dir, () => t + 1000), true, '计划内重启窗口内静默跳过');
    assert.equal(isPlannedRestart(dir, () => t + 60001), false, '窗口过期后恢复正常监测');
    await writeFile(path.join(dir, 'run', 'restarting.json'), JSON.stringify({ at: t, until: t + 60000, cmd: 'stop', stopped: true }));
    assert.equal(isPlannedRestart(dir, () => t + 3600000), true, '主动停止持续到下次启动');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('崩溃上报与启动失败页权限：main.mjs 所有 reportCrash 都传 logFile 且支持英文，start-fail 放行剪贴板写入', () => {
  const plat = path.dirname(import.meta.dirname);
  const mainSrc = readFileSync(path.join(plat, 'app', 'main.mjs'), 'utf8');
  assert.match(mainSrc, /permission === 'clipboard-sanitized-write' && isStartFail\(/, 'start-fail.html 的复制报错按钮需要放行 clipboard-sanitized-write');
  const calls = [...mainSrc.matchAll(/void reportCrash\(([\s\S]*?)\);\n/g)].map(m => m[1]);
  assert.ok(calls.length >= 4, `应覆盖全部崩溃上报点，实际只找到 ${calls.length} 处`);
  for (const call of calls) {
    assert.match(call, /\blogFile\b/, `reportCrash 漏传 logFile：${call.slice(0, 120)}`);
  }
  const enPrompt = crashPrompt({ label: 'Service "demo"', count: 1, restarted: true, detail: 'Managed service "demo" (port 4321) exited unexpectedly', code: 2, logFile: '/tmp/demo.log', lang: 'en' });
  assert.doesNotMatch(enPrompt, /[\u4e00-\u9fff]/, '英文模式崩溃文案不应混入中文');
  assert.match(enPrompt, /Log: \/tmp\/demo\.log/);
});
