// 系统各页发请求连不上（主服务在重启、手机断网）时不露浏览器的原始报错（Failed to fetch、HTTP 502）：请求函数都把 TypeError 换成「没连上」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('系统页的请求函数连不上时换成「没连上」', () => {
  const bad = [];
  let seen = 0;
  for (const f of walk(path.join(plat, 'tabs')).filter(f => /\.(js|html)$/.test(f))) {
    const text = readFileSync(f, 'utf8');
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      // 叫 post、api 的，和别的名字但一上来就是 fetch 的写请求函数
      const m = /^const (\w+) = /.exec(line);
      if (!m || !(/^(post|api)$/.test(m[1]) || /=> fetch\(.*method: '/.test(line))) return;
      let body = line;
      for (let j = i + 1; j < lines.length && /^(\s|[).}])/.test(lines[j]); j++) body += `\n${lines[j]}`;
      if (!/fetch\(/.test(body)) return;
      seen++;
      if (!/TypeError|\(\) => \(\{ error/.test(body) || /HTTP \$\{|\|\| r\.status\)/.test(body)) bad.push(`${path.relative(plat, f)} ${m[1]}`);
    });
  }
  assert.ok(seen >= 10, `只认出 ${seen} 个请求函数：写法换了，这条测试跟着改`);
  assert.deepEqual(bad, []);
});

test('系统页读接口都先看 r.ok 再 .json()，不把错误 JSON 当成正常数据', () => {
  const bad = [];
  for (const f of walk(path.join(plat, 'tabs')).filter(f => /\.(js|html)$/.test(f))) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/\.then\(\s*\(?([a-zA-Z_$][\w$]*)\)?\s*=>\s*\1\.json\(\)\s*\)/.test(line)) bad.push(`${path.relative(plat, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});
