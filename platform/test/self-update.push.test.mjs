// 猫窝自己的更新：比对公开仓库的版本标签，有新版提醒、一键换代码；有本地改动或冲突的一个都不动。公开仓库用本机的裸仓库代替（insteadOf），不联网。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, finish, installedRepos, mergingFile, plan, recover, sick } from '../bin/self-update.mjs';
import { createSelfUpdate, runFile } from '../core/self-update.mjs';
import { writeJson } from '../lib/agent/jsonfile.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.env.CATBOX_TEST = '1';   // 单独跑这个文件时也算测试实例：点更新不真去换代码
const browser = await openBrowser();
test.after(() => browser?.close());

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete env[k];
const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = async (dir, name, text) => { await mkdir(path.dirname(path.join(dir, name)), { recursive: true }); await writeFile(path.join(dir, name), text); };
async function release(src, name, text, tag) { await put(src, name, text); g(src, 'add', '-A'); g(src, 'commit', '-qm', tag); g(src, 'tag', '-a', tag, '-m', tag); }
async function origin(top, name) {
  const src = path.join(top, 'src', name);
  await mkdir(src, { recursive: true });
  g(src, 'init', '-q', '-b', 'main'); g(src, 'config', 'core.autocrlf', 'false');
  await put(src, '.gitignore', '/templates/\n/runtime/\n');
  await release(src, 'platform/a.txt', 'one\n', 'v0.0.9');
  return src;
}
function clone(src, dest, slug, remote = 'origin') {
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-o', remote, src, dest], { env, stdio: 'ignore' });
  g(dest, 'config', `url.${src.replaceAll('\\', '/')}.insteadOf`, `https://github.com/${slug}.git`);
  g(dest, 'remote', 'set-url', remote, `https://github.com/${slug}.git`);
}
async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-self-update-')), root = path.join(top, 'CatBox'), home = path.join(top, 'home');
  await mkdir(home);
  const src = await origin(top, 'catbox');
  clone(src, root, 'guigulaoshi/catbox');
  return { top, root, home, src, done: () => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}
const text = f => readFile(f, 'utf8');

test('查到新版、换代码、记下要收尾的；换完是最新、提示重启', async () => {
  const s = await setup();
  try {
    const up = createSelfUpdate({ root: s.root, home: s.home });
    await up.check();
    let v = await up.view();
    assert.deepEqual([v.current, v.latest, v.available, v.needsRestart], ['v0.0.9', 'v0.0.9', false, false]);
    const from = g(s.root, 'rev-parse', 'HEAD');
    await release(s.src, 'platform/a.txt', 'two\n', 'v0.0.10');
    await up.check();
    v = await up.view();
    assert.deepEqual([v.current, v.latest, v.available], ['v0.0.9', 'v0.0.10', true], '0.0.10 比 0.0.9 新');
    await apply(s);
    assert.equal(await text(path.join(s.root, 'platform', 'a.txt')), 'two\n');
    const run = JSON.parse(await text(runFile(s.home)));
    assert.equal(run.phase, 'applied');
    assert.deepEqual(run.repos.map(r => [r.slug, r.from]), [['guigulaoshi/catbox', from]]);
    v = await up.view();
    assert.deepEqual([v.current, v.available, v.needsRestart], ['v0.0.10', false, false], '只换了服务不加载的文件：不用重启');
    await release(s.src, 'platform/core/x.mjs', 'export const x = 1;\n', 'v0.0.11'); await apply(s); await up.check(); v = await up.view(); assert.deepEqual([v.current, v.needsRestart], ['v0.0.11', true]);
    // 收尾没做完又来新版：还记得最早从哪换过来的，外壳要不要重打才算得对
    await release(s.src, 'platform/a.txt', 'three\n', 'v0.0.12');
    await apply(s);
    assert.equal(JSON.parse(await text(runFile(s.home))).repos[0].from, from);
  } finally { await s.done(); }
});

