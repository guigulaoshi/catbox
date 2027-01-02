// 测试收尾删临时目录：还有人在往里写时重试到删掉（test/_tmp.mjs，模板自带的那两份一样），被测代码自己的删法不替它兜
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('测试文件删目录带上重试，别的文件照原样', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-tmp-clean-'));
  try {
    // 先换掉真的 rm、记下收到的选项，再载 _tmp.mjs：它包的就是这一份（跑整批时 NODE_OPTIONS 会先载一遍，去掉）
    const spy = path.join(dir, 'spy.mjs'), body = "import { rm } from 'node:fs/promises'; import { rmSync } from 'node:fs'; export const go = async () => { await rm('x', { recursive: true }); rmSync('x', { recursive: true }); await rm('x'); };";
    writeFileSync(spy, "import fs from 'node:fs'; import fsp from 'node:fs/promises'; globalThis.seen = []; fsp.rm = async (_, o) => { seen.push(o?.maxRetries ?? 0); }; fs.rmSync = (_, o) => { seen.push(o?.maxRetries ?? 0); };");
    mkdirSync(path.join(dir, 't')); writeFileSync(path.join(dir, 't', 'a.test.mjs'), body); writeFileSync(path.join(dir, 't', 'code.mjs'), body);
    const all = ['platform/test/_tmp.mjs', 'templates/vibecut/test/_tmp.mjs', 'templates/media/media/test/_tmp.mjs'].filter(f => existsSync(path.join(root, f)));
    assert.ok(all.length);
    for (const f of all) {
      const at = x => pathToFileURL(x).href, run = `await import(${JSON.stringify(at(spy))}); await import(${JSON.stringify(at(path.join(root, f)))}); for (const m of ['a.test.mjs', 'code.mjs']) await (await import(${JSON.stringify(at(path.join(dir, 't')))} + '/' + m)).go(); process.stderr.write('SEEN' + JSON.stringify(seen) + '\\n'); process.stdout.write('SEEN' + JSON.stringify(seen) + '\\n');`;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', run], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, NODE_OPTIONS: '' } });
      assert.match(out, /SEEN\[20,20,0,0,0,0\]/, f);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
