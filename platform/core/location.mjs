// 手机同步的当前位置、地址与时区：运行态文件（不进快照，只存最新一条）。
// POST /api/location 上报，GET /api/location 读取（实时算 localTime 与 24h stale），DELETE /api/location 清除。
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

const STALE_MS = 24 * 3600 * 1000;

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function validTz(tz) {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function formatLocalTime(ts, tz) {
  if (!validTz(tz)) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ts));
    const m = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute} (${tz})`;
  } catch {
    return '';
  }
}

const substantive = r => (r ? JSON.stringify([r.lat, r.lng, r.accuracy, r.address, r.city, r.region, r.country, r.tz, r.offsetMin, r.device]) : '');

// 供运行中对话判断位置是否变化：只看坐标、地址、行政区与时区，不因本地时间走字或精度微抖每轮重复注入
export const locationFingerprint = r => (r && !r.stale
  ? JSON.stringify([r.lat ?? null, r.lng ?? null, r.address || '', r.city || '', r.region || '', r.country || '', r.tz || ''])
  : '');

export function createLocation({ home, now = Date.now, onChange = () => {} }) {
  const file = path.join(home, 'location.json');
  let queue = Promise.resolve();
  const line = fn => (queue = queue.catch(() => {}).then(fn));

  const decorate = data => {
    if (!data || typeof data !== 'object') return null;
    const t = now();
    const at = Number(data.at) || 0;
    const localTime = data.tz ? formatLocalTime(t, data.tz) : '';
    // 定位时间比收到的时间早的按定位时间算：手机当场定不了位时会交上一次的旧点
    const fixed = Math.min(at, Number(data.capturedAt) || at);
    const stale = !at || (t - fixed > STALE_MS);
    return { ...data, localTime, stale };
  };

  async function read() {
    const raw = await readJson(file, null);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? decorate(raw) : null;
  }

  const summaryOf = cur => {
    if (!cur || cur.stale) return '';
    const place = cur.address
      || [cur.city, cur.region, cur.country].filter(Boolean).join(', ')
      || (cur.lat != null && cur.lng != null ? `${Number(cur.lat).toFixed(4)}, ${Number(cur.lng).toFixed(4)}` : '');
    // 定位是一小时以前的：写明多久以前，别当成就在这
    const hours = cur.lat != null && cur.capturedAt ? Math.floor((now() - cur.capturedAt) / 3600_000) : 0;
    return [place && hours >= 1 ? `${place}（${hours} 小时前的定位）` : place, cur.localTime].filter(Boolean).join(' · ');
  };

  async function summary() {
    return summaryOf(await read());
  }

  async function state() {
    const cur = await read();
    if (!cur || cur.stale) return { fingerprint: '', summary: '' };
    return { fingerprint: locationFingerprint(cur), summary: summaryOf(cur) };
  }

  async function update(payload, ctx = {}) {
    const j = payload && typeof payload === 'object' ? payload : {};
    const hasLat = j.lat !== undefined && j.lat !== null && j.lat !== '';
    const hasLng = j.lng !== undefined && j.lng !== null && j.lng !== '';
    let lat = null, lng = null;
    if (hasLat || hasLng) {
      if (!hasLat || !hasLng) throw Object.assign(new Error('位置或时区信息不正确'), { status: 400 });
      const nLat = Number(j.lat), nLng = Number(j.lng);
      if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) {
        throw Object.assign(new Error('位置或时区信息不正确'), { status: 400 });
      }
      lat = nLat;
      lng = nLng;
    }

    const rawTz = str(j.tz, 80);
    if (rawTz && !validTz(rawTz)) {
      throw Object.assign(new Error('位置或时区信息不正确'), { status: 400 });
    }
    const tz = rawTz || '';

    if (lat === null && !tz) {
      throw Object.assign(new Error('位置或时区信息不正确'), { status: 400 });
    }

    let accuracy = null;
    if (j.accuracy !== undefined && j.accuracy !== null && j.accuracy !== '') {
      const a = Number(j.accuracy);
      if (Number.isFinite(a) && a >= 0) accuracy = Math.round(a * 10) / 10;
    }

    let offsetMin = null;
    if (j.offsetMin !== undefined && j.offsetMin !== null && j.offsetMin !== '') {
      const om = Number(j.offsetMin);
      if (Number.isFinite(om) && om >= -840 && om <= 840) offsetMin = Math.trunc(om);
    }

    const at = now();
    const rawTime = Number(j.time);
    let capturedAt = Number.isFinite(rawTime) && rawTime > 0 ? Math.min(Math.trunc(rawTime), at) : at;
    // 一天以前的旧点不算当前位置：只留时区（时区是手机当场的）
    const old = lat !== null && at - capturedAt > STALE_MS && !!tz;
    if (old) { lat = null; lng = null; accuracy = null; capturedAt = at; }
    const where = k => (old ? '' : k);

    const record = {
      lat,
      lng,
      accuracy,
      address: where(str(j.address, 300)),
      city: where(str(j.city, 100)),
      region: where(str(j.region, 100)),
      country: where(str(j.country, 100)),
      tz,
      offsetMin,
      device: str(ctx.device || j.device, 120),
      capturedAt,
      at,
    };

    const changed = await line(async () => {
      const prev = await readJson(file, null);
      const diff = substantive(prev) !== substantive(record);
      await writeJson(file, record);
      return diff;
    });
    if (changed) onChange?.();
    return decorate(record);
  }

  async function clear() {
    await line(async () => {
      await rm(file, { force: true });
    });
    onChange?.();
  }

  async function handle(ctx) {
    if (ctx.url.pathname !== '/api/location') return false;
    if (ctx.req.method === 'GET') {
      ctx.send(200, { ok: true, location: await read() });
      return true;
    }
    if (ctx.req.method === 'POST') {
      const j = await ctx.body();
      const loc = await update(j, ctx);
      ctx.send(200, { ok: true, location: loc });
      return true;
    }
    if (ctx.req.method === 'DELETE') {
      await clear();
      ctx.send(200, { ok: true });
      return true;
    }
    return false;
  }

  return { read, update, clear, summary, state, handle };
}
