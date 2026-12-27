// 文档页读不到时不留空标题、地址指定的子页照样切过去；打不开的图片给一句话；带 BOM 的 SKILL.md、带行尾注释的 Codex 配置照样认
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractCodexMcp } from '../core/hotplug.mjs';
import { parseSkillFrontmatter } from '../core/skills.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('带 BOM 的 SKILL.md 读得出名字和介绍', () => {
  assert.deepEqual(parseSkillFrontmatter('\uFEFF---\r\nname: a\r\ndescription: b\r\n---\r\n'), { name: 'a', description: 'b' });
});

test('Codex 配置段标题后面带注释也认得出起止', () => {
  const got = extractCodexMcp('[mcp_servers.a] # 一个\ncommand = "x"\n[other] # 别的\nk = 1\n');
  assert.match(got, /command = "x"/);
  assert.doesNotMatch(got, /k = 1/);
});

test('文档页读不到、图片打不开', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-pagebroken-'));
  const home = path.join(top, 'home'), nest = path.join(top, 'nest');
  await mkdir(home); await mkdir(nest);
  await writeFile(path.join(nest, 'broken.png'), 'not an image');
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 360, height: 700 } });
  page.setDefaultTimeout(10000);
  try {
    await page.goto(`${base}/raw/catbox/tabs/file/index.html?lang=zh&path=${encodeURIComponent(path.join(nest, 'broken.png'))}`);
    await page.getByText('这张图打不开').waitFor();
    await page.route('**/api/context**', r => r.fulfill({ status: 500, body: 'boom' }));
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&view=rules&lang=zh`);
    await page.locator('#rules-list').getByText('没连上，稍后再试').waitFor();
    await page.locator('#subtabs [data-tab="about"]').click();
    await page.getByRole('button', { name: '重试' }).waitFor();
    assert.equal(await page.locator('#pane-about h2.sec:visible').count(), 0);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
