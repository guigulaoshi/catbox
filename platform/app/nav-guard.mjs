// 页面里的框要去别的地址时怎么办（main.mjs 的 will-frame-navigate、will-redirect 共用）：放行、交给系统浏览器、还是拦下不管。
// 只看地址，不碰 Electron，好测（test/nav-guard.test.mjs）。

const isLocalService = u => { try { const o = new URL(u); return /^https?:$/.test(o.protocol) && ['127.0.0.1', 'localhost'].includes(o.hostname); } catch { return false; } };
const pathOf = u => { try { return new URL(u).pathname; } catch { return ''; } };
// 右栏、弹窗里能直接换过去的第三方嵌入页：地图、YouTube
const EMBEDS = [
  /^https:\/\/(?:www\.|maps\.)?google\.com\/maps\/embed(?:[/?#]|$)/i,
  /^https:\/\/(?:www\.|maps\.)?google\.com\/maps[^#]*[?&]output=embed(?:[&#]|$)/i,
  /^https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\//i,
  /^https:\/\/www\.openstreetmap\.org\/export\/embed/i,
];

// url：要去哪；from：这个框现在的地址（空或 about:blank 是头一次载入）；main：是不是最外层；origin：现在连的主机；inside(url)：是不是这台主机自己的页面；redirect：服务端转过去的
// 回 'allow' 放行，'external' 拦下、交给系统打开，'block' 只拦下
export function frameNav({ url = '', from = '', main = false, origin = '', inside = () => false, redirect = false }) {
  const first = !from || from === 'about:blank';
  // 电话、邮件：哪个框里点的都交给系统，不在框里打开；页面一载入就自己拨的不算点的
  if (/^(?:tel|mailto):/i.test(url)) return first ? 'block' : 'external';
  // 对话目录里的网页（服务端换成一次性地址 /page/…，core/out-pages.mjs）：只在系统浏览器里开；页面自己嵌的不弹
  if (inside(url) && /^\/page\//.test(pathOf(url))) return first && !main ? 'block' : 'external';
  if (!/^https?:/i.test(url) || inside(url)) return 'allow';
  // 头一次载入是页面自己嵌的内容：放行，绝不弹浏览器
  if (first) return 'allow';
  // 对话页一律拦外链；右栏模板页与弹窗中的非本机外链（能嵌的除外）交给系统浏览器
  if (from.startsWith(`${origin}/term/`)) return 'external';
  // 最外层点链接有 will-navigate 管，这里只管从自己的页面被转去外站的
  if (main) return redirect && inside(from) ? 'external' : 'allow';
  return isLocalService(url) || EMBEDS.some(re => re.test(url)) ? 'allow' : 'external';
}

// 麦克风、剪贴板这些只给当前这台主机的页面；起不来那一页只放行写剪贴板（复制报错）
export const allowPermission = (permission, url, { isActiveOrigin, isStartFail }) => isActiveOrigin(url) || (permission === 'clipboard-sanitized-write' && isStartFail(url));
