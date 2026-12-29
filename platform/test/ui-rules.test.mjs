// 界面写法守护：外壳、对话页、写稿页按同一条线分手机和电脑；按钮的中文字两个以上；标了不翻的地方里，按钮的提示自己翻；连不上的页面按界面语言出字
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const plat = path.dirname(import.meta.dirname), read = f => readFileSync(path.join(plat, f), 'utf8');
const under = dir => readdirSync(path.join(plat, dir), { recursive: true }).map(f => path.join(dir, String(f))).filter(f => /\.(js|css|html)$/.test(f) && !/vendor/.test(f));

test('外壳、对话页、写稿页判断手机的断点只用 820 / 821', () => {
  const bad = [];
  for (const f of [...under('web'), ...under('lib/agent'), ...under('tabs/write')]) {
    for (const m of read(f).matchAll(/\((max|min)-width: *(\d+)px\)/g)) {
      const px = Number(m[2]);
      // 600 以下是组件自己的收窄，不是分手机和电脑
      if (px >= 700 && px !== (m[1] === 'max' ? 820 : 821)) bad.push(`${f}：${m[0]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('平台各页的按钮不用单个汉字', () => {
  const bad = [];
  for (const f of under('tabs').concat(under('web'))) for (const m of read(f).matchAll(/el\('button', '[^']*', '[\u4e00-\u9fff]'\)|<button[^>]*>[\u4e00-\u9fff]<\/button>/g)) bad.push(`${f}：${m[0]}`);
  assert.deepEqual(bad, []);
});

test('表格放不下时靠两边淡出提示，不放箭头和按钮（看着像能点）', () => {
  const src = read('web/tables.js');
  assert.match(src, /mask-image: var\(--tblfade\)/);
  assert.doesNotMatch(src, /createElement\('button'\)|<button|rotate\(/);
});

test('连不上电脑的页面：中文界面出中文，别的语言一律英文', () => {
  const line = /const langParam = [\s\S]*?const en = [^\n]*\n/.exec(read('app/remote-fail.html'))[0];
  const en = (param, nav) => vm.runInNewContext(`${line}; en`, { p: new URLSearchParams(param ? { lang: param } : {}), navigator: { language: nav } });
  assert.deepEqual([en('zh', 'en-US'), en('en', 'zh-CN'), en('', 'zh-TW'), en('', 'fr'), en('', '')], [false, true, false, true, true]);
  assert.match(read('app/main.mjs'), /lang: lang\.cur \}\)/, '打开时带上外壳的语言');
});

test('#split2 拖拽上限与 CSS 右栏 262px 保底对齐，任务页 .todo-where 与 .todo-target 对比度一致', () => {
  const css = read('web/shell.css'), js = read('web/shell.js');
  const cssReserve = /100%\s*-\s*var\(--l\)\s*-\s*(\d+)px/.exec(css)?.[1];
  const jsReserve = /innerWidth\s*-\s*leftW\s*-\s*(\d+)/.exec(js)?.[1];
  assert.equal(cssReserve, '262');
  assert.equal(jsReserve, cssReserve, '#split2 拖拽上限应与 CSS 右栏保底像素一致');
  const devCss = read('tabs/dev/dev.css');
  const whereRule = /\.todo-where\s*\{[^}]+\}/.exec(devCss)?.[0] || '';
  assert.match(whereRule, /color:\s*color-mix\(in oklab,\s*var\(--honey\)\s*65%,\s*var\(--ink\)\)/, '.todo-where 应使用高对比度混色');
});

test('手机顶栏三主 Tab 显式不折行，暗色红字统一走高对比度 var(--bad)', () => {
  const shellCss = read('web/shell.css');
  const mtopBtn = /\.mtop-tabs button\s*\{[^}]+\}/.exec(shellCss)?.[0] || '';
  assert.match(mtopBtn, /white-space:\s*nowrap/, '.mtop-tabs button 应显式声明 white-space: nowrap');

  const settingsCss = read('tabs/settings/settings.css');
  assert.doesNotMatch(settingsCss, /#d4493f/i, 'settings.css 备份告警色应使用 var(--bad)');
  assert.match(settingsCss, /\.bk-err\s*\{[^}]*color:\s*var\(--bad\)/);

  const devCss = read('tabs/dev/dev.css');
  assert.doesNotMatch(devCss, /\.xchk\.bad[^}]*#d0553f|\.schedmenu button\.bad[^}]*#d9480f/i, 'dev.css 告警红字应使用 var(--bad)');

  const ctxCss = read('tabs/context/context.css');
  assert.doesNotMatch(ctxCss, /#d9534f|#d94c4c/i, 'context.css 告警红字应使用 var(--bad)');
});
