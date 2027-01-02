// 语音输入的快捷键：⌘（Mac、iPad 键盘）或 Ctrl（别的系统）。按住说话、松开停；单按一下开始、再按一下停。对话页和外壳共用，catboxMicKey.on(做什么)，
// 做什么收到：tap 单按了一下；hold 按住了；end 松开了；drop 按住以后又碰了别的（连按别的键、点鼠标、滚动、切走窗口），这一下不算。
// 没到 HOLD_MS 就碰了别的什么都不发，不抢 ⌘C、⌘Tab 这类
(() => {
  const mac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent), KEY = mac ? 'Meta' : 'Control', HOLD_MS = 300;
  window.catboxMicKey = {
    KEY, label: mac ? '⌘' : 'Ctrl',
    on(act) {
      let timer = 0, held = false;
      const drop = () => { clearTimeout(timer); timer = 0; if (held) { held = false; act('drop'); } };
      addEventListener('keydown', e => {
        if (e.key === KEY && e.repeat) return;
        drop();
        if (e.key !== KEY || e.shiftKey || e.altKey || (mac ? e.ctrlKey : e.metaKey) || e.isComposing || document.querySelector('dialog[open]')) return;
        timer = setTimeout(() => { timer = 0; held = true; act('hold'); }, HOLD_MS);
      }, true);
      addEventListener('keyup', e => {
        if (e.key !== KEY) return;
        if (held) { held = false; act('end'); } else if (timer) { clearTimeout(timer); timer = 0; act('tap'); }
      }, true);
      for (const k of ['pointerdown', 'wheel', 'blur']) addEventListener(k, drop, { capture: true, passive: true });
    },
  };
})();
