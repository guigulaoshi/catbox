// 各模板的端口互不相同：template.json 里 services 的端口，和在别的 Agent App 里独立启动时 compat/open-ui.mjs 的默认端口（占了会往后找 10 个）。
// 撞上的话一个起不来，或者把别人的服务认成自己的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const templates = path.resolve(import.meta.dirname, '..', '..', 'templates');
const TRIES = 10;
const names = existsSync(templates) ? readdirSync(templates).filter(n => existsSync(path.join(templates, n, 'template.json'))) : [];

const defaultPort = text => Number((/\bDEFAULT_PORT = [^;\n]*?(\d{4,5})\b/.exec(text) || /\{ port = (\d{4,5})\b/.exec(text) || [])[1]) || 0;

test('各模板的服务端口、独立启动的默认端口互不相同', { skip: !names.length && '没有模板' }, () => {
  const used = [];
  for (const name of names) {
    for (const s of JSON.parse(readFileSync(path.join(templates, name, 'template.json'), 'utf8')).services || []) if (s.port) used.push({ name, what: `服务「${s.name}」`, from: Number(s.port), to: Number(s.port) });
    const file = path.join(templates, name, 'compat', 'open-ui.mjs'), text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    // 借用别的模板的 ensurePage（自己不起服务）的不算
    if (!/\bserver\.mjs\b|createServer|listen\(/.test(text)) continue;
    const port = defaultPort(text);
    assert.ok(port, `${name}/compat/open-ui.mjs 里认不出默认端口（写成 DEFAULT_PORT = 数字）`);
    used.push({ name, what: '独立启动', from: port, to: port + TRIES - 1 });
  }
  const clash = [];
  used.forEach((a, i) => used.slice(i + 1).forEach(b => { if (a.name !== b.name && a.from <= b.to && b.from <= a.to) clash.push(`${a.name} ${a.what} ${a.from} ↔ ${b.name} ${b.what} ${b.from}`); }));
  assert.deepEqual(clash, [], '给其中一个换个没人用的端口');
});
