// 安卓「连不上电脑」整屏页的自动重试：网络恢复、回到前台、定时退避；别的画面一出来就停，不重复发起。
// 逻辑写在界面类里，跑不起来，只守住每个方法里不能丢的那一步
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { methodOf } from './_java.mjs';

const main = await readFile(path.join(import.meta.dirname, '../android/src/local/catbox/workbench/MainActivity.java'), 'utf8');
const body = sign => { const got = methodOf(main, sign); assert.ok(got, `找不到方法 ${sign}`); return got; };

test('安卓连不上页：网络恢复、回到前台、定时退避会自己重试，离开这一屏就停', () => {
  assert.match(body(/void watchNetwork\(\)/), /onAvailable[\s\S]*if \(unreachable\) retryNow\(\)/, '网络回来马上试');
  assert.match(body(/void onResume\(\)/), /if \(unreachable\) retryNow\(\)/, '回到前台马上试');
  assert.match(body(/void scheduleRetry\(\)/), /postDelayed\(autoRetry, RETRY_MS\[[^\]]*retryStep\+\+/, '定时越试越慢');
  assert.match(body(/void probeUnreachable\(\)/), /if \(!unreachable \|\| probing \|\| !resumed\) return;/, '正在试、在后台时不重复发起');
  for (const sign of [/void showStatus\(String \w+, boolean \w+\)/, /void showSetup\(\)/, /void openWeb\(String \w+\)/]) assert.match(body(sign), /stopRetry\(\);/, `${sign} 要停掉重试`);
  assert.match(body(/void showUnreachable\(\)/), /showStatus\([\s\S]*unreachable = true;\s*scheduleRetry\(\)/, '连不上整屏页出来就排下一次');
});
