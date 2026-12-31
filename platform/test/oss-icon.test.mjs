// 导出仓库的图标只放一份：README 标题里的图标照导出后的路径直接指向模板 / 技能的 icon.svg（平台是 web/logo.svg），
// 不在 docs/images 里另存 logo 拷贝——拷贝不会跟着图标一起改，仓库首页就会挂着旧图标
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
// 导出出去的仓库里没有导出清单，没什么可查
const manifests = [path.join(root, 'platform', 'oss.json')].filter(f => existsSync(f));
for (const kind of ['templates', 'skills']) {
  if (!existsSync(path.join(root, kind))) continue;
  for (const d of readdirSync(path.join(root, kind), { withFileTypes: true })) {
    const f = path.join(root, kind, d.name, 'oss.json');
    if (d.isDirectory() && existsSync(f)) manifests.push(f);
  }
}
const mapBack = (include, rel) => include
  .map(i => ({ to: String(i.to || '.').replace(/^\.\/?|\/$/g, ''), from: i.from }))
  .filter(i => !i.to || rel === i.to || rel.startsWith(`${i.to}/`))
  .sort((a, b) => b.to.length - a.to.length)
  .map(i => path.join(root, i.from, i.to ? rel.slice(i.to.length + 1) : rel))
  .find(f => existsSync(f));

test('导出仓库 README 的标题图标直接指向唯一那份图标，docs/images 里没有 logo 拷贝', () => {
  for (const file of manifests) {
    const { repo, include = [] } = JSON.parse(readFileSync(file, 'utf8'));
    const home = include.find(i => (i.to || '.') === '.');
    for (const i of include) {
      const imgs = path.join(root, i.from, 'docs', 'images');
      if (existsSync(imgs)) assert.deepEqual(readdirSync(imgs).filter(f => /^(logo|icon)\./i.test(f)), [], `${repo}：${i.from}/docs/images 里不放图标拷贝`);
    }
    for (const name of ['README.md', 'README.zh.md']) {
      const readme = home && path.join(root, home.from, name);
      if (!readme || !existsSync(readme)) continue;
      const src = /<h1>\s*<img[^>]*src="([^"]+)"/.exec(readFileSync(readme, 'utf8'))?.[1];
      if (!src) continue;
      const real = mapBack(include, src);
      assert.ok(real, `${repo} ${name}：标题图标 ${src} 在导出里找不到`);
      const rel = path.relative(root, real).replaceAll('\\', '/');
      assert.match(rel, /^(platform\/web\/logo\.svg|(templates|skills)\/[^/]+\/icon\.svg)$/, `${repo} ${name}：标题图标要指向图标本身，现在是 ${rel}`);
      const tpl = path.join(path.dirname(real), 'template.json');
      const declared = existsSync(tpl) && JSON.parse(readFileSync(tpl, 'utf8')).icon;
      if (declared) assert.equal(path.join(path.dirname(real), declared), real, `${repo}：标题图标就是 template.json 的 icon`);
    }
  }
});
