// 系统原始报错不发给页面；推送断过又连上，给各页面补一轮事件让它们重取
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform, RAW } from '../lib/server.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('接口自己接住的系统报错：页面只看到「服务出错了」，原文进日志；给人看的话照发', async () => {
  const logged = [], say = { '/a': "EACCES: permission denied, mkdir '/Users/x/私'", '/b': 'Cannot read properties of null', '/c': '名字不能空', '/d': 'host' };
  const { server } = createPlatform({ devices: { check: async () => null }, term: () => {}, root: plat, handlers: [({ url, send }) => { send(400, { error: say[url.pathname], id: 1 }); return true; }], onError: e => logged.push(e.message) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const got = {};
    for (const p of Object.keys(say)) got[p] = await (await fetch(`http://127.0.0.1:${server.address().port}${p}`)).json();
    assert.deepEqual(got, { '/a': { error: '文件读写失败，看看磁盘是不是满了、文件夹有没有权限', id: 1 }, '/b': { error: '服务出错了', id: 1 }, '/c': { error: '名字不能空', id: 1 }, '/d': { error: 'host', id: 1 } });
    assert.ok(logged.includes(say['/a']));
  } finally { server.closeAllConnections(); server.close(); }
  for (const s of ['ENOENT: no such file', 'TypeError: x.y is not a function', 'fetch failed', 'Unexpected token < in JSON', 'SQLITE_BUSY: locked']) assert.match(s, RAW);
});

test('外壳的推送断了又连上：漏掉的事件给各页面补一轮，不含「重启猫窝」', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-reconnect-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('#home:not([hidden])');
    const events = page.waitForResponse(r => r.url().endsWith('/api/events'));
    await page.evaluate(() => { window.again = []; new BroadcastChannel('catbox-events').onmessage = e => { if (e.data?.data?.again) again.push(e.data.topic); }; });
    box.server.closeAllConnections();
    await events;
    await page.waitForFunction(() => window.again.includes('self-update') && window.again.includes('tests'));
    assert.equal(await page.evaluate(() => again.includes('relaunch')), false);
  } finally {
    await page.close(); box.server.closeAllConnections(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('分段取文件：续传带的 If-Range 对不上（文件换过了）给整份，对得上接着给', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ifrange-')), home = path.join(top, 'home'), dir = path.join(top, 'a');
  await mkdir(home, { recursive: true }); await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir }]));
  await writeFile(path.join(dir, 'v.mp4'), '0123456789');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const get = async headers => { const r = await fetch(`http://127.0.0.1:${box.server.address().port}/raw/a/v.mp4`, { headers }); return [r.status, await r.text(), r.headers.get('etag')]; };
  try {
    const [, , tag] = await get({});
    assert.deepEqual(await get({ Range: 'bytes=4-' }), [206, '456789', tag]);
    assert.deepEqual(await get({ Range: 'bytes=4-', 'If-Range': tag }), [206, '456789', tag]);
    assert.deepEqual(await get({ Range: 'bytes=4-', 'If-Range': 'W/"old"' }), [200, '0123456789', tag]);
  } finally { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
