import { readFileSync } from 'node:fs';
// 对话页快捷回复（chat.js 的 quickRepliesFor）：几道题各出各的选项、推荐项标出来、认不出的不乱出「选 N」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'agent', 'chat.js'), 'utf8');
const block = src.slice(src.indexOf('const cutLabel'), src.indexOf("const qBox = el('div', 'qreplies');"));
const quickRepliesFor = new Function(`${block}; return quickRepliesFor;`)();
const show = gs => gs.map(g => [g.title, g.options.map(o => `${o.send}${o.rec ? '*' : ''}`)]);

test('快捷回复：两道题、选项没加引号、推荐写在选项后面', () => {
  const text = `需要你拍板：

1. iOS 怎么连：做主屏幕 Web App + Tailscale 正规证书（推荐），还是做原生壳 + 付费开发者账号签名？
2. 配对方式：主屏幕 App 首页输 6 位配对码（推荐），还是沿用现在的一次性链接？`;
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['iOS 怎么连', ['主屏幕 Web App + Tailscale 正规证书*', '原生壳 + 付费开发者账号签名']],
    ['配对方式', ['主屏幕 App 首页输 6 位配对码*', '沿用现在的一次性链接']],
  ]);
});

test('快捷回复：引号写法与「推荐前者」', () => {
  const text = '1. 技能在哪看：「文档」页里加一组「技能」（推荐），还是另开一个「技能」页签？\n2. 图标：「放大居中」还是「保持原样」？我推荐后者。';
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['技能在哪看', ['文档页里加一组技能*', '另开一个技能页签']],
    ['图标', ['放大居中', '保持原样*']],
  ]);
});

test('快捷回复：题里有认不出选项的，不把题当选项出「选 N」', () => {
  const text = '还有两件事要你定：\n1. 备份放哪里比较好？\n2. 要不要每天跑？';
  assert.deepEqual(quickRepliesFor(text), []);
});

test('快捷回复：自问自答的题，下面几条是结论不是选项；真在问用户的照旧出', () => {
  const said = (q, ...items) => `测完了，结论如下：\n\n1. **两次结果一致**：\n   * 每一步都对得上。\n   * 误差很小。\n\n2. **${q}**\n${items.map(x => `   * ${x}`).join('\n')}\n\n这一轮数据都是实测的。`;
  const facts = ['**在光线好的地方**：**完全能用**（几秒就出结果）。', '**在很暗的地方**：**只能看个大概，别指望每次都准**——换更好的镜头也一样。', '**网上那些一次就成的演示**，多半挑过片段。'];
  for (const q of ['所以「新方案 + 旧设备」到底能不能用？', '为什么两次差这么多？', '这说明了什么？', '它是不是真的更快？']) assert.deepEqual(quickRepliesFor(said(q, ...facts)), [], q);
  // 标了推荐的、问用户要不要的、几条短得就是回话的：还是选项
  const labels = (q, ...items) => quickRepliesFor(said(q, ...items)).flatMap(g => g.options.map(o => o.send));
  assert.deepEqual(labels('旧设备能不能停用？', '**现在就停用旧设备（推荐）**：省电。', '**留着当备用机再用半年**：稳。'), ['现在就停用旧设备', '留着当备用机再用半年']);
  assert.deepEqual(labels('你要不要换新方案？', '**换成新方案并保留旧数据**：快。', '**继续用旧方案先不动它**：稳。'), ['换成新方案并保留旧数据', '继续用旧方案先不动它']);
  assert.deepEqual(labels('这个误差能不能接受？', '**能接受**', '**不能**'), ['能接受', '不能']);
});

test('快捷回复：说了要用户拍板、或叫人选的，题再像自问自答也出它的选项', () => {
  const ask = (head, tail = '') => `${head}\n\n1. 数据存哪里？\n   - A（推荐）：本机\n   - B：网盘\n2. 旧接口是否保留？\n   - 保留旧接口同时上新接口\n   - 直接换成新接口不留旧的${tail}`;
  const want = [['数据存哪里', ['A：本机*', 'B：网盘']], ['旧接口是否保留', ['保留旧接口同时上新接口', '直接换成新接口不留旧的']]];
  for (const text of [ask('需要你拍板：'), ask('有两件事要你定：'), ask('整理好了：', '\n\n每题你选哪个？')]) assert.deepEqual(show(quickRepliesFor(text)), want, text);
  assert.deepEqual(show(quickRepliesFor('1. 旧接口是否保留？\n   - 保留旧接口同时上新接口\n   - 直接换成新接口不留旧的\n\n你定一下。')), [want[1]]);
});

test('快捷回复：只有自问自答时一个按钮都不出，后面真在问的照旧出', () => {
  const said = q => `查完了：\n\n1. **${q}**\n   - **上次改动没有带上索引**：所以慢。\n   - **缓存一直没有命中过**：又慢一截。`;
  for (const q of ['到底能不能用？', '这有用吗？', '为什么我这边是好的？', '为什么需要重启？', '为啥会变慢？', '怎么会这样？', '问题出在哪？', '原因是啥？', '怎么修的？', '差多少？', '效果怎么样？', '现在什么情况？', 'Why is it slow?']) {
    assert.deepEqual(quickRepliesFor(said(q)), [], q);
    assert.deepEqual(quickRepliesFor(`${said(q)}\n\n以上都是实测。`), [], q);
  }
  assert.deepEqual(show(quickRepliesFor(`${said('为什么会变慢？')}\n\n要我现在就修吗？`)), [['', ['可以，继续', '先等等']]]);
  assert.deepEqual(show(quickRepliesFor(`1. 存哪里？\n   - A（推荐）：本机\n   - B：网盘\n\n## 附\n\n${said('为什么会变慢？').split('\n\n')[1]}`)), [['存哪里', ['A：本机*', 'B：网盘']]]);
  // 问做法、问放哪、问留多久的是在问人
  for (const q of ['这个怎么修？', '备份放在哪？', '日志保留多久？', 'Why not do it today?']) assert.equal(quickRepliesFor(said(q))[0]?.options.length, 2, q);
});

test('快捷回复：编号列表本身是几个方案（不是题）时照旧出「选 N」', () => {
  const text = '有三个方案：\n1. 全部重写\n2. 只改接口\n3. 先不动\n你选哪个？';
  assert.deepEqual(show(quickRepliesFor(text)), [['', ['选 1：全部重写', '选 2：只改接口', '选 3：先不动']]]);
});

test('快捷回复：编号题下面挂 A/B 子项（含推荐），每题一组', () => {
  const text = `需要你拍板：

1. 兼容清单怎么存：
   - A（推荐）：存成机器可读的清单文件。
   - B：只写说明文档。
2. 对话历史放哪：
- A（推荐）：「系统」新加「历史」页签。
- B：放进「开发」里。
- C：先不做。
选好告诉我。`;
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['兼容清单怎么存', ['A：存成机器可读的清单文件*', 'B：只写说明文档']],
    ['对话历史放哪', ['A：「系统」新加「历史」页签*', 'B：放进「开发」里', 'C：先不做']],
  ]);
});

test('对话里的 Markdown（marked）：列表按缩进保留层级，编号项下不缩进的「- 」也算子项；列表里缩进的代码块、本机图片、文件链接、裸网址遇中文标点断开', async () => {
  await import('../web/vendor/marked.umd.js');
  const a = src.indexOf('const esc ='), b = src.indexOf('// —— 复制按钮');
  const md0 = new Function('q', 'window', `${src.slice(a, b)}; return md;`)('?id=p', globalThis);
  const md = t => md0(t).replace(/\n/g, '');
  assert.equal(md('1. 题一：\n- A：甲\n- B：乙\n2. 题二：\n   - A：丙'),
    '<ol><li>题一：<ul><li>A：甲</li><li>B：乙</li></ul></li><li>题二：<ul><li>A：丙</li></ul></li></ol>');
  assert.equal(md('- x\n  - y\n- z'), '<ul><li>x<ul><li>y</li></ul></li><li>z</li></ul>');
  assert.match(md('- 改：\n\n   ```bash\n   node x\n   ```'), /<li><p>改：<\/p><div class="codebox"><pre><code>node x<\/code><\/pre><\/div>/);
  assert.match(md('图：![截图](/tmp/a.png)'), /<img class="pic" src="api\/agent\/image\?id=p&path=%2Ftmp%2Fa\.png"/);
  assert.match(md('对照图在 `/tmp/b.png`'), /<img class="pic" src="api\/agent\/image\?id=p&path=%2Ftmp%2Fb\.png"/, '代码格式里的图片绝对路径也显示成图');
  assert.match(md('看 `runtime/b.png`'), /<code>runtime\/b\.png<\/code>/, '相对路径照旧是代码');
  assert.match(md('看 [报告](file:///Users/x/r.md)'), /<a class="filelink" href="#file" data-file="\/Users\/x\/r\.md" title="\/Users\/x\/r\.md">报告<\/a>/);
  assert.equal(md('[点我](javascript:alert(1))'), '<p>点我</p>');
  assert.equal(md('见https://a.com/x。下一步'), '<p>见<a href="https://a.com/x" target="_blank" rel="noreferrer">https://a.com/x</a>。下一步</p>');
  assert.equal(md('# 标题\n<b>x</b>'), '<h3>标题</h3><p>&lt;b&gt;x&lt;/b&gt;</p>');
  assert.match(md0('> 小王，发你：\n>\n> 1. 链接：https://a.com'), /^<div class="quotebox" data-copy="小王，发你：\n\n1\. 链接：https:\/\/a\.com"><blockquote>/);
});

