// 刷新后留在原处：有子页的页面都要记住选着哪个（共用的 web/keep.js，或自己存 localStorage、写进地址），新加的没接就拦下
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 自己记的：文件 → [怎么记的, 怎么读回来的]（源码里两样都要有）
const OWN = {
  'platform/tabs/dev/dev.js': [/localStorage\.setItem\(tabKey/, /localStorage\.getItem\(tabKey/], 'platform/tabs/settings/settings.js': [/localStorage\.setItem\('catbox-settings-tab'/, /localStorage\.getItem\('catbox-settings-tab'/],
  'templates/media/media/web/accounts.js': [/localStorage\.setItem\(TAB_KEY/, /localStorage\.getItem\(TAB_KEY/], 'templates/media/media/web/edit.js': [/localStorage\.setItem\(TKEY/, /localStorage\.getItem\(TKEY/], 'templates/media/media/web/m-edit.js': [/store\.set\('cupcat-m-tab'/, /store\.get\('cupcat-m-tab'/],
  'templates/media/media/web/topbar.js': [/localStorage\.setItem\('cupcat-accounts-tab'/],   // 顶栏只替账号页记，读在 accounts.js
  'templates/life/health/scripts/page.html': [/localStorage\.setItem\('health\.tab'/, /localStorage\.getItem\('health\.tab'/], 'templates/trip-planner/app/src/App.tsx': [/showTabInUrl\(/, /location\.hash/],
};
// 不是子页：外壳自己的栏、配对页、对话里的小标签、写稿页的几篇（没写完的另有补救）、弹窗里换上一张下一张的，抓数据的脚本认的是别的网站
const NOT_PAGES = /^platform\/web\/|^platform\/lib\/|^platform\/tabs\/write\/|\/platform\/agent\/|\/extension\/|\/app\/scripts\/|\/vendor\/|\/dist\/|\/test\/|Modal\.tsx$|\.test\.|\/lang(?:-en)?\.js$/;
const TABS = /role=["']tab["']|'role', 'tab'|(?<!\[)\bdata-tab=|dataset\.tab\b/;

test('有子页的页面刷新后都留在原来那个子页', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'platform/tabs', 'templates'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0')
    .filter(f => /\.(?:html|js|tsx|jsx)$/.test(f) && !NOT_PAGES.test(f) && existsSync(path.join(root, f)));
  const bad = [];
  for (const f of files) {
    const text = readFileSync(path.join(root, f), 'utf8');
    if (!TABS.test(text)) continue;
    if (OWN[f]) { if (!OWN[f].every(x => x.test(text))) bad.push(`${f}（不再自己记或不读回来了）`); continue; }
    if (f.endsWith('.html') && !/<script>(?!\s*<)[\s\S]*dataset\.tab/.test(text)) {   // 只有标签、逻辑在旁边的 js 里：看那份
      const js = [...text.matchAll(/<script[^>]* src="([^"]+)"/g)].map(m => path.join(path.dirname(f), path.basename(m[1].split('?')[0])).split(path.sep).join('/'));
      if (/keep\.js/.test(text) || js.some(x => OWN[x])) continue;
    }
    // 记和读都要有：只记不读，刷新后照样回到头一个
    if (!/catboxKeep/.test(text) || !/[kK]eep\??\.set\(/.test(text) || !/[kK]eep\??\.get\(/.test(text)) bad.push(f);
  }
  assert.deepEqual(bad, [], '接上 catboxKeep（platform/web/keep.js，规范见 platform/docs/pages.md「刷新后留在原处」）');
});

test('记在哪：同一个页面看不同的对话、目录、项目、工程文件，各记各的；经 /svc/ 转发的跟直连的算同一页', () => {
  const box = new Map(), sessionStorage = { getItem: k => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) }, src = readFileSync(path.join(root, 'platform/web/keep.js'), 'utf8');
  const open = (pathname, search) => { const window = {}; new Function('window', 'location', 'sessionStorage', src)(window, { pathname, search }, sessionStorage); return window.catboxKeep; };
  for (const k of ['id', 'dir', 'project', 'file', 'view']) {
    open('/page/', `?${k}=a`).set('tab', k);
    assert.deepEqual([open('/page/', `?${k}=a&_cb=1`).get('tab'), open('/page/', `?${k}=b`).get('tab')], [k, null], k);
  }
  assert.equal(open('/svc/4319/page/', '?id=a').get('tab'), 'id');
});
