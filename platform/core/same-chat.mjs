// 记着的那段对话是不是左栏里的这一段：按 chat.json 的 uid 认（移动、改名不变，新建同名的不会撞）。
// 有一边没有 uid（老记录、目录这会儿不在）才按编号
export const sameChat = (node, { uid = '', id = '' }) => (uid && node.uid ? node.uid === uid : node.id === id);
// 拷出来的目录带着同一个 uid：编号也对得上的那段优先
export const findChat = (nodes, rec) => nodes.find(n => n.id === rec.id && sameChat(n, rec)) || nodes.find(n => sameChat(n, rec)) || null;
