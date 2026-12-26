// 「文档 › 简介」里「系统」那一行的说明要跟外壳「系统」页签的子菜单对上：菜单改了名字或增减了，这里跟着改
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('简介里「系统」的说明照外壳系统菜单的子项顺序写，英文也有', async () => {
  const shell = await readFile(path.join(plat, 'web/shell.js'), 'utf8'), ctx = await readFile(path.join(plat, 'tabs/context/context.js'), 'utf8'), i18n = await readFile(path.join(plat, 'web/i18n.js'), 'utf8');
  const fn = /function allSettingsItems\([\s\S]*?\n}\n/.exec(shell)[0];
  const names = [...fn.matchAll(/name: '([^']+)'/g)].map(m => m[1]);
  const manageDesc = /const SYSTEM_MANAGE = \{ name: '系统', description: '([^']+)' \}/.exec(ctx)[1];
  const chatDesc = /const SYSTEM_CHAT = \{ name: '系统', description: '([^']+)' \}/.exec(ctx)[1];
  assert.deepEqual(manageDesc.split('、'), names);
  assert.deepEqual(chatDesc.split('、'), names.filter(n => n !== '设置'));
  assert.ok(i18n.includes(`'${manageDesc}':`), '猫窝英文词条');
  assert.ok(i18n.includes(`'${chatDesc}':`), '普通对话英文词条');
});
