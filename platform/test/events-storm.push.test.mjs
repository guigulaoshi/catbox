// 事件不能成风暴：只读接口不发事件（页面收到事件会重新来取，取数据又发事件就成死循环）；
// 万一哪里还是循环了，同一种事件 1 秒超过 STORM 次就合成每秒一次、记一条日志。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEvents, STORM } from '../core/events.mjs';
import { createCatbox } from '../server.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('事件风暴：1 秒超过上限的合成每秒一次，最后那份照送，只记一条日志', async () => {
  const storms = [];
  // 一秒后送合成那份的定时换成手动的：不真等一秒
  const due = [];
  const ev = createEvents({ onStorm: (topic, n) => storms.push([topic, n]), later: (fn, ms) => { due.push([fn, ms]); return { unref() {} }; } });
  const got = [];
  const res = { writeHead() {}, write(s) { const m = /event: (\w+)\ndata: (.*)\n/.exec(s); if (m) got.push([m[1], JSON.parse(m[2]).n]); } };
  const req = new http.IncomingMessage(null); req.method = 'GET';
  ev.handle({ req, res, url: new URL('http://x/api/events') });
  for (let n = 1; n <= 200; n++) ev.emit('loop', { n });
  ev.emit('calm', { n: 1 });
  assert.ok(got.filter(([t]) => t === 'loop').length <= STORM, `风暴里只送出前 ${STORM} 次`);
  assert.deepEqual(storms.map(([t]) => t), ['loop'], '只记一条');
  assert.deepEqual(got.filter(([t]) => t === 'calm'), [['calm', 1]], '别的事件照常');
  assert.deepEqual(due.map(([, ms]) => ms), [1000], '排了一次一秒后送');
  due.shift()[0]();
  assert.deepEqual(got.at(-1), ['loop', 200], '合成的那一次送的是最后那份');
  // 平常的量（1 秒几次）一条不少
  const ev2 = createEvents({ onStorm: () => assert.fail('不该算风暴') });
  const got2 = [];
  ev2.handle({ req, res: { writeHead() {}, write(s) { if (s.startsWith('event:')) got2.push(s); } }, url: new URL('http://x/api/events') });
  for (let i = 0; i < 5; i++) ev2.emit('todos');
  assert.equal(got2.length, 5);
});

test('只读接口不发事件：连着 /api/events 挨个取一遍，一条事件都不该来', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-readonly-'));
  const home = path.join(top, 'home'), dir = path.join(top, 'chat');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'x', name: '测试' }));
  await writeFile(path.join(dir, '.catbox', 'schedules.json'), JSON.stringify([{ id: 'a', name: '每天', when: '0 4 * * *', command: 'true' }]));
  await writeFile(path.join(dir, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 't1', text: '一件事', status: 'open' }] }));
  await mkdir(home, { recursive: true });
  // 头一回清点完本来就要发 inventory：放一份刚清点过的，读它就不会在背后再数
  await writeFile(path.join(home, 'inventory.json'), JSON.stringify({ at: Date.now(), sections: [] }));
  // 另一段对话只用来打记号：读接口一个都不碰它
  const mark = path.join(top, 'mark');
  await mkdir(path.join(mark, '.catbox'), { recursive: true });
  await writeFile(path.join(mark, '.catbox', 'chat.json'), JSON.stringify({ id: 'm', name: '记号' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'x', dir }, { id: 'm', dir: mark }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ac = new AbortController(), seen = [];
  try {
    const es = await fetch(`${base}/api/events`, { signal: ac.signal });
    // commits 只来自盯着真仓库 .git 的监听（读接口发不出它）：别的对话这时在仓库里提交就会来，不算
    let opened; const ready = new Promise(r => { opened = r; });
    let marked = false;
    // 一条事件可能分几截到：攒到空行才算一条，不然半截的 JSON 解不开，后面的就都读不到了
    void (async () => {
      const dec = new TextDecoder(); let buf = '';
      try {
        for await (const c of es.body) {
          opened();
          const parts = (buf + dec.decode(c, { stream: true })).split('\n\n'); buf = parts.pop();
          for (const p of parts) {
            const m = /^event: (\S+)\ndata: (.*)$/m.exec(p);
            if (!m || marked) continue;
            if (m[1] === 'todos' && JSON.parse(m[2]).id === 'm') marked = true; else if (m[1] !== 'commits') seen.push(m[1]);
          }
        }
      } catch { /* 关了 */ }
    })();
    await ready;   // 连上了（服务先回一句 ": ok"）
    // 接口名单从源码里自己找（新加的自动进来）：主服务里写着的每个 /api/ 地址都 GET 一遍，只收 POST 的 GET 过去也不该发事件
    const sources = [path.join(plat, 'server.mjs'), path.join(plat, 'lib', 'server.mjs'), ...(await readdir(path.join(plat, 'core'))).filter(f => f.endsWith('.mjs')).map(f => path.join(plat, 'core', f))];
    const paths = new Set();
    for (const f of sources) for (const m of (await readFile(f, 'utf8')).matchAll(/['"`](?:GET )?(\/api\/[\w/-]*\w)(?:\?[^'"`\s]*)?['"`]/g)) paths.add(m[1]);
    for (const u of ['/api/tree', '/api/schedules', '/api/dev', '/api/dev/todos', '/api/chat/older', '/api/offline/docs', '/api/files', '/api/context/doc', '/api/skills/about']) assert.ok(paths.has(u), `没从源码里找到 ${u}`);
    paths.delete('/api/events');   // 就是事件流本身
    const q = 'chat=x&limit=5&before=1&port=1&owner=x&name=x&path=x&level=x&src=x&page=x';
    const reads = [...paths].flatMap(u => [`${u}?id=x&${q}`, `${u}?id=catbox&${q}`]);
    for (let i = 0; i < reads.length; i += 8) await Promise.all(reads.slice(i, i + 8).map(u => fetch(base + u, { signal: AbortSignal.timeout(20000), redirect: 'manual' }).then(r => r.arrayBuffer()).catch(() => null)));
    // 记号：给只打记号的那段对话加一条待办（发 todos { id: 'm' }，之后加待办自己的 tree 不算）。事件按顺序送，记号到了，前面读接口要是发了事件一定已经在它前头
    const put = await fetch(`${base}/api/dev/todos`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'm', from: 'm', action: 'add', text: '记号' }) });
    assert.equal(put.status, 200, '记号没加上');
    await until(() => marked, '记号事件');
    assert.deepEqual(seen, [], `只读接口发了事件：${seen.join('、')}`);
  } finally {
    ac.abort();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
