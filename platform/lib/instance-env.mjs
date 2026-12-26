// 应用包自带的那套（自包含桌面版）：对话目录、个人数据、模板、技能都在应用外面，位置只有外壳知道。外壳起服务时记进运行目录，
// 在对话里重启时（Agent 的环境里没有这几样）由 bin/start.mjs 读回来
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const FILE = 'instance-env.json', KEYS = ['CATBOX_HOME', 'CATBOX_DATA', 'CATBOX_CHATS', 'CATBOX_TEMPLATES', 'CATBOX_SKILLS', 'CATBOX_BUNDLED'];
export function writeInstanceEnv({ home, plat, env }) {
  const dir = path.join(home, 'run');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, FILE), JSON.stringify({ plat: path.resolve(plat), env: Object.fromEntries(KEYS.filter(k => env[k]).map(k => [k, env[k]])) }));
}
// 只认这一份代码自己的；环境里已经有对话目录的不用补
export function readInstanceEnv({ home, plat, env = process.env }) {
  if (env.CATBOX_CHATS) return {};
  try {
    const j = JSON.parse(readFileSync(path.join(home, 'run', FILE), 'utf8'));
    return j.plat === path.resolve(plat) ? Object.fromEntries(KEYS.filter(k => typeof j.env?.[k] === 'string').map(k => [k, j.env[k]])) : {};
  } catch { return {}; }
}
