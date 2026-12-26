// 外面的口（4502）按需开：有配过对的设备、开着网页版、或有没过期的配对码时才监听，都没有就关掉，局域网里扫不到它。
// need()：现在要不要开；sync() 在设备、网页版、配对码变了时调，另外每分钟兜底调一次（配对码过期）。
export function createSiteGate({ server, port, host = '0.0.0.0', need, graceMs = 2000, log = console.error, watch = null }) {
  let chain = Promise.resolve();
  const open = () => new Promise(resolve => {
    const done = e => { server.off('listening', ok); if (e) { log(`外面的口开不了：${e.message}`); watch?.fail(e); } resolve(); };
    const ok = () => { server.off('error', done); watch?.ok(); resolve(); };
    server.once('error', done).once('listening', ok);
    server.listen(port, host);
  });
  // 关的时候正在回的话让它回完，回完就断，不等长连接自己到时；过了 graceMs 还没完的直接断，不然下次要开时一直排在后面
  const shut = () => new Promise(resolve => {
    const idle = setInterval(() => server.closeIdleConnections?.(), 50);
    const hard = setTimeout(() => server.closeAllConnections?.(), graceMs);
    server.close(() => { clearInterval(idle); clearTimeout(hard); resolve(); });
    server.closeIdleConnections?.();
  });
  const sync = () => (chain = chain.then(async () => {
    const want = await Promise.resolve().then(need).catch(() => true);
    if (want && !server.listening) await open();
    else if (!want && server.listening) await shut();
    return server.listening;
  }));
  return { sync, get open() { return server.listening; } };
}
