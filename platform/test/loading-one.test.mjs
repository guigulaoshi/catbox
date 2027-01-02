// 等数据的转圈全平台只有一份（platform/web/loading.css）：模板用同步的拷贝，圈的大小、样子、转速、落点别处不另写；当底图的 loading.svg 一律 center 30% / 26px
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
// 转一整圈、但不是在等东西的：礼物小人翻跟头、礼物打转、运行示意图上的光环、仿微信朋友圈下拉的彩轮
const DECOR = new Set(['templates/media/media/web/gift.css p-flip', 'templates/media/media/web/gift.css g-spin', 'platform/web/crew.css crewspin', 'templates/wechat/web/styles.css wxWheelSpin']);

// 改了圈的大小或落点：样式里动 .cb-loading 自己（或写在同一个元素上的类名、编号）的几何，或给它写行内样式
const FINE = /^(?:--cb-(?:ring|track|run)|z-index|opacity|visibility|pointer-events|cursor|background(?:-color)?)$|^display:(?:none|flex|inline-flex)$/i;
const GEOMETRY = { test: body => body.split(';').map(d => d.trim()).filter(Boolean).some(d => { const k = d.indexOf(':'), name = d.slice(0, k).trim(), value = d.slice(k + 1).replace(/!important/, '').trim(); return !FINE.test(name) && !FINE.test(`${name}:${value}`); }) };
const SHARED = new Set(['cb-loading', 'cb-page', 'cb-pane', 'cb-cover', 'inline']);
function mates(text) {
  const out = new Set();
  for (const m of text.matchAll(/['"`]([\w -]*\bcb-loading\b[\w -]*)['"`]/g)) for (const c of m[1].split(/\s+/)) if (c && !SHARED.has(c)) out.add(`.${c}`);
  for (const m of text.matchAll(/<[^<>]*\bcb-loading\b[^<>]*>/g)) { const id = m[0].match(/\bid="([\w-]+)"/)?.[1]; if (id) out.add(`#${id}`); }
  return out;
}
function moved(f, text, own = new Set()) {
  const bad = [];
  for (const m of text.matchAll(/<[^<>]*\bcb-loading\b[^<>]*>/g)) if (/\sstyle=/.test(m[0])) bad.push(`${f}：给转圈写了行内样式 ${m[0].slice(0, 100)}`);
  // 脚本里拼的样式：只认直接写着转圈类名的
  if (!/\.(css|html)$/.test(f)) {
    for (const m of text.matchAll(/([^{}'"`\n]*\.cb-(?:loading|page|pane|cover)\b[^{}'"`\n]*)\{([^{}\n]*)\}/g)) if (GEOMETRY.test(m[2]) && m[1].split(',').some(s => /\.cb-(?:loading|page|pane|cover)\b/.test(s.trim().split(/[\s>+~]+(?![^(]*\))/).at(-1).replace(/:(?:has|not)\([^)]*\)/g, '')))) bad.push(`${f}：改了转圈的大小或位置 ${m[0].trim().slice(0, 100)}`);
    return bad;
  }
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (!GEOMETRY.test(m[2])) continue;
    const last = m[1].split(',').map(s => s.trim().split(/[\s>+~]+(?![^(]*\))/).at(-1)).filter(s => !/:has\(|:not\([^)]*cb-loading/.test(s));
    const hit = last.find(s => /\.cb-(?:loading|page|pane|cover)\b/.test(s) || [...own].some(k => new RegExp(`${k.replace('.', '\\.')}(?![\\w-])`).test(s)));
    if (hit) bad.push(`${f}：改了转圈的大小或位置 ${m[0].trim().slice(0, 100)}`);
  }
  return bad;
}

// 一份样式里另画的转圈
function ownSpinners(f, text) {
  const bad = [];
  for (const m of text.matchAll(/([^{}\n]*\.cb-loading[^{},]*::?before[^{}]*)\{([^{}]*)\}/g)) if (/width|height|border|animation|background/.test(m[2])) bad.push(`${f}：另写了转圈的样子 ${m[0].slice(0, 80)}`);
  // 自己写会转整圈的动画
  for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) if (/rotate(?:z\(|\(|:)\s*-?(?:(?:360|720)deg|[12]turn|400grad)/i.test(m[2]) && !DECOR.has(`${f} ${m[1]}`)) bad.push(`${f}：另写了转圈的动画 ${m[1]}`);
  if (/<animateTransform[^>]*rotate/.test(text)) bad.push(`${f}：另画了会转的 svg`);
  // 图标自己转的，转速也用同一个
  for (const m of text.matchAll(/animation:\s*cb-spin\s*([^;}]*)/g)) if (m[1].trim() !== '.9s linear infinite') bad.push(`${f}：转速不是 .9s ${m[0]}`);
  // 缺一段边的圆圈
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) if (/border-radius:\s*50%/.test(m[1]) && /border-(?:top|right|bottom|left)-color/.test(m[1])) bad.push(`${f}：另画了一个圈 ${m[0].slice(0, 80)}`);
  for (const m of text.matchAll(/loading\.svg\)?[^;}\n]*?\/ ?(\d+)px/g)) if (m[1] !== '26') bad.push(`${f}：loading.svg 用了 ${m[1]}px`);
  // 框底下垫的（iframe、整页的底）都落在同一点；图片占位的在图正中
  for (const m of text.matchAll(/([^{}\n]*)\{[^{}]*loading\.svg\)?([^;}\n]*?)\/ ?26px/g)) if (m[2].trim() !== (/\bimg\b/.test(m[1]) ? 'center' : 'center 30%')) bad.push(`${f}：loading.svg 的位置不对 ${m[0].slice(-60)}`);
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

test('圈的大小和落点只在 loading.css 里定：别处只挑类名，不改宽高、边距、位置，不写行内样式', { skip }, () => {
  const { copies } = manifest().pages.find(p => p.source === 'platform/web/loading.css'), shared = new Set(['platform/web/loading.css', ...copies, OWN]);
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', 'platform', 'templates'], { encoding: 'utf8' }).split('\0').filter(f => /\.(css|html|js|mjs|tsx)$/.test(f) && !/\/(test|dist|vendor|node_modules)\//.test(f) && !/\btest\.mjs$/.test(f) && !shared.has(f) && existsSync(path.join(root, f)));
  // 类名、编号只在写它的那一处目录里算数：别的页面可能有同名的
  const byDir = new Map();
  for (const f of files) { const d = path.dirname(f); byDir.set(d, new Set([...(byDir.get(d) || []), ...mates(read(f))])); }
  assert.deepEqual(files.flatMap(f => moved(f, read(f), byDir.get(path.dirname(f)))), []);
});

test('改大小、改位置都认得出：直接改、借同一个元素上的类名和编号改、行内样式', () => {
  const own = mates('<div id="boot-wait" class="cb-loading big"></div>');
  assert.deepEqual([...own].sort(), ['#boot-wait', '.big']);
  for (const css of ['.box > .cb-loading { min-height: 40px; }', '.x.busy .cb-loading { position: absolute; inset: 0; }', '#boot-wait { position: fixed; }', '.pane .big { margin: 0 4px; }', '.cb-loading.cb-page { top: 10px; }', '.x .cb-loading { block-size: 40px; }', '.x .cb-loading { display: grid; }', '.x .cb-loading { rotate: 5deg; }', '.x .cb-pane { --cb-top: 9px; }', '.x .cb-loading { border: 4px solid; }']) assert.equal(moved('x.css', css, own).length, 1, css);
  assert.equal(moved('x.js', 'box.innerHTML = \'<div class="cb-loading" style="min-height:0"></div>\'').length, 1);
  assert.equal(moved('x.mjs', 'const css = `.a{color:red}.a .cb-loading{min-height:0}.b{top:0}`;').length, 1);
  assert.deepEqual(moved('x.js', 'const css = `.a .cb-loading{z-index:9}.b:has(> .cb-loading){position:relative}`; if (x.querySelector(".cb-loading")) { left: 1; }'), []);
  assert.deepEqual(moved('x.css', '.cover .cb-loading { display: none; } .map .cb-cover { z-index: 500; } .box { --cb-ring: red; } .pills:has(> .cb-loading) { min-height: 38px; } .p > :not(.cb-loading) { margin: 0; } .bigger { margin: 0; }', own), []);
});

test('整页、一栏在等的圈和外壳垫在框底下的那个是同一点；盖着的在正中；一块的占 96px 高', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const page = await browser.newPage({ viewport: { width: 500, height: 700 } });
  try {
    // 底图换成同样大小的静态圈，画在一层里量它的上沿；盒子高矮不同都要对得上
    for (const h of [700, 420]) {
      await page.setViewportSize({ width: 500, height: h });
      await page.setContent(`<style>${read('platform/web/loading.css')} body { margin: 0; } .cb-loading::before { animation: none !important; }</style><header style="height:80px"></header><div style="padding:30px"><div id="page" class="cb-loading cb-page"></div></div><div style="position:absolute;left:0;top:0;width:200px;height:${h}px"><div id="pane" class="cb-loading cb-pane"></div></div><div style="position:absolute;left:200px;top:100px;width:200px;height:200px"><div id="cover" class="cb-loading cb-cover"></div></div><div id="block" class="cb-loading"></div>`);
      const at = await page.evaluate(() => Object.fromEntries(['page', 'pane', 'cover', 'block'].map(id => { const e = document.getElementById(id), s = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(); return [id, { top: r.top + parseFloat(s.top), left: r.left + parseFloat(s.left), width: s.width, h: r.height, w: r.width }]; })));
      const veil = 0.3 * (h - 26) + 2;   // 画出来的圈在 26px 图里上下各留 2px
      assert.ok(Math.abs(at.page.top - veil) < 0.5 && Math.abs(at.pane.top - veil) < 0.5, JSON.stringify([veil, at]));
      assert.equal(at.page.left, 239); assert.equal(at.pane.left, 89); assert.equal(at.block.h, 96); assert.deepEqual([at.cover.w, at.cover.h], [200, 200]);
      for (const k of Object.keys(at)) assert.equal(at[k].width, '22px', k);
    }
  } finally { await page.close(); }
});

test('圈本身画在哪、多大：盖着的、一块的在正中，行内的 13px', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const page = await browser.newPage({ viewport: { width: 500, height: 700 } });
  try {
    // 伪元素量不到位置：同一份样式里换成真元素来画
    const css = read('platform/web/loading.css').replaceAll('.cb-loading::before', '.cb-loading > i').replaceAll('.inline::before', '.inline > i').replaceAll('animation: cb-spin', 'x: cb-spin');
    await page.setContent(`<style>${css} body { margin: 0; }</style><div style="position:relative;width:300px;height:200px"><div id="cover" class="cb-loading cb-cover"><i></i></div></div><div id="block" class="cb-loading"><i></i></div><p>字<span id="line" class="cb-loading inline"><i></i></span></p>`);
    const at = await page.evaluate(() => Object.fromEntries(['cover', 'block', 'line'].map(id => { const e = document.getElementById(id), r = e.getBoundingClientRect(), i = e.firstChild.getBoundingClientRect(); return [id, [i.left + i.width / 2 - r.left - r.width / 2, i.top + i.height / 2 - r.top - r.height / 2, i.width, i.height]]; })));
    for (const [id, size] of [['cover', 22], ['block', 22], ['line', 13]]) { assert.ok(Math.abs(at[id][0]) < 1 && Math.abs(at[id][1]) < 1, `${id} 不在正中 ${at[id]}`); assert.deepEqual(at[id].slice(2), [size, size], id); }
  } finally { await page.close(); }
});

test('另画的转圈都认得出：换个动画名字、换成缺一段边的圆、换个转速', () => {
  for (const css of ['@keyframes mine { to { transform: rotate(360deg); } }', '@keyframes mine { from { transform: rotate(0deg); } to { transform: rotate(1turn); } }', '@keyframes mine { to { rotate: 360deg; } }', '@keyframes mine { to { transform: rotateZ( 720deg ); } }', '.a { border: 2px solid red; border-right-color: transparent; border-radius: 50%; }', '.a svg { animation: cb-spin .5s linear infinite; }', '.cb-loading::before { width: 40px; }']) assert.equal(ownSpinners('x.css', css).length, 1, css);
  assert.deepEqual(ownSpinners('x.css', '.a svg { animation: cb-spin .9s linear infinite; } .b { border-radius: 50%; border: 1px solid red; } @keyframes tilt { to { transform: rotate(45deg); } }'), []);
});

test('按钮在等就在字后面转圈：带图标又带字的也转，只有图标的、自己图标在转的不加；主要按钮跟着字色', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const page = await browser.newPage();
  try {
    const btn = (more, inner) => `<button aria-busy="true" ${more}>${inner}</button>`, svg = '<svg width="10" height="10"></svg>';
    await page.setContent(`<style>${read('platform/web/loading.css')}</style>` + btn('', '保存') + btn('', `${svg}<span>录音</span>`) + btn('', svg) + btn('data-spins', `${svg}<span>更新</span>`) + btn('', '') + btn('class="main" style="color:rgb(1, 2, 3);background:#f5b92e"', '恢复'));
    const got = await page.$$eval('button', all => all.map(b => {
      const s = getComputedStyle(b, '::after');
      if (s.content === 'none') return '';
      const ring = s.backgroundImage.match(/conic-gradient\((rgb\([^)]+\))/)?.[1] || '';
      return `${s.width} ${ring}`;
    }));
    assert.deepEqual(got, ['13px rgb(245, 185, 46)', '13px rgb(245, 185, 46)', '', '', '', '13px rgb(1, 2, 3)']);
  } finally { await page.close(); }
});

test('平台页面的按钮点了要等的，不能只变灰：同时转圈（aria-busy、waiting）或换成「正在…」', { skip }, () => {
  // 不是在等网络的：下拉框选完就锁；「重新数」由 scanning 转圈；存到哪的几个选项由旁边的「保存」转圈
  const FINE = [/^sel\.disabled/, /scanning\(b, true\)/, /^const lockAll/];
  const bad = [], files = execFileSync('git', ['-C', root, 'ls-files', '-z', 'platform/tabs'], { encoding: 'utf8' }).split('\0').filter(f => /\.js$/.test(f));
  assert.ok(files.length > 15);
  for (const f of files) {
    const lines = read(f).split('\n');
    lines.forEach((l, i) => { if (/\.disabled = true/.test(l) && !FINE.some(re => re.test(l.trim())) && !/aria-busy|waiting\(|正在|中…|textContent/.test(lines.slice(Math.max(0, i - 3), i + 4).join('\n'))) bad.push(`${f}:${i + 1} ${l.trim().slice(0, 100)}`); });
  }
  assert.deepEqual(bad, []);
});
