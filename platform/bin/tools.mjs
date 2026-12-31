#!/usr/bin/env node
// 平台和模板要用的外部工具（清单在 platform/tools.json）：
//   node platform/bin/tools.mjs                 列出全部：装没装、多大、怎么装
//   node platform/bin/tools.mjs check <编号…>    都装了退出码 0，缺了 1
//   node platform/bin/tools.mjs ensure <编号>    缺了就装：要密码或手动下载的打印给用户看的命令（退出码 2）；
//                                               几百兆以上的先问用户（退出码 3），用户同意了加 --yes 再跑
//   node platform/bin/tools.mjs install <编号>   等于 ensure --yes
// 装好后通知正在跑的 CatBox 刷新「开发 › 依赖」和等着工具的页面。
import '../lib/help.mjs';
import { createTools, ASK_MB } from '../core/tools.mjs';
import { defaultTools } from '../server.mjs';
import { testHome } from '../core/dev.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [cmd = 'list', ...rest] = process.argv.slice(2);
if (!['list', 'check', 'ensure', 'install'].includes(cmd)) {
  console.error('用法：node platform/bin/tools.mjs [list | check <编号…> | ensure <编号> [--yes] | install <编号>]');
  process.exit(2);
}
const yes = rest.includes('--yes') || cmd === 'install';
const ids = rest.filter(a => !a.startsWith('--'));
// 数据目录：在工作树里跑也记进主目录的 runtime/（和测试记录同一个算法），不落到 ~/.catbox
const tools = createTools({ toolsDir: defaultTools(), home: testHome(path.dirname(path.dirname(fileURLToPath(import.meta.url)))) });
const all = await tools.list({ fresh: true });
const pick = id => all.find(t => t.id === id) || (console.error(`清单里没有「${id}」，有：${all.map(t => t.id).join('、')}`), process.exit(2));
const how = t => (t.install.how === 'user' ? `${t.install.why === 'brew' ? '先装 Homebrew（要输开机密码，请用户在终端里跑）：' : '请用户自己跑：'}${t.install.text}${t.install.then ? `，再跑 ${t.install.then}` : ''}` : t.install.how === 'none' ? '这台电脑上没有现成的装法' : '平台能直接装');
const tell = () => fetch(`${(process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`)}/api/tools/refresh`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(3000) }).catch(() => {});

if (cmd === 'list') {
  for (const t of all) console.log(`${t.installed ? '✔' : '·'} ${t.id.padEnd(12)} ${t.name}（约 ${t.size} MB）${t.use}${t.installed ? '' : `\n    ${how(t)}`}`);
} else if (cmd === 'check') {
  const lack = (ids.length ? ids : all.map(t => t.id)).map(pick).filter(t => !t.installed);
  for (const t of lack) console.log(`缺 ${t.id}：${how(t)}`);
  process.exit(lack.length ? 1 : 0);
} else if (cmd === 'ensure' || cmd === 'install') {
  if (!ids.length) { console.error('用法：node platform/bin/tools.mjs ensure <编号> [--yes]'); process.exit(2); }
  for (const t of ids.map(pick)) {
    if (t.installed) { console.log(`${t.id} 已经装好了`); continue; }
    if (t.install.how !== 'auto') { console.log(`${t.id} 要用户自己装：${how(t)}`); process.exit(2); }
    if (t.size >= ASK_MB && !yes) { console.log(`${t.id}（${t.name}）约 ${t.size} MB，先问用户要不要装；同意了加 --yes 再跑这条命令。`); process.exit(3); }
    console.log(`正在装 ${t.id}（约 ${t.size} MB）……`);
    const r = await tools.install(t.id);
    const ok = r.already || await r.done;
    await tell();
    if (!ok) { const now = (await tools.list({ fresh: true })).find(x => x.id === t.id); console.log(`没装上：${now.error}，日志 ${now.log}`); process.exit(1); }
    console.log(`${t.id} 装好了`);
  }
} else { console.error('用法：node platform/bin/tools.mjs [list | check <编号…> | ensure <编号> [--yes] | install <编号>]'); process.exit(2); }
