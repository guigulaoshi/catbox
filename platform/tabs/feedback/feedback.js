// 反馈问题：本机服务拼好草稿（已抹掉个人信息），用户看过、改过，点按钮到系统浏览器里打开预填好的 GitHub issue，在那里自己提交。
import { fitIssue, issueUrl } from './issue-url.js';

const $ = id => document.getElementById(id);
const lang = window.catboxLang === 'en' ? 'en' : 'zh';
// 安卓壳里框内开新窗口的链接交不到系统浏览器：让最外层去开，壳拦下外站地址交给系统
let android = false;
try { android = !!(window.CatboxAndroid || window.top.CatboxAndroid); } catch { /* 跨域读不到 */ }
if (android) $('go').target = '_top';

function given() {
  try { return JSON.parse(decodeURIComponent(location.hash.slice(1))) || {}; } catch { return {}; }
}

function sync() {
  const title = $('title').value.trim(), fit = fitIssue(title, $('body').value, { lang });
  $('cut').hidden = !fit.truncated;
  const go = $('go');
  if (title) { go.href = issueUrl(fit.title, fit.body); go.removeAttribute('aria-disabled'); }
  else { go.removeAttribute('href'); go.setAttribute('aria-disabled', 'true'); }
}

async function load() {
  $('wait').hidden = false; $('failed').hidden = true; $('form').hidden = true;
  const r = await fetch('/api/feedback/draft', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ ...given(), lang }) })
    .then(x => (x.ok ? x.json() : null)).catch(() => null);
  $('wait').hidden = true;
  if (typeof r?.body !== 'string') { $('failed').hidden = false; return; }
  $('title').value = r.title;
  $('body').value = r.body;
  $('form').hidden = false;
  sync();
  if (!r.title) $('title').focus();
}
$('form').onsubmit = e => e.preventDefault();
$('title').oninput = $('body').oninput = sync;
$('retry').onclick = () => void load();
void load();
