// 设置：整个平台浅色还是深色、界面中文还是英文。存在个人数据目录 theme.json（{ mode: 'light' | 'dark', lang: 'zh' | 'en', issueCard?: false }，没存过皮肤就跟系统）。
// issueCard：要不要出「提交问题」的卡片，没写就是要；关掉以后对话页不显示（样式里藏起来，以前的回复也一样），开场说明不再叫 Agent 附。
// 语言：装的时候 Agent 照用户说话的语言跑 setup.mjs --lang 写进来；没写过的全新安装，第一次有浏览器来取 /i18n.js 时按它的
// Accept-Language 定（中文系用中文，其余用英文）并记下来，之后自媒体这类服务读 /api/theme 也一致；已有 theme.json 却没写语言的（老安装）照旧是中文。
// GET /theme.css 按它出一份样式：外壳、对话页、平台自带的页面在自己的样式后面引。
// Mac 应用里外壳还会把整个窗口切到同一种（nativeTheme），嵌在里面的项目界面看到的 prefers-color-scheme 也跟着变；网页里打开时项目界面跟系统。
// 「平台」项目右栏的「设置」页（tabs/settings/）读写 GET/POST /api/theme（POST 只改带来的那几项）。
// GET /i18n.js：web/i18n.js 前面写上当前语言，平台的页面在 <head> 里第一个引它。
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { THEME } from './personal.mjs';
import { readJson, readJsonStrict, writeJson } from '../lib/agent/jsonfile.mjs';
import { etagOf, sameTag } from '../lib/slim.mjs';

const SETS = {
  light: { paper: '#ffffff', ink: '#14151a', mute: '#7b7f8c', line: '#e7e8ec', wash: '#f1f2f5', side: '#f7f7f9', code: '#f6f6f8', 'honey-deep': '#fde9b0', bar: '#fae8be', 'bar-line': '#e5cb8d', bad: '#c62828' },
  dark: { paper: '#16171c', ink: '#eceef3', mute: '#9a9cab', line: '#2a2c35', wash: '#22242c', side: '#121318', code: '#1d1f25', 'honey-deep': '#5b4a1c', bar: '#26221d', 'bar-line': '#3a3426', bad: '#f87171' },
};
const modeOf = t => (t && (t.mode === 'light' || t.mode === 'dark') ? t.mode : '');
const langOf = t => (t?.lang === 'en' ? 'en' : 'zh');
// 出不出「提交问题」的卡片
export const issueCardOn = t => t?.issueCard !== false;
const viewOf = t => ({ mode: modeOf(t), lang: langOf(t), ...(issueCardOn(t) ? {} : { issueCard: false }) });
// 浏览器想要的语言：排第一个的是中文系就中文，别的都英文；没带就不算
export const browserLang = accept => { const first = String(accept || '').split(',')[0].trim().toLowerCase(); return first ? (first.startsWith('zh') ? 'zh' : 'en') : ''; };

// 按下去当场看得出点上了：平台自带的页面都引这份样式
const PRESSED = ':where(button, summary, [role="button"]):active:not(:disabled) { opacity: .55; }\n';
const NO_ISSUE = '.issuecard, .issueraw { display: none !important; }\n';
export function themeCss(t) {
  const mode = modeOf(t), always = PRESSED + (issueCardOn(t) ? '' : NO_ISSUE);
  if (!mode) return always;
  const vars = Object.entries(SETS[mode]).map(([k, v]) => `--${k}: ${v};`).join(' ');
  return [
    `:root, :root[data-mode=dark] { color-scheme: ${mode}; ${vars} }`,
    `@media (prefers-color-scheme: dark) { :root { ${vars} } }`,
    `@media (prefers-color-scheme: light) { :root { ${vars} } }`,
  ].join('\n') + '\n' + always;
}

