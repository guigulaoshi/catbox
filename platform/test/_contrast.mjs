// 页面里次要文字色（--mute）对页面底色的对比度（WCAG 的算法）
export function measureMute() {
  const rgb = c => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data]; };
  const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  // 底色：从 body 往上找第一个不透明的，都没有就是白
  let back = [255, 255, 255, 255];
  for (const el of [document.body, document.documentElement]) { const c = rgb(getComputedStyle(el).backgroundColor); if (c[3] === 255) { back = c; break; } }
  const a = lum(rgb(getComputedStyle(document.documentElement).getPropertyValue('--mute').trim())), b = lum(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
export const muteContrast = page => page.evaluate(measureMute);
