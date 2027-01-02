// Markdown 安全内联 HTML：文档与文件预览（tabs/context/md.js）放行无属性 <br>/sup/sub/kbd/del/s/mark，带属性标签和脚本严格转义；表格按 <br> 分行算列宽
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { md } from '../tabs/context/md.js';

test('文档 Markdown：表格与正文里的 <br>、sup/sub/kbd 正常渲染，带属性标签和反引号内源码严格转义', () => {
  const html = md('| 距离 | 说明 |\n|---|---|\n| 5.7 mi<br>约 16 分钟 | H<sub>2</sub>O / m<sup>2</sup><br />按 <kbd>Esc</kbd> |\n| `<br>` | <br onclick="x"><img src=x onerror=y> |');
  assert.match(html, /<td data-w="s">5\.7 mi<br>约 16 分钟<\/td>/, '短列按最长单行算为 s 且 <br> 真实换行');
  assert.match(html, /H<sub>2<\/sub>O \/ m<sup>2<\/sup><br>按 <kbd>Esc<\/kbd>/);
  assert.match(html, /<code>&lt;br&gt;<\/code>/, '反引号里的 `<br>` 原样转义显示');
  assert.doesNotMatch(html, /<br\s+onclick/i, '带属性的 <br> 不能作为 HTML 放行');
  assert.doesNotMatch(html, /<img\b/i, '危险标签不能放行');
  assert.match(html, /&lt;br onclick=&quot;x&quot;&gt;&lt;img src=x onerror=y&gt;/);
  // HTML 注释在普通和 github 模式下都不显示
  assert.doesNotMatch(md('<!-- 注释 -->可见'), /注释/);
  assert.doesNotMatch(md('<!-- 注释 -->可见', undefined, { github: true }), /注释/);
  // 未闭合的 <s> 和孤立 </sub> 转回字面，不污染后续内容
  const unbalanced = md('前面<s>没关后面正常 </sub>尾巴');
  assert.doesNotMatch(unbalanced, /<s>|<\/sub>/);
  assert.match(unbalanced, /&lt;s&gt;没关后面正常 &lt;\/sub&gt;尾巴/);
  // 未闭合的孤立 '<' 必须转义为 &lt;，防止被后续标签的 '>' 补全成真实 HTML 标签（XSS）
  const unclosedDiv = md('<div autofocus tabindex=1 onfocus=alert(1)\n\n后面正文');
  assert.doesNotMatch(unclosedDiv, /<div\b/i, '未闭合 <div 不得原样保留');
  assert.match(unclosedDiv, /&lt;div autofocus tabindex=1 onfocus=alert\(1\)/);
  const unclosedIframe = md('<iframe src=javascript:alert(1) \n\n正文');
  assert.doesNotMatch(unclosedIframe, /<iframe\b/i, '未闭合 <iframe 不得原样保留');
  assert.match(unclosedIframe, /&lt;iframe src=javascript:alert\(1\)/);
});
