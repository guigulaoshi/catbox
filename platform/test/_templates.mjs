// 查模板页面的几份测试共用：模板里的源码文件，和每一页连同它引的脚本、样式
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = f => readFileSync(path.join(repoRoot, f), 'utf8');

// 源码里的页面和脚本（构建产物、第三方库、测试不算）
export const tplFiles = () => execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', '--', 'templates'], { cwd: repoRoot, encoding: 'utf8' }).split('\0')
  .filter(f => /\.(html|css|js|ts|tsx|mjs)$/.test(f) && !/\/(dist|vendor|test|node_modules)\//.test(f) && existsSync(path.join(repoRoot, f)));

// 回 [{ page, parts: Map(文件 → 内容), text, built }]：.html 页面，和脚本里拼出来的整页（built）
export function templatePages() {
  const files = tplFiles();
  const find = (from, ref) => {
    const clean = ref.replace(/[?#].*$/, ''), near = path.posix.join(path.posix.dirname(from), clean.replace(/^\//, ''));
    for (const ext of ['', '.ts', '.tsx', '.js']) if (files.includes(near + ext)) return near + ext;
    // 服务里另起了网址的：按文件名先在自己的模板里找，再到别的模板里找
    const same = files.filter(f => path.posix.basename(f) === path.posix.basename(clean)), own = from.split('/').slice(0, 2).join('/') + '/';
    // 跨模板的网址（剪辑页的 /lang.js）是自媒体服务发的
    return same.find(f => f.startsWith(own)) || (clean.startsWith('/') ? same.find(f => f.startsWith('templates/media/')) || same[0] : '');
  };
  const gather = (page, html, built) => {
    const parts = new Map([[page, html]]);
    for (const [f, src] of parts) {
      const refs = f === page ? [...src.matchAll(/<script[^>]*\ssrc="([^"]+)"/g), ...src.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)] : [...src.matchAll(/(?:\bfrom|^\s*import)\s*['"](\.[^'"]+)['"]/gm)];
      for (const [, ref] of refs) { const hit = find(f, ref); if (hit && !parts.has(hit)) parts.set(hit, read(hit)); }
    }
    return { page, parts, text: [...parts.values()].join('\n'), built };
  };
  const out = [];
  for (const f of files) {
    if (f.endsWith('.html')) out.push(gather(f, read(f), false));
    if (!f.endsWith('.mjs')) continue;
    // 脚本里拼的整页：写了 viewport 的才是给手机看的；页面里 ${常量} 引的脚本在同一个文件里
    const src = read(f);
    for (const [html] of src.matchAll(/<!doctype html>(?:(?!<!doctype html>)[\s\S])*?<\/html>/gi)) {
      if (!/<meta name="viewport"/.test(html)) continue;
      const consts = [...html.matchAll(/\$\{([A-Z_]+)\}/g)].map(([, name]) => src.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0] || '');
      const got = gather(f, html, true);
      out.push({ ...got, text: [got.text, ...consts].join('\n') });
    }
  }
  return out;
}
