// 平台替用户说的「接着做」那几种（重启、额度恢复、换了模型、后台的活停了）：都写在这里，它们不是新的一件事，转派的跳数照原来那条算（core/relay.mjs）
import { CONTINUE } from './handoff.mjs';
import { RESTARTED } from '../start-plan.mjs';

export const LIMIT_BACK = '额度应该恢复了，接着刚才没做完的事继续做。', LIMIT_TRY = '试一下额度恢复了没有：恢复了就接着刚才没做完的事继续做。';
export const switchedTo = label => `已换成 ${label}，接着刚才没做完的事继续做。`;
export const limitMoved = (from, label) => `${from || '刚才的模型'}额度用完了，换成 ${label} 接着做刚才没做完的事。`;
export const BG_STOPPED = 'CatBox 刚才重启了，你挂在后台的这些跟着停了，也不会再有完成通知：';

export const WAKE = '后台任务已完成，结果已送达，请查看并继续处理。';

export const isGoOn = text => {
  const t = String(text || '').trim();
  return [CONTINUE, RESTARTED, LIMIT_BACK, LIMIT_TRY, WAKE].includes(t) || t.startsWith(BG_STOPPED) || /^已换成 [^\n]+，接着刚才没做完的事继续做。$/.test(t) || /^[^\n]+额度用完了，换成 [^\n]+ 接着做刚才没做完的事。$/.test(t);
};
