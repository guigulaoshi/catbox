// 改了哪些文件要重启哪个服务：只有主服务、对话服务起来时加载进内存的才要。网页、页面、测试、脚本、说明改了马上生效或跟服务无关。
// 「设置 › 通用 › 版本」说不说要重启、合代码时的提醒、代码比服务新才重启，都照这一份判断。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const relOf = (platDir, f) => `platform/${path.relative(platDir, f).split(path.sep).join('/')}`;
// 从 entry 起直接、间接引到的平台文件（页面跟服务共用的脚本也在里面）
function loadedFiles(platDir, entry) {
  const seen = new Set(), queue = [path.join(platDir, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g)) queue.push(path.resolve(path.dirname(file), m[1]));
  }
  return [...seen];
}
export const loadedBy = (platDir, entry) => new Set(loadedFiles(platDir, entry).map(f => relOf(platDir, f)));
export const chatServerFiles = platDir => loadedBy(platDir, 'chat-server.mjs');
// 服务起来时读的清单：平台根上和 core/、lib/ 里的 json
const LIST = /^platform\/(?:(?!package(?:-lock)?\.json$)[^/]+|(?:core|lib)\/.+)\.json$/;
// files：改过的文件（相对仓库根）。回 { main, chat }：主服务、对话服务要不要重启
export function restartScope(platDir, files) {
  const main = loadedBy(platDir, 'server.mjs'), chat = chatServerFiles(platDir);
  // 删掉的文件引不到了，按放在哪算；core/、lib/ 里还没引到的也算上，宁可多重启一次
  const back = f => /^platform\/(?:core|lib)\/.+\.m?js$/.test(f) && !/^platform\/lib\/(?:agent|term)\/[^/]+\.js$/.test(f);
  return {
    main: files.some(f => main.has(f) || LIST.test(f) || back(f) || f === 'platform/server.mjs'),
    chat: files.some(f => chat.has(f) || /^platform\/lib\/(?:agent|term)\/.+\.(?:mjs|json)$/.test(f) || f === 'platform/chat-server.mjs'),
  };
}
// 两个服务会加载的全部文件（绝对路径）：拿来比改动时间
export function serverFiles(platDir) {
  const json = dir => { try { return readdirSync(path.join(platDir, dir), { withFileTypes: true, recursive: dir !== '.' }).filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name)); } catch { return []; } };
  const lists = ['.', 'core', 'lib'].flatMap(json).filter(f => LIST.test(relOf(platDir, f)));
  return [...new Set([...loadedFiles(platDir, 'server.mjs'), ...loadedFiles(platDir, 'chat-server.mjs'), ...lists])];
}
