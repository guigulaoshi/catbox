// 项目界面与图标自动刷新（平台通用能力）：
// 1. 轻量监测各项目静态 ui（file: / /raw/<id>/...）及其产物目录、以及项目 icon.svg 的修改时间，随 /api/tree 返回 uiStamps / iconStamp；
// 2. 提供 POST /api/ui/reload（{ id?, tab? }）供构建脚本或 Agent 在产物重建完成后主动触发右栏页签与图标刷新。
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const ASSET_EXT = /\.(html|htm|js|mjs|css|svg|json|png|jpe?g|webp|ico)$/i;
const SKIP_DIR = new Set(['.git', 'node_modules', '.catbox', '__pycache__', '.next', 'venv', '.venv']);
const MAX_SCAN = 60;

async function scanDirMaxMtime(rootDir, maxDepth = 2) {
  let top = 0, seen = 0;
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
      if (st?.isFile()) top = Math.max(top, Math.round(st.mtimeMs));
    }
  }
  await walk(rootDir, 0);
  return top;
}

export function createUiWatch({ tree, files, skills = null, ttlMs = 1200 } = {}) {
  let cacheAt = 0;
  const rawCache = new Map();
  let lastBump = 0, globalBump = 0;
  const nodeBumps = new Map(), tabBumps = new Map();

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

  async function resolveRawStamp(urlStr, scanSiblings) {
    const key = `${scanSiblings ? 'd:' : 'f:'}${urlStr}`;
    const now = Date.now();
    if (now - cacheAt < ttlMs && rawCache.has(key)) return rawCache.get(key);
    if (now - cacheAt >= ttlMs) { cacheAt = now; rawCache.clear(); }

    let top = 0;
    const m = /^\/raw\/([^/]+)\/([^?#]*)/.exec(String(urlStr || ''));
    if (m && files?.inside) {
      let ownerId, rel;
      try { ownerId = decodeURIComponent(m[1]); rel = decodeURIComponent(m[2]); } catch { ownerId = ''; rel = ''; }
      if (ownerId) {
        let at = await files.inside(ownerId, rel, { fallback: true });
        let st = at && await stat(at.real).catch(() => null);
        if (st?.isDirectory()) {
          top = Math.max(top, Math.round(st.mtimeMs));
          at = await files.inside(ownerId, path.join(rel, 'index.html'), { fallback: true });
          st = at && await stat(at.real).catch(() => null);
        }
        if (st?.isFile()) {
          top = Math.max(top, Math.round(st.mtimeMs));
          if (scanSiblings) {
            const sib = await scanDirMaxMtime(path.dirname(at.real), 2);
            top = Math.max(top, sib);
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
          if (st?.isFile()) top = Math.round(st.mtimeMs);
        }
      }
    }
    rawCache.set(key, top);
    return top;
  }

  async function stampsFor(node) {
    const nb = Math.max(globalBump, nodeBumps.get(node.id) || 0);
    let iconStamp = 0;
    if (node.icon) {
      const autoIcon = await resolveRawStamp(node.icon, false);
      // 图标的版本只跟着图标文件走：「全部重载」不算图标换了，不然设备上存着的图标全部作废、慢网上一起重下，把连接占满。
      // 点名重载这一段（带 id）的照算；查不到文件时间的只能靠重载记号
      iconStamp = Math.max(autoIcon, autoIcon ? nodeBumps.get(node.id) || 0 : nb);
    }
    const uiStamps = {};
    for (const u of node.tabs || node.ui || []) {
      if (!u?.name || !u?.url) continue;
      const autoUi = u.url.startsWith('/raw/') ? await resolveRawStamp(u.url, true) : 0;
      const manual = Math.max(nb, tabBumps.get(`${node.id}|${u.id}`) || 0, tabBumps.get(`${node.id}|${u.name}`) || 0); // tab 写页编号（写显示名也认）
      const st = Math.max(autoUi, manual);
      if (st > 0) uiStamps[u.name] = st;
    }
    return { iconStamp, uiStamps };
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

  return { bump, stampsFor, invalidate, handle };
}