test('有本地改动、跟自己的提交冲突：说清是哪个仓库，一个都不动；不冲突的提交合在一起', async () => {
  const s = await setup();
  try {
    const tsrc = await origin(s.top, 'travelcat'), trip = path.join(s.root, 'templates', 'trip-planner');
    clone(tsrc, trip, 'guigulaoshi/travelcat');
    const mine = path.join(s.root, 'templates', 'mine');
    clone(tsrc, mine, 'someone/own-template');
    assert.deepEqual((await installedRepos(s.root)).map(r => r.slug), ['guigulaoshi/travelcat'], '用户自己的仓库不碰');
    await release(s.src, 'platform/a.txt', 'two\n', 'v0.0.10');
    await release(tsrc, 'platform/a.txt', 'two\n', 'v0.0.10');
    const head = g(s.root, 'rev-parse', 'HEAD');
    await writeFile(path.join(trip, 'platform', 'a.txt'), 'mine\n');
    await assert.rejects(apply(s), /travelcat：有本地改动/);
    assert.equal(g(s.root, 'rev-parse', 'HEAD'), head, '猫窝本身也没动');
    g(trip, 'commit', '-qam', '自己的');
    await assert.rejects(plan(s.root), /travelcat：本机的提交和新版有冲突/);
    assert.equal(await text(path.join(trip, 'platform', 'a.txt')), 'mine\n');
    g(trip, 'reset', '-q', '--hard', 'v0.0.9');
    await release(tsrc, 'platform/new.txt', 'theirs\n', 'v0.0.11');
    await put(trip, 'platform/new.txt', 'mine, untracked\n');
    await assert.rejects(plan(s.root), /travelcat：本机有个同名文件会挡住新版/);
    await rm(path.join(trip, 'platform', 'new.txt'));
    await put(s.root, 'platform/own.txt', 'own\n'); g(s.root, 'add', '-A'); g(s.root, 'commit', '-qm', '自己的');
    await apply(s);
    assert.equal(await text(path.join(trip, 'platform', 'a.txt')), 'two\n');
    assert.equal(await text(path.join(s.root, 'platform', 'own.txt')), 'own\n', '自己的提交还在');
    assert.equal(await text(path.join(s.root, 'platform', 'a.txt')), 'two\n');
  } finally { await s.done(); }
});

test('合代码合到一半被杀：下次先退回原样再更新；对不上任何一版的文件不动；合完没记下的补记', async () => {
  const s = await setup();
  try {
    const from = g(s.root, 'rev-parse', 'HEAD');
    await put(s.src, 'platform/b.txt', 'new\n');
    await release(s.src, 'platform/a.txt', 'two\n', 'v0.0.10');
    g(s.root, 'fetch', '-q', 'origin', '--tags');
    const r = { dir: s.root, slug: 'guigulaoshi/catbox', from, sha: g(s.root, 'rev-parse', 'v0.0.10^{commit}'), tag: 'v0.0.10' };
    const dead = () => writeJson(mergingFile(s.home), { pid: 2 ** 22 + 5, at: Date.now(), r });
    // 半截：锁还在、一部分文件已是新版
    await put(s.root, '.git/index.lock', '');
    await put(s.root, 'platform/a.txt', 'tw');
    await put(s.root, 'platform/b.txt', 'new\n');
    await dead();
    await assert.rejects(apply(s), /停在中间.*platform\/a\.txt/);
    assert.equal(await text(path.join(s.root, 'platform', 'a.txt')), 'tw');
    await rm(path.join(s.root, 'platform', 'a.txt'));
    await apply(s);
    assert.equal(g(s.root, 'rev-parse', 'HEAD'), r.sha);
    assert.equal(g(s.root, 'status', '--porcelain', '--untracked-files=no'), '');
    await rm(runFile(s.home));
    await dead();
    await recover(s.home);
    assert.deepEqual(JSON.parse(await text(runFile(s.home))).repos.map(x => x.from), [from]);
  } finally { await s.done(); }
});

