// 快照里的 Agent 设置不带密钥：MCP 的 env、headers、token、带凭据的网址、命令行里夹着的都抹掉；原件不动，别的内容一字不差（全是编的数据）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanConfig, cleanCopies, cleanText, GONE, readManifest, refillText, restoreConfigs, scanToml } from '../core/agent-config.mjs';
import { agentConfigs } from '../core/snapshot-plan.mjs';

const K = n => `FAKE${n}x9y8z7w6v5u4t3s2r1q0`;   // 编的密钥，各处编号不同，漏了哪个看得出
const claude = {
  numStartups: 3, userID: 'abc', primaryApiKey: K(1), additionalModelCostsCache: { m: { inputTokens: 5 } }, tipsHistory: { 'effort-step-keys': 2 },
  customApiKeyResponses: { approved: [K(2)], rejected: [] },
  oauthAccount: { emailAddress: 'someone@example.com' },
  mcpServers: {
    files: { command: 'npx', args: ['-y', '@example/files', '/Users/someone/docs'] },
    'my-token': { command: 'node', args: ['server.js', '--api-key', K(3), `--auth-token=${K(4)}`, '--port', '8080'], env: { SERVICE_TOKEN: K(5), REGION: K(6), PORT: 8 } },
    web: { type: 'http', url: `https://user:${K(7)}@mcp.example.com/v1?api_key=${K(8)}&region=eu`, headers: { Authorization: `Bearer ${K(9)}`, 'X-Trace': K(10) } },
    path: { type: 'sse', url: `https://mcp.example.com/s/${K(11)}/mcp` },
    curl: { command: 'sh', args: ['-c', `curl -H "Authorization: Bearer ${K(12)}" -u me:${K(13)} https://example.com`] },
  },
  projects: { '/Users/someone/my-token': { allowedTools: ['Bash(ls)'], mcpServers: { deep: { env: { A: K(14) } } } } },
};
const toml = `# 注释里的 [x] 和 "引号" 不影响
model = "gpt-x"
notify = ["say", "好了"]
approval_policy = 'never'

[mcp_servers."my server"]
command = "npx"
args = [
  "-y", # 说明
  "--api-key", "${K(1)}",
  "--name", "plain",
]
env = { API_KEY = "${K(2)}", "odd.name" = '${K(3)}', N = 7 }
enabled = true
startup_timeout_sec = 20

[mcp_servers.web]
url = "https://mcp.example.com/mcp?token=${K(4)}"
bearer_token_env_var = "WEB_TOKEN"
http_headers = { "X-Any" = "${K(5)}" }
env_http_headers = { Authorization = "WEB_AUTH" }

[mcp_servers.web.env]
MULTI = """
${K(6)}
第二行"""

[model_providers.own]
base_url = "https://example.com/v1"
env_key = "OWN_KEY"
experimental_bearer_token = "${K(7)}"

[shell_environment_policy.set]
SOME = "${K(8)}"

[projects."/Users/someone/a.b"]
trust_level = "trusted"
since = 2026-01-02 03:04:05

[[hooks.list]]
command = "run --token ${K(9)} --max-tokens 100"
`;
const leaks = s => [...new Set(s.match(/FAKE\d+x/g) || [])];

test('JSON：密钥一个不剩，别的都在；说得出抹了哪几处', () => {
  const { text, gone } = cleanConfig(JSON.stringify(claude), '/x/.claude.json'), out = JSON.parse(text);
  assert.deepEqual(leaks(text), []);
  assert.deepEqual([out.numStartups, out.userID, out.additionalModelCostsCache, out.tipsHistory, out.oauthAccount], [3, 'abc', claude.additionalModelCostsCache, claude.tipsHistory, claude.oauthAccount]);
  assert.deepEqual(out.mcpServers.files, claude.mcpServers.files, '没密钥的服务一字不差');
  assert.deepEqual(out.mcpServers['my-token'].args, ['server.js', '--api-key', GONE, `--auth-token=${GONE}`, '--port', '8080']);
  assert.equal(out.mcpServers.web.url, `https://${GONE}@mcp.example.com/v1?api_key=${GONE}&region=eu`);
  assert.deepEqual(out.projects['/Users/someone/my-token'].allowedTools, ['Bash(ls)'], '路径里带 token 字样的不误伤');
  for (const x of ['primaryApiKey', 'mcpServers › my-token › env › SERVICE_TOKEN', 'mcpServers › web › headers › X-Trace', 'projects › /Users/someone/my-token › mcpServers › deep › env › A']) assert.ok(gone.includes(x), `${x}\n${gone.join('\n')}`);
  assert.deepEqual(cleanConfig(text, 'a.json').gone, gone, '抹过的再抹一遍还说得出要重填哪几处');
  const plain = '{ "a": 1,\n "mcpServers": {"x": {"command": "npx"}} }';
  assert.deepEqual(cleanConfig(plain, 'a.json'), { text: plain, gone: [] }, '没有密钥的原样');
  assert.equal(JSON.parse(cleanConfig(`{ // 说明\n "url": "https://a.example/x", /* 块 */ "env": {"A": "${K(1)}"}, }`, 'a.json').text).env.A, GONE, '带注释和尾逗号的也认');
});

