// 离线语音转文字（lib/term/voice.mjs）：优先按需常驻 Qwen3-ASR、空闲自动释放、出错回退 whisper-cli
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { VOICE_TOTAL_MS, createQwen3AsrWorker, createVoiceTranscriber } from '../lib/term/voice.mjs';
import { createTerm } from '../lib/term/service.mjs';

const FAKE_WORKER = `
import readline from 'node:readline';
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const req = JSON.parse(line);
  if (req.wav.includes('boom')) {
    process.stdout.write(JSON.stringify({ error: 'mock crash' }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({ text: 'pid:' + process.pid + ' ' + req.wav.slice(-8) }) + '\\n');
});
`;

test('Qwen3-ASR 常驻 worker：懒启动、连续请求复用同一进程、空闲自动退出、close 立刻回收', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cb-qwen3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'worker.mjs');
  writeFileSync(script, FAKE_WORKER);

  const w = createQwen3AsrWorker({ python: process.execPath, model: dir, script, idleMs: 120 });
  try {
    assert.equal(w.pid(), 0, '未调用前不启动进程');
    const a = await w.transcribe('/tmp/a1.wav');
    const pid1 = w.pid();
    assert.ok(pid1 > 0);
    assert.match(a, new RegExp(`^pid:${pid1} `));
    const b = await w.transcribe('/tmp/b2.wav');
    assert.equal(w.pid(), pid1, '连续请求复用同一常驻进程');
    assert.match(b, new RegExp(`^pid:${pid1} `));
    // 等空闲回收
    const deadline = Date.now() + 2000;
    while (w.pid() !== 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    assert.equal(w.pid(), 0, '空闲超时自动退出释放内存');
    const c = await w.transcribe('/tmp/c3.wav');
    assert.ok(w.pid() > 0 && w.pid() !== pid1, '再来请求自动重新拉起');
    assert.match(c, new RegExp(`^pid:${w.pid()} `));
  } finally {
    w.close();
  }
  assert.equal(w.pid(), 0);
});

test('Qwen3-ASR 常驻 worker：上一个退得慢，不把刚起的新进程一起收掉', { skip: process.platform === 'win32' && 'Windows 上收进程是硬杀，当场就没了' }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cb-qwen3-slow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // 第一个收到退出信号后，等第二个收到请求才退；第二个等第一个退了才回话
  const got = path.join(dir, 'second-asked'), gone = path.join(dir, 'first-gone'), first = path.join(dir, 'first'), script = path.join(dir, 'worker.mjs');
  writeFileSync(script, `
import readline from 'node:readline';
import { existsSync, writeFileSync } from 'node:fs';
const [got, gone, first] = ${JSON.stringify([got, gone, first])};
const when = (f, fn) => { const i = setInterval(() => { if (existsSync(f)) { clearInterval(i); fn(); } }, 5); };
const one = !existsSync(first); if (one) writeFileSync(first, '');
const say = o => process.stdout.write(JSON.stringify(o) + '\\n');
if (one) process.on('SIGTERM', () => when(got, () => process.exit(0)));
if (one) process.on('exit', () => writeFileSync(gone, ''));
say({ ready: true });
readline.createInterface({ input: process.stdin }).on('line', () => { if (one) return say({ text: '一' }); writeFileSync(got, ''); when(gone, () => setTimeout(() => say({ text: '二' }), 50)); });
if (one) setInterval(() => {}, 1000);
`);
  const w = createQwen3AsrWorker({ python: process.execPath, model: dir, script, idleMs: 60000 });
  try {
    assert.equal(await w.transcribe('/tmp/a.wav'), '一');
    w.close();
    assert.equal(await w.transcribe('/tmp/b.wav'), '二');
  } finally { w.close(); }
});

test('语音转写器：优先走 Qwen3-ASR，出错自动回退 whisper-cli，未装 Qwen3 时直走 whisper-cli', async () => {
  const calls = [];
  const fakeRun = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === 'ffmpeg') return '';
    if (cmd === 'whisper-cli') return 'fallback whisper text';
    throw new Error('unexpected ' + cmd);
  };

  let failQwen = false;
  const v = createVoiceTranscriber({
    findQwen3: () => ({ python: 'py', model: 'm' }),
    findWhisper: () => '/m/whisper.bin',
    runFile: fakeRun,
    workerFactory: () => ({
      transcribe: async () => { if (failQwen) throw new Error('boom'); return 'Qwen3 Muse Grok'; },
      close: () => {},
    }),
  });
  try {
    assert.equal(await v.transcribe(Buffer.from('audio'), 'audio/webm'), 'Qwen3 Muse Grok');
    assert.deepEqual(calls, ['ffmpeg'], '走 Qwen3 时不调 whisper-cli');

    failQwen = true;
    assert.equal(await v.transcribe(Buffer.from('audio'), 'audio/webm'), 'fallback whisper text');
    assert.deepEqual(calls, ['ffmpeg', 'ffmpeg', 'whisper-cli'], 'Qwen3 异常时无缝回退 whisper-cli');
  } finally {
    v.close();
  }

  const calls2 = [];
  const v2 = createVoiceTranscriber({
    findQwen3: () => null,
    findWhisper: () => '/m/whisper.bin',
    runFile: async cmd => { calls2.push(cmd); return cmd === 'whisper-cli' ? 'only whisper' : ''; },
  });
  try {
    assert.equal(await v2.transcribe(Buffer.from('audio'), 'audio/webm'), 'only whisper');
    assert.deepEqual(calls2, ['ffmpeg', 'whisper-cli']);
  } finally {
    v2.close();
  }
});

