// 安卓出游原生三件套测试：接收系统分享（ACTION_SEND / SEND_MULTIPLE）、文件选择器+桥拍照（camera.capture）、带文件分享（ShareFiles ContentProvider + share.open）以及前端分享送达对话页
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('安卓壳清单与原生源码：声明系统分享入口、ShareFiles Provider、相机拍照与带文件分享桥方法', () => {
  const manifest = readFileSync(path.join(plat, 'android/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android\.intent\.action\.SEND"/, '声明单条系统分享入口');
  assert.match(manifest, /android\.intent\.action\.SEND_MULTIPLE"/, '声明多文件系统分享入口');
  assert.match(manifest, /<provider[^>]+android:name="\.ShareFiles"[^>]+android:authorities="local\.catbox\.workbench\.files"[^>]+android:exported="false"[^>]+android:grantUriPermissions="true"/, '声明非导出且允许授权读写的 ShareFiles Provider');

  assert.match(manifest, /<queries>[\s\S]*android\.media\.action\.IMAGE_CAPTURE[\s\S]*<\/queries>/, '声明要查相机：不声明的话系统说没有相机，选文件时就没有「拍照」');

  const buildSh = readFileSync(path.join(plat, 'scripts/build-android.sh'), 'utf8');
  assert.match(buildSh, /android:authorities=\\?"\$\{app_id\}\.files\\?"/, '测试版打包同步替换 Provider authority，避免与正式版冲突');

  const provider = readFileSync(path.join(plat, 'android/src/local/catbox/workbench/ShareFiles.java'), 'utf8');
  assert.match(provider, /getCanonicalPath\(\)/, 'ShareFiles 做规范路径防目录穿越校验');
  assert.match(provider, /DIR_CAMERA\.equals\(segs\.get\(0\)\)/, '仅 camera 目录允许写入，share 目录只读');

  const mainJava = readFileSync(path.join(plat, 'android/src/local/catbox/workbench/MainActivity.java'), 'utf8');
  assert.match(mainJava, /"share\.takePending"/, '通用桥暴露 share.takePending');
  assert.match(mainJava, /"camera\.capture"/, '通用桥暴露 camera.capture');
  assert.match(mainJava, /EXTRA_INITIAL_INTENTS/, '文件选择器支持同时拉起系统相机拍照');
  const share = mainJava.slice(mainJava.indexOf('private void acceptShareIntent'), mainJava.indexOf('private String queryDisplayName'));
  assert.match(share, /if \(!"content"\.equals\(u\.getScheme\(\)\)\) continue;/, '别的 App 给的 file:// 不读');
  assert.match(share, /Math\.min\(maxEach, room\)/, '分享进来的合计也有上限');
  assert.match(share, /catch \(Exception \| OutOfMemoryError e\) \{ skipped\.add\(name\); \}/, '内存不够、读不了的算没带上，不闪退');
  assert.doesNotMatch(share, /if \([^)]*(?:tooBig|in == null|files\.length\(\) >= 10)[^)]*\) continue;/, '没带上的都记下来');
  assert.match(share, /skipped\.isEmpty\(\)[\s\S]*Toast\.makeText/, '说清哪几个没带上');
  assert.match(mainJava, /Saver\.downloadToDir/, 'share.open 支持下载远端或 dataUrl 文件走 EXTRA_STREAM 分享');

  const shellJs = readFileSync(path.join(plat, 'web/shell.js'), 'utf8');
  assert.match(shellJs, /window\.catboxIncomingShare\s*=/, '外壳暴露 window.catboxIncomingShare 接收原生系统分享');
  assert.match(shellJs, /share\.takePending/, '外壳启动时兜底拉取原生暂存的系统分享');
});

test('对话页接收系统分享：incoming-share 送入文字与图片附件，自动填入输入框并触发上传', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const uploaded = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/file') {
      const name = decodeURIComponent(String(req.headers['x-file-name'] || 'file'));
      uploaded.push(name);
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ file: `/tmp/${name}`, name, kind: 'image' }));
    }
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 840 } });
  try {
    await page.goto(`http://127.0.0.1:${srv.server.address().port}/term/chat?id=demo&phone=1`);
    await page.waitForSelector('textarea');

    // 1x1 PNG Base64
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8f8AAAAASUVORK5CYII=';
    await page.evaluate(b64 => {
      window.dispatchEvent(new MessageEvent('message', {
        source: window.parent,
        data: {
          catbox: 'incoming-share',
          payload: {
            subject: '示例餐厅',
            text: 'https://maps.example.com/place/123',
            files: [{ name: 'menu.png', mime: 'image/png', base64: b64 }],
          },
        },
      }));
    }, pngB64);

    await page.waitForFunction(() => {
      const ta = document.querySelector('textarea');
      return ta && ta.value.includes('示例餐厅') && ta.value.includes('https://maps.example.com/place/123');
    });
    await page.waitForFunction(() => document.querySelectorAll('#pics img').length > 0 && document.querySelector('form[data-pics]'));
    assert.deepEqual(uploaded, ['menu.png'], '分享的图片自动解码并走附件上传接口');
  } finally {
    await page.close();
    srv.server.closeAllConnections?.(); srv.server.close();
  }
});

test('安卓通用桥：不带配对钥匙只能读几样无害状态、设外观；页面只拿得到一个桥对象、三个方法', async () => {
  const java = await (await import('node:fs/promises')).readFile(new URL('../android/src/local/catbox/workbench/MainActivity.java', import.meta.url), 'utf8');
  const body = java.slice(java.indexOf('private JSONObject dispatchBridge('));
  const open = [...body.slice(0, body.indexOf('if (!keyOk(k))')).matchAll(/case "([\w.]+)"/g)].map(m => m[1]);
  assert.deepEqual(open.sort(), ['app.info', 'notify.state', 'permission.check', 'ui.setTheme', 'update.state', 'web.debugGet']);
  assert.equal(java.match(/@JavascriptInterface/g).length, 3);
  assert.equal(java.match(/addJavascriptInterface\(/g).length, 1);
});
