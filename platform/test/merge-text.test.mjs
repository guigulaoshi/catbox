// 三方比对和漏改核对
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, join, missing, units } from '../core/merge-text.mjs';

const BASE = '大家好。今天说三件事。第一件很简单。第二件有点难。最后总结。\n';
const kinds = parts => parts.map(p => p.kind).filter(k => k !== 'same');
const whole = (parts, side) => parts.map(p => p[side]).join('');

test('改的地方不重叠：各取一边拼好，一句不丢；拆开的三份拼回去跟原文一样', () => {
  const s = BASE.replace('今天说三件事', '今天聊三件事'), c = BASE.replace('最后总结。', '最后总结一下。记得点赞。');
  const parts = compare(BASE, s, c);
  assert.deepEqual(kinds(parts), ['server', 'client']);
  assert.deepEqual([whole(parts, 'base'), whole(parts, 'server'), whole(parts, 'client')], [BASE, s, c]);
  const m = join(parts);
  assert.equal(m, '大家好。今天聊三件事。第一件很简单。第二件有点难。最后总结一下。记得点赞。\n');
  assert.deepEqual(missing(parts, m), []);
});

test('两边都改了同一句：不自动拼；删了一句和加了一句互不影响', () => {
  assert.equal(join(compare(BASE, BASE.replace('第二件有点难', '第二件很难'), BASE.replace('第二件有点难', '第二件不难'))), null);
  const m = join(compare(BASE, BASE.replace('第一件很简单。', ''), `${BASE}再见。`));
  assert.equal(m, `${BASE.replace('第一件很简单。', '')}再见。`);
  assert.equal(join(compare(BASE, BASE.replace('大家好', '各位好'), BASE.replace('大家好', '各位好'))), BASE.replace('大家好', '各位好'));
  assert.equal(join(compare('', '', '新写的')), '新写的');
});

test('挨着的两句各改了一句：直接拼；同一句两边都改、一边删了另一边改：不拼', () => {
  const b = '一。二。三。';
  assert.equal(join(compare(b, '一改。二。三。', '一。二改。三。')), '一改。二改。三。');
  assert.equal(join(compare(b, '一。二改。三。', '一改。二。三。')), '一改。二改。三。');
  assert.equal(join(compare(b, '一。加。二改。三。', '一改。二。三。')), '一改。加。二改。三。');
  assert.equal(join(compare(b, '一。三。', '一。二改。三。')), null);
});

test('合并稿漏了哪边的改动：点得出来；说明过的不算', () => {
  const s = BASE.replace('第二件有点难', '第二件很难'), c = BASE.replace('第二件有点难', '第二件不难').replace('大家好', '各位好');
  const parts = compare(BASE, s, c), merged = BASE.replace('第二件有点难', '第二件很难');
  assert.deepEqual(missing(parts, merged).map(x => [x.side, x.how, x.text]), [['client', 'gone', '各位好。'], ['client', 'back', '大家好。'], ['client', 'gone', '第二件不难。']]);
  assert.deepEqual(missing(parts, merged.replace('大家好', '各位好'), [{ text: '第二件不难。', why: '跟电脑版矛盾，用户定了用电脑版' }]), []);
  const cut = compare(BASE, BASE.replace('第一件很简单。', ''), `${BASE}再见。`);
  assert.deepEqual(missing(cut, `${BASE}再见。`).map(x => x.how), ['back']);
});

test('长稿也比得动', () => {
  const long = Array.from({ length: 6000 }, (_, i) => `第${i}句。`).join('');
  const parts = compare(long, long.replace('第10句。', '改了十。'), long.replace('第5000句。', '改了五千。'));
  assert.deepEqual(kinds(parts), ['server', 'client']);
  assert.equal(units(long).length, 6000);
});

test('英文句点按句拆分并自动合稿；小数、版本号、域名不误拆断', () => {
  const base = 'Hello everyone. Today we cover three topics. First is simple. Last is summary.';
  const s = base.replace('Today we cover three topics.', 'Today we discuss three topics.');
  const c = base.replace('Last is summary.', 'Last is a quick summary. Thanks for watching.');
  const parts = compare(base, s, c);
  assert.deepEqual(kinds(parts), ['server', 'client']);
  assert.deepEqual([whole(parts, 'base'), whole(parts, 'server'), whole(parts, 'client')], [base, s, c]);
  const m = join(parts);
  assert.equal(m, 'Hello everyone. Today we discuss three topics. First is simple. Last is a quick summary. Thanks for watching.');
  assert.deepEqual(missing(parts, m), []);

  const tricky = 'Pi is 3.14 in math. Release v1.2 is live at example.com today. He said "done." Next.';
  const got = units(tricky);
  assert.equal(got.join(''), tricky);
  assert.deepEqual(got, [
    'Pi is 3.14 in math.',
    ' Release v1.2 is live at example.com today.',
    ' He said "done."',
    ' Next.',
  ]);
});

test('版本号可以出现在英文句末，下一句仍可独立合并', () => {
  const base = 'Release 2.0. Work starts Monday.';
  assert.deepEqual(units(base), ['Release 2.0.', ' Work starts Monday.']);
  const server = base.replace('2.0', '2.1');
  const client = base.replace('Monday', 'Tuesday');
  assert.equal(join(compare(base, server, client)), 'Release 2.1. Work starts Tuesday.');
});
