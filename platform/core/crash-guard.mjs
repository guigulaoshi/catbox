// 崩溃自愈与熔断；出了事经 alerts 告诉用户（记进「任务」页，默认不叫 Agent，见 alerts.mjs）。
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

export const CRASH_WINDOW_MS = 10 * 60e3;
export const CRASH_MAX_RETRIES = 3;
export const CRASH_ALERT_COOLDOWN_MS = 30 * 60e3;
const KEEP_MS = 24 * 3600e3;

const cut = (s, n) => { s = String(s || '').trim(); return s.length > n ? `…\n${s.slice(-(n - 2))}` : s; };

// 交给 Agent 查时附在后面的要求：只发给 Agent，不摆给用户看
export const crashAsk = (lang = 'zh') => (lang === 'en'
  ? 'Find the root cause from the log excerpt above, runtime/logs/ and the desktop app\'s app.log. If it is a bug in the code or scripts, fix it in a worktree, add a regression test and merge it back to main (do not reopen the desktop app or push to GitHub), then report to the user. If the cause is external or needs a decision, report the cause and what you suggest.'
  : '请查清这次异常退出的根因（结合上面的日志片段、runtime/logs/ 和外壳 app.log）：如果是代码或脚本 bug，按规矩开 worktree 修好、补回归测试并合回 main（不自动重开外壳、不自动推送 GitHub），修完向用户汇报；如果是外部原因或需要用户拍板，汇报原因与建议。');
// 出了什么事、日志在哪：给用户看，也给 Agent 看
export function crashPrompt({ label, count, maxRetries = CRASH_MAX_RETRIES, tripped = false, restarted = false, detail = '', code = null, signal = '', logTail = '', logFile = '', lang = 'zh' }) {
  const en = lang === 'en', hasCode = code != null && code !== '';
  const state = en
    ? tripped ? `${count} times in 10 minutes, over the limit of ${maxRetries}. Automatic restarts are off` : `${count} in 10 minutes${restarted ? ', restarted automatically' : ''}`
    : tripped ? `已连续异常 ${count} 次（超过 10 分钟内 ${maxRetries} 次上限），已停止自动拉起` : `10 分钟内第 ${count} 次${restarted ? '，已自动拉起' : ''}`;
  const exitMeta = (en ? [hasCode ? `exit code ${code}` : '', signal ? `signal ${signal}` : ''] : [hasCode ? `退出码=${code}` : '', signal ? `信号=${signal}` : '']).filter(Boolean).join(en ? ', ' : '，');
  const scene = detail ? `${detail}${exitMeta ? (en ? ` (${exitMeta})` : `（${exitMeta}）`) : ''}` : exitMeta;
  const lines = [
    en ? `⚠️ ${label || 'A CatBox service'} exited unexpectedly (${state}).` : `⚠️ ${label || 'CatBox 服务'} 异常退出（${state}）。`,
    scene ? `${en ? 'What happened: ' : '现场：'}${scene}` : '',
    logFile ? `${en ? 'Log: ' : '日志：'}${logFile}` : '',
  ].filter(Boolean);
  const tail = cut(logTail, 1500);
  if (tail) lines.push(`${en ? 'Recent log:' : '最近日志：'}\n\`\`\`\n${tail}\n\`\`\``);
  return lines.join('\n\n');
}

export function createCrashGuard({
  home = '',
  alerts = null,
  lang = async () => 'zh',
  now = Date.now,
  windowMs = CRASH_WINDOW_MS,
  maxRetries = CRASH_MAX_RETRIES,
  alertCooldownMs = CRASH_ALERT_COOLDOWN_MS,
} = {}) {
  const file = home ? path.join(home, 'crash-history.json') : '';
  let mem = { events: [], alerted: {} };
  let lock = Promise.resolve();

  const withState = fn => {
    const next = lock.catch(() => {}).then(async () => {
      const cur = file ? ((await readJson(file, null)) || { events: [], alerted: {} }) : mem;
      if (!Array.isArray(cur.events)) cur.events = [];
      if (!cur.alerted || typeof cur.alerted !== 'object') cur.alerted = {};
      const out = await fn(cur);
      if (file) await writeJson(file, cur);
      else mem = cur;
      return out;
    });
    lock = next.catch(() => {});
    return next;
  };

  async function record(kind, { detail = '', code = null, signal = '' } = {}) {
    const k = String(kind || 'unknown');
    return withState(cur => {
      const t = now();
      cur.events = cur.events.filter(e => e && t - Number(e.at || 0) < KEEP_MS);
      cur.events.push({ kind: k, at: t, detail: String(detail || '').slice(0, 300), code, signal });
      const recent = cur.events.filter(e => e.kind === k && t - e.at < windowMs);
      const count = recent.length;
      const tripped = count > maxRetries;
      const lastAlert = Number(cur.alerted[k] || 0);
      const justTripped = count === maxRetries + 1;
      const shouldAlert = justTripped || (t - lastAlert >= alertCooldownMs);
      if (shouldAlert) cur.alerted[k] = t;
      return { kind: k, count, maxRetries, tripped, shouldRestart: !tripped, shouldAlert };
    });
  }

  async function report({ kind = 'unknown', label = '', to = 'catbox', toName = '', detail = '', code = null, signal = '', logTail = '', logFile = '', restarted = false, counted = null } = {}) {
    const rec = counted || await record(kind, { detail, code, signal });
    if (!rec.shouldAlert || !alerts) return { ...rec, sent: '', filed: '' };
    const en = (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';
    const text = crashPrompt({ lang: en ? 'en' : 'zh', label: label || kind, count: rec.count, maxRetries: rec.maxRetries, tripped: rec.tripped, restarted: restarted && !rec.tripped, detail, code, signal, logTail, logFile });
    const who = label || 'CatBox';
    const title = en ? (rec.tripped ? `${who} keeps crashing. Automatic restarts are off` : `${who} exited unexpectedly${restarted ? ' and was restarted' : ''}`) : rec.tripped ? `${who} 连续异常，已停止自动重启` : `${who} 异常退出${restarted ? '，已自动重启' : ''}`;
    // 冷却与熔断已由 crashGuard 控制，key 留空避免被 alerts 12 小时窗口吞掉熔断通知
    const res = await alerts.report({ to, toName, title, text, ask: crashAsk(en ? 'en' : 'zh'), key: '' }).catch(() => ({ sent: '', filed: '' }));
    return { ...rec, sent: res?.sent || '', filed: res?.filed || '' };
  }

  async function summary() {
    return withState(cur => ({ events: cur.events.slice(-50), alerted: { ...cur.alerted } }));
  }

  return { record, report, summary };
}