// 模板（template.json）和猫窝（catbox.json）自带的英文：en.name / en.description / en.tabs.<页编号>.{name,description} / en.words（中文 → 英文），
// 跟着 /i18n.js 一起下发成 window.CATBOX_WORDS（中文 → 英文），界面上模板名、页面名和介绍跟着语言换
export async function templateWords({ templatesDir = '', selfDir = '' } = {}) {
  const words = {};
  const add = (zh, en) => { if (typeof zh === 'string' && zh.trim() && typeof en === 'string' && en.trim()) words[zh.trim()] = en.trim(); };
  const take = j => {
    if (!j || typeof j !== 'object' || !j.en) return;
    for (const [zh, en] of Object.entries(j.en.words || {})) add(zh, en);   // 模板自己别处露出的字（「存储」「工具」页里它报的条目）
    add(j.name, j.en.name); add(j.description, j.en.description);
    for (const t of Array.isArray(j.tabs) ? j.tabs : []) { const e = j.en.tabs?.[t?.id]; if (e) { add(t.name, e.name); add(t.description, e.description); } }
  };
  if (selfDir) take(await readJson(path.join(selfDir, 'catbox.json'), null));
  for (const e of templatesDir ? await readdir(templatesDir, { withFileTypes: true }).catch(() => []) : []) {
    if (!e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())) take(await readJson(path.join(templatesDir, e.name, 'template.json'), null));
  }
  return words;
}
// onLang(语言)：界面语言换了（开着的对话要跟着换回复语言）
export function createTheme({ dataDir, root, templatesDir = '', events = null, onLang = () => {} }) {
  const file = path.join(dataDir, THEME);
  let queue = Promise.resolve();
  const inLine = fn => {
    const next = queue.catch(() => {}).then(fn);
    queue = next.catch(() => {});
    return next;
  };
  async function handle({ req, res, url, send, body }) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/theme.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(themeCss(await readJson(file, null)));
      return true;
    }
    if (req.method === 'GET' && p === '/i18n.js') {
      const code = await readFile(path.join(root, 'web', 'i18n.js'), 'utf8');
      const words = await templateWords({ templatesDir, selfDir: root }).catch(() => ({}));
      const t = await inLine(async () => {
        try {
          const cur = await readJsonStrict(file, null);
          if (cur) return cur;
          const pick = browserLang(req.headers['accept-language']);
          if (pick) { const init = { lang: pick }; await writeJson(file, init); return init; }
          return null;
        } catch {
          // theme.json 损坏时绝不自动覆写，仅按默认语言下发
          return null;
        }
      });
      // 每个框都要引它：每次来问，没变（语言、词表都算在里面）回 304，慢网上不一遍遍下
      const js = `window.CATBOX_LANG = ${JSON.stringify(langOf(t))};\nwindow.CATBOX_WORDS = ${JSON.stringify(words)};\n${code}`, tag = etagOf(js);
      const head = { 'Cache-Control': 'no-cache', ETag: tag, Vary: 'Accept-Language' };
      if (sameTag(req, tag)) { res.writeHead(304, head); res.end(); return true; }
      res.writeHead(200, { ...head, 'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      res.end(js);
      return true;
    }
    if (req.method === 'GET' && p === '/api/theme') { const t = await readJson(file, null); send(200, viewOf(t)); return true; }
    if (req.method === 'POST' && p === '/api/theme') {
      const got = (await body()) || {};
      const { next, changed, relang } = await inLine(async () => {
        // 用户显式修改皮肤或语言时，若原 theme.json 已损坏则回退默认并允许自愈覆写
        const old = (await readJson(file, null)) || {};
        const n = { mode: 'mode' in got ? modeOf(got) : modeOf(old), lang: 'lang' in got ? langOf(got) : langOf(old), ...(issueCardOn('issueCard' in got ? got : old) ? {} : { issueCard: false }) };
        const { mode, ...rest } = n;
        await writeJson(file, mode ? n : rest);
        return { next: n, changed: n.mode !== modeOf(old) || n.lang !== langOf(old) || issueCardOn(n) !== issueCardOn(old), relang: n.lang !== langOf(old) };
      });
      // 别的设备（手机、另一个窗口）上开着的外壳跟着换：真变了才发
      if (changed) events?.emit('theme', next);
      if (relang) onLang(next.lang);
      send(200, next);
      return true;
    }
    return false;
  }
  return { handle };
}