test('TOML：各种写法里的密钥都抹掉，注释、排版、别的值不动；写坏的报错不放行', () => {
  const { text, gone } = cleanConfig(toml, '/x/config.toml');
  assert.deepEqual(leaks(text), []);
  assert.ok(!text.includes('第二行'), '多行的整段抹掉');
  for (const keep of ['# 注释里的 [x] 和 "引号" 不影响', 'notify = ["say", "好了"]', "approval_policy = 'never'", '"-y", # 说明', '"--name", "plain",', 'enabled = true', 'bearer_token_env_var = "WEB_TOKEN"', 'Authorization = "WEB_AUTH"', 'env_key = "OWN_KEY"', 'since = 2026-01-02 03:04:05', '--max-tokens 100']) assert.ok(text.includes(keep), keep);
  const by = Object.fromEntries(scanToml(text).values.map(v => [v.at.join('/'), v.value]));
  assert.equal(by['mcp_servers/my server/env/odd.name'], GONE);
  assert.equal(by['mcp_servers/web/env/MULTI'], GONE);
  assert.equal(by['projects//Users/someone/a.b/trust_level'], 'trusted');
  assert.ok(gone.includes('mcp_servers › my server › env › API_KEY') && gone.includes('hooks › list › command'));
  for (const bad of ['a = ', 'a = "没收尾', '[x', 'a "b"', 'a = 1 b = 2', 'x']) assert.throws(() => cleanConfig(bad, 'a.toml'), SyntaxError, bad);
});

test('一段字里夹着的：令牌、请求头、参数、网址；变量引用和占位不算', () => {
  for (const s of [`export MY_TOKEN=${K(1)}`, `X-Api-Key: ${K(1)}`, `Bash(curl -H 'Authorization: Basic ${K(1)}')`, `tool --password "${K(1)}"`, `https://a:${K(1)}@example.com/x`]) assert.deepEqual(leaks(cleanText(s)), [], s);
  assert.equal(cleanText(`用 ${'ghp_'}${'a1'.repeat(12)} 登录`), `用 ${GONE} 登录`);
  for (const s of ['TOKEN=$TOKEN', 'Authorization: Bearer ${KEY}', 'API_KEY=<你的钥匙>', '--max-tokens 4096', 'tokens: 100', 'https://example.com/a?page=2&sort=key', 'git@example.com:a/b.git', 'token 是什么：说明']) assert.equal(cleanText(s), s);
});

