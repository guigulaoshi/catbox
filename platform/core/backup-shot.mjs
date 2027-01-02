// 马上拍一张：选好备份位置、Drive 刚授权好、用户点「立刻备份」时，跑猫窝那条「每小时快照」（运行记录、防重、出错提醒都是定时任务现成的）。
// 要的工具没装好的先装，装完再拍；装不上也照样跑，由快照脚本说清缺什么、记进运行记录。
import { SNAPSHOT_TASKS } from './backup-target.mjs';

const ID = SNAPSHOT_TASKS[0].id;
export const SHOT_TOOLS = { drive: ['restic', 'rclone'], folder: ['restic'] };

// onChange：没跑起来时叫一声，开着的页面重取（跑起来、跑完由定时任务自己发事件）
export function createShots({ schedules, tools = null, onChange = () => {}, now = Date.now }) {
  let job = null, working = false, failed = null;
  const ready = async id => { try { const r = await tools?.install(id); await r?.done; } catch { /* 装不上：脚本会说缺什么 */ } };
  async function work() {
    working = true;
    try {
      for (let j; (j = job);) {
        try {
          for (const id of SHOT_TOOLS[j.kind] || []) await ready(id);
          if (job !== j) continue;   // 装的工夫又改选了
          // 换了地方，上一张还在往旧地方拍：停掉它，给新地方拍
          if (j.moved && (await schedules.list('catbox')).some(t => t.owner === 'catbox' && t.id === ID && t.running)) await schedules.stop('catbox', ID);
          if (job !== j) continue;
          const r = await schedules.start('catbox', ID, { timer: j.timer });
          if (r?.stopped) throw new Error('「每小时快照」这条定时不在了');
        } catch (e) { if (job === j) { job = null; failed = { at: now(), error: String(e?.message || e).slice(0, 200) }; onChange(); } }
        if (job === j) job = null;
      }
    } finally { working = false; }
  }
  return {
    // timer：平台自己拍的，出错报进猫窝；moved：换了存放的地方。正在等着拍的，手动再点不重来
    take({ kind, timer = false, moved = false }) {
      if (job && !timer) return;
      failed = null;
      job = { kind, timer, moved: moved || !!job?.moved };
      if (!working) void work();
    },
    cancel() { job = null; failed = null; },   // 改选了不用平台拍的
    state: () => ({ busy: !!job, failed }),
  };
}
