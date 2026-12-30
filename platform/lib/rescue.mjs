// 猫窝自己出了毛病、在猫窝里又叫不动 Agent 时，给用户一段能直接发给命令行 Agent 的话：哪里坏了、程序和日志在哪、照哪份步骤查、什么不许动。
import path from 'node:path';

export const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
// problem：用户看到的那句；detail：报错原文；root：程序在哪；home：运行数据在哪（日志在它的 logs/）
export function rescueText({ problem = '', detail = '', root = '', home = '', version = '' } = {}, lang = 'zh') {
  const logs = home ? path.join(home, 'logs') : '', guide = root ? path.join(root, 'INSTALL.md') : 'INSTALL.md', what = clip(problem, 300), err = String(detail || '').trim().slice(-1500);
  return (lang === 'en' ? [
    `CatBox on this computer has a problem. Please find the cause and fix it: ${what}`,
    `The program is in ${root}${version ? ` (${version})` : ''}${logs ? `; logs are in ${logs}` : ''}.`,
    `Read “If something breaks” in ${guide} first (online: https://github.com/guigulaoshi/catbox/blob/main/INSTALL.md) and follow it.`,
    'Do not delete, move or reset anything in the chats/ and runtime/ folders or in ~/.catbox: my chats and settings are there. Tell me the cause when it is fixed.',
    ...(err ? ['', 'Error:', err] : []),
  ] : [
    `我电脑上的猫窝（CatBox）出了问题，请帮我查清原因并修好：${what}`,
    `程序在 ${root}${version ? `（${version}）` : ''}${logs ? `，日志在 ${logs}` : ''}。`,
    `先读 ${guide} 里的「出了问题」（网上也有：https://github.com/guigulaoshi/catbox/blob/main/INSTALL.md），照着查。`,
    'chats/、runtime/ 和 ~/.catbox 里的东西别删、别挪、别重置，我的对话和设置都在里面。修好以后告诉我是什么原因。',
    ...(err ? ['', '报错：', err] : []),
  ]).join('\n');
}
