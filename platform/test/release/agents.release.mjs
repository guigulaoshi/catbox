// 上线长程：用这台电脑上真的 Agent 命令行跑一整套猫窝——每家都能开对话、回话；两两互相经跨对话接口派活、拿回结果；
// 对话中途换一家 Agent，新的一家接得上刚才说过的。要花真的额度、几分钟到十几分钟，只在模拟时跑（npm run test:release）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { findCommand, withPath } from '../../lib/os.mjs';
import { blocked } from '../../lib/agent-isolate.mjs';
import { startInstance } from './_instance.mjs';

const BINS = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
const want = (process.env.CATBOX_RELEASE_AGENTS || '').split(',').map(s => s.trim()).filter(Boolean);
const env = withPath(process.env);
// _instance.mjs 启用 CATBOX_STAGING=1 隔离账户连接器，跳过隔离环境下被禁起的 Agent（如 agy）
const agents = Object.keys(BINS).filter(a => (!want.length || want.includes(a)) && findCommand(BINS[a], env) && !blocked(BINS[a], { ...env, CATBOX_STAGING: '1' }));
const token = p => `${p}-${randomBytes(3).toString('hex').toUpperCase()}`;
let box;
// 换成某一家：对话页底下的按钮怎么换就怎么换（要带上那家的一个模型，用它排在最前面的那个）
async function use(id, agent) {
  const cat = await box.api(`/api/chat/model?id=${encodeURIComponent(id)}`);
  const m = (cat.models || []).find(x => x.agent === agent);
  if (!m) return { status: 400, error: `${agent} 一个模型都没列出来` };
  return box.api('/api/chat/model', { id, agent, model: m.model, effort: m.efforts?.includes('medium') ? 'medium' : '' });
}

before(async () => {
  box = await startInstance({ chats: [...agents.map(a => ({ id: `r-${a}`, name: `上线测试 ${a}` })), { id: 'r-swap', name: '上线测试 换家' }] });
  for (const a of agents) {
    const r = await use(`r-${a}`, a);
    assert.equal(r.status, 200, `把 r-${a} 换成 ${a}：${r.error || ''}`);
  }
});
after(async () => { await box?.stop(); });

const ask = (to, text, timeoutSec = 300) => box.api('/api/chat/send', { from: '上线测试', to, text, wait: true, timeoutSec }, { timeout: (timeoutSec + 60) * 1000 });

test('这台电脑至少装了一家 Agent', () => {
  assert.ok(agents.length > 0, `一家都没找到（${Object.values(BINS).join('、')}）`);
});

for (const a of agents) {
  test(`${a}：开对话、回话`, { timeout: 420000 }, async () => {
    const t = token('PONG');
    const r = await ask(`r-${a}`, `只回复这一串，不要别的字：${t}`);
    assert.ok(r.done, `${a} 5 分钟内没回完：${JSON.stringify(r).slice(0, 300)}`);
    assert.match(String(r.reply || ''), new RegExp(t), `${a} 回的是：${String(r.reply || r.error || '').slice(0, 300)}`);
    assert.doesNotMatch(String(r.reply), /只回复这一串/, '拿到的是它的回话，不是发过去的那句');
  });
}

// 互测：甲经跨对话接口问乙，把乙回的原话交回来（每家都当一次派活的、一次接活的）
for (let i = 0; i < agents.length && agents.length > 1; i++) {
  const a = agents[i], b = agents[(i + 1) % agents.length];
  test(`互测：${a} 经跨对话接口派活给 ${b}，拿回结果`, { timeout: 900000 }, async () => {
    const t = token('RELAY');
    const r = await ask(`r-${a}`, [
      `用 CatBox 的跨对话接口给对话「r-${b}」发一句话，要同步等它回：`,
      `POST ${box.base}/api/chat/send，请求头 X-Catbox: 1 和 Content-Type: application/json，内容 {"from":"r-${a}","to":"r-${b}","text":"只回复这一串，不要别的字：${t}","wait":true,"timeoutSec":300}`,
      '拿到回应以后，把回应里 reply 的原文告诉我。',
    ].join('\n'), 780);
    assert.ok(r.done, `${a} 没干完：${JSON.stringify(r).slice(0, 300)}`);
    assert.match(String(r.reply || ''), new RegExp(t), `${a} 交回的是：${String(r.reply || r.error || '').slice(0, 400)}`);
    const seen = await box.api(`/api/chat/read?id=r-${b}&limit=8`);
    assert.match(JSON.stringify(seen), new RegExp(t), `${b} 的记录里应该有这次的活`);
  });
}

test('对话中途换一家 Agent：新的一家接得上刚才说的', { skip: agents.length < 2 ? '只装了一家' : false, timeout: 900000 }, async () => {
  const [first, second] = agents, t = token('SECRET');
  assert.equal((await use('r-swap', first)).status, 200);
  const r1 = await ask('r-swap', `记住这个暗号：${t}。现在只回复「记住了」。`);
  assert.ok(r1.done, `${first} 没回：${JSON.stringify(r1).slice(0, 300)}`);
  const sw = await use('r-swap', second);
  assert.equal(sw.status, 200, `换成 ${second}：${sw.error || ''}`);
  const r2 = await ask('r-swap', '刚才让你记住的暗号是什么？只回复暗号本身。', 600);
  assert.ok(r2.done, `${second} 没回：${JSON.stringify(r2).slice(0, 300)}`);
  assert.match(String(r2.reply || ''), new RegExp(t), `${second} 接手后回的是：${String(r2.reply || r2.error || '').slice(0, 300)}`);
});
