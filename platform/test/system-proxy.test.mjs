// 系统代理（lib/os.mjs）：macOS scutil --proxy 与 Windows 注册表解析、NO_PROXY 本机回环保护、不覆盖用户已有变量，
// 以及子进程 fetch 经 NODE_USE_ENV_PROXY=1 外网走代理、127.0.0.1 直连的端到端验证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { mergeNoProxy, parseMacProxy, parseWinProxy, withSystemProxy } from '../lib/os.mjs';

test('macOS scutil --proxy 解析：HTTP、HTTPS、SOCKS 与 ExceptionsList', () => {
  const sample = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
    2 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7891
  SOCKSProxy : 127.0.0.1
}`;
  assert.deepEqual(parseMacProxy(sample), {
    http: 'http://127.0.0.1:7890',
    https: 'http://127.0.0.1:7890',
    socks: 'socks5://127.0.0.1:7891',
    exceptions: ['*.local', '169.254/16', 'localhost'],
  });
  assert.deepEqual(parseMacProxy('<dictionary> {\n  HTTPEnable : 0\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 7890\n}'), {
    http: '', https: '', socks: '', exceptions: [],
  });
});

test('Windows 注册表代理解析：通用格式、分协议格式、未启用与 ProxyOverride', () => {
  const generic = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    *.local;<local>
`;
  assert.deepEqual(parseWinProxy(generic), {
    http: 'http://127.0.0.1:7890',
    https: 'http://127.0.0.1:7890',
    socks: '',
    exceptions: ['*.local', 'localhost', '127.0.0.1', '::1'],
  });

  const perProto = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080
`;
  assert.deepEqual(parseWinProxy(perProto), {
    http: 'http://127.0.0.1:8080',
    https: 'http://127.0.0.1:8443',
    socks: 'socks5://127.0.0.1:1080',
    exceptions: [],
  });

  assert.deepEqual(parseWinProxy('    ProxyEnable    REG_DWORD    0x0\n    ProxyServer    REG_SZ    127.0.0.1:7890\n'), {
    http: '', https: '', socks: '', exceptions: [],
  });
});

test('withSystemProxy：注入代理与 NODE_USE_ENV_PROXY=1，本机回环必进 NO_PROXY，不覆盖用户已有设置', () => {
  const p = { http: 'http://127.0.0.1:7890', https: 'http://127.0.0.1:7890', socks: 'socks5://127.0.0.1:7891', exceptions: ['*.local'] };
  const got = withSystemProxy({ PATH: '/usr/bin' }, { proxy: p });
  assert.equal(got.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.equal(got.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.equal(got.ALL_PROXY, 'socks5://127.0.0.1:7891');
  assert.equal(got.NODE_USE_ENV_PROXY, '1');
  assert.equal(got.NO_PROXY, '127.0.0.1,localhost,::1,*.local');

  // 不覆盖用户已配的代理和 NODE_USE_ENV_PROXY=0
  const custom = withSystemProxy({ HTTP_PROXY: 'http://10.0.0.1:3128', NODE_USE_ENV_PROXY: '0', NO_PROXY: 'corp.internal' }, { proxy: p });
  assert.equal(custom.HTTP_PROXY, 'http://10.0.0.1:3128');
  assert.equal(custom.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.equal(custom.NODE_USE_ENV_PROXY, '0');
  assert.equal(custom.NO_PROXY, 'corp.internal,127.0.0.1,localhost,::1,*.local');

  // 没开代理且没配环境变量：不乱加
  const clean = withSystemProxy({ PATH: '/usr/bin' }, { proxy: { http: '', https: '', socks: '', exceptions: [] } });
  assert.equal(clean.HTTP_PROXY, undefined);
  assert.equal(clean.NODE_USE_ENV_PROXY, undefined);
  assert.equal(mergeNoProxy('a,localhost', ['b', '127.0.0.1']), 'a,localhost,127.0.0.1,::1,b');
});

test('系统代理关了、换了以后从旧服务的环境重启：上次加的去掉重读，用户自己配的和后来改过的不动', () => {
  const p = port => ({ http: `http://127.0.0.1:${port}`, https: '', socks: '', exceptions: [] }), off = { http: '', https: '', socks: '', exceptions: [] };
  const mine = { PATH: '/usr/bin', NO_PROXY: 'corp.internal' };
  const on = withSystemProxy(mine, { proxy: p(7890) });
  assert.equal(on.HTTPS_PROXY, undefined, '系统只开了 HTTP 代理：HTTPS 不走它');
  assert.deepEqual(withSystemProxy(on, { proxy: off }), mine, '关了：回到原来的样子');
  assert.equal(withSystemProxy(withSystemProxy(on, { proxy: p(7890) }), { proxy: p(8080) }).HTTP_PROXY, 'http://127.0.0.1:8080', '重启过几次再换端口也跟着换');
  assert.equal(withSystemProxy({ ...on, HTTP_PROXY: 'http://10.0.0.1:3128' }, { proxy: off }).HTTP_PROXY, 'http://10.0.0.1:3128');
});