test('拍快照前：有密钥的换成拷贝、没有的照旧、读不懂的不备并报一句；原件不动；恢复放回原处不覆盖，列得出要重填哪些', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'agent-config-'));
  const put = (f, s) => { const p = path.join(top, f); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, s); return p; };
  try {
    const user = path.join(top, 'user'), root = path.join(top, 'CatBox'), data = path.join(root, 'chats', '.catbox');
    const files = {
      claude: put('user/.claude.json', JSON.stringify(claude)), codex: put('user/.codex/config.toml', toml), rules: put('user/.codex/rules/default.rules', `prefix_rule(["curl", "Authorization: Bearer ${K(1)}"])\n`),
      auto: put('user/.codex/automations/a/automation.toml', 'prompt = "看看"\n'), broken: put('user/.gemini/settings.json', '{ 坏的'), agents: put('CatBox/chats/.catbox/agents.json', JSON.stringify({ custom: [{ id: 'own', name: '自己的', command: `own --api-key ${K(2)}` }] })),
      chat: put('CatBox/chats/a/.mcp.json', JSON.stringify({ mcpServers: { x: { env: { A: K(3) } } } })), deep: put('CatBox/chats/a/旧版/.claude/settings.local.json', JSON.stringify({ permissions: { allow: [`Bash(X_TOKEN=${K(4)} run)`] } })),
    };
    put('user/.claude/projects/p/memory/m.md', `记忆里写着 X_TOKEN=${K(5)}`);
    put('CatBox/chats/h/.catbox-nobackup', ''); put('CatBox/chats/h/.mcp.json', '{'); put('CatBox/runtime/.mcp.json', '{'); put('CatBox/tools/t/.mcp.json', '{');
    try { symlinkSync(files.chat, path.join(root, 'chats', 'link.json')); } catch { /* Windows 普通用户建不了 */ }
    const before = Object.fromEntries(Object.values(files).map(f => [f, readFileSync(f, 'utf8')]));
    const said = [], list = agentConfigs({ root, home: user, tops: [root], dataDir: data });
    assert.ok(!list.some(f => /memory|runtime|tools|[\\/]h[\\/]/.test(path.relative(top, f))), list.join('\n'));
    const go = () => cleanCopies({ files: list, dir: data, onWarn: w => said.push(w) });
    const { exclude } = go();
    assert.deepEqual([...exclude].sort(), [files.claude, files.codex, files.rules, files.broken, files.agents, files.chat, files.deep].sort(), '没有密钥的（automation.toml）照旧直接备');
    assert.equal(said.length, 1); assert.match(said[0], /settings\.json：读不懂/);
    for (const [f, s] of Object.entries(before)) assert.equal(readFileSync(f, 'utf8'), s, '原件不动');
    const out = path.join(data, 'agent-config');
    for (const n of readdirSync(out)) assert.deepEqual(leaks(readFileSync(path.join(out, n), 'utf8')), [], n);
    const names = readdirSync(out).sort(); go(); assert.deepEqual(readdirSync(out).sort(), names, '每次重做，名字不变');
    const saved = readManifest(readFileSync(path.join(out, 'manifest.json'), 'utf8')), dest = path.join(top, 'back');
    const at = f => path.join(dest, path.relative(top, f)), mine = at(files.chat);
    mkdirSync(path.dirname(mine), { recursive: true }); writeFileSync(mine, '我的');
    const back = restoreConfigs(saved, { at, read: n => readFileSync(path.join(out, n), 'utf8') });
    assert.equal(readFileSync(mine, 'utf8'), '我的', '已经有的不覆盖');
    assert.equal(JSON.parse(readFileSync(at(files.claude), 'utf8')).mcpServers.web.headers.Authorization, GONE);
    assert.match(refillText(back), /config\.toml\n(?: {2}- .+\n)* {2}- mcp_servers › my server › env › API_KEY/);
    // 密钥都拿掉了：不留旧拷贝
    for (const f of Object.values(files)) writeFileSync(f, /\.toml$/.test(f) ? 'a = 1\n' : '{}');
    assert.deepEqual(go().exclude, []); assert.ok(!existsSync(out));
    assert.deepEqual(readManifest('{"files":[{"from":"/a","copy":"../../x"},{"from":"/a","copy":".."}]}'), [], '清单里的拷贝名带路径的不认');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('注释掉的旧配置、键名里的令牌、别的写法也抹；普通的话和选项不误伤', () => {
  const t = cleanConfig([`# api_key = "${K(1)}"`, '# [mcp_servers.old.env]', '# FOO = "hunter2pass"', '# 说明：token 从后台取', 'model = "gpt-x" # 原来的 token: ' + K(2), '[mcp_servers.a]', 'auth = "oauth"', `# env = { BAR = "${K(3)}" }`, `# model = "gpt-y"`, `[hooks."run sk-${K(4)}"]`, 'on = true', ''].join('\r\n'), 'a.toml');
  assert.deepEqual(leaks(t.text), []); assert.ok(!t.text.includes('hunter2'), t.text);
  for (const keep of ['说明：token 从后台取', 'auth = "oauth"', '# model = "gpt-y"', '[mcp_servers.a]\r\n']) assert.ok(t.text.includes(keep), `${keep}\n${t.text}`);
  assert.ok(t.gone.includes('注释')); scanToml(t.text);
  for (const s of [`{ "a": 1 /* "apiKey": "${K(1)}" */ }`, `{ // "env": { "X": "短的" }\n "a": 1 }`]) { const j = cleanConfig(s, 'a.json'); assert.deepEqual(JSON.parse(j.text), { a: 1 }); assert.deepEqual(j.gone, ['注释']); }
  assert.equal(cleanConfig('{ "a": 1 // 普通说明\n }', 'a.json').text, '{ "a": 1 // 普通说明\n }');
  assert.deepEqual(leaks(cleanConfig(JSON.stringify({ allow: { [`Bash(x sk-${K(1)})`]: true } }), 'a.json').text), []);
  assert.deepEqual(leaks(cleanConfig(`api_key: ${K(1)}\nname: x\n`, 'a.yaml').text), []);
  for (const s of ['ssh://git@example.com/a/b.git', 'git+ssh://git@example.com/a.git', 'https://git@example.com/a.git', 'Authorization: required', 'authorization: 先问用户', 'Cookie: 用浏览器里的']) assert.equal(cleanText(s), s);
  assert.deepEqual(leaks(cleanText(`https://${K(1)}@example.com/a.git ssh://me:${K(2)}@example.com Authorization: ${K(3)}`)), []);
});

test('两次快照叠在一起、个人数据目录写不进：不少备也不整个失败；没有扩展名的、.env 也看', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'agent-config-2-')), put = (f, s) => { const p = path.join(top, f); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, s); return p; };
  try {
    const dir = path.join(top, 'data'), a = put('a.json', JSON.stringify({ apiKey: K(1) })), mods = path.join(top, 'mods');
    put('mods/.env', `MY_TOKEN=${K(2)}\n`); put('mods/config', `token: ${K(3)}\n`); put('mods/x.toml.bak', `api_key = "${K(4)}"\n`); put('mods/a.png', 'x');
    const first = cleanCopies({ files: [a, mods], dir });
    assert.equal(first.files.length, 4);
    // 后一次少了一份：只清那一份，别的原地不动
    writeFileSync(a, '{}');
    const at = path.join(dir, 'agent-config', first.files[1].copy), was = readFileSync(at, 'utf8');
    cleanCopies({ files: [a, mods], dir });
    assert.equal(readFileSync(at, 'utf8'), was); assert.equal(readdirSync(path.join(dir, 'agent-config')).length, 4);
    writeFileSync(a, JSON.stringify({ apiKey: K(1) }));
    const said = [], stuck = put('stuck', 'x'), got = cleanCopies({ files: [a], dir: stuck, onWarn: w => said.push(w) });
    assert.deepEqual(got.exclude, [a], '拷贝写不下：原件照样不进快照'); assert.ok(said.length);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

// 下面的私钥是编的：正文只有固定的字，不是真钥匙；头尾拆开拼，免得被密钥扫描当成真的
const PEM = (what, kind = 'RSA ') => ['-----', what, ' ', kind, 'PRIVATE', ' KEY-----'].join('');
test('分成好几行的私钥整块抹掉：说明、文本、yaml、.env、脚本、TOML 注释；只提到 BEGIN 那一句的文档不动后文', () => {
  const body = ['MIIEfakefakefakefakefakefakefakefakefakefakefakefakefakefakefak1', 'Ab+/fakefakefakefakefakefakefakefakefakefakefakefakefakefakefak2', 'c2hvcnQ='];
  const block = (pre = '', post = '') => [PEM('BEGIN'), ...body, PEM('END')].map(l => pre + l + post).join('\n');
  const leaked = t => ['fakefake', 'c2hvcnQ'].filter(w => t.includes(w));
  for (const [file, pre, post] of [['a.md', '', ''], ['a.md', '> ', ''], ['a.txt', '', '\r'], ['a.yaml', '    ', ''], ['.env', '', ''], ['a.sh', '', ''], ['a.py', '# ', ''], ['a.mjs', '  "', '\\n" +']]) {
    const raw = `开头\n${block(pre, post)}\n结尾 一句话\n`, { text, gone } = cleanConfig(raw, `/x/${file}`);
    assert.deepEqual(leaked(text), [], `${file} ${pre}`);
    assert.ok(text.includes(GONE) && gone.length, file);
    assert.equal(text.split('\n').length, raw.split('\n').length, '行数不变');
    assert.match(text, /^开头\n[\s\S]*结尾 一句话\n$/, file);
  }
  const toml = cleanConfig(`# 旧的\n${block('# ')}\nmodel = "x"\n`, '/x/config.toml');
  assert.deepEqual(leaked(toml.text), []); assert.match(toml.text, /^# 旧的\n[\s\S]*\nmodel = "x"\n$/); assert.equal(scanToml(toml.text).values[0].value, 'x');
  // 带加密说明头的、截断了没有 END 的
  assert.deepEqual(leaked(cleanConfig(`${PEM('BEGIN')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,00FF\n\n${body.join('\n')}\n${PEM('END')}\n`, '/x/a.md').text), []);
  const cutOff = cleanConfig(`${PEM('BEGIN', '')}\n${body[0]}\n${body[1]}\n后面是正文\n`, '/x/a.md').text;
  assert.deepEqual(leaked(cutOff), []); assert.match(cutOff, /后面是正文/);
  const doc = `私钥文件的第一行是：\n${PEM('BEGIN', '')}\nExample\n这一段要留着\n也留着\n`;
  assert.match(cleanConfig(doc, '/x/a.md').text, /Example\n这一段要留着\n也留着\n$/);
  // 无空格 // 注释里的多行私钥整块抹掉
  const noSpaceComment = `开头\n${block('//', '')}\n结尾\n`;
  assert.deepEqual(leaked(cleanConfig(noSpaceComment, '/x/a.txt').text), []);
});

test('.jsonc 走 JSON 清理、无法安全解析的 .json5 抛错不备；带空格引号密钥整段抹掉；YAML 块标量整块抹掉', () => {
  const jsonc = `{\n  // 注释\n  "env": { "MY_SECRET": "${K(1)}" },\n  "projects": { "/x/秘密": { "a": 1 }, "/x/公开": { "b": 2 } },\n}\n`;
  const jc = cleanConfig(jsonc, '/x/settings.jsonc', ['/x/秘密']);
  assert.deepEqual(leaks(jc.text), []);
  assert.deepEqual(JSON.parse(jc.text), { env: { MY_SECRET: GONE }, projects: { '/x/公开': { b: 2 } } });
  assert.throws(() => cleanConfig("{ unquoted: 'val' }", '/x/bad.json5'), SyntaxError);
  const top = mkdtempSync(path.join(tmpdir(), 'agent-config-j5-'));
  try {
    const j5 = path.join(top, 'cfg.json5'), warns = [];
    writeFileSync(j5, "{ unquoted: 'secret' }");
    const got = cleanCopies({ files: [j5], dir: path.join(top, 'data'), onWarn: w => warns.push(w) });
    assert.deepEqual(got.exclude, [j5]);
    assert.equal(warns.length, 1);
  } finally { rmSync(top, { recursive: true, force: true }); }

  // 成对引号包裹且含空格的密钥值整段抹掉，不在第一个空格截断
  for (const s of [
    `tool --password "my secret pass ${K(1)}" --ok 1`,
    `tool --api-key='part one ${K(2)}'`,
    `API_KEY="space inside ${K(3)}"`,
    `curl -u "alice:pass with space ${K(4)}" https://example.com`,
  ]) {
    const out = cleanText(s);
    assert.deepEqual(leaks(out), [], s);
    assert.ok(!/secret|part|space|with/.test(out), `${s} -> ${out}`);
  }
  const loose = cleanConfig(`password: "my secret pass ${K(5)}"\npassphrase = 'alpha beta ${K(6)}'\nname: keep me\n`, '/x/a.ini').text;
  assert.deepEqual(leaks(loose), []);
  assert.ok(!/my secret|alpha beta/.test(loose), loose);
  assert.match(loose, /name: keep me/);

  // YAML 块标量（| / > / |- / >+ 等）整块替换为 GONE，行数不变
  const yaml = [
    'api_key: |-',
    `  first_${K(7)}`,
    '  second_part',
    '',
    'auth:',
    '  private_key: >+',
    `    nested_${K(8)}`,
    '    line_two',
    '  user: alice',
    'note: |',
    '  普通说明不动',
    '',
  ].join('\n');
  const y = cleanConfig(yaml, '/x/cfg.yaml');
  assert.deepEqual(leaks(y.text), []);
  assert.ok(!/second_part|line_two/.test(y.text), y.text);
  assert.equal(y.text.split('\n').length, yaml.split('\n').length, '行数不变');
  assert.match(y.text, /^api_key: REMOVED-FROM-BACKUP\n/);
  assert.match(y.text, /  private_key: REMOVED-FROM-BACKUP\n/);
  assert.match(y.text, /  user: alice\n/);
  assert.match(y.text, /普通说明不动/);
});
