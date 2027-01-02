// 平台页面里写的中文在英文界面上得有英文：把 web/、tabs/ 里带中文的字面量挨个过一遍 i18n.js，换完还有汉字就算缺。
// 拼接的地方（${…}）代进一个数字或字母试，两样都换不出来才算。页面自带词典的（pair.*、sw.js）和同一行里自己分中英文的不查。
// 这里查不到的：分几段字符串相加拼出来的句子，和服务端回给页面的字（那些有 i18n-errors.test.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const plat = path.dirname(import.meta.dirname);

function translator() {
  const window = { CATBOX_LANG: 'en', alert() {}, confirm() {} };
  vm.runInNewContext(readFileSync(path.join(plat, 'web/i18n.js'), 'utf8'),
    { window, document: { documentElement: {}, readyState: 'complete', addEventListener() {} }, location: { search: '?lang=en' }, localStorage: { setItem() {} }, URLSearchParams });
  return window.catboxT;
}

// 取出一段脚本里的字符串字面量 [行号, 内容]；模板串里的 ${…} 记成 \u0001
function literals(src) {
  const out = []; let i = 0, last = '';
  const n = src.length;
  const line = () => src.slice(0, i).split('\n').length;
  function str(q) { const at = line(); i++; let s = ''; while (i < n && src[i] !== q) { if (src[i] === '\\') { s += src[i+1] === 'n' ? '\n' : src[i+1]; i += 2; continue; } s += src[i++]; } i++; out.push([at, s]); }
  function tpl() { const at = line(); i++; let s = ''; while (i < n && src[i] !== '`') { if (src[i] === '\\') { s += src[i+1]; i += 2; continue; } if (src[i] === '$' && src[i+1] === '{') { i += 2; code('}'); s += '\u0001'; continue; } s += src[i++]; } i++; out.push([at, s]); }
  function regex() { i++; let cls = false; while (i < n && (cls || src[i] !== '/')) { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; else if (src[i] === '\n') return; i++; } i++; }
  function code(end) {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (end && c === end && depth === 0) { i++; return; }
      if (c === '/' && src[i+1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i+1] === '*') { i = src.indexOf('*/', i + 2) + 2 || n; continue; }
      if (c === '"' || c === "'") { str(c); last = 'a'; continue; }
      if (c === '`') { tpl(); last = 'a'; continue; }
      if (c === '/' && (!last || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || /\b(return|typeof)\s*$/.test(src.slice(Math.max(0, i-10), i)))) { regex(); last = 'a'; continue; }
      if (c === '{') depth++; if (c === '}') depth--;
      if (!/\s/.test(c)) last = c;
      i++;
    }
  }
  code('');
  return out;
}
const HAN = /[\u3400-\u9fff]/;
const OWN_WORDS = /^(web\/(pair\.(js|html)|sw\.js|cards\.js|i18n\.js)|web\/vendor\/)/;
const INLINE = /catboxLang|\bisEn\b|\ben \?|lang === .en|reportUiError/;   // 同一行自己分了中英文，或只进日志
// 确认过不缺英文的：语言名、日志和内部用的字、拼进别的句子整句翻的片段
const FINE = new Set([
  // 说明页自带中英两份
  'web/unsupported.html 「{}」只支持 {}',
  'web/unsupported.html 这台电脑的系统用不了它的页面，请在 {} 上打开。',
  'web/outbox.js 待交箱',
  'web/shell.js 界面发生错误',
  'web/shell.js 移除「{}」？手机上不再记它，以后要连得重新配对。{}',
  'web/shell.js {}放在「{}」下面',
  'web/shell.js 对话页面',
  'web/shell.js 页面问题',
  'web/shell.js {}|ui:设置',
  'web/shell.js {}|ui:设置',
  'tabs/context/index.html 中文',
  'tabs/dev/dev.js 开发页面发生错误',
  'tabs/dev/dev.js 开发页面脚本',
  'tabs/dev/dev.js 开发页面异步脚本',
  'tabs/dev/dev.js  · {} 个问题',
  'tabs/dev/dev.js  · 覆盖 {}',
  'tabs/dev/dev.js {} · {} · {} 通过 / {} 失败{}',
  'tabs/dev/dev.js {} 小时 {} 分钟',
  'tabs/dev/dev.js {} 分钟',
  'tabs/dev/dev.js 跑了 {}',
  'tabs/dev/dev.js {}后',
  'tabs/dev/dev.js 还要约 {}',
  'tabs/dev/dev.js 比平时多了 {}',
  'tabs/dev/dev.js CatBox 外壳',
  'tabs/dev/dev.js CatBox 外壳 · 起停服务',
  'tabs/dev/dev.js macOS 内存压力',
  'tabs/dev/dev.js macOS 崩溃报告',
  'tabs/dev/dev.js macOS 诊断报告',
  'tabs/dev/dev.js 外壳 · ',
  'tabs/dev/push-history.js 通过',
  'tabs/dev/run.js 通过',
  'tabs/dev/run.js 跳过',
  'tabs/dev/sched.js 每天 {}',
  'tabs/dev/sched.js 每{} {}:{}',
  'tabs/dev/sched.js 今天 {}',
  'tabs/dev/sched.js 明天 {}',
  'tabs/dev/sched.js 昨天 {}',
  'tabs/dev/sched.js {}月{}日 {}',
  'tabs/dev/sched.js {}年{}月{}日 {}',
  'tabs/dev/sched.js 正在对话里做',
  'tabs/dev/sched.js {}（{} 开始）',
  'tabs/dev/sched-runs.js 平均用 {}',
  'tabs/dev/sched-runs.js 共 {}',
  'tabs/feedback/issue-url.js …（太长，已截断）',
  'tabs/inventory/inventory.js 下面这些',
  'tabs/inventory/inventory.js 共 {}，用了 {}；{}占 {}',
  'tabs/settings/data.js 云端',
  'tabs/settings/data.js {}近 {} 天',
  'tabs/settings/settings.js 中文',
  'tabs/tokens/tokens.js 没读到',
  'tabs/tokens/tokens.js {}n总计 {} · 净消耗 {}{}',
  'tabs/trash/trash.js  · 连同 {} 个下级对话',
  'tabs/trash/trash.js {} 归档 · 本地已删除，{}{}',
  'tabs/trash/trash.js 只在备份里有',
  'tabs/trash/trash.js 没备份过，找不回来',
  'tabs/trash/trash.js 备份里有的话能取回',
  'tabs/trash/trash.js 备份里只有 {} 的，之后改的找不回来',
  'tabs/trash/trash.js {} 归档 · 本地已删除，没设备份，找不回来{}',
  'tabs/trash/trash.js {} 归档 · 本地已删除，要从整机备份里找{}',
  'tabs/trash/trash.js {} 归档 · 本地还留 {} 天{}',
  'tabs/wait/wait.js 这一套猫窝换了端口，模板服务要用的端口 {} 超出范围（1024–65535）。设环境变量 CATBOX_SVC_OFFSET 换一个偏移，再重启猫窝。',
  'tabs/wait/wait.js 模板服务要用的端口 {} 跟猫窝自己的端口撞了。设环境变量 CATBOX_SVC_OFFSET 换一个偏移，再重启猫窝。',
  'tabs/wait/wait.js 端口 {} 上是另一套猫窝的服务，没有连它。停掉那一套的服务，或用 CATBOX_SVC_OFFSET 给这一套换个端口偏移。',
]);