test('打断之后用户自己合着别的、暂存着别的：收拾时不退', async () => {
  const s = await setup();
  try {
    await put(s.root, 'mine.txt', 'base\n'); g(s.root, 'add', 'mine.txt'); g(s.root, 'commit', '-qm', 'base');
    const from = g(s.root, 'rev-parse', 'HEAD');
    await release(s.src, 'platform/a.txt', 'two\n', 'v0.0.10');
    g(s.root, 'fetch', '-q', 'origin', '--tags');
    const r = { dir: s.root, slug: 'guigulaoshi/catbox', from, sha: g(s.root, 'rev-parse', 'v0.0.10^{commit}'), tag: 'v0.0.10' };
    const dead = () => writeJson(mergingFile(s.home), { pid: 2 ** 22 + 5, at: Date.now(), r });
    g(s.root, 'checkout', '-qb', 'side'); await put(s.root, 'mine.txt', 'side\n'); g(s.root, 'commit', '-qam', 'side');
    g(s.root, 'checkout', '-q', 'main'); await put(s.root, 'mine.txt', 'main\n'); g(s.root, 'commit', '-qam', 'main');
    assert.throws(() => g(s.root, 'merge', 'side'));
    await put(s.root, 'mine.txt', 'resolved\n'); g(s.root, 'add', 'mine.txt');
    await dead();
    await recover(s.home);
    assert.equal(g(s.root, 'rev-parse', 'MERGE_HEAD'), g(s.root, 'rev-parse', 'side'), '用户自己的合并还在');
    assert.equal(await text(path.join(s.root, 'mine.txt')), 'resolved\n');
    g(s.root, 'commit', '-qm', 'merged');
    await put(s.root, 'staged.txt', 'keep\n'); g(s.root, 'add', 'staged.txt');
    await put(s.root, 'platform/a.txt', 'two\n');
    await dead();
    await recover(s.home);
    assert.equal(g(s.root, 'status', '--porcelain'), 'A  staged.txt', '更新的文件退回了，别的暂存照旧');
  } finally { await s.done(); }
});

test('公开版设成 upstream 也认；没连公开仓库的是开发版；连不上时留着上次查到的', async () => {
  const s = await setup();
  try {
    const up = createSelfUpdate({ root: s.root, home: s.home });
    g(s.root, 'remote', 'rename', 'origin', 'upstream');
    await release(s.src, 'platform/a.txt', 'two\n', 'v0.0.10');
    await up.check();
    assert.equal((await up.view()).available, true);
    await rm(s.src, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await assert.rejects(up.check(), /连不上/);
    const v = await up.view();
    assert.deepEqual([v.latest, v.stale], ['v0.0.10', true]);
    g(s.root, 'remote', 'set-url', 'upstream', 'https://github.com/someone/private.git');
    assert.deepEqual(await up.view(), { source: true });
    await assert.rejects(plan(s.root), /开发版/);
  } finally { await s.done(); }
});

test('收尾没做成只报一次；收尾进程没了不再显示在等重启', async () => {
  const s = await setup();
  try {
    const sent = [], up = createSelfUpdate({ root: s.root, home: s.home, alive: () => false, report: async x => sent.push(x) });
    await writeJson(runFile(s.home), { phase: 'restart', pid: 4321, at: Date.now() });
    assert.equal((await up.view()).restarting, false);
    await writeJson(runFile(s.home), { phase: 'failed', error: '服务没重启', at: Date.now() + 1000 });
    assert.equal((await up.view()).error, '服务没重启');
    await up.reportFailure(); await up.reportFailure();
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /服务没重启/);
  } finally { await s.done(); }
});

