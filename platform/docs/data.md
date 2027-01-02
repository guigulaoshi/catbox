# 平台的数据放哪

三层划分见总目录 `DESIGN.md` 和 [backup.md](backup.md)；这里是平台自己的落点。

- **个人数据** `chats/.catbox/`（`core/personal.mjs`，随快照走）：对话清单 `roots.json`；用户自己选的设置（`SETTINGS`：皮肤和界面语言 `theme.json`、Agent 设置 `agents.json`、置顶 `pins.json`）；每段对话选的 Agent、模型强度、生图用哪家 `chat-models.json`；归档 `archived/`；已没了的对话的聊天记录 `history/`；备份设置与统计 `backup.json`、`backup-stats.json`；新手引导状态 `start.json`；抹密钥后的 Agent 设置 `agent-config/`。新加用户自己选的设置写进这里并登记进 `SETTINGS`。
- **运行态** `~/CatBox/runtime/`：`chats.json`（会话编号等；里面另留一份选的模型只为退回旧版能用）、`devices.json`、`hidden-*.json`、`procs.json`、`seen.json`、`uids.json`（对话的 uid 在哪个目录）、`doc-sizes.json`（文档大小的每日记录，按 uid 记，丢了从头记）、`before-uid/`、`catbox.sqlite3`、`logs/`、`schedules/`、`handoffs/`、`uploads/`、`browser-output/`。
- `platform/` 只放程序；猫窝自己的对话数据在 `chats/猫窝/`。
- 搬数据的升级要能退回旧版再升回来不丢（老名字、老位置起来时自动搬，搬过留标记如 `settings-moved.json`，旧版那阵子改的并进来）；端口上已有一份主服务时不搬。试用版和测试的个人数据目录跟着 `CATBOX_HOME`。
