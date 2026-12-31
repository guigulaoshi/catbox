// 后台告警两种语言都有：界面是英文时标题、正文、给 Agent 的话都用英文；新加的告警没写英文就拦下
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAlerts } from '../core/alerts.mjs';
import { until } from './_until.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('按界面语言挑：英文用 en，中文照旧；连着三次不成的也一样', async () => {
  for (const lang of ['en', 'zh']) {
    const got = [], notes = [];
    const alerts = createAlerts({ lang: async () => lang, file: async x => { got.push(x); return x.id === 'catbox'; }, notify: t => notes.push(t) });
    await alerts.report({ to: 'a', toName: '甲', title: '坏了', text: '坏了一样', ask: '去修', en: { title: 'Broken', text: 'One thing broke', ask: 'Fix it' } });
    const last = got.at(-1);
    assert.deepEqual([notes[0], last.title, last.ask], lang === 'en' ? ['Broken', 'Broken', 'Fix it'] : ['坏了', '坏了', '去修']);
    assert.match(last.text, lang === 'en' ? /^\(Could not file this in the chat "甲", so it is here\)\nOne thing broke$/ : /^（「甲」那段对话记不了，记在这里）\n坏了一样$/);
    const s = alerts.streak('k', '停摆了', '没跑。', { title: 'Stalled', what: 'Not running.' });
    for (let i = 0; i < 3; i++) s.fail(new Error('x'));
    await until(() => got.at(-1) !== last, '连着三次不成的告警');
    assert.equal(got.at(-1).title, lang === 'en' ? 'Stalled' : '停摆了');
  }
});

test('好了又坏：清掉记号后同样的毛病照样报；别的不受影响，还没记上的也不再补', async () => {
  const got = []; let up = true;
  const alerts = createAlerts({ file: async x => { if (up) got.push(x.title); return up; }, notify: () => {} });
  const say = key => alerts.report({ key, title: key, text: 'x' });
  await say('template:a:1'); await say('template:a:1'); await say('b'); assert.deepEqual(got, ['template:a:1', 'b']);
  await alerts.clear('template:a:'); await say('template:a:1'); await say('b'); assert.deepEqual(got, ['template:a:1', 'b', 'template:a:1']);
  up = false; await say('template:a:2'); await say('c'); await alerts.clear('template:a:'); up = true; await alerts.retry();
  assert.deepEqual(got.slice(3), ['c']);
});

// 一段参数里顶层逗号隔开的各个参数（引号、模板字符串里的逗号和括号不算）
function argsOf(call) {
  const out = []; let deep = 0, from = call.indexOf('(') + 1;
  for (let i = from; i < call.length; i++) {
    const c = call[i];
    if (c === "'" || c === '"' || c === '`') { for (i++; i < call.length && call[i] !== c; i++) if (call[i] === '\\') i++; continue; }
    if ('([{'.includes(c)) deep++;
    else if (')]}'.includes(c)) { if (deep-- === 0) { out.push(call.slice(from, i)); break; } }
    else if (c === ',' && deep === 0) { out.push(call.slice(from, i)); from = i + 1; }
  }
  return out.map(x => x.trim()).filter(Boolean);
}
// 不写 en 字段、自己按界面语言挑好了字的两处
const PICKED = ['title, text, ask: crashAsk(en', "title: `${n?.name || '?'}"];
// streak 的英文是第四个参数；report 要有 en 字段，或整段按语言二选一
function hasEnglish(call) {
  if (/^[^(]*streak\(/.test(call)) { const en = argsOf(call)[3] || ''; return /\btitle:/.test(en) && /\bwhat:/.test(en); }
  return /\ben: \{|\ben \?/.test(call) || PICKED.some(x => call.includes(x));
}

test('只写了中文的告警认得出来', () => {
  assert.equal(hasEnglish("alerts.report({ title: '坏了', text: '坏了一样' })"), false);
  assert.equal(hasEnglish("alerts.streak('k', '停摆了', '没跑，(一直)没跑。')"), false);
  assert.equal(hasEnglish("alerts.report({ title: '坏了', en: { title: 'Broken' } })"), true);
  assert.equal(hasEnglish("alerts.streak('k', '停摆了', '没跑。', { title: 'Stalled', what: 'Not running.' })"), true);
});

test('每一处告警都写了英文', () => {
  const files = ['server.mjs', ...readdirSync(path.join(plat, 'core')).filter(f => f.endsWith('.mjs')).map(f => `core/${f}`)];
  let n = 0;
  for (const f of files) {
    const s = readFileSync(path.join(plat, f), 'utf8');
    for (const m of s.matchAll(/(?:alerts\??|await |void await )\.?(?:report|streak)\(/g)) {
      // 从左括号数到配对的右括号，这一段里要有 en
      let i = m.index + m[0].length, deep = 1;
      for (; i < s.length && deep; i++) deep += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0;
      const call = s.slice(m.index, i);
      if (!/title:|streak\(/.test(call)) continue;   // 只是转手的
      n++;
      assert.ok(hasEnglish(call), `${f} 这处告警没有英文：${call.slice(0, 160)}`);
    }
  }
  assert.ok(n >= 15, `只认出 ${n} 处`);
});