// 假 worker：slow 不回；bad 回出错；收到 SIGTERM 磨蹭一会儿才退；中文分两半吐，切在一个字中间
const STUBBORN = `
import { existsSync } from 'node:fs';
import readline from 'node:readline';
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 60));
const out = o => process.stdout.write(typeof o === 'string' ? o : JSON.stringify(o) + '\\n');
const ready = setInterval(() => { if (existsSync(process.argv[2] + '/hold')) return; clearInterval(ready); out({ ready: true }); }, 5);
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { wav } = JSON.parse(line);
  if (wav.includes('slow')) return;
  if (wav.includes('bad')) return out({ error: 'bad wav' });
  if (!wav.includes('split')) return out({ text: 'pid:' + process.pid });
  const b = Buffer.from('{"text":"你好世界"}\\n');
  process.stdout.write(b.subarray(0, 13), () => setImmediate(() => setTimeout(() => process.stdout.write(b.subarray(13)), 20)));
});
`;
const stubborn = () => { const dir = mkdtempSync(path.join(tmpdir(), 'cb-qwen3-s-')); const script = path.join(dir, 'w.mjs'); writeFileSync(script, STUBBORN); return { dir, script, python: process.execPath, model: dir }; };
const until = async (ok, what) => { for (const end = Date.now() + 5000; !ok();) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 5)); } };

