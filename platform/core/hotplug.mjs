// MCP 与技能无感热插拔监控：
// 监听三家 Agent 的 MCP 配置（~/.claude.json 的 mcpServers、~/.codex/config.toml 的 [mcp_servers.*]、~/.gemini/config/mcp_config.json）
// 以及技能目录变化；检测到改动后通知对话服务（4501 /api/reload）：闲着的会话只把底下的 Agent 进程收掉、下次说话再起，忙着的等本轮结束再重起（都保留聊天记录与会话编号）。
// 同时提供 POST /api/talk/reload 供脚本和设置页主动触发。
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { claudeDir, claudeJson, codexDir } from '../lib/agent/dirs.mjs';

const sha = s => createHash('sha1').update(String(s || '')).digest('hex');

// 从 Codex config.toml 里仅提取 [mcp_servers...] 段，避免无关配置改动触发误重载
export function extractCodexMcp(text = '') {
  const out = [];
  let inMcp = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const hdr = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
    if (hdr) {
      inMcp = /^mcp_servers(?:\.|$)/.test(hdr[1]);
      if (inMcp) out.push(line);
      continue;
    }
    if (inMcp) out.push(line);
  }
  return out.join('\n');
}

// 递归稳定序列化 JSON（键排序，避免键序抖动造成误判）
function stableJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
}

async function listNames(dir) {
  const entries = await readdir(dir).catch(() => null);
  return entries ? entries.filter(n => !n.startsWith('.')).sort().join(',') : '';
}

async function skillsStamp(skillsDir) {
  if (!skillsDir) return '';
  const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => null);
  if (!entries) return '';
  const parts = [];
  for (const name of entries.filter(e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).map(e => e.name).sort()) {
    const dir = path.join(skillsDir, name);
    const meta = [];
    for (const f of ['SKILL.md']) {
      const st = await stat(path.join(dir, f)).catch(() => null);
      if (st?.isFile()) meta.push(`${f}:${Math.round(st.mtimeMs)}:${st.size}`);
    }
    parts.push(`${name}(${meta.join('|')})`);
  }
  return sha(parts.join(';'));
}

