// 反馈问题：发到公开 issue 的内容要在本机抹干净（数据全是编的），超长的从末尾截
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chatWords, createFeedback, scrub } from '../core/feedback.mjs';
import { fitIssue, issueUrl, MAX_URL } from '../tabs/feedback/issue-url.js';

const who = { home: '/Users/zhangsan', user: 'zhangsan', computers: ['Zhang San’s MacBook Pro', 'Zhangs-MacBook-Pro.local'], chats: ['装修账本', 'Garden Plan', 'garden'] };
const clean = s => scrub(s, who);
const gone = (input, ...secrets) => { const out = clean(input); for (const x of secrets) assert.ok(!out.toLowerCase().includes(x.toLowerCase()), `还带着 ${x}：${out}`); return out; };

test('主目录和路径里的用户名', () => {
  assert.equal(clean('ENOENT /Users/zhangsan/CatBox/platform/server.mjs:12'), 'ENOENT ~/CatBox/platform/server.mjs:12');
  assert.equal(clean('/Users/lisi/x.log 和 /home/wangwu/y'), '/Users/[user]/x.log 和 /home/[user]/y');
  gone('C:\\Users\\Li Si\\AppData\\a.txt', 'Li Si');
  gone('"C:\\\\Users\\\\lisi\\\\a.txt"', 'lisi');
  gone('file:///C:/Users/lisi/a.png', 'lisi');
  gone('~/.claude/projects/-Users-zhangsan-CatBox-chats/1.jsonl', 'zhangsan');
  gone('whoami: ZhangSan', 'zhangsan');
  assert.equal(scrub('C:\\Users\\lisi\\CatBox', { home: 'C:\\Users\\lisi' }), '~\\CatBox');
});

test('电脑名、主机名、地址', () => {
  gone('host Zhang San’s MacBook Pro / Zhangs-MacBook-Pro.local / Zhang Sans MacBook Pro', 'Zhang', 'MacBook');
  gone('https://my-mac.tail1234.ts.net:4502/ 192.168.1.23 100.64.0.7', 'my-mac', 'tail1234', '192.168', '100.64');
  assert.equal(clean('listen 127.0.0.1:4500'), 'listen 127.0.0.1:4500');
});

test('对话名和目录里的文件名', () => {
  gone('对话「装修账本」里打开 Garden Plan 失败', '装修账本', 'Garden Plan');
  gone('open /Users/zhangsan/CatBox/chats/装修账本/报价单 王家.pdf failed', '装修', '报价', '王家');
  assert.match(clean('bad json /Users/zhangsan/CatBox/chats/abc/.catbox/todos.json'), /chats\/\[chat\]\/\.catbox\/todos\.json$/);
  // /api/chats/... 路由与同一行后面的错误文案、堆栈不能被当成 chats/ 目录吞掉
  const apiErr = clean('2026-12-30T05:05:42.126Z ERROR POST /api/chats/new [HTTP 405] Error: 不支持的方法 at send (file:///Users/zhangsan/CatBox/platform/lib/server.mjs:77:23)');
  assert.match(apiErr, /POST \/api\/chats\/new \[HTTP 405\] Error: 不支持的方法 at send \(file:(?:\/\/)?~\/CatBox\/platform\/lib\/server\.mjs:77:23\)/);
  // 英文对话名只换整个词
  assert.equal(clean('gardening garden'), 'gardening [chat]');
});

test('邮箱和手机号', () => {
  gone('mail zhang.san+x@example.com 和 a%40b.example.org', 'zhang.san', 'example.com');
  for (const n of ['+86 138 0013 8000', '13800138000', '(555) 010-2345', '555-010-2345', '+1-555-010-2345', '0755-12345678', '5552012345']) gone(`call ${n} now`, n);
  for (const keep of ['2026-12-26T19:43:43.827Z', 'port 4500', 'HTTP 404', 'v1.2.3', 'line 1234:56']) assert.equal(clean(keep), keep);
});

test('密钥令牌', () => {
  // 假钥匙拼出来，免得密钥扫描把测试文件当真
  const fake = [`sk-${'ant-api03-AbCd1234EfGh5678'}`, `gh${'p_'}0123456789abcdefABCDEF0123`, `AI${'za'}SyA1234567890abcdefghijklmnop`, `ya${'29.'}a0AfH6SMBxyz123`, `ey${'J'}hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_nature`];
  gone(fake.join(' '), ...fake);
  gone('Authorization: Bearer abc.def-ghi_jkl123', 'abc.def');
  gone('Cookie: SESSDATA=9f8e7d; bili_jct=1a2b3c', '9f8e7d', '1a2b3c');
  const [pw, secret] = ['hunter2x', 'qwe123rty'];   // 字段和值分开拼，凭据扫描才不把测试数据当真
  gone(`password=${pw}&x=1 "client_${'secret'}": "${secret}" 密码：abc12345`, pw, secret, 'abc12345');
  gone('git remote https://zhangsan:tok3n@github.com/a/b.git', 'tok3n');
  gone(`id ${'a1b2c3d4'.repeat(5)} 0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000`, 'a1b2c3d4a1b2', '0190aaaa');
  gone(`-----BEGIN ${'PRIVATE'} KEY-----\nMIIabc\n-----END PRIVATE KEY-----`, 'MIIabc');
});

