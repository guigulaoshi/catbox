// 贴进来的图另存一张小图（对话里那一小格用，慢网不必为它下整张原图）：页面自己缩好传上来，放在原图旁边的 .small/ 里，跟着上传目录一起清。原图一个字节不动，没有小图的照旧给原图
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renameRetry } from './jsonfile.mjs';

export const SMALL_MAX = 400 * 1024;
const KINDS = [['.jpg', 'image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff], ['.webp', 'image/webp', b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'], ['.png', 'image/png', b => b.toString('latin1', 1, 4) === 'PNG']];
const at = (file, ext) => path.join(path.dirname(file), '.small', path.basename(file) + ext);

// dir：这段对话的上传目录。只认它里面直接放着的那个文件，别处的路径连看都不看
export async function keepSmall(dir, file, buf) {
  const kind = KINDS.find(k => buf.length > 12 && k[2](buf));
  if (!kind || buf.length > SMALL_MAX || !path.isAbsolute(file) || path.dirname(path.resolve(file)) !== path.resolve(dir)) return false;
  if (!(await stat(file).catch(() => null))?.isFile()) return false;
  const to = at(path.resolve(file), kind[0]), tmp = `${to}.${process.pid}.tmp`;
  await mkdir(path.dirname(to), { recursive: true });
  try { await writeFile(tmp, buf, { mode: 0o600 }); await renameRetry(tmp, to); } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
  return true;
}
// 原图换过（比小图新）就不认那张小图
export async function smallOf(file) {
  const src = await stat(file).catch(() => null);
  for (const [ext, mime] of KINDS) { const f = at(file, ext), s = src && await stat(f).catch(() => null); if (s?.isFile() && s.mtimeMs >= src.mtimeMs) return { file: f, mime }; }
  return null;
}
