// 会装机、重启、删东西、合代码的命令：参数写错就停下打用法（退出码 2），不往默认那条路走
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { badArg } from '../lib/args.mjs';

const plat = path.dirname(import.meta.dirname);

test('认得的放过，写错的、缺值的、多出来的挑出来', () => {
  const allow = { flags: ['--own'], values: ['--out'], words: 1 };
  for (const ok of [[], ['--own'], ['名', '--own'], ['--out', '目录'], ['--out=目录', '名'], ['--out=']]) assert.equal(badArg(ok, allow), '', ok.join(' '));
  for (const [bad, ...argv] of [['--onw', '--onw'], ['--out', '--out'], ['--out', '--out', '--own'], ['乙', '甲', '乙'], ['-x', '-x'], ['--own=1', '--own=1']]) assert.equal(badArg(argv, allow), bad, argv.join(' '));
});

// 先看拦的那行在，再真跑：没拦的真跑起来会收掉整套、装到手机上
const env = { ...process.env, CATBOX_HOME: path.join(plat, 'nope'), CATBOX_CHATS: path.join(plat, 'nope'), CATBOX_PORT: '1', CATBOX_CHAT_PORT: '2', CATBOX_ADB: path.join(plat, 'nope-adb') };
const bogus = (cmd, args) => new Promise(ok => execFile(cmd, args, { env, timeout: 20000, windowsHide: true }, (e, out, err) => ok({ code: e?.code ?? 0, text: out + err })));
const LIST = [['bin/phone.mjs', '--devise', 'X'], ['bin/down.mjs', '--onw'], ['bin/worktree-done.mjs', '没有这个', '--no-marge'], ['bin/setup.mjs', '--chek'], ['bin/start.mjs', 'all', '--wiat'], ['scripts/build-app.mjs', '--no-shortcuts']];
test('命令真跑一遍：什么都没做就退出', async () => {
  for (const [f] of LIST) assert.match(readFileSync(path.join(plat, f.replace('setup.mjs', 'setup-main.mjs')), 'utf8'), /^onlyArgs\(/m, f);
  await Promise.all(LIST.map(async ([f, ...a]) => { const r = await bogus(process.execPath, [path.join(plat, f), ...a]); assert.equal(r.code, 2, `${f} ${r.text}`); assert.match(r.text, /什么都没做\n用法：/, f); }));
});
test('Mac 的脚本也一样', { skip: process.platform !== 'darwin' && '只在 Mac 上用的 zsh 脚本' }, async () => {
  for (const f of ['scripts/reopen-app.sh', 'scripts/build-app.sh']) {
    assert.match(readFileSync(path.join(plat, f), 'utf8').split('\nset -')[0], /什么都没做/, f);
    const r = await bogus('/bin/zsh', [path.join(plat, f), '--nope']);
    assert.equal(r.code, 2, f); assert.match(r.text, /用法/, f);
  }
});

test('staging.sh：参数不认识的先报错，不停正在跑的试用版外壳；认识的照常停', { skip: process.platform === 'win32' ? '只有 Mac 用' : false }, async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-staging-sh-')); t.after(() => rm(top, { recursive: true, force: true }));
  for (const d of ['scripts', 'bin', 'home']) await mkdir(path.join(top, d));
  const sh = path.join(top, 'scripts', 'staging.sh'), pid = path.join(top, 'home', 'shell.pid'), calls = path.join(top, 'calls');
  await copyFile(path.join(plat, 'scripts', 'staging.sh'), sh);
  await writeFile(path.join(top, 'bin', 'staging.mjs'), `if (process.argv[2] === 'info') console.log(${JSON.stringify(JSON.stringify({ name: 'x', home: path.join(top, 'home') }))});`);
  await writeFile(path.join(top, 'bin', 'catbox-run.mjs'), `(await import('node:fs')).appendFileSync(${JSON.stringify(calls)}, 'x');`);
  await writeFile(pid, '');
  const run = (...args) => new Promise(ok => execFile('/bin/zsh', [sh, ...args], { timeout: 20000 }, (e, out, err) => ok({ code: e?.code ?? 0, err })));
  for (const args of [['--nope'], ['stpo'], ['--copy'], ['--copy', '--keep'], ['--keep', 'extra'], ['shell', '--nope']]) {
    const r = await run(...args);
    assert.equal(r.code, 2, args.join(' ')); assert.match(r.err, /什么都没做/, args.join(' '));
    assert.ok(existsSync(pid) && !existsSync(calls), `${args.join(' ')}：外壳没动`);
  }
  assert.equal((await run('--copy', 'some-chat', '--keep')).code, 0);
  assert.ok(!existsSync(pid) && existsSync(calls), '参数对的照常先停外壳');
});
