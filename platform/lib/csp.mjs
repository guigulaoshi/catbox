// 平台发出去的回应都带的内容安全策略。
// 谁能把平台的页面嵌进框里：本机口只许自己和本机各服务的页面，外面的口只许自己；别的网站嵌进去就能骗人点（点击劫持）
export const frameCsp = remote => (remote ? "frame-ancestors 'self'" : "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
// 直接打开的用户文件（SVG、HTML、XML）：脚本不许跑，跟平台的页面隔开。writeHead 里写了这个头就盖掉默认那份，所以按本机/外网口一并带上对应的 frame-ancestors
export const sandboxCsp = remote => `default-src 'none'; style-src 'unsafe-inline'; sandbox; ${frameCsp(remote)}`;
// 对话目录里的网页在外部浏览器里打开时（core/out-pages.mjs）：脚本能跑，但来源是「空」（没有 allow-same-origin），读不到平台的数据、调不了接口；谁都不许把它嵌进框里
export const outPageCsp = "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'none'";
export const SANDBOX_CSP = sandboxCsp(false);
// 转发别的服务的回应：它自己带了内容安全策略就盖掉默认那份，frame-ancestors 换成只许自己，没写的补上
export const selfFramed = csp => (/frame-ancestors/i.test(csp) ? String(csp).replace(/frame-ancestors(?:\s+[^;,]*)?/gi, "frame-ancestors 'self'") : `${csp}; frame-ancestors 'self'`);