test('对话里的 Markdown：脚注与 HTML 注释、HTML 块配合不露反斜杠，不破坏行内样式，不误伤代码和未定义脚注', async () => {
  await import('../web/vendor/marked.umd.js');
  const a = src.indexOf('const esc ='), b = src.indexOf('// —— 复制按钮');
  const md0 = new Function('q', 'window', `${src.slice(a, b)}; return md;`)('?id=p', globalThis);
  const md = t => md0(t).replace(/\n/g, '');
  // 行首 HTML 注释 + 正文 + HTML 注释 + 脚注：无注释、无反斜杠
  assert.equal(
    md('<!-- 隐藏注释A -->正文前面<!-- 隐藏注释B -->正文后面[^1]\n\n[^1]: 这是脚注 1 的解释说明。'),
    '<p>正文前面正文后面[1]</p><p>[1] 这是脚注 1 的解释说明。</p>',
  );
  // 行首单行/多行 HTML 注释 + Markdown 语法：不被拖成 HTML Block，加粗与链接正常渲染
  assert.equal(
    md('<!-- 注释 -->**加粗**和[链接](https://a.com)'),
    '<p><strong>加粗</strong>和<a href="https://a.com" target="_blank" rel="noreferrer">链接</a></p>',
  );
  assert.equal(
    md('<!-- 多行\n注释 -->正文**强调**[^1]\n\n[^1]: 说明'),
    '<p>正文<strong>强调</strong>[1]</p><p>[1] 说明</p>',
  );
  // 注释里夹反引号不影响剥离
  assert.equal(
    md('<!-- `code` -->正文[^1]\n\n[^1]: 说明'),
    '<p>正文[1]</p><p>[1] 说明</p>',
  );
  // HTML 块内脚注不露反斜杠、不出现转义实体
  assert.equal(
    md('<div>正文[^1]</div>\n\n[^1]: 说明'),
    '&lt;div&gt;正文[1]&lt;/div&gt;<p>[1] 说明</p>',
  );
  // 普通段落、列表、引用块（含 data-copy）里的脚注正常显示为 [1]，且不触发同名引用链接
  const mixed = md0('段落[^1]\n\n- 列表[^1]\n\n> 引用[^1]\n\n[1]: https://example.com\n\n[^1]: 来源');
  assert.match(mixed, /<p>段落\[1\]<\/p>/);
  assert.match(mixed, /<li>列表\[1\]<\/li>/);
  assert.match(mixed, /data-copy="引用\[1\]"/);
  assert.match(mixed, /<blockquote>\n?<p>引用\[1\]<\/p>/);
  assert.doesNotMatch(mixed, /example\.com/, '脚注不触发同名 Markdown 引用链接');
  assert.doesNotMatch(mixed, /\\\[1\\\]/, '任何上下文都不露反斜杠');
  // 行内代码（含双反引号嵌套单反引号）与围栏代码块里的脚注和注释原样保留
  const code = md0('行内 `[^1]` 与 ``a `[^1]` b`` 与 `<!-- 留着 -->`\n\n```html\n<!-- 留着 -->\n[^1]\n```\n\n[^1]: 来源');
  assert.match(code, /<code>\[\^1\]<\/code>/);
  assert.match(code, /<code>a `\[\^1\]` b<\/code>/);
  assert.match(code, /<code>&lt;!-- 留着 --&gt;<\/code>/);
  assert.match(code, /<pre><code>&lt;!-- 留着 --&gt;\n\[\^1\]<\/code><\/pre>/);
  // 未定义脚注原样保留，注释里的假定义不算已定义
  assert.equal(
    md('未定义[^unknown] 与假定义[^fake]\n\n<!-- [^fake]: 注释里的定义 -->'),
    '<p>未定义[^unknown] 与假定义[^fake]</p>',
  );
});

test('模型下拉标签一律带强度，没有强度的模型只写名字', () => {
  const a = src.indexOf('const { EFFORT'), b = src.indexOf('function drawPick()');
  const body = src.slice(a, b).replace(/^const vendorBox[^\n]*\n/m, '').replace(/^const opt = [^\n]*\n/m, '');
  // 强度名字在对话框和「添加备用模型」共用的 model-picker.js 里
  const win = {};
  new Function('window', readFileSync(new URL('../lib/agent/model-picker.js', import.meta.url), 'utf8'))(win);
  const choicesOf = new Function('window', `${body}; return choicesOf;`)(win);
  const list = [
    { model: 'neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high'] },
    { model: 'carbon', name: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
  ];
  assert.deepEqual(choicesOf(list).map(x => x[2]), ['Gemini 4 Neon · 高', 'Gemini 4 Neon · 中', 'Gemini 4 Carbon · 高']);
  assert.deepEqual(choicesOf([{ model: 'q', name: 'qwen', efforts: [] }]).map(x => x[2]), ['qwen']);
});

test('快捷回复：结尾的参考链接列表不当选项，认出上面的三道题', () => {
  const msg = [
    '请你定下面几件事：',
    '1. 领积分的时间：「每天凌晨 4:30 自动做（需要电脑开着、不锁屏）」（推荐）还是「每天早上打开电脑后提醒我，再由我点一下开始」？',
    '2. 天气提醒：「自动点签到」（推荐）还是「只打开 App、截图给我看」？',
    '3. 圆角框：「照上面 1–6 条全改」（推荐）还是「先改 1–3 条看看效果」？',
    '',
    '参考：',
    '1. [WorkBuddy 签到](https://www.woshipm.com/AI/6468057.html)',
    '2. [天气提醒设置](https://example.com/weather)',
  ].join('\n');
  const g = quickRepliesFor(msg);
  assert.deepEqual(g.map(x => x.title), ['领积分的时间', '天气提醒', '圆角框']);
  assert.deepEqual(g.map(x => x.options.find(o => o.rec)?.send), ['每天凌晨 4:30 自动做（需要电脑开着、不锁屏）', '自动点签到', '照上面 1–6 条全改']);
  assert.ok(g.every(x => x.options.length === 2));
  // 只有链接列表、没在问的：不出芯片
  assert.deepEqual(quickRepliesFor('做完了，你看看？\n参考：\n1. [甲](https://a.com)\n2. [乙](https://b.com)'), []);
});

test('快捷回复：交代做了什么的编号小结（后面还跟着几段话）不出选项', () => {
  const text = [
    '这次一起改了三处，已经提交并合进 main：',
    '1. **Codex 的打开说明**：旅行和剪辑的打开说明里加了一条。',
    '2. **改正我上一次的错**：Codex 那行改对了。',
    '3. **旅行页顶部**：超出部分显示省略号。',
    '平台和旅行的测试全部通过。',
    '还有一个坑：在「前往文件夹」框里按回车，选择会被取消。要先进到上一层，再点 Open。',
  ].join('\n');
  assert.deepEqual(quickRepliesFor(text), []);
  // 列表在末尾但只是交代、没在问的，也不出
  assert.deepEqual(quickRepliesFor('改了三处：\n1. 甲\n2. 乙\n3. 丙'), []);
  // 问话在列表前一行的照样出
  assert.equal(quickRepliesFor('你选哪个？\n1. 全部重写\n2. 只改接口').length, 1);
});

test('快捷回复：「- **A（推荐）**：说明」这种加粗带冒号的方案列表也出选项', () => {
  const text = '怎么办：\n- **A（推荐）**：把发布状态改成正式。以后不再过期。\n- **B**：每 7 天重新授权一次。\n选哪个？';
  const got = quickRepliesFor(text);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].options.map(o => o.send.slice(0, 4)), ['选 A：', '选 B：']);
  assert.deepEqual(quickRepliesFor('Agent：Claude\nAnthropic：好用\n你觉得呢？').length ? 'x' : '', '', '不是编号的「A」开头不算');
});

test('快捷回复：括号里的「或者」是补充说明，不拆成半截选项', () => {
  const text = '提词器那段改好了。\n\n要我把第 1 条（或者连同开头那句）改进提词器吗？';
  assert.deepEqual(show(quickRepliesFor(text)), [['', ['可以，继续', '先等等']]]);
  // 括号外面真在给选项的照样拆，括号整段留在选项里
  assert.deepEqual(show(quickRepliesFor('先改第 1 条（开头那句）还是两处都改？')), [['', ['先改第 1 条（开头那句）', '两处都改']]]);
});

test('快捷回复：编号列表是步骤、问的是「照这个做吗？」：不把步骤当选项，出「可以，继续 / 先等等」', () => {
  const text = '**顺序**\n\n1. D（后台在做）和 A 先做。\n2. 然后 B、C 改平台。\n3. 最后清旧快照里的文件，再做一次恢复演练。\n\n照这个方案执行吗？其中 D 的最后一步会永久删掉文件，恢复不回来。';
  assert.deepEqual(show(quickRepliesFor(text)), [['', ['可以，继续', '先等等']]]);
});

test('快捷回复：列表后问「要哪个？」照旧出「选 N」', () => {
  const text = '两种做法：\n1. 先改接口\n2. 先改界面\n要先做哪个？';
  assert.deepEqual(show(quickRepliesFor(text)), [['', ['选 1：先改接口', '选 2：先改界面']]]);
});

test('快捷回复：列表是动手步骤、后面问「有没有要调的？」：不把步骤当选项', () => {
  const text = '## 动手顺序\n\n1. 改规范：写三档的新定义。\n2. 拆分提交档和推送档。\n3. 加推送钩子。\n4. 待办分成两个列表。\n5. 写导出档的技能。\n\n名单有没有要调的？上面四条细节也请确认一下，没问题我就从第 1 步开始做。';
  assert.deepEqual(quickRepliesFor(text), []);
});

// —— 复核归纳出来的几类写法 ——
const YN = ['可以，继续', '先等等'];
const opts = t => quickRepliesFor(t).map(g => g.options.map(o => `${o.send}${o.rec ? '*' : ''}`));

test('快捷回复：Agent 自言自语、不是在问用户的不出（P1）', () => {
  assert.deepEqual(quickRepliesFor('Next scenario: a user clicks the button twice. Does it create two items or one?'), []);
  assert.deepEqual(quickRepliesFor('Which number do you want for each row?'), []);
  assert.deepEqual(quickRepliesFor('Meanwhile, should I keep the cache?'), []);
  assert.deepEqual(quickRepliesFor('Small check: is the folder empty or not?'), []);
  // 英文 or 只在真问用户时当分隔
  assert.deepEqual(opts('Should I merge it now or wait for the review?'), [['merge it now', 'wait for the review']]);
  assert.deepEqual(quickRepliesFor('Does the page load twice or once?'), []);
});

test('快捷回复：问号在引号或括号里的不出（P2）', () => {
  assert.deepEqual(quickRepliesFor('好，就按这个做：在旁边加一个「怎么用？」按钮，点一下展开。'), []);
  assert.deepEqual(quickRepliesFor('你要问的话我帮你发：「这两段是必须拍吗？」'), []);
  assert.deepEqual(quickRepliesFor('已经按这个改了（要不要再看看？）。'), []);
  assert.deepEqual(quickRepliesFor('页面里加个「先存还是先发？」的提示。'), []);
});

