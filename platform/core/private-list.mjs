// 一份清单分两处存：普通的记在个人数据目录（进快照），无痕对话的记在运行目录（不进快照），读出来还是一份、顺序不变。
// 无痕那份每条带 after：它前面最近的那条普通条目的编号（没有就是空），照它插回原来的位置。
// HIDDEN_KIDS：各段对话下面的无痕下级，{ 上级的 uid: { dir: 上级目录, children: [catbox.json 清单里那几条], order: [{ id, after }] } }
export const HIDDEN_ROOTS = 'hidden-roots.json', HIDDEN_PINS = 'hidden-pins.json', HIDDEN_KIDS = 'hidden-children.json', HIDDEN_MODELS = 'hidden-chat-models.json';

// open：普通的 [{ id, … }]；secret：无痕的 [{ id, …, after }]。两边都有同一条时（写到一半断电）认无痕那份；
// 编号一样、目录不是同一个的是两段（退回旧版时新建的跟无痕的撞了编号），都留着
export function mergeList(open, secret) {
  const own = new Map(secret.map(x => [x?.id, x])), rest = open.filter(x => !own.has(x?.id) || (x.dir && own.get(x.id).dir && x.dir !== own.get(x.id).dir)), ids = new Set(rest.map(x => x?.id));
  const at = new Map();
  for (const { after = '', ...x } of secret) { const k = !after || ids.has(after) ? after : null; at.set(k, [...(at.get(k) || []), x]); }
  return [...(at.get('') || []), ...rest.flatMap(x => [x, ...(x?.id ? at.get(x.id) || [] : [])]), ...(at.get(null) || [])];
}
export function splitList(list, isSecret) {
  const open = [], secret = [];
  let after = '';
  for (const x of list) if (isSecret(x)) secret.push({ ...x, after }); else { open.push(x); after = x?.id || after; }
  return { open, secret };
}
// 退回旧版时新建的跟无痕的撞了编号（旧版看不见无痕那份）：普通的换个编号，两段都在。直接改 open，回改了没有。same(甲, 乙)：是不是同一个目录
export function unclash(open, secret, same) {
  const clash = open.filter(r => r?.id && secret.some(s => s?.id === r.id && !same(r, s))), used = new Set([...open, ...secret].map(r => r?.id));
  for (const r of clash) { const was = r.id; for (let i = 2; used.has(r.id); i++) r.id = `${was}-${i}`; used.add(r.id); }
  return clash.length > 0;
}
// 存：哪一步断了都不丢条目——先写要收下条目的那份，再写要去掉条目的那份。secretWas：无痕那份现在的内容；两个 write 各写一份
export async function saveList({ list, isSecret, secretWas = [], writeOpen, writeSecret }) {
  const { open, secret } = splitList(list, isSecret), ids = new Set(open.map(x => x?.id));
  const leaving = secretWas.filter(x => ids.has(x?.id));   // 不再是无痕的：普通那份写好了才从这边拿掉
  if (secret.length || secretWas.length) await writeSecret([...secret, ...leaving]);
  await writeOpen(open);
  if (leaving.length) await writeSecret(secret);
}
