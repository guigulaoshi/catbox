// 对话输入框里回车是发送还是换行：对话页和设置页共用。记在这台设备上（键盘各不一样，不跟着账号走）；没选过的，触屏设备换行、电脑发送，跟窗口宽窄无关
(() => {
  const KEY = 'catbox.enter';
  const touch = () => /Android|iPhone|iPod|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;
  const picked = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
  window.catboxEnter = {
    KEY,
    sends: () => (picked() ? picked() === 'send' : !touch()),
    pick: sends => { try { localStorage.setItem(KEY, sends ? 'send' : 'newline'); } catch { /* 存不了：照默认 */ } },
  };
})();
