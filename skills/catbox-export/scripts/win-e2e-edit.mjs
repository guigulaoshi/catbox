#!/usr/bin/env node
// Windows（及本机）真实剪辑端到端验收：把导出的 catbox 与 cupcat 装进临时根目录，起真实 CatBox 主服务与哈基杯服务，
// 走一遍真实用户完整链路：新建自媒体与视频对话 → 造真实素材并导入上轨 → 功能检查与真实 DeepFilterNet3 降噪
// → 无头浏览器用 CatBox 真实拼出的混斜杠地址打开剪辑页校验预览不黑屏、无 404 → 真实导出成片 MP4 并核验音视频流。
// 任何一步不通即非零退出；结束时彻底收掉所有子进程、浏览器和临时目录。
// 用法：node win-e2e-edit.mjs <catbox导出版目录> <cupcat导出版目录>
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { command, IS_WIN, python } from './portable.mjs';

const [catboxDir, cupcatDir] = process.argv.slice(2).map(p => p && path.resolve(p));
if (!catboxDir || !cupcatDir || !existsSync(path.join(catboxDir, 'platform', 'server.mjs')) || !existsSync(path.join(cupcatDir, 'templates', 'media', 'media', 'scripts', 'start.mjs'))) {
  console.error('用法：node win-e2e-edit.mjs <catbox导出版目录> <cupcat导出版目录>');
  process.exit(2);
}

