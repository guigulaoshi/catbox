// 命令行说中文还是英文：跟界面语言走（setup.mjs --lang 定的、设置里改的），没定过说中文。say(中文, 英文) 回该用的那句
import { readFileSync } from 'node:fs';
import { settingFile, THEME } from './personal.mjs';

export function cliSay({ home, data, lang = '' }) {
  if (!lang) try { lang = JSON.parse(readFileSync(settingFile(home, data, THEME), 'utf8')).lang; } catch { /* 还没定过 */ }
  return lang === 'en' ? (_zh, en) => en : zh => zh;
}
