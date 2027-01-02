// 配对与网页版登录页：服务器开启网页版密码时支持「密码 / 配对码」两种方式；校验通过发设备 Cookie，直接进猫窝
(() => {
  const EN = {
    '连接猫窝': 'Connect to CatBox', '连接': 'Connect', '密码': 'Password', '配对码': 'Pairing code',
    '输入访问密码': 'Enter password', '显示密码': 'Show password', '隐藏密码': 'Hide password',
    '在电脑上打开猫窝的「设置 › 连接 › 设备」，点「连一台新的」就有 6 位配对码。': 'On the computer, open CatBox Settings › Connections › Devices and click “Pair a new one” to get a 6-digit code.',
    '密码在电脑上猫窝的「设置 › 连接 › 网页版」里。': 'Find the password on the computer, in CatBox Settings › Connections › Web access.',
    '这台设备在电脑上被移除了，要重新连接。': 'This device was removed on the computer. Connect again to continue.',
    '访问密码换过了，要重新登录。': 'The access password was changed. Sign in again to continue.',
    '没发出去的话和草稿还在这台设备上，连上后接着发。': 'Unsent messages and drafts are still on this device. You can send them once connected.',
    '换电脑': 'Switch computer', '回到本机': 'Back to this computer', '配对码不对或过期了': 'Wrong or expired code', '密码不对': 'Wrong password',
    '配对码错太多次，请稍后再试': 'Too many wrong codes, try again later', '密码错太多次，请稍后再试': 'Too many attempts, try again later', '连不上猫窝': "Can't reach CatBox",
  };
  const qLang = new URLSearchParams(location.search).get('lang');
  const sLang = (() => { try { return localStorage.getItem('catbox.lang'); } catch { return ''; } })();
  const pickLang = (qLang === 'zh' || qLang === 'en') ? qLang : ((sLang === 'zh' || sLang === 'en') ? sLang : (/^zh\b/i.test(navigator.language || '') ? 'zh' : 'en'));
  const en = pickLang === 'en';
  const t = s => (en ? EN[s] || s : s);
  if (en) { document.documentElement.lang = 'en'; document.title = 'CatBox'; }
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  for (const e of document.querySelectorAll('[data-ta]')) e.setAttribute('aria-label', t(e.dataset.ta));
  for (const e of document.querySelectorAll('[data-tp]')) e.setAttribute('placeholder', t(e.dataset.tp));
  // 已经配上了却落到这页：配对 Cookie 是 SameSite=Strict，从别处（扫码、聊天软件、短信）点进来的那一跳浏览器不带它。
  // 本页自己发的请求是同站的会带上：问得通就原地重开，换成真页面
  if (!sessionStorage.getItem('catbox-pair-retry')) fetch('/api/theme', { cache: 'no-store' }).then(r => {
    if (r.ok) { sessionStorage.setItem('catbox-pair-retry', '1'); location.replace(location.href); }
  }).catch(() => {});
  else sessionStorage.removeItem('catbox-pair-retry');

  // 安卓 App 里落到这页（这台手机在这台电脑上被移除了）：给一个换电脑、添加电脑的出口，不把人困在这里
  if (window.CatboxAndroid) {
    const hosts = document.getElementById('hosts');
    hosts.hidden = false;
    hosts.onclick = () => { window.CatboxAndroid.callSync('host.choose', '{}', String(window.__catboxKey || '')); };
  }
  // 桌面外壳里连着的那台电脑把这台移除了：菜单栏可能藏着（Windows），同样在这页给回本机的出口
  else if (window.catbox?.hosts) {
    const hosts = document.getElementById('hosts');
    hosts.hidden = false;
    hosts.textContent = t('回到本机');
    hosts.onclick = () => { void window.catbox.hosts.use('local'); };
  }

  const pin = document.getElementById('pin'), pw = document.getElementById('pw'), pwWrap = document.getElementById('pw-wrap');
  const tabs = document.getElementById('tabs'), tabPw = document.getElementById('tab-pw'), tabPin = document.getElementById('tab-pin');
  const eye = document.getElementById('eye'), go = document.getElementById('go'), err = document.getElementById('err');
  let mode = 'pin', lockTimer = 0;
  const lockUntil = { pw: 0, pin: 0 };   // 密码和配对码各锁各的（电脑那边也是分开算的）

  const touch = navigator.maxTouchPoints > 1 ? { touch: true } : {};   // iPad 的 Safari 把自己报成 Mac：说一声是触屏，列表里才写得对
  const locked = () => lockUntil[mode] > Date.now();
  const syncGo = () => { go.disabled = locked() || (mode === 'pw' ? !pw.value.trim() : pin.value.length !== 6); };
  const showLock = () => {
    if (locked()) {
      const left = Math.ceil((lockUntil[mode] - Date.now()) / 1000);
      err.textContent = en ? `Too many attempts, try again in ${left}s` : `${mode === 'pw' ? '密码' : '配对码'}错太多次，请 ${left} 秒后再试`;
    } else if (lockUntil[mode]) { lockUntil[mode] = 0; err.textContent = ''; }
    if (!lockUntil.pw && !lockUntil.pin) { clearInterval(lockTimer); lockTimer = 0; }
    syncGo();
  };
  const startLock = (kind, sec) => {
    lockUntil[kind] = Date.now() + Math.max(1, Math.min(300, Number(sec) || 60)) * 1000;
    lockTimer ||= setInterval(showLock, 1000);
    showLock();
  };
  const setMode = next => {
    mode = next;
    tabPw.setAttribute('aria-selected', String(mode === 'pw'));
    tabPin.setAttribute('aria-selected', String(mode === 'pin'));
    pwWrap.hidden = mode !== 'pw';
    pin.hidden = mode !== 'pin';
    err.textContent = '';
    document.getElementById('how').textContent = t(mode === 'pw' ? '密码在电脑上猫窝的「设置 › 连接 › 网页版」里。' : '在电脑上打开猫窝的「设置 › 连接 › 设备」，点「连一台新的」就有 6 位配对码。');
    showLock();
    (mode === 'pw' ? pw : pin).focus();
  };
  tabPw.onclick = () => setMode('pw');
  tabPin.onclick = () => setMode('pin');
  eye.onclick = () => {
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    eye.setAttribute('aria-label', t(show ? '隐藏密码' : '显示密码'));
    pw.focus();
  };

  // 先转圈，问清是密码还是配对码再露出表单，不先摆配对码再变；问不到（或 5 秒不回）就按配对码
  const form = document.getElementById('f'), wait = document.getElementById('wait');
  // 电脑说了是被移除、换了密码退出的，或上次没清完（记号还在）：清掉这台设备上存着的对话，草稿和没交的留着（web/wipe.js）。问到这句不经离线缓存（probe）
  let wiping = null;
  const box = document.getElementById('why'), wipeAll = () => (wiping ||= import('/wipe.js').then(m => m.wipe()).then(got => { document.documentElement.dataset.wiped = got.done ? '1' : '0'; if (got.left) { box.textContent = [box.textContent, t('没发出去的话和草稿还在这台设备上，连上后接着发。')].filter(Boolean).join(en ? ' ' : ''); box.hidden = false; } }).catch(() => {}));
  const marked = (() => { try { return !!localStorage.getItem('catbox-wiped'); } catch { return false; } })();
  if (!marked) void window.caches?.has('catbox-wiped').then(on => { if (on) void wipeAll(); }, () => {});
  // 连上了再走：清着的等它清完（最多几秒，没清完的外壳接着清）
  const enter = async to => { await Promise.race([wiping, new Promise(r => setTimeout(r, 5000))]); location.replace(to || '/'); };
  const ask = new AbortController(), giveUp = setTimeout(() => ask.abort(), 5000);
  fetch('/api/devices/auth-mode?probe=1', { cache: 'no-store', signal: ask.signal }).then(r => (r.ok ? r.json() : null)).catch(() => null).then(j => {
    clearTimeout(giveUp);
    wait.hidden = true; form.hidden = false;
    tabs.hidden = !j?.password;
    const why = { removed: '这台设备在电脑上被移除了，要重新连接。', password: '访问密码换过了，要重新登录。' }[j?.why];
    if (why) { box.textContent = t(why); box.hidden = false; }
    if (why || marked) void wipeAll();
    setMode(j?.password ? 'pw' : 'pin');
    if (j?.retryAfter) startLock('pw', j.retryAfter);   // 报来的是密码那边还要锁多久
  });

  pin.addEventListener('input', () => { pin.value = pin.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6); syncGo(); if (!locked()) err.textContent = ''; });
  pw.addEventListener('input', () => { syncGo(); if (!locked()) err.textContent = ''; });
  document.getElementById('f').addEventListener('submit', async e => {
    e.preventDefault();
    if (mode === 'pw') {
      if (!pw.value.trim() || locked()) return;
      go.disabled = true;
      try {
        const r = await fetch('/api/devices/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ password: pw.value, ...touch }) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok) { await enter(j.to); return; }
        if (r.status === 429) { startLock('pw', j.retryAfter); pw.value = ''; return; }
        err.textContent = t(r.status >= 500 ? '连不上猫窝' : (j.error || '密码不对'));
      } catch { err.textContent = t('连不上猫窝'); }
      pw.value = ''; pw.focus(); syncGo();
      return;
    }
    if (pin.value.length !== 6 || locked()) return;
    go.disabled = true;
    try {
      const r = await fetch('/api/devices/pin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ pin: pin.value, ...touch }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { await enter(j.to); return; }
      if (r.status === 429) { startLock('pin', j.retryAfter); pin.value = ''; return; }
      err.textContent = t('配对码不对或过期了');
    } catch { err.textContent = t('连不上猫窝'); }
    pin.value = ''; pin.focus(); syncGo();
  });
})();