function files(dir) {
  return readdirSync(path.join(plat, dir), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.(js|html)$/.test(e.name) ? [`${dir}/${e.name}`] : []));
}
function texts(file) {
  const src = readFileSync(path.join(plat, file), 'utf8');
  if (!file.endsWith('.html')) return literals(src);
  const lineAt = i => src.slice(0, i).split('\n').length;
  const out = [...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].flatMap(m => literals(m[1]).map(([l, s]) => [l + lineAt(m.index) - 1, s]));
  const body = src.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ''));
  const at = i => body.slice(0, i).split('\n').length;
  for (const m of body.matchAll(/>([^<]+)</g)) out.push([at(m.index), m[1].trim()]);
  for (const m of body.matchAll(/\b(?:aria-label|title|placeholder|data-tip)="([^"]*)"/g)) out.push([at(m.index), m[1]]);
  return out;
}

test('平台页面里的中文都有英文', () => {
  const t = translator(), missing = [];
  for (const file of [...files('web'), ...files('tabs')].filter(f => !OWN_WORDS.test(f))) {
    const lines = readFileSync(path.join(plat, file), 'utf8').split('\n');
    for (const [line, raw] of texts(file)) {
      if (!HAN.test(raw) || INLINE.test(lines[line - 1] || '')) continue;
      if (!['3', 'X'].map(v => t(raw.replaceAll('\u0001', v))).every(o => HAN.test(o.replaceAll('X', '')))) continue;
      const key = `${file} ${raw.replaceAll('\u0001', '{}').replaceAll('\n', ' ')}`;
      if (!FINE.has(key)) missing.push(`${file}:${line} ${key.slice(file.length + 1)}`);
    }
  }
  assert.deepEqual(missing, [], '在 web/i18n.js 补英文；确实不用翻的写进这个文件的 FINE');
});
