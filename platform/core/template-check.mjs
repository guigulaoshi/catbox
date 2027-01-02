// 查一个模板写得对不对：平台读到它时查（写坏了记进「待办」），装别人的模板时查，做模板的人用 bin/template-check.mjs 查。
// 契约在 docs/templates.md，加字段、改规矩两边一起改。
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { slug } from '../lib/slug.mjs';

const TOKENS = new Set(['dir', 'name', 'up', 'template', 'data']);
const LISTS = ['requires', 'requiresTemplates', 'requiresSkills', 'suggests', 'dirs', 'os'];
const str = v => typeof v === 'string' && !!v.trim();
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);

// 页编号会拼进路径（{data}）：不能带斜杠、控制字符，也不能全是点
export const tabIdOk = id => typeof id === 'string' && id.length <= 80 && !/[\\/\x00-\x1f]/.test(id) && !/^\s*\.*\s*$/.test(id);

// file 真正指的地方在不在 roots 里（软链跟到底）：在就回真实路径，不在或没有回 ''
export async function insideOf(file, roots) {
  const real = await realpath(file).catch(() => '');
  if (!real) return '';
  for (const r of roots.filter(Boolean)) {
    const top = await realpath(r).catch(() => '');
    if (top && real.startsWith(top.endsWith(path.sep) ? top : top + path.sep)) return real;
  }
  return '';
}

