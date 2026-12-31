// 项目界面与图标自动刷新（平台通用能力）：
// 1. 轻量监测各项目静态 ui（file: / /raw/<id>/...）及其产物目录、以及项目 icon.svg 的修改时间，随 /api/tree 返回 uiStamps / iconStamp；
// 2. 主动轮询检测产物从无到有新建或覆盖更新，防抖触发 onChange 通知外壳刷新；
// 3. 提供 POST /api/ui/reload（{ id?, tab? }）供构建脚本或 Agent 在产物重建完成后主动触发右栏页签与图标刷新。
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const ASSET_EXT = /\.(html|htm|js|mjs|css|svg|json|png|jpe?g|webp|ico)$/i;
const SKIP_DIR = new Set(['.git', 'node_modules', '.catbox', '__pycache__', '.next', 'venv', '.venv']);
const MAX_SCAN = 60;

async function scanDirMeta(rootDir, maxDepth = 2) {
  let mtime = 0, size = 0, count = 0, seen = 0;
  async function walk(dir, depth) {
    if (seen >= MAX_SCAN) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (seen >= MAX_SCAN) return;
      if (!e.name || e.name.startsWith('.')) continue;
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIR.has(e.name)) await walk(path.join(dir, e.name), depth + 1);
        continue;
      }
      if (!ASSET_EXT.test(e.name)) continue;
      seen++;
      const st = await stat(path.join(dir, e.name)).catch(() => null);
      if (st?.isFile()) {
        mtime = Math.max(mtime, Math.round(st.mtimeMs));
        size += st.size;
        count++;
      }
    }
  }
  await walk(rootDir, 0);
  return { mtime, size, count };
}

