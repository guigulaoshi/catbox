// 平台替用户发进对话的内部指令（执行待办、更改设置、导入登录、定时）：跟着界面语言写，对话页都认得出、收成一行；
// 定时交给对话的那一轮一做完，不等下一圈 tick 就结算、发 schedules 事件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { until } from './_until.mjs';
import { goOnText, LIMIT_BACK, LIMIT_TRY, limitMoved, switchedTo, WAKE } from '../lib/agent/go-on.mjs';
import { RESTARTED } from '../lib/start-plan.mjs';
import { resumeText } from '../core/bg-resume.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 对话页怎么认：直接拿 chat.js 里那一段来用，两边改得不一样就挂
const page = await readFile(path.join(plat, 'lib', 'agent', 'chat.js'), 'utf8');
const from = page.indexOf('const SCHEDULED = '), sentFor = new Function(`${page.slice(from, page.indexOf('function schedView('))}; return sentFor;`)();
const byPlatform = new Function(`${/^const BY_PLATFORM = .*$/m.exec(page)[0]}; return BY_PLATFORM;`)();

async function rig(t, lang) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-say-')), home = path.join(top, 'home'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(path.join(home, 'run'), { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ lang }));
  const r = { sent: [], items: [], phase: 'idle', doneAt: 0, asked: 0 };
  const term = http.createServer((req, res) => {
    let raw = ''; req.on('data', d => { raw += d; }); req.on('end', () => {
      const api = new URL(req.url, 'http://x').pathname.slice(5), reply = j => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (api === 'agent/send') { const { text } = JSON.parse(raw); r.sent.push(text); r.items.push({ k: 'me', text }); r.phase = 'run'; return reply({ ok: true }); }
      if (api === 'sessions') { r.asked++; return reply({ sessions: [{ id: 'catbox', kind: 'chat', phase: r.phase, doneAt: r.doneAt }] }); }
      if (api === 'agent/snapshot') return reply({ items: r.items, phase: r.phase });
      reply({ kind: 'chat' });
    });
  });
  await new Promise(ok => term.listen(0, '127.0.0.1', ok));
  await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: term.address().port, token: 'x' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(ok => box.server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${box.server.address().port}`, stop = new AbortController();
  t.after(async () => { stop.abort(); box.server.closeAllConnections?.(); box.server.close(); term.closeAllConnections(); term.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  r.post = async (p, body) => { const x = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }), j = await x.json(); assert.equal(x.status, 200, `${p} ${JSON.stringify(j)}`); return j; };
  r.events = [];
  r.listen = async () => { const x = await fetch(`${base}/api/events`, { signal: stop.signal }); void (async () => { try { for await (const c of x.body.pipeThrough(new TextDecoderStream())) r.events.push(...[...c.matchAll(/event: (\w+)/g)].map(m => m[1])); } catch { /* 关了 */ } })(); const had = r.asked; await until(() => r.asked > had, '外壳连上后开始看忙闲'); };
  return r;
}

for (const lang of ['zh', 'en']) test(`平台替用户发的话（${lang}）：跟着界面语言，对话页收成一行，↑ 翻不到`, async t => {
  const r = await rig(t, lang), en = lang === 'en';
  const todos = await r.post('/api/dev/todos', { id: 'catbox', from: 'catbox', action: 'add', text: 'water plants' });
  await r.post('/api/dev/todos/run', { id: 'catbox', itemIds: [(todos.todos || todos.items).find(x => x.text === 'water plants').id] });
  await r.post('/api/dev/integrations/change', { kind: 'git' });
  await r.post('/api/connections/login', { id: 'youtube-studio' });
  const saved = await r.post('/api/schedules/save', { owner: 'catbox', task: { name: 'drink', when: '0 8 * * *', prompt: 'say hi' } });
  await r.post('/api/schedules/run', { owner: 'catbox', id: saved.id || saved.task?.id || 'drink' });
  assert.equal(r.sent.length, 4, r.sent.join('\n---\n'));
  assert.deepEqual(r.sent.map(x => sentFor(x)?.head), ['执行待办：', '更改设置：', '导入登录：', '定时任务：']);
  assert.deepEqual([sentFor(r.sent[0]).name, sentFor(r.sent[1]).name, sentFor(r.sent[3]).name], ['1 项', en ? 'Code repository' : '代码仓库', 'drink']);
  for (const x of r.sent) { assert.match(x, byPlatform); if (en) assert.doesNotMatch(x.replaceAll('猫窝', ''), /[一-鿿]/); }
});

for (const en of [false, true]) test(`平台替它说的「接着做」（${en ? 'en' : 'zh'}）：收成一行写为什么，↑ 翻不到；用户自己打的「接着做。」照原样`, () => {
  const all = [[RESTARTED, '重启好了'], [LIMIT_BACK, '额度恢复了'], [LIMIT_TRY, '试试额度恢复了没有'], [WAKE, '后台任务做完了'], ['接着做。', '刚才被打断了']].map(([x, why]) => [goOnText(x, en), why]);
  all.push([switchedTo('A 1.5', en), '换了模型'], [limitMoved('A 1.5', 'B', en), '换了模型'], [limitMoved('', 'B', en), '换了模型'], [resumeText([{ kind: 'job', name: '后台命令', task: 'x' }], en), '重启好了']);
  for (const [x, why] of all) { assert.deepEqual(sentFor(x, 'platform'), { head: '接着做：', name: why, word: true }, x); assert.match(x, byPlatform); }
  assert.equal(sentFor('接着做。'), null); assert.equal(sentFor('Switched to dark mode, please'), null); assert.doesNotMatch('Switched to dark mode, please', byPlatform);
});

test('定时交给对话的：那一轮一做完就结算、发 schedules 事件，不等下一圈 tick', async t => {
  const r = await rig(t, 'zh');
  const saved = await r.post('/api/schedules/save', { owner: 'catbox', task: { name: 'drink', when: '0 8 * * *', prompt: 'say hi' } });
  await r.listen();
  await r.post('/api/schedules/run', { owner: 'catbox', id: saved.id || saved.task?.id || 'drink' });
  await until(() => r.events.includes('tree'), '外壳看到它在忙');
  const had = r.events.length;
  r.items.push({ k: 'ai', text: '好了' }, { k: 'end' }); r.phase = 'idle'; r.doneAt = Date.now();
  await until(() => r.events.slice(had).includes('schedules'), '做完就发事件');
});
