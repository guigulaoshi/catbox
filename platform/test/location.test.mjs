// 手机位置与时区同步：POST/GET/DELETE /api/location、参数校验、24h 过期判定、localTime 时区计算、按对话/模板继承与覆写、chats.notes() 按需注入与 X-Catbox 校验
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocation } from '../core/location.mjs';
import { createCatbox } from '../server.mjs';
import { createTerm } from '../lib/term/service.mjs';
import { openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const tmpDir = prefix => {
  const dir = mkdtempSync(path.join(tmpdir(), `${prefix}-`));
  return { dir, clean: () => rmSync(dir, { recursive: true, force: true }) };
};

const listen = server => new Promise(resolve => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});


test('createLocation：参数校验、时区实时计算、24h 过期、实质变化回调与摘要优先级', async t => {
  const home = tmpDir('loc-unit');
  t.after(() => home.clean());

  let clock = Date.UTC(2026, 6, 15, 7, 30, 0); // 2026-07-15 07:30 UTC -> 00:30 PDT (America/Los_Angeles)
  let changes = 0;
  const loc = createLocation({ home: home.dir, now: () => clock, onChange: () => { changes++; } });

  assert.equal(await loc.read(), null);
  assert.equal(await loc.summary(), '');

  // 非法输入均返回 400 中文错误
  for (const bad of [
    {},
    { lat: 37.38 },
    { lng: -122.08 },
    { lat: 91, lng: 0 },
    { lat: 0, lng: -181 },
    { lat: 'abc', lng: 10 },
    { tz: 'Invalid/Zone_Name' },
    { lat: 37.38, lng: -122.08, tz: 'Not/A_Zone' },
  ]) {
    await assert.rejects(() => loc.update(bad), err => err.status === 400 && err.message === '位置或时区信息不正确');
  }
  assert.equal(changes, 0);

  // 仅合法时区也能保存，且午夜 00:30 不变成 24:30
  const tzOnly = await loc.update({ tz: 'America/Los_Angeles', offsetMin: -420, device: 'Pixel' });
  assert.equal(tzOnly.lat, null);
  assert.equal(tzOnly.lng, null);
  assert.equal(tzOnly.tz, 'America/Los_Angeles');
  assert.equal(tzOnly.localTime, '2026-07-15 00:30 (America/Los_Angeles)');
  assert.equal(tzOnly.stale, false);
  assert.equal(changes, 1);
  assert.equal(await loc.summary(), '2026-07-15 00:30 (America/Los_Angeles)');

  // 完整坐标与地址上报，ctx.device 优先于 payload.device，字符串按上限截断
  const full = await loc.update({
    lat: 37.3861,
    lng: -122.0839,
    accuracy: 12.34,
    address: 'A'.repeat(400),
    city: 'Mountain View',
    region: 'California',
    country: 'United States',
    tz: 'America/Los_Angeles',
    offsetMin: -420,
    time: clock - 5000,
    device: 'BodyDevice',
  }, { device: 'HeaderDevice' });
  assert.equal(full.device, 'HeaderDevice');
  assert.equal(full.address.length, 300);
  assert.equal(full.accuracy, 12.3);
  assert.equal(full.capturedAt, clock - 5000);
  assert.equal(changes, 2);

  // 重复上报实质相同的字段：不触发 onChange，但刷新 at
  clock += 3600 * 1000; // +1h -> 01:30 PDT
  const same = await loc.update({
    lat: 37.3861,
    lng: -122.0839,
    accuracy: 12.34,
    address: 'A'.repeat(400),
    city: 'Mountain View',
    region: 'California',
    country: 'United States',
    tz: 'America/Los_Angeles',
    offsetMin: -420,
    device: 'BodyDevice',
  }, { device: 'HeaderDevice' });
  assert.equal(changes, 2, '实质内容未变不重复触发 onChange');
  assert.equal(same.at, clock);
  assert.equal(same.localTime, '2026-07-15 01:30 (America/Los_Angeles)');

  // summary 优先级：无 address 时回退 city/region/country，再无时回退 lat, lng
  await loc.update({ lat: 35.6762, lng: 139.6503, city: 'Tokyo', region: 'Tokyo', country: 'Japan', tz: 'Asia/Tokyo' });
  assert.equal(changes, 3);
  assert.equal(await loc.summary(), 'Tokyo, Tokyo, Japan · 2026-07-15 17:30 (Asia/Tokyo)');

  await loc.update({ lat: 35.6762, lng: 139.6503, tz: 'Asia/Tokyo' });
  assert.equal(await loc.summary(), '35.6762, 139.6503 · 2026-07-15 17:30 (Asia/Tokyo)');

  // 24 小时边界与过期判定
  clock += 24 * 3600 * 1000;
  assert.equal((await loc.read()).stale, false);
  assert.ok((await loc.summary()).includes('35.6762, 139.6503'));

  clock += 1;
  const expired = await loc.read();
  assert.equal(expired.stale, true);
  assert.equal(await loc.summary(), '');

  // clear 删除 location.json 并触发 onChange
  assert.equal(existsSync(path.join(home.dir, 'location.json')), true);
  const beforeClear = changes;
  await loc.clear();
  assert.equal(changes, beforeClear + 1);
  assert.equal(existsSync(path.join(home.dir, 'location.json')), false);
  assert.equal(await loc.read(), null);
});

