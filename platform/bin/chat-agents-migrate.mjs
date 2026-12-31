#!/usr/bin/env node
// 手动把各对话的 .catbox/context.md 搬成 AGENTS.md（core/agents-move.mjs）：主服务起来时已经自动搬过一次，这里给后来又放进来的老对话用。默认空跑只列要改什么，--write 真写。
// 用法：node bin/chat-agents-migrate.mjs [--write] [--chats <对话总目录>] [--roots <roots.json>] [--backup <目录>]
// 对话总目录也可由 CATBOX_CHATS 环境变量给（隔离实例装自定义目录时用）；--chats 显式指定时优先。
import '../lib/help.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { moveAgents, rootBooks } from '../core/agents-move.mjs';
import { homeDir, tildify } from '../lib/home.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), root = path.dirname(plat), home = homeDir(plat);
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const write = process.argv.includes('--write'), chatsDir = path.resolve(arg('--chats', process.env.CATBOX_CHATS || path.join(root, 'chats')));
const roots = arg('--roots', ''), books = [...(roots ? [roots] : []), ...rootBooks(home, process.env.CATBOX_DATA || path.join(chatsDir, '.catbox'))];
const backup = path.resolve(arg('--backup', path.join(root, 'runtime', 'handoffs', `chat-agents-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
const plan = await moveAgents({ chatsDir, books, backup, write });
for (const p of plan) console.log(`${p.how}：${tildify(p.from)} → ${tildify(p.to)}${p.error ? `（${p.error}）` : ''}`);
if (plan.some(p => p.error)) process.exitCode = 1;
// 一段都没改就没有备份目录，不提备份
console.log(!plan.length ? '没有要改的对话' : write ? `改了 ${plan.length} 段对话，原样备份在 ${tildify(backup)}` : `空跑：要改 ${plan.length} 段对话（加 --write 真写）`);