export function createUiWatch({ tree, files, skills = null, ttlMs = 2500, pollMs = 2500, debounceMs = 250, onChange = null } = {}) {
  let cacheAt = 0;
  const rawCache = new Map();
  let lastBump = 0, globalBump = 0;
  const nodeBumps = new Map(), tabBumps = new Map();

  let running = false;
  let checkPromise = null;
  let pollTimer = null;
  let debounceTimer = null;
  let lastSnap = null;
  const pendingChanges = new Map();

  function invalidate() {
    cacheAt = 0;
    rawCache.clear();
  }

  function bump({ id = '', tab = '' } = {}) {
    const v = Math.max(Date.now(), lastBump + 1);
    lastBump = v;
    if (!id) globalBump = v;
    else if (!tab) nodeBumps.set(id, v);
    else tabBumps.set(`${id}|${tab}`, v);
    invalidate();
    return v;
  }

  async function resolveRawMeta(urlStr, scanSiblings, node = null) {
    const key = `${scanSiblings ? 'd:' : 'f:'}${urlStr}`;
    const now = Date.now();
    if (now - cacheAt < ttlMs && rawCache.has(key)) return rawCache.get(key);
    if (now - cacheAt >= ttlMs) { cacheAt = now; rawCache.clear(); }

    let mtime = 0, sig = '';
    const m = /^\/raw\/([^/]+)\/([^?#]*)/.exec(String(urlStr || ''));
    if (m && files?.inside) {
      let ownerId, rel;
      try { ownerId = decodeURIComponent(m[1]); rel = decodeURIComponent(m[2]); } catch { ownerId = ''; rel = ''; }
      if (ownerId) {
        const hitNode = node && node.id === ownerId ? node : null;
        let at = await files.inside(ownerId, rel, { fallback: true, node: hitNode });
        let st = at && await stat(at.real).catch(() => null);
        if (st?.isDirectory()) {
          mtime = Math.max(mtime, Math.round(st.mtimeMs));
          at = await files.inside(ownerId, path.join(rel, 'index.html'), { fallback: true, node: hitNode });
          st = at && await stat(at.real).catch(() => null);
        }
        if (st?.isFile()) {
          const fm = Math.round(st.mtimeMs);
          mtime = Math.max(mtime, fm);
          if (scanSiblings) {
            const sib = await scanDirMeta(path.dirname(at.real), 2);
            mtime = Math.max(mtime, sib.mtime);
            sig = `${fm}:${st.size}:${sib.mtime}:${sib.size}:${sib.count}`;
          } else {
            sig = `${fm}:${st.size}`;
          }
        }
      }
    } else {
      const sm = /^\/api\/(?:templates|skills)\/icon\/([^/?#]+)/.exec(String(urlStr || ''));
      if (sm && skills) {
        let sid; try { sid = decodeURIComponent(sm[1]); } catch { sid = ''; }
        const info = sid ? ((await skills.templateManifest?.(sid).catch(() => null)) || (await skills.manifest?.(sid).catch(() => null))) : null;
        if (info?.iconFile) {
          const st = await stat(info.iconFile).catch(() => null);
          if (st?.isFile()) {
            mtime = Math.round(st.mtimeMs);
            sig = `${mtime}:${st.size}`;
          }
        }
      }
    }
    const res = { mtime, sig };
    rawCache.set(key, res);
    return res;
  }

  async function stampsFor(node) {
    const nb = Math.max(globalBump, nodeBumps.get(node.id) || 0);
    let iconStamp = 0;
    if (node.icon) {
      const autoIcon = (await resolveRawMeta(node.icon, false, node)).mtime;
      // 图标的版本只跟着图标文件走：「全部重载」不算图标换了，不然设备上存着的图标全部作废、慢网上一起重下，把连接占满。
      // 点名重载这一段（带 id）的照算；查不到文件时间的只能靠重载记号
      iconStamp = Math.max(autoIcon, autoIcon ? nodeBumps.get(node.id) || 0 : nb);
    }
    const uiStamps = {};
    for (const u of node.tabs || node.ui || []) {
      if (!u?.name || !u?.url) continue;
      const autoUi = u.url.startsWith('/raw/') ? (await resolveRawMeta(u.url, true, node)).mtime : 0;
      const manual = Math.max(nb, tabBumps.get(`${node.id}|${u.id}`) || 0, tabBumps.get(`${node.id}|${u.name}`) || 0); // tab 写页编号（写显示名也认）
      const st = Math.max(autoUi, manual);
      if (st > 0) uiStamps[u.name] = st;
    }
    return { iconStamp, uiStamps };
  }

  function scheduleNotify(changes) {
    if (!running) return;
    for (const ch of changes) pendingChanges.set(`${ch.id}|${ch.tab || ''}|${ch.kind}`, ch);
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!pendingChanges.size) return;
      const batch = [...pendingChanges.values()];
      pendingChanges.clear();
      try { onChange?.({ changes: batch }); } catch { /* 通知失败不影响监控 */ }
    }, debounceMs);
    debounceTimer.unref?.();
  }

  async function check() {
    if (checkPromise) return checkPromise;
    checkPromise = (async () => {
      invalidate();
      const nodes = await tree.nodes().catch(() => []);
      const cur = new Map();
      for (const node of nodes) {
        const iconMeta = node.icon ? await resolveRawMeta(node.icon, false, node) : { mtime: 0, sig: '' };
        const tabs = new Map();
        for (const u of node.tabs || node.ui || []) {
          if (!u?.name || !u?.url || !u.url.startsWith('/raw/')) continue;
          const tabKey = u.id || u.name;
          const meta = await resolveRawMeta(u.url, true, node);
          tabs.set(tabKey, { name: u.name, id: u.id || '', mtime: meta.mtime, sig: meta.sig });
        }
        cur.set(node.id, { iconMtime: iconMeta.mtime, iconSig: iconMeta.sig, tabs });
      }
      if (!running) return { changed: [] };
      if (!lastSnap) {
        lastSnap = cur;
        return { changed: [] };
      }
      const changed = [];
      for (const [id, next] of cur) {
        const prev = lastSnap.get(id);
        if (!prev) continue;
        if (next.iconSig !== prev.iconSig) {
          if (next.iconMtime <= prev.iconMtime && next.iconSig) bump({ id });
          changed.push({ id, kind: 'icon' });
        }
        for (const [tabKey, tNext] of next.tabs) {
          const tPrev = prev.tabs.get(tabKey);
          if (!tPrev) {
            if (tNext.sig) changed.push({ id, tab: tNext.id || tNext.name, kind: 'ui' });
            continue;
          }
          if (tNext.sig !== tPrev.sig) {
            if (tNext.mtime <= tPrev.mtime && tNext.sig) bump({ id, tab: tNext.id || tNext.name });
            changed.push({ id, tab: tNext.id || tNext.name, kind: 'ui' });
          }
        }
      }
      lastSnap = cur;
      if (changed.length) scheduleNotify(changed);
      return { changed };
    })().finally(() => { checkPromise = null; });
    return checkPromise;
  }

  function start() {
    if (running) return;
    running = true;
    void check().catch(() => {});
    pollTimer = setInterval(() => {
      if (!running) return;
      void check().catch(() => {});
    }, pollMs);
    pollTimer.unref?.();
  }

  function stop() {
    running = false;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    pendingChanges.clear();
    lastSnap = null;
  }

  async function handle({ req, url, send, body }) {
    if (req.method !== 'POST' || url.pathname !== '/api/ui/reload') return false;
    const j = await body().catch(() => ({}));
    const rawId = String(j.id || '').trim();
    const tab = String(j.tab || '').trim();
    let targetId = '';
    if (rawId) {
      const all = await tree.nodes();
      const hit = all.find(n => n.id === rawId) || all.find(n => n.name === rawId);
      if (!hit) { send(404, { error: '没有这段对话' }); return true; }
      targetId = hit.id;
    }
    const stamp = bump({ id: targetId, tab });
    send(200, { ok: true, id: targetId || '*', tab: tab || '*', stamp });
    return true;
  }

  return { bump, stampsFor, invalidate, check, start, stop, close: stop, active: () => running, handle };
}