test('HTTP /api/location 与 chats.notes() 注入及 X-Catbox 校验', async t => {
  const home = tmpDir('loc-http');
  const box = createCatbox({ home: home.dir, dataDir: home.dir, agentOptions: { models: async () => ({}), has: () => true } });
  const base = await listen(box.server);
  t.after(() => {
    box.server.closeAllConnections?.();
    box.server.close();
    home.clean();
  });

  // 初始 GET 返回 location: null
  const r0 = await fetch(`${base}/api/location`);
  assert.equal(r0.status, 200);
  assert.deepEqual(await r0.json(), { ok: true, location: null });

  // 缺少 X-Catbox: 1 时 POST 与 DELETE 均被 403 拦截
  const noHdrPost = await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lat: 37.3861, lng: -122.0839, tz: 'America/Los_Angeles' }),
  });
  assert.equal(noHdrPost.status, 403);

  const noHdrDel = await fetch(`${base}/api/location`, { method: 'DELETE' });
  assert.equal(noHdrDel.status, 403);

  // 非法参数返回 400 中文错误
  const badRes = await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
    body: JSON.stringify({ lat: 200, lng: 0 }),
  });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).error, '位置或时区信息不正确');

  // 合法 POST 成功并可被 GET 读出
  const okPost = await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
    body: JSON.stringify({
      lat: 37.422,
      lng: -122.084,
      accuracy: 8.5,
      address: '1600 Amphitheatre Pkwy, Mountain View, CA',
      city: 'Mountain View',
      region: 'California',
      country: 'United States',
      tz: 'America/Los_Angeles',
      offsetMin: -420,
      device: 'TestPhone',
    }),
  });
  assert.equal(okPost.status, 200);
  const posted = await okPost.json();
  assert.equal(posted.ok, true);
  assert.equal(posted.location.stale, false);
  assert.match(posted.location.localTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(America\/Los_Angeles\)$/);

  const r1 = await fetch(`${base}/api/location`);
  assert.equal(r1.status, 200);
  const got = await r1.json();
  assert.equal(got.ok, true);
  assert.equal(got.location.address, '1600 Amphitheatre Pkwy, Mountain View, CA');
  assert.equal(got.location.device, 'TestPhone');

  // 手机开了同步，每段对话都带上
  const catboxNotes = await box.chats.notes('catbox');
  assert.ok(catboxNotes.includes('GET ${CATBOX_API:-http://127.0.0.1:4500}/api/location'));
  assert.ok(catboxNotes.includes('1600 Amphitheatre Pkwy'));

  // DELETE 清除后 GET 为 null
  const delRes = await fetch(`${base}/api/location`, {
    method: 'DELETE',
    headers: { 'X-Catbox': '1' },
  });
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { ok: true });

  const r2 = await fetch(`${base}/api/location`);
  assert.deepEqual(await r2.json(), { ok: true, location: null });
});

