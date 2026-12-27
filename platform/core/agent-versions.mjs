// 当前版本与模型名来自本机 CLI，发行版本来自它的安装渠道。界面只读缓存。
import { createInterface } from 'node:readline';
import { realpath, stat } from 'node:fs/promises';
import { arch, tmpdir } from 'node:os';
import path from 'node:path';
import { agentInstallation } from '../bin/agent-update.mjs';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { findCommand, IS_MAC, IS_WIN, killTree, spawnCommand, withPath } from '../lib/os.mjs';
import { runQuiet } from './inventory.mjs';
import { BUILTIN_AGENTS } from '../lib/agent/agents.mjs';
import { claudeDir } from '../lib/agent/dirs.mjs';

export const VERSION_INTERVAL = 12 * 3600e3;
export const versionNumber = value => /\b\d+\.\d+\.\d+\b/.exec(String(value || ''))?.[0] || '';
export const installedFileAt = info => Math.max(Number(info?.birthtimeMs) || 0, Number(info?.mtimeMs) || 0);

function newer(latest, current) {
  if (!latest || !current) return false;
  const a = latest.split('.').map(Number), b = current.split('.').map(Number);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export function claudeLabels(models) {
  const aliases = new Set(['fable', 'opus', 'sonnet', 'haiku']);
  return Object.fromEntries((Array.isArray(models) ? models : [])
    .filter(m => aliases.has(m?.value) && typeof m.displayName === 'string' && /^claude-[a-z]+-\d/.test(m.resolvedModel || ''))
    .map(m => [m.value, m.displayName.slice(0, 80)]));
}

async function claudeCatalog(bin) {
  return new Promise(resolve => {
    let labels = {};
    const child = spawnCommand(bin, [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--setting-sources', 'user',
      '--settings', '{"disableAllHooks":true}',
    ], { cwd: tmpdir(), env: withPath(process.env), group: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      killTree(child.pid, 'SIGKILL');
      finish();
    }, 8000);
    function finish() { clearTimeout(timer); lines.close(); resolve(labels); }
    child.stdin.on('error', () => {});
    child.once('error', finish);
    child.once('close', finish);
    lines.on('line', line => {
      let response;
      try { response = JSON.parse(line).response; } catch { return; }
      if (response?.request_id !== 'catalog') return;
      labels = claudeLabels(response.response?.models);
      child.stdin.end();
    });
    // 只做 SDK 初始化读取模型清单。没有用户消息，也不执行 MCP、工具或 hooks。
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } }) + '\n');
  });
}

async function localVersion(agent) {
  let install = agentInstallation(agent);
  if (!install) {
    const bin = findCommand(BUILTIN_AGENTS.find(a => a.id === agent)?.bin, withPath(process.env));
    if (!bin) return null;
    install = { bin, real: await realpath(bin).catch(() => bin), channel: null };
  }
  const { bin, real, channel } = install;
  const [text, info] = await Promise.all([
    runQuiet(bin, ['--version'], { timeout: 8000 }),
    stat(real).catch(() => null),
  ]);
  const current = versionNumber(text);
  const models = agent === 'claude' && current ? await claudeCatalog(bin).catch(() => ({})) : {};
  return { channel, current, fileAt: installedFileAt(info), models };
}

async function releaseVersion(agent, channel) {
  if (!channel) return '';
  const get = async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('版本来源暂不可用');
    return r;
  };
  if (channel.kind === 'brew') {
    const r = await get(`https://formulae.brew.sh/api/${channel.type}/${encodeURIComponent(channel.name)}.json`);
    const j = await r.json();
    return versionNumber(channel.type === 'cask' ? j.version : j.versions?.stable);
  }
  if (channel.kind === 'npm' && agent !== 'claude') {
    const r = await get(`https://registry.npmjs.org/${encodeURIComponent(channel.name)}/latest`);
    return versionNumber((await r.json()).version);
  }
  if (channel.kind === 'winget') {
    const r = await get('https://api.github.com/repos/microsoft/winget-pkgs/contents/manifests/a/Anthropic/ClaudeCode');
    return (await r.json()).map(d => d.name).filter(v => /^\d+\.\d+\.\d+$/.test(v)).reduce((a, b) => newer(a, b) ? a : b, '');
  }
  if (agent === 'claude') {
    const settings = await readJson(path.join(claudeDir(), 'settings.json'), {});
    const lane = settings?.autoUpdatesChannel === 'stable' ? 'stable' : 'latest';
    return versionNumber(await (await get(`https://downloads.claude.ai/claude-code-releases/${lane}`)).text());
  }
  if (agent === 'antigravity' && ['arm64', 'x64'].includes(arch())) {
    // 与官方安装器使用同一份平台清单。只读取 JSON 的版本字段。
    const platform = IS_WIN ? 'windows' : IS_MAC ? 'darwin' : 'linux';
    const leaf = `${platform}_${arch() === 'x64' ? 'amd64' : 'arm64'}`;
    const r = await get(`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${leaf}.json`);
    return versionNumber((await r.json()).version);
  }
  return '';
}

export function createAgentVersions({ home, ids = BUILTIN_AGENTS.map(a => a.id), now = Date.now, inspect = localVersion, latest = releaseVersion, onChange = () => {} }) {
  const file = path.join(home, 'agent-versions.json');
  const read = async () => await readJson(file, null) || { agents: {}, checkedAt: 0 };
  let queue = Promise.resolve();
  const serial = job => { const next = queue.then(job); queue = next.catch(() => {}); return next; };
  const update = (ids, network) => serial(async () => {
    const data = await read(), at = now();
    const next = { ...data.agents };
    await Promise.all(ids.map(async id => {
      const before = next[id] || {};
      const local = await inspect(id).catch(() => undefined);
      if (local === undefined) { if (before.current) next[id] = { ...before, stale: true }; return; }
      if (!local) { delete next[id]; return; }
      const sameChannel = JSON.stringify(before.channel) === JSON.stringify(local.channel);
      const current = local.current || (sameChannel ? before.current : '') || '';
      const changed = current && before.current && current !== before.current;
      const installedAt = !current ? 0 : changed ? at : (sameChannel && before.installedAt) || Math.min(at, local.fileAt || 0);
      const row = { channel: local.channel, current, installedAt, localAt: at, models: Object.keys(local.models || {}).length ? local.models : current === before.current ? before.models || {} : {} };
      if (sameChannel && before.latest) { row.latest = before.latest; row.latestAt = before.latestAt; }
      if (network) {
        try {
          const found = await latest(id, local.channel);
          if (found) { row.latest = found; row.latestAt = at; }
          else if (local.channel) row.stale = true;
        } catch { row.stale = true; }
      } else if (sameChannel && before.stale) row.stale = true;
      row.canUpdate = newer(row.latest, row.current);
      next[id] = row;
    }));
    await writeJson(file, { agents: next, checkedAt: network ? at : data.checkedAt });
    onChange();
    return { checked: Object.keys(next).length, stale: Object.values(next).filter(row => row.stale).length };
  });
  return { read, check: () => update(ids, true), refresh: id => update([id], false) };
}
