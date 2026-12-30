#!/usr/bin/env node
// 功能包的后台代码在这里跑，每个功能包单独一个进程（约定见 docs/cards.md）：出错、死循环、超时只停它自己。
//   被 cards.mjs 用 fork 起：按消息调功能包 api.mjs 的 handle、tasks；跟父进程断开就退出。
//   watch：也是 cards.mjs 起的，父进程没了就把它报过来的功能包进程都收掉（死循环的自己退不了）。
//   命令行：node pack-run.mjs task <base64 的 JSON>：平台定时到点时跑一个后台任务；功能关了、包没了就把这条定时撤掉。
// 模板用同步过去的拷贝，跟 cards.mjs、portable.mjs 放在一起。
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { killTree } from './portable.mjs';

const freePort = () => new Promise((ok, no) => { const s = createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const listening = port => new Promise(ok => { const c = connect(port, '127.0.0.1'); c.on('connect', () => { c.destroy(); ok(true); }); c.on('error', () => ok(false)); });

async function serve() {
  const spec = JSON.parse(process.env.CATBOX_PACK);
  delete process.env.CATBOX_PACK;
  let service = null;
  // 自带的常驻服务：用到时才起，端口由这里给（环境变量 PORT），跟着这个进程一起收
  const ctx = {
    id: spec.id, dataDir: spec.data, chatDir: spec.chat, shared: spec.shared ? await import(pathToFileURL(spec.shared).href) : {},
    service() {
      if (!spec.service) throw new Error('card.json 没写 service');
      return (service ||= (async () => {
        const port = await freePort(), [bin, ...args] = spec.service;
        const p = spawn(bin === 'node' ? process.execPath : bin, args, { cwd: spec.dir, env: { ...process.env, PORT: String(port), DATA_DIR: spec.data }, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
        process.send({ service: p.pid || 0 });
        let dead = null;
        p.on('error', e => { dead = e; service = null; }); p.on('exit', code => { dead ||= new Error(`服务退出了（${code}）`); service = null; if (process.connected) process.send({ service: 0 }); });
        for (const end = Date.now() + 20e3; !dead && Date.now() < end;) { if (await listening(port)) return `http://127.0.0.1:${port}`; await new Promise(r => setTimeout(r, 100)); }
        if (!dead) p.kill();
        service = null;
        throw dead || new Error('服务一直没起来');
      })());
    },
  };
  let mod = null;
  process.on('message', async m => {
    try {
      mod ||= await import(pathToFileURL(path.join(spec.dir, 'api.mjs')).href);
      const out = m.task ? await mod.tasks[m.task](ctx) : await mod.handle(m.req, ctx);
      process.send({ no: m.no, out: out === undefined ? null : out });
    } catch (e) { process.send({ no: m.no, error: String(e?.stack || e).slice(0, 2000) }); }
  });
  // 连同自己起的服务一起收：这个进程是一组的头，收整组
  process.on('disconnect', () => { if (!killTree(process.pid, 'SIGKILL')) process.exit(0); });
}

function watch() {
  const pids = new Set();
  process.on('message', m => { if (m.on) pids.add(m.pid); else pids.delete(m.pid); });
  process.on('disconnect', () => { for (const pid of pids) killTree(pid, 'SIGKILL'); process.exit(0); });
}

async function task(arg) {
  // 对话里的路径是相对的，平台在对话目录里跑这条命令
  const { page, id, task: name, ...at } = JSON.parse(Buffer.from(arg, 'base64').toString('utf8')), [file, dir, shared, chat] = ['file', 'dir', 'shared', 'chat'].map(k => (at[k] ? path.resolve(at[k]) : ''));
  const { createCards } = await import('./cards.mjs');
  const cards = createCards({ dir, file, page, shared, chat });
  try {
    if (!await cards.wants(id, name)) { await cards.sync(); console.log('这个功能已经关了或不在了，定时撤掉了'); return; }
    const out = await cards.run(id, name);
    console.log(typeof out === 'string' && out ? out : '跑完了');
  } finally { cards.close(); }
}

if (process.send && process.env.CATBOX_PACK) await serve();
else if (process.send && process.argv[2] === 'watch') watch();
else if (process.argv[2] === 'task' && process.argv[3]) await task(process.argv[3]).catch(e => { console.log(`⚠️ ${String(e?.message || e).split('\n')[0]}`); console.error(e); process.exitCode = 1; });
else { console.log('用法：node pack-run.mjs task <参数>（由平台定时调用）'); process.exitCode = process.argv[2] === '--help' ? 0 : 2; }
