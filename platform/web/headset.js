// 手机上收音优先用蓝牙耳机的麦克风：catboxListen(audio 选项) 代替 getUserMedia({ audio })，回同样的 stream。电脑上、已经指定了 deviceId 的照原样开。
// 安卓 App 里由外壳切线路（window.catboxHeadset，一两秒），用完把每条音轨 stop() 就切回去；手机浏览器里从设备名字认出耳机再换过去。没连耳机、切不过去都用手机自带的，不报错。
// stream.headset 是耳机的名字（没用上耳机没有这一项）。
// catboxHeadsetName()：不录也看连着哪个耳机，不切线路、很轻。连着回名字，确定没连回 ''，说不准（电脑上、老版本 App、还没给麦克风权限）回 null。
// catboxMics()：App 里接着哪些麦克风，[{ kind: own 手机自带 | blue 蓝牙 | wire 插线和 USB, name }]；catboxMicNow()：这一刻真在用哪个，{ kind, name }。只看不切；老版本 App、不在 App 里、说不出回 null。
// 插着 wire 时不去连蓝牙耳机：不指定设备开，系统自己先用插着的（开了回声消除会改用手机自带的，所以这时一定关）。
// 模板用的是同步过去的拷贝（platform/lib/portable.json）。
(() => {
  const ua = navigator.userAgent, apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1), phone = apple || /Android/.test(ua);
  // 安卓浏览器给的是固定的英文名；苹果给的是耳机自己的名字，只能排除自带的和插线的
  const blue = d => d.kind === 'audioinput' && !!d.label && (apple ? !/iphone|ipad|usb|headset microphone|内置|自带|耳机麦克风|built-?in/i.test(d.label) : /bluetooth|蓝牙/i.test(d.label));
  // 手机浏览器的列表里插线、USB 耳机的名字
  const wire = d => d.kind === 'audioinput' && (apple ? /usb|headset microphone|耳机麦克风/i : /usb|wired|有线/i).test(d.label);
  function shell(name) {
    for (let w = window, i = 0; i < 6; i++, w = w.parent) {
      try { if (typeof w[name] === 'function') return w[name]; } catch { /* 别的网站的框 */ }
      if (w === w.parent) break;
    }
    return null;
  }
  const ask = name => async () => { try { return await shell(name)?.() ?? null; } catch { return null; } };
  window.catboxMics = ask('catboxMicList'); window.catboxMicNow = ask('catboxMicUsed');
  window.catboxHeadsetName = async () => {
    if (!phone) return null;
    try {
      const peek = shell('catboxHeadsetPeek');
      if (!peek && shell('catboxHeadset')) return null;   // 外壳还是以前存的那版
      const said = await peek?.();
      if (said !== undefined) return said;
      const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
      return list.some(d => d.label) ? list.find(blue)?.label || '' : null;   // 没给权限时只有空名字
    } catch { return null; }
  };
  const end = s => { for (const t of s.getTracks()) t.stop(); };
  window.catboxListen = async (audio = {}) => {
    const open = more => navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...more } });
    if (!phone || audio.deviceId) return open();
    if ((await window.catboxMics())?.some(x => x.kind === 'wire')) return open({ echoCancellation: false });
    const take = shell('catboxHeadset'), held = take ? await take(window).catch(() => null) : undefined;   // undefined：不在 App 里
    if (held) {
      let stream;
      try { stream = await open(); } catch (e) { held.release(); throw e; }
      // 音轨自己 stop() 不发 ended，两头都接
      const tracks = stream.getTracks(), left = new Set(tracks), done = t => { left.delete(t); if (!left.size) held.release(); };
      for (const t of tracks) { const stop = t.stop.bind(t); t.stop = () => { stop(); done(t); }; t.addEventListener('ended', () => done(t)); }
      addEventListener('pagehide', () => held.release(), { once: true });
      stream.headset = held.name || 'Bluetooth';
      return stream;
    }
    const first = await open();
    if (held === null) return first;   // App 里外壳说没有耳机
    try {
      const list = await navigator.mediaDevices.enumerateDevices(), want = list.find(blue), now = first.getAudioTracks()[0];
      if (!want || list.some(wire)) return first;
      if (now?.getSettings?.().deviceId === want.deviceId || now?.label === want.label) return Object.assign(first, { headset: want.label });
      const next = await open({ deviceId: { exact: want.deviceId } });
      end(first);
      return Object.assign(next, { headset: want.label });
    } catch { return first.getAudioTracks()[0]?.readyState === 'live' ? first : open(); }
  };
})();
