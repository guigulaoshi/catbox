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

test('表格左右两个按钮的提示跟界面语言走（表格常在不翻的正文里）', () => {
  assert.match(read('web/tables.js'), /setAttribute\('aria-label', window\.catboxT \? window\.catboxT\(name\) : name\)/);
});

test('连不上电脑的页面：中文界面出中文，别的语言一律英文', () => {
  const line = /const langParam = [\s\S]*?const en = [^\n]*\n/.exec(read('app/remote-fail.html'))[0];
  const en = (param, nav) => vm.runInNewContext(`${line}; en`, { p: new URLSearchParams(param ? { lang: param } : {}), navigator: { language: nav } });
  assert.deepEqual([en('zh', 'en-US'), en('en', 'zh-CN'), en('', 'zh-TW'), en('', 'fr'), en('', '')], [false, true, false, true, true]);
  assert.match(read('app/main.mjs'), /lang: lang\.cur \}\)/, '打开时带上外壳的语言');
});
