// 待议条目的解析与归一化（前后端共用）：支持结构化 options / thread，也把纯文本里的「选项：A …；B …。推荐 B：…」拆成可点击按钮。

export function normalizeOptions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [], seen = new Set();
  for (let i = 0; i < raw.length && out.length < 8; i++) {
    const o = raw[i];
    if (typeof o === 'string') {
      const label = o.trim();
      if (!label) continue;
      const key = String.fromCharCode(65 + out.length);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, label, rec: false, reason: '' });
      continue;
    }
    if (!o || typeof o !== 'object') continue;
    const label = String(o.label || o.text || '').trim();
    if (!label) continue;
    const rawKey = String(o.key || '').trim().toUpperCase();
    // 选项徽章只放单字符序号（A–Z / 0–9）；调用方传了英文词（如 zh、browser）时统一按顺序归一为 A、B、C…，防止撑爆方块并保证直接输入字母可拍板
    let key = /^[A-Z0-9]$/.test(rawKey) ? rawKey : '';
    if (!key || seen.has(key)) {
      for (let c = 65; c <= 90; c++) {
        const ch = String.fromCharCode(c);
        if (!seen.has(ch)) { key = ch; break; }
      }
    }
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const item = { key, label };
    if (o.rec) item.rec = true;
    if (o.done === true) item.done = true;   // 选了就算了结，不转成待办
    const reason = String(o.reason || '').trim();
    if (reason) item.reason = reason;
    out.push(item);
  }
  return out;
}

export function normalizeThread(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(m => ({
      role: m?.role === 'ai' ? 'ai' : 'user',
      text: String(m?.text || '').trim(),
      at: Number(m?.at || 0),
    }))
    .filter(m => m.text)
    .slice(-30);
}

// 括号深度为 0 处找选项标记（A、B、C…），避免把括号或英文词里的字母误切
function splitOptionItems(block) {
  const s = String(block || '').trim();
  if (!s) return [];
  const marks = [];
  let depth = 0, expect = 65; // 'A'
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') { depth++; continue; }
    if (ch === ')' || ch === '）' || ch === ']' || ch === '】') { if (depth > 0) depth--; continue; }
    if (depth !== 0) continue;
    const atBoundary = i === 0 || /[;；\n]/.test(s[i - 1]);
    if (!atBoundary) continue;
    const rest = s.slice(i);
    const m = /^(\s*)([A-F])(?:[.)）:：、]\s*|\s+)/.exec(rest);
    if (!m) continue;
    const code = m[2].charCodeAt(0);
    if (code !== expect) continue;
    marks.push({ key: m[2], start: i, contentStart: i + m[0].length });
    expect++;
    i += m[0].length - 1;
  }
  if (marks.length < 2) return [];
  const out = [];
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1].start : s.length;
    const label = s.slice(marks[i].contentStart, end).replace(/[\s;；。]+$/, '').trim();
    if (!label) return [];
    out.push({ key: marks[i].key, label });
  }
  return out;
}

export function parseTriage(it) {
  const text = String(it?.text || '').trim();
  const explicit = normalizeOptions(it?.options);
  if (explicit.length) {
    return { body: text, options: explicit };
  }
  // 匹配正文后的「选项：…」（或可选 / 方案 / Options:）
  const headRe = /(?:^|[。！？!?\n])\s*(?:选项|可选|方案|Options?)\s*[：:]\s*/i;
  const hm = headRe.exec(text);
  if (!hm) return { body: text, options: [] };
  const sepLen = /^[。！？!?\n]/.test(hm[0]) ? 1 : 0;
  const body = text.slice(0, hm.index + sepLen).trim();
  let rest = text.slice(hm.index + hm[0].length).trim();

  // 拆出末尾的「推荐 B：理由」（或建议 / Recommend）
  let recKey = '', recReason = '';
  const recRe = /(?:^|[。；;\n])\s*(?:推荐|建议|Recommend(?:ed)?)\s*([A-F])(?:[：:，,\s]+([\s\S]*))?$/i;
  const rm = recRe.exec(rest);
  if (rm) {
    recKey = rm[1].toUpperCase();
    recReason = String(rm[2] || '').replace(/[。.\s]+$/, '').trim();
    rest = rest.slice(0, rm.index).trim();
  }

  const options = splitOptionItems(rest);
  if (!options.length) return { body: text, options: [] };
  if (recKey) {
    for (const o of options) {
      if (o.key === recKey) {
        o.rec = true;
        if (recReason) o.reason = recReason;
      }
    }
  }
  return { body: body || text, options };
}

// 用户在输入框里直接打「B」「选B」「按 B 做」这类无歧义选项：直接定下来，不必等 Agent
export function matchDirectPick(input, options) {
  if (!options?.length) return null;
  const s = String(input || '').trim();
  const m = /^(?:就)?(?:选|选择|按|用|定|采纳)?\s*([A-F])\s*(?:吧|好了|就行|可以|做)?[。！!]?$/i.exec(s);
  if (!m) return null;
  const key = m[1].toUpperCase();
  return options.find(o => o.key === key) || null;
}
