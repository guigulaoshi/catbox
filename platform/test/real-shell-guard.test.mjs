// 测试不许写这台电脑真的猫窝外壳目录（test/_userdirs.mjs）：拦得住、吞掉报错也算没过、用例换用户目录时几个系统的变量一起换
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { shellDataDir } from '../lib/os.mjs';
import { fakeUser, realShellDirs, userEnv } from './_userdirs.mjs';

const here = import.meta.dirname, root = path.resolve(here, '..', '..');
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'catbox-guard-')); t.after(() => rm(d, { recursive: true, force: true })); return d; };
// 另起一个进程，照测试那样先载 _tmp.mjs；home 当成真的用户目录
const run = (home, code, { tmp = path.join(here, '_tmp.mjs'), env = {} } = {}) => spawnSync(process.execPath, ['--import', pathToFileURL(tmp).href, '--input-type=module', '-e', code],
  { encoding: 'utf8', windowsHide: true, env: { ...process.env, NODE_OPTIONS: '', CATBOX_TEST_REAL_HOME: home, ...env } });
// 平台的和自媒体的（导成独立仓库，自带一份）；导出的公开版没有自媒体模板
const preloads = [path.join(here, '_tmp.mjs'), path.join(root, 'templates', 'media', 'media', 'test', '_tmp.mjs')].filter(existsSync);

test('往真的外壳目录写：三个系统的位置、各种写法都拦下，原来的文件一字不变；报错被吞掉进程也算没过', async t => {
  const home = await temp(t);
  for (const rel of ['AppData/Roaming/CatBox', 'Library/Application Support/CatBox', '.config/CatBox']) {
    const dir = path.join(home, rel), log = path.join(dir, 'app.log');
    await mkdir(dir, { recursive: true }); await writeFile(log, '用户自己的日志\n');
    const was = (await stat(log)).mtimeMs;
    for (const tmp of preloads) {
      const r = run(home, `import fs from 'node:fs'; import { writeFile, appendFile, rm } from 'node:fs/promises'; import { createWriteStream } from 'node:fs';
        const log = ${JSON.stringify(log)}, no = [];
        for (const f of [() => writeFile(log, 'x'), () => appendFile(log, 'x'), () => rm(log), () => fs.writeFileSync(log, 'x'), () => fs.renameSync(log, log + '.1'), () => fs.closeSync(fs.openSync(log, 'a')), () => createWriteStream(log)]) try { await f(); no.push(String(f)); } catch (e) { if (!/真的猫窝外壳目录/.test(e.message)) no.push(e.message); }
        console.error('漏了' + JSON.stringify(no)); console.error(fs.readFileSync(log, 'utf8'));`, { tmp });
      assert.match(r.stderr, /漏了\[\]/, r.stderr); assert.match(r.stderr, /用户自己的日志/, '读照样能读');
      assert.equal(r.status, 1, '吞掉了报错也算没过');
    }
    assert.equal(await readFile(log, 'utf8'), '用户自己的日志\n'); assert.equal((await stat(log)).mtimeMs, was);
  }
  const fine = run(home, `import { mkdirSync } from 'node:fs'; mkdirSync(${JSON.stringify(path.join(home, 'AppData', 'Roaming', 'npm'))}, { recursive: true });`);
  assert.equal(fine.status, 0, `别的目录不拦：${fine.stderr}`);
});

test('%APPDATA% 指到别处的电脑上也拦；用例自己换成临时目录的不拦', () => {
  const far = path.resolve('/公司盘/Roaming'), dirs = e => realShellDirs({ CATBOX_TEST_REAL_HOME: path.resolve('/用户'), ...e }, [path.resolve('/临时')]);
  assert.ok(dirs({ APPDATA: far }).includes(path.join(far, 'CatBox')));
  const mine = path.resolve('/临时/a/Roaming');
  assert.ok(!dirs({ APPDATA: mine }).includes(path.join(mine, 'CatBox')));
});

test('拿临时目录当用户目录：哪个系统认的变量都跟着换，外壳数据目录落在里面；用完还原', async t => {
  const top = await temp(t), env = { HOME: '/真的', APPDATA: 'C:\\真的\\Roaming', XDG_CONFIG_HOME: '/真的/.config' }, was = { ...env };
  const back = fakeUser(top, env), flat = p => p.replaceAll('\\', '/');
  for (const platform of ['win32', 'darwin', 'linux']) assert.ok(flat(shellDataDir({ home: top, env, platform })).startsWith(`${flat(top)}/`), platform);
  back(); assert.deepEqual(env, was);
  assert.ok(Object.values(userEnv(top)).every(v => v.startsWith(top)));
});