test('快捷回复：列表项是说明、步骤或各自独立的问题，不当备选（P5）', () => {
  assert.deepEqual(quickRepliesFor('我试了三种方法：\n1. 直接发；\n2. 先转码再发；\n3. 压缩后发。\n都被挡住了。要我研究哪个方法？'), []);
  assert.deepEqual(quickRepliesFor('有三件事要你定：\n1. 日期能不能排开。\n2. 填几个平台。\n3. 条款接不接受。\n你看看哪个先定？'), []);
  assert.deepEqual(quickRepliesFor('第 1 条要你点头。第 2 到 4 条我直接做。你想先做哪几条？'), []);
  assert.deepEqual(quickRepliesFor('改动如下：\n1. 甲页改标题\n2. 乙页改颜色\n3. 丙页删按钮\n你想先看哪些？'), []);
  assert.deepEqual(quickRepliesFor('两个做法：\n1. 先改甲\n2. 先改乙\n还是你自己来？'), [], '只靠「还是」不算在问选哪个');
  // 列表项里的「推荐」标出来
  assert.deepEqual(opts('有三个方案：\n1. 全部重写\n2. 只改接口（推荐）\n3. 先不动\n你选哪个？'), [['选 1：全部重写', '选 2：只改接口*', '选 3：先不动']]);
});

test('快捷回复：「X 吗？还是 Y？」「要不要 X，还是 Y？」（P3）', () => {
  assert.deepEqual(opts('两样都做吗？还是只做第 2 条？'), [['两样都做', '只做第 2 条']]);
  assert.deepEqual(opts('要不要先备份，还是直接删？'), [['先备份', '直接删']]);
  assert.deepEqual(opts('这几个文件，是先上传再删，还是直接删掉？'), [['先上传再删', '直接删掉']]);
  assert.deepEqual(opts('是否先发草稿，还是直接发正式版？'), [['先发草稿', '直接发正式版']]);
  // 末行自己有「还是」的，赢过上面的列表
  assert.deepEqual(opts('两种做法：\n1. 先备份再删\n2. 直接删\n要不要先备份，还是直接删？'), [['先备份', '直接删']]);
});

test('快捷回复：顿号并列的选项（P4）', () => {
  assert.deepEqual(opts('是用红、黄、蓝还是绿？'), [['红', '黄', '蓝', '绿']]);
  assert.deepEqual(opts('要 A、B 还是 C？我推荐 C。'), [['A', 'B', 'C*']]);
  assert.deepEqual(opts('接下来要继续开发、本地跑起来看看，还是先清理旧分支？'), [['继续开发', '本地跑起来看看', '先清理旧分支']]);
  assert.deepEqual(opts('都改好了。先发甲、乙两处还是只发丙？'), [['先发甲、乙两处', '只发丙']], '带「两处」的是一项，不拆');
});

test('快捷回复：选项中间夹着缩进的说明行、加粗标签并列、多到 6 个（P7）', () => {
  assert.deepEqual(opts('两种做法：\n- **A（推荐）**：开关一个设置\n  - 好处：不用输密码\n  - 坏处：要重启一次\n- **B**：改系统设置\n你选哪个？'), [['选 A：开关一个设置*', '选 B：改系统设置']]);
  assert.deepEqual(opts('卡住了，两条路：\n- **继续等**：可能要几小时\n- **重新转一份**：用新文件名\n你选哪条？'), [['继续等', '重新转一份']]);
  assert.deepEqual(opts('可以这样处理：\n1. 甲\n2. 乙\n3. 丙\n4. 丁\n5. 戊\n6. 己\n你想怎么处理？回数字 1–6 就行。').map(o => o.length), [6]);
  assert.deepEqual(opts('有两块要改：\n1. 左边一块\n2. 右边一块\n先改哪一块？'), [['选 1：左边一块', '选 2：右边一块']]);
});

test('快捷回复：编号题每题问法不同，各出各的（P6）', () => {
  const g = quickRepliesFor('定三件事：\n1. 授权方写昵称（推荐），还是真名？\n2. 要按这个拆吗？\n3. 先做，还是先不做？');
  assert.deepEqual(g.map(x => x.options.map(o => `${o.send}${o.rec ? '*' : ''}`)), [['授权方写昵称*', '真名'], ['可以', '先不要'], ['先做', '先不做']]);
  assert.deepEqual(g.map(x => x.key), ['1', '2', '3']);
  assert.deepEqual(opts('1. 现在重启吗？\n2. 要把页面并进来吗？'), [['可以', '先不要'], ['可以', '先不要']]);
  // 开放题那组跳过，其余照出
  assert.deepEqual(opts('1. 用甲还是乙？\n2. 现在重启吗？\n3. 文件放哪里？'), [['甲', '乙'], ['可以', '先不要']]);
});

test('快捷回复：编号题下的加粗字母选项（P6）', () => {
  const text = '1. 清单怎么存：\n- **A（推荐）** 存成清单文件\n- **B**. 只写说明\n2. 放哪：\n- **A**. 系统页\n- **B（推荐）**：开发页';
  assert.deepEqual(opts(text), [['A：存成清单文件*', 'B：只写说明'], ['A：系统页', 'B：开发页*']]);
});

test('快捷回复：各种确认请求出确认按钮（P8）', () => {
  assert.deepEqual(opts('Use the existing key to sign and publish the release?'), [YN]);
  assert.deepEqual(opts('Should the old folder also be renamed?'), [YN]);
  assert.deepEqual(opts('没问题我就直接开始跑第四步了？'), [YN]);
  assert.deepEqual(opts('接下来：\n1. 改标题\n2. 补说明：你看过后自己贴，或者我来填\n3. 发出去\n先做 1 和 2 吗？'), [YN]);
  // 选项很长的不整个放弃，截短显示
  const long = '甲'.repeat(70);
  const g = quickRepliesFor(`要${long}还是先不动？`);
  assert.equal(g[0].options.length, 2);
  assert.equal(g[0].options[0].send, long);
  assert.ok(g[0].options[0].label.length <= 30);
});

test('快捷回复：一行两个问题，都是行不行才出（P9）', () => {
  assert.deepEqual(opts('这样改可以吗？另外旧备份要不要删？'), [YN]);
  assert.deepEqual(quickRepliesFor('照这个做吗？另外你想记在哪里？'), []);
  assert.deepEqual(quickRepliesFor('这样可以吗？还有什么要补的？'), []);
});

test('快捷回复：选项是替用户回话，「要我…」去掉、「帮你…」换成「帮我…」', () => {
  const sends = t => quickRepliesFor(t).flatMap(g => (g.options || [g]).map(o => o.send));
  assert.deepEqual(sends('已经装好了。要我现在重启服务，或者帮你排一趟行程吗？'), ['现在重启服务', '帮我排一趟行程']);
  assert.deepEqual(sends('需要我先备份一份，还是直接覆盖？'), ['先备份一份', '直接覆盖']);
});

test('快捷回复：编号列表含开放题+确认题不跌落成单条无标题确认（FP-1）', () => {
  assert.deepEqual(quickRepliesFor('还差两件事：\n1. 署名写谁？等你定了名字我就去改配置。\n2. 桌面端复测：我再跑一遍端到端检查。要现在测吗？测的时候会占用屏幕几分钟。'), []);
});

test('快捷回复：推荐带理由、英文 Recommended、加粗题号、整句加粗、1a/1b、方括号编号与附注后置（FN-1~6）', () => {
  // REC_MARK 带理由 + nestedAsks 剥离
  assert.deepEqual(opts('1. 扫描工具\n- A：工具甲（推荐，速度快）\n- B：工具乙'), [['A：工具甲*', 'B：工具乙']]);
  // FN-1：问句后紧跟字母方案列表
  assert.deepEqual(opts('要不要把这些补上？\n- **A（推荐）**：全部补齐并加端到端测试。\n- **B**：只补单元测试。\n- **C**：先不补。'), [['选 A：全部补齐并加端到端测试*', '选 B：只补单元测试', '选 C：先不补']]);
  assert.deepEqual(opts('你想改成什么？\nA. 保持现状，重新授权（推荐）\nB. 换一个账号\nC. 改存放目录'), [['选 A：保持现状，重新授权*', '选 B：换一个账号', '选 C：改存放目录']]);
  // FN-2：题号被加粗包住
  assert.deepEqual(opts('**1. 选项一指什么？**\n- **A**. 改现有弹窗\n- **B（推荐）**. 复用同一套组件\n**2. 作用域选哪一处？**\n- **A（推荐）**. 仅当前页\n- **B**. 全局生效'), [['A：改现有弹窗', 'B：复用同一套组件*'], ['A：仅当前页*', 'B：全局生效']]);
  // FN-3：子选项整句加粗
  assert.deepEqual(opts('1. **按钮怎么接？**\n   - **A.（推荐）新增本机接口**：直接发送打印。\n   - **B. 调用浏览器打印框**：手动设置参数。'), [['A：新增本机接口：直接发送打印*', 'B：调用浏览器打印框：手动设置参数']]);
  // FN-4：带题号的小写字母 1a/1b
  assert.deepEqual(opts('1. **数据目录叫什么？**\n   - **1a（推荐）**：改成 `data/`。\n   - **1b**：沿用旧名。\n2. **重构什么时候做？**\n   - **2a（推荐）**：先做迁移再重构。\n   - **2b**：先重构再迁移。'), [['1a：改成 `data/`*', '1b：沿用旧名'], ['2a：先做迁移再重构*', '2b：先重构再迁移']]);
  // FN-5：方括号编号 + (Recommended)
  assert.deepEqual(opts('「自动推送」具体指哪种？\n- [1] (Recommended) 测试全过后自动推送\n- [2] 每次导出后直接推送\n- [3] 仅在明确指示时推送\n选哪个？'), [['选 1：测试全过后自动推送*', '选 2：每次导出后直接推送', '选 3：仅在明确指示时推送']]);
  // FN-6：BOLD_ITEM 加粗后带括号说明 + 问「哪一版」+ 末尾短附注行
  assert.deepEqual(opts('- **版 A（清爽）**：浅色背景。\n- **版 B**（深沉）：深色背景。\n你最喜欢哪一版？\n定下这一套风格后，我们再接着做下一组！'), [['版 A（清爽）', '版 B']]);
  assert.deepEqual(opts('要我直接发送吗？或者你自己看一眼再点发送也行。\n\n以后这类附件我都能直接处理了。'), [YN]);
});