test('收尾半路被收掉（电脑重启）：主服务起来接着做，几次都不成才报；代码早换好的再点一次也接着收尾', async () => {
  const s = await setup();
  try {
    const sent = [], repos = [{ dir: s.root, slug: 'guigulaoshi/catbox', from: 'x', sha: 'y' }];
    const up = createSelfUpdate({ root: s.root, home: s.home, alive: () => false, report: async x => sent.push(x) });
    const put = x => writeJson(runFile(s.home), x), got = async () => JSON.parse(await text(runFile(s.home)));
    await put({ phase: 'restart', pid: 4321, at: Date.now(), repos });
    assert.equal(await up.leftover(), true);
    for (let i = 1; i <= 3; i++) { assert.equal(await up.takeFinish(), true); assert.equal((await got()).tries, i); await put({ ...await got(), pid: 4321 }); }
    assert.equal(await up.takeFinish(), false, '三次还没做完：不再自动接');
    assert.deepEqual([(await got()).phase, sent.length], ['failed', 1]);
    await apply(s);
    assert.equal((await got()).phase, 'applied', '没有新版，但上次的收尾还欠着');
    assert.equal(await up.leftover(), true);
    await put({ phase: 'done', at: Date.now(), repos: [] });
    assert.equal(await up.leftover(), false);
    const alive = createSelfUpdate({ root: s.root, home: s.home, alive: () => true, startedAt: () => Date.now() });
    await put({ phase: 'restart', pid: 4321, at: Date.now(), repos });
    assert.equal(await alive.leftover(), false, '还在做的不插手');
    await put({ phase: 'restart', pid: 4321, at: Date.now() - 3600e3, repos });
    assert.equal(await alive.leftover(), true, '进程号后来给了别的程序：不算还在做');
  } finally { await s.done(); }
});

test('更新后自检：新版跑不起来就退回这次更新前、再起一遍、说清原因；更新后又提交过的不退；没新毛病的照常收尾', async () => {
  const s = await setup();
  try {
    await release(s.src, 'platform/a.txt', 'two\n', 'v0.0.10'); await apply(s); const good = g(s.root, 'rev-parse', 'HEAD');
    // 上一版只差外壳没换：欠着的收尾还在，这次更新退也只退一版
    await finish({ ...s, start: async () => 0, check: async () => '', shell: async () => { throw new Error('桌面外壳没换新：网络不通'); } });
    const run = async () => JSON.parse(await text(runFile(s.home))), up = createSelfUpdate({ root: s.root, home: s.home }), sent = [], tell = createSelfUpdate({ root: s.root, home: s.home, report: async x => sent.push(x) });
    assert.equal((await run()).phase, 'app'); let v = await up.view(); assert.deepEqual([v.error, v.appOld, v.restarting], ['', '桌面外壳没换新：网络不通', false], '外壳没换不算更新失败');
    await tell.reportFailure(); await tell.reportFailure(); assert.equal(sent.length, 1); assert.match(sent[0].text, /能照常用/); assert.equal(await up.leftover(), false, '不自己反复重打');

    // 再点一次只重打外壳，服务不重启
    const calls = []; await apply(s); assert.equal(await up.takeFinish(), true);
    await finish({ ...s, start: async a => { calls.push(a.join(' ')); return 0; }, check: async () => '', shell: async () => { calls.push('shell'); throw new Error('桌面外壳没换新：网络不通'); } }); assert.deepEqual(calls.splice(0), ['shell']);

    await release(s.src, 'platform/a.txt', 'three\n', 'v0.0.11'); await apply(s);
    const states = ['对话打不开：坏了', '']; process.exitCode = 0;
    await finish({ ...s, start: async a => { calls.push(a.join(' ')); return 0; }, check: async () => states.shift(), shell: async () => { calls.push('shell'); } }); process.exitCode = 0;
    assert.deepEqual(calls.splice(0), ['all --wait', 'restart']); assert.equal(g(s.root, 'rev-parse', 'HEAD'), good, '退到上一版，不是最早那版'); assert.equal(await text(path.join(s.root, 'platform', 'a.txt')), 'two\n');
    let r = await run(); assert.equal(r.phase, 'failed'); assert.match(r.error, /对话打不开：坏了.*已经自动退回/); assert.deepEqual(r.repos, []);
    await tell.reportFailure(); assert.match(sent.at(-1).text, /命令行 Agent[\s\S]*INSTALL\.md/);

    // 更新后又提交过别的：不退，照实说
    await apply(s); await put(s.root, 'mine.txt', 'x'); g(s.root, 'add', '-A'); g(s.root, 'commit', '-qm', 'mine'); const mine = g(s.root, 'rev-parse', 'HEAD');
    await finish({ ...s, start: async () => 0, check: async () => '主服务没起来', shell: async () => {} }); process.exitCode = 0;
    r = await run(); assert.match(r.error, /没能自动退回/); assert.equal(g(s.root, 'rev-parse', 'HEAD'), mine);
  } finally { process.exitCode = 0; await s.done(); }
});

