// Drive 客户端（core/drive.mjs）：用假的 Google 接口测找/建目录、上传新文件和覆盖旧文件、令牌过期自己刷新、刷新失败记下来
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDrive, md5File } from '../core/drive.mjs';

function fakeGoogle() {
  const items = new Map(); let n = 0, refreshOk = true, busy = false; const calls = [];
  const json = (status, j) => ({ ok: status < 300, status, json: async () => j, text: async () => JSON.stringify(j), headers: new Map() });
  const fetch = async (url, init = {}) => {
    const u = new URL(url), m = init.method || 'GET';
    calls.push(`${m} ${u.pathname}`);
    if (u.pathname === '/token' && busy) return { ok: false, status: 503, json: async () => { throw new SyntaxError('不是 JSON'); } };
    if (u.pathname === '/token') return refreshOk ? json(200, { access_token: 'fresh', expires_in: 3600 }) : json(400, { error: 'invalid_grant' });
    if (u.pathname === '/drive/v3/files' && m === 'GET') {
      const q = u.searchParams.get('q'), parent = /'([^']+)' in parents/.exec(q)[1], name = /name = '([^']+)'/.exec(q)?.[1], folder = q.includes("mimeType = 'application/vnd.google-apps.folder'");
      return json(200, { files: [...items.entries()].filter(([, f]) => f.parent === parent && (!name || f.name === name) && f.folder === folder).map(([id, f]) => ({ id, name: f.name, md5Checksum: f.md5 })) });
    }
    if (u.pathname === '/drive/v3/files' && m === 'POST') { const b = JSON.parse(init.body), id = `d${++n}`; items.set(id, { name: b.name, parent: b.parents[0], folder: true }); return json(200, { id }); }
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const old = u.pathname.split('/')[5], b = JSON.parse(init.body), id = old || `f${++n}`;
      if (!old) items.set(id, { name: b.name, parent: b.parents[0], folder: false });
      return { ok: true, status: 200, headers: new Map([['location', `https://up.example/${id}`]]) };
    }
    if (u.host === 'up.example') { const id = u.pathname.slice(1), md5 = createHash('md5').update(init.body).digest('hex'); items.get(id).md5 = md5; return json(200, { id, md5Checksum: md5, size: String(init.body.length) }); }
    if (m === 'DELETE') { items.delete(u.pathname.split('/').pop()); return { ok: true, status: 204 }; }
    return json(404, {});
  };
  return { fetch, items, calls, fail: () => { refreshOk = false; }, busy: on => { busy = on; } };
}

test('Drive：目录有就用、没有就建；新文件上传、同名覆盖；令牌过期自己刷新', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'drv-'));
  try {
    await writeFile(path.join(dir, 'youtube-client.json'), JSON.stringify({ installed: { client_id: 'c', client_secret: 's' } }));
    await writeFile(path.join(dir, 'drive-token.json'), JSON.stringify({ refresh_token: 'r', access_token: 'old', expires_at: 1 }));
    const g = fakeGoogle(), d = createDrive({ dir, fetch: g.fetch });
    assert.deepEqual(await d.status(), { dir, client: true, authorized: true, error: '' });
    const a = await d.folder(['CatBox', 'life']);
    assert.equal(await d.folder(['CatBox', 'life']), a, '第二次找到同一个');
    assert.equal(g.calls.filter(c => c === 'POST /drive/v3/files').length, 2, '只建了两层一次');
    assert.equal(JSON.parse(await readFile(path.join(dir, 'drive-token.json'), 'utf8')).access_token, 'fresh', '过期令牌刷新后记下');
    const f = path.join(dir, 'x.tar.xz');
    await writeFile(f, 'one');
    const up1 = await d.upload(f, a);
    assert.equal(up1.md5, await md5File(f));
    await writeFile(f, 'two');
    const up2 = await d.upload(f, a);
    assert.equal(up2.id, up1.id, '同名的覆盖，不另建');
    assert.deepEqual((await d.files(a)).map(x => x.name), ['x.tar.xz']);
    await d.remove(up1.id);
    assert.deepEqual(await d.files(a), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Drive：刷新令牌失败报错并记下原因', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'drv-'));
  try {
    await writeFile(path.join(dir, 'youtube-client.json'), JSON.stringify({ installed: { client_id: 'c' } }));
    await writeFile(path.join(dir, 'drive-token.json'), JSON.stringify({ refresh_token: 'r' }));
    const g = fakeGoogle(); g.fail();
    const d = createDrive({ dir, fetch: g.fetch });
    await assert.rejects(d.files('root'), /授权失效：invalid_grant/);
    assert.equal((await d.status()).error, 'invalid_grant');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Drive：谷歌一时出错（5xx）不记成授权失效，好了接着用', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'drv-'));
  try {
    await writeFile(path.join(dir, 'youtube-client.json'), JSON.stringify({ installed: { client_id: 'c' } }));
    await writeFile(path.join(dir, 'drive-token.json'), JSON.stringify({ refresh_token: 'r' }));
    const g = fakeGoogle(), d = createDrive({ dir, fetch: g.fetch });
    g.busy(true); await assert.rejects(d.files('root'), /暂时没回应（503）/);
    assert.equal((await d.status()).error, '');
    g.busy(false); assert.deepEqual(await d.files('root'), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
