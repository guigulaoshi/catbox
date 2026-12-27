// 外层已经拿着的资源记在 CATBOX_LOCK_HELD 里传给子进程（bin/lock.mjs），里层不再排队，不会自己等自己；
// 拿着锁干活期间定时报一声（也是在主服务那边的记录丢了时重新占上）。排着队时主服务重启：等它回来接着排，不抢着跑。
// 脚本拿独享资源的锁（平台 core/locks.mjs）：withLock(名字或名字数组, 在干什么, 要做的事)。
// 同时要多个资源时一次全传，原子全拿或全不拿防死锁；有人占着就排队等，拿到了做完再放。连不上 CatBox（脱离平台单独跑）就不排队直接做。
// holdLock(名字, 在干什么)：按对话占住（手机、模拟器），回 { ok, holder… }；连不上平台回 null。
// 哪段对话：环境变量 CATBOX_EDIT_ID；平台地址 CATBOX_API（默认本机 CATBOX_PORT 端口，没设是 4500）。
// 这些东西整台电脑只有一份：试用版、测试另起的一套里的对话都去正式版那里拿锁（CATBOX_LOCK_API，lib/agent/proc.mjs 给），编号前面标明是试用版的
const where = () => (process.env.CATBOX_LOCK_API || process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
export const ELSEWHERE = '试用版 ';
const whose = () => { const id = process.env.CATBOX_EDIT_ID || ''; return id && process.env.CATBOX_LOCK_API ? `${ELSEWHERE}${id}` : id; };
export async function holdLock(name, what, { api = where(), chat = whose(), pid = process.pid, wait = 0, release = false, now = Date.now, fetchImpl = fetch, retryMs = 500 } = {}) {
  const call = async (p, b) => { try { const r = await fetchImpl(`${api}${p}`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); if (r.status === 400) return { ok: false, refused: (await r.json().catch(() => null))?.error || '申请资源锁失败' }; return r.ok ? await r.json() : null; } catch { return null; } };
  if (release) return call('/api/locks/give', { name, chat, hold: true });
  const end = now() + wait;
  let st = await call('/api/locks/take', { name, chat, what, pid, hold: true });
  while (st && !st.ok && !st.refused && now() < end) {
    let next = await call('/api/locks/take', { name, chat, what, pid, hold: true, ticket: st.ticket, wait: Math.min(25000, Math.max(0, end - now())) });
    // 问不到多半在重启：等它回来接着排
    while (!next && now() < end) { await new Promise(r => setTimeout(r, retryMs)); next = await call('/api/locks/take', { name, chat, what, pid, hold: true, ticket: st.ticket }); }
    st = next;
  }
  if (st && !st.ok && !st.refused) await call('/api/locks/give', { name, ticket: st.ticket });   // 不等了：从队里出来
  return st;
}
const split = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
export async function withLock(nameOrNames, what, job, { api = where(), chat = whose(), pid = process.pid, say = m => console.error(m), fetchImpl = fetch, held = split(process.env.CATBOX_LOCK_HELD), beatMs = 20000, backMs = 60000, retryMs = 500 } = {}) {
  const names = (Array.isArray(nameOrNames) ? nameOrNames : split(nameOrNames)).map(s => String(s || '').trim()).filter(n => n && !held.includes(n));
  if (!names.length) return job();
  const label = names.join(', ');
  const call = async (p, b) => {
    let r;
    try { r = await fetchImpl(`${api}${p}`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); } catch { return null; }
    if (!r) return null;
    if (r.status === 400) {
      const err = await r.json().catch(() => null);
      throw new Error(err?.error || '申请资源锁失败');
    }
    return r.ok ? r.json().catch(() => null) : null;
  };
  // 头一次不挂着等（立刻拿到票号）：挂着时服务重启分不出「没有平台」和「问到一半断了」
  let st = await call('/api/locks/take', { names, chat, what, pid });
  if (!st || (!st.ok && !st.ticket)) return job();   // 没有平台或对端不是锁服务：没人跟它抢
  let told = '';
  while (!st.ok) {
    const who = st.holder ? `${st.holder.chat || '别的进程'}${st.holder.what ? ` 在${st.holder.what}` : ''}` : '';
    const line = `等「${label}」：${who || '前面还有人'}${st.ahead > 1 ? `，前面还有 ${st.ahead - 1} 个在等` : ''}`;
    if (line !== told) { say(line); told = line; }
    let next = await call('/api/locks/take', { names, chat, what, pid, ticket: st.ticket, wait: 25000 });
    // 刚才还在、这会儿问不到：多半在重启，等一阵再当它没了
    for (const end = Date.now() + backMs; !next && Date.now() < end;) {
      await new Promise(r => setTimeout(r, retryMs));
      next = await call('/api/locks/take', { names, chat, what, pid, ticket: st.ticket, wait: 0 });
    }
    if (!next || (!next.ok && !next.ticket)) return job();   // 平台中途没了：锁也跟着没了
    st = next;
  }
  let ticket = st.ticket;
  const beat = setInterval(() => { void call('/api/locks/take', { names, chat, what, pid, ticket }).then(r => { if (r?.ticket) ticket = r.ticket; }).catch(() => {}); }, beatMs);
  beat.unref?.();
  try { return await job(); } finally { clearInterval(beat); await call('/api/locks/give', { names, ticket }).catch(() => {}); }
}
