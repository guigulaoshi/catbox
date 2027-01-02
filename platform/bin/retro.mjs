#!/usr/bin/env node
// 复盘：推成、上线之后看这一轮效率怎样。数据从测试和发布的记录里算，结论由 Agent 写了存下，下一轮带出来对照。
//   node platform/bin/retro.mjs push                 这一轮推送：跑了几趟、没过在哪、时间花在哪、跟平时比、上次定的改进
//   node platform/bin/retro.mjs release              这一轮上线：导出测试和发布
//   node platform/bin/retro.mjs push --save '<结论>'   存下这一轮的结论和要改的（写「-」从标准输入读），下次复盘时列出来
import '../lib/help.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishText, roundFacts, roundText, since } from '../core/retro.mjs';
import { writeJson } from '../lib/agent/jsonfile.mjs';
import { releaseHome } from '../test/release/_remote.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), home = releaseHome(), book = path.join(home, 'retros.json');
const read = f => { try { return JSON.parse(readFileSync(path.join(home, f), 'utf8')); } catch { return null; } };
const [kind, flag, ...rest] = process.argv.slice(2);
if (!['push', 'release'].includes(kind) || (flag && flag !== '--save')) { console.error('用法：retro.mjs push|release [--save <结论>]'); process.exit(2); }

const runs = read(kind === 'push' ? 'push-tests.json' : 'export-tests.json')?.runs || [], publishes = kind === 'release' ? read('release-runs.json')?.runs || [] : [];
const facts = roundFacts(kind === 'push' ? runs : since(runs, publishes));
const kept = read('retros.json')?.list || [];
if (flag) {
  const note = (rest[0] === '-' ? readFileSync(0, 'utf8') : rest.join(' ')).trim();
  if (!note) { console.error('没写结论'); process.exit(2); }
  await writeJson(book, { list: [{ at: Date.now(), kind, note, tries: facts?.tries || 0, minutes: Math.round((facts?.testMs || 0) / 60e3) }, ...kept].slice(0, 100) });
  console.log('记下了'); process.exit(0);
}
if (!facts && !publishes.length) { console.log('还没有记录'); process.exit(0); }
const out = facts ? roundText(facts, kind === 'push' ? '推送测试' : '导出测试') : [];
if (facts?.head && facts.prevHead) try { out.push(`  这一轮带上去 ${execFileSync('git', ['rev-list', '--count', `${facts.prevHead}..${facts.head}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim()} 个提交`); } catch { /* 旧提交已经不在了 */ }
out.push(...publishText(publishes));
const last = kept.find(x => x.kind === kind);
if (last) out.push(`上次复盘（${new Date(last.at).toLocaleDateString('zh-CN')}，${last.tries} 趟、机器在测 ${last.minutes} 分钟）定的：\n${last.note.split('\n').map(l => `  ${l}`).join('\n')}`);
console.log(out.join('\n'));