test('按模板与对话树继承/覆写 location 及 chats.notes() 按需注入（含无痕子对话）', async t => {
  const home = tmpDir('loc-tree');
  const realTpls = path.join(repoRoot, 'templates');
  const hasRealTpls = existsSync(path.join(realTpls, 'life', 'template.json')) && existsSync(path.join(realTpls, 'trip-planner', 'template.json'));
  let templatesDir = realTpls;
  if (hasRealTpls) {
  } else {
    templatesDir = path.join(home.dir, 'templates');
    mkdirSync(path.join(templatesDir, 'life'), { recursive: true });
    mkdirSync(path.join(templatesDir, 'trip-planner'), { recursive: true });
    mkdirSync(path.join(templatesDir, 'dev'), { recursive: true });
    writeFileSync(path.join(templatesDir, 'life', 'template.json'), JSON.stringify({ name: '生活', tabs: [] }));
    writeFileSync(path.join(templatesDir, 'trip-planner', 'template.json'), JSON.stringify({ name: '旅游', tabs: [] }));
    writeFileSync(path.join(templatesDir, 'dev', 'template.json'), JSON.stringify({ name: '开发', tabs: [] }));
  }

  const box = createCatbox({ home: home.dir, dataDir: home.dir, templatesDir, agentOptions: { models: async () => ({}), has: () => true } });
  const base = await listen(box.server);
  t.after(() => {
    box.server.closeAllConnections?.();
    box.server.close();
    home.clean();
  });

  // 上报一条位置
  const postRes = await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
    body: JSON.stringify({
      lat: 37.422,
      lng: -122.084,
      address: '1600 Amphitheatre Pkwy, Mountain View, CA',
      tz: 'America/Los_Angeles',
      offsetMin: -420,
    }),
  });
  assert.equal(postRes.status, 200);

  // 新建各类对话：生活、生活下普通子对话、生活下无痕子对话、旅游、旅游下子对话、空白对话
  const lifeId = await box.tree.add({ name: '生活', template: 'life' });
  const lifeSubId = await box.tree.add({ parent: lifeId, name: '周末买菜' });
  const lifeHiddenId = await box.tree.add({ parent: lifeId, name: '私密出行', hidden: true });
  const lifeOffId = await box.tree.add({ parent: lifeId, name: '不定位子对话' });
  const tripId = await box.tree.add({ name: '日本游', template: 'trip-planner' });
  const tripSubId = await box.tree.add({ parent: tripId, name: '京都行程' });
  const plainId = await box.tree.add({ name: '工作开发' });
  const plainOnId = await box.tree.add({ name: '手动开启定位' });

  // 通过 .catbox/chat.json 单独覆写 true / false
  const lifeOffNode = await box.tree.find(lifeOffId);
  const lifeOffFile = path.join(lifeOffNode.dir, '.catbox', 'chat.json');
  const lifeOffMeta = JSON.parse(readFileSync(lifeOffFile, 'utf8'));
  writeFileSync(lifeOffFile, JSON.stringify({ ...lifeOffMeta, location: false }, null, 2));

  const plainOnNode = await box.tree.find(plainOnId);
  const plainOnFile = path.join(plainOnNode.dir, '.catbox', 'chat.json');
  const plainOnMeta = JSON.parse(readFileSync(plainOnFile, 'utf8'));
  writeFileSync(plainOnFile, JSON.stringify({ ...plainOnMeta, location: true }, null, 2));

  // 改名触发 writeChat 时不应误删 chat.json 里的 location: false
  await box.tree.rename(lifeOffId, '不定位子对话改名');
  assert.equal(JSON.parse(readFileSync(lifeOffFile, 'utf8')).location, false);

  // 检查 /api/tree 暴露的布尔字段 location
  const treeRes = await fetch(`${base}/api/tree`);
  assert.equal(treeRes.status, 200);
  const treeJson = await treeRes.json();
  const byId = new Map(treeJson.nodes.map(n => [n.id, n]));

  assert.equal(byId.get('catbox').location, true);
  assert.equal(byId.get(plainId).location, true);
  assert.equal(byId.get(lifeId).location, true);
  assert.equal(byId.get(lifeSubId).location, true);
  assert.equal(byId.get(lifeHiddenId).location, true);
  assert.equal(byId.get(lifeHiddenId).hidden, true);
  assert.equal(byId.get(lifeOffId).location, false);
  assert.equal(byId.get(tripId).location, true);
  assert.equal(byId.get(tripSubId).location, true);
  assert.equal(byId.get(plainOnId).location, true);

  // chats.notes()：默认每段对话都注入位置说明与摘要
  for (const id of ['catbox', plainId, lifeId, lifeSubId, lifeHiddenId, tripId, tripSubId, plainOnId]) {
    const text = await box.chats.notes(id);
    assert.ok(text.includes('GET ${CATBOX_API:-http://127.0.0.1:4500}/api/location'), `${id} 应注入位置接口说明`);
    assert.ok(text.includes('1600 Amphitheatre Pkwy, Mountain View, CA'), `${id} 应注入当前位置摘要`);
  }

  // chats.notes()：写了 location: false 的对话不注入
  for (const id of [lifeOffId]) {
    const text = await box.chats.notes(id);
    assert.ok(!text.includes('GET ${CATBOX_API:-http://127.0.0.1:4500}/api/location'), `${id} 不应注入位置接口说明`);
    assert.ok(!text.includes('1600 Amphitheatre Pkwy'), `${id} 不应注入位置摘要`);
  }

  // 没有存着位置（没开同步、清掉了）：不提位置这回事
  const delRes = await fetch(`${base}/api/location`, {
    method: 'DELETE',
    headers: { 'X-Catbox': '1' },
  });
  assert.equal(delRes.status, 200);
  const lifeNotesAfterDel = await box.chats.notes(lifeId);
  assert.ok(!lifeNotesAfterDel.includes('GET ${CATBOX_API:-http://127.0.0.1:4500}/api/location'));
  assert.ok(!lifeNotesAfterDel.includes('1600 Amphitheatre Pkwy'));
});

