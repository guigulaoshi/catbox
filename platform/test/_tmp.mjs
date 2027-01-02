// 每个测试进程最先载的：临时目录换到测试自己的那处；测试收尾删目录时，Windows 上刚退的进程还占着文件会报 ENOTEMPTY / EBUSY，统一带上重试。
// 只管测试文件自己删的；被测的代码删目录照它原来的写法跑，该重试没重试的照样看得出来
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { blockRealShell } from './_userdirs.mjs';

const nativeTemp = os.tmpdir;
os.tmpdir = () => process.env.CATBOX_TEST_TMP || nativeTemp();
const byTest = () => /[\\/](?:[^\\/]+\.)?test\.mjs[:)]/.test(new Error().stack.split('\n')[4] || '');
const patient = opts => (opts?.recursive && byTest() ? { maxRetries: 20, retryDelay: 100, ...opts } : opts);
blockRealShell();   // 先装：下面认是不是测试文件自己删的，靠调用栈第几层
for (const [box, name] of [[fsp, 'rm'], [fs, 'rmSync']]) { const real = box[name]; box[name] = function rm(at, opts) { return real.call(this, at, patient(opts)); }; }
syncBuiltinESMExports();
