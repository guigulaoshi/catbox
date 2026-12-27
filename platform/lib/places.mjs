// 这一套猫窝的几个根目录在哪：主服务和对话服务共用（对话服务不引主服务，改主服务不用连它一起重启）
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultHome as homeDefault, homeDir as homeOf } from './home.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 放在整套 CatBox 目录（~/CatBox/platform/）里时，默认用旁边的 runtime/、chats/、templates/、tools/；单独开源出来跑时回退到 ~/.catbox 和 ~/Workspace
export const bundleOf = dir => {
  if (path.basename(dir) !== 'platform') return '';
  const up = path.dirname(dir);
  return (existsSync(path.join(up, 'chats')) || existsSync(path.join(up, 'templates'))) ? up : '';
};
export const bundleRoot = () => bundleOf(plat);
export const defaultHome = () => homeDefault(plat);
export const homeDir = () => homeOf(plat);
export const defaultChats = () => {
  if (process.env.CATBOX_CHATS) return process.env.CATBOX_CHATS;
  const r = bundleRoot();
  if (r) return path.join(r, 'chats');
  return path.join(homedir(), 'Workspace');
};
// 平台自己的个人数据（对话清单、归档的对话、已没了的对话的档案）：对话目录的 .catbox/，随快照备份
export const personalDir = () => {
  if (process.env.CATBOX_DATA) return process.env.CATBOX_DATA;
  // 试用版、测试把 CATBOX_HOME 指到别处，个人数据跟着它；start.mjs 起正式服务时也把默认的 runtime/ 显式传进来，那不算，照样放 chats/.catbox/
  const h = process.env.CATBOX_HOME;
  const norm = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
  return h && norm(h) !== norm(defaultHome()) ? h : path.join(defaultChats(), '.catbox');
};
