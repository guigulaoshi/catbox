// 界面写法守护：外壳、对话页、写稿页按同一条线分手机和电脑；按钮的中文字两个以上；标了不翻的地方里，按钮的提示自己翻；连不上的页面按界面语言出字
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { themeCss } from '../core/theme.mjs';
import { openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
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

test('连不上电脑的页面：中文界面出中文，别的语言一律英文', () => {
  const line = /const langParam = [\s\S]*?const en = [^\n]*\n/.exec(read('app/remote-fail.html'))[0];
  const en = (param, nav) => vm.runInNewContext(`${line}; en`, { p: new URLSearchParams(param ? { lang: param } : {}), navigator: { language: nav } });
  assert.deepEqual([en('zh', 'en-US'), en('en', 'zh-CN'), en('', 'zh-TW'), en('', 'fr'), en('', '')], [false, true, false, true, true]);
  assert.match(read('app/main.mjs'), /lang: lang\.cur \}\)/, '打开时带上外壳的语言');
});

test('右栏页签图标：「稿子」页签与录像/录音一样使用麦克风图标', () => {
  const fn = /function tabIconSvg[\s\S]*?\n\}/.exec(read('web/shell.js'))?.[0];
  assert.ok(fn, '找到 tabIconSvg');
  const icon = name => vm.runInNewContext(`${fn}; tabIconSvg(name, '')`, { name });
  assert.equal(icon('稿子'), icon('录音'));
  assert.equal(icon('稿子'), icon('录像'));
  assert.match(icon('稿子'), /rect x="9" y="2" width="6" height="12"/);
});


// 只装样式表和几个元素，量浏览器算出来的样子
async function styled(files, html, more, look) {
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  try {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>${files.map(read).join('\n')}\n${more}</style>${html}`);
    return await look(page);
  } finally { await page.close(); }
}

test('手机顶栏三主 Tab 不折行', { skip }, async () => {
  const got = await styled(['web/shell.css'], '<nav class="mtop-tabs"><button>页面</button></nav>', '', page => page.$eval('button', b => getComputedStyle(b).whiteSpace));
  assert.equal(got, 'nowrap');
});

test('告警的红字跟皮肤的 --bad 走，不写死颜色', { skip }, async () => {
  const bad = 'rgb(1, 2, 3)';
  for (const [file, html] of [
    ['tabs/settings/settings.css', '<p class="bk-err">x</p>'],
    ['tabs/dev/dev.css', '<div class="xchk bad">x</div><div class="schedmenu"><button class="bad">x</button></div>'],
    ['tabs/context/context.css', '<span class="cb no">x</span><span class="tag bad">x</span><p class="gh-err">x</p>'],
  ]) {
    const got = await styled([file], html, `:root { --bad: ${bad} !important; }`, page => page.$$eval('.bk-err, .xchk.bad, button.bad, .cb.no, .tag.bad, .gh-err', l => l.map(e => getComputedStyle(e).color)));
    assert.ok(got.length && got.every(c => c === bad), `${file}：${got}`);
  }
});

test('任务页的 .todo-where 在深浅两套皮肤的底色上都看得清', { skip }, async () => {
  for (const mode of ['light', 'dark']) {
    const ratio = await styled(['tabs/dev/dev.css'], '<span class="todo-where">x</span>', themeCss({ mode }), page => page.evaluate(() => {
      // 算出来的颜色可能是 oklab(...)：画到画布上读回 rgb
      const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const light = color => {
        g.fillStyle = color; g.fillRect(0, 0, 1, 1);
        const [r, gg, b] = [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      };
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--paper)';
      const [a, b] = [light(getComputedStyle(document.querySelector('.todo-where')).color), light(getComputedStyle(probe).color)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    }));
    assert.ok(ratio >= 3, `${mode}：对比度只有 ${ratio.toFixed(2)}`);
  }
});
