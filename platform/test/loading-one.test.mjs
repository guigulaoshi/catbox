// 等数据的转圈全平台只有一份（platform/web/loading.css）：模板用同步的拷贝，圈的大小、样子、转速别处不另写；当底图的 loading.svg 一律 26px
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { manifest } from '../bin/portable-sync.mjs';
import { openBrowser } from './_browser.mjs';

const browser = await openBrowser(); after(() => browser?.close());

const root = path.resolve(import.meta.dirname, '..', '..'), skip = !existsSync(path.join(root, '.git')) && '不是 Git 仓库';
const read = f => readFileSync(path.join(root, f), 'utf8');
// 拿不到 /loading.css 的页面（没配对）把那个圈原样抄着
const OWN = 'platform/web/pair.html';
// 转一整圈、但不是在等东西的：礼物小人翻跟头、运行示意图上的光环、仿微信朋友圈下拉的彩轮
const DECOR = new Set(['templates/media/media/web/gift.css p-flip', 'platform/web/crew.css crewspin', 'templates/wechat/web/styles.css wxWheelSpin']);

// 一份样式里另画的转圈
function ownSpinners(f, text) {
  const bad = [];
  for (const m of text.matchAll(/([^{}\n]*\.cb-loading[^{},]*::?before[^{}]*)\{([^{}]*)\}/g)) if (/width|height|border|animation|background/.test(m[2])) bad.push(`${f}：另写了转圈的样子 ${m[0].slice(0, 80)}`);
  // 自己写会转整圈的动画
  for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) if (/rotate\((?:-?360deg|-?1turn)\)/.test(m[2]) && !DECOR.has(`${f} ${m[1]}`)) bad.push(`${f}：另写了转圈的动画 ${m[1]}`);
  if (/<animateTransform[^>]*rotate/.test(text)) bad.push(`${f}：另画了会转的 svg`);
  // 图标自己转的，转速也用同一个
  for (const m of text.matchAll(/animation:\s*cb-spin\s*([^;}]*)/g)) if (m[1].trim() !== '.9s linear infinite') bad.push(`${f}：转速不是 .9s ${m[0]}`);
  // 缺一段边的圆圈
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) if (/border-radius:\s*50%/.test(m[1]) && /border-(?:top|right|bottom|left)-color/.test(m[1])) bad.push(`${f}：另画了一个圈 ${m[0].slice(0, 80)}`);
  for (const m of text.matchAll(/loading\.svg\)?[^;}\n]*?\/ ?(\d+)px/g)) if (m[1] !== '26') bad.push(`${f}：loading.svg 用了 ${m[1]}px`);
  for (const m of text.matchAll(/width: ?(\d+)px; ?height: ?\d+px;[^{}]*url\([^)]*loading\.svg\)/g)) if (m[1] !== '26') bad.push(`${f}：loading.svg 用了 ${m[1]}px`);
  return bad;
}

test('转圈只有共用的那一份：别处不另画圈、不另写会转的动画，底图都是同一张、同一个大小', { skip }, () => {
  const { copies } = manifest().pages.find(p => p.source === 'platform/web/loading.css'), shared = new Set(['platform/web/loading.css', ...copies]);
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', 'platform', 'templates'], { encoding: 'utf8' }).split('\0').filter(f => /\.(css|html|js|mjs|tsx)$/.test(f) && !/\/(test|dist|vendor|node_modules)\//.test(f) && !/\btest\.mjs$/.test(f) && existsSync(path.join(root, f)));
  assert.ok(files.length > 200);
  assert.deepEqual(files.filter(f => !shared.has(f) && f !== OWN).flatMap(f => ownSpinners(f, read(f))), []);
  const ring = read('platform/web/loading.css').match(/\.cb-loading::before \{ content[^\n]*\n@keyframes cb-spin[^\n]*\n/)[0];
  assert.ok(read(OWN).includes(ring), `${OWN} 里抄的圈要跟 loading.css 一字不差`);
  const svg = read('platform/web/loading.svg');
  for (const f of execFileSync('git', ['-C', root, 'ls-files', 'templates'], { encoding: 'utf8' }).split('\n').filter(f => /\/loading\.svg$/.test(f) && existsSync(path.join(root, f)))) assert.equal(read(f), svg, f);
});

test('另画的转圈都认得出：换个动画名字、换成缺一段边的圆、换个转速', () => {
  for (const css of ['@keyframes mine { to { transform: rotate(360deg); } }', '@keyframes mine { from { transform: rotate(0deg); } to { transform: rotate(1turn); } }', '.a { border: 2px solid red; border-right-color: transparent; border-radius: 50%; }', '.a svg { animation: cb-spin .5s linear infinite; }', '.cb-loading::before { width: 40px; }']) assert.equal(ownSpinners('x.css', css).length, 1, css);
  assert.deepEqual(ownSpinners('x.css', '.a svg { animation: cb-spin .9s linear infinite; } .b { border-radius: 50%; border: 1px solid red; } @keyframes tilt { to { transform: rotate(45deg); } }'), []);
});

test('按钮在等就在字后面转圈：带图标又带字的也转，只有图标的、自己图标在转的不加；主要按钮跟着字色', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const page = await browser.newPage();
  try {
    const btn = (more, inner) => `<button aria-busy="true" ${more}>${inner}</button>`, svg = '<svg width="10" height="10"></svg>';
    await page.setContent(`<style>${read('platform/web/loading.css')}</style>` + btn('', '保存') + btn('', `${svg}<span>录音</span>`) + btn('', svg) + btn('data-spins', `${svg}<span>更新</span>`) + btn('', '') + btn('class="main" style="color:rgb(1, 2, 3);background:#f5b92e"', '恢复'));
    const got = await page.$$eval('button', all => all.map(b => { const s = getComputedStyle(b, '::after'); return s.content === 'none' ? '' : `${s.width} ${s.borderTopColor}`; }));
    assert.deepEqual(got, ['13px rgb(245, 185, 46)', '13px rgb(245, 185, 46)', '', '', '', '13px rgb(1, 2, 3)']);
  } finally { await page.close(); }
});
