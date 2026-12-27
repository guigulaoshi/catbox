// CatBox 窗口里每一层页面都跑这一段（外壳页面和右栏里的框）。
// 外壳页面（最上层）：window.catbox.pickDir(从哪开始) 系统的选文件夹对话框（能新建文件夹），选了的路径、取消是空的；setTheme 切皮肤；frames 报右栏的框在哪儿。
// 右栏里的本机页面：项目的外壳程序登记过、地址对得上的通道造成 window.webkit.messageHandlers.<名字>.postMessage，转给它（见 app/main.mjs 的 bridge）；
// 一开始就把深浅放进 window.__catboxTone，页面不先闪一下另一种颜色。
const { contextBridge, ipcRenderer, webFrame } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('catbox', {
    pickDir: start => ipcRenderer.invoke('catbox:pick-dir', String(start || '')),
    // 平台的皮肤：整个窗口浅色、深色还是跟系统（项目界面的 prefers-color-scheme 跟着变）
    setTheme: mode => ipcRenderer.invoke('catbox:theme', String(mode || 'system')),
    frames: list => ipcRenderer.send('catbox:frames', list),
    // 设置里的「重启猫窝」：停掉本机服务、退出再自己打开
    relaunch: () => ipcRenderer.invoke('catbox:relaunch'),
    // 服务起不来那一页（start-fail.html）：找到日志文件
    startLog: () => ipcRenderer.invoke('catbox:start-log'),
    // 桌面外壳多主机管理（本机 + 配对过的远端 CatBox）：在「设置 › 连接」与断线兜底页使用
    hosts: {
      list: () => ipcRenderer.invoke('catbox:hosts-list'),
      use: id => ipcRenderer.invoke('catbox:hosts-use', String(id || '')),
      add: payload => ipcRenderer.invoke('catbox:hosts-add', payload),
      remove: id => ipcRenderer.invoke('catbox:hosts-remove', String(id || '')),
      rename: name => ipcRenderer.send('catbox:hosts-name', String(name || '')),
      retry: () => ipcRenderer.invoke('catbox:hosts-retry'),
      wake: () => ipcRenderer.send('catbox:hosts-wake'),
    },
  });
} else if ((() => { try { const u = new URL(location.href); return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'); } catch { return false; } })()) {
  const { names, tone } = ipcRenderer.sendSync('catbox:bridge-names') || {};
  if (names?.length) {
    const handlers = {};
    for (const name of names) handlers[name] = { postMessage: message => ipcRenderer.send('catbox:bridge', name, message) };
    contextBridge.exposeInMainWorld('webkit', { messageHandlers: handlers });
  }
  if (tone) webFrame.executeJavaScript(`window.__catboxTone = ${JSON.stringify(tone)};`).catch(() => {});
  // 跨端口本机 iframe（OOPIF）点 mailto:/tel: 在 Electron 下不触发主进程 will-frame-navigate：
  // 在子框拦截未取消的普通左键点击，经 IPC 交给主进程按同一白名单转交系统，避免冲掉 iframe
  window.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const a = path.find(el => el?.tagName === 'A' && el.hasAttribute?.('href')) || e.target?.closest?.('a[href]');
    if (!a) return;
    const href = a.href || a.getAttribute('href') || '';
    if (!/^(?:tel|mailto):/i.test(href)) return;
    e.preventDefault();
    ipcRenderer.send('catbox:open-external', href);
  });
}