test('快捷回复：开放题里夹着「或者 / 还是」不当选项，宁可不出', () => {
  // 「哪一个 / 哪个 / 什么」是在问开放题，切出来的半截不是可点的选项
  assert.deepEqual(quickRepliesFor('你现在用的是哪一个方案或者工具？'), []);
  assert.deepEqual(quickRepliesFor('这个字段填哪个值或者留空？'), []);
  assert.deepEqual(quickRepliesFor('先定哪一版还是全都要？你觉得呢？'), []);
  // 「你选 / 你倾向」是问话的开头，不该留在选项文字里
  assert.deepEqual(opts('你选甲还是乙？'), [['甲', '乙']]);
});

test('快捷回复：开放题后紧接的编号方案照旧出，不被开放题带跑', () => {
  // 末行「你倾向哪个？或者就维持现状？」是开放题，得退回到上面真正在给的两个方案
  assert.deepEqual(opts('我建议维持现状，理由有三点：\n\n- 第一，改动大。\n- 第二，已经上线。\n- 第三，收益不明显。\n\n如果你更想试新方案，我有两个办法：\n\n1. 小范围试点，观察一周。\n2. 全量替换，一步到位。\n\n你倾向哪个？或者就维持现状？'), [['选 1：小范围试点，观察一周', '选 2：全量替换，一步到位']]);
});

test('快捷回复：列了几版让「回个数字 / 看中哪个编号 / 选一个编号」的出「选 N」', () => {
  assert.deepEqual(opts('给你画了 4 版图标：\n\n- **1**：圆点配直线。\n- **2**：方块配曲线。\n- **3**：三角配波浪。\n- **4**：圆形配斜线。\n\n看中哪个编号告诉我，我马上换上！'), [['选 1：圆点配直线', '选 2：方块配曲线', '选 3：三角配波浪', '选 4：圆形配斜线']]);
  assert.deepEqual(opts('三版都画好了：\n\n- **1**：蓝色配白边。\n- **2**：红色配黑边。\n- **3**：绿色配金边。\n\n喜欢哪一版回个数字，我马上换上！'), [['选 1：蓝色配白边', '选 2：红色配黑边', '选 3：绿色配金边']]);
  assert.deepEqual(opts('候选如下：\n\n- **1**：方案甲。\n- **2**：方案乙。\n- **3**：方案丙。\n\n选一个编号我就直接换上。'), [['选 1：方案甲', '选 2：方案乙', '选 3：方案丙']]);
});

test('快捷回复：字母选项底下再挂一串子项、夹着开放题、题后还有附注，照样每题出选项', () => {
  const text = `准备好了，开工前有几个问题。

**要你定的问题**（每题标了推荐项）：

1. **素材不全**：清单里少了两段。
   - A. 你补上，我照着做
   - B.（推荐）按下面这套先做，你哪里不同意直接改：
     - 开头用空镜
     - 中间配示意图
     - 结尾回到人
2. **标题**：
   - A.（推荐）「第一个标题」
   - B.「第二个标题」
3. **人名怎么写**：字幕要用，正式写法是什么？
4. **配乐**：
   - A. 轻快的
   - B.（推荐）安静的

**另外说明两点**：

- 先做一版给你看，认可后再出别的尺寸。
- 只做到本地，不发布。`;
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['素材不全', ['A：你补上，我照着做', 'B：按下面这套先做，你哪里不同意直接改*']],
    ['标题', ['A：「第一个标题」*', 'B：「第二个标题」']],
    ['人名怎么写', []],
    ['配乐', ['A：轻快的', 'B：安静的*']],
  ]);
});

test('快捷回复：编号题后面隔了一大段别的话、前面也没说是要定的问题：不当成在问', () => {
  const text = `做了这些：

1. **接口**：
   - A. 旧的
   - B. 新的
2. **页面**：
   - A. 左边
   - B. 右边

后来又查了一遍日志。
日志里没有报错。
服务也都起来了。
就这些。`;
  assert.deepEqual(quickRepliesFor(text), []);
});

test('快捷回复：有一题只给了一个字母选项：认不准，不出这种分组', () => {
  const text = '两件事要你定：\n1. **备份**：\n   - A. 每天\n2. **清理**：\n   - A.（推荐）每周\n   - B. 每月';
  assert.deepEqual(quickRepliesFor(text), []);
});

test('快捷回复：前面明说要你定的问题、题里直接给「还是」，后面再跟附注也照样出选项', () => {
  const text = `有两个问题要你定：

1. 先做哪个：先做接口（推荐），还是先做页面？
2. 要不要顺手清掉旧数据？

另外说明三点：
- 改完会跑一遍测试。
- 不会动线上。
- 做完告诉你。`;
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['先做哪个', ['先做接口*', '先做页面']],
    ['要不要顺手清掉旧数据', ['可以', '先不要']],
  ]);
});

test('快捷回复：编号题下挂不带字母的「- **做法（推荐）**：说明」「- 做法。」也是选项；问行不行的题出「可以 / 先不要」', () => {
  const text = `## 要你定的三件事

1. **报告用什么格式？**
   - **表格和图都要（推荐）**：一眼能比。
   - 只要文字。
2. **旧的那份要不要补？**
   - **补（推荐）**：只改说明，不动内容。
   - 不补，从下一份开始。
3. **上面那段写法行不行？** 行的话我就照着改。`;
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['报告用什么格式', ['表格和图都要*', '只要文字']],
    ['旧的那份要不要补', ['补*', '不补，从下一份开始']],
    ['上面那段写法行不行', ['可以', '先不要']],
  ]);
});

test('快捷回复：编号说明下挂的「- 要点」不是选项（题不是问句）', () => {
  const text = `做完了：

1. **整理了目录**
   - 删掉了旧文件。
   - 合并了两份说明。
2. **补了测试**
   - 覆盖了空目录。`;
  assert.deepEqual(quickRepliesFor(text), []);
});

test('快捷回复：真实样本回归——防误报（建议问第三方、混合汇报+单题、含哪些/哪里、引导语、file:// 链接与引号）', () => {
  // FP-1：建议用户去问第三方的问题清单，不是 Agent 在问用户
  assert.deepEqual(quickRepliesFor(`**建议回复对方时一起问清**
1. 样品哪天能寄到？离截稿只剩三周。
2. 1 月 12 日是发布日还是交稿日？
3. 质保和退换条款海外订单也适用吗？

要点已记进文档。要我接着写大纲，或者先拟一条给对方的回复，说一声就行。`), []);

  // FP-2：前面是纯陈述汇报、末尾一题给字母选项时，只保留有选项的那题，不把纯陈述变成必填开放题
  assert.deepEqual(show(quickRepliesFor(`1. **账号编号已存好**：以后不用再翻手机找。
2. **为什么把录屏传到了相册**：
   - 旧脚本把目录里所有视频都传上去了。
   - 刚传进去的那批需要手动删一下。
3. **立刻把规范和脚本改过来**，请你确认一下分界规则：
   - **A（推荐）**：所有录屏和素材一律传到网盘。
   - **B**：手机原片仍传相册，其余传网盘。

你定 A 还是 B？`)), [
    ['立刻把规范和脚本改过来', ['A：所有录屏和素材一律传到网盘*', 'B：手机原片仍传相册，其余传网盘']],
  ]);

  // FP-3：含「哪些」的开放题不硬拆成半截选项
  assert.deepEqual(show(quickRepliesFor(`需要你拍板的 3 件事：
1. **文稿结构与字词**：哪些地方太书面、想改回更顺口的表达，或者结尾那段要不要留？
2. **用词尺度**：保留原词还是改成中性说法？
3. **配图**：定稿后要不要顺手重画两张对比图？`)), [
    ['用词尺度', ['保留原词', '改成中性说法']],
    ['配图', ['可以', '先不要']],
  ]);

  // FP-4a：剥除常见中文引导语
  assert.deepEqual(opts('你更倾向 **方案 A** 还是 **方案 B**？'), [['方案 A', '方案 B']]);

  // FP-4b：file:// 链接剥除，且不剥掉半边引号
  assert.deepEqual(show(quickRepliesFor(`1. **[config.mjs](file:///tmp/config.mjs) 里的「模块名」开关**
   - **A（推荐）**：按系统开启
   - **B**：全局开启`)), [
    ['config.mjs 里的「模块名」开关', ['A：按系统开启*', 'B：全局开启']],
  ]);
});