const log = msg => console.log(`[e2e-edit] ${msg}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const canBind = port => new Promise(resolve => {
  const s = net.createServer(); s.unref();
  s.on('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});
const findOffset = async basePort => {
  for (let off = 60; off < 600; off += 10) {
    const need = [basePort + off, basePort + 1 + off, basePort + 2 + off, 4319 + off, 4359 + off];
    const ok = await Promise.all(need.map(canBind));
    if (ok.every(Boolean)) return off;
  }
  throw new Error('找不到空闲端口偏移');
};
const waitHttp = async (url, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fetch(url).then(r => r.ok, () => false)) return true;
    await sleep(250);
  }
  return false;
};
const killProc = child => {
  if (!child || child.exitCode !== null) return;
  try {
    if (IS_WIN) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGKILL');
  } catch { try { child.kill('SIGKILL'); } catch {} }
};
const runSync = (cmd, args, opts = {}) => {
  const [f, a] = command(cmd, args);
  const r = execFileSync(f, a, { encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true, ...opts });
  return r;
};
const require = createRequire(import.meta.url);
const loadPlaywright = () => {
  const tools = process.env.CATBOX_TOOLS || '';
  for (const h of ['playwright', 'browser-mcp']) {
    const p = tools && path.join(tools, h, 'node_modules', 'playwright');
    if (p && existsSync(p)) return require(p);
  }
  return require('playwright');
};
const headlessShell = () => {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'darwin'
    ? path.join(homedir(), 'Library', 'Caches', 'ms-playwright')
    : IS_WIN
      ? path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'ms-playwright')
      : path.join(homedir(), '.cache', 'ms-playwright'));
  if (!existsSync(cache)) return undefined;
  for (const d of readdirSync(cache).filter(x => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const [arch, exe] of [['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'], ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'], ['chrome-headless-shell-linux64', 'chrome-headless-shell'], ['chrome-headless-shell-win64', 'chrome-headless-shell.exe']]) {
      const f = path.join(cache, d, arch, exe);
      if (existsSync(f)) return f;
    }
  }
  return undefined;
};

const baseTmp = process.env.CATBOX_TEST_TMP || tmpdir();
const root = mkdtempSync(path.join(baseTmp, 'catbox-e2e-edit-'));
const kids = [];
let browser = null;

try {
  log('1/6 组装临时 CatBox + 哈基杯环境');
  const skipCopy = src => !/(?:^|[\\/])(?:\.git|node_modules|\.local)(?:$|[\\/])/.test(path.relative(catboxDir, src)) && !/(?:^|[\\/])(?:\.git|node_modules|\.local)(?:$|[\\/])/.test(path.relative(cupcatDir, src));
  cpSync(path.join(catboxDir, 'platform'), path.join(root, 'platform'), { recursive: true, filter: skipCopy });
  mkdirSync(path.join(root, 'templates'), { recursive: true });
  for (const t of ['media', 'vibecut', 'live', 'series']) {
    const from = path.join(cupcatDir, 'templates', t);
    if (existsSync(from)) cpSync(from, path.join(root, 'templates', t), { recursive: true, filter: skipCopy });
  }
  const home = path.join(root, 'staging-home');
  const chatsDir = path.join(root, 'staging-chats');
  mkdirSync(home, { recursive: true });
  mkdirSync(chatsDir, { recursive: true });

  const basePort = Number(process.env.CATBOX_PORT) || 4500;
  const offset = await findOffset(basePort);
  const port = basePort + offset;
  const chatPort = basePort + 1 + offset;
  const sitePort = basePort + 2 + offset;
  const mediaPort = 4319 + offset;
  const toolsDir = process.env.CATBOX_TOOLS || path.join(root, 'tools');
  const baseEnv = {
    ...process.env,
    CATBOX_HOME: home,
    CATBOX_DATA: home,
    CATBOX_CHATS: chatsDir,
    CATBOX_PORT: String(port),
    CATBOX_CHAT_PORT: String(chatPort),
    CATBOX_SITE_PORT: String(sitePort),
    CATBOX_SVC_OFFSET: String(offset),
    CATBOX_STAGING: '1',
    CATBOX_NO_AGENTS: '1',
    CATBOX_TOOLS: toolsDir,
    CUPCAT_PORT: String(mediaPort),
    PYTHONUTF8: '1',
  };

  log(`2/6 启动 CatBox 主服务（:${port}）并新建自媒体与视频对话`);
  const catboxLog = [];
  const catboxProc = spawn(process.execPath, [path.join(root, 'platform', 'server.mjs')], {
    cwd: path.join(root, 'platform'),
    env: baseEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  catboxProc.stdout.on('data', d => catboxLog.push(d));
  catboxProc.stderr.on('data', d => catboxLog.push(d));
  kids.push(catboxProc);

  const catboxBase = `http://127.0.0.1:${port}`;
  if (!(await waitHttp(`${catboxBase}/api/ping`, 30000))) {
    throw new Error(`CatBox 主服务未就绪：\n${Buffer.concat(catboxLog).toString('utf8').slice(-2000)}`);
  }

  const api = async (p, body) => {
    const r = await fetch(`${catboxBase}${p}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'X-Catbox': '1', 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`API ${p} 失败（${r.status}）：${JSON.stringify(j)}`);
    return j;
  };

  const { id: mediaId } = await api('/api/tree/add', { parent: '', name: '自媒体', template: 'media' });
  const { id: videoId } = await api('/api/tree/add', { parent: mediaId, name: '测试视频', template: 'vibecut' });
  const treeRes = await api('/api/tree');
  const flat = [];
  const collect = list => { for (const n of list || []) { flat.push(n); collect(n.children); } };
  collect(treeRes.tree || treeRes.nodes || treeRes);
  const mediaNode = flat.find(n => n.id === mediaId);
  const videoNode = flat.find(n => n.id === videoId);
  if (!mediaNode?.dir || !videoNode?.dir) throw new Error(`找不到新建对话目录：media=${mediaId}, video=${videoId}`);
  const editTab = (videoNode.tabs || []).find(t => t.id === 'edit');
  if (!editTab?.url) throw new Error(`视频对话缺少剪辑页签：${JSON.stringify(videoNode.tabs)}`);
  log(`新建成功：videoDir=${videoNode.dir}`);
  log(`CatBox 拼出的剪辑页地址：${editTab.url}`);

  const mediaEnv = { ...baseEnv, CUPCAT_MAIN_ROOT: mediaNode.dir, VIBECUT_WORKSPACE: mediaNode.dir };
  const mediaLog = [];
  const mediaProc = spawn(process.execPath, [path.join(root, 'templates', 'media', 'media', 'scripts', 'start.mjs'), 'server', '--connections'], {
    cwd: mediaNode.dir,
    env: mediaEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  mediaProc.stdout.on('data', d => mediaLog.push(d));
  mediaProc.stderr.on('data', d => mediaLog.push(d));
  kids.push(mediaProc);

  const mediaBase = `http://127.0.0.1:${mediaPort}`;
  if (!(await waitHttp(`${mediaBase}/vibecut/`, 30000))) {
    throw new Error(`哈基杯服务未就绪：\n${Buffer.concat(mediaLog).toString('utf8').slice(-2000)}`);
  }

  log('3/6 生成测试素材并导入工程上轨');
  const sampleMp4 = path.join(videoNode.dir, 'sources', 'sample.mp4');
  mkdirSync(path.dirname(sampleMp4), { recursive: true });
  runSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x1e64dc:s=640x360:d=3:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    sampleMp4,
  ]);
  const otio = path.join(videoNode.dir, 'project', '剪辑.otio');
  const cli = path.join(root, 'templates', 'vibecut', 'engine', 'tools', 'cli.mjs');
  runSync(process.execPath, [cli, 'new', otio, '--name', '测试视频', '--width', '640', '--height', '360', '--fps', '30'], { env: mediaEnv });
  runSync(process.execPath, [cli, 'media', otio, sampleMp4], { env: mediaEnv });
  const proj1 = JSON.parse(runSync(process.execPath, [cli, 'show', otio, '--json'], { env: mediaEnv }));
  const mediaKey = Object.keys(proj1.media)[0];
  if (!mediaKey) throw new Error('导入素材后工程素材表为空');
  runSync(process.execPath, [cli, 'do', otio, JSON.stringify({ type: 'add', at: 0, item: { kind: 'video', media: mediaKey, in: 0, duration: 90 } })], { env: mediaEnv });
  const proj2 = JSON.parse(runSync(process.execPath, [cli, 'show', otio, '--json'], { env: mediaEnv }));
  const clipId = proj2.tracks.flatMap(t => t.items).find(c => c.media === mediaKey)?.id;
  if (!clipId) throw new Error('素材上轨后未找到片段');

  log('4/6 功能检查与真实 DeepFilterNet3 降噪');
  const [pyBin, ...pyPrefix] = python();
  const denoiseScript = path.join(root, 'templates', 'vibecut', 'scripts', 'denoise_speech.py');
  runSync(pyBin, [...pyPrefix, denoiseScript, '--setup'], { env: mediaEnv, timeout: 180000 });
  const checkScript = path.join(root, 'templates', 'vibecut', 'features', 'check.mjs');
  runSync(process.execPath, [checkScript, 'base.ffmpeg', 'engine.cli', 'audio.speech-denoise-df3'], { env: mediaEnv, timeout: 60000 });
  runSync(process.execPath, [cli, 'denoise', otio, clipId], { env: mediaEnv, timeout: 180000 });
  const proj3 = JSON.parse(runSync(process.execPath, [cli, 'show', otio, '--json'], { env: mediaEnv }));
  const denoisedClip = proj3.tracks.flatMap(t => t.items).find(c => c.id === clipId);
  if (!denoisedClip?.props?.sound) throw new Error('降噪后片段未绑定降噪音频');

  log('5/6 无头浏览器用 CatBox 真实地址打开剪辑页，校验预览非黑屏且无 404');
  const editUrl = editTab.url;
  const pw = loadPlaywright();
  const exe = headlessShell();
  browser = await pw.chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const httpErrors = [];
  const pageErrors = [];
  page.on('response', r => { if (r.status() >= 400) httpErrors.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto(editUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.body.dataset.ready === '1' && Boolean(window.vibecut && document.getElementById('picture')), null, { timeout: 30000 });
  await page.evaluate(async () => {
    window.vibecut.seek(15);
    await window.vibecut.painted(15);
  });
  const rgb = await page.evaluate(() => {
    const c = document.getElementById('picture');
    const ctx = c.getContext('2d');
    const w = Math.max(10, Math.floor(c.width / 2)), h = Math.max(10, Math.floor(c.height / 2));
    const x = Math.floor((c.width - w) / 2), y = Math.floor((c.height - h) / 2);
    const d = ctx.getImageData(x, y, w, h).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
    const n = d.length / 4;
    return sum.map(v => Math.round(v / n));
  });
  await browser.close();
  browser = null;
  if (httpErrors.length) throw new Error(`剪辑页出现失败请求：${httpErrors.slice(0, 5).join('；')}`);
  if (pageErrors.length) throw new Error(`剪辑页脚本报错：${pageErrors.slice(0, 3).join('；')}`);
  if (!(rgb[2] > 160 && rgb[0] < 90)) throw new Error(`预览画面颜色异常（疑似黑屏或空白），中心像素 RGB=${rgb.join(',')}`);
  log(`预览校验通过：中心像素 RGB=${rgb.join(',')}`);

  log('6/6 真实导出成片 MP4 并校验音视频流');
  const outMp4 = path.join(videoNode.dir, 'final', 'out.mp4');
  mkdirSync(path.dirname(outMp4), { recursive: true });
  runSync(process.execPath, [cli, 'export', otio, outMp4], { env: mediaEnv, timeout: 180000 });
  if (!existsSync(outMp4)) throw new Error('导出成片文件不存在');
  const probeOut = JSON.parse(runSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', outMp4]));
  const hasVideo = (probeOut.streams || []).some(s => s.codec_type === 'video');
  const hasAudio = (probeOut.streams || []).some(s => s.codec_type === 'audio');
  const duration = Number(probeOut.format?.duration || 0);
  if (!hasVideo || !hasAudio || duration < 2.5) {
    throw new Error(`导出成片不完整：video=${hasVideo}, audio=${hasAudio}, duration=${duration}`);
  }
  log(`全部 6 步端到端验收通过（成片时长 ${duration.toFixed(2)}s）`);
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const k of kids) killProc(k);
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
