// Issue #37：Mac 隐藏标题栏窗口的顶部缩放安全边与「窗口 › 移动与调整大小」菜单
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tileBounds, windowMenu } from '../app/os-shell.mjs';

test('tileBounds 正确计算主屏与副屏的左/右/上/下/居中/铺满边界', () => {
  const wa = { x: 100, y: 25, width: 1600, height: 900 };
  assert.deepEqual(tileBounds(wa, 'left'), { x: 100, y: 25, width: 800, height: 900 });
  assert.deepEqual(tileBounds(wa, 'right'), { x: 900, y: 25, width: 800, height: 900 });
  assert.deepEqual(tileBounds(wa, 'top'), { x: 100, y: 25, width: 1600, height: 450 });
  assert.deepEqual(tileBounds(wa, 'bottom'), { x: 100, y: 475, width: 1600, height: 450 });
  assert.deepEqual(tileBounds(wa, 'fill'), { x: 100, y: 25, width: 1600, height: 900 });
  const c = tileBounds(wa, 'center');
  assert.equal(c.width, 1280);
  assert.equal(c.height, 774);
  assert.equal(c.x, 100 + Math.round((1600 - 1280) / 2));
  assert.equal(c.y, 25 + Math.round((900 - 774) / 2));
});

test('windowMenu 保留 windowMenu 角色、提供「移动与调整大小」子菜单并支持还原大小', () => {
  let bounds = { x: 120, y: 80, width: 1000, height: 700 };
  const fakeWin = {
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    getBounds: () => ({ ...bounds }),
    setBounds: b => { bounds = { ...b }; },
  };
  const fakeScreen = {
    getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
  };

  const zhMenu = windowMenu({ getWin: () => fakeWin, screen: fakeScreen, t: z => z, isMac: true });
  assert.equal(zhMenu.role, 'windowMenu');
  const move = zhMenu.submenu.find(x => x.label === '移动与调整大小');
  assert.ok(move && Array.isArray(move.submenu), '中文窗口菜单应含「移动与调整大小」子菜单');

  const enMenu = windowMenu({ getWin: () => fakeWin, screen: fakeScreen, t: (_z, e) => e, isMac: true });
  const enMove = enMenu.submenu.find(x => x.label === 'Move & Resize');
  assert.ok(enMove, '英文窗口菜单应含 Move & Resize 子菜单');

  // 点击左半屏 → 铺满左半边；再点还原大小 → 回到原始位置
  move.submenu.find(x => x.label === '左半屏').click();
  assert.deepEqual(bounds, { x: 0, y: 25, width: 720, height: 875 });
  move.submenu.find(x => x.label === '右半屏').click();
  assert.deepEqual(bounds, { x: 720, y: 25, width: 720, height: 875 });
  move.submenu.find(x => x.label === '还原大小').click();
  assert.deepEqual(bounds, { x: 120, y: 80, width: 1000, height: 700 });
});

test('窗口排布：全屏先退完再排；排过又自己挪过的还原到挪过的地方；菜单重建后还能还原', () => {
  let bounds = { x: 120, y: 80, width: 1000, height: 700 }, full = true, left = null;
  const win = {
    isFullScreen: () => full, setFullScreen: () => {}, once: (ev, fn) => { assert.equal(ev, 'leave-full-screen'); left = fn; },
    getBounds: () => (full ? { x: 0, y: 0, width: 1440, height: 900 } : { ...bounds }), setBounds: b => { assert.equal(full, false, '还在全屏时不排'); bounds = { ...b }; },
  };
  const menu = () => { const m = windowMenu({ getWin: () => win, screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }) }, isMac: true }); return label => m.submenu.find(x => x.label === '移动与调整大小').submenu.find(x => x.label === label).click(); };
  menu()('左半屏');
  assert.ok(left, '先退全屏');
  full = false; left();
  assert.deepEqual(bounds, { x: 0, y: 25, width: 720, height: 875 });
  menu()('还原大小');
  assert.deepEqual(bounds, { x: 120, y: 80, width: 1000, height: 700 });
  menu()('左半屏');
  bounds = { x: 300, y: 200, width: 900, height: 600 };
  menu()('右半屏');
  menu()('还原大小');
  assert.deepEqual(bounds, { x: 300, y: 200, width: 900, height: 600 });
});

test('Mac 外壳样式保留顶部 5px 与红绿灯区 no-drag 安全边，不吃掉原生边框缩放热区', () => {
  const css = readFileSync(new URL('../web/shell.css', import.meta.url), 'utf8');
  assert.match(css, /body\.app:not\(\.full\)::before\s*\{[^}]*height:\s*5px[^}]*-webkit-app-region:\s*no-drag/);
  assert.match(css, /body\.app:not\(\.full\)::after\s*\{[^}]*width:\s*78px[^}]*-webkit-app-region:\s*no-drag/);
});
