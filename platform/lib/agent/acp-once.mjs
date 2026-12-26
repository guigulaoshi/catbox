#!/usr/bin/env node
// 借 ACP 跑一轮：给没有「-p 一次性」命令的 Agent 当一次性命令用（认视频、打分、设置里的「试一下」）。
// 用法：echo 提示 | node acp-once.mjs <命令> [ACP 参数…] [--model 模型] [--effort 强度]
// 提示从标准输入进，Agent 回的字打到标准输出；要权限的一律放行（和对话一样）。
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createAcpDriver } from './drivers/acp.mjs';

export function parseArgs(argv) {
  const args = [...argv], take = flag => { const i = args.lastIndexOf(flag); return i > 0 && i < args.length - 1 ? args.splice(i, 2)[1] : ''; };
  const effort = take('--effort'), model = take('--model');
  const [bin, ...rest] = args;
  return { bin, args: rest, model, effort };
}

// 一次性的活等到 Agent 自己说完才算完，不按静默提前结算（promptSettleMs: 0）：中途停顿时会拿到半截回答
export function once({ bin, args, model, effort, prompt, cwd = process.cwd(), timeoutMs = 600000 }) {
  return new Promise((resolve, reject) => {
    let text = '', d = null;
    const timer = setTimeout(() => { d?.close(); reject(new Error('等太久了')); }, timeoutMs);
    const end = (fn, v) => { clearTimeout(timer); d?.close(); fn(v); };
    d = createAcpDriver({ bin, args, cwd, model, effort, tune: 'config', promptSettleMs: 0 }, ev => {
      if (ev.t === 'ai') text += ev.text;
      else if (ev.t === 'turn' && ev.phase === 'done') end(resolve, text);
      else if (ev.t === 'turn' && ev.phase === 'error') end(reject, new Error(ev.error || '出错了'));
      else if (ev.t === 'exit') end(reject, new Error(ev.error || '退出了'));
      else if (ev.t === 'ask') end(reject, new Error('它要问你，一次性的活答不了'));
    });
    d.start().then(() => d.send(prompt), e => end(reject, e));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.bin) { console.error('用法：echo 提示 | node acp-once.mjs <命令> [ACP 参数…] [--model 模型] [--effort 强度]'); process.exit(1); }
  let prompt = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) prompt += chunk;
  try {
    process.stdout.write(await once({ ...opts, prompt: prompt.trim(), cwd: process.cwd() || tmpdir() }));
    process.exit(0);
  } catch (e) { console.error(e.message); process.exit(1); }
}
