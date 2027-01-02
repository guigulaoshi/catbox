// 安卓打包脚本：「猫窝测试」只在临时目录里打，正式包和它的元数据一字不变；现成安装包跟元数据对不上就重打，不拿来装。工具（aapt2、adb 等）全用桩，不碰真 SDK 和真手机
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { androidSrcStamp } from '../core/android-update.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sha = b => createHash('sha256').update(b).digest('hex');

function setup(top) {
  const p = (...a) => path.join(top, ...a), fake = p('platform');
  const bin = (file, body) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, `#!/bin/zsh\n${body}\nexit 0\n`); chmodSync(file, 0o755); };
  const after = flag => `out=""; for ((i=1;i<=$#;i++)); do if [[ "\${@[$i]}" == ${flag} ]]; then out="\${@[$((i+1))]}"; fi; done`;
  for (const f of ['scripts/build-android.sh', 'web/logo.svg', 'core/android-update.mjs', 'lib', 'android']) cpSync(path.join(plat, f), path.join(fake, f), { recursive: true });
  mkdirSync(path.join(fake, 'bin'), { recursive: true });
  writeFileSync(path.join(fake, 'bin/staging.mjs'), 'console.log(JSON.stringify({ port: 4599 }));');
  writeFileSync(path.join(fake, 'bin/lock.mjs'), "import { execFileSync } from 'node:child_process'; const a = process.argv, c = a.slice(a.indexOf('--') + 1); execFileSync(c[0], c.slice(1), { stdio: 'inherit' });");
  mkdirSync(p('sdk/platforms/android-35'), { recursive: true });
  const bt = (...a) => p('sdk/build-tools/35.0.0', ...a);
  bin(bt('aapt2'), `${after('-o')}; print -r -- "pkg $*" > "$out"`);
  bin(bt('d8'), `${after('--output')}; echo dex > "$out/classes.dex"`);
  bin(bt('zipalign'), 'cp "$3" "$4"');
  bin(bt('apksigner'), `${after('--out')}; cp "\${@[-1]}" "$out"`);
  for (const x of ['swift', 'zip', 'curl']) bin(p('stub', x), '');
  bin(p('stub/adb'), `print -r -- "$*" >> ${p('adb.log')}\nif [[ "$1" == devices ]]; then printf 'List\\nPHONE1\\tdevice\\n'; fi\nif [[ "$*" == *install* ]]; then cp "\${@[-1]}" ${p('installed.apk')}; fi`);
  for (const x of ['javac', 'keytool']) bin(p('jdk/bin', x), '');
  const run = p('run'), apk = path.join(run, 'CatBox.apk'), official = Buffer.from('正式安装包');
  mkdirSync(run, { recursive: true }); mkdirSync(p('user'), { recursive: true });
  writeFileSync(path.join(run, 'android.keystore'), 'k'); writeFileSync(path.join(run, 'android-keystore.pass'), 'x');
  writeFileSync(apk, official);
  writeFileSync(`${apk}.json`, JSON.stringify({ packageName: 'local.catbox.workbench', versionCode: 1, sha256: sha(official), size: official.length, srcStamp: androidSrcStamp(fake) }));
  const env = { ...process.env, HOME: p('user'), ZDOTDIR: p('user'), CATBOX_HOME: run, ANDROID_HOME: p('sdk'), JAVA_HOME: p('jdk'), PATH: `${p('stub')}:${process.env.PATH}` };
  const build = (...args) => new Promise(resolve => execFile('/bin/zsh', [path.join(fake, 'scripts/build-android.sh'), ...args], { env, timeout: 60e3 }, (err, out, errOut) => resolve({ code: err ? 1 : 0, text: out + errOut })));
  return { apk, official, build, installed: () => readFileSync(p('installed.apk'), 'utf8') };
}
const opt = { skip: process.platform === 'darwin' ? false : '打包脚本只在 Mac 上跑' };

test('装「猫窝测试」不动 runtime 里的正式安装包', opt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'build-android-'));
  try {
    const t = setup(top), meta = readFileSync(`${t.apk}.json`, 'utf8');
    const r = await t.build('--staging', 'emulator-5554');
    assert.equal(r.code, 0, r.text);
    assert.match(t.installed(), /local\.catbox\.workbench\.test/, '装上去的是测试包');
    assert.deepEqual(readFileSync(t.apk), t.official, '正式包一字不变');
    assert.equal(readFileSync(`${t.apk}.json`, 'utf8'), meta);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('现成安装包跟元数据的校验码对不上：不复用，重打', opt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'build-android-'));
  try {
    const t = setup(top);
    assert.match((await t.build()).text, /复用现成安装包/, '对得上的照样复用');
    writeFileSync(t.apk, '被别的东西盖过');
    const r = await t.build();
    assert.equal(r.code, 0, r.text);
    assert.doesNotMatch(r.text, /复用现成安装包/);
    assert.match(t.installed(), /^pkg link/, '装的是新打的');
    assert.equal(JSON.parse(readFileSync(`${t.apk}.json`, 'utf8')).sha256, sha(readFileSync(t.apk)));
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('签名失败时上一个好包和它的元数据还在；参数写错直接停下，不打包装机', opt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'build-android-'));
  try {
    const t = setup(top), meta = readFileSync(`${t.apk}.json`, 'utf8');
    writeFileSync(path.join(top, 'sdk/build-tools/35.0.0/apksigner'), '#!/bin/zsh\nexit 1\n');
    const r = await t.build('--force');
    assert.equal(r.code, 1, r.text);
    assert.deepEqual(readFileSync(t.apk), t.official);
    assert.equal(readFileSync(`${t.apk}.json`, 'utf8'), meta);
    const help = await t.build('--help'); assert.equal(help.code, 0); assert.match(help.text, /--apk-only/);
    const bad = await t.build('--nope');
    assert.equal(bad.code, 1);
    assert.match(bad.text, /用法/);
    // 跟在后面的写错、写反也停下：漏看一个 --staging 就会装成正式包
    for (const a of [['--force', '--staging', 'emulator-5554'], ['--staging', '--force'], ['--staging', 'emulator-5554', '--nope'], ['', '--staging']]) assert.match((await t.build(...a)).text, /什么都没做/, a.join(' '));
    assert.throws(() => t.installed(), /ENOENT/, '什么都没装');
  } finally { rmSync(top, { recursive: true, force: true }); }
});
