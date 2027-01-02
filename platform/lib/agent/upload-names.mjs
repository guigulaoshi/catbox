// 贴进来的文件存盘用安全的写法（空格、括号换成 -），原名另记在旁边的 .<存盘名>.name 里，只给人看。
// 发出去的那条话带上 names（{ 存盘名: 原名 }）进对话档案，上传的那份清掉以后照样认得。
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export const PASTED = /（贴了(?:一张图|一个 PDF|一个文件)：([^）\n]+)）/g;
const beside = file => path.join(path.dirname(file), `.${path.basename(file)}.name`);
// 原名：只要最后一段，去掉控制字符和会把字序弄反的字符，最长 255 字
export const cleanName = name => [...String(name || '').split(/[\\/]/).pop().replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '').trim()].slice(0, 255).join('');

// 存盘名里看得出原名的不用记
export async function keepName(file, orig) {
  const name = cleanName(orig);
  if (!name || path.basename(file).endsWith(`-${name}`)) return;
  await writeFile(beside(file), name, { mode: 0o600 }).catch(e => console.error(`附件原名没记上：${e.message}`));
}
// 一句话里贴的文件，改过名的那几个；一个都没有回 null
export function namesIn(text) {
  const out = {};
  for (const [, file] of String(text || '').matchAll(PASTED)) {
    if (!path.isAbsolute(file)) continue;
    try { const name = cleanName(readFileSync(beside(file), 'utf8')); if (name) out[path.basename(file)] = name; } catch { /* 没改过名 */ }
  }
  return Object.keys(out).length ? out : null;
}