test('自检：主服务、对话服务、「猫窝」这段都好用才算好；一时没起来的多等一会儿，说得出是哪一样和原因', async () => {
  const world = bad => async url => { const p = new URL(url).pathname; if (bad[p] === 'down') throw new Error('x'); return bad[p] ? Response.json({ error: bad[p] }, { status: 500 }) : Response.json({}); };
  const ask = f => sick('http://127.0.0.1:1', { tries: 3, wait: 1, fetchImpl: f });
  assert.equal(await ask(world({})), ''); assert.equal(await ask(world({ '/api/ping': 'down' })), '主服务没起来');
  assert.equal(await ask(world({ '/term/api/sessions': 'down' })), '对话服务没起来'); assert.equal(await ask(world({ '/api/chat/resolve': '打开对话时出错：x' })), '对话打不开：打开对话时出错：x');
  let n = 0; assert.equal(await ask(async u => (n++ < 2 ? world({ '/api/ping': 'down' })(u) : world({})(u))), '');
});

test('设置 › 通用：有新版显示提醒和更新按钮，点了显示更新中，换好提示重启；中英文都不折行', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await setup();
  await writeFile(path.join(s.home, 'roots.json'), '[]');
  await release(s.src, 'platform/core/x.mjs', 'export const x = 1;\n', 'v0.0.10');
  const box = createCatbox({ home: s.home, selfDir: plat, catboxDir: path.join(s.top, 'nest'), templatesDir: path.join(s.top, 'templates'), agentOptions: { models: async () => ({}) }, selfUpdateOptions: { root: s.root } });
  await createSelfUpdate({ root: s.root, home: s.home }).check();
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  page.setDefaultTimeout(10000);
  try {
    const ver = page.locator('#self-version');
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=en#general`);
    await ver.getByRole('button', { name: 'Update' }).waitFor();
    assert.match(await ver.textContent(), /v0\.0\.9.*New version v0\.0\.10.*Update.*What’s new/);
    assert.doesNotMatch(await ver.textContent(), /[\u4e00-\u9fa5]/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '不横向溢出');
    assert.equal(await ver.getByRole('link').getAttribute('href'), 'https://github.com/guigulaoshi/catbox/releases/tag/v0.0.10');

    // 更新本身换成替身：只看页面怎么走
    let running = false;
    const view = await (await fetch(`${base}/api/update`)).json();
    await page.route('**/api/update', route => {
      if (route.request().method() === 'POST') { running = true; return route.fulfill({ status: 202, json: { ok: true, running } }); }
      return route.fulfill({ json: { ...view, running } });
    });
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await ver.getByRole('button', { name: '更新' }).click();
    await ver.getByText('更新中').waitFor();
    assert.equal(await ver.getByRole('button').count(), 0, '更新时不能再点');
    await page.unroute('**/api/update');
    await apply(s);
    await page.reload();
    await ver.getByRole('button', { name: '重启服务' }).waitFor();
    assert.match(await ver.textContent(), /v0\.0\.10/);
    // 测试实例不真更新
    assert.equal((await fetch(`${base}/api/update`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await s.done();
  }
});
