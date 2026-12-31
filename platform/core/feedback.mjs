// 反馈问题：把要发到 GitHub issue 的内容在本机拼好、抹掉个人信息。只出草稿，提交由用户在 GitHub 上点。
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir, hostname, userInfo } from 'node:os';
import path from 'node:path';
import { computerName, osLabel } from '../lib/os.mjs';
import { fitIssue } from '../tabs/feedback/issue-url.js';
import { localVersion } from './self-update.mjs';

const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 整个词才换：英文名字夹在别的单词里的不动；中文不分词，直接换
const wordRe = s => new RegExp(`${/^\w/.test(s) ? '(?<![A-Za-z0-9])' : ''}${reEsc(s)}${/\w$/.test(s) ? '(?![A-Za-z0-9])' : ''}`, 'gi');
const COMMON_USERS = new Set(['root', 'user', 'users', 'admin', 'administrator', 'runner', 'home', 'shared', 'public']);
const SECRET = '[secret]';
const SECRET_NAME = '(?:api[_ -]?key|access[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|session[_-]?id|token|secret|password|passwd|pwd|passcode|sessdata|x-api-key|密码|口令|密钥|验证码)';

// who：{ home, user, computers, chats }（要抹掉的主目录、用户名、电脑名、对话名）
export function scrub(input, who = {}) {
  let s = String(input ?? '');
  if (!s) return '';
  // 网址里转义过的字（中文路径、%2F、%40）先还原，后面的规则才认得出
  s = s.replace(/(?:%[0-9A-Fa-f]{2})+/g, m => { try { const d = decodeURIComponent(m); return /[\u0000-\u001f]/.test(d) ? m : d; } catch { return m; } });
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g, SECRET);
  // 没带头尾的钥匙内容：整行都是长 base64
  s = s.replace(/^([ \t>]*)(?!\/)(?=[^\n]*[A-Z])(?=[^\n]*[a-z])(?=[^\n]*\d)[A-Za-z0-9+/]{40,}={0,2}[ \t\r]*$/gm, `$1${SECRET}`);
  s = s.replace(/\b((?:set-)?cookie["']?\s*[:=]\s*)[^\n]+/gi, `$1${SECRET}`);
  s = s.replace(/\b(authorization["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic|Token)\s+)?[^\s"',;]+/gi, `$1${SECRET}`);
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${SECRET}`);
  s = s.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bAIza[A-Za-z0-9_-]{20,}|\bya29\.[A-Za-z0-9._-]+|\bGOCSPX-[A-Za-z0-9_-]+|\bxox[abprs]-[A-Za-z0-9-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?|\bglpat-[A-Za-z0-9_-]{16,}|\bhf_[A-Za-z0-9]{20,}|\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bwhsec_[A-Za-z0-9]{8,}/g, SECRET);
  // 网址里带凭据的参数、命令行上的口令
  s = s.replace(/([?&#][\w.-]*(?:token|key|secret|sig|password|passwd|pwd|auth|ticket|session|sid|code|pair|credential|jwt|sessdata)[\w.-]*=)(?!\[secret\])[^&#\s"'<>]+/gi, `$1${SECRET}`);
  s = s.replace(/(--(?:password|passwd|token|secret|api-?key|access-?key|client-secret|auth-token)(?:[ \t]+|=))(?!\[secret\])("[^"\n]*"|'[^'\n]*'|[^\s"']+)/gi, `$1${SECRET}`);
  s = s.replace(/((?:^|\s)(?:-u|--user)[ \t]+["']?)[^\s:"'/]+:[^\s"']+/g, `$1${SECRET}`);
  // 带引号的整段换（口令里可能有空格）
  s = s.replace(new RegExp(`(${SECRET_NAME}["']?\\s*(?:[:=：]|是)\\s*)(["'])(?!\\[secret\\])[^"'\\n]{3,}\\2`, 'gi'), `$1$2${SECRET}$2`);
  s = s.replace(new RegExp(`(${SECRET_NAME}["']?\\s*(?:[:=：]|是)\\s*["']?)(?!\\[secret\\])[^\\s"'&,;，。]{3,}`, 'gi'), `$1${SECRET}`);
  s = s.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${SECRET}@`);
  s = s.replace(/[\p{L}\p{N}_.+-]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/gu, '[email]');
  // 主目录：字面的那个先换成 ~（正反斜杠、JSON 里的双反斜杠都认），别的用户目录只抹名字
  const home = String(who.home || '').replace(/[\\/]+$/, '');
  if (home.length > 3) s = s.replace(new RegExp(home.split(/[\\/]+/).map(reEsc).join('[\\\\/]+') + '(?![A-Za-z0-9_-])', 'gi'), '~');
  // 名字带空格、又正好在行尾的，连后半截一起换
  s = s.replace(/((?:[A-Za-z]:|\/[A-Za-z])?[\\/]+[Uu][Ss][Ee][Rr][Ss][\\/]+)(?:[^\\/\n"':<>|]+(?=[\\/])|[^\\/\s"':<>|]+ (?=[A-Z\u4e00-\u9fff])[^\\/\s"':<>|]+(?=["'\r]|$)|[^\\/\s"':<>|]+)/gm, '$1[user]');
  s = s.replace(/(\/home\/)[^/\s"':<>]+/g, '$1[user]');
  s = s.replace(/(\.claude[\\/]+projects[\\/]+)[^\\/\s"']+/g, '$1[project]');   // 目录名是把整条路径连起来的
  s = s.replace(/(^|[^\w-])((?:[A-Za-z]-)?-Users-)(?!\[)[^\s"'`\\/]+/g, '$1$2[user]');
  s = s.replace(/(^|[\s"'=(（：])\\\\(?![?.\\])[A-Za-z0-9._-]+(?=\\)/g, '$1\\\\[host]');
  // 对话目录里面的文件名多半是个人内容：只留 .catbox 下那几样平台固定的名字
  // 不误伤 /api/chats/... 路由，也不跨括号/方括号/冒号把同一行后面的报错文案和堆栈吞掉
  s = s.replace(/(?<![\\/][Aa][Pp][Ii][\\/])\bchats([\\/]+)(?!\[)(?:[^\n"'`<>\[\]():]*?\.[A-Za-z0-9]{1,8}(?![\w./\\-])|[^\s"'`<>\[\]():]*(?: [^\s"'`<>\[\]():]*[\\/][^\s"'`<>\[\]():]*)*)/g, (all, sep) => {
    const kept = /[\\/]\.catbox[\\/]+(?:chat\.json|todos\.json|schedules\.json|history|tabs|docs|keep|sync)/.exec(all);
    return `chats${sep}[chat]${kept ? kept[0] : ''}`;
  });
  s = s.replace(/\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:ts\.net|local|lan)\b/gi, '[host]');
  // IPv6 和网卡地址
  s = s.replace(/(?<![\w:.])(?:[0-9A-Fa-f]{1,4}:){5,7}[0-9A-Fa-f]{1,4}(?:%\w+)?(?![\w:])/g, '[ip]');
  s = s.replace(/(?<![\w:.])(?:[0-9A-Fa-f]{1,4}:){1,6}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,5})?(?:%\w+)?(?![\w:])/g, '[ip]');
  // 证件号、卡号
  s = s.replace(/(?<![\w.])(?:\d{17}[Xx]|\d{15,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{4}(?:\1\d{1,3})?)(?![\w]|\.\d)/g, '[number]');
  s = s.replace(/(?<![\d.])(?!127\.0\.0\.1|0\.0\.0\.0)(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '[ip]');
  s = s.replace(/(?<![\w.])(?:\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d(?:[ .-]?\d){6,12}|(?:1[ .-]?)?\([2-9]\d{2}\) ?\d{3}[ .-]?\d{4}|(?:1[ .-])?[2-9]\d{2}([ .-])\d{3}\1\d{4}|1[3-9]\d(?:\d{8}|([ -])\d{4}\2\d{4})|0\d{2,3}-\d{7,8}|[2-9]\d{2}[2-9]\d{6})(?![\w]|\.\d)/g, '[phone]');
  // 认不出是什么的长随机串（令牌、会话编号、哈希）
  s = s.replace(/(?<![A-Za-z0-9_+=-])(?=[A-Za-z0-9_+=-]*\d)(?=[A-Za-z0-9_+=-]*[A-Za-z])[A-Za-z0-9_+=-]{32,}/g, SECRET);
  const swap = (names, to) => { for (const n of [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length)) s = s.replace(wordRe(n), to); };
  // 电脑名在网络上和路径里常写成连字符、去掉撇号的样子
  swap((who.computers || []).flatMap(c => { const n = String(c || '').replace(/\.(?:local|lan)$/i, ''); return n.length < 3 ? [] : [n, n.replace(/['’]/g, ''), n.replace(/['’]/g, '').replace(/\s+/g, '-'), n.replace(/’/g, "'")]; }), '[computer]');
  const user = String(who.user || '');
  if ((user.length >= 3 || /^[\u4e00-\u9fff]{2}$/.test(user)) && !COMMON_USERS.has(user.toLowerCase())) swap([user], '[user]');
  swap((who.chats || []).filter(n => String(n).length >= 2), '[chat]');
  return s;
}

// 要抹的对话名：名字、编号里的各段、目录名。平台和模板自己的名字是公开的，留着
export function chatWords(nodes = []) {
  const keep = new Set(['catbox', 'cat', '猫窝', 'chats', 'platform', 'templates', 'skills', 'items'].map(x => x.toLowerCase()));
  for (const n of nodes) for (const x of [n.template, n.tplName]) if (x) keep.add(String(x).toLowerCase());
  const out = new Set();
  for (const n of nodes) {
    if (n.id === 'catbox') continue;
    for (const x of [n.name, n.dir && path.basename(n.dir), ...String(n.id || '').split('.')]) if (x && !keep.has(String(x).toLowerCase())) out.add(String(x));
  }
  return [...out];
}

const WORDS = {
  zh: { problem: '问题', fixed: '解决情况', env: '环境', log: '错误信息', version: 'CatBox 版本', os: '系统', agent: 'Agent', unsolved: '还没解决', unknown: '未知' },
  en: { problem: 'Problem', fixed: 'Resolution', env: 'Environment', log: 'Errors', version: 'CatBox version', os: 'System', agent: 'Agent', unsolved: 'Not solved yet', unknown: 'unknown' },
};

// 装的是哪一版：版本标签 > 打包时写下的版本号 > 提交号
export async function platformVersion(root) {
  const tag = await localVersion(root);
  if (tag) return tag;
  const packed = await readFile(path.join(root, 'platform', 'version.txt'), 'utf8').then(x => x.trim(), () => '');
  if (packed) return `v${packed.replace(/^v/i, '')}`;
  return new Promise(resolve => execFile('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { timeout: 5000, windowsHide: true }, (e, out) => resolve(e ? '' : String(out).trim())));
}

const clip = (s, n) => { const a = Array.from(String(s || '').trim()); return a.length > n ? `${a.slice(0, n).join('')}…` : a.join(''); };
const clipTail = (s, n) => { const a = Array.from(String(s || '').split('\n').slice(-30).join('\n').trim()); return a.length > n ? `…${a.slice(-n).join('')}` : a.join(''); };

// nodes()：对话树；logFile：主服务日志（从「设置」里反馈、没带错误信息时附最近几条报错）
export function createFeedback({ root, nodes = async () => [], logFile = '', version = () => platformVersion(root), system = osLabel, who = {}, now = Date.now }) {
  async function recentErrors() {
    const text = await readFile(logFile, 'utf8').catch(() => '');
    const since = now() - 24 * 3600e3;
    return text.slice(-200_000).split('\n').filter(l => / ERROR /.test(l) && Date.parse(l.split(' ')[0]) >= since).slice(-5).map(l => clip(l, 400)).join('\n');
  }
  async function draft({ title = '', problem = '', fixed = '', log = '', agent = '', lang = 'zh', recent = false } = {}) {
    const w = WORDS[lang === 'en' ? 'en' : 'zh'];
    const names = {
      home: who.home ?? homedir(),
      user: who.user ?? (() => { try { return userInfo().username; } catch { return ''; } })(),
      computers: who.computers ?? [computerName(), hostname(), hostname().split('.')[0]],
      chats: who.chats ?? chatWords(await nodes().catch(() => [])),
    };
    // 先抹再截，截断不会把一个号码或钥匙切成认不出的半截
    // 程序装在哪也不带出去（装在主目录外面的，主目录那条规矩抹不掉）：只留 CatBox 里面的相对路径
    const roots = [root, root.replaceAll('\\', '/')].filter(x => x && x.length > 3);
    const clean = s => scrub(roots.reduce((t, r) => t.replaceAll(r, 'CatBox'), String(s ?? '')), names);
    const errors = clipTail(clean(log || (recent ? await recentErrors() : '')), 3000).replace(/`{3,}/g, "'''");
    const known = /^(?:claude|codex|antigravity|agy|gemini)$/i.test(agent) ? agent : '';
    const body = [
      `## ${w.problem}`, clip(clean(problem), 3000), '',
      ...(title || problem || fixed ? [`## ${w.fixed}`, clip(clean(fixed), 2000) || w.unsolved, ''] : []),
      `## ${w.env}`, `- ${w.version}: ${await version() || w.unknown}`, `- ${w.os}: ${system()}`, ...(known ? [`- ${w.agent}: ${known}`] : []),
      ...(errors ? ['', `## ${w.log}`, '```', errors, '```'] : []),
    ].join('\n');
    return fitIssue(clip(clean(title).replace(/\s+/g, ' '), 100), body, { lang });
  }
  return { draft };
}
