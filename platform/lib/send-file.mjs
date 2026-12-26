// 把一个文件（或其中一段）发给网页：打开了才发头，发完、出错、对方中途断开都把文件关掉。
// 读不了时还没发头，交给 onMissing 回话；end 含在内，不给就发到末尾
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';

export function sendFile(res, file, { status = 200, headers = {}, start = 0, end, onMissing = () => res.destroy() } = {}) {
  if (res.destroyed) return;
  const s = createReadStream(file, { start, ...(end === undefined ? {} : { end }) });
  const missing = () => { if (!res.destroyed) onMissing(); };
  s.once('error', missing);
  s.once('open', () => {
    s.off('error', missing);
    // 打开这一下的工夫对方已经走了：pipeline 遇到关掉的 res 会直接抛错，自己收
    if (res.destroyed) { s.destroy(); return; }
    res.writeHead(status, headers);
    pipeline(s, res, () => {});
  });
}
