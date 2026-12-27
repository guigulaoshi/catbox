#!/usr/bin/env node
// 公开仓库还没建好时，把本机导出的仓库当成 GitHub 给别的电脑克隆：只读的 git 智能 HTTP 服务（git http-backend）。
// 用法：node git-mirror.mjs <放导出仓库的目录> [--port 8765] [--host 0.0.0.0]
//   目录下每个子目录是一个仓库（要先 git init 并提交）。用 catbox-run 起，用完 --stop。
// 别的电脑上让安装说明里的 GitHub 地址指过来（测完撤掉）：
//   git config --global url."http://<本机 IP>:8765/".insteadOf "https://github.com/<账号>/"
//   撤：git config --global --unset url."http://<本机 IP>:8765/".insteadOf
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { existsSync } from 'node:fs';

const a = process.argv.slice(2), get = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : a[i + 1]; };
const root = path.resolve(a.find((x, i) => !x.startsWith('--') && !['--port', '--host'].includes(a[i - 1])) || '.');
const port = Number(get('--port', 8765)), host = get('--host', '0.0.0.0');
if (!existsSync(root)) { console.error(`没有这个目录：${root}`); process.exit(2); }

http.createServer((req, res) => {
  // 先解码再查：编码过的 ..、receive-pack 解开后照样认得出；解不开的、带 NUL 的（交给子进程会直接抛错）不给
  let u, raw, query;
  try { u = new URL(req.url.replace(/^\/+/, '/'), 'http://x'); raw = decodeURIComponent(u.pathname); query = decodeURIComponent(u.search.slice(1)); } catch { res.writeHead(400); return res.end('bad path\n'); }
  if (`${raw}${query}`.includes('\0')) { res.writeHead(400); return res.end('bad path\n'); }
  // 只读：只放行拉取，不收推送
  if (`${raw}?${query}`.includes('git-receive-pack')) { res.writeHead(403); return res.end('read only\n'); }
  if (raw.split(/[\\/]/).includes('..')) { res.writeHead(403); return res.end('forbidden\n'); }
  const p = raw.replace(/^\/([^/]+?)(\.git)?(\/|$)/, '/$1/.git$3');
  const cgi = spawn('git', ['http-backend'], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: p, QUERY_STRING: u.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] || '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] || '', HTTP_GIT_PROTOCOL: req.headers['git-protocol'] || '', REMOTE_ADDR: req.socket.remoteAddress || '' } });
  cgi.stdin.on('error', () => {}); // 那头没读完就退了：结果看它的输出
  req.pipe(cgi.stdin);
  // 那头半路走了：pipe 不会替它收尾，git 会一直等输入
  res.on('close', () => { if (!res.writableFinished) cgi.kill(); });
  let head = Buffer.alloc(0), done = false;
  cgi.stdout.on('data', chunk => {
    if (done) return res.write(chunk);
    head = Buffer.concat([head, chunk]);
    const cut = head.indexOf('\r\n\r\n') >= 0 ? head.indexOf('\r\n\r\n') : head.indexOf('\n\n');
    if (cut < 0) return;
    const sep = head[cut] === 13 ? 4 : 2, headers = {};
    let status = 200;
    for (const line of head.slice(0, cut).toString().split(/\r?\n/)) { const m = /^([^:]+):\s*(.*)$/.exec(line); if (!m) continue; if (/^status$/i.test(m[1])) status = parseInt(m[2]); else headers[m[1]] = m[2]; }
    res.writeHead(status, headers); done = true; res.write(head.slice(cut + sep));
  });
  cgi.stdout.on('end', () => res.end());
  cgi.on('error', () => { if (!done) { res.writeHead(500); } res.end(); });
  console.log(req.method, req.url);
}).listen(port, host, () => console.log(`git 镜像：http://${host}:${port}/<仓库名>  （目录 ${root}）`));