test('POST /api/tree/location 持久化切换与运行中会话实时位置注入/隐私保护', async t => {
  const home = tmpDir('loc-live');
  const box = createCatbox({ home: home.dir, dataDir: home.dir, agentOptions: { models: async () => ({}), has: () => true } });
  const base = await listen(box.server);

  const sentToDriver = new Map();
  const fakeDriver = (opts, emit) => {
    const id = opts.env?.CATBOX_EDIT_ID || 'x';
    if (!sentToDriver.has(id)) sentToDriver.set(id, []);
    return {
      kind: 'acp',
      id: () => `native-${id}`,
      async start() {},
      async history() { return []; },
      send(text) {
        sentToDriver.get(id).push(text);
        emit({ t: 'turn', phase: 'run' });
        emit({ t: 'ai', text: '收到' });
        emit({ t: 'turn', phase: 'done' });
      },
      interrupt() {},
      close() {},
    };
  };

  const term = await createTerm({
    port: 0,
    runtimeDir: path.join(home.dir, 'run'),
    resolve: async id => {
      const r = await fetch(`${base}/api/chat/resolve?id=${encodeURIComponent(id)}`);
      return r.ok ? await r.json() : null;
    },
    locationFor: async id => {
      const r = await fetch(`${base}/api/chat/location?id=${encodeURIComponent(id)}`);
      return r.ok ? await r.json() : null;
    },
    drivers: { claude: fakeDriver, codex: fakeDriver, antigravity: fakeDriver },
  });
  const termBase = `http://127.0.0.1:${term.port}`;
  const termHdr = { Authorization: `Bearer ${term.token}`, 'Content-Type': 'application/json' };
  const mainHdr = { 'Content-Type': 'application/json', 'X-Catbox': '1' };

  t.after(async () => {
    await term.close();
    box.server.closeAllConnections?.();
    box.server.close();
    home.clean();
  });

  // 初始上报城市 A
  await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ lat: 37.3861, lng: -122.0839, accuracy: 10, city: 'Mountain View', region: 'CA', country: 'US', tz: 'America/Los_Angeles' }),
  });

  const plainId = await box.tree.add({ name: '普通对话' });
  const hiddenId = await box.tree.add({ name: '无痕对话', hidden: true });
  const initOnId = await box.tree.add({ name: '初始开启定位' });

  // 缺 X-Catbox 头被 403 拦截
  const noHdr = await fetch(`${base}/api/tree/location`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: plainId, on: true }),
  });
  assert.equal(noHdr.status, 403);

  // 初始开启定位的对话先持久化为 true
  const onInitRes = await fetch(`${base}/api/tree/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ id: initOnId, on: true }),
  });
  assert.equal(onInitRes.status, 200);
  assert.deepEqual(await onInitRes.json(), { id: initOnId, location: true });

  // 无痕对话也能通过接口切换并持久化到 .catbox/chat.json
  const hidOn = await fetch(`${base}/api/tree/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ id: hiddenId, on: true }),
  });
  assert.equal(hidOn.status, 200);
  const hidNode = await box.tree.find(hiddenId);
  assert.equal(hidNode.location, true);
  assert.equal(JSON.parse(readFileSync(path.join(hidNode.dir, '.catbox', 'chat.json'), 'utf8')).location, true);

  // 关掉普通对话的再打开
  assert.equal((await box.tree.find(plainId)).location, true, '没写过的默认是开');
  assert.equal((await fetch(`${base}/api/tree/location`, { method: 'POST', headers: mainHdr, body: JSON.stringify({ id: plainId, on: false }) })).status, 200);
  const openPlain = await fetch(`${termBase}/api/open?id=${encodeURIComponent(plainId)}`, {
    method: 'POST',
    headers: termHdr,
    body: JSON.stringify({ page: 'chat' }),
  });
  assert.equal(openPlain.status, 200);

  const sendMsg = async (id, text) => {
    const r = await fetch(`${termBase}/api/agent/send?id=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: termHdr,
      body: JSON.stringify({ text }),
    });
    assert.equal(r.status, 200);
  };

  // 1) location: false 时严守隐私，绝不注入任何位置或时区信息
  await sendMsg(plainId, '附近有什么吃的');
  assert.equal(sentToDriver.get(plainId).length, 1);
  assert.equal(sentToDriver.get(plainId)[0], '附近有什么吃的');

  // 2) 会话运行中途开启 location: true，下一条消息自动附带最新位置，但前端气泡只保留原话
  const toggleOn = await fetch(`${base}/api/tree/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ id: plainId, on: true }),
  });
  assert.equal(toggleOn.status, 200);

  await sendMsg(plainId, '现在呢');
  assert.equal(sentToDriver.get(plainId).length, 2);
  assert.match(sentToDriver.get(plainId)[1], /【平台补充】/);
  assert.match(sentToDriver.get(plainId)[1], /Mountain View, CA, US/);
  assert.match(sentToDriver.get(plainId)[1], /America\/Los_Angeles/);
  assert.match(sentToDriver.get(plainId)[1], /【用户这次说的】\n现在呢$/);

  const snapRes = await fetch(`${termBase}/api/agent/snapshot?id=${encodeURIComponent(plainId)}`, { headers: termHdr });
  const snap = await snapRes.json();
  const userBubbles = snap.items.filter(x => x.k === 'me').map(x => x.text);
  assert.deepEqual(userBubbles, ['附近有什么吃的', '现在呢'], '系统位置附注绝不能污染前端用户气泡');

  // 3) 位置未实质变化（仅 accuracy 抖动），下一条消息不重复刷屏
  await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ lat: 37.3861, lng: -122.0839, accuracy: 25, city: 'Mountain View', region: 'CA', country: 'US', tz: 'America/Los_Angeles' }),
  });
  await sendMsg(plainId, '再问一句');
  assert.equal(sentToDriver.get(plainId)[2], '再问一句');

  // 4) 换到新城市（东京），运行中会话立即感知新位置与新时区
  await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ lat: 35.6762, lng: 139.6503, city: 'Tokyo', region: 'Tokyo', country: 'Japan', tz: 'Asia/Tokyo' }),
  });
  await sendMsg(plainId, '现在几点');
  assert.match(sentToDriver.get(plainId)[3], /Tokyo, Tokyo, Japan/);
  assert.match(sentToDriver.get(plainId)[3], /Asia\/Tokyo/);
  assert.match(sentToDriver.get(plainId)[3], /【用户这次说的】\n现在几点$/);

  // 5) 运行中途关闭 location: false，即使再换城市也绝不注入位置
  await fetch(`${base}/api/tree/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ id: plainId, on: false }),
  });
  await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ lat: 51.5074, lng: -0.1278, city: 'London', region: 'England', country: 'UK', tz: 'Europe/London' }),
  });
  await sendMsg(plainId, '关掉以后再问');
  assert.equal(sentToDriver.get(plainId)[4], '关掉以后再问');
  assert.ok(!sentToDriver.get(plainId)[4].includes('London'));

  // 再次开启 location: true，重新注入最新位置（伦敦）
  await fetch(`${base}/api/tree/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ id: plainId, on: true }),
  });
  await sendMsg(plainId, '重新打开再问');
  assert.match(sentToDriver.get(plainId)[5], /London, England, UK/);
  assert.match(sentToDriver.get(plainId)[5], /Europe\/London/);

  // 6) 初始即开启 location: true 的对话：启动 notes 已含当前位置（伦敦），第一条不重复注入，换城市后才注入
  const openInitOn = await fetch(`${termBase}/api/open?id=${encodeURIComponent(initOnId)}`, {
    method: 'POST',
    headers: termHdr,
    body: JSON.stringify({ page: 'chat' }),
  });
  assert.equal(openInitOn.status, 200);
  await sendMsg(initOnId, '刚开聊第一句');
  assert.equal(sentToDriver.get(initOnId)[0], '刚开聊第一句');

  await fetch(`${base}/api/location`, {
    method: 'POST',
    headers: mainHdr,
    body: JSON.stringify({ lat: 48.8566, lng: 2.3522, city: 'Paris', region: 'IDF', country: 'France', tz: 'Europe/Paris' }),
  });
  await sendMsg(initOnId, '刚到新城市');
  assert.match(sentToDriver.get(initOnId)[1], /Paris, IDF, France/);
  assert.match(sentToDriver.get(initOnId)[1], /Europe\/Paris/);
});

