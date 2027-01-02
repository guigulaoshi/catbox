// 安卓外壳记住网页里选的深浅色和语言（Look.java）：一打开、连不上电脑那一屏照它画；没记过的照系统；旧网页不带语言时不动
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exe, jdkBin, noJdk } from './_jdk.mjs';

const src = path.join(import.meta.dirname, '../android/src/local/catbox/workbench');

test('记过的照记的，没记过、跟随系统的照系统', { skip: noJdk }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-look-'));
  try {
    await writeFile(path.join(dir, 'T.java'), `package local.catbox.workbench;
public class T { public static void main(String[] a) {
  StringBuilder o = new StringBuilder();
  for (String m : new String[] { "", "system", "dark", "light" }) for (boolean sys : new boolean[] { false, true }) o.append(Look.dark(m, sys) ? 1 : 0);
  for (String sys : new String[] { "en", "zh" }) { java.util.Locale.setDefault(new java.util.Locale(sys)); for (String l : new String[] { "", "zh", "en", "fr" }) { Look.lang = l; o.append(Look.zh() ? 'z' : 'e'); } }
  System.out.print(o);
} }`);
    const c = spawnSync(path.join(jdkBin, exe('javac')), ['-encoding', 'UTF-8', '-nowarn', '-d', dir, path.join(src, 'Look.java'), path.join(dir, 'T.java')], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    const r = spawnSync(path.join(jdkBin, exe('java')), ['-cp', dir, 'local.catbox.workbench.T'], { encoding: 'utf8' });
    assert.equal(r.stdout, '01011100' + 'ezee' + 'zzez', r.stderr);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('外壳接上了：启动先用记着的，网页说了就记下；进程一起来就读语言', async () => {
  const [main, app, manifest] = await Promise.all([path.join(src, 'MainActivity.java'), path.join(src, 'App.java'), path.join(src, '../../../../AndroidManifest.xml')].map(f => readFile(f, 'utf8')));
  const create = main.slice(main.indexOf('void onCreate('), main.indexOf('void onDestroy('));
  assert.ok(create.indexOf('dark = wantDark(') > 0 && create.indexOf('dark = wantDark(') < create.indexOf('applySystemBars(dark)'));
  const set = main.slice(main.indexOf('case "ui.setTheme"'), main.indexOf('if (!keyOk(k))'));
  assert.ok(set.indexOf('rememberLook(mode, lang)') > 0 && set.indexOf('rememberLook(mode, lang)') < set.indexOf('applySystemBars('));
  assert.match(app, /Look\.lang = .*getString\(Look\.LANG, ""\)/);
  assert.match(manifest, /<application android:name="\.App"/);
});
