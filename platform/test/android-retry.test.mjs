// 安卓「连不上电脑」整屏页的自动重试：网络恢复、回到前台、定时退避；别的画面一出来就停，不重复发起
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const main = await readFile(path.join(import.meta.dirname, '../android/src/local/catbox/workbench/MainActivity.java'), 'utf8');

test('安卓连不上页：网络恢复、回到前台、定时退避会自己重试，离开这一屏就停', () => {
  assert.match(main, /registerDefaultNetworkCallback\(netWatch\)/);
  assert.match(main, /onAvailable\([^)]*\) \{ main\.post\(\(\) -> \{ if \(unreachable\) retryNow\(\);/);
  assert.match(main, /if \(unreachable\) retryNow\(\);\s+else if \(showingOffline/, '回到前台马上试');
  assert.match(main, /RETRY_MS\[Math\.min\(retryStep\+\+/, '定时越试越慢');
  assert.match(main, /if \(!unreachable \|\| probing \|\| !resumed\) return;/, '正在试、在后台时不重复发起');
  for (const f of ['showStatus(String msg, boolean retry)', 'showSetup()', 'openWeb(String url)']) assert.ok(main.includes(`private void ${f} {\n    stopRetry();`), `${f} 要先停掉重试`);
  assert.equal(main.match(/showStatus\(Saver\.t\("连不上「/g).length, 1, '连不上整屏页只从 showUnreachable 出');
});