// 回 { config, problems: [{ zh, en }] }；没有 template.json 回 config: null、problems 空（那不是模板）
export async function checkTemplate(dir) {
  const problems = [], bad = (zh, en) => problems.push({ zh, en });
  let raw;
  try { raw = await readFile(path.join(dir, 'template.json'), 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') bad(`template.json 读不了（${e.code || e.message}）`, `template.json cannot be read (${e.code || e.message})`);
    return { config: null, problems };
  }
  let c;
  try { c = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) { bad(`template.json 不是有效的 JSON（${e.message}）`, `template.json is not valid JSON (${e.message})`); return { config: null, problems }; }
  if (!plain(c)) { bad('template.json 最外层要是一个对象 { … }', 'The top level of template.json must be an object { … }'); return { config: null, problems }; }

  if (!str(c.name)) bad('缺 name（模板的名字）', 'name is missing');
  for (const k of LISTS) if (c[k] !== undefined && !(str(c[k]) || (Array.isArray(c[k]) && c[k].every(str)))) bad(`${k} 要写成一个编号或一组编号`, `${k} must be a string or a list of strings`);
  if (str(c.icon) && !await insideOf(path.join(dir, c.icon), [dir, path.dirname(dir)])) bad(`图标 ${c.icon} 不在模板目录里`, `The icon ${c.icon} is not in the template folder`);

  if (c.tabs !== undefined && !Array.isArray(c.tabs)) bad('tabs 要写成数组', 'tabs must be a list');
  const ids = new Set();
  for (const [i, t] of (Array.isArray(c.tabs) ? c.tabs : []).entries()) {
    if (!plain(t)) { bad(`第 ${i + 1} 页要写成对象 { id, name, … }`, `Page ${i + 1} must be an object { id, name, … }`); continue; }
    const zh = `页面「${t.name || t.id || i + 1}」`, en = `Page "${t.name || t.id || i + 1}"`;
    if (!str(t.name)) bad(`${zh}缺 name，不会显示`, `${en} has no name and will not be shown`);
    if (t.id !== undefined && !tabIdOk(t.id)) bad(`${zh}的 id 不能用：不带斜杠，也不能全是点`, `${en} has an invalid id: no slashes, and not only dots`);
    const id = str(t.id) ? t.id.trim() : str(t.name) ? slug(t.name) : '';
    if (id && ids.has(id)) bad(`${zh}的 id「${id}」跟前面的重复`, `${en} repeats the id "${id}"`);
    ids.add(id);
    for (const k of ['url', 'file', 'empty']) if (t[k] !== undefined && !str(t[k])) bad(`${zh}的 ${k} 要写成文字`, `${en}: ${k} must be text`);
    for (const m of [t.url, t.file].filter(str).join(' ').matchAll(/\{(\w+)\}/g)) if (!TOKENS.has(m[1])) bad(`${zh}用了不认识的占位符 {${m[1]}}`, `${en} uses an unknown placeholder {${m[1]}}`);
    if (!str(t.url) && !str(t.file)) bad(`${zh}没写 url 也没写 file，不会显示`, `${en} has neither url nor file and will not be shown`);
    if (str(t.url) && /^(?:https?:\/\/(?:127\.0\.0\.1|localhost):\d+)?\/svc\/\d+/.test(t.url)) bad(`${zh}的 url 直接写 http://127.0.0.1:<端口>/…，不写 /svc/<端口>`, `${en}: write the url as http://127.0.0.1:<port>/…, not /svc/<port>`);
    if (str(t.file)) {
      if (t.file.includes('{template}')) bad(`${zh}的 file 不能用 {template}：file 是对话目录里的文件，模板自带的网页写进 empty`, `${en}: file cannot use {template}. file is a file in the chat folder; put a page that ships with the template in empty`);
      else if (/^(?:[\\/]|[A-Za-z]:)/.test(t.file) || t.file.split(/[\\/]/).includes('..')) bad(`${zh}的 file 要写对话目录里的相对路径`, `${en}: file must be a relative path inside the chat folder`);
      if (!str(t.empty)) bad(`${zh}有 file 就要有 empty（文件还没生成时显示的网页）`, `${en} has file, so it also needs empty (the page shown until the file exists)`);
    }
    if (str(t.empty) && !await insideOf(path.resolve(dir, t.empty.replaceAll('{template}', dir)), [dir])) bad(`${zh}的 empty（${t.empty}）在模板目录里找不到`, `${en}: empty (${t.empty}) was not found in the template folder`);
  }

  if (c.services !== undefined && !Array.isArray(c.services)) bad('services 要写成数组', 'services must be a list');
  const names = new Set(), ports = new Set();
  for (const [i, s] of (Array.isArray(c.services) ? c.services : []).entries()) {
    if (!plain(s)) { bad(`第 ${i + 1} 个服务要写成对象 { name, command, port }`, `Service ${i + 1} must be an object { name, command, port }`); continue; }
    const zh = `服务「${s.name || i + 1}」`, en = `Service "${s.name || i + 1}"`;
    if (!str(s.name)) bad(`${zh}缺 name，不会起`, `${en} has no name and will not start`);
    else if (names.has(s.name)) bad(`${zh}跟前面的重名`, `${en} repeats an earlier name`);
    names.add(s.name);
    if (s.command !== undefined && typeof s.command !== 'string') bad(`${zh}的 command 要写成一行命令`, `${en}: command must be a single line of text`);
    const port = Number(s.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) bad(`${zh}的 port 要是 1024 到 65535 的数`, `${en}: port must be a number from 1024 to 65535`);
    else if (ports.has(port)) bad(`${zh}的端口 ${port} 跟前面的重复`, `${en} repeats port ${port}`);
    ports.add(port);
  }
  if (c.offline !== undefined) {
    if (!plain(c.offline)) bad('offline 要写成对象', 'offline must be an object');
    else if (c.offline.tab !== undefined) {
      if (!str(c.offline.tab)) bad('offline.tab 要写成字符串（对应 tabs 里的某个 id）', 'offline.tab must be a non-empty string matching a tab id');
      else {
        const tabIds = new Set((Array.isArray(c.tabs) ? c.tabs : []).filter(t => plain(t) && str(t.id)).map(t => t.id.trim()));
        if (!tabIds.has(c.offline.tab.trim())) bad(`offline.tab 指向的「${c.offline.tab}」不在 tabs 的 id 里`, `offline.tab "${c.offline.tab}" does not match any tab id in tabs`);
      }
    }
  }
  return { config: c, problems };
}

// 平台读到模板时顺带查一遍：template.json 没变就不重查；正在改的（quietMs 以内动过）等它停下再说。
// 有毛病的、毛病变了的、后来好了的（和起来以后头一回看就是好的，之前报过的能了结）各告诉 onTemplate({ id, dir, problems, changed }) 一次；changed：起来以后看着它变的。
export function templateWatch({ onTemplate, quietMs = 60e3, now = Date.now }) {
  const seen = new Map();
  const look = (id, dir) => {
    void (async () => {
      const s = await stat(path.join(dir, 'template.json')).catch(() => null);
      if (!s) { if (seen.get(dir)?.said) { seen.delete(dir); await onTemplate({ id, dir, problems: [], changed: true }); } return; }   // 模板删了：报过的那条也了结
      const key = `${s.mtimeMs} ${s.size}`, had = seen.get(dir);
      if (had?.key === key) return;
      const wait = quietMs - (now() - s.mtimeMs), mark = { id, key, said: had?.said };
      seen.set(dir, mark);
      if (wait > 0) {
        clearTimeout(had?.timer);
        mark.key = '';
        mark.timer = setTimeout(() => look(id, dir), Math.min(wait, quietMs));
        mark.timer.unref?.();
        return;
      }
      const { problems } = await checkTemplate(dir), said = problems.map(p => p.zh).join('\n'), changed = mark.said !== undefined;
      if (said === mark.said) return;
      mark.said = said;
      await onTemplate({ id, dir, problems, changed });
    })().catch(() => {});
  };
  // 报过的再看一眼：删掉了的没人会再读到它
  look.sweep = () => { for (const [dir, m] of seen) if (m.said) look(m.id, dir); };
  return look;
}