test('快捷回复：真实样本回归——防漏报（整行加粗 A（推荐）、二选一无问号、编号还是、步骤末项问号、最后确认、长附注回退）', () => {
  // FN-1：整行加粗 - **A（推荐）：说明**
  assert.deepEqual(show(quickRepliesFor(`给你两个做法选一下：
1. **视觉与文字怎么结合**
   - **A（推荐）：主视觉由模型生成，左侧用代码叠字** — 字迹锐利。
   - **B：全图一步生成海报** — 整体感更强。
2. **整体画风偏好**
   - **A（推荐）：暖色插画风** — 风格统一。
   - **B：极简科技风** — 更偏开发者审美。`)), [
    ['视觉与文字怎么结合', ['A：主视觉由模型生成，左侧用代码叠字 — 字迹锐利*', 'B：全图一步生成海报 — 整体感更强']],
    ['整体画风偏好', ['A：暖色插画风 — 风格统一*', 'B：极简科技风 — 更偏开发者审美']],
  ]);

  // FN-2：无问号的「需要你选：」「你二选一」「我推荐」
  assert.deepEqual(show(quickRepliesFor(`**还差封面**，需要你选：
1. **换成统一品牌封面**（推荐）：与新版风格一致。
2. 保留原图，只替换文字。`)), [
    ['', ['选 1：换成统一品牌封面*', '选 2：保留原图，只替换文字']],
  ]);
  assert.deepEqual(show(quickRepliesFor(`**你二选一**
1. **走方案一（我推荐）**：直接重建索引。
2. **走方案二**：只修补单条记录。
确认走第 1 条的话回「走方案一」。`)), [
    ['', ['选 1：走方案一*', '选 2：走方案二']],
  ]);

  // FN-3：互斥二选一拆成「1. X？ 2. 还是 Y？」
  assert.deepEqual(show(quickRepliesFor(`**你看要不要：**
1. **（推荐）免费换到前排座位**并直接完成值机？
2. 还是直接保持原座位完成值机？`)), [
    ['', ['免费换到前排座位并直接完成值机*', '直接保持原座位完成值机']],
  ]);

  // FN-4：要不要我现在直接：1. 步骤一；2. 步骤二；3. 步骤三？
  assert.deepEqual(opts(`要不要我现在直接：
1. 用新版底图重新合成展示图并合回主分支；
2. 重新生成并替换仓库封面图；
3. 顺手跑一轮导出自测，把仓库准备好发新版？`), [['可以，继续', '先等等']]);

  // FN-5：中英文「最后确认：…？」
  assert.deepEqual(opts('**最后确认**：推送到远端并打 `v1.0.0` 标签（同时发布安装包）？'), [['可以，继续', '先等等']]);
  assert.deepEqual(opts('Final confirmation: push the four repos to GitHub and tag them v1.0.0?'), [['可以，继续', '先等等']]);

  // FN-6：末行附注含 file:// 链接或 40~60 字时回退看倒数第二行确认问句
  assert.deepEqual(opts(`**现在方便交出屏幕和键鼠吗？** 方便的话回我一声，开始后先别动鼠标键盘。
改期需要的素材文件 [demo.mp4](file:///tmp/demo.mp4) 已从云端取回并核验一致。等你确认方便接管屏幕后我马上开工。`), [['可以，继续', '先等等']]);
});

test('快捷回复：加粗的（**推荐**）照样认；按钮上不露星号和反引号，发出去的不带星号', () => {
  const got = quickRepliesFor('1. 封面用哪张：\n   - A：换成 **蓝底** 的 `cover-2.png`（**推荐**）\n   - B：保持原样');
  assert.deepEqual(got[0].options, [{ label: 'A：换成 蓝底 的 cover-2.png', send: 'A：换成 蓝底 的 `cover-2.png`', rec: true }, { label: 'B：保持原样', send: 'B：保持原样', rec: false }]);
});

test('快捷回复：前一行在问、列表里标了一个推荐的，就是让人挑；后面再跟一句别的问话也认', () => {
  assert.deepEqual(show(quickRepliesFor('要不要把链接改成能点的（点了预览，或用别的应用打开）？\n\n1. 改成弹窗预览（推荐）\n2. 用别的应用打开\n3. 以后再说')), [['', ['选 1：改成弹窗预览*', '选 2：用别的应用打开', '选 3：以后再说']]]);
  assert.deepEqual(show(quickRepliesFor('发哪一版？\n1. **和别处一致，用旧版（推荐）**：不用重传。\n2. 用新版：要重传。\n\n另外，刚才那几处改动是你自己调的吗？')), [['', ['选 1：和别处一致，用旧版*', '选 2：用新版']]]);
});

test('快捷回复：问用户做过什么的，不出「可以」；问对不对的回「对 / 不对」；不带 Agent 的口气', () => {
  assert.deepEqual(quickRepliesFor('字幕已经改好了。那几处改动是你自己调的吗？'), []);
  assert.deepEqual(show(quickRepliesFor('还等你回两件事：\n1. **音量**：现在偏小，要不要再加大一档？\n2. **最后一句**：我写的是「你可以试试」，对不对？')), [['音量', ['可以', '先不要']], ['最后一句', ['对', '不对']]]);
  assert.deepEqual(show(quickRepliesFor('需要帮你找附近的公园，或者按年龄细化行程吗？')), [['', ['帮我找附近的公园', '按年龄细化行程']]]);
  assert.deepEqual(show(quickRepliesFor('你要我帮你发这句，还是有别的话想补充？')), [['', ['帮我发这句', '有别的话想补充']]]);
});

test('快捷回复：「选项 A（推荐）：…」「1. **方案 A（推荐）｜名称**」也算选项；末句说「要哪个方案」也认', () => {
  assert.deepEqual(show(quickRepliesFor('还有两件事要你定：\n1. **住哪**：\n   - 选项 A（推荐）：住海边\n   - 选项 B：住市区\n2. **几点出发**：\n   - 选项 A：早上\n   - 选项 B：下午')), [['住哪', ['A：住海边*', 'B：住市区']], ['几点出发', ['A：早上', 'B：下午']]]);
  const got = show(quickRepliesFor('第三天给你三个方案：\n1. **方案 A（推荐）｜慢慢逛**\n   上午看展。\n2. **方案 B｜去爬山**\n   要早起。\n\n你挑好以后，要哪个方案直接告诉我'));
  assert.equal(got[0][1].length, 2); assert.match(got[0][1][0], /A.*慢慢逛\*$/);
});

test('快捷回复：问事实、问情况的不出「可以」；单独一句「对不对」回「对 / 不对」；「你选的那条」不是让人选', () => {
  for (const s of ['你重启过了吗？', '你那边能看到弹窗了吗？', '你用的是安卓手机吗？', '还有问题吗？']) assert.deepEqual(opts(s), [], s);
  for (const s of ['这样理解对吗？', '我写的是「周末去」，对不对？']) assert.deepEqual(opts(s), [['对', '不对']], s);
  assert.deepEqual(opts('你选的那条已经改好：\n1. 标题\n2. 封面'), []);
  for (const s of ['你同意这样改吗？', '你看这样可以吗？', '要我现在推送吗？', '你想现在发吗？']) assert.deepEqual(opts(s), [YN], s);
});

test('快捷回复：多条无序列表待定项不退回单抽倒数第二条（FP-1）；批处理确认清单不误当互斥单选（FP-2）', () => {
  const multiBullets = [
    '## 要你定的',
    '- **第 1 条**：这几个旧组件你现在还用哪个？还在用的我就留。',
    '- **第 2 条**：默认保持「自动执行」，还是改成「先问再做」？',
    '- **其余**：建议 1–10 都做，11、12 看你；你说做哪些我就开工。',
  ].join('\n');
  assert.deepEqual(quickRepliesFor(multiBullets), []);

  const batchList = [
    '另外确认下，前面整理出的几项现在要不要直接执行？',
    '- **A.** 开启仓库漏洞报告开关并回复工单 1',
    '- **B.** 按上面的内容回复工单 2',
    '- **C.** 重跑失败的构建并批准待审合并请求',
    '- **D.** 把几个外部补丁搬回主仓验收合并',
  ].join('\n');
  assert.deepEqual(quickRepliesFor(batchList), []);
});

test('快捷回复：无冒号/句点的空格或引号/加粗字母子项（FN-1）与无问号「你定一下」编号二选一（FN-3）', () => {
  const spaceNested = [
    '请你定一下改法：',
    '1. **冲突时怎么处理**',
    '   - A（推荐）**重放合并**：先把用户操作重放到最新文件再保存。',
    '   - B **直接覆盖**：以界面当前状态覆盖。',
    '2. **封面标题用哪个？**',
    '   - A（推荐）「方案一标题」',
    '   - B「方案二标题」',
    '   - C 你来定',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(spaceNested)), [
    ['冲突时怎么处理', ['A：重放合并：先把用户操作重放到最新文件再保存*', 'B：直接覆盖：以界面当前状态覆盖']],
    ['封面标题用哪个', ['A：「方案一标题」*', 'B：「方案二标题」', 'C：你来定']],
  ]);

  const spaceFlat = [
    '你选哪个？',
    '- A（推荐）先放图 1 再切图 3。',
    '- B 只放图 1。',
    '- C 只放图 3。',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(spaceFlat)), [
    ['', ['选 A：先放图 1 再切图 3*', '选 B：只放图 1', '选 C：只放图 3']],
  ]);

  const pickNoQ = [
    '**你定一下，我就发出去：**',
    '1. 按提前的排期发：大纲周一、初稿周四（推荐）',
    '2. 按原来的排期发：大纲周三、初稿周五',
    '发之前我会先把正文改好给你看。',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(pickNoQ)), [
    ['', ['选 1：按提前的排期发*', '选 2：按原来的排期发']],
  ]);

  // 英文普通句子不误判为无冒号字母选项
  assert.deepEqual(quickRepliesFor('1. Changes summary\n   - A user clicks the button.\n   - B flag stays off.'), []);
  assert.deepEqual(quickRepliesFor('Which one?\n- A user clicks the button.\n- B flag stays off.'), []);
});

test('快捷回复：问话里的「全部」说的是选项内容，不当成整张列表一起做', () => {
  assert.deepEqual(opts('是否全部重写？\n- A. 全部重写\n- B. 只改接口'), [['选 A：全部重写', '选 B：只改接口']]);
  assert.deepEqual(opts('全部迁过去要不要保留旧目录？\nA. 保留旧目录\nB. 删掉旧目录'), [['选 A：保留旧目录', '选 B：删掉旧目录']]);
  assert.deepEqual(opts('上面这些要不要全部执行？\n- **A.** 更新文档\n- **B.** 重跑构建'), []);
});

test('快捷回复：名字里带字母的选项（B 站、A 股）不当成编号；从 A 起连着的才是', () => {
  assert.deepEqual(show(quickRepliesFor('1. 先发哪个平台？\n   - B 站\n   - 抖音\n   - 小红书')), [['先发哪个平台', ['B 站', '抖音', '小红书']]]);
  assert.deepEqual(show(quickRepliesFor('1. 看哪个市场？\n   - A 股\n   - B 股')), [['看哪个市场', ['A 股', 'B 股']]]);
  assert.deepEqual(quickRepliesFor('先发哪个？\n- B 站\n- 抖音'), []);
  assert.deepEqual(show(quickRepliesFor('1. 放哪张？\n   - A 只放图一\n     放在开头\n   - B 只放图二')), [['放哪张', ['A：只放图一', 'B：只放图二']]]);
});

test('快捷回复：确认问句后面只跟一条列表项，确认按钮照出；两条以上连着的列表不抽一条当确认题', () => {
  assert.deepEqual(opts('改好了，要不要现在推送？\n- 推之前我会再跑一遍测试'), [YN]);
  assert.deepEqual(opts('我改好了。\n- 要不要现在推送？\n- 不急的话明天再说'), []);
});

