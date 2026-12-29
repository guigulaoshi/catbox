// 装语音识别：第一个地址连不上换下一个；断了接着下；下来的不对就扔掉、说明原因；编好的命令行连动态库一起放好
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installWhisper } from '../bin/install-whisper.mjs';
import { whisperCli } from '../lib/term/voice.mjs';
import { tarCommand } from '../lib/os.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');

test('装语音识别：换地址、续传、核对、解包', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cbx-whisper-'));
  const model = Buffer.alloc(300000, 'model'), dir = path.join(top, 'tools', 'whisper-ggml');
  await mkdir(path.join(top, 'src', 'Release'), { recursive: true });
  await writeFile(path.join(top, 'src', 'Release', 'whisper-cli'), 'cli'); await writeFile(path.join(top, 'src', 'Release', 'lib.so'), 'lib');
  execFileSync(tarCommand(), ['-czf', path.join(top, 'cli.tar.gz'), '-C', path.join(top, 'src'), 'Release']);
  const pack = await readFile(path.join(top, 'cli.tar.gz')), ranges = [];
  const srv = http.createServer((req, res) => {
    if (req.url === '/blocked') { res.writeHead(403); return res.end(); }
    if (req.url === '/wrong') return res.end('不是模型');
    if (req.url === '/cli.tar.gz') return res.end(pack);
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range || '')?.[1] || 0);
    ranges.push(from);
    res.writeHead(from ? 206 : 200, { 'Content-Length': model.length - from, ...(from ? { 'Content-Range': `bytes ${from}-${model.length - 1}/${model.length}` } : {}) });
    res.end(model.subarray(from));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const at = p => `http://127.0.0.1:${srv.address().port}/${p}`;
  const file = urls => ({ name: 'm.bin', size: model.length, sha256: sha(model), urls: urls.map(at) });
  const clis = { fake: { name: 'cli.tar.gz', size: pack.length, sha256: sha(pack) } };
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'm.bin.part'), model.subarray(0, 100000));   // 上次断在这里
    await installWhisper(dir, { os: 'fake', cli: '', model: file(['blocked', 'model']), clis, base: at('') });
    assert.deepEqual(ranges, [100000], '第一个地址不行换下一个，从断的地方接着下');
    assert.deepEqual(await readFile(path.join(dir, 'm.bin')), model);
    assert.ok(existsSync(path.join(dir, 'bin', 'lib.so')), '动态库跟着命令行');
    assert.equal(whisperCli(path.join(dir, 'm.bin')), path.join(dir, 'bin', 'whisper-cli'), '转写时用装在一起的那份');
    assert.deepEqual((await readdir(dir)).sort(), ['bin', 'm.bin'], '不留半成品');
    const other = path.join(top, 'other');
    await assert.rejects(installWhisper(other, { os: 'fake', cli: '/usr/bin/whisper-cli', model: file(['wrong']), clis, base: at('') }), /没下成/);
    assert.deepEqual(await readdir(other), [], '下错的扔掉；系统里有命令行就不另下');
  } finally { srv.closeAllConnections?.(); srv.close(); await rm(top, { recursive: true, force: true }); }
});
