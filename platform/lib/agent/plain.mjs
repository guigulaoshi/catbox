// 对话层说人话：Agent 报的错归成几种说清楚（额度、登录、模型、太忙、网络），认不出的请求做成一张能答的卡片。
const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// 恢复时间说成「今天 15:05」「明天 9:00」「12月11日 9:00」
export function whenText(ms, now = Date.now()) {
  const d = new Date(ms), t = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = x => new Date(x).toDateString();
  if (day(ms) === day(now)) return `今天 ${t}`;
  if (day(ms) === day(now + 864e5)) return `明天 ${t}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${t}`;
}

// 会话/轨迹在底层 Agent 端已不存在或过期（Claude / Codex / Antigravity ACP 等）；启动期和发话期共用
export const SESSION_LOST = /no conversation found|(?:session|trajectory|thread|conversation)[^\n]{0,40}not found|could not find (?:session|trajectory|thread|conversation)/i;

const KINDS = [
  ['limit', /usage limit|hit your ([\w-]+ ){0,3}limit|limit reached|quota|resource_?exhausted|out of credits|credit balance|insufficient_quota|usageLimitExceeded/i],
  ['auth', /\b401\b|unauthori[sz]ed|not logged in|log ?in (again|required)|please (run )?\/?login|invalid (api )?key|authentication|oauth token|token (has )?expired|session expired|sign in/i],
  ['model', /model[^.\n]{0,40}(not (found|available|supported)|does not exist|unsupported|no access|not allowed)|(invalid|unknown|unsupported) model|model_not_found/i],
  ['lost', SESSION_LOST],
  ['busy', /\b(429|529|503)\b|rate.?limit|too many requests|overloaded|server (is )?busy|capacity/i],
  ['net', /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|fetch failed|network (error|is unreachable)/i],
];
const SAY = { limit: '额度用完了', auth: '登录过期了，需要重新登录', model: '这个模型用不了，换一个', lost: '原来那段对话找不到了，请重试或重开对话', busy: '服务太忙，稍后再试', net: '网络断了' };

const SIGN_IN = { Antigravity: 'agy', CodeBuddy: 'codebuddy' };
export const errorKind = raw => KINDS.find(([, re]) => re.test(String(raw || '')))?.[0] || '';

// 命令行自己退出时（起不来、半路崩了）挑一句能给人看的：认得出是额度、登录这些的给那一行，参数不认得的说版本太旧，
// 一堆堆栈的说没装好；别的给最后一行。原文都在日志里（proc.mjs 的 exitLine）
const TOO_OLD = /(unknown|unrecognized|unexpected) (option|argument|flag|subcommand)/i, STACK = /^\s*at .+:\d+:\d+\)?$|^Node\.js v\d/m;
export const OLD_CLI = '装的版本太旧，用不了：到「设置 › Agent」更新', CRASHED = '出错退出了，多半没装好：到「设置 › Agent」更新，或换一家';
export function exitWhy({ error = '', code = 0, stderr = '' } = {}) {
  if (error) return error;
  const lines = String(stderr).split('\n').map(l => l.trim()).filter(Boolean);
  const known = lines.findLast(l => errorKind(l)) || lines.findLast(l => /ENOENT|no such file or directory|not a directory/i.test(l));
  if (known) return known.slice(0, 300);
  if (TOO_OLD.test(stderr)) return OLD_CLI;
  if (STACK.test(stderr)) return CRASHED;
  return lines.at(-1)?.slice(0, 300) || (code ? `退出码 ${code}` : '');
}

// raw：Agent 原话；resetAt：它告诉过的额度恢复时间（毫秒）；kind：驱动照 Agent 给的记号认出来的种类（有就以它为准，原话只是兜底）。
// 认得的换成一句中文，认不出的照原话（截短）
export function explainError(raw, { resetAt = 0, agent = '', now = Date.now(), kind: known = '' } = {}) {
  const text = String(raw || '').trim();
  const kind = known || errorKind(text);
  if (!kind) return cut(text || '出错了', 300);
  let say = SAY[kind];
  // 从来没登录过和登录过期是两回事：新装的人看到「过期了」会找不着头脑
  if (kind === 'auth' && /not logged in|missing bearer|authentication required/i.test(text)) say = '还没登录，需要先登录';
  if (kind === 'auth' && agent) say = `${agent} ${say}`;
  // 对话页里只有 Claude、Codex 有登录钮，别家说清在哪登
  if (kind === 'auth' && SIGN_IN[agent]) say = `${agent} 还没登录，需要在终端运行 ${SIGN_IN[agent]} 登录`;
  if (kind === 'limit') {
    // Claude 老写法「Claude AI usage limit reached|1733000000」，后面是恢复时间（秒）
    const epoch = Number(text.match(/\|(\d{10})\b/)?.[1] || 0) * 1000;
    const at = epoch > now ? epoch : resetAt > now ? resetAt : 0;
    const phrase = text.match(/(?:try again|resets?|reset)\s+(?:at|in|after)?\s*([^.。\n]{1,40})/i)?.[1]?.trim();
    if (at) say += `，${whenText(at, now)} 恢复`;
    else if (phrase) say += `（恢复：${phrase}）`;
  }
  return say;
}

// Agent 发来我们认不出的请求：不悄悄回错，做成卡片，原文给你看，你选允许还是拒绝
export function strangeAsk(id, what, params) {
  let text = '';
  try { text = JSON.stringify(params ?? {}, null, 2); } catch { text = String(params); }
  return { id, kind: 'other', title: `Agent 发来：${cut(what, 60)}`, text: text.length > 2000 ? `${text.slice(0, 2000)}\n…` : text, options: [{ id: 'allow', label: '允许' }, { id: 'deny', label: '拒绝' }] };
}
