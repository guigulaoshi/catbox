// 本机打印接口：给对话静态页（如清单、练习册）一键发给家里打印机。
// GET /api/print 查默认打印机与状态；POST /api/print 打对话目录里的 PDF（校验真实路径不出目录，参数走白名单，不走 shell）。
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { IS_WIN } from '../lib/os.mjs';

const SIDES = new Set(['one-sided', 'two-sided-long-edge', 'two-sided-short-edge']);
const QUALITY = new Set(['Draft', 'Normal', 'High']);
const SCALING = new Set(['none', 'auto', 'fit', 'fill']);
const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MEDIA_RE = /^[A-Za-z0-9._-]{1,32}$/;

const defaultRun = (bin, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(bin, args, { timeout: 10000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
    if (err) reject(Object.assign(err, { stdout: String(stdout || ''), stderr: String(stderr || '') }));
    else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
  });
});

export function parseLpstat(out) {
  const printers = [];
  let def = '';
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^printer\s+(\S+)\s+is\s+([^.]+)/i.exec(line);
    if (m) printers.push({ name: m[1], state: m[2].trim() });
    const dm = /default destination:\s*(\S+)/i.exec(line);
    if (dm) def = dm[1];
  }
  const printer = def || printers[0]?.name || '';
  return { available: !IS_WIN && printers.length > 0, printer, printers };
}

export function createPrint({ files, run = defaultRun }) {
  let cache = { at: 0, info: null };

  async function status(fresh = false) {
    if (IS_WIN) return { available: false, printer: '', printers: [] };
    if (!fresh && cache.info && Date.now() - cache.at < 15000) return cache.info;
    try {
      const { stdout } = await run('lpstat', ['-p', '-d']);
      const info = parseLpstat(stdout);
      cache = { at: Date.now(), info };
      return info;
    } catch {
      const info = { available: false, printer: '', printers: [] };
      cache = { at: Date.now(), info };
      return info;
    }
  }

  async function submit(j) {
    if (IS_WIN) throw Object.assign(new Error('当前系统暂不支持直接调用 lp 打印'), { status: 501 });
    const id = String(j?.id || '').trim();
    const rel = String(j?.path || '').trim();
    if (!id || !rel) throw Object.assign(new Error('缺少对话编号或文件路径'), { status: 400 });
    const at = await files.inside(id, rel);
    const info = at && await stat(at.real).catch(() => null);
    if (!info?.isFile()) throw Object.assign(new Error('找不到要打印的文件'), { status: 404 });
    if (path.extname(at.real).toLowerCase() !== '.pdf') throw Object.assign(new Error('只支持打印 PDF 文件'), { status: 400 });

    const args = [];
    const printer = String(j?.printer || '').trim();
    if (printer) {
      if (!NAME_RE.test(printer)) throw Object.assign(new Error('打印机名称不合法'), { status: 400 });
      args.push('-d', printer);
    }
    const copies = j?.copies === undefined ? 1 : Number(j.copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > 10) throw Object.assign(new Error('份数须为 1–10 整数'), { status: 400 });
    if (copies > 1) args.push('-n', String(copies));

    const media = String(j?.media || '').trim();
    if (media) {
      if (!MEDIA_RE.test(media)) throw Object.assign(new Error('纸张规格不合法'), { status: 400 });
      args.push('-o', `media=${media}`);
    }
    const sides = String(j?.sides || '').trim();
    if (sides) {
      if (!SIDES.has(sides)) throw Object.assign(new Error('双面参数不合法'), { status: 400 });
      args.push('-o', `sides=${sides}`);
    }
    const quality = String(j?.quality || '').trim();
    if (quality) {
      if (!QUALITY.has(quality)) throw Object.assign(new Error('打印质量参数不合法'), { status: 400 });
      args.push('-o', `cupsPrintQuality=${quality}`);
    }
    const scaling = String(j?.scaling || '').trim();
    if (scaling) {
      if (!SCALING.has(scaling)) throw Object.assign(new Error('缩放参数不合法'), { status: 400 });
      args.push('-o', `print-scaling=${scaling}`);
    }
    args.push('--', at.real);

    const { stdout } = await run('lp', args);
    const out = stdout.trim();
    const jm = /request id is\s+(\S+)/i.exec(out);
    const st = await status(false);
    return { ok: true, job: jm ? jm[1] : out, printer: printer || st.printer, file: path.basename(at.real), output: out };
  }

  async function handle({ req, url, send, body }) {
    if (url.pathname !== '/api/print') return false;
    if (req.method === 'GET') {
      send(200, await status(url.searchParams.get('fresh') === '1'));
      return true;
    }
    if (req.method === 'POST') {
      try {
        const res = await submit(await body());
        send(200, res);
      } catch (e) {
        // 认得的原因原样说；系统命令的原始报错带着本机路径，只进日志
        if (!e.status) console.error(`打印没成：${e.message || e}`);
        send(e.status || 500, { ok: false, error: e.status ? e.message : '打印失败' });
      }
      return true;
    }
    return false;
  }

  return { handle, status, submit };
}