export function createHotplug({ homeDir = homedir(), skillsDir = '', tokenFile = '', chat, pollMs = 5000, onReload = () => {}, onSkillsChange = () => {}, log = line => console.error(line) } = {}) {
  // 按文件 mtime+size 缓存解析结果，文件没动就不重读大文件（如 ~/.claude.json）
  const fileCache = new Map();
  let last = null, timer = null, running = false;

  async function readWithCache(file, parse) {
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) {
      fileCache.delete(file);
      return 'missing';
    }
    const key = `${Math.round(st.mtimeMs)}:${st.size}`;
    const hit = fileCache.get(file);
    if (hit && hit.key === key) return hit.val;
    const raw = await readFile(file, 'utf8').catch(() => null);
    if (raw === null) return null; // 读取瞬时失败：保留上次指纹
    const val = parse(raw);
    if (val === null) return null; // 半写入解析失败：下次再试
    fileCache.set(file, { key, val });
    return val;
  }

  async function readClaudeMcp() {
    const mcp = await readWithCache(claudeJson(homeDir), raw => {
      try {
        const j = JSON.parse(raw);
        const projMcp = {};
        if (j?.projects && typeof j.projects === 'object') {
          for (const [k, v] of Object.entries(j.projects)) {
            if (v?.mcpServers && typeof v.mcpServers === 'object' && Object.keys(v.mcpServers).length) projMcp[k] = v.mcpServers;
          }
        }
        return sha(stableJson({ mcpServers: j?.mcpServers || {}, projMcp }));
      } catch {
        return null;
      }
    });
    if (mcp === null) return null;
    const sk = await listNames(path.join(claudeDir(homeDir), 'skills'));
    return `${mcp}:${sha(sk)}`;
  }

  async function readCodexMcp() {
    const mcp = await readWithCache(path.join(codexDir(homeDir), 'config.toml'), raw => sha(extractCodexMcp(raw)));
    if (mcp === null) return null;
    const sk = await listNames(path.join(codexDir(homeDir), 'skills'));
    return `${mcp}:${sha(sk)}`;
  }

  async function readAntigravityMcp() {
    const mcp = await readWithCache(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'), raw => {
      try { return sha(stableJson(JSON.parse(raw))); } catch { return null; }
    });
    if (mcp === null) return null;
    const sk = await listNames(path.join(homeDir, '.gemini', 'skills'));
    return `${mcp}:${sha(sk)}`;
  }

  async function snapshot() {
    const [claude, codex, antigravity, skills, token] = await Promise.all([
      readClaudeMcp(),
      readCodexMcp(),
      readAntigravityMcp(),
      skillsStamp(skillsDir),
      tokenFile ? readWithCache(tokenFile, raw => sha(raw.trim())) : Promise.resolve(''),
    ]);
    return { claude, codex, antigravity, skills: `${skills}:${token ?? ''}` };
  }

  async function trigger({ id = '', agent = '', reason = 'MCP/技能配置更新', tell = '', refresh = false } = {}) {
    if (refresh) {
      const cur = await snapshot().catch(() => null);
      if (cur) last = { claude: cur.claude ?? last?.claude ?? '', codex: cur.codex ?? last?.codex ?? '', antigravity: cur.antigravity ?? last?.antigravity ?? '', skills: cur.skills ?? last?.skills ?? '' };
    }
    if (!chat?.term) return { ok: false, count: 0, ids: [], deferred: [], error: '对话服务未连接' };
    try {
      const r = await chat.term('reload', { method: 'POST', body: { id, agent, reason, ...(tell ? { tell } : {}) }, wait: 5000 });
      const j = await r.json().catch(() => ({}));
      const out = r.ok ? { ok: true, count: j.count || 0, ids: j.ids || [], deferred: j.deferred || [] } : { ok: false, status: r.status, error: j.error || '重载失败' };
      onReload({ id, agent, reason, result: out });
      if (out.ok && out.count) log(`[热插拔] ${reason} → 已重载 ${out.count} 段对话（${out.ids.join(', ')}${out.deferred?.length ? `，其中 ${out.deferred.join(', ')} 忙完后自动重载` : ''}）`);
      return out;
    } catch (e) {
      const out = { ok: false, status: e?.status || 503, error: String(e?.message || e).slice(0, 200) };
      onReload({ id, agent, reason, result: out });
      return out;
    }
  }

  async function tick() {
    if (running) return { changed: [] };
    running = true;
    try {
      const cur = await snapshot();
      if (!last) {
        last = { claude: cur.claude ?? '', codex: cur.codex ?? '', antigravity: cur.antigravity ?? '', skills: cur.skills ?? '' };
        return { changed: [] };
      }
      // 本次半写入或瞬时读失败的（null）保持旧基线
      const changed = ['claude', 'codex', 'antigravity', 'skills'].filter(k => cur[k] !== null && cur[k] !== last[k]);
      if (!changed.length) return { changed };
      if (changed.includes('skills')) {
        try { onSkillsChange('技能目录更新'); } catch { /* 通知失败不影响热插拔 */ }
        // 重载成了才记新基线：对话服务没回应时下一轮接着试，不让开着的对话一直用旧配置
        if ((await trigger({ agent: '', reason: '技能目录更新' })).ok) for (const k of changed) last[k] = cur[k];
      } else {
        for (const agent of changed) {
          if ((await trigger({ agent, reason: `${agent} MCP/技能配置更新` })).ok) last[agent] = cur[agent];
        }
      }
      return { changed };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    void tick().catch(() => {});
    timer = setInterval(() => { void tick().catch(() => {}); }, pollMs);
    timer.unref?.();
  }
  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  async function handle({ req, url, send, body }) {
    const p = url.pathname.replace(/^\/api\/talk(\/|$)/, '/api/chat$1');
    if (req.method !== 'POST' || p !== '/api/chat/reload') return false;
    const j = await body().catch(() => ({}));
    const out = await trigger({
      id: String(j.id || ''),
      agent: String(j.agent || ''),
      reason: String(j.reason || '手动热重载').slice(0, 120),
      refresh: !j.id,
    });
    send(out.ok ? 200 : (out.status || 503), out);
    return true;
  }

  return { tick, trigger, start, stop, handle };
}
