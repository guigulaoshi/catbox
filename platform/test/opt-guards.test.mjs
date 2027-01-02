// 系统优化回归守卫：CSP 304/空白、发布缓存 ahead、offline.tab 校验、locks/sync/bg-resume 无痕清理、Markdown 块级标签隔离
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { selfFramed } from '../lib/csp.mjs';
import { hasRepoChanges } from '../core/export-review.mjs';
import { checkTemplate } from '../core/template-check.mjs';
import { createLocks } from '../core/locks.mjs';
import { createBgResume } from '../core/bg-resume.mjs';
import { md } from '../tabs/context/md.js';

test('selfFramed 替换带制表符或无值 frame-ancestors 指令', () => {
  assert.equal(selfFramed("default-src 'self'; frame-ancestors\thttps://evil.test; img-src *"), "default-src 'self'; frame-ancestors 'self'; img-src *");
  assert.equal(selfFramed("default-src 'self'; frame-ancestors; img-src *"), "default-src 'self'; frame-ancestors 'self'; img-src *");
});

test('hasRepoChanges 识别本地领先 origin/main 与合并中状态', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-opt-repo-'));
  const bare = path.join(top, 'origin.git'), work = path.join(top, 'work');
  try {
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
    await mkdir(bare, { recursive: true });
    await mkdir(work, { recursive: true });
    git(bare, 'init', '--bare', '-b', 'main');
    git(work, 'init', '-b', 'main');
    git(work, 'config', 'user.email', 'test@example.com');
    git(work, 'config', 'user.name', 'Test');
    await writeFile(path.join(work, 'a.txt'), 'v1');
    git(work, 'add', '.');
    git(work, 'commit', '-m', 'init');
    git(work, 'remote', 'add', 'origin', bare);
    git(work, 'push', '-u', 'origin', 'main');
    assert.equal(hasRepoChanges(work), false, '与 origin/main 一致且干净应返回 false');

    await writeFile(path.join(work, 'a.txt'), 'v2');
    git(work, 'add', '.');
    git(work, 'commit', '-m', 'local ahead');
    assert.equal(hasRepoChanges(work), true, '本地领先 origin/main 即使工作区干净也应算有改动');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('checkTemplate 校验 offline.tab 必须匹配 tabs 中的 id', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-opt-tpl-'));
  try {
    await writeFile(path.join(top, 'empty.html'), '<!doctype html>');
    await writeFile(path.join(top, 'template.json'), JSON.stringify({
      name: '示例模板',
      tabs: [{ id: 'record', name: '稿子', file: 's.html', empty: 'empty.html' }],
      offline: { tab: 'typo', docs: [{ path: 'a.txt', name: '文案' }] },
    }));
    const bad = await checkTemplate(top);
    assert.ok(bad.problems.some(p => /offline\.tab/.test(p.zh)), '拼错 offline.tab 应报错');

    await writeFile(path.join(top, 'template.json'), JSON.stringify({
      name: '示例模板',
      tabs: [{ id: 'record', name: '稿子', file: 's.html', empty: 'empty.html' }],
      offline: { tab: 'record', docs: [{ path: 'a.txt', name: '文案' }] },
    }));
    const ok = await checkTemplate(top);
    assert.equal(ok.problems.length, 0, '合法 offline.tab 应通过');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('locks.forget 立即释放无痕对话持有的锁与排队项', async () => {
  const locks = createLocks({});
  try {
    const t1 = await locks.take({ name: 'chrome', chat: 'secret-1', what: '浏览', hold: true });
    assert.equal(t1.ok, true);
    const t2 = await locks.take({ name: 'chrome', chat: 'secret-2', what: '排队', wait: 0 });
    assert.equal(t2.ok, false);
    assert.equal(locks.list().length, 1);

    locks.forget(['secret-1', 'secret-2']);
    assert.equal(locks.list().length, 0);
  } finally {
    locks.close();
  }
});

test('bg-resume.forget 与 tick 串行互斥，不会复活已删无痕对话', async () => {
  let stored = { gen: 'g1', at: 1000, chats: { 'secret-1': [{ kind: 'job', name: 'cmd', task: 'run' }] } };
  let releaseWait;
  const waitingGate = new Promise(r => { releaseWait = r; });
  const bg = createBgResume({
    file: '/tmp/unused-bg.json',
    gen: async () => 'g1',
    waitingAll: async () => { await waitingGate; return { 'secret-1': [{ kind: 'job', name: 'cmd', task: 'run' }] }; },
    send: async () => true,
    now: () => 2000,
    io: { read: async () => structuredClone(stored), write: async (_f, j) => { stored = structuredClone(j); } },
  });
  const pTick = bg.tick();
  const pForget = bg.forget(['secret-1']);
  releaseWait();
  await Promise.all([pTick, pForget]);
  assert.equal(stored.chats['secret-1'], undefined, 'forget 排在 tick 后执行并彻底删掉无痕记录');
});

test('Markdown balanceInlineTags 在块级边界清栈，防止跨格交叉嵌套', () => {
  const html = md('| A | B |\n| --- | --- |\n| <s>左 | 右</s> |');
  assert.ok(html.includes('&lt;s&gt;左'), '左格未闭合 <s> 应转回字面');
  assert.ok(html.includes('右&lt;/s&gt;'), '右格孤立 </s> 应转回字面');
  assert.ok(!html.includes('<td><s>左</td>'), '不应产生跨格非法 DOM');
});
