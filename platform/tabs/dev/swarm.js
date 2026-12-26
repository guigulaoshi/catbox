// swarm it! 弹窗（从任务页「执行」旁的下拉打开）：拉杆选开几段子对话，1 到这台机器扛得住的段数、也不超过选中的条数；
// 点了开始发回任务页（BroadcastChannel，key 对得上的那一页接），由它去派、去画
const $ = id => document.getElementById(id);
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };
const swarmBus = new BroadcastChannel('catbox-swarm');
const q = new URLSearchParams(location.search), total = Math.max(1, Number(q.get('n')) || 1), slider = $('n');
const close = () => { if (window.parent !== window) window.parent.postMessage({ catbox: 'popup-close' }, '*'); else window.close(); };
const show = () => {
  const n = Number(slider.value), lo = Math.floor(total / n), hi = Math.ceil(total / n);
  $('count').textContent = `${n} 段`;
  $('per').textContent = lo === hi ? `每段 ${lo} 条` : `每段 ${lo}–${hi} 条`;
};
$('cancel').onclick = close;
slider.oninput = show;
$('go').onclick = () => {
  $('go').disabled = true; slider.disabled = true;
  swarmBus.postMessage({ key: q.get('key'), n: Number(slider.value) });
  setTimeout(close, 60);
};
const info = await fetch('/api/dev/swarm').then(r => (r.ok ? r.json() : null)).catch(() => null);
const max = Math.max(1, Math.min(Number(info?.max) || 1, total));
slider.max = String(max);
slider.value = String(Math.min(max, Math.max(1, Math.ceil(total / 2))));
slider.disabled = max <= 1;
$('go').disabled = false;
show();
