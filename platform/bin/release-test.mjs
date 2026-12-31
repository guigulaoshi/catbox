#!/usr/bin/env node
// 模拟那类里的长程脚本（只在模拟时跑，不进 npm test）：用真的 Agent、真的起停、连别的电脑，一跑几分钟到几十分钟、要花额度。
//   node platform/bin/release-test.mjs                 跑全部（test/release/*.release.mjs）
//   node platform/bin/release-test.mjs agents remote   只跑这几组（agents：Agent 回话与互测、换家接手；remote：连别的电脑；lifecycle：整套起停；scan：逐文件 Agent 扫描和历史扫描）
//   node platform/bin/release-test.mjs pair <配对地址> <证书指纹>  先跟别的电脑配对（那台电脑「设置 › 连接 › 设备 › 连一台新的」给的地址和指纹），remote 组才有得测
//   node platform/bin/release-test.mjs hosts            看配过哪几台
// 环境变量 CATBOX_RELEASE_AGENTS=claude,codex 只测这几家。结果记进数据目录的 release-tests.json（测试页「模拟」那一排），退出码不是 0 就是有没过的。
import '../lib/help.mjs';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { codeStamp, recordTestRun } from '../core/dev.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pair, readHosts, releaseHome } from '../test/release/_remote.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(plat, 'test', 'release');
const [cmd, ...rest] = process.argv.slice(2);

if (cmd === 'pair') {
  if (!rest[1]) { console.error('用法：release-test.mjs pair <配对地址> <证书指纹>'); process.exit(1); }
  try { const h = await pair(rest[0], rest.slice(1).join('')); console.log(`配上了：${h.name}（${h.base}，证书指纹 ${h.pin.slice(0, 16)}…）`); }
  catch (e) { console.error(e.message); process.exit(1); }
  process.exit(0);
}
if (cmd === 'hosts') {
  const list = readHosts();
  if (!list.length) console.log('还没配过别的电脑');
  for (const h of list) console.log(`${h.name}\t${h.base}`);
  process.exit(0);
}

const groups = process.argv.slice(2);
const files = readdirSync(dir).filter(f => f.endsWith('.release.mjs') && (!groups.length || groups.includes(f.replace(/\.release\.mjs$/, '')))).map(f => path.join('test', 'release', f));
if (!files.length) { console.error(`没有这几组：${groups.join('、')}（有：${readdirSync(dir).filter(f => f.endsWith('.release.mjs')).map(f => f.replace(/\.release\.mjs$/, '')).join('、')}）`); process.exit(1); }
const started = Date.now(), stamp = codeStamp(plat), out = [];
const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=1800000', '--test-reporter=spec', ...files], { cwd: plat, env: { ...process.env, CATBOX_RELEASE: '1' }, stdio: ['inherit', 'pipe', 'pipe'] });
child.stdout.on('data', d => { process.stdout.write(d); out.push(d); });
child.stderr.on('data', d => { process.stderr.write(d); out.push(d); });
child.on('close', async code => {
  const text = Buffer.concat(out).toString('utf8');
  // spec（ℹ pass 3）和 TAP（# pass 3）两种输出都认：Windows 上不是终端时 node 给的是 TAP
  const num = k => Number(new RegExp(`^(?:ℹ|#) ${k} (\\d+)`, 'm').exec(text)?.[1] || 0);
  const failed = [...new Set([...text.matchAll(/^(?:not ok \d+ - |✖ )(.+?)(?: \([\d.]+ms\))?$/gm)].map(m => m[1]).filter(n => !/^failing tests:?$/.test(n)))];
  const entry = { at: started, stamp, durationMs: Date.now() - started, ok: code === 0, pass: num('pass'), fail: num('fail'), skipped: num('skipped'), ...(groups.length ? { partial: true } : {}), groups: files.map(f => path.basename(f, '.release.mjs')), failed, platform: process.platform };
  // 模拟时由 test-log.mjs 记成那一次里的一项，这里不另记一根柱子
  if (!process.env.CATBOX_TEST_NO_RECORD) await recordTestRun(path.join(releaseHome(), 'release-tests.json'), entry);
  console.log(`\n长程脚本：过了 ${entry.pass}，没过 ${entry.fail}，跳过 ${entry.skipped}，用了 ${Math.round(entry.durationMs / 60000)} 分钟${failed.length ? `\n没过的：\n  ${failed.join('\n  ')}` : ''}`);
  process.exit(code ?? 1);
});
