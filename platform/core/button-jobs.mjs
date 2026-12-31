// 按钮启动平台任务。对话只接收进度；真正失败时经 alerts.report 发通知并记进「待办」页（开启出错自动排查时才交 Agent），用户取消的不上报。
// 正在跑的记在 file 里：主服务中途重启，任务自己接着跑，起来后 resume 接回来（照样拦重复、照样报结果）。
import { watch } from 'node:fs';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

export const EMPTY_JOB = { running: false, at: 0, ok: null };
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
export const jobCommand = argv => argv.map(quote).join(' ');

export function createButtonJobs({ runs, tree, chat, alerts, activity = null, onChange = () => {}, file = '', every = 1000, io = { read: readJson, write: writeJson } }) {
  const states = new Map();
  let line = Promise.resolve();
  const save = change => (line = line.then(async () => { if (!file) return; const book = await io.read(file, {}); change(book); await io.write(file, book); }).catch(e => console.error(`平台任务记录：${e.message}`)));
  const state = key => states.get(key) || EMPTY_JOB;
  const active = group => [...states.values()].some(job => job.group === group && job.running);

  // was：重启前就在跑的那一个（resume 给的），不重新起，接着看它
  async function start(key, { chatId, title, titleEn = title, cwd, command, prepare, summarize, explain, changed, group = key }, was = null) {
    if (active(group)) return { ok: false, status: 409, error: '已有同类任务在运行' };
    const job = { chat: chatId, title, titleEn, group, running: true, at: was?.at || Date.now(), ok: null, error: '' };
    states.set(key, job);
    if (!await tree.find(chatId).catch(() => null)) {
      states.delete(key);
      return { ok: false, status: 404, error: '没有这个对话' };
    }
    if (!was) await save(book => { book[key] = { chat: chatId, title, titleEn, group, at: job.at, run: '' }; });
    const emit = () => {
      if (job.running) activity?.claim(`btn:${key}`, { chat: chatId, kind: 'job', name: '后台任务', task: title, file: job.log || '', at: job.at });
      else activity?.release(`btn:${key}`);
      onChange(key);
    };
    let notes = Promise.resolve(), watcher, run, reading, again = false, settled = false;
    const seen = new Set();
    const note = text => {
      if (!text || seen.has(text)) return;
      seen.add(text);
      void save(book => { if (book[key]) (book[key].said ||= []).push(text); });
      notes = notes.then(() => chat.term('agent/note', {
        method: 'POST', id: chatId, body: { text: `${title} · ${text}` },
      })).catch(() => {});
    };
    const progress = () => {
      if (!run || !summarize) return;
      if (reading) { again = true; return reading; }
      reading = (async () => {
        do {
          again = false;
          const text = await runs.tail(run.id, 65536);
          for (const line of text.split('\n').slice(0, -1)) note(summarize(line.trim()));
        } while (again);
      })().catch(() => {}).finally(() => { reading = null; });
      return reading;
    };
    const finish = async ({ code, cancelled, error }) => {
      if (settled) return;
      settled = true;
      watcher?.close();
      await progress();
      try { if (code === 0) await changed?.(); } catch (e) { error = e.message; code = 1; }
      job.running = false;
      job.ok = code === 0 && !error && !cancelled;
      job.error = job.ok ? '' : cancelled ? '已取消' : error || (run && explain?.(await runs.tail(run.id).catch(() => ''))) || `退出码 ${code ?? '未知'}`;
      note(job.ok ? '完成' : cancelled ? job.error : `失败 · ${job.error}`);
      emit();
      await notes;
      await save(book => { if (states.get(key) === job) delete book[key]; });
      if (run) await runs.forgetResult?.(run.id);
      if (!job.ok && !cancelled) {
        await alerts?.report({
          to: chatId, title: `${title}失败`,
          text: [
            `⚠️ 平台任务「${title}」失败（${job.error}）。`,
            run ? `日志：${run.log}` : '',
          ].filter(Boolean).join('\n'),
          ask: '请诊断原因并修复。可以在本次已授权的操作范围内重试，遇到需要用户决定的问题就汇报。',
          en: { title: `${titleEn} failed`, text: [`⚠️ The CatBox task "${titleEn}" failed (${job.error}).`, run ? `Log: ${run.log}` : ''].filter(Boolean).join('\n'), ask: 'Find the cause and fix it. You may retry within what was already authorized; report anything the user has to decide.' },
        });
      }
    };
    // 接回来的任务不是这个进程的子进程，等不到退出事件：隔一会儿问一次
    const follow = async id => {
      for (;;) {
        const r = await runs.result(id);
        if (!r.running) return r.lost ? { error: '主服务重启期间任务没了，不知道结果' } : r;
        await new Promise(next => setTimeout(next, every).unref?.());
      }
    };
    const launch = async () => {
      const done = Promise.withResolvers();
      if (was) {
        if (!was.run) return finish({ error: '主服务重启时还没开始，没做' });
        run = { id: was.run, log: was.log };
        for (const text of was.said || []) seen.add(text);
        void follow(was.run).then(done.resolve, e => done.resolve({ error: e.message }));
      } else {
        note('开始');
        const argv = prepare ? await prepare(note) : command;
        run = await runs.start({
          from: chatId, name: title, cwd, argv, command: jobCommand(argv), idle: 0, keepExit: !!file,
          env: { CATBOX_EDIT_ID: chatId }, onExit: result => done.resolve(result),
        });
        await save(book => { if (book[key]) Object.assign(book[key], { run: run.id, log: run.log }); });
      }
      job.log = run.log;
      job.logId = run.id;
      if (summarize) {
        try {
          watcher = watch(run.log, { persistent: false }, () => { void progress(); });
          watcher.on('error', () => watcher.close());
        } catch { /* 结束时仍会读取进度 */ }
        void progress();
      }
      emit();
      await finish(await done.promise);
    };
    emit();
    void launch().catch(e => finish({ error: e.message })).catch(e => console.error(`平台任务：${e.message}`));
    return { ok: true, chat: chatId, running: true };
  }

  // 主服务起来时：把重启前还在跑的接回来。specOf(key) 给这一类任务怎么看进度、怎么说错、做完干什么
  async function resume(specOf) {
    if (!file) return;
    for (const [key, was] of Object.entries(await io.read(file, {}))) {
      const spec = await specOf(key);
      const got = spec && await start(key, { ...spec, chatId: was.chat, title: was.title, titleEn: was.titleEn, group: was.group }, was);
      if (!got?.ok) await save(book => { delete book[key]; });
    }
  }

  // 重启前在跑、还没接回来的（没有 file 的不记）
  const pending = async key => active(key) || !!(file && (await readJson(file, {}))[key]);
  const runningChats = () => [...new Set([...states.values()].filter(j => j.running && j.chat).map(j => j.chat))];
  return { start, state, active, runningChats, resume, pending };
}

export function pushStage(line) {
  const heading = /^=== (.+) ===$/.exec(line);
  if (heading) return heading[1];
  if (/^(Windows 实机：|[✔✖] Windows 实机 |推送档自动测试：|模板「.+」推送档测试：)/.test(line)) return line;
  return '';
}

export const updateOutput = {
  summarize: line => line.startsWith('【进度】') ? line.slice(4) : '',
  explain: text => text.split('\n').findLast(line => line.startsWith('【出错】'))?.slice(4).trim() || '',
};