test('网址参数、命令行、别的写法的密钥', () => {
  gone('GET /cb?code=4/0AbCdEf-ghIJ&x=1 ?pair=778899 /y?key=Zx81mQp0&sig=ab12cd34', '0AbCdEf', '778899', 'Zx81mQp0', 'ab12cd34');
  const basic = 's3cretpw';   // curl 的账号口令拼出来，密钥扫描才不当真
  gone(`cli --password hunter2x --token=abc123xyz; curl ${'-u'} alice:${basic} https://x`, 'hunter2x', 'abc123xyz', basic);
  gone('api key: myKey1234567\nsessionid=abcd1234efgh\nAPI_KEY = "abcd efgh ijkl"', 'myKey123', 'abcd1234', 'efgh ijkl');
  const fake = [`gl${'pat-'}abcDEF123456ghiJKL`, `h${'f_'}abcdefgh1234567890ABCDEF`, `sk_${'live_'}abcdEFGH12345678`, `wh${'sec_'}abcdEFGH12345678`];
  gone(fake.join(' '), ...fake);
  gone(`-----BEGIN PGP ${'PRIVATE'} KEY BLOCK-----\nlQOYBGX0\n-----END PGP PRIVATE KEY BLOCK-----`, 'lQOYBGX0');
  gone('MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\nAgEAAoIBAQC7VJTUt9Us8cKj+MzEfYyjiWA4R4/M2bS1', 'MIIEvQ', 'AgEAAo');
});

test('转义过的路径、连成一串的目录名、网络地址、证件卡号', () => {
  gone('file:///C:/Users/%E6%9D%8E%E5%9B%9B/a.png chats%2F%E6%9F%90%E4%BA%8B%2Fa.pdf', '%E6', '李四', '某事');
  gone('C--Users-zhaoliu-CatBox-chats-abc', 'zhaoliu');
  gone('\\\\NAS-OF-LISI\\share\\a', 'LISI');
  gone('open C:\\Users\\Li Si\n"C:\\Users\\张 三"', 'Li Si', ' 三');
  gone('fe80::1c2b:3a4d:5e6f:7788%en0 2001:db8:85a3::8a2e:370:7334 a4:83:e7:12:34:56', '1c2b', '8a2e', 'a4:83');
  gone('张三@公司.中国 11010119900307123X 6222 0200 0001 2345 678', '张三', '1101011990', '6222');
  assert.doesNotMatch(scrub('李四 登录失败', { user: '李四' }), /李四/);
  for (const keep of ['server.mjs:120:15 12:34:56', 'std::io Add::new', 'code=ECONNREFUSED', 'git push -u origin main', '1772445600000']) assert.equal(clean(keep), keep);
});

test('对话名清单：平台和模板的名字留着', () => {
  const words = chatWords([{ id: 'catbox', name: '猫窝', dir: '/x/猫窝' }, { id: 'life', name: '生活', dir: '/x/生活', template: 'life' }, { id: 'life.fix', name: '修水管', dir: '/x/生活/pipes' }]);
  assert.deepEqual(words.sort(), ['生活', '修水管', 'pipes', 'fix'].sort());
});

test('超长从末尾截，代码块收上，网址不超上限', () => {
  const body = `## 问题\n很长\n\n## 错误信息\n\`\`\`\n${'报错一行😀\n'.repeat(600)}\`\`\``;
  const fit = fitIssue('标题', body);
  assert.equal(fit.truncated, true);
  assert.ok(issueUrl(fit.title, fit.body).length <= MAX_URL);
  assert.ok(fit.body.startsWith('## 问题\n很长'));
  assert.match(fit.body, /\n```\n…（太长，已截断）$/);
  assert.deepEqual(fitIssue('t', 'short'), { title: 't', body: 'short', truncated: false });
  assert.ok(issueUrl('a\uD83D', 'b&c=#d').endsWith('title=a%EF%BF%BD&body=b%26c%3D%23d'));
});

test('草稿：拼版本和系统、全部抹过；设置里反馈时附最近的报错', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'fb-')), logFile = path.join(dir, 'main.log');
  try {
    const at = Date.parse('2026-03-02T10:00:00Z');
    await writeFile(logFile, `2026-03-01T00:00:00Z ERROR 太旧的\n2026-03-02T09:00:00Z 正常一行\n2026-03-02T09:30:00Z ERROR GET /x boom /Users/zhangsan/a\n`);
    const fb = createFeedback({ root: dir, nodes: async () => [], logFile, version: async () => 'v9.9.9', system: () => 'TestOS 1', who, now: () => at + 3600e3 });
    const d = await fb.draft({ title: '装修账本打不开\n第二行', problem: 'zhang@example.com 点开就报错', log: 'Error at /Users/zhangsan/x ```', agent: 'codex' });
    assert.equal(d.title, '[chat]打不开 第二行');
    assert.match(d.body, /^## 问题\n\[email\] 点开就报错\n\n## 解决情况\n还没解决\n\n## 环境\n- CatBox 版本: v9\.9\.9\n- 系统: TestOS 1\n- Agent: codex\n\n## 错误信息\n```\nError at ~\/x '''\n```$/);
    const empty = await fb.draft({ recent: true, lang: 'en' });
    assert.equal(empty.title, '');
    assert.match(empty.body, /GET \/x boom ~\/a/);
    assert.doesNotMatch(empty.body, /太旧的|正常一行|Resolution/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('程序装在主目录外面：错误信息里不带它在哪', async () => {
  const root = path.join(path.parse(process.cwd()).root, 'opt', '某人的盘', 'app');
  const f = createFeedback({ root, version: async () => '1', who: { ...who, chats: [] } });
  const out = JSON.stringify(await f.draft({ title: '坏了', log: `at send (file://${root.replaceAll('\\', '/')}/platform/lib/server.mjs:77:23)` }));
  assert.doesNotMatch(out, /某人的盘/);
  assert.match(out, /CatBox\/platform\/lib\/server\.mjs:77/);
});
