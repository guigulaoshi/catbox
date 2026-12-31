// 命令带 --help 或 -h 时只打印文件开头那段用法就退出，什么都不做。会真干活的命令在第一行 import 它：要赶在别的模块之前。
// 「--」后面的是交给别的命令的参数，不算。
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const usageOf = text => {
  const out = [];
  for (const l of text.replace(/^#!.*\r?\n/, '').split(/\r?\n/)) {
    if (!l.startsWith('//')) break;
    out.push(l.replace(/^\/\/ ?/, ''));
  }
  return out.join('\n');
};

const args = process.argv.slice(2), cut = args.indexOf('--');
const own = cut < 0 ? args : args.slice(0, cut);
if (process.argv[1] && (own.includes('--help') || own.includes('-h'))) {
  let file = '';
  try { file = realpathSync(process.argv[1]); } catch { /* 不是从文件跑的 */ }
  const text = /[\\/](bin|scripts)[\\/][^\\/]+\.mjs$/.test(file) && file.startsWith(fileURLToPath(new URL('..', import.meta.url))) ? readFileSync(file, 'utf8') : '';
  // 只管自己写明用它的平台命令：自己会处理 --help 的命令、测试、别的程序间接引到这里的不抢
  if (text.includes("import '../lib/help.mjs'")) {
    console.log(`用法：\n${usageOf(text)}`);
    process.exit(0);
  }
}
