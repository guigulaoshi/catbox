// 装机验收脚本：参数写错不往默认那条路（给真手机装正式 App）走；首屏等到对了再判
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { settle } from '../scripts/verify.mjs';

const scripts = path.join(import.meta.dirname, '../scripts');
const good = { topTabs: ['列表', '对话', '页面'], mtopVisible: true, hasRefresh: true, dataPhone: true, mmodelVisible: true, visibleDesktopPicks: 0 };

test('对话页的脚本还没跑完时不算错，等它切成手机样子；一直不对才报最后看到的', async () => {
  let t = 0; const clock = { now: () => t, pause: async ms => { t += ms; } };
  const seen = [null, { ...good, dataPhone: false }, { ...good, dataPhone: false }, good];
  assert.equal(await settle(async () => seen.shift(), clock), good);
  await assert.rejects(settle(async () => ({ ...good, dataPhone: false }), clock), /单胶囊/);
  await assert.rejects(settle(async () => null, clock), /未就绪/);
});

test('不认识的参数停下打用法，不打包、不碰手机', { skip: process.platform !== 'darwin' && '只在 Mac 上用的 zsh 脚本' }, () => {
  const top = mkdtempSync(path.join(tmpdir(), 'deploy-args-')), ran = path.join(top, 'ran');
  try {
    // 整份拷出来跑，打包脚本和 adb 都是桩：万一没拦住也碰不到真手机
    const file = path.join(top, 'skills/x/scripts/deploy-and-verify.sh');
    cpSync(scripts, path.dirname(file), { recursive: true });
    for (const f of ['platform/scripts/build-android.sh', 'bin/adb']) { const at = path.join(top, f); mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, `#!/bin/zsh\nprint -r -- "$0 $*" >> ${JSON.stringify(ran)}\n`); chmodSync(at, 0o755); }
    const run = (...a) => spawnSync('/bin/zsh', [file, ...a], { encoding: 'utf8', timeout: 20000, env: { ...process.env, ZDOTDIR: top, PATH: `${path.join(top, 'bin')}:${process.env.PATH}` } });
    for (const a of [['--stagng', 'emulator-5554'], ['deploy'], ['--staging', '--force'], ['--verify-only', 'A', 'B'], ['']]) { const r = run(...a); assert.equal(r.status, 2, a.join(' ')); assert.match(r.stderr, /什么都没做[\s\S]*--verify-only/); }
    for (const a of ['--help', '-h']) { const r = run(a); assert.equal(r.status, 0); assert.match(r.stdout, /--staging <dev>/); }
    assert.equal(existsSync(ran), false, '打包脚本和 adb 一次都没叫');
  } finally { rmSync(top, { recursive: true, force: true }); }
});
