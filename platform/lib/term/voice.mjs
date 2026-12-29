// 离线语音转文字：优先用本机按需常驻的 Qwen3-ASR（MLX，中英混说准确率高、空闲自动释放内存），未安装或出错时自动回退到 whisper-cli。
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCommand, killTree, venvPython, withPath } from '../os.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(here, 'qwen3-asr-worker.py');
const VOICE_IDLE_MS = 15 * 60e3;
// 一次转写从收完录音算起的总时限：对话页传完后等 90 秒就放弃，这里要先出结果。Qwen 最多用到 VOICE_QWEN_MS，剩下的留给回退的 whisper
export const VOICE_TOTAL_MS = 80e3;
const VOICE_QWEN_MS = 50e3;
// 等 p，signal 先断就不等了
const orAbort = (p, signal) => (signal ? new Promise((resolve, reject) => {
  const off = () => reject(signal.reason);
  if (signal.aborted) { p.catch(() => {}); return off(); }
  signal.addEventListener('abort', off, { once: true });
  p.then(resolve, reject).finally(() => signal.removeEventListener('abort', off));
}) : p);

const toolDirs = name => [
  path.resolve(here, '../../../tools', name),
  path.join(homedir(), 'CatBox/tools', name),
  path.join(homedir(), '.catbox/tools', name),
];

export function findWhisperModel(dirs = toolDirs('whisper-ggml')) {
  for (const d of dirs) {
    const pref = path.join(d, 'ggml-large-v3-turbo-q5_0.bin');
    if (existsSync(pref)) return pref;
  }
  return '';
}

// 命令行跟模型装在一起的（Windows、Linux 由平台下的）用那份，没有就用系统装的
export function whisperCli(model) {
  const bin = path.join(path.dirname(model), 'bin');
  return ['whisper-cli.exe', 'whisper-cli'].map(n => path.join(bin, n)).find(f => existsSync(f)) || 'whisper-cli';
}
// 缺的工具（工具清单里的编号）跟着错误带出去，对话页据此给「安装」
const lacking = (message, need) => Object.assign(new Error(message), { userMessage: true, need });

export function findQwen3Asr(dirs = toolDirs('qwen3-asr')) {
  for (const d of dirs) {
    const py = venvPython(path.join(d, '.venv'));
    const model = path.join(d, 'model');
    if (existsSync(py) && existsSync(path.join(model, 'config.json'))) return { python: py, model };
  }
  return null;
}

export function createQwen3AsrWorker({ python, model, script = WORKER, idleMs = VOICE_IDLE_MS, startTimeoutMs = 45e3, reqTimeoutMs = 60e3, env = process.env }) {
  let child = null, readyPromise = null, buf = '', idleTimer = null;
  let waiting = null;
  let queue = Promise.resolve(), pending = 0;

  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  const armIdle = () => {
    clearIdle();
    if (idleMs > 0) {
      idleTimer = setTimeout(() => close(), idleMs);
      idleTimer.unref?.();
    }
  };

  function reset(err) {
    clearIdle();
    const p = child;
    child = null;
    readyPromise = null;
    buf = '';
    if (waiting) {
      const w = waiting;
      waiting = null;
      clearTimeout(w.timer);
      w.reject(err || new Error('qwen3-asr worker exited'));
    }
    if (p?.pid) {
      try { killTree(p.pid); } catch { try { p.kill(); } catch { /* 已退出 */ } }
    }
  }

  function close() { reset(new Error('qwen3-asr worker closed')); }

  function onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!waiting) return;
    const w = waiting;
    waiting = null;
    clearTimeout(w.timer);
    if (msg.error) w.reject(new Error(String(msg.error)));
    else w.resolve(msg);
  }

  function ensureStarted() {
    if (child && readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(python, [script, model], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      } catch (e) {
        readyPromise = null;
        return reject(e);
      }
      child = proc;
      buf = '';
      let stderr = '';
      const timer = setTimeout(() => reset(new Error('qwen3-asr start timeout')), startTimeoutMs);
      waiting = {
        timer,
        resolve: msg => {
          if (msg.ready) resolve();
          else { reset(new Error('qwen3-asr missing ready')); reject(new Error('qwen3-asr missing ready')); }
        },
        reject: err => { reset(err); reject(err); },
      };
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', d => { stderr = (stderr + String(d)).slice(-2000); });
      proc.stdin.on('error', () => {});   // 它刚好退了：由 exit 收拾
      proc.stdout.setEncoding('utf8');
      // 只认现在这个进程的动静：收掉的旧进程迟到的输出、退出不能算到新起的头上
      proc.stdout.on('data', chunk => {
        if (child !== proc) return;
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) onLine(line);
        }
      });
      proc.on('error', err => { if (child === proc) reset(err); });
      proc.on('exit', code => { if (child === proc) reset(new Error(`qwen3-asr exited (${code})${stderr ? `: ${stderr.trim().slice(-200)}` : ''}`)); });
    });
    return readyPromise;
  }

  // signal 断了：排着的不做了；正在起的让它起完，给下一条用；正在识别的收掉进程（它一次只做一条，不收就一直占着）
  function transcribe(wav, { signal } = {}) {
    const task = queue.then(async () => {
      signal?.throwIfAborted();
      clearIdle();
      try {
        await orAbort(ensureStarted(), signal);
        const res = await new Promise((resolve, reject) => {
          if (!child?.stdin?.writable) return reject(new Error('qwen3-asr stdin not writable'));
          const stop = () => reset(signal.reason);
          const off = fn => v => { signal?.removeEventListener('abort', stop); fn(v); };
          const timer = setTimeout(() => reset(new Error('qwen3-asr timeout')), reqTimeoutMs);
          waiting = { timer, resolve: off(resolve), reject: off(reject) };
          signal?.addEventListener('abort', stop, { once: true });
          child.stdin.write(JSON.stringify({ wav }) + '\n');
        });
        return String(res.text || '').replace(/\s+/g, ' ').trim();
      } finally { if (child) armIdle(); }
    });
    pending++;
    const over = () => { pending--; };
    queue = task.then(over, over);
    return orAbort(task, signal);
  }

  return { transcribe, close, pid: () => child?.pid || 0, busy: () => pending > 0 };
}

