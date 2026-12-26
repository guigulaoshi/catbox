// 平台发出去的回应都带的内容安全策略。
// 谁能把平台的页面嵌进框里：本机口只许自己和本机各服务的页面，外面的口只许自己；别的网站嵌进去就能骗人点（点击劫持）
export const frameCsp = remote => (remote ? "frame-ancestors 'self'" : "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
// 直接打开的用户文件（SVG、HTML、XML）：脚本不许跑，跟平台的页面隔开。writeHead 里写了这个头就盖掉默认那份，所以也带上 frame-ancestors
export const SANDBOX_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*";
