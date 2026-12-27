# 对话树、归档与对话档案

无痕、彻底删除、个人数据分层见 [AGENTS.md](../AGENTS.md)「安全底线」「数据放哪」。

- **认对话**靠 `.catbox/chat.json`：`{ id, template?, name?, icon?, backup?, tabs?, welcomeKey? }`。`icon` 是这段自己的图标（相对对话目录，盖过模板的）；`tabs` 是模板之外自己加的页。手改后调 `POST /api/ui/reload` 带 `{ id }`，外壳重画左栏和页签。
- 直接子目录或上级 `childrenIn` 子目录里带它的自动挂上，普通文件夹不深翻；从最上层往下最多 8 级；编号是一路 `id` 用点连起来，文件夹改名不变。
- `.catbox/` 里存 `chat.json`、`docs/`、`tabs/`、`schedules.json`、`todos.json`、`history/`（聊天记录）、`keep/`（快照前拷进来的不可再生数据）。
- 顶层清单在 `chats/.catbox/roots.json`（支持相对 `~/CatBox` 的路径）。「猫窝」固定置顶、不能改名删除；它的对话目录是 `chats/猫窝/`（不进库），清单 `catbox.json` 和系统页跟着平台代码走。
- **移动**（左栏拖拽，`POST /api/tree/move`，`core/tree.mjs` 的 `move()`）：校验层数上限、自身与后代、模板 `requires`/`limit`；跨级先查清楚再动，中途出错全部还原；正在干活或后台还在等的不能移；移入无痕对话连下级一起变无痕，再移出来也还是无痕。
- **编号会变**：凡是按编号记着的（会话、临时进程、待办、定时、用量、置顶、已读、额度）由 `server.mjs` 的 `remapIds` 一起改，新加按编号存的数据要接进去；设备上存的照 `/api/tree` 的 `renamed` 搬（`web/shell.js` 的 `adoptRenamed`）。
- 现有对话迁移用 `bin/chat-migrate.mjs`（默认空跑，`--write` 真写、`--undo` 回退）。清聊天在对话里打 `/clear`。
- **归档**（`core/recycle.mjs`，页面 `tabs/trash/`）：左栏右键「归档」连同下级一起，不真删，目录挪进 `chats/.catbox/archived/<编号>/`，`index.json` 记着原来在哪、清单里那一条和会话记录。
  - 能恢复到原处（整个目录挪过、换了电脑的按现在的位置）或马上从本地删除；放 30 天后从本地清掉、留一条「只在备份里有」的记录，快照里一直留着，点「从备份取回」（`snapshot.mjs pull`）再恢复。
  - 归档、恢复中途出错就回到原样能再试；过期的一条删不掉不挡后面的，报进猫窝。
  - 目录位置只认 `<归档目录>/<编号>/<目录名>`，不认记下的绝对路径。
  - 用户自己指定的、对话总目录之外的目录只从列表摘除，原目录留在原位（在上级自动认下级的位置的，`chat.json` 记 `unlisted`，再加或恢复时去掉）。
  - 下面有无痕对话的普通对话不能归档，先删掉或移走（开着的对话不收）。
- **对话档案**（`lib/agent/archive.mjs`）：平台自己记对话，不靠各家 Agent 的记录。对话服务每次存条目时追加进 `.catbox/history/<YYYY-MM>/talk.jsonl`（统一格式，没变的不重写），贴的图和文件拷进同月 `files/`；对话已经没了的留在 `chats/.catbox/history/<对话>/`。旧记录转换用 `bin/archive-import.mjs`。

相关测试：`tree-move`、`tree-move-data`、`features-tree`、`private-list`、`hidden-mode`、`purge-outside`、`purge-files`。
