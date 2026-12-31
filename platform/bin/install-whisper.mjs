#!/usr/bin/env node
// 装语音识别（whisper.cpp 的 whisper-cli 和模型）到一个目录：node bin/install-whisper.mjs <目录>
// 命令行：Windows、Linux 下官方编好的放 <目录>/bin；Mac 官方没有编好的，由清单里的 brew 先装，这里只核对。
// 模型：先从 huggingface.co 下，连不上换 hf-mirror.com；断了从断的地方接着下，下完核对 SHA-256，对不上的扔掉。
// 进度每涨 1% 打一行「progress N」，没装上打一行「why 原因」（core/tools.mjs 从日志里读出来显示）。
import '../lib/help.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCommand, osKey, spawnCommand, tarCommand, withPath } from '../lib/os.mjs';
import { renameRetry } from '../lib/portable.mjs';

const MODEL = 'ggml-large-v3-turbo-q5_0.bin';
const HF = `ggerganov/whisper.cpp/resolve/main/${MODEL}`;
export const MODEL_FILE = {
  name: MODEL, size: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
  urls: [`https://huggingface.co/${HF}`, `https://hf-mirror.com/${HF}`],
};
const REL = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/';
const CLI = {
  win: { name: 'whisper-bin-x64.zip', size: 9168428, sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' },
  'linux-x64': { name: 'whisper-bin-ubuntu-x64.tar.gz', size: 10413708, sha256: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd' },
  'linux-arm64': { name: 'whisper-bin-ubuntu-arm64.tar.gz', size: 4623550, sha256: 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef' },
};

const sizeOf = f => { try { return statSync(f).size; } catch { return 0; } };
const run = (bin, args) => new Promise((resolve, reject) => {
  const p = spawnCommand(bin, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, env: withPath() });
  p.on('error', reject); p.on('exit', resolve);
});
async function shaOf(file) {
  const h = createHash('sha256');
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest('hex');
}

// 用系统自带的 curl：认代理设置、能续传。一分钟几乎没动静算断，换下一个地址，各地址轮两遍
export async function download({ urls, size, sha256 }, dest, { say = () => {}, tries = 2 } = {}) {
  const part = `${dest}.part`;
  const tick = setInterval(() => say(Math.min(99, Math.floor(sizeOf(part) / size * 100))), 1000);
  try {
    for (const url of Array(tries).fill(urls).flat()) {
      if (sizeOf(part) >= size) await rm(part, { force: true });
      const code = await run('curl', ['-fL', '-sS', '--connect-timeout', '20', '--speed-limit', '1024', '--speed-time', '60', '-C', '-', '-o', part, url]);
      if (code === 33 || code === 36) await rm(part, { force: true });   // 那边不让续传：下一回从头来
      if (code !== 0) { console.error(`没下成（curl ${code}）：${url}`); continue; }
      if (await shaOf(part) !== sha256) { console.error(`下来的文件不对：${url}`); await rm(part, { force: true }); continue; }
      await renameRetry(part, dest);
      return true;
    }
    return false;
  } finally { clearInterval(tick); }
}

export async function installWhisper(dir, { os = osKey(), arch = process.arch, cli = findCommand('whisper-cli', withPath()), model = MODEL_FILE, clis = CLI, base = REL, say = n => console.log(`progress ${n}`) } = {}) {
  await mkdir(dir, { recursive: true });
  const bin = path.join(dir, 'bin');
  if (!cli && !(await readdir(bin).catch(() => [])).some(n => /^whisper-cli(\.exe)?$/.test(n))) {
    const pack = clis[os] || clis[`${os}-${arch}`];
    if (!pack) throw new Error('这个系统没有编好的 whisper-cli，要自己装');
    const file = path.join(dir, pack.name);
    if (!await download({ ...pack, urls: [base + pack.name] }, file)) throw new Error('whisper-cli 没下成');
    // 包里套着一层目录：解到旁边，把有 whisper-cli 的那层整个换过去（动态库要跟它在一起）
    const tmp = await mkdtemp(path.join(dir, 'unpack-'));
    try {
      if (await run(tarCommand(), ['-xf', file, '-C', tmp]) !== 0) throw new Error('whisper-cli 的包解不开');
      const [inner] = await readdir(tmp), from = path.join(tmp, inner || '');
      const exe = (await readdir(from)).find(n => /^whisper-cli(\.exe)?$/.test(n));
      if (!exe) throw new Error('包里没有 whisper-cli');
      await chmod(path.join(from, exe), 0o755);
      await rm(bin, { recursive: true, force: true });
      await renameRetry(from, bin);
    } finally { await rm(tmp, { recursive: true, force: true }); await rm(file, { force: true }); }
  }
  const dest = path.join(dir, model.name);
  if (!existsSync(dest)) {
    let last = -1;
    if (!await download(model, dest, { say: n => { if (n !== last) { last = n; say(n); } } })) throw new Error('语音模型没下成，检查电脑的网络再试');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir || dir.startsWith('-')) { console.log('用法：node platform/bin/install-whisper.mjs <装到哪个目录>'); process.exit(dir ? 0 : 2); }
  try { await installWhisper(path.resolve(dir)); } catch (e) { console.log(`why ${e.message}`); process.exit(1); }
}
