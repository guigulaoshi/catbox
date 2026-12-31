// 第三方代码原样放着：每个 vendor 目录有 UPSTREAM.md 写明来源、版本和校验码，内容跟校验码对得上；导出仓库的 THIRD_PARTY_NOTICES.md 里都列着
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..'), skip = !existsSync(path.join(root, '.git')) && '不是 Git 仓库';
const files = skip ? [] : execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', 'platform', 'templates'], { encoding: 'utf8' }).split('\0').filter(f => /\/vendor\//.test(f) && existsSync(path.join(root, f)));
const sum = f => { const b = readFileSync(path.join(root, f)); return createHash('sha256').update(/\.(woff2?|ttf|png)$/.test(f) ? b : b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1').digest('hex'); };

test('第三方代码没被改过，来源、版本、校验码都写着', { skip }, () => {
  const dirs = new Map();
  for (const f of files) { const [, dir, rest] = f.match(/^(.*?\/vendor)\/(.*)$/); dirs.set(dir, [...(dirs.get(dir) || []), rest]); }
  assert.ok(dirs.size >= 2);
  for (const [dir, list] of dirs) {
    assert.ok(list.includes('UPSTREAM.md'), `${dir} 缺 UPSTREAM.md`);
    const said = new Map([...readFileSync(path.join(root, dir, 'UPSTREAM.md'), 'utf8').matchAll(/^([0-9a-f]{64}) {2}(\S+)\r?$/gm)].map(m => [m[2], m[1]]));
    assert.deepEqual(list.filter(f => f !== 'UPSTREAM.md' && said.get(f) !== sum(`${dir}/${f}`)), [], `${dir}：跟 UPSTREAM.md 的校验码对不上（改过，或换了版本没更新）`);
    assert.deepEqual([...said.keys()].filter(f => !list.includes(f)), [], `${dir}：校验码里的文件不在了`);
  }
});

test('平台带着的第三方代码都列在导出仓库的 THIRD_PARTY_NOTICES.md 里', { skip }, () => {
  // 导出的仓库里就在根目录
  const from = path.join(root, 'platform/oss/root');
  const notes = readFileSync(path.join(existsSync(from) ? from : root, 'THIRD_PARTY_NOTICES.md'), 'utf8').toLowerCase();
  const names = [...readFileSync(path.join(root, 'platform/web/vendor/UPSTREAM.md'), 'utf8').matchAll(/^\| ([\w.-]+) \| \d/gm)].map(m => m[1].toLowerCase());
  assert.ok(names.length >= 3);
  for (const n of [...names, 'xterm.js']) assert.ok(notes.includes(`[${n}]`), n);
});
