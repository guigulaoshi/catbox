#!/usr/bin/env node
// CatBox 通用英文模式（lang=en）无头巡检门禁：
// 用法：node platform/bin/audit-i18n.mjs [--widths 1280,560,390] [--allow-zh] <url1> [url2 ...]
// 检查三项：1) 除 translate="no" 用户内容外是否有残留中文；2) 按钮/页签/徽章是否异常折行；3) 元素裁切与页面横向溢出。
// 浏览器和界面测试用同一套：tools/ 里的 Playwright 加这个系统的 chrome-headless-shell（Mac、Windows、Linux 都认）
import '../lib/help.mjs';
import { openBrowser } from '../test/_browser.mjs';

const args = process.argv.slice(2);
let widths = [560, 390];
let checkZh = true;
const urls = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--widths' && args[i + 1]) {
    widths = args[++i].split(',').map(Number).filter(n => n > 0);
  } else if (args[i] === '--allow-zh') {
    checkZh = false;
  } else if (!args[i].startsWith('-')) {
    urls.push(args[i]);
  }
}
if (!urls.length) {
  console.error('用法：node platform/bin/audit-i18n.mjs [--widths 560,390] [--allow-zh] <url1> [url2 ...]');
  process.exit(2);
}

const withLangEn = raw => {
  const u = new URL(raw);
  if (!u.searchParams.has('lang')) u.searchParams.set('lang', 'en');
  return u.href;
};

const browser = await openBrowser();
if (!browser) { console.error('缺少 Playwright：node platform/bin/tools.mjs install playwright'); process.exit(2); }
let totalIssues = 0;

try {
  for (const rawUrl of urls) {
    const targetUrl = withLangEn(rawUrl);
    for (const w of widths) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 840 } });
      const page = await ctx.newPage();
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 10000 });
      await page.waitForTimeout(500);
      const issues = await page.evaluate(doZh => {
        const out = [];
        if (document.documentElement.scrollWidth > window.innerWidth + 2) {
          out.push({ kind: 'page-overflow', sw: document.documentElement.scrollWidth, iw: window.innerWidth });
        }
        const ctrlSel = 'button, [role="tab"], [role="menuitem"], .badge, .tag, .pill, .chip, .mchip, .mp-head, .mp-opt, .mp-img-label, .setnav button, .tabs button, .subtabs button, .seg button, .btn';
        for (const el of document.querySelectorAll(ctrlSel)) {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) continue;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
          const txt = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
          if (!txt) continue;
          if (el.closest('.ttext, .desc, .card-desc, .msg, .aibody, .bubble')) continue;
          let maxLines = 1, right = 0;   // right：字最右到哪（没字的角标小圆点探出去不算溢出）
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let tn;
          while ((tn = walker.nextNode())) {
            if (!tn.nodeValue.trim()) continue;
            if (tn.parentElement?.closest('.ttext, .desc, .card-desc, .msg, .aibody, .bubble')) continue;
            const range = document.createRange();
            range.selectNodeContents(tn);
            const ys = [];
            for (const rr of range.getClientRects()) if (rr.width > 1 && rr.height > 1) right = Math.max(right, rr.right);
            for (const rr of range.getClientRects()) if (rr.width > 1 && rr.height > 1 && !ys.some(y => Math.abs(y - rr.top) < 4)) ys.push(rr.top);
            if (ys.length > maxLines) maxLines = ys.length;
          }
          if (maxLines > 1) out.push({ kind: 'wrapped', lines: maxLines, cls: el.className, id: el.id, w: Math.round(r.width), text: txt.slice(0, 60) });
          if (el.scrollWidth > el.clientWidth + 3 && right > r.right - parseFloat(cs.paddingRight) + 1 && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') {
            out.push({ kind: 'clipped', cls: el.className, id: el.id, sw: el.scrollWidth, cw: el.clientWidth, text: txt.slice(0, 60) });
          }
        }
        if (doZh) {
          const HAN = /[\u3400-\u9FFF]/;
          const seen = new Set();
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          let tn;
          while ((tn = walker.nextNode())) {
            const val = tn.nodeValue.trim();
            if (!val || !HAN.test(val)) continue;
            // 语言切换按钮本身（「中文」）与标了 translate="no" 的用户数据除外
            if (val === '中文') continue;
            const parent = tn.parentElement;
            if (!parent || parent.closest('[translate="no"], script, style, noscript')) continue;
            const cs = getComputedStyle(parent);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
            const r = parent.getBoundingClientRect();
            if (r.width < 2 || r.height < 2) continue;
            const key = val.slice(0, 40);
            if (!seen.has(key)) {
              seen.add(key);
              out.push({ kind: 'untranslated-zh', tag: parent.tagName, cls: parent.className, text: key });
            }
          }
        }
        return out;
      }, checkZh);
      totalIssues += issues.length;
      console.log(`${issues.length ? 'FAIL' : 'PASS'} [${w}w] ${targetUrl}`);
      for (const it of issues) console.log('  ', JSON.stringify(it));
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

if (totalIssues > 0) {
  console.error(`\n发现 ${totalIssues} 处英文界面问题`);
  process.exit(1);
}
console.log('\n全部英文界面巡检通过（0 问题）');