export function createVoiceTranscriber({ env = () => process.env, findQwen3 = findQwen3Asr, findWhisper = findWhisperModel, hasFfmpeg = e => !!findCommand('ffmpeg', withPath(e)), runFile, idleMs = VOICE_IDLE_MS, totalMs = VOICE_TOTAL_MS, qwenMs = VOICE_QWEN_MS, workerFactory = createQwen3AsrWorker } = {}) {
  const execRun = runFile || ((cmd, args, opts = {}) => new Promise((resolve, reject) => {
    execFile(cmd, args, { env: env(), timeout: 60000, maxBuffer: 8 << 20, windowsHide: true, ...opts }, (err, stdout, stderr) => (
      err ? reject(new Error((stderr || err.message || '').trim() || err.message)) : resolve(String(stdout || ''))
    ));
  }));

  let worker = null, workerKey = '', peeking = false;
  const close = () => { if (worker) { worker.close(); worker = null; workerKey = ''; } };

  // 边说边认（正在说的那段先认一遍）：只用常驻的 Qwen，它在忙就跳过、不排队，出错不回退；whisper 每次都要重新载入，不拿来边说边认。
  // 回 { text } 或 { skip: 'none' | 'busy' | 'failed' }。对方断开也让它做完：中途收掉进程，下一次又要重新载入
  async function partial(bytes, mime = '') {
    if (!findQwen3()) return { skip: 'none' };
    if (peeking || worker?.busy?.()) return { skip: 'busy' };
    peeking = true;
    try { return { text: await transcribe(bytes, mime, { qwenOnly: true, limitMs: Math.min(25e3, totalMs) }) }; } catch (e) { return { skip: e?.code === 'busy' || e?.message === 'busy' ? 'busy' : 'failed' }; } finally { peeking = false; }
  }

  // gone：对方断开了，没做完的都停下；since：请求什么时候来的
  async function transcribe(bytes, mime = '', { signal: gone = null, since = Date.now(), qwenOnly = false, limitMs = totalMs } = {}) {
    const cap = Math.min(totalMs, limitMs);
    const left = ms => AbortSignal.timeout(Math.max(0, Math.round(since + ms - Date.now())));
    const either = s => (gone ? AbortSignal.any([gone, s]) : s);
    const signal = either(left(cap));
    const qwen = findQwen3();
    const whisper = qwenOnly ? '' : findWhisper();
    if (!qwen && !whisper) throw lacking('电脑上还没装语音识别', ['whisper-ggml', ...(hasFfmpeg(env()) ? [] : ['ffmpeg'])]);

    const tag = randomBytes(6).toString('hex');
    const ext = /mp4|m4a/.test(mime) ? '.m4a' : /ogg/.test(mime) ? '.ogg' : /wav/.test(mime) ? '.wav' : '.webm';
    const raw = path.join(tmpdir(), `catbox-voice-${tag}${ext}`), wav = path.join(tmpdir(), `catbox-voice-${tag}-16k.wav`);
    try {
      await writeFile(raw, bytes);
      try {
        await execRun('ffmpeg', ['-y', '-i', raw, '-ar', '16000', '-ac', '1', '-f', 'wav', wav], { signal });
      } catch (e) {
        console.error(`语音转码失败：${e?.message || e}`);
        if (/ENOENT/i.test(String(e?.message || ''))) throw lacking('没装 ffmpeg，转不了语音', ['ffmpeg']);
        throw Object.assign(new Error('音频格式不对，转不了文字'), { userMessage: true });
      }
      if (qwen) {
        try {
          const key = `${qwen.python}\0${qwen.model}`;
          if (!worker || workerKey !== key) {
            close();
            worker = workerFactory({ python: qwen.python, model: qwen.model, idleMs, env: env() });
            workerKey = key;
          }
          if (qwenOnly && worker?.busy?.()) throw Object.assign(new Error('busy'), { code: 'busy' });
          return await worker.transcribe(wav, { signal: whisper ? either(left(Math.min(qwenMs, cap))) : signal });
        } catch (e) {
          gone?.throwIfAborted();
          if (qwenOnly && e?.code === 'busy') throw e;
          // 坏掉的进程 worker 自己会收、下次重起；一条音频不行不动大家共用的进程
          console.error(`Qwen3-ASR 识别失败${whisper ? '，回退 whisper-cli' : ''}：${e?.message || e}`);
          if (!whisper) throw Object.assign(new Error('语音识别失败，请重试'), { userMessage: true });
        }
      }
      try {
        const out = await execRun(whisperCli(whisper), ['-m', whisper, '-l', 'zh', '-nt', '-np', '--prompt', '以下是中文和英文混合的日常工作对话。', '-f', wav], { signal });
        return out.split('\n').map(s => s.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      } catch (e) {
        console.error(`语音识别失败：${e?.message || e}`);
        if (/ENOENT/i.test(String(e?.message || ''))) throw lacking('没装 whisper-cli，转不了语音', ['whisper-ggml']);
        throw Object.assign(new Error('语音识别失败，请重试'), { userMessage: true });
      }
    } finally {
      await rm(raw, { force: true }).catch(() => {});
      await rm(wav, { force: true }).catch(() => {});
    }
  }

  return { transcribe, partial, close };
}
