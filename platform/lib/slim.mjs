// 外网口（手机、平板、别的电脑）省流量：文字类的回应压缩着发，没变的静态文件只回一句「没变」。网慢时（移动网络、机上 WiFi）打开页面差很多。
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { cutResponse } from './proxy-relay.mjs';

const TEXT = /^(?:text\/(?:html|css|javascript)|application\/(?:json|javascript|manifest\+json)|image\/svg\+xml)\b/i;
const MIN = 1024;   // 太小的压了也省不下什么

// 把这个回应换成边写边压的：只压整份的文字类回应；实时推送、分段取的、已经压过的照原样
export function gzipResponse(req, res) {
  if (req.isHead || req.method !== 'GET' || req.headers.range || !/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i.test(req.headers['accept-encoding'] || '')) return;
  const writeHead = res.writeHead.bind(res), write = res.write.bind(res), end = res.end.bind(res);
  let gz = null, decided = false;
  res.writeHead = (status, ...rest) => {
    decided = true;
    const headers = { ...(rest.find(x => x && typeof x === 'object') || {}) }, message = typeof rest[0] === 'string' ? [rest[0]] : [];
    const nameOf = k => Object.keys(headers).find(h => h.toLowerCase() === k), get = k => (nameOf(k) ? headers[nameOf(k)] : res.getHeader(k));
    const size = get('content-length');
    if (status === 200 && TEXT.test(String(get('content-type') || '')) && !get('content-encoding') && get('x-accel-buffering') !== 'no' && !(size !== undefined && Number(size) < MIN)) {
      if (nameOf('content-length')) delete headers[nameOf('content-length')];
      res.removeHeader('Content-Length');
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = [get('vary'), 'Accept-Encoding'].filter(Boolean).join(', ');
      if (headers.vary) delete headers.vary;
      gz = createGzip();
      gz.on('data', c => { if (!write(c)) gz.pause(); });
      gz.on('end', () => end());
      gz.on('error', () => cutResponse(res));
      gz.on('drain', () => res.emit('drain'));
      res.on('drain', () => { if (gz.isPaused()) gz.resume(); });
      res.once('close', () => gz.destroy());
    }
    return writeHead(status, ...message, headers);
  };
  res.write = (...a) => { if (!decided) res.writeHead(res.statusCode); return gz ? gz.write(...a) : write(...a); };
  res.end = (...a) => { if (!decided) res.writeHead(res.statusCode); if (!gz) return end(...a); gz.end(...a); return res; };
}

// 静态文件的版本号：对方手上那份跟现在一样就回 304
export const etagOf = data => `W/"${createHash('sha256').update(data).digest('base64url').slice(0, 22)}"`;
export const sameTag = (req, tag) => String(req.headers['if-none-match'] || '').split(',').some(t => t.trim() === tag);
