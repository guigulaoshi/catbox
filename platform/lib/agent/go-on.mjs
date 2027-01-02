// 平台替用户说的「接着做」那几种（重启、额度恢复、换了模型、后台的活停了）：都写在这里，它们不是新的一件事，转派的跳数照原来那条算（core/relay.mjs）。
// 跟着界面语言写（en）；中英文的样子 isGoOn 和对话页（chat.js 的 GO_ON、BY_PLATFORM）都要认，改了字三处一起改
import { CONTINUE } from './handoff.mjs';
import { RESTARTED } from '../start-plan.mjs';

export const LIMIT_BACK = '额度应该恢复了，接着刚才没做完的事继续做。', LIMIT_TRY = '试一下额度恢复了没有：恢复了就接着刚才没做完的事继续做。';
export const switchedTo = (label, en = false) => (en ? `Switched to ${label}. Continue the unfinished work.` : `已换成 ${label}，接着刚才没做完的事继续做。`);
export const limitMoved = (from, label, en = false) => (en ? `${from || 'The previous model'} ran out of usage, so this chat moved to ${label}. Continue the unfinished work.` : `${from || '刚才的模型'}额度用完了，换成 ${label} 接着做刚才没做完的事。`);
export const BG_STOPPED = 'CatBox 刚才重启了，你挂在后台的这些跟着停了，也不会再有完成通知：';
export const WAKE = '后台任务已完成，结果已送达，请查看并继续处理。';
const EN = {
  [CONTINUE]: 'Continue the work that was interrupted.',
  [RESTARTED]: 'The chat service has restarted as you asked; do not restart it again. Continue what was unfinished before the restart, and say so once everything is done.',
  [LIMIT_BACK]: 'Usage should be available again. Continue the unfinished work.',
  [LIMIT_TRY]: 'Checking whether usage is available again. If it is, continue the unfinished work.',
  [BG_STOPPED]: 'CatBox just restarted. These background items of yours stopped with it and will not send a completion notice:',
  [WAKE]: 'The background task has finished and its result has been delivered. Check it and continue.',
};
// 固定的那几句按界面语言给；别的话原样
export const goOnText = (text, en = false) => (en && EN[text]) || text;

export const isGoOn = text => {
  const t = String(text || '').trim();
  return [CONTINUE, RESTARTED, LIMIT_BACK, LIMIT_TRY, WAKE].some(x => t === x || t === EN[x]) || t.startsWith(BG_STOPPED) || t.startsWith(EN[BG_STOPPED])
    || /^Switched to [^\n]+\. Continue the unfinished work\.$/.test(t) || /^[^\n]+ ran out of usage, so this chat moved to [^\n]+\. Continue the unfinished work\.$/.test(t) || /^已换成 [^\n]+，接着刚才没做完的事继续做。$/.test(t) || /^[^\n]+额度用完了，换成 [^\n]+ 接着做刚才没做完的事。$/.test(t);
};
