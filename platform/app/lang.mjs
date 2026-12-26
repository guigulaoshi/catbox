// 桌面外壳自己的字（菜单、托盘、退出和证书的对话框、连不上的页面）用哪种语言：跟页面的界面语言走，记在应用数据目录的 lang 里，
// 页面还没载入过就看系统语言：中文开头的用中文，别的用英文。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function createLang({ file, locale = () => '' }) {
  let saved = '';
  try { saved = readFileSync(file, 'utf8').trim(); } catch { /* 没记过 */ }
  const cur = () => (['zh', 'en'].includes(saved) ? saved : /^zh/i.test(locale()) ? 'zh' : 'en');
  return {
    get cur() { return cur(); },
    t: (zh, en) => (cur() === 'en' ? en : zh),
    // 页面报来的 <html lang>；变了回 true
    set(tag) {
      const next = /^zh/i.test(tag) ? 'zh' : /^en/i.test(tag) ? 'en' : '', was = cur();
      if (!next || next === saved) return false;
      saved = next;
      try { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, next); } catch { /* 下次再记 */ }
      return next !== was;
    },
  };
}