test('快捷回复：引号内问号不算题干问句，无字母子项里的数字比例（3:4 / 16:9）不被劈开（FP-1）', () => {
  // 题干里的问号在引号中，下面要点不是选项
  const quotedQ = [
    '改完两处：',
    '1. 按钮文案改成「怎么用？」',
    '   - 悬停时展开帮助卡片。',
    '   - 点击外部自动收起。',
  ].join('\n');
  assert.deepEqual(quickRepliesFor(quotedQ), []);

  // 真正的问句题干下，数字比例 3:4 / 16:9 完整保留，不劈成「3」「16」
  const ratioQ = [
    '1. 封面比例选哪个？',
    '   - 3:4 竖版封面。',
    '   - 16:9 横版：适合宽屏展示',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(ratioQ)), [
    ['封面比例选哪个', ['3:4 竖版封面', '16:9 横版']],
  ]);
});

test('快捷回复：开放题含「哪几 / 其中几」不拆成选项芯片（FP-2）', () => {
  assert.deepEqual(quickRepliesFor('全部加上，还是去掉哪几号？'), []);
  assert.deepEqual(quickRepliesFor('全部保留，还是只留其中几个？'), []);
});

test('快捷回复：嵌套多题中的批量确认项降级为「可以 / 先不要」，带推荐的照常单选（FP-3）', () => {
  const mixed = [
    '1. **以下几项要不要一起执行？**',
    '   - A. 清理过期缓存',
    '   - B. 重建本地索引',
    '2. **监听端口用哪个？**',
    '   - A（推荐）. 8080',
    '   - B. 9090',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(mixed)), [
    ['以下几项要不要一起执行', ['可以', '先不要']],
    ['监听端口用哪个', ['A：8080*', 'B：9090']],
  ]);

  // 子项有推荐标记时，仍按单选处理
  const withRec = [
    '1. **上面这些要不要全部执行？**',
    '   - A（推荐）. 全部执行并归档',
    '   - B. 仅清理缓存',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(withRec)), [
    ['上面这些要不要全部执行', ['A：全部执行并归档*', 'B：仅清理缓存']],
  ]);
});

test('快捷回复：仅末条编号项下挂同缩进字母子项时退回扁平提取（Q-1）', () => {
  const flatAfterList = [
    '已完成两项准备：',
    '1. 整理好配置文件',
    '2. 补齐了回归用例',
    '下一步选哪个？',
    '- A（推荐）：立即发布',
    '- B：先观察一天',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(flatAfterList)), [
    ['', ['选 A：立即发布*', '选 B：先观察一天']],
  ]);

  // 前面两条纯陈述编号项紧跟同缩进字母选项（中间无问句，末行提问）：退回扁平选项而非挂到第 2 项下
  const sameInd = [
    '1. 配置文件已就绪',
    '2. 回归用例已补齐',
    '- A：立即发布',
    '- B：先观察一天',
    '你选哪个？',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(sameInd)), [
    ['', ['选 A：立即发布', '选 B：先观察一天']],
  ]);
});

test('快捷回复：首段加粗仅为单字母/单数字序号时跳过、取后续正文（Q-2）', () => {
  const text = [
    '有两个方案：',
    '1. **A.** 保留旧结构',
    '2. **B.** 切换新结构',
    '你选哪个？',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['', ['选 1：保留旧结构', '选 2：切换新结构']],
  ]);
});

test('快捷回复：人称反转支持副词前缀与短句内「帮/给/替你」（Q-3）', () => {
  const sends = t => quickRepliesFor(t).flatMap(g => g.options.map(o => o.send));
  assert.deepEqual(sends('要我先帮你备份，还是直接给你覆盖？'), ['先帮我备份', '直接给我覆盖']);
  assert.deepEqual(sends('改完顺便替你跑一遍测试，或者你自己跑？'), ['改完顺便替我跑一遍测试', '我自己跑']);
});

test('快捷回复：标题前缀编号题（### 1.）与末尾纯分隔线不计入附注行数（FN-1）', () => {
  const text = [
    '### 1. 配色用哪套？',
    '- A（推荐）：浅色方案',
    '- B：深色方案',
    '### 2. 字体用哪套？',
    '- A（推荐）：无衬线',
    '- B：等宽字体',
    '---',
    '选好后我立刻应用。',
    '改完会自动刷新预览。',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['配色用哪套', ['A：浅色方案*', 'B：深色方案']],
    ['字体用哪套', ['A：无衬线*', 'B：等宽字体']],
  ]);
});

test('快捷回复：分号后紧跟「还是 / 或者」保留前半选项（FN-2）', () => {
  assert.deepEqual(opts('先发这一版；还是做完再发？'), [['先发这一版', '做完再发']]);
  assert.deepEqual(opts('背景说明：保留旧接口; 或者直接切新接口？'), [['保留旧接口', '直接切新接口']]);
});

test('快捷回复：「能不能」出确认、「哪种 / 哪一步 / 选一项」触发方案选择（FN-3）', () => {
  assert.deepEqual(opts('现在能不能直接合并到主分支？'), [YN]);
  assert.deepEqual(show(quickRepliesFor('1. 改接口\n2. 改界面\n先做哪一步')), [['', ['选 1：改接口', '选 2：改界面']]]);
  assert.deepEqual(show(quickRepliesFor('1. 方案甲\n2. 方案乙\n选一项告诉我')), [['', ['选 1：方案甲', '选 2：方案乙']]]);
  assert.deepEqual(show(quickRepliesFor('1. 紧凑布局\n2. 宽松布局\n你看哪种合适')), [['', ['选 1：紧凑布局', '选 2：宽松布局']]]);
});

test('快捷回复：末尾旁白行（*(另：/（另/注：）及 100 字以内附注允许回退看上一行确认问句（FN-5）', () => {
  assert.deepEqual(opts(
    '现在要不要把改动推送到远端？\n*(另：本次改动只涉及前端样式与单元测试，不影响任何后台常驻服务，也不需要重启现有守护进程，推送前会自动跑完一轮全部回归用例确保零失败，耗时约三十秒，你也可以先在本地预览页再看一眼。)*',
  ), [YN]);
  assert.deepEqual(opts(
    '要不要顺手把旧备份清理掉？\n注：清理只会移除三十天前的临时归档，不会影响最近七天的增量快照和当前工作目录中的任何文件。',
  ), [YN]);
  assert.deepEqual(opts(
    '现在开始导出吗？\n导出过程大约需要两分钟，期间会在临时目录生成校验包并自动比对清单，全部通过后再提示你进行下一步操作，中间无需人工干预。',
  ), [YN]);
});

test('快捷回复：「要我…吗：说明？」冒号后是要做的事，照样出确认', () => {
  assert.deepEqual(opts('要我现在分两步做吗：先整理旧记录，再把说明补上？'), [YN]);
  assert.deepEqual(quickRepliesFor('他问的是能不能改吗：原话在上面。'), []);
});

test('快捷回复：两个引号词之间的「还是」，按钮只带这两个词', () => {
  assert.deepEqual(opts('标题里你想用「收」还是「藏」？'), [['收', '藏']]);
  assert.deepEqual(opts('用「甲」、「乙」还是「丙」？')[0].length, 3);
});

test('快捷回复：只定一件事或几件里挑一件，列表是备选', () => {
  const one = ['要你定一件事，补丁什么时候发：', '1. **跟下次一起发（推荐）**：省一次升级。', '2. **现在就发**：要再走一遍检查。'].join('\n');
  assert.deepEqual(show(quickRepliesFor(one)), [['', ['选 1：跟下次一起发*', '选 2：现在就发']]]);
  const either = ['我可以做两件事中的一件：', '1. **先整理清单**', '2. **先看现状**', '你想先做哪一步？'].join('\n');
  assert.deepEqual(show(quickRepliesFor(either)), [['', ['选 1：先整理清单', '选 2：先看现状']]]);
  const many = ['还有两件事要你定：', '1. **备份位置**：默认本机。', '2. **运行时间（推荐晚上）**：可改。'].join('\n');
  assert.deepEqual(quickRepliesFor(many), []);
});

test('快捷回复：明说回哪个词的，出这个词', () => {
  const sends = t => quickRepliesFor(t).flatMap(g => g.options.map(o => o.send));
  assert.deepEqual(sends('现在发布吗？\n1. 打标签。\n2. 复查。\n回「Y」我就开始。'), ['Y', '先等等']);
  assert.deepEqual(sends('清单没问题的话，回我一句「发」，我就发出去。'), ['发', '先等等']);
  assert.deepEqual(sends('等对方回「好」我就下单。'), []);
  assert.deepEqual(sends('> 回「好」我就安排。\n这是草稿，已存好。'), []);
});

test('快捷回复：选项里的电话、邮件链接，按钮和发出的话只留字', () => {
  const text = '订哪家？\n\n1. 住哪家？\n   - A（推荐）：甲旅馆，[010-1234-5678](tel:+861012345678)\n   - B：乙旅馆，[订房邮箱](mailto:a@example.com)';
  const got = quickRepliesFor(text).flatMap(g => g.options);
  assert.equal(got.length, 2);
  for (const o of got) assert.ok(!/\]\(|tel:|mailto:/.test(o.label + o.send), `${o.label} / ${o.send}`);
});

test('快捷回复：问完跟一张打算怎么做的清单收尾，出确认；清单是备选的不算', () => {
  const plan = ['要我现在把这三处一起整理了吗？思路是：', '- 旧记录先归档；', '- 说明改成一页；', '- 最后跑一遍检查。'].join('\n');
  assert.deepEqual(opts(plan), [YN]);
  assert.deepEqual(opts('要不要我把下面两件事一起交给另一段对话处理：\n1. 补上缺的测试；\n2. 定时脚本出错时留一条记录。'), [YN]);
  assert.deepEqual(quickRepliesFor('要不要继续往下推进：\n1. 先整理相册\n2. 再发下一批'), []);
  assert.deepEqual(quickRepliesFor('要不要我把两件事里的一件一起做掉：\n1. 整理相册\n2. 补说明'), []);
  assert.ok(!opts('要我现在改吗？做法是：\n- A（推荐）：只改接口\n- B：全部重写').flat().some(o => o.startsWith('可以')));
  assert.deepEqual(quickRepliesFor('要我怎么处理才好？思路是：\n- 旧记录归档\n- 说明改成一页'), []);
});

