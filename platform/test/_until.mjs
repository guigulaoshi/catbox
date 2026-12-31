// 等条件成立：每 20 毫秒看一眼，成立了回它的值；超时只是兜底（给足，机器忙不算坏），到点说清在等什么。
// 每次都隔一小会儿：条件里常要读文件、问服务，一刻不停地读，Windows 上写的那边换不掉文件
import assert from 'node:assert/strict';

export async function until(ok, what = '条件成立', ms = 20000) {
  for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 20))) {
    const got = await ok();
    if (got) return got;
    if (Date.now() > end) assert.fail(`等不到：${what}`);
  }
}
