// 模板自带的英文：template.json / catbox.json 的 en 收成「中文 → 英文」，跟着 /i18n.js 下发，模板名、页面名和说明跟着界面语言换。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { templateWords } from '../core/theme.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('模板英文：收 name、description、各页面的 name 和 description', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tplwords-'));
  try {
    await mkdir(path.join(root, 'templates', 'trip'), { recursive: true });
    await writeFile(path.join(root, 'templates', 'trip', 'template.json'), JSON.stringify({ name: '旅游', description: '旅行工作台', en: { name: 'Travel', description: 'Trip desk', tabs: { it: { name: 'Itinerary', description: 'Calendar and map' } }, words: { '缓存（旅游）': 'Caches (Travel)' } }, tabs: [{ id: 'it', name: '行程', description: '日历和地图' }] }));
    await writeFile(path.join(root, 'catbox.json'), JSON.stringify({ name: '猫窝', en: { name: 'CatBox' } }));
    assert.deepEqual(await templateWords({ templatesDir: path.join(root, 'templates'), selfDir: root }), { 猫窝: 'CatBox', 旅游: 'Travel', 旅行工作台: 'Trip desk', 行程: 'Itinerary', 日历和地图: 'Calendar and map', '缓存（旅游）': 'Caches (Travel)' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

// 模板往「存储」「工具」两页报的条目是服务端拼出来的字，词典只认得模板自己带的
test('自媒体报给「存储」的组名、说明、保存位置都有英文', async t => {
  const dir = path.join(here, '..', '..', 'templates', 'media');
  const src = await readFile(path.join(dir, 'media', 'manage', 'tools.mjs'), 'utf8').catch(() => '');
  if (!src) return t.skip('独立导出的仓库不带自媒体模板');
  const words = await templateWords({ templatesDir: path.dirname(dir) });
  const said = [...src.matchAll(/await add\('缓存', '[^']+', '([^']+)', '([^']+)'/g)].flatMap(m => [m[1], m[2]])
    .concat([...src.matchAll(/await dep\('[^']+', '[^']+', '([^']*)', '([^']+)'/g)].flatMap(m => [m[1], m[2]]))
    .filter(s => /[\u4e00-\u9fff]/.test(s));
  assert.ok(said.length > 15, '认不出那几条了，这条测试要跟着改');
  assert.deepEqual(said.filter(s => !words[s]), []);
});

test('装着的模板都带英文：名字、介绍，每个页面的名字和说明', async () => {
  const dir = path.join(here, '..', '..', 'templates');
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const j = JSON.parse(await readFile(path.join(dir, e.name, 'template.json'), 'utf8').catch(() => 'null'));
    if (!j) continue;
    const en = (text, what) => assert.ok(text?.trim() && !/[\u4e00-\u9fff]/.test(text), `${e.name} ${what}缺英文，或英文里夹着中文：${text || ''}`);
    en(j.en?.name, '的名字'); en(j.en?.description, '的介绍');
    for (const t of j.tabs || []) { en(j.en.tabs?.[t.id]?.name, `的页面 ${t.id} 的名字`); if (t.description) en(j.en.tabs[t.id].description, `的页面 ${t.id} 的说明`); }
  }
});