test('快捷回复：编号小节下面列的单字母文件名不当选项', () => {
  const text = '下面是你选的效果。\n\n1. 文件\n   - a.txt\n   - b.txt\n2. 命令\n   - `seq 1 400`\n3. 显示效果\n   - 表格\n   - 代码块';
  assert.deepEqual(quickRepliesFor(text), []);
});

test('快捷回复：泛化开放量词与「有没有…或者…」不误拆（FP-1）', () => {
  assert.deepEqual(quickRepliesFor('你想定哪天或者哪周出发？'), []);
  assert.deepEqual(quickRepliesFor('要改哪段文字还是哪张配图？'), []);
  assert.deepEqual(quickRepliesFor('你那边有没有现成模板，或者需要我重新起一版？'), []);
  assert.deepEqual(quickRepliesFor('这批素材有没有要删掉的或者先全留着？'), []);
});

test('快捷回复：超长加粗选项里的 HH:MM 冒号不被截断（BUG-1）', () => {
  const text = [
    '定时任务排在什么时候？',
    '1. **每天上午 09:30 自动同步最新清单并顺手清理超过三十天的过期临时归档文件（推荐）**',
    '2. **每天晚上 21:00 手动触发同步并在完成后发送一份简短的汇总提醒消息**',
    '你选哪个？',
  ].join('\n');
  const got = quickRepliesFor(text);
  assert.equal(got.length, 1);
  assert.match(got[0].options[0].send, /09:30/);
  assert.match(got[0].options[1].send, /21:00/);
  assert.equal(got[0].options[0].rec, true);
});

test('快捷回复：编号「还是」列表截断问号后引导语并过滤开放兜底项（BUG-2）', () => {
  const text = [
    '接下来你想怎么安排？',
    '1. 先整理会议纪要（推荐）？我可以马上导出草稿。',
    '2. 还是先核对下周日程？',
    '3. 还是别的安排？你直接说就行。',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['', ['先整理会议纪要*', '先核对下周日程']],
  ]);
});

test('快捷回复：方案列表后末行纯序号回指「你选 1 还是 2？」输出完整标题与推荐标（BUG-3）', () => {
  const text = [
    '有两个处理方案：',
    '1. **保留旧版配置（推荐）**：零迁移成本。',
    '2. **切换到新版格式**：结构更清晰。',
    '你选 1 还是 2？',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['', ['选 1：保留旧版配置*', '选 2：切换到新版格式']],
  ]);

  const text2 = [
    '两种排期：',
    '- **A（推荐）**：本周五上线。',
    '- **B**：下周一上线。',
    '走方案 A 还是方案 B？',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text2)), [
    ['', ['选 A：本周五上线*', '选 B：下周一上线']],
  ]);
});

test('快捷回复：前导「接下来需要我：/ 要不要我：」下多项问号结尾判为确认题（FN-1）', () => {
  const text = [
    '接下来需要我：',
    '1. 把这份清单整理成表格？',
    '2. 顺手补上缺失的单元测试？',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['把这份清单整理成表格', ['可以', '先不要']],
    ['顺手补上缺失的单元测试', ['可以', '先不要']],
  ]);

  const text2 = [
    '**要不要我：**',
    '1. 先在本地跑一遍校验？',
    '2. 保持原格式还是改成新模板？',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(text2)), [
    ['先在本地跑一遍校验', ['可以', '先不要']],
    ['保持原格式还是改成新模板', ['保持原格式', '改成新模板']],
  ]);
});

test('快捷回复：题干与字母选项间夹说明行、拍板题后跟步骤编号列表仍命中（FN-2）', () => {
  const withNotes = [
    '请拍板下面两件事：',
    '1. **缓存策略选哪种？**',
    '目前两套策略都能兼容历史数据，切换后无需重建索引。',
    '- A（推荐）：按小时自动清理',
    '- B：手工触发清理',
    '2. **日志保留几天？**',
    '默认占用空间不大。',
    '后续随时可以在设置里调整。',
    '- A（推荐）：保留 7 天',
    '- B：保留 30 天',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(withNotes)), [
    ['缓存策略选哪种', ['A：按小时自动清理*', 'B：手工触发清理']],
    ['日志保留几天', ['A：保留 7 天*', 'B：保留 30 天']],
  ]);

  const followedBySteps = [
    '需要你拍板：',
    '1. **接口怎么改？**',
    '   - A（推荐）：新增 v2 接口',
    '   - B：直接改 v1 接口',
    '2. **文档放哪里？**',
    '   - A（推荐）：放在根目录',
    '   - B：放在 docs 目录',
    '',
    '确认后我会按下面步骤推进：',
    '1. 开工作树修改代码',
    '2. 跑通全部自动测试',
    '3. 合并回主分支',
  ].join('\n');
  assert.deepEqual(show(quickRepliesFor(followedBySteps)), [
    ['接口怎么改', ['A：新增 v2 接口*', 'B：直接改 v1 接口']],
    ['文档放哪里', ['A：放在根目录*', 'B：放在 docs 目录']],
  ]);
});

test('快捷回复：双口令「说一声「收」或「收摊」，我就…」取第一个口令（FN-3）', () => {
  const sends = t => quickRepliesFor(t).flatMap(g => g.options.map(o => o.send));
  assert.deepEqual(sends('今天先整理到这里，准备结束时说一声「收」或「收摊」，我就帮你归档。'), ['收', '先等等']);
  assert.deepEqual(sends('确认无误的话回我一句「发」/「发布」，我就推送出去。'), ['发', '先等等']);
});

test('快捷回复：提问行/收尾行括号尾注式推荐标记（中英文正反例）', () => {
  // 中文括号尾注推荐数字选项
  assert.deepEqual(
    opts('有三个方案：\n1. 直接出发\n2. 改天再去\n3. 先看天气\n你选哪个？（推荐 1，冬天出门最省事）'),
    [['选 1：直接出发*', '选 2：改天再去', '选 3：先看天气']],
  );
  // 英文括号尾注推荐数字/字母选项
  assert.deepEqual(
    opts('Options:\n1. Rewrite all\n2. Patch only\nWhich one? (Recommend 2)'),
    [['选 1：Rewrite all', '选 2：Patch only*']],
  );
  assert.deepEqual(
    opts('Options:\n- A: Keep default\n- B: Use custom\nWhich one? (Recommended: Option B)'),
    [['选 A：Keep default', '选 B：Use custom*']],
  );
  // 中文推荐字母选项
  assert.deepEqual(
    opts('两种做法：\n- A：改配置\n- B：写脚本\n你选哪个？（推荐 A）'),
    [['选 A：改配置*', '选 B：写脚本']],
  );
  // 反例：推荐编号越界或多位数字不误标
  assert.deepEqual(
    opts('两种做法：\n1. 方案甲\n2. 方案乙\n你选哪个？（推荐 9）'),
    [['选 1：方案甲', '选 2：方案乙']],
  );
  assert.deepEqual(
    opts('两种做法：\n1. 方案甲\n2. 方案乙\n你选哪个？（推荐 10）'),
    [['选 1：方案甲', '选 2：方案乙']],
  );
  // 反例：无选项普通文本含推荐编号不误出快捷回复
  assert.deepEqual(quickRepliesFor('今天整理了资料（推荐 1 条路线）。'), []);
});

test('快捷回复：题目分了几节、每节前有小标题和说明，题号接着排的几节一起给；题号不接着的、前面只是交代事情的不带上', () => {
  const part = (head, qs) => `**${head}**\n\n先说说现在的样子。\n\n- **已经能用**：甲、乙。\n- **还没做**：丙。\n\n${qs.map(([n, q]) => `${n}. ${q}？\n   - A. 先不做（推荐）：省事。\n   - B. 做：要多花时间。`).join('\n\n')}`;
  const pick = text => quickRepliesFor(text).map(g => [g.key, g.title, g.options.map(o => `${o.send}${o.rec ? '*' : ''}`)]);
  const tail = '\n\n都按推荐就回「1A 2A 3A」。这次只整理了文档。';
  const got = pick(`${part('一、第一块', [[1, '要不要加甲'], [2, '要不要加乙']])}\n\n${part('二、第二块', [[3, '丙做到哪一步']])}${tail}`);
  assert.deepEqual(got.map(g => g[0]), ['1', '2', '3']);
  assert.deepEqual(got.map(g => g[2].length), [2, 2, 2]); assert.ok(got.every(g => g[2][0].endsWith('*')));
  assert.deepEqual(pick(`${part('旧的', [[1, '上次那题']])}\n\n${part('新的', [[1, '这次这题']])}`).map(g => g[1]), ['这次这题']);
  assert.deepEqual(pick(`改了两处：\n\n1. 修了甲。\n2. 修了乙。\n\n还测过了。\n\n${part('要定的', [[3, '丙做不做']])}`).map(g => g[0]), ['3']);
});

test('快捷回复：「A.（推荐）…」编号和推荐之间没空格也认，后面再跟一句话也出', () => {
  const list = '**旧的那份怎么处理？**\n\n- A.（推荐）留着。能正常用，放进下一版就行\n- B. 撤掉，等做好一起发\n', want = [['', ['选 A：留着。能正常用，放进下一版就行*', '选 B：撤掉，等做好一起发']]];
  for (const text of [list, `${list}\n不管选哪个，我都记下了：做好之前不再动它。`, list.replaceAll('- ', '').replace('A.', '1.').replace('B.', '2.')]) assert.deepEqual(show(quickRepliesFor(text)).map(([t, o]) => [t, o.map(x => x.replace('选 1', '选 A').replace('选 2', '选 B'))]), want, text);
});