test('Qwen3-ASR：旧进程迟到的退出不打掉新起的；一条出错不收进程；中文断在半个字也不乱码', async t => {
  const o = stubborn(), w = createQwen3AsrWorker({ ...o, reqTimeoutMs: 200 });
  t.after(() => { w.close(); rmSync(o.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const got = await Promise.allSettled([w.transcribe('slow'), w.transcribe('b'), w.transcribe('c')]);
  assert.match(got[0].reason.message, /timeout/);
  assert.match(got[1].value, /^pid:/); assert.equal(got[1].value, got[2].value, '排着的在新进程里照常做完');
  const pid = w.pid();
  await assert.rejects(w.transcribe('bad'), /bad wav/);
  assert.equal(await w.transcribe('d'), `pid:${pid}`, '出错的那条不影响进程');
  assert.equal(await w.transcribe('split'), '你好世界');
  w.close();
  assert.match(await w.transcribe('e'), /^pid:/, '收掉后马上再用');
});

test('Qwen3-ASR：对方断开就停：排着的不做，正在识别的收掉进程，还在起的留给下一条', async t => {
  const o = stubborn(), w = createQwen3AsrWorker(o), cut = () => new AbortController();
  t.after(() => { w.close(); rmSync(o.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  writeFileSync(path.join(o.dir, 'hold'), '');
  const a = cut(), first = w.transcribe('a', { signal: a.signal });
  await until(() => w.pid(), '开始起'); const pid = w.pid();
  a.abort(); await assert.rejects(first);
  rmSync(path.join(o.dir, 'hold'));
  assert.equal(await w.transcribe('b'), `pid:${pid}`, '起到一半的进程接着用');
  const b = cut(), c = cut(), slow = w.transcribe('slow', { signal: b.signal }), queued = w.transcribe('slow2', { signal: c.signal });
  c.abort(); await assert.rejects(queued);
  assert.equal(w.pid(), pid, '排着的断开不动进程');
  b.abort(); await assert.rejects(slow);
  assert.notEqual(await w.transcribe('c'), `pid:${pid}`);
});

test('语音转写器：并发里一条坏音频只有它自己回退；Qwen 到时限就回退，总时限在对话页放弃之前；对方断开不再回退', async t => {
  const o = stubborn(); let name = 'x', q;
  const calls = [], run = async (cmd, a, opts) => { calls.push(cmd); if (cmd === 'whisper-cli') assert.ok(opts.signal instanceof AbortSignal); return cmd === 'whisper-cli' ? 'W' : ''; };
  const make = more => createVoiceTranscriber({ findQwen3: () => o, findWhisper: () => '/m/w.bin', runFile: run, workerFactory: x => { const w = createQwen3AsrWorker({ ...x, script: o.script }); return { ...w, transcribe: (wav, s) => w.transcribe(name, s) }; }, ...more });
  const v = make(), one = (n, opts) => { const real = name; name = n; return v.transcribe(Buffer.from('a'), 'audio/webm', opts).finally(() => { name = real; }); };
  t.after(() => { q?.close(); v.close(); rmSync(o.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  assert.match(await one('ok'), /^pid:/);
  const pid = await one('ok');
  assert.equal(await one('bad'), 'W');
  assert.equal(await one('ok'), pid, '进程还是那个');
  const gone = new AbortController(), n = calls.length, slow = one('slow', { signal: gone.signal });
  await until(() => calls.length > n, '转码'); gone.abort();
  await assert.rejects(slow);
  assert.ok(!calls.slice(n).includes('whisper-cli'), '没人要了，不再回退');
  assert.ok(VOICE_TOTAL_MS < 90e3);
  name = 'slow';
  q = make({ qwenMs: 300 });
  assert.equal(await q.transcribe(Buffer.from('a'), 'audio/webm'), 'W', '到时限就回退');
});

test('/api/voice：对方断开，转写收到停下的信号', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cb-voice-svc-')); let got = null;
  const svc = await createTerm({ port: 0, runtimeDir: dir, transcribe: (b, m, { signal }) => { got = signal; return new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))); } });
  t.after(async () => { await svc.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const cut = new AbortController();
  const asked = fetch(`http://127.0.0.1:${svc.port}/api/voice?id=x`, { method: 'POST', headers: { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'audio/webm' }, body: Buffer.alloc(300), signal: cut.signal });
  await until(() => got, '开始转写');
  cut.abort(); await assert.rejects(asked);
  await until(() => got.aborted, '停下');
});

test('边说边认：只用常驻的 Qwen，在忙就跳过（转码期间变忙也跳过），出错不回退 whisper；没装 Qwen 说明不会', async () => {
  const ran = []; let busy = false, fail = false, busyDuringFfmpeg = false, entered = 0;
  const make = qwen => createVoiceTranscriber({
    findQwen3: () => (qwen ? { python: 'py', model: 'm' } : null), findWhisper: () => '/m/whisper.bin',
    runFile: async cmd => { ran.push(cmd); if (cmd === 'ffmpeg' && busyDuringFfmpeg) busy = true; return ''; },
    workerFactory: () => ({ transcribe: async () => { entered++; if (fail) throw new Error('boom'); return '半句'; }, busy: () => busy, close: () => {} }),
  });
  const v = make(true);
  assert.deepEqual(await v.partial(Buffer.from('a'), 'audio/webm'), { text: '半句' });
  busy = true; assert.deepEqual(await v.partial(Buffer.from('a'), 'audio/webm'), { skip: 'busy' });
  busy = false; busyDuringFfmpeg = true; const before = entered;
  assert.deepEqual(await v.partial(Buffer.from('a'), 'audio/webm'), { skip: 'busy' });
  assert.equal(entered, before, '转码期间 worker 变忙：不再进 worker.transcribe');
  busy = false; busyDuringFfmpeg = false; fail = true;
  assert.deepEqual(await v.partial(Buffer.from('a'), 'audio/webm'), { skip: 'failed' });
  assert.deepEqual(await make(false).partial(Buffer.from('a'), 'audio/webm'), { skip: 'none' });
  assert.ok(!ran.includes('whisper-cli'));
});

test('电脑上缺语音工具：回话带着缺哪几样（工具清单里都有），对话页据此给安装', async () => {
  const { loadRegistry } = await import('../core/tools.mjs');
  const none = { findQwen3: () => null, findWhisper: () => '' };
  const gone = async cmd => { if (cmd === 'ffmpeg') return ''; throw new Error(`spawn ${cmd} ENOENT`); };
  const cases = [
    [{ ...none, hasFfmpeg: () => true }, ['whisper-ggml']],
    [{ ...none, hasFfmpeg: () => false }, ['whisper-ggml', 'ffmpeg']],
    [{ findQwen3: () => null, findWhisper: () => '/m/w.bin', runFile: async () => { throw new Error('spawn ffmpeg ENOENT'); } }, ['ffmpeg']],
    [{ findQwen3: () => null, findWhisper: () => '/m/w.bin', runFile: gone }, ['whisper-ggml']],
  ];
  for (const [opts, need] of cases) await assert.rejects(createVoiceTranscriber(opts).transcribe(Buffer.from('a')), e => { assert.deepEqual(e.need, need); assert.equal(e.userMessage, true); return true; });
  const ids = loadRegistry().map(t => t.id);
  for (const id of ['whisper-ggml', 'ffmpeg']) assert.ok(ids.includes(id), `${id} 要在 tools.json 里`);
});
