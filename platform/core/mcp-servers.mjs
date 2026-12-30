// 用户自己在各家 Agent 里配的本机 MCP 服务（起一条命令的那种）：跟着 Agent 一直开着、等它来问，不是在干活。
// core/cluster.mjs 拿进程的命令行来对，对得上的不当成后台命令。
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { claudeJson, codexDir } from '../lib/agent/dirs.mjs';

const fromJson = text => { try { const j = JSON.parse(text); return [j, ...Object.values(j?.projects || {})].flatMap(x => Object.values(x?.mcpServers || {})); } catch { return []; } };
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
const family = s => flat(s).split('/').at(-1).toLowerCase().replace(/\.(?:exe|cmd)$/, '').replace(/[\d.]+$/, '');

// 回一个函数：这条命令行是不是清单里的某个服务
export function mcpMatcher(servers) {
  const list = (servers || []).filter(s => s && typeof s.command === 'string' && s.command.trim()).map(s => {
    const npx = family(s.command) === 'npx', args = (Array.isArray(s.args) ? s.args : []).map(String).filter(a => !(npx && /^(?:-y|--yes)$/.test(a)));
    return { command: flat(s.command), kin: npx ? ['npx', 'npm exec', 'npx -y', 'npx --yes'] : [family(s.command)], args: flat(args.join(' ')) };
  });
  return cmd => {
    const c = flat(cmd);
    return list.some(s => {
      if (s.command.includes('/')) { const whole = [s.command, s.args].filter(Boolean).join(' '); if (c === whole || c.endsWith(` ${whole}`)) return true; }
      if (!s.args) return family(c) === s.kin[0] && !c.includes(' ');
      return c.endsWith(` ${s.args}`) && s.kin.includes(family(c.slice(0, -s.args.length - 1)));
    });
  };
}

// dirs：各段对话的目录（它自己的 .mcp.json）。文件没变就用上次读的
export function createMcpServers({ homeDir = homedir() } = {}) {
  const cache = new Map();
  async function read(file, parse) {
    const s = await stat(file).catch(() => null), key = s ? `${s.mtimeMs}:${s.size}` : '';
    if (cache.get(file)?.key !== key) cache.set(file, { key, list: s ? parse(await readFile(file, 'utf8').catch(() => '')) : [] });
    return cache.get(file).list;
  }
  return async (dirs = []) => (await Promise.all([
    read(claudeJson(homeDir), fromJson), read(path.join(codexDir(homeDir), 'config.toml'), fromToml), read(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), fromJson),
    ...[...new Set(dirs.filter(Boolean))].map(d => read(path.join(d, '.mcp.json'), fromJson)),
  ])).flat();
}
