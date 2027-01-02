// 可选卡片的服务端一半（lib/cards.mjs）：读清单、存开关和排序；各模板登记的卡片都写对了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCards, readCards } from '../lib/cards.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const card = async (dir, id, x = {}) => {
  await mkdir(path.join(dir, id), { recursive: true });
  await writeFile(path.join(dir, id, 'card.json'), JSON.stringify({ name: id, description: '说明', en: { name: id, description: 'About' }, preview: 'p.svg', ...x }));
  await writeFile(path.join(dir, id, 'p.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'); await writeFile(path.join(dir, id, 'card.js'), 'export default () => {}');
};

test('卡片：默认开关和顺序、改了记住、几页各记各的、没了的卡片选择留着、写错的不收', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cards-')), dir = path.join(top, 'cards'), file = path.join(top, '.catbox', 'cards.json');
  try {
    await card(dir, 'fans', { on: true, order: 1 }); await card(dir, 'heat', { on: true, order: 2 }); await card(dir, 'growth', { data: ['粉丝历史'] });
    const c = createCards({ dir, file, page: 'stats' });
    const show = l => l.cards.map(x => `${x.id}${x.on ? '+' : '-'}${x.fresh ? '*' : ''}`).join(' ');
    assert.equal(show(await c.list()), 'fans+ heat+ growth-*', '原有的照旧开着，新的关着、标出来');
    assert.equal(existsSync(file), false, '只看不写文件');
    assert.equal(show(await c.save({ seen: true })), 'fans+ heat+ growth-');
    assert.equal(show(await c.save({ on: { growth: true, fans: false }, order: ['growth', 'heat', 'fans'] })), 'growth+ heat+ fans-');
    await card(dir, 'ratio');
    assert.equal(show(await c.list()), 'growth+ heat+ fans- ratio-*', '新来的接在后面，不动排好的');
    // 这一版没有的卡片：选择留着，回来了照旧
    await rm(path.join(dir, 'growth'), { recursive: true });
    assert.equal(show(await c.save({ order: ['fans', 'heat', 'ratio'] })), 'fans- heat+ ratio-*');
    await card(dir, 'growth');
    assert.equal((await c.list()).cards.find(x => x.id === 'growth').on, true);
    await createCards({ dir, file, page: 'other' }).save({ on: { heat: false } });
    assert.equal((await c.list()).cards.find(x => x.id === 'heat').on, true, '别的页各记各的');
    const before = await readFile(file, 'utf8');
    for (const bad of [null, { on: { nope: true } }, { on: { heat: 'yes' } }, { order: ['heat', 'heat'] }, { order: ['../x'] }, { on: { __proto__x: true } }]) assert.equal((await c.handle('POST', bad)).status, 400, JSON.stringify(bad));
    assert.equal(await readFile(file, 'utf8'), before);
    // 同时改：都算数
    await Promise.all([c.save({ on: { heat: false } }), c.save({ on: { ratio: true } }), c.save({ on: { fans: true } })]);
    assert.deepEqual(Object.fromEntries((await c.list()).cards.map(x => [x.id, x.on])), { fans: true, heat: false, ratio: true, growth: true });
    // 设置文件坏了：照默认画，存的时候报错、不盖掉原件
    await writeFile(file, '{坏');
    assert.equal((await c.handle('GET')).status, 200);
    const r = await c.handle('POST', { on: { heat: true } });
    assert.deepEqual([r.status, r.body.error], [500, '没存上，稍后再试']);
    assert.equal(await readFile(file, 'utf8'), '{坏');
    // 写得不对的不列，说得出为什么
    await card(dir, 'half', { en: {} }); await rm(path.join(dir, 'half', 'card.js'));
    await writeFile(path.join(dir, 'growth', 'card.json'), `\uFEFF${await readFile(path.join(dir, 'growth', 'card.json'), 'utf8')}`);   // 开头带 BOM 的照读
    const { cards, problems } = await readCards(dir);
    assert.ok(cards.some(x => x.id === 'growth'));
    // 一个写错类型的不连累别的
    await rm(file); await card(dir, 'oops', { needs: { tools: 'ffmpeg' } }); await writeFile(path.join(dir, 'heat', 'card.json'), 'null');
    const still = await c.handle('GET');
    assert.deepEqual([still.status, still.body.cards.map(x => x.id)], [200, ['fans', 'growth', 'ratio']]);
    assert.match((await readCards(dir)).problems.join(), /heat：card\.json 读不了.*oops：needs 里的 tools、connections 要写成数组/);
    assert.ok(!cards.some(x => x.id === 'half')); assert.match(problems.join(), /half：缺 en\.name，缺 en\.description，缺 card\.js/);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('各模板 template.json 登记的卡片：页编号对得上、每张都写全、card.js 不引用外部网址', { skip: !existsSync(path.join(root, 'templates')) && '独立导出的 platform 仓库不含外部模板' }, async () => {
  const dir = path.join(root, 'templates');
  for (const t of readdirSync(dir)) {
    const f = path.join(dir, t, 'template.json');
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    for (const [page, at] of Object.entries(j.cards || {})) {
      assert.ok(j.tabs.some(x => x.id === page), `${t}：cards 里的「${page}」不是它的页`);
      const { cards, problems } = await readCards(path.join(dir, t, at));
      assert.deepEqual(problems, [], t); assert.ok(cards.length, `${t}：${at} 里没有卡片`);
      for (const c of cards) assert.doesNotMatch(readFileSync(path.join(dir, t, at, c.id, 'card.js'), 'utf8'), /import\s*\(?[^;\n]*['"]https?:/, `${t}/${c.id}`);
    }
  }
});

test('各模板的功能包各自独立：包里不引用外面的文件，别处不引用包里的', { skip: !existsSync(path.join(root, 'templates')) && '独立导出的 platform 仓库不含外部模板' }, async () => {
  const { independence } = await import('../bin/pack-check.mjs'), dir = path.join(root, 'templates');
  for (const t of readdirSync(dir)) if (existsSync(path.join(dir, t, 'template.json'))) assert.deepEqual(independence(path.join(dir, t)), [], t);
});

test('功能包引了外面的、别处引了包里的都拦得住（删掉一个不影响别的）', async () => {
  const { independence } = await import('../bin/pack-check.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'cards-ind-'));
  try {
    await writeFile(path.join(top, 'template.json'), JSON.stringify({ cards: { p: 'cards' } }));
    await card(path.join(top, 'cards'), 'a'); await card(path.join(top, 'cards'), 'b');
    await writeFile(path.join(top, 'cards', 'a', 'api.mjs'), ['node:fs', './own.mjs', '../b/api.mjs', 'left-pad'].map(x => `import ${JSON.stringify(x)};`).join('\n'));
    await writeFile(path.join(top, 'main.mjs'), `const m = await import(${JSON.stringify('./cards/a/api.mjs')});`);
    assert.deepEqual(independence(top).sort(), ['cards/a/api.mjs 引用了包外面的 ../b/api.mjs', 'cards/a/api.mjs 引用了包外面的 left-pad', 'main.mjs 引用了功能包里的 ./cards/a/api.mjs']);
  } finally { await rm(top, { recursive: true, force: true }); }
});
