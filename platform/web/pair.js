// 配对与网页版登录页：服务器开启网页版密码时支持「密码 / 配对码」两种方式；校验通过发设备 Cookie，直接进猫窝
(() => {
  const EN = {
    '连接猫窝': 'Connect to CatBox', '连接': 'Connect', '密码': 'Password', '配对码': 'Pairing code',
    '输入访问密码': 'Enter password', '显示密码': 'Show password', '隐藏密码': 'Hide password',
    '在电脑上打开猫窝的「设置 › 连接 › 设备」，点「连一台新的」就有 6 位配对码。': 'On the computer, open CatBox Settings › Connections › Devices and click “Pair a new one” to get a 6-digit code.',
    '密码在电脑上猫窝的「设置 › 连接 › 网页版」里。': 'Find the password on the computer, in CatBox Settings › Connections › Web access.',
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
  let mode = 'pin', lockUntil = 0, lockTimer = 0;

  const syncGo = () => {
    const locked = mode === 'pw' && lockUntil > Date.now();
    go.disabled = locked || (mode === 'pw' ? !pw.value.trim() : pin.value.length !== 6);
  };
  const showLock = () => {
    const left = Math.ceil((lockUntil - Date.now()) / 1000);
    if (left <= 0) {
      clearInterval(lockTimer); lockTimer = 0; lockUntil = 0;
      if (mode === 'pw') err.textContent = '';
      syncGo();
      return;
    }
    if (mode === 'pw') err.textContent = en ? `Too many attempts, try again in ${left}s` : `密码错太多次，请 ${left} 秒后再试`;
    syncGo();
  };
  const startLock = sec => {
    clearInterval(lockTimer);
    lockUntil = Date.now() + Math.max(1, Math.min(300, Number(sec) || 60)) * 1000;
    showLock();
    lockTimer = setInterval(showLock, 1000);
  };
  const setMode = next => {
    mode = next;
    tabPw.setAttribute('aria-selected', String(mode === 'pw'));
    tabPin.setAttribute('aria-selected', String(mode === 'pin'));
    pwWrap.hidden = mode !== 'pw';
    pin.hidden = mode !== 'pin';
    err.textContent = '';
    document.getElementById('how').textContent = t(mode === 'pw' ? '密码在电脑上猫窝的「设置 › 连接 › 网页版」里。' : '在电脑上打开猫窝的「设置 › 连接 › 设备」，点「连一台新的」就有 6 位配对码。');
    syncGo();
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
  const ask = new AbortController(), giveUp = setTimeout(() => ask.abort(), 5000);
  fetch('/api/devices/auth-mode', { cache: 'no-store', signal: ask.signal }).then(r => (r.ok ? r.json() : null)).catch(() => null).then(j => {
    clearTimeout(giveUp);
    wait.hidden = true; form.hidden = false;
    tabs.hidden = !j?.password;
    setMode(j?.password ? 'pw' : 'pin');
  });

  pin.addEventListener('input', () => { pin.value = pin.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6); syncGo(); err.textContent = ''; });
  pw.addEventListener('input', () => { syncGo(); if (lockUntil <= Date.now()) err.textContent = ''; });
  document.getElementById('f').addEventListener('submit', async e => {
    e.preventDefault();
    if (mode === 'pw') {
      if (!pw.value.trim() || lockUntil > Date.now()) return;
      go.disabled = true;
      try {
        const r = await fetch('/api/devices/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ password: pw.value }) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok) { location.replace(j.to || '/'); return; }
        if (r.status === 429) { startLock(j.retryAfter); pw.value = ''; return; }
        err.textContent = t(r.status >= 500 ? '连不上猫窝' : (j.error || '密码不对'));
      } catch { err.textContent = t('连不上猫窝'); }
      pw.value = ''; pw.focus(); syncGo();
      return;
    }
    if (pin.value.length !== 6 || lockUntil > Date.now()) return;
    go.disabled = true;
    try {
      const r = await fetch('/api/devices/pin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ pin: pin.value }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { location.replace(j.to || '/'); return; }
      if (r.status === 429) { startLock(j.retryAfter); pin.value = ''; return; }
      err.textContent = t('配对码不对或过期了');
    } catch { err.textContent = t('连不上猫窝'); }
    pin.value = ''; pin.focus(); syncGo();
  });
})();
