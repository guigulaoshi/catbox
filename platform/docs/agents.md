# Agent 会话：模型、额度、重载与协作

- **每段对话各自的 Agent**：在一段里换只改这一段，目标起不来就退回原来的。新对话沿用上级的，最上层的沿用发起新建的那段（`POST /api/tree/add` 带 `from`），没有就沿用猫窝的，全新安装用第一个可用且已登录的。
- **额度**（`lib/agent/usage.mjs`）：各家统一成剩余比例和恢复时间。Antigravity 读本机帮助、按支持的入口取数，CLI 升降级后重新识别；探测超时按读取失败处理。
- **额度用完时**（`core/limits.mjs`）：「设置 › Agent › 额度用完时」三选一：
  - 停下不动：已经排上的续跑到点也不发。
  - 等恢复（默认）：到恢复时间再过一分钟自动接着做；不知道几点恢复的先等半小时试一次，没恢复就间隔翻倍、最长 8 小时。
  - 换备用模型：按用户勾的顺序找还有额度的，都没有就退回等恢复；没勾的绝不自动用。
  - 到点发不进对话的，1 分钟后再试、间隔翻倍、最长半小时，连着三次不成就报。处理到哪记在 `runtime/limit-waits.json`，重启照样接着等。
- **热插拔**（`core/hotplug.mjs`）：三家 MCP 配置与技能目录变了，空闲对话静默重载续接原会话，忙碌的等本轮结束后重载。
- **开着的对话跟着设置走**：起 Agent 时带进去的东西（回复语言、每步先问、上下文窗口）改了，走 `hotplug.trigger` 让开着的对话重起底下的 Agent（`session.mjs` 重起前经 `refresh` 重问该带什么），正在回的那一轮不打断；要下一句就生效的另带 `tell`。新增「开会话时定死」的设置照此接上。Codex 接回会话时不认新的 `developerInstructions`，由驱动经 `thread/inject_items` 补一条。
- **进程**：
  - 经 `lib/agent/proc.mjs` 起的自成一组，起它的进程退出时一起收；主服务和对话服务各记一本账（`runtime/run/agent-pids-main.json`、`runtime/run/agent-pids.json`），被强杀后下次启动照账本清。
  - 没人看着、闲着的对话进程最多留 3 个热着（`lib/agent/host.mjs` 的 `MAX_IDLE`），闲满 10 分钟收掉（`lib/term/service.mjs` 的 `IDLE_MS`）。
- **后台在等的不打断**：收掉对话底下的 Agent，它在后台起的命令、Monitor 会一起没。「先问再收」（见 AGENTS.md「平台规矩」）管到热重载、闲置回收、换模型和强度、额度用完自动换、`start.sh all`；接口是会话的 `bgBusy`、宿主的 `stillWaiting`、`/api/close` 带 `whenFree`、`bin/start.mjs` 的 `busySessions`，还在等就隔 30 秒再看。只等别的对话回话的不算后台忙。用户明确要结束的（归档、`/clear`、「重开」、`--force`）照做。
- **换模型与换 Agent** 始终带 `whenIdle`，不终止正在干的活；跨 Agent 等本轮结束后读完整记录写交接稿并切过去，等待和切换期间输入框上方显示 `#switching`。上一次是因额度或流量用完停下的，手动换完立刻取消恢复定时器并自动继续。
- **跨对话协作**（`core/relay.mjs`）：`GET /api/chat/list`（每段带目录、在用的 `agent`、选的 `model`、`effort`；模板服务替对话叫 Agent 时照它，不另存默认）、`GET /api/chat/read?id=<id>&limit=8`、`POST /api/chat/send`（兼容旧 `/api/talk/*`）。
  - 一律异步派发，成功后发起方结束本轮或继续自己的工作，不轮询、不挂后台等待；平台回传结果，发起方一时接不了的留在 `runtime/relays-open.json` 隔一会儿再送、重启接着送，一天送不进才作罢并通知；等太久也回一句「还没做完」。只有当场要结果的短查询传 `wait: true`。
  - 一条转发链最多 3 跳，由平台按消息头接着数（发送方不传 `hops`），超了拒掉。
- **swarm it!**（`core/dev.mjs` 的 `swarmTodos`、`tabs/dev/swarm.html`）：「任务」页把选中的待办平均分给几段新开的子对话同时做。段数由用户拉杆选，不超过选中的条数和 `swarmMax`（CPU 核数与内存每 2 GB 一段取小的，至少 1）；子对话叫「并行 k」，跟父对话用同一个 Agent、模型和强度；选中的都指向同一段就开在那段下面，否则开在当前「任务」页那段下面。

相关测试：`per-chat-agent`、`features-usage`、`limits`、`limits-e2e`、`agent-orphan`、`bg-hold`、`switch-resume`、`host-sweep`、`todo-swarm`、`ui-todo-swarm`。