test('Windows：代理地址空着当没开；网段例外换成认得的写法', () => {
  const reg = (srv, over) => `    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    ${srv}\r\n    ProxyOverride    REG_SZ    ${over}\r\n`;
  assert.equal(parseWinProxy(reg('', '<local>')).http, '');
  assert.deepEqual(parseWinProxy(reg('127.0.0.1:7890', '10.*;192.168.*;*.corp;999.*')).exceptions, ['10.0.0.0/8', '10.0.0.0-10.255.255.255', '192.168.0.0/16', '192.168.0.0-192.168.255.255', '*.corp', '999.*']);
});

const [nodeMaj, nodeMin] = process.versions.node.split('.').map(Number);
const hasNodeEnvProxy = nodeMaj > 24 || (nodeMaj === 24 && nodeMin >= 5) || (nodeMaj === 22 && nodeMin >= 21);

test('端到端：withSystemProxy 生成的环境让子进程外网走代理、127.0.0.1 直连不走代理', async () => {
  let proxyHits = 0, localHits = 0;
  const proxySrv = http.createServer((req, res) => { proxyHits++; res.writeHead(200, { Connection: 'close' }); res.end(`via-proxy:${req.url}`); });
  // Node 22 的 undici EnvHttpProxyAgent 对 http:// 请求也走 HTTP CONNECT 隧道，这里同时支持
  proxySrv.on('connect', (req, socket) => {
    proxyHits++;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', chunk => {
      const m = String(chunk).match(/^GET\s+(\S+)/);
      const body = `via-proxy:http://${req.url.replace(/:80$/, '')}${m ? m[1] : ''}`;
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    });
  });
  const localSrv = http.createServer((req, res) => { localHits++; res.writeHead(200, { Connection: 'close' }); res.end('direct-local'); });
  await new Promise(r => proxySrv.listen(0, '127.0.0.1', r));
  await new Promise(r => localSrv.listen(0, '127.0.0.1', r));
  try {
    const pp = proxySrv.address().port, lp = localSrv.address().port;
    const env = withSystemProxy({ ...process.env, HTTP_PROXY: '', http_proxy: '', HTTPS_PROXY: '', https_proxy: '', ALL_PROXY: '', all_proxy: '', NO_PROXY: '', no_proxy: '' }, {
      proxy: { http: `http://127.0.0.1:${pp}`, https: `http://127.0.0.1:${pp}`, socks: '', exceptions: [] },
    });
    if (hasNodeEnvProxy) {
      const code = `Promise.all([fetch('http://example.invalid/ping').then(r=>r.text()), fetch('http://127.0.0.1:${lp}/ok').then(r=>r.text())]).then(x=>{console.log(JSON.stringify(x));process.exit(0);}).catch(e=>{console.error(e);process.exit(1);})`;
      const out = await new Promise((resolve, reject) => execFile(process.execPath, ['-e', code], { env, encoding: 'utf8', timeout: 20000 }, (e, stdout, stderr) => e ? reject(new Error(stderr || e.message)) : resolve(stdout)));
      assert.deepEqual(JSON.parse(out.trim()), ['via-proxy:http://example.invalid/ping', 'direct-local']);
    } else {
      // 旧版 Node 22（<22.21）内置 fetch 尚不支持 NODE_USE_ENV_PROXY，改用系统自带 curl 实测 HTTP_PROXY/NO_PROXY 生效
      const curl = u => new Promise((resolve, reject) => execFile(process.platform === 'win32' ? 'curl.exe' : 'curl', ['-sS', '--max-time', '5', u], { env, encoding: 'utf8', timeout: 20000 }, (e, stdout, stderr) => e ? reject(new Error(stderr || e.message)) : resolve(stdout.trim())));
      const got = [await curl('http://example.invalid/ping'), await curl(`http://127.0.0.1:${lp}/ok`)];
      assert.deepEqual(got, ['via-proxy:http://example.invalid/ping', 'direct-local']);
    }
    assert.equal(proxyHits, 1);
    assert.equal(localHits, 1);
  } finally {
    proxySrv.closeAllConnections?.();
    localSrv.closeAllConnections?.();
    proxySrv.close();
    localSrv.close();
  }
});
