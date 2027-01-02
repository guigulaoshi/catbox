// 两个转发（对话服务 term-proxy.mjs、项目服务 svc-proxy.mjs）共用的收尾：上游的回话怎么交给对方，两头哪边先断怎么办。

// 经 HTTP/2 进来的请求头里带着 :method / :path / :scheme / :authority 等伪头，原样交给 HTTP/1.1 的 http.request 会抛 ERR_INVALID_HTTP_TOKEN；转发前统一剔除
export function proxyReqHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (!k.startsWith(':') && v !== undefined) out[k] = v;
  }
  return out;
}

// 不收了：把这个请求掐断。HTTP/2 的 req.destroy() 不关底下的流，要关流本身
export function cutRequest(req) {
  if (req.httpVersionMajor >= 2) req.stream?.close?.(8 /* NGHTTP2_CANCEL */); else req.destroy();
}
// 回话发到一半断了：让对方看得出没发完。HTTP/2 的 res.destroy() 会当成正常收完，要带错误码关流
export function cutResponse(res) {
  if (res.stream) res.stream.close(2 /* NGHTTP2_INTERNAL_ERROR */); else res.destroy();
}
// 上游的回话转给对方。上游半路断了（进程崩了、被停）不会有正常的结尾：把对方也断开，页面的 EventSource 才会重连、下载才会报错，不一直挂着
export function relayBody(from, res) {
  from.pipe(res);
  onCut(from, () => cutResponse(res));
}
// 上游没说完就断了
export function onCut(from, cut) {
  let told = false;
  const once = () => { if (!told && !from.complete) { told = true; cut(); } };
  from.on('error', once);
  from.on('close', once);
}
// 对方的请求体转给上游，对方走了就断开上游。
// 上游先回了话（拒收、出错）而对方还在发：上游已经断开，没人读的话对方会一直卡在半路。接着读掉一小会儿让它收到回话，还没发完就断开
export function relayRequest(req, res, up) {
  if (req.httpVersionMajor >= 2) {
    // HTTP/2 传到一半断了，也先报「收完了」、紧跟着才报断，不能让上游把半截当成传完的。
    // 写了长度的数收到的字节，不够就掐掉。没写长度的，报「收完了」那一刻流的状态跟真传完一样，没有确定的信号：
    // 晚两拍再告诉上游收完，断了的那两拍里报得出来（对方先补了正常结尾再断的，就是真传完，认不出也不该拦）
    const want = Number(req.headers['content-length'] ?? NaN);
    let cut = false, size = 0;
    const end = () => { if (!cut) up.end(); };
    req.on('aborted', () => { cut = true; up.destroy(); });
    req.on('data', c => { size += c.length; });
    req.pipe(up, { end: false });
    req.on('end', () => { if (Number.isNaN(want)) setImmediate(() => setImmediate(end)); else if (size === want) end(); else { cut = true; up.destroy(); } });
  } else req.pipe(up);
  res.on('close', () => {
    up.destroy();
    if (req.complete !== false) return;
    req.unpipe(up); req.resume();
    setTimeout(() => { if (!req.complete) cutRequest(req); }, 1000).unref();
  });
}
