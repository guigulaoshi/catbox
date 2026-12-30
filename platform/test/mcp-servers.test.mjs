// 用户自己配的 MCP 服务一直开着等人问，不当成后台命令；真的后台命令照样算，显示的是脚本名不是截断的长路径
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCluster } from '../core/cluster.mjs';
import { createMcpServers, mcpMatcher } from '../core/mcp-servers.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('照配置认进程：换了程序路径、版本号、引号、反斜杠都对得上；同一个脚本换了参数、别的命令不算', () => {
  const is = mcpMatcher([
    { command: 'python3', args: ['/home/a/tools/notes_server.py', '--stdio'] }, { command: 'npx', args: ['-y', '@acme/files', '/data'] },
    { command: '/home/a/bin/my-server' }, { command: 'node', args: ['C:\\tools\\srv\\index.js'] }, { command: 'uv', args: ['run', 'srv.py'] }, { url: 'https://example.com/mcp' },
  ]);
  for (const c of ['python3 /home/a/tools/notes_server.py --stdio', '/Library/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python /home/a/tools/notes_server.py --stdio', '/usr/bin/python3.12 /home/a/tools/notes_server.py --stdio',
    'npm exec @acme/files /data', '/home/a/bin/my-server', 'bash /home/a/bin/my-server', '"C:\\Program Files\\nodejs\\node.exe" "C:\\tools\\srv\\index.js"', 'uv run srv.py']) assert.equal(is(c), true, c);
  for (const c of ['python3 /home/a/tools/notes_server.py --rebuild', 'python3 /home/a/tools/other.py --stdio', 'node build.mjs C:\\tools\\srv\\index.js', 'uv run srv.py --once', 'node']) assert.equal(is(c), false, c);
});

test('各家的配置都读得到（Claude 全局和按目录的、Codex 的多行写法、Gemini、对话自己的 .mcp.json）；写坏了的当没有', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-mcp-')), old = { c: process.env.CODEX_HOME, k: process.env.CLAUDE_CONFIG_DIR };
  delete process.env.CODEX_HOME; delete process.env.CLAUDE_CONFIG_DIR;
  try {
    const proj = path.join(home, 'proj');
    for (const d of ['.codex', path.join('.gemini', 'config'), 'proj', 'bad']) await mkdir(path.join(home, d), { recursive: true });
    await writeFile(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { a: { command: 'a' } }, projects: { '/x': { mcpServers: { b: { command: 'b' } } } } }));
    await writeFile(path.join(home, '.codex', 'config.toml'), 'model = "x"\n[mcp_servers.c]\ncommand = "python3"\nargs = [\n  "/t/s.py", # 说明\n  \'--stdio\',\n]\n[mcp_servers.c.env]\nK = "v"\n[other]\ncommand = "no"\n');
    await writeFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { d: { command: 'd' } } }));
    await writeFile(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { e: { command: 'e' } } }));
    await writeFile(path.join(home, 'bad', '.mcp.json'), '{坏');
    const got = await createMcpServers({ homeDir: home })([proj, path.join(home, 'bad')]);
    assert.deepEqual(got.filter(s => s.command).map(s => s.command).sort(), ['a', 'b', 'd', 'e', 'python3']);
    assert.deepEqual(got.find(s => s.command === 'python3').args, ['/t/s.py', '--stdio']);
  } finally {
    if (old.c !== undefined) process.env.CODEX_HOME = old.c; if (old.k !== undefined) process.env.CLAUDE_CONFIG_DIR = old.k;
    await rm(home, { recursive: true, force: true });
  }
});

test('闲着的对话只开着自己配的 MCP：不显示后台任务；真的长命令照样显示，写脚本名', async () => {
  const chatServer = path.join(plat, 'chat-server.mjs');
  const run = extra => createCluster({
    tree: { nodes: async () => [{ id: 'demo', name: '演示', dir: '/tmp/demo-chat', missing: false }] }, selfDir: plat, cwdOf: async () => 'p200\nn/tmp/demo-chat\n',
    mcpServers: async () => [{ command: 'python3', args: ['/home/a/tools/notes_server.py'] }],
    ps: async () => [`100 1 10:00 node ${chatServer}`, '200 100 05:00 /usr/local/bin/codex app-server', '201 200 05:00 /usr/bin/python3 /home/a/tools/notes_server.py', ...extra].join('\n'),
  }).snapshot('demo').then(s => s.nodes.filter(n => n.kind === 'job'));
  assert.deepEqual(await run([]), []);
  const jobs = await run(['202 200 02:30 /usr/bin/python3 /home/a/very/long/path/that/would/be/cut/before/the/name/of/the/script/import_all.py --fast']);
  assert.deepEqual(jobs.map(j => j.task), ['python3 import_all.py --fast']);
});
