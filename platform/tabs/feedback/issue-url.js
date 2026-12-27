// 反馈问题：拼 GitHub 预填 issue 的网址。页面和服务端共用。只拼网址，提交与否由用户在 GitHub 上点。
export const ISSUE_REPO = 'guigulaoshi/catbox';
export const MAX_URL = 7500;   // GitHub 的网址上限约 8 KB，超了回 414
const CUT = { zh: '…（太长，已截断）', en: '… (truncated: too long)' };

export const issueUrl = (title, body) => `https://github.com/${ISSUE_REPO}/issues/new?title=${encodeURIComponent(wellFormed(title))}&body=${encodeURIComponent(wellFormed(body))}`;

// 落单的代理对换掉：encodeURIComponent 遇到会抛错
function wellFormed(s) { return String(s ?? '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'); }

// 网址超长就从正文末尾往前截（日志排在最后，先截掉的是它）；截在代码块里的把代码块收上
export function fitIssue(title, body, { lang = 'zh', max = MAX_URL } = {}) {
  const head = Array.from(wellFormed(title)).slice(0, 120).join(''), text = wellFormed(body);
  if (issueUrl(head, text).length <= max) return { title: head, body: text, truncated: false };
  const chars = Array.from(text);
  const cut = n => {
    const part = chars.slice(0, n).join('').replace(/\n`{1,3}$/, '');
    const open = (part.match(/^```/gm)?.length || 0) % 2 === 1;
    return `${part}${open ? '\n```' : ''}\n${CUT[lang === 'en' ? 'en' : 'zh']}`;
  };
  let lo = 0, hi = chars.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (issueUrl(head, cut(mid)).length <= max) lo = mid; else hi = mid - 1; }
  return { title: head, body: cut(lo), truncated: true };
}
