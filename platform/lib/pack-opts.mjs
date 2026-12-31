// Windows 桌面外壳打包时带哪些东西进 resources、app/ 里哪些不带
import path from 'node:path';

// 交叉打包不带 repo.json：里面是这台构建机的目录
export const packResources = (tmp, cross) => [...(cross ? [] : [path.join(tmp, 'repo.json')]), path.join(tmp, 'icon.png'), path.join(tmp, 'icon.ico')];
export const PACK_IGNORE = [/^\/node_modules\/\.cache/, /^\/node_modules\/\.package-lock\.json$/, /^\/\.gitignore$/, /^\/icon-render\.mjs$/];