test('快捷回复：推荐写在破折号后面、加粗的，选项名照样完整', () => {
  for (const [mark, tail] of [['— **recommended**', 'Which dinner would you like?'], ['- 推荐', '晚饭吃哪个？'], ['**推荐**', '晚饭吃哪个？'], ['—— 推荐', '晚饭吃哪个？']]) {
    assert.deepEqual(show(quickRepliesFor(`${tail}\n\n1. 番茄鸡肉饭 ${mark}\n2. 番茄蛋炒饭\n3. 鸡汤`)), [['', ['选 1：番茄鸡肉饭*', '选 2：番茄蛋炒饭', '选 3：鸡汤']]], mark);
  }
  assert.deepEqual(show(quickRepliesFor('晚饭吃哪个？\n\n1. 方案甲 — 不推荐\n2. 方案乙')).map(([, o]) => o.map(x => [x.startsWith('选'), x.endsWith('*')])), [[[true, false], [true, false]]], '照样出两个选项，不推荐的不算推荐');
});

test('快捷回复：模拟测试抽样回归（无主语感知问句、状态汇报末行不回退第三方问句、无问号方案二选一、确认后我就计划、长括号顿号拆项）', () => {
  // FP-1：非行动类的感知/记忆问句不出「可以，继续」
  assert.deepEqual(quickRepliesFor('已经把附近几家店的照片找出来了。\n\n看着眼熟吗？不对的话我再换关键词查。'), []);
  assert.deepEqual(quickRepliesFor('上面是去年的几张旧照片。\n\n还有印象吗？'), []);
  // FP-2：末行状态更新不盲目回退到倒数第二行代拟问第三方的话
  assert.deepEqual(quickRepliesFor('**明天下午能不能加一节私教并现场租装备？** 官网没写单次租赁，两样都确认了再去。\n\n那堂课的**取消邮件已发出**，还在等对方确认。'), []);
  // FN-1：「决定用方案 A 还是方案 B 后告诉我」无问号二选一
  assert.deepEqual(show(quickRepliesFor('给你两个排期方案：\n\n1. **方案 A：周二去公园 → 周三滑冰**\n   - 周二上午人少。\n2. **方案 B：周二滑冰 → 周三去公园**\n   - 周三人会多一些。\n\n决定用 **方案 A** 还是 **方案 B** 后告诉我，我直接更新进右栏。')), [
    ['', ['选 A：周二去公园 → 周三滑冰', '选 B：周二滑冰 → 周三去公园']],
  ]);
  // FN-2：确认问句后紧跟「确认后我就：1. … 2. …」
  assert.deepEqual(show(quickRepliesFor('你看这三版封面可以吗？确认后我就：\n1. 正式收入目录；\n2. 导出最终版本。')), [
    ['', ['可以，继续', '先等等']],
  ]);
  // FN-3：顿号并列选项带括号说明超 20 字照样拆开
  const got = show(quickRepliesFor('告诉我两个情况：\n1. **前后错位具体是哪种**？是**上下反了**（比如正面 20 背后印成 100）、**整体往左/右/上/下偏了几毫米**，还是**正面和背面大小不一样**？\n2. 纸盒里装的是 **Letter 纸还是 A4 纸**？'));
  assert.equal(got.length, 2);
  assert.equal(got[0][1].length, 3, '顿号前两项带括号说明也拆成三项');
});

test('快捷回复：列表后面按编号回话（「回我「1」就行」「选 1 我就改」）的，也是让人挑', () => {
  const list = '1. **去掉小圆点（推荐）**：只看底色。\n2. **保留**：维持现在这样。\n\n';
  const want = [['', ['选 1：去掉小圆点*', '选 2：保留']]];
  assert.deepEqual(show(quickRepliesFor(`${list}要去掉的话，回我「1」就行。`)), want);
  assert.deepEqual(show(quickRepliesFor(`${list}两种都不会出错。你选哪个？选 1 我就改。`)), want);
  assert.deepEqual(quickRepliesFor('1. **先备份**：已经做了。\n2. **再升级**：已经做了。\n\n回我「3」就行。'), [], '报的不是列表里的编号，不当成挑这个列表');
});

test('快捷回复：选项写在题目同一行（A…；B…）的，一题一组', () => {
  const text = '请回我：\n1. **正文**：A（推荐）照上面发；B 你说怎么改。\n2. **什么时候发**：A（推荐）现在；B 晚点再说。';
  assert.deepEqual(show(quickRepliesFor(text)), [
    ['正文', ['A：照上面发*', 'B：你说怎么改']],
    ['什么时候发', ['A：现在*', 'B：晚点再说']],
  ]);
  assert.deepEqual(quickRepliesFor('改了两处：\n1. 命名：A 类文件加前缀；B 类文件不动。\n2. 目录：没变。'), [], '在交代事情，不是选项');
});

test('快捷回复：请用户补资料的不出「可以，继续」', () => {
  assert.deepEqual(quickRepliesFor('没太确认你说的是哪一款。方便补充一下全称或链接吗？我帮你查价格。'), []);
  assert.deepEqual(quickRepliesFor('这里看不出原因。能发我一张截图吗？'), []);
  assert.equal(quickRepliesFor('要我把日志发给你看吗？').length, 1, '问要不要做的照旧出');
});

test('快捷回复：「（我推荐这个）」也认成推荐', () => {
  assert.deepEqual(show(quickRepliesFor('测完就发布，还是先在另一台上试一遍再发（我推荐这个）？')), [['', ['测完就发布', '先在另一台上试一遍再发*']]]);
});

test('快捷回复：回话口令后面没接「我就…」的也认', () => {
  assert.deepEqual(show(quickRepliesFor('那条还没发，要发就回我一声「发」。')), [['', ['发', '先等等']]]);
  assert.deepEqual(show(quickRepliesFor('把手机解锁，跟我说一声「好了」就行。')), [['', ['好了', '先等等']]]);
  assert.deepEqual(quickRepliesFor('重启还没做。等别的对话空下来，跟管服务的那段对话说一声「重启」就行。'), [], '叫去别处说的不出');
  assert.deepEqual(quickRepliesFor('公开仓库没有动，要发给别人用的话，另外说一声「上线」。'), [], '顺带提一句的不出');
});

test('快捷回复：「回复数字即可」、题目后面同一行挨着列的选项、第一项带着题干的', () => {
  assert.deepEqual(show(quickRepliesFor('有三种排法：\n1. 按日期\n2. 按大小\n3. 按名字\n\n回复数字即可。')), [['', ['选 1：按日期', '选 2：按大小', '选 3：按名字']]]);
  assert.deepEqual(show(quickRepliesFor('封面要哪种？A. 深色　B. 浅色')).flatMap(g => g[1]), ['选 A：深色', '选 B：浅色']);
  assert.deepEqual(show(quickRepliesFor('1. 封面要哪种？A. 深色 B. 浅色\n2. 字要多大？A. 大 B. 小')), [['封面要哪种', ['A：深色', 'B：浅色']], ['字要多大', ['A：大', 'B：小']]]);
  assert.deepEqual(show(quickRepliesFor('封面用红色还是蓝色？')), [['', ['红色', '蓝色']]]);
  assert.deepEqual(show(quickRepliesFor('这次用做法 1 还是做法 2？')), [['', ['做法 1', '做法 2']]]);
  assert.deepEqual(show(quickRepliesFor('先用旧版还是先用新版？')), [['', ['先用旧版', '先用新版']]], '两边都带动词的照原样');
});

test('列完清单客气一句「如果你给我出发地、更喜欢哪种，我可以接着细化」：不是让人挑上面那几条', () => {
  const list = '## 行前清单\n\n- **订住宿**：先定片区\n- **确认交通**：看末班车\n- **买保险**：出发前一周\n\n';
  assert.deepEqual(quickRepliesFor(`${list}如果你给我出发地和天数，以及更偏好寺庙、购物、美食哪种，我可以按天排好。`), []);
  assert.ok(quickRepliesFor('1. 全用新版\n2. 只换封面\n\n你要哪种？').length, '真在问的照出');
});

test('快捷回复：「还是」两边的话按用户口吻说，引用里拟给别人的问句、问事实的不出', () => {
  const sends = t => quickRepliesFor(t).flatMap(g => g.options.map(o => o.send));
  assert.deepEqual(sends('你打算自己填，还是我接着填？'), ['自己填', '你接着填']);
  assert.deepEqual(sends('要不要我帮你改第一段，或者先帮你列个提纲？'), ['你帮我改第一段', '先帮我列个提纲']);
  assert.deepEqual(sends('> 这两条要不要一起删？\n对方说删的话告诉我。'), []);
  assert.deepEqual(sends('回复 **“确认发送”**，我就发。'), ['确认发送', '先等等']);
  assert.deepEqual(sends('方便时插上线，跟我说一声「插好了」。'), ['插好了', '先等等']);
  assert.deepEqual(sends('你要寄 1 件、2 件还是 3 件？'), ['1 件', '2 件', '3 件']);
  assert.deepEqual(sends('1. 先不动，晚点再说。\n2. 换一个目录。\n3. 清缓存这条远程做不了。\n\n你选 1 还是 2？'), ['选 1：先不动，晚点再说', '选 2：换一个目录']);
  assert.deepEqual(sends('这版排版满意吗？'), ['可以，继续', '先等等']);
  assert.deepEqual(sends('直接拍板选 **A / B**：\n- **A（推荐）**：现在发\n- **B**：晚点发\n在这里答就行。'), ['选 A：现在发', '选 B：晚点发']);
});

test('快捷回复：没有问号的邀约只出一个「没问题，继续」；叫人先去做事的、等别人的、引用里的不出', () => {
  const sends = t => quickRepliesFor(t).flatMap(g => g.options.map(o => o.send));
  for (const t of ['第二版做好了。没问题的话跟我说一声，我接着做封面。', '你看这版可以的话，跟我说一声，我就导出。', '片子看着没问题，跟我说一声，我就出标题。', '**没问题的话告诉我**，我再交付。', '满意的话说一声，我就把三版存进去。', '你确认没问题，回一声我就提交。']) assert.deepEqual(sends(t), ['没问题，继续'], t);
  for (const t of ['拍完把手机连上，跟我说一声，我来导入。', '要改的话说一声，我再改。', '> 没问题的话跟我说一声，我就发。', '对方没问题的话告诉我，我就发。', '要是觉得不满意，告诉我，我再改。', '没问题，已经都弄好了。']) assert.deepEqual(sends(t), [], t);
  assert.deepEqual(sends('清单没问题的话，回我一句「发」，我就发出去。'), ['发', '先等等'], '写明了回什么的照旧');
});
