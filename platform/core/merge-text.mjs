// 三方比对：原稿、电脑版、设备版按句切开，标出每处是谁改的；不重叠的改动直接拼成合并稿；再核对一份合并稿有没有漏掉谁的改动。
// 句子（带着后面的标点和换行）当一个单位：文案常是一大段一行，按行比会把整段都算成两边都改
const CELLS_MAX = 16e6;
const UNIT_RE = /(?:[^。！？!?；;\n.]|\.(?!\s|$|["”’」』）)]))*(?:[。！？!?；;\n]|\.(?=\s|$|["”’」』）)]))+["”’」』）)]*|(?:[^。！？!?；;\n.]|\.(?!\s|$|["”’」』）)]))+$/g;
export const units = text => String(text).match(UNIT_RE) || [];
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// a 里第 i 个对上 b 里第几个（最长公共子序列），没对上是 -1
function match(a, b) {
  const out = new Int32Array(a.length).fill(-1);
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) { out[s] = s; s++; }
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; out[ea] = eb; }
  const n = ea - s, m = eb - s;
  if (!n || !m || n * m > CELLS_MAX) return out;
  const w = m + 1, len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[s + i] === b[s + j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[s + i] === b[s + j]) out[s + i++] = s + j++;
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++; else j++;
  }
  return out;
}

// → [{ kind, base, server, client }]：same 没人动、server 只有电脑改、client 只有设备改、agree 两边改成一样、both 两边改得不一样
export function compare(base, server, client) {
  const b = units(base), s = units(server), c = units(client), ms = match(b, s), mc = match(b, c), out = [];
  const add = (bu, su, cu) => {
    if (!bu.length && !su.length && !cu.length) return;
    const kind = eq(su, cu) ? (eq(bu, su) ? 'same' : 'agree') : eq(bu, cu) ? 'server' : eq(bu, su) ? 'client' : 'both', last = out.at(-1);
    if (last?.kind === 'same' && kind === 'same') { last.base += bu.join(''); last.server += su.join(''); last.client += cu.join(''); return; }
    out.push({ kind, base: bu.join(''), server: su.join(''), client: cu.join('') });
  };
  let ib = 0, is = 0, ic = 0;
  for (let i = 0; i <= b.length; i++) {
    const end = i === b.length;
    // 挨着的两句各改了一句：前一句只有一边动过、这一句只有另一边动过，从中间切开，不算改到同一处
    if (!end && i > ib) {
      const cut = ms[i - 1] < 0 && mc[i - 1] >= 0 && ms[i] >= 0 && mc[i] < 0 ? [ms[i], mc[i - 1] + 1] : ms[i - 1] >= 0 && mc[i - 1] < 0 && ms[i] < 0 && mc[i] >= 0 ? [ms[i - 1] + 1, mc[i]] : null;
      if (cut && cut[0] >= is && cut[1] >= ic) { add(b.slice(ib, i), s.slice(is, cut[0]), c.slice(ic, cut[1])); ib = i; [is, ic] = cut; }
    }
    if (!end && (ms[i] < 0 || mc[i] < 0)) continue;
    const js = end ? s.length : ms[i], jc = end ? c.length : mc[i];
    add(b.slice(ib, i), s.slice(is, js), c.slice(ic, jc));
    if (!end) { add([b[i]], [s[js]], [c[jc]]); ib = i + 1; is = js + 1; ic = jc + 1; }
  }
  return out;
}
// 没有两边都改到的地方：各取改过的那边拼起来；有就回 null
export const join = parts => (parts.some(p => p.kind === 'both') ? null : parts.map(p => (p.kind === 'client' ? p.client : p.server)).join(''));

// 合并稿里找不到、也没说明为什么没用的改动。只比字，不比空白和标点
const bare = t => String(t).replace(/[\s\p{P}]/gu, '');
export function missing(parts, merged, notes = []) {
  const all = bare(merged), kept = new Set(units(merged).map(bare)), told = notes.map(n => bare(n?.text)).filter(Boolean), out = [];
  for (const p of parts) for (const side of ['server', 'client']) {
    if (p.kind !== side && p.kind !== 'both' && p.kind !== 'agree') continue;
    if (p.kind === 'agree' && side === 'client') continue;
    const was = new Set(units(p.base).map(bare)), now = units(p[side]).map(bare);
    const lost = [...now.filter(u => u && !was.has(u) && !all.includes(u)).map(text => ({ side, how: 'gone', text })),
      // 这一边删掉的句子还在（另一边改过这处的除外）
      ...(p.kind === 'both' ? [] : [...was].filter(u => u && !now.includes(u) && !bare(parts.filter(x => x !== p).map(x => x[side]).join('')).includes(u) && kept.has(u)).map(text => ({ side, how: 'back', text })))];
    for (const l of lost) if (!told.some(t => t.includes(l.text) || l.text.includes(t))) out.push({ ...l, text: units(l.how === 'back' ? p.base : p[side]).find(u => bare(u) === l.text)?.trim() || l.text });
  }
  return out;
}
// 合并稿一句句标出从哪来（server 电脑版、client 离线版、agree 两边一样、mixed 两边合成的、空 原来就有），给人核对；后面跟着被去掉的原句
export function trace(base, server, client, merged) {
  const [b, s, c, m] = [base, server, client, merged].map(t => new Set(units(t).map(bare))), out = [];
  const add = (text, from) => { const last = out.at(-1); if (last && last.from === from) last.text += text; else out.push({ text, from }); };
  for (const u of units(merged)) { const k = bare(u); add(u, !k || b.has(k) ? '' : s.has(k) && c.has(k) ? 'agree' : s.has(k) ? 'server' : c.has(k) ? 'client' : 'mixed'); }
  const gone = units(base).filter(u => { const k = bare(u); return k && !m.has(k) && (!s.has(k) || !c.has(k)); }).map(u => ({ text: u.trim(), side: !s.has(bare(u)) && !c.has(bare(u)) ? 'agree' : s.has(bare(u)) ? 'client' : 'server' }));
  return { text: out, gone };
}
