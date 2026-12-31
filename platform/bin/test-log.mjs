#!/usr/bin/env node
// 优化、模拟两类的进度记录（Agent 照 catbox-test-optimize、catbox-test-user 技能跑时用）：各记进数据目录自己那份（TEST_TIERS 的 file），
// 测试页那一排一次一根柱子，跑着的那根一闪一闪，点开看测了哪些、找到的问题。--tier 必填：review（优化）或 tester（模拟）。
//   node bin/test-log.mjs --tier <类> start [--stop <停止条件>]                开一次（同一类同一时间只有一次在跑，上一次没收尾的当作中断收掉）；
//                                                                          模拟时用户说了什么情况下停（时间、额度、找到几个问题……），照原话写进 --stop，没说就一直跑到用户喊停
//   node bin/test-log.mjs --tier <类> now --name <正在做什么>                     开做一项（几项同时做就各记一次；测试页「正在测」显示，记 item 时摘掉）
//   node bin/test-log.mjs --tier <类> item --name <做了什么> --ok|--fail|--skip [--note <说明>] [--ms <毫秒>]
//   node bin/test-log.mjs --tier <类> bug --title <问题> --status fixed|triage|todo [--detail <怎么出的、怎么修的>] [--commit <提交>]；同名的再记一次就是改它的状态
//   node bin/test-log.mjs --tier <类> finish [--note <收尾说明>]                   收尾（做完或用户喊停）
//   node bin/test-log.mjs --tier <类> show                                     打印正在跑的这次
//   node bin/test-log.mjs --tier <类> since                                    上一次收了尾的从哪个提交开始：打印时间、起点提交和从那以后的提交（优化上溯只到这里）
import '../lib/help.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codeStamp, MANUAL_TIERS, testHome } from '../core/dev.mjs';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { withFileLock } from '../lib/portable.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = n => args.includes(`--${n}`);
const val = n => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : ''; };
const die = m => { console.error(m); process.exit(2); };
const stop = m => { throw new Error(m); };   // 锁里不能直接退出，锁目录会留下
const tier = MANUAL_TIERS.find(t => t.id === val('tier')) || die(`要 --tier ${MANUAL_TIERS.map(t => `${t.id}（${t.name}）`).join(' 或 ')}`);
const file = path.join(testHome(plat), tier.file);
const cmd = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !['--ok', '--fail', '--skip'].includes(args[i - 1])))[0];
const what = `${tier.name}测试`;

const tally = r => {
  r.pass = r.items.filter(i => i.ok).length;
  r.fail = r.items.filter(i => !i.ok && !i.skipped).length;
  r.skipped = r.items.filter(i => i.skipped).length;
  r.ok = r.fail === 0;
  r.durationMs = Date.now() - r.at;
};
const close = (r, note) => { tally(r); delete r.running; delete r.doing; if (note) r.note = note; };

const chatId = process.env.CATBOX_EDIT_ID || '';
const git = a => { try { return execFileSync('git', a, { cwd: plat, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { return ''; } };
const touch = r => { r.updatedAt = Date.now(); if (!r.chat && chatId) r.chat = chatId; };

// 几项同时在记：读、改、写整段排队，不然后写的盖掉先写的
const run = async () => {
  const book = await readJson(file, { runs: [] });
  const runs = Array.isArray(book?.runs) ? book.runs : [];
  const cur = runs.find(r => r.running);
  if (cmd === 'start') {
    if (cur) close(cur, '中断：开了新的一次');
    const stopWhen = val('stop').trim();
    const r = { ...(stopWhen ? { stopWhen } : {}), at: Date.now(), updatedAt: Date.now(), ...(chatId ? { chat: chatId } : {}), stamp: codeStamp(plat), head: git(['rev-parse', 'HEAD']), running: true, kind: tier.id, items: [], bugs: [], ok: true, pass: 0, fail: 0, skipped: 0, durationMs: 0, platform: process.platform };
    runs.unshift(r);
    if (runs.length > 30) runs.length = 30;
    console.log(`${what}开始：${r.at}`);
  } else if (cmd === 'now') {
    if (!cur) stop(`没有正在跑的${what}，先 start`);
    const name = val('name') || stop('要 --name');
    cur.doing = [...new Set([...(cur.doing || []), name])];
    touch(cur);
  } else if (cmd === 'item') {
    if (!cur) stop(`没有正在跑的${what}，先 start`);
    const name = val('name') || stop('要 --name');
    cur.doing = (cur.doing || []).filter(n => n !== name);
    const status = flag('ok') ? 'ok' : flag('fail') ? 'fail' : flag('skip') ? 'skip' : stop('要 --ok、--fail 或 --skip');
    cur.items.push({ name, ok: status === 'ok', ...(status === 'skip' ? { skipped: true } : {}), note: val('note'), ...(val('ms') ? { durationMs: Number(val('ms')) } : {}), at: Date.now() });
    tally(cur);
    touch(cur);
  } else if (cmd === 'bug') {
    if (!cur) stop(`没有正在跑的${what}，先 start`);
    const status = val('status');
    if (!['fixed', 'triage', 'todo'].includes(status)) stop('--status 只认 fixed、triage、todo');
    const title = val('title') || stop('要 --title');
    const old = cur.bugs.find(b => b.title === title);   // 同名的是同一个问题：后来修好了就改它的状态，不另记一条
    if (old) Object.assign(old, { status, detail: val('detail') || old.detail, commit: val('commit') || old.commit, at: Date.now() });
    else cur.bugs.push({ title, status, detail: val('detail'), commit: val('commit'), at: Date.now() });
    tally(cur);
    touch(cur);
  } else if (cmd === 'finish') {
    if (!cur) stop(`没有正在跑的${what}`);
    close(cur, val('note'));
    console.log(`${what}收尾：测了 ${cur.items.length} 项，过了 ${cur.pass}，没过 ${cur.fail}，找到 ${cur.bugs.length} 个问题（修了 ${cur.bugs.filter(b => b.status === 'fixed').length}，待议 ${cur.bugs.filter(b => b.status === 'triage').length}）`);
  } else if (cmd === 'show') {
    console.log(JSON.stringify(cur || null, null, 1));
    return;
  } else if (cmd === 'since') {
    // 上一次收了尾的（正在跑的这次不算）：起点是它开始时的提交；老记录没记就按开始时间在 main 上找
    const last = runs.find(r => !r.running);
    if (!last) { console.log(`还没做过${what}：上溯看最近一周的提交`); process.exit(0); }
    const from = last.head || git(['rev-list', '-1', `--before=${new Date(last.at).toISOString()}`, 'HEAD']);
    const log = from ? git(['log', '--no-merges', '--format=%h %s', `${from}..HEAD`]) : '';
    console.log(`上一次${what}：${new Date(last.at).toLocaleString()}，起点提交 ${from ? from.slice(0, 9) : '找不到'}；从那以后 ${log ? log.split('\n').length : 0} 个提交`);
    if (log) console.log(log.split('\n').map(l => l.length > 160 ? `${l.slice(0, 160)}…` : l).join('\n'));
    return;
  } else stop('用法见文件开头：start | now | item | bug | finish | show | since');
  await writeJson(file, { runs });
};
try {
  if (cmd === 'show' || cmd === 'since') await run();
  else await withFileLock(file, run, { waitMs: 30000 });
} catch (e) { die(e.message); }
