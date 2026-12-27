#!/usr/bin/env node
// 装猫窝的入口：先看 Node 版本，再载入正文（setup-main.mjs，用法写在那里）。
// 这个文件不许用静态 import，写法要老版本 Node 也解析得了：太老的 Node 读正文只会打出语法错误和堆栈，看不出该升级。
const [major] = process.versions.node.split('.').map(Number);
if (major < 18) {
  const fix = '要 Node.js 22.16 以上（装 Homebrew 的 Mac 跑 brew install node，Windows 跑 winget install OpenJS.NodeJS.LTS，其余到 https://nodejs.org 下载 LTS 安装包），装好新开一个终端再跑一遍这条命令';
  if (process.argv.includes('--json')) console.log(JSON.stringify({ os: process.platform, ok: false, items: [{ id: 'node', ok: false, have: process.versions.node, need: true, fix }], agents: [] }, null, 2));
  else console.log(`猫窝安装检查\n✗ node：${process.versions.node}\n    ${fix}`);
  process.exit(1);
} else {
  import('./setup-main.mjs');
}
