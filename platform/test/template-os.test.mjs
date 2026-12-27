// template.json 的 os：别的系统上建不了这个模板的对话，已有的页面换成说明页、不起服务
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSkills } from '../core/skills.mjs';
import { createTree } from '../core/tree.mjs';

test('模板只支持 macOS：Windows 上建不了，已有对话不起服务、页面是说明页；Mac 上照常', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tplos-'));
  try {
    const home = path.join(top, 'runtime'), templates = path.join(top, 'templates'), chat = path.join(top, 'chats', 'old');
    await mkdir(home, { recursive: true });
    await mkdir(path.join(templates, 'studio'), { recursive: true });
    await mkdir(path.join(chat, '.catbox'), { recursive: true });
    await writeFile(path.join(templates, 'studio', 'template.json'), JSON.stringify({ name: '直播台', os: ['mac'], services: [{ name: '服务', port: 4999, command: 'zsh start.sh' }], tabs: [{ id: 'a', name: '数据', url: 'http://127.0.0.1:4999/' }] }));
    await writeFile(path.join(chat, '.catbox', 'chat.json'), JSON.stringify({ id: 'old', template: 'studio' }));
    await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'old', dir: chat }]));
    const make = os => createTree({ home, os, chatsDir: path.join(top, 'chats'), self: { id: 'catbox', dir: path.join(top, 'self'), name: '猫窝' }, skills: createSkills({ templatesDir: templates, skillsDir: path.join(top, 'skills'), homeDir: top }) });
    const win = make('win');
    await assert.rejects(win.add({ name: '新的', template: 'studio' }), { message: '模板「直播台」只支持 macOS' });
    const w = await win.find('old');
    assert.deepEqual(w.services, []);
    assert.match(w.tabs[0].url, /^\/unsupported\.html\?name=/);
    const mac = make('mac');
    const m = await mac.find('old');
    assert.equal(m.services.length, 1);
    assert.equal(m.tabs[0].url, 'http://127.0.0.1:4999/');
    assert.ok(await mac.add({ name: '新的', template: 'studio' }));
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
