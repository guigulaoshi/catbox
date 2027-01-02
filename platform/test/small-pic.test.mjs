// 贴进来的图另存小图：对话那一格取小的，看大图、没小图的老消息取原图；原图一个字节不动；别处的路径、不是图的不收
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTerm } from '../lib/term/service.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200000, 7)]), JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(900, 3)]);

test('小图存取：有就给小的，没有照旧给原图，只认自己上传目录里的', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-small-')), up = path.join(top, 'uploads', 'a'), cwd = path.join(top, 'chat');
  await mkdir(cwd, { recursive: true });
  const driver = (_o, emit) => ({ kind: 'claude', id: () => 'n1', history: async () => [], start: async () => emit({ t: 'id', id: 'n1' }), send() {}, interrupt() {}, close() {} });
  const svc = await createTerm({ port: 0, runtimeDir: path.join(top, 'run'), resolve: async () => ({ cwd, spec: { agent: 'claude', command: 'echo hi' } }), uploadDir: () => up, drivers: { claude: driver } });
  const call = (p, body, type = 'application/json', more = {}) => fetch(`http://127.0.0.1:${svc.port}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${svc.token}`, 'Content-Type': type, ...more }, body });
  const pic = async (file, small) => { const r = await call(`/api/agent/image?id=a&path=${encodeURIComponent(file)}${small ? '&small=1' : ''}`); return [r.headers.get('content-type'), Buffer.from(await r.arrayBuffer())]; };
  const keep = async (file, buf) => (await (await call(`/api/file/small?id=a&path=${encodeURIComponent(file)}`, buf, 'image/jpeg')).json()).ok;
  try {
    await call('/api/open?id=a', JSON.stringify({ page: 'chat' }));
    const { file } = await (await call('/api/file?id=a', PNG, 'image/png', { 'X-File-Name': 'a.png' })).json();
    assert.ok((await pic(file, true))[1].equals(PNG), '还没小图：给原图');
    assert.equal(await keep(file, JPG), true);
    const [type, small] = await pic(file, true);
    assert.equal(type, 'image/jpeg'); assert.ok(small.equals(JPG));
    assert.ok((await pic(file, false))[1].equals(PNG), '看大图是原图');
    assert.ok((await readFile(file)).equals(PNG), '原图没动');
    // 不收的：不是图、上传目录以外的、跳出去的
    const other = path.join(cwd, 'b.png'); await writeFile(other, PNG);
    assert.equal(await keep(file, Buffer.from('<script>alert(1)</script>')), false);
    for (const p of [other, path.join(up, '..', '..', 'chat', 'b.png'), path.join(up, 'none.png'), 'a.png']) assert.equal(await keep(p, JPG), false, p);
    assert.deepEqual(await readdir(cwd), ['b.png']);
    // 原图后来被换掉：小图不作数
    const later = new Date(Date.now() + 60000); await utimes(file, later, later);
    assert.ok((await pic(file, true))[1].equals(PNG));
  } finally { await svc.close?.(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
