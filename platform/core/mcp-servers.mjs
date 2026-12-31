// 用户自己在各家 Agent 里配的本机 MCP 服务（起一条命令的那种）：跟着 Agent 一直开着、等它来问，不是在干活。
// core/cluster.mjs 拿进程的命令行来对，对得上的不当成后台命令。
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { claudeDir, claudeJson, codexDir } from '../lib/agent/dirs.mjs';
import { IS_WIN } from '../lib/portable.mjs';

// 读不懂的（写坏了，或 Agent 正写到一半）回 null：有上回读好的接着用，没有当空
const fromJson = text => { try { const j = JSON.parse(text); return [j, ...Object.values(j?.projects || {})].flatMap(x => Object.values(x?.mcpServers || {})); } catch { return null; } };
// Claude 的插件自带的服务（插件目录里的 .mcp.json，或 .claude-plugin/plugin.json 里的 mcpServers）：
// 服务清单可以包在 mcpServers 里也可以直接摆在最外层；命令里的 ${CLAUDE_PLUGIN_ROOT} 换成插件目录
const pluginRoots = text => { try { return Object.values(JSON.parse(text)?.plugins || {}).flat().map(p => p?.installPath).filter(p => typeof p === 'string' && p); } catch { return null; } };
function fromPlugin(text, root) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  const box = j && typeof j.mcpServers === 'object' ? j.mcpServers : j;
  const sub = v => (typeof v === 'string' ? v.replaceAll('${CLAUDE_PLUGIN_ROOT}', root) : v);
  return Object.values(box && typeof box === 'object' ? box : {}).filter(x => x && typeof x === 'object' && typeof x.command === 'string')
    .map(x => ({ ...x, command: sub(x.command), args: Array.isArray(x.args) ? x.args.map(sub) : [] }));
}
// Codex 的 config.toml：只认 [mcp_servers.<名>] 段里的 command 和 args
const STR = '"(?:[^"\\\\]|\\\\.)*"|\'[^\']*\'';
const unquote = s => { if (s[0] === "'") return s.slice(1, -1); try { return JSON.parse(s); } catch { return s.slice(1, -1); } };
function fromToml(text) {
  return text.split(/^(?=[ \t]*\[)/m).filter(s => /^\s*\[\s*mcp_servers\s*\.[^\]]+\]/.test(s)).map(s => {
    const command = new RegExp(`^\\s*command\\s*=\\s*(${STR})`, 'm').exec(s)?.[1];
    const args = new RegExp(`^\\s*args\\s*=\\s*\\[((?:[\\s,]|#[^\\n]*|${STR})*)\\]`, 'm').exec(s)?.[1] || '';
    return { command: command ? unquote(command) : '', args: (args.replace(/^\s*#.*$/gm, '').match(new RegExp(STR, 'g')) || []).map(unquote) };
  });
}

// 去掉引号、多余空格，反斜杠统一：配置里写的和进程表里看到的才对得上
const flat = s => String(s || '').replace(/["']/g, '').replace(/\\/g, '/').replace(/\s+/g, ' ').trim();
const family = s => flat(s).split('/').at(-1).toLowerCase().replace(/\.(?:exe|cmd)(?=\s|$)/g, '').replace(/[\d.]+$/, '');

// 回一个函数：这条命令行是不是清单里的某个服务
export function mcpMatcher(servers, { win = IS_WIN } = {}) {
  const norm = s => (win ? s.toLowerCase() : s);
  const list = (servers || []).filter(s => s && typeof s.command === 'string' && s.command.trim()).map(s => {
    const npx = family(s.command) === 'npx', args = (Array.isArray(s.args) ? s.args : []).map(String).filter(a => !(npx && /^(?:-y|--yes)$/.test(a)));
    return { command: flat(s.command), kin: npx ? ['npx', 'npm exec', 'npx -y', 'npx --yes'] : [family(s.command)], args: flat(args.join(' ')) };
  });
  return cmd => {
    const c = flat(cmd);
    const cn = norm(c);
    return list.some(s => {
      if (s.command.includes('/')) { const whole = norm([s.command, s.args].filter(Boolean).join(' ')); if (cn === whole || cn.endsWith(` ${whole}`)) return true; }
      if (!s.args) return family(c) === s.kin[0] && !c.includes(' ');
      return c.endsWith(` ${s.args}`) && s.kin.includes(family(c.slice(0, -s.args.length - 1)));
    });
  };
}

// dirs：各段对话的目录（它自己的 .mcp.json）；另读 Claude 装的插件自带的服务。文件没变就用上次读的
export function createMcpServers({ homeDir = homedir() } = {}) {
  const cache = new Map();
  async function read(file, parse) {
    const s = await stat(file).catch(() => null), key = s ? `${s.mtimeMs}:${s.size}` : '';
    const was = cache.get(file);
    if (was?.key === key) return was.list;
    const list = s ? parse(await readFile(file, 'utf8').catch(() => '')) : [];
    // 读不懂的不记下这一版：接着用上回读好的，下回再读
    if (list === null) return was?.list || [];
    // 刚写过的先不当成没变：时钟粗的系统上，一眨眼又改一次、大小也一样，时间和大小都看不出来
    cache.set(file, { key: s && Date.now() - s.mtimeMs < 2000 ? null : key, list });
    return list;
  }
  async function plugins() {
    const roots = await read(path.join(claudeDir(homeDir), 'plugins', 'installed_plugins.json'), pluginRoots);
    return (await Promise.all([...new Set(roots)].flatMap(r => [read(path.join(r, '.mcp.json'), t => fromPlugin(t, r)), read(path.join(r, '.claude-plugin', 'plugin.json'), t => fromPlugin(t, r))]))).flat();
  }
  return async (dirs = []) => (await Promise.all([
    read(claudeJson(homeDir), fromJson), plugins(), read(path.join(codexDir(homeDir), 'config.toml'), fromToml), read(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), fromJson),
    ...[...new Set(dirs.filter(Boolean))].map(d => read(path.join(d, '.mcp.json'), fromJson)),
  ])).flat();
}
