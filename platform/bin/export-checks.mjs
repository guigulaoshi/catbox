#!/usr/bin/env node
// 优化的「审代码」那步先跑的两项检查（catbox-test-optimize 技能调）：在源码上跑，要私有总仓库里 catbox-export 技能的脚本，没有的跳过。
//   1. 英文界面巡检：另起一套猫窝，外壳和「系统」各页切英文，查残留中文、按钮折行、横向溢出（bin/audit-i18n.mjs）
//   2. 攻击测试：另起一套，先确认没配过设备时外面的口不开，要个配对码把口打开，再查没配对的设备、跨站、路径穿越、假凭据、配对码暴力猜都得拦住（probe.mjs）
//   导出的仓库审不审（私人词、密钥、逐文件、历史）是导出测试的事：bin/export-review.mjs
//   node platform/bin/export-checks.mjs [i18n probe]   只跑这几步；有一项没过退出码 1
import '../lib/help.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkName } from '../core/test-plan.mjs';
import { startInstance } from '../test/release/_instance.mjs';
import { scripts } from '../test/release/_export.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const only = process.argv.slice(2).filter(a => !a.startsWith('--'));
const sh = (cmd, args, opts = {}) => new Promise(resolve => {
  const out = [];
  const c = spawn(cmd, args, { cwd: plat, windowsHide: true, ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => { process.stdout.write(d); out.push(d); });
  c.stderr.on('data', d => { process.stderr.write(d); out.push(d); });
  c.on('close', code => resolve({ code: code ?? 1, text: Buffer.concat(out).toString('utf8') }));
  c.on('error', e => resolve({ code: 1, text: e.message }));
});
const lanIp = () => Object.values(networkInterfaces()).flat().find(n => n && n.family === 'IPv4' && !n.internal)?.address || '';

const steps = [
  { id: 'i18n', name: checkName('i18n'), async run() {
    const box = await startInstance();
    try {
      const pages = ['/', ...['settings', 'dev', 'tokens', 'inventory', 'context', 'trash'].map(t => `/raw/catbox/tabs/${t}/index.html?id=catbox`), '/raw/catbox/tabs/dev/index.html?id=catbox&view=procs', '/raw/catbox/tabs/dev/index.html?id=catbox&view=todo', '/raw/catbox/tabs/dev/index.html?id=catbox&view=run', '/raw/catbox/tabs/dev/run.html?tier=commit&at=0', '/raw/catbox/tabs/dev/tier.html?tier=push'];
      const r = await sh(process.execPath, ['bin/audit-i18n.mjs', ...pages.map(p => `${box.base}${p}${p.includes('?') ? '&' : '?'}lang=en`)]);
      return { ok: r.code === 0 };
    } finally { await box.stop(); }
  } },
  { id: 'probe', name: checkName('probe'), async run() {
    if (!existsSync(path.join(scripts, 'probe.mjs'))) return { skip: '没有 catbox-export 技能的 probe.mjs' };
    const ip = lanIp();
    if (!ip) return { skip: '这台没连局域网' };
    const box = await startInstance({ site: true });
    try {
      // 外面的口没开起来时，连不上也会被当成「拦住」：先确认它在听
      const siteUp = () => fetch(`https://127.0.0.1:${box.sitePort}/`).then(() => true, e => e?.cause?.code !== 'ECONNREFUSED');
      await new Promise(r => setTimeout(r, 1500));
      if (await siteUp()) return { ok: false, note: '没配过设备，外面的口却开着' };
      // 在本机要一个配对码，外面的口才开（lib/site-gate.mjs）
      await fetch(`${box.base}/api/devices/pair`, { method: 'POST', headers: { 'X-Catbox': '1' } });
      let up = false;
      for (let i = 0; i < 50 && !(up = await siteUp()); i++) await new Promise(r => setTimeout(r, 200));
      if (!up) return { ok: false, note: '要了配对码，外面的口还是没开' };
      const r = await sh(process.execPath, [path.join(scripts, 'probe.mjs'), '--lan', ip, '--lan-ports', String(box.sitePort), '--local-ports', String(box.port), '--pin'], { env: { ...process.env, CATBOX_HOME: box.home } });
      return { ok: r.code === 0 };
    } finally { await box.stop(); }
  } },
].filter(s => !only.length || only.includes(s.id));
// 步骤名打错的话一步都不跑、照样退出码 0，看着像查过了
if (!steps.length) { console.error(`没有这几步：${only.join(' ')}`); process.exit(2); }

const results = [];
for (const s of steps) {
  console.log(`\n=== ${s.name} ===`);
  const t0 = Date.now();
  let r;
  try { r = await s.run(); } catch (e) { r = { ok: false, note: e.message }; }
  results.push({ name: s.name, ok: !r.skip && !!r.ok, skipped: !!r.skip, note: r.skip || r.note || '', ms: Date.now() - t0 });
}
const fail = results.filter(r => !r.ok && !r.skipped).length;
console.log(`\n导出前检查：${results.map(r => `${r.ok ? '✔' : r.skipped ? '﹣' : '✖'} ${r.name}${r.note ? `（${r.note}）` : ''}（${Math.round(r.ms / 1000)} 秒）`).join('\n            ')}`);
process.exit(fail ? 1 : 0);
