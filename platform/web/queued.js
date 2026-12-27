// 页面收到事件重画要排队：正在画的时候又要画，等这一遍画完再画一遍，不同时画两遍（旧的回得晚会盖掉新的）。
// 返回的函数不接参数；要带的参数先记在外面，画的时候取走。在 draw 里面别 await 它自己（会互相等死）。
export function queued(draw) {
  let running = null, again = false;
  return () => {
    if (running) { again = true; return running; }
    running = (async () => {
      try { do { again = false; await draw(); } while (again); }
      finally { running = null; }
    })();
    return running;
  };
}
