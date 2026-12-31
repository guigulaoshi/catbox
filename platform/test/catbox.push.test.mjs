import net from 'node:net';
// CatBox 自己这一层要的结果：树照清单长出来、能加能减；对话接得上、换了 Agent 记得住；文件只给项目里面的；服务起得来停得掉；平台层不引外面的代码。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, symlink, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createTree, idOk } from '../core/tree.mjs';
import { createChats as createTalks } from '../core/chats.mjs';
import { createFiles } from '../core/files.mjs';
import { createProcs } from '../core/procs.mjs';
import { nextAfter } from '../core/schedules.mjs';
import { createCatbox } from '../server.mjs';
import { shellArgv } from '../lib/os.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
async function world() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-')), home = path.join(top, 'home'), self = path.join(top, 'self'), life = path.join(top, 'life');
  await mkdir(path.join(life, 'trip/海边'), { recursive: true }); await mkdir(path.join(life, 'kid'), { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(home, { recursive: true });
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify({ name: '生活', childrenIn: 'trip', children: [
    { id: 'kid', name: '辅导功课', dir: 'kid', tabs: [{ name: '学习', url: 'http://127.0.0.1:3100/' }], services: [{ name: '睡觉', command: 'sleep 30', port: 0 }] },
    { id: 'mail', name: '收件箱', children: [{ id: 'school', name: '工作' }] },
    { id: 'seaside', name: '海边旅游', dir: 'trip/海边', group: '旅行' },
  ] }));
  await writeFile(path.join(life, 'trip/海边/catbox.json'), JSON.stringify({ name: '海边周末', tabs: [{ name: '行程', file: 'site/index.html' }] }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' }, trash: path.join(top, 'trash') });
  return { top, home, self, life, tree };
}
const fakeAgents = (now = { id: 'claude' }) => ({ shell: async want => ({ id: want || now.id, tune: {}, start: `${want || now.id} go`, resume: '' }) });

test('存储：共享空间（toolsDir）的模型和工具归平台，项目里指向它的软链不划给项目也不重复算', async () => {
  const { createInventory, runQuiet } = await import('../core/inventory.mjs');
  const { top, home, life, tree } = await world();
  const toolsDir = path.join(top, 'tools');
  await mkdir(path.join(toolsDir, 'ace-step'), { recursive: true });
  await writeFile(path.join(toolsDir, 'ace-step/tool.json'), JSON.stringify({ name: 'ACE-Step 1.5', kind: 'model', use: '生成音乐' }));
  await writeFile(path.join(toolsDir, 'ace-step/weights.bin'), Buffer.alloc(1024 * 16));
  const link = path.join(life, 'ace-step-link'), ownData = path.join(life, 'own.dat');
  await symlink(path.join(toolsDir, 'ace-step'), link);
  await writeFile(ownData, Buffer.alloc(1024 * 8));
  const script = path.join(life, 'inv.json');
  await writeFile(script, JSON.stringify({
    tools: [{ name: '项目报的模型', items: [{ name: 'ACE-Step', path: link, size: 16384 }] }],
    storage: [{ name: '项目数据', items: [{ name: '自己的文件', path: ownData, size: 8192 }] }],
  }));
  const mf = JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8'));
  mf.inventory = `cat ${JSON.stringify(script)}`;
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify(mf));
  const codeDir = path.join(top, 'platform-code');
  await mkdir(codeDir, { recursive: true });
  await writeFile(path.join(codeDir, 'bundle.js'), Buffer.alloc(1024 * 64));
  // 主目录换成空的临时目录、机器上的命令一律当没装：只数这次摆出来的东西，不扫这台电脑
  const execute = async (cmd, args, opts) => (opts.cwd ? runQuiet(cmd, args, opts) : '');
  const inv = createInventory({ home, tree, toolsDir, codeDir, userHome: path.join(top, 'user'), execute, find: () => null });
  const res = await inv.count();
  const plat = res.sections.find(s => s.id === 'catbox'), proj = res.sections.find(s => s.id === 'life');
  const platModels = plat.groups.find(g => g.name === '模型')?.items || [];
  assert.ok(platModels.some(i => i.name === 'ACE-Step 1.5' && i.use === '生成音乐'), '共享模型归平台');
  assert.ok(!proj.groups.some(g => g.name === '项目报的模型'), '指向共享空间的软链不再算在项目里');
  assert.ok(proj.groups.some(g => g.name === '项目数据' && g.items[0].name === '自己的文件'), '项目自己的数据照常保留');
  const code = plat.groups.find(g => g.name === '平台')?.items.find(i => i.name === '平台程序');
  assert.ok(code && code.size >= 1024 * 64, '平台程序（代码连同依赖）也算进存储');
  assert.ok(res.disk.total > 0, '盘多大查得到（不靠 Mac 才有的 df 路径）');
});
