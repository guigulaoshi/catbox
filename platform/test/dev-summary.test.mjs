// 开发页测试卡片单位：提交档按用例数（通过/失败），推送档和导出档按步数（步通过/步失败），中英文都对得上
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { tierBarMark, tierResultLabel } from '../tabs/dev/summary.js';

test('推送档与导出档按「步」标注通过和失败，提交档保持条数写法', () => {
  assert.equal(tierResultLabel('commit', { ok: true, pass: 1521, fail: 0 }), '1521 通过');
  assert.equal(tierResultLabel('commit', { ok: false, pass: 1520, fail: 1 }), '1 失败');
  assert.equal(tierResultLabel('push', { ok: true, pass: 10, fail: 0 }), '10 步通过');
  assert.equal(tierResultLabel('push', { ok: false, pass: 9, fail: 1 }), '1 步失败');
  assert.equal(tierResultLabel('export', { ok: true, pass: 9, fail: 0 }), '9 步通过');
  assert.equal(tierBarMark('commit', { ok: true, pass: 1521 }), '1521 ✓');
  assert.equal(tierBarMark('push', { ok: true, pass: 10 }), '10 步 ✓');
  assert.equal(tierBarMark('push', { ok: false, fail: 1 }), '1 步 ✗');
});

test('i18n.js 正确翻译「步通过 / 步失败 / 步 ✓」单复数', () => {
  const code = readFileSync(path.join(import.meta.dirname, '..', 'web', 'i18n.js'), 'utf8');
  const box = {
    window: {},
    document: { documentElement: { lang: 'zh-CN' }, addEventListener() {}, body: null },
    location: { search: '?lang=en' },
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {},
    alert() {},
    confirm() {},
    navigator: { language: 'en-US' },
    URLSearchParams,
    MutationObserver: class { observe() {} disconnect() {} },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
  };
  box.window = box;
  vm.runInNewContext(code, box);
  assert.equal(box.catboxT('10 步通过'), '10 steps passed');
  assert.equal(box.catboxT('1 步通过'), '1 step passed');
  assert.equal(box.catboxT('1 步失败'), '1 step failed');
  assert.equal(box.catboxT('2 步失败'), '2 steps failed');
  assert.equal(box.catboxT('10 步 ✓'), '10 steps ✓');
  assert.equal(box.catboxT('1 步 ✗'), '1 step ✗');
});
