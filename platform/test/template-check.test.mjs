// 模板写坏了要说出来、修好了结；empty 借软链指到模板外面的不给看；太大的日志只留最后一截
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { closeSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTemplate, insideOf, tabIdOk, templateWatch } from '../core/template-check.mjs';
import { IS_WIN, openLog, trimLog } from '../lib/os.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shelf = process.env.CATBOX_TEMPLATES_DIR || path.join(plat, '..', 'templates');
const until = async (ok, what) => { for (const end = Date.now() + 10000; !ok();) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 20)); } };
const temp = async t => { const top = await mkdtemp(path.join(tmpdir(), 'tpl-check-')); t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return top; };
const zh = async (dir, cfg) => { await writeFile(path.join(dir, 'template.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg)); return (await checkTemplate(dir)).problems.map(p => { assert.ok(p.en && !/[\u4e00-\u9fff]/.test(p.en.replace(/"[^"]*"/g, '')), p.en); return p.zh; }); };

test('本机的模板都没问题', { skip: existsSync(shelf) ? false : '没有模板目录' }, async () => {
  for (const id of readdirSync(shelf)) if (existsSync(path.join(shelf, id, 'template.json'))) assert.deepEqual((await checkTemplate(path.join(shelf, id))).problems, [], id);
});

test('说明里的最小样例照抄就能用；写错的每一样都说得出来', async t => {
  const dir = await temp(t);
  await writeFile(path.join(dir, 'empty.html'), '<p>空</p>');
  const doc = readFileSync(path.join(plat, 'docs', 'templates.md'), 'utf8'), sample = JSON.parse(/```json\s*([\s\S]*?)```/.exec(doc)[1]);
  assert.deepEqual(await zh(dir, sample), []);
  const one = async (cfg, re) => { const got = await zh(dir, cfg); assert.equal(got.length, 1, JSON.stringify(got)); assert.match(got[0], re); };
  await one('{ "name": "x" "tabs": [] }', /不是有效的 JSON/);
  await one('[]', /最外层/);
  await one({}, /缺 name/);
  await one({ name: 'x', tabs: {} }, /tabs 要写成数组/);
  await one({ name: 'x', requires: 3 }, /requires/);
  const tab = more => ({ name: 'x', tabs: [{ id: 'a', name: '甲', url: 'http://127.0.0.1:4777/', ...more }] });
  await one(tab({ name: '' }), /缺 name/);
  await one(tab({ id: '../../x' }), /id 不能用/);
  await one(tab({ url: '/svc/4777/' }), /不写 \/svc/);
  await one(tab({ url: 'http://127.0.0.1:4777/?d={chat}' }), /不认识的占位符 \{chat\}/);
  await one(tab({ url: undefined }), /不会显示/);
  await one(tab({ url: undefined, file: 'a.html' }), /就要有 empty/);
  await one(tab({ url: undefined, file: '{template}/a.html', empty: 'empty.html' }), /不能用 \{template\}/);
  await one(tab({ url: undefined, file: '../a.html', empty: 'empty.html' }), /相对路径/);
  await one(tab({ url: undefined, file: 'a.html', empty: 'none.html' }), /找不到/);
  await one({ name: 'x', tabs: [...tab().tabs, ...tab().tabs] }, /重复/);
  await one({ name: 'x', services: [{ name: '甲', port: 80 }] }, /port/);
  await one({ name: 'x', services: [{ name: '甲', port: 4777 }, { name: '乙', port: 4777 }] }, /端口 4777 跟前面的重复/);
  assert.deepEqual(['a', '看板', 'a.b'].map(tabIdOk), [true, true, true]);
  assert.deepEqual(['', '..', 'a/b', 'a\\b', 3, undefined].map(tabIdOk), [false, false, false, false, false, false]);
});

test('empty 是指到外面的软链：自检说找不到', { skip: IS_WIN ? 'Windows 上建文件软链要管理员权限' : false }, async t => {
  const top = await temp(t), dir = path.join(top, 'tpl');
  await mkdir(dir);
  await writeFile(path.join(top, 'secret.txt'), 'x'); await writeFile(path.join(dir, 'real.html'), 'x');
  await symlink('../secret.txt', path.join(dir, 'out.html')); await symlink('real.html', path.join(dir, 'in.html'));
  assert.equal(await insideOf(path.join(dir, 'out.html'), [dir]), '');
  assert.ok(await insideOf(path.join(dir, 'in.html'), [dir]));
  assert.match((await zh(dir, { name: 'x', tabs: [{ id: 'a', name: '甲', file: 'a.html', empty: 'out.html' }] }))[0], /找不到/);
});

test('平台读到写坏的说一次，没变不重说，修好了再说一次；正在改的等停下', async t => {
  const dir = await temp(t), file = path.join(dir, 'template.json'), told = [], how = [];
  const look = templateWatch({ onTemplate: x => { told.push(x.problems.length); how.push(x.changed); }, quietMs: 60e3 });
  const put = async (text, at) => { await writeFile(file, text); await utimes(file, new Date(at), new Date(at)); look('x', dir); };
  await put('{', Date.now() - 3600e3); await until(() => told.length === 1, '说写坏了');
  look('x', dir); look('x', dir);
  await put('{"name":"好"}', Date.now() - 1800e3); await until(() => told.length === 2, '说修好了');
  assert.deepEqual(told, [1, 0]);
  await put('{', Date.now() - 900e3); await until(() => told.length === 3, '又写坏了');
  await rm(file); look.sweep(); await until(() => told.length === 4, '模板删了：了结'); look.sweep();
  assert.deepEqual(told, [1, 0, 1, 0]);
  assert.deepEqual(how, [false, true, true, true], '起来头一回看到的不算变了：一直坏着的不因为重启又报一遍');
  const soon = [], fresh = templateWatch({ onTemplate: x => { soon.push(x.problems.length); }, quietMs: 300 });
  await writeFile(file, '{'); fresh('x', dir);
  await until(() => soon.length === 1, '停下以后自己再看'); assert.ok(Date.now() - statSync(file).mtimeMs >= 250);
});

test('自检命令：没问题退出码 0，有问题 1 并逐条列出', async t => {
  const dir = await temp(t);
  const run = () => new Promise(r => execFile(process.execPath, [path.join(plat, 'bin', 'template-check.mjs'), dir], { windowsHide: true }, (e, out) => r([e?.code || 0, out])));
  assert.equal((await run())[0], 1);
  await writeFile(path.join(dir, 'template.json'), '{"name":"x"}'); assert.equal((await run())[0], 0);
  await writeFile(path.join(dir, 'template.json'), '{}'); const [code, out] = await run(); assert.equal(code, 1); assert.match(out, /缺 name/);
});

test('日志太大只留最后一截，从整行开始；没到上限不动；重新起时也剪', async t => {
  const f = path.join(await temp(t), 'a.log'), lines = Array.from({ length: 1000 }, (_, i) => `第 ${i} 行`).join('\n') + '\n';
  writeFileSync(f, lines);
  assert.equal(trimLog(f, { opening: true }), false); assert.equal(readFileSync(f, 'utf8'), lines);
  assert.equal(trimLog(f, { max: 1000, keep: 200, opening: true }), true);
  const left = readFileSync(f, 'utf8'); assert.ok(left.length < 200 && lines.endsWith(left) && left.startsWith('第 '), left);
  const fd = openLog(f); closeSync(fd); assert.equal(readFileSync(f, 'utf8'), left);
  assert.equal(trimLog(path.join(path.dirname(f), '没有.log')), false);
});