test('手机定不了位交来的旧点：一小时以上写明多久以前，一天以上只留时区', async () => {
  const home = tmpDir('loc-old');
  try {
    const at = Date.UTC(2026, 6, 15, 8, 30), loc = createLocation({ home: home.dir, now: () => at });
    const send = h => loc.update({ lat: 1.5, lng: 2.5, address: '旧地方', tz: 'Asia/Tokyo', time: at - h * 3600_000 });
    await send(3);
    assert.match(await loc.summary(), /^旧地方（3 小时前的定位） · /);
    const old = await send(120);
    assert.deepEqual([old.lat, old.address, old.stale], [null, '', false]);
    assert.match(await loc.summary(), /^2026-07-15 17:30/);
  } finally { home.clean(); }
});

test('安卓：定位途中关掉同步就不写回电脑；同时要的跟着等同一次；清不掉的记着，下次打开补清', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = tmpDir('loc-ui'), home = path.join(top.dir, 'home');
  mkdirSync(home, { recursive: true }); writeFileSync(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: path.join(repoRoot, 'platform'), catboxDir: path.join(top.dir, 'nest'), agentOptions: { models: async () => ({}) } });
  const base = await listen(box.server), page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const sent = []; let cut = false;
  try {
    await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<p>话</p>' }));
    await page.route('**/api/location', r => { sent.push(r.request().method()); return cut ? r.abort() : r.fulfill({ json: { ok: true } }); });
    await page.addInitScript(() => {
      window.__catboxKey = 'k'; window.__asks = [];
      const kv = k => localStorage.getItem(`kv:${k}`);
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 1, methods: ['kv.get', 'kv.set', 'location.get'] }),
        callSync: (m, raw) => { const p = JSON.parse(raw); if (m === 'kv.set') localStorage.setItem(`kv:${p.key}`, p.value); return JSON.stringify({ ok: true, data: m === 'kv.get' ? kv(p.key) : true }); },
        call: (id, m) => { if (m === 'location.get') window.__asks.push(id); },
      };
      window.__fix = () => window.__catboxBridgeReply(window.__asks.shift(), JSON.stringify({ ok: true, data: { lat: 1, lng: 2, tz: 'Asia/Tokyo' } }));
      window.__set = (k, v) => localStorage.setItem(`kv:${k}`, v);
    });
    await page.goto(base); await page.waitForFunction(() => window.catboxSyncLocation && document.querySelector('#home .hname')?.textContent);
    await page.evaluate(() => { window.__set('location.sync', '1'); window.__a = window.catboxSyncLocation(true); window.__b = window.catboxSyncLocation(true); });
    await page.waitForFunction(() => window.__asks.length === 1);
    assert.deepEqual(await page.evaluate(async () => { window.__fix(); return Promise.all([window.__a, window.__b]); }), [true, true]);
    assert.deepEqual(sent, ['POST']);
    // 定位途中关掉
    await page.evaluate(() => { window.__a = window.catboxSyncLocation(true); }); await page.waitForFunction(() => window.__asks.length === 1);
    cut = true;
    assert.equal(await page.evaluate(async () => { window.__set('location.sync', '0'); const cleared = await window.catboxClearLocation(); window.__fix(); return cleared || await window.__a; }), false);
    assert.deepEqual(sent, ['POST', 'DELETE']);
    // 断网没清成：下次打开补清，清完不再清
    cut = false; await page.reload(); await page.waitForFunction(() => localStorage.getItem('kv:location.clear') === '0');
    assert.deepEqual(sent, ['POST', 'DELETE', 'DELETE']);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); top.clean(); }
});
