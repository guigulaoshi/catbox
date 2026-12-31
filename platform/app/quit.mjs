// 退出前拦一下要列的几行：主服务 /api/procs/quit 回的 { chats: 在干活的对话, work: busy 地址说在忙的对话（直播、导出……） }
export function quitLines(j, t = zh => zh) {
  const clean = a => (Array.isArray(a) ? a.filter(x => x && typeof x === 'object') : []);
  const work = clean(j?.work), chats = clean(j?.chats);
  const busyIds = new Set(work.map(x => x.id).filter(Boolean));
  const label = x => String(x.name || x.id || t('未命名对话', 'Untitled chat'));
  return [
    ...work.map(x => t(`「${label(x)}」正在进行中（直播、导出……）`, `“${label(x)}” is in progress (live stream, export…)`)),
    ...chats.filter(x => !x.id || !busyIds.has(x.id)).map(x => t(`「${label(x)}」的 Agent 正在干活`, `The agent in “${label(x)}” is working`)),
  ];
}

// 现在退不退：本机服务没在跑的直接退；在跑的先问一下。running 收到本机服务在不在跑（退的时候照它决定停不停）
export async function mayQuit({ up, ask, running = () => {} }) {
  const local = await up();
  running(local);
  return !local || !!(await ask());
}
