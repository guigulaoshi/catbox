// 刷新后留在原处：页面里的子页、筛选这些选中的是哪个，记在这个窗口里（sessionStorage，关掉窗口就没了；只记选中的是哪项，不记内容），刷新、整页重载后照着恢复。
// 各页各对话分开记（地址的路径加 id、dir、project、file、view）。用法：let tab = catboxKeep.get('tab', ['a', 'b']) || 'a'；切换时 catboxKeep.set('tab', tab)。
// 记着的不在 allowed 里（那一项没了）就当没记。模板用的是同步过去的拷贝（platform/lib/portable.json）。
(() => {
  const q = new URLSearchParams(location.search);
  const key = name => `catbox.keep:${location.pathname.replace(/^\/svc\/\d+/, '')}|${['id', 'dir', 'project', 'file', 'view'].map(k => q.get(k) || '').join('|')}:${name}`;
  window.catboxKeep = {
    get(name, allowed = null) { try { const v = JSON.parse(sessionStorage.getItem(key(name)) ?? 'null'); return v == null || (allowed && !allowed.includes(v)) ? null : v; } catch { return null; } },
    set(name, value) { try { sessionStorage.setItem(key(name), JSON.stringify(value)); } catch { /* 存不了就只管这一次 */ } },
  };
})();
