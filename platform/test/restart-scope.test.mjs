// 改了哪些文件要重启：只有服务加载着的才要；页面跟服务共用的脚本算，网页、测试、脚本、说明不算
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { restartScope, serverFiles } from '../lib/restart-scope.mjs';
import { stale } from '../lib/start-plan.mjs';

const plat = path.resolve(import.meta.dirname, '..'), ask = (...f) => { const { main, chat } = restartScope(plat, f.map(x => `platform/${x}`)); return `${main ? '主' : ''}${chat ? '对话' : ''}`; };

test('网页、页面、测试、外壳、安卓、打包脚本、说明：不用重启', () => {
  for (const f of ['web/shell.js', 'web/shell.css', 'web/i18n.js', 'tabs/settings/settings.js', 'tabs/dev/index.html', 'lib/agent/chat.js', 'lib/agent/chat.css', 'test/tree.test.mjs', 'app/main.mjs', 'android/build.txt', 'scripts/build-app.mjs', 'docs/ui.md', 'AGENTS.md', 'package.json', 'bin/staging.mjs']) assert.equal(ask(f), '', f);
  assert.equal(ask(), '');
});
test('服务加载着的：各归各的服务；页面跟服务共用的、清单、刚删掉的也算', () => {
  assert.equal(ask('server.mjs'), '主'); assert.equal(ask('core/addons.mjs'), '主'); assert.equal(ask('tabs/dev/triage.js'), '主'); assert.equal(ask('tools.json'), '主'); assert.equal(ask('core/没了的.mjs'), '主');
  assert.match(ask('chat-server.mjs'), /对话/); assert.equal(ask('lib/agent/session.mjs'), '主对话'); assert.equal(ask('lib/agent/jsonfile.mjs'), '主对话'); assert.match(ask('web/shell.js', 'server.mjs'), /主/);
});
test('代码比服务新没有：只看服务会加载的文件', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'scope-')), p = path.join(top, 'platform'), home = path.join(top, 'home'), put = (f, text, at) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); utimesSync(f, at, at); };
  try {
    put(path.join(p, 'server.mjs'), "import './core/a.mjs';", 100); put(path.join(p, 'core', 'a.mjs'), '', 100); put(path.join(p, 'chat-server.mjs'), '', 100); put(path.join(p, 'web', 'x.js'), '', 900); put(path.join(p, 'bin', 'x.mjs'), '', 900); put(path.join(p, 'test', 'x.test.mjs'), '', 900);
    for (const s of ['main', 'chat']) put(path.join(home, 'run', `${s}.started`), '', 500);
    assert.equal(serverFiles(p).length, 3); assert.equal(stale({ plat: p, home }), false); put(path.join(p, 'core', 'a.mjs'), '', 900); assert.equal(stale({ plat: p, home }), true);
  } finally { rmSync(top, { recursive: true, force: true }); }
});
