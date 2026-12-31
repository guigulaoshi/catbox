// 等接口的那几块：标上 data-wait 并放一个转圈（整页在等的传 cb-page），取到了一起收掉
export function waitOn(box, kind = '') {
  if (box.dataset.wait) return;
  const ring = document.createElement('div'); ring.className = `cb-loading ${kind}`.trim(); ring.dataset.ring = '1';
  box.dataset.wait = '1'; box.prepend(ring);
}
export function waitOff(box) {
  delete box.dataset.wait; box.querySelector(':scope > [data-ring]')?.remove();
}
