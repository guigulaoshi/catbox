// 假的 Claude 命令行：说 stream-json，照话里的字演各种情形，给试用版走流程用（不联网、不花额度、不碰任何文件）。
//   话里有「慢」：一步一步干 60 步，每步 2 秒（看忙的样子）；有「问」：弹一个选择题等回答；有「错」：这一轮出错停下；别的：马上回一句
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

if (process.argv.includes('--version')) { console.log('9.9.9 (Claude Code)'); process.exit(0); }
const at = process.argv.findIndex(a => a === '--session-id' || a === '--resume');
const session = at > 0 ? process.argv[at + 1] : randomUUID();
const out = m => process.stdout.write(`${JSON.stringify({ session_id: session, ...m })}\n`);
const say = content => out({ type: 'assistant', message: { role: 'assistant', content } });
const end = (error = '') => { clearInterval(timer); timer = null; out(error ? { type: 'result', subtype: 'success', is_error: true, result: error } : { type: 'result', subtype: 'success', is_error: false, result: '' }); };
let timer = null, asked = '';
function turn(all) {
  const text = all.trim().split('\n\n').at(-1);   // 跨对话发来的前面有一段说明，只看最后那段
  if (text.includes('慢')) {
    let n = 0;
    const step = () => { if (++n > 60) { say([{ type: 'text', text: '示例：慢活干完了。' }]); return end(); } say([{ type: 'tool_use', id: `t${n}`, name: 'Read', input: { file_path: `/示例/第 ${n} 步.md` } }]); };
    clearInterval(timer); step(); timer = setInterval(step, 2000);   // 忙着时又来一句「慢」：旧的那串收掉，不然它永远停不下来
  } else if (text.includes('问')) {
    asked = randomUUID();
    out({ type: 'control_request', request_id: asked, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: '示例问题：选哪个？', header: '示例', multiSelect: false, options: [{ label: '甲', description: '第一个' }, { label: '乙', description: '第二个' }] }] } } });
  } else if (text.includes('错')) end('示例错误：这一轮出错停下');
  else { say([{ type: 'text', text: `示例回复：收到「${text.slice(0, 80)}」。\n\n| 项目 | 状态 |\n|---|---|\n| 示例 | 好 |` }]); end(); }
}
createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === 'user') return turn(typeof m.message?.content === 'string' ? m.message.content : (m.message?.content || []).map(c => c.text || '').join(''));
  if (m.type === 'control_response' && asked && m.response?.request_id === asked) { asked = ''; say([{ type: 'text', text: '示例：知道你的选择了。' }]); return end(); }
  if (m.type !== 'control_request') return;
  out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request?.subtype === 'initialize' ? { models: [] } : {} } });
  if (m.request?.subtype === 'initialize') out({ type: 'system', subtype: 'init' });
  if (m.request?.subtype === 'interrupt' && (timer || asked)) { asked = ''; end(); }
}).on('close', () => process.exit(0));
