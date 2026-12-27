// 外壳界面测试共用：临时目录里几段对话、起一个平台（more 是另给 createCatbox 的，如 tls）。chats 写 { id, name, ...清单里的字段 }；用完在 finally 里 close()
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(import.meta.dirname);
export async function shellBox(chats, more = {}) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-shell-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  for (const c of chats) {
    await mkdir(path.join(top, c.id, '.catbox'), { recursive: true });
    await writeFile(path.join(top, c.id, '.catbox', 'chat.json'), JSON.stringify(c));
  }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(chats.map(c => ({ id: c.id, dir: path.join(top, c.id) }))));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), chatsDir: path.join(top, 'chats'), agentOptions: { models: async () => ({}) }, ...more });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const port = box.server.address().port;
  return { box, top, port, base: `http://127.0.0.1:${port}`, close: async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}
// 记下某个接口有没有被叫到；until(条件) 等到为止
export const until = async (what, fn, ms = 20000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`等不到：${what}`); await new Promise(r => setTimeout(r, 30)); } };
