# 对话树、归档与对话档案

无痕、彻底删除、个人数据分层见 [AGENTS.md](../AGENTS.md)「安全底线」「数据放哪」。

- **认对话**靠 `.catbox/chat.json`：`{ id, uid?, template?, name?, icon?, backup?, tabs?, welcomeKey?, location?, hidden?, tests?, unlisted?, order? }`。`icon` 是这段自己的图标（相对对话目录，盖过模板的）；`tabs` 是模板之外自己加的页；`uid` 由平台写，移动改名都不变；`location` 见 [android.md](android.md)，`hidden` 见 [AGENTS.md](../AGENTS.md)「安全底线」，`tests` 见 [release.md](release.md)，`unlisted` 见下面「归档」。手改后调 `POST /api/ui/reload` 带 `{ id }`，外壳重画左栏和页签。
- 直接子目录或上级 `childrenIn` 子目录里带它的自动挂上，普通文件夹不深翻；从最上层往下最多 8 级；编号是一路 `id` 用点连起来，文件夹改名不变。
- `.catbox/` 里存 `chat.json`、`docs/`、`tabs/`、`schedules.json`、`todos.json`、`history/`（聊天记录）、`keep/`（快照前拷进来的不可再生数据）、`todo-assets/`（待办贴图）、`cards.json`（可选卡片的开关和顺序）、`packs/`（功能包的数据）、`my-packs/`（本机写的功能包）、`edit/`（自媒体那段：剪辑的功能选了哪种实现、自己做的实现）、`sync/`（离线稿两边都改过时留的三份）。
- 顶层清单在 `chats/.catbox/roots.json`（支持相对 `~/CatBox` 的路径）。「猫窝」固定置顶、不能改名删除；它的对话目录是 `chats/猫窝/`（不进库），清单 `catbox.json` 和系统页跟着平台代码走。
- **移动**（左栏拖拽，`POST /api/tree/move`，`core/tree.mjs` 的 `move()`）：校验层数上限、自身与后代、模板 `requires`/`limit`；跨级先查清楚再动，中途出错全部还原；正在干活或后台还在等的不能移；移入无痕对话连下级一起变无痕，再移出来也还是无痕。
- **贴进来的文件**：存盘名只用安全的写法，改过名的把原名记在旁边的 `.<存盘名>.name`，那条话带 `names`（`{ 存盘名: 原名 }`）进聊天记录（`lib/agent/upload-names.mjs`）；给人看的地方一律写原名，当用户内容处理。
- **按 uid 记**：凡是按对话记的数据，盘上的键和指向对话的字段一律用 `chat.json` 的 `uid`，不用编号、名字或目录：移动改名不用改，新建同名的不沾旧的，归档再恢复还认得。程序和接口照旧用编号，读写经 `core/uid-book.mjs`：`uids.io(写法)` 读进来换成现在的编号、写出去换回 uid，从旧的一本换出新的一本用 `carry`（带上放一边的）；归档、恢复、彻底删除由 `core/recycle.mjs` 的 `leaving` / `away` / `returning` / `returned` 和 `server.mjs` 的 `wipeIds` 通知，新加这类数据照此接上。附件、交接稿、定时日志的目录名也是 uid。
  - `core/tree.mjs` 的 `settleUids` 起来时补齐缺的 uid，整个文件夹拷出来重了的，原来的留着、拷的换新的；`runtime/uids.json` 记着 uid 对应哪个目录，`chat.json` 坏了照它认，不发新的。
  - 按编号记的老记录读的时候认、写的时候换。头一回换之前各留一份在 `runtime/before-uid/`，60 天后清掉；要退回按编号记的旧版，先停服务再把它们拷回原处。
  - 不走这套的：内存里的和只活一会儿的（临时进程、占用、服务）由 `server.mjs` 的 `remapIds` 跟着改；设备上存的照 `/api/tree` 的 `renamed` 搬（`web/shell.js` 的 `adoptRenamed`）。
- 现有对话迁移用 `bin/chat-migrate.mjs`（默认空跑，`--write` 真写、`--undo` 回退）。清聊天在对话里打 `/clear`。
- **归档**（`core/recycle.mjs`，页面 `tabs/trash/`）：左栏右键「归档」连同下级一起，不真删，目录挪进 `chats/.catbox/archived/<编号>/`，`index.json` 记着原来在哪、清单里那一条和会话记录。
  - 能恢复到原处（整个目录挪过、换了电脑的按现在的位置）或马上从本地删除；从本地删除之前先去快照里查（`snapshot.mjs has`）：没备份过、只有归档以前的、没查成的写明后果，由用户定，不自动拍；放 30 天后从本地清掉。删掉的留一条记录，写明备份里有没有（`saved`），有的点「从备份取回」（`snapshot.mjs pull`）再恢复。
  - 归档、彻底删除时停掉它起的模板服务；别的对话也在用同一个端口的服务不停，登记交给那一段。
  - 归档、恢复中途出错就回到原样能再试；过期的一条删不掉不挡后面的，报进猫窝。
  - 目录位置只认 `<归档目录>/<编号>/<目录名>`，不认记下的绝对路径。
  - 用户自己指定的、对话总目录之外的目录只从列表摘除，原目录留在原位（在上级自动认下级的位置的，`chat.json` 记 `unlisted`，再加或恢复时去掉）。
  - 下面有无痕对话的普通对话不能归档，先删掉或移走（开着的对话不收）。
- **对话档案**（`lib/agent/archive.mjs`）：平台自己记对话，不靠各家 Agent 的记录。对话服务每次存条目时追加进 `.catbox/history/<YYYY-MM>/talk.jsonl`（统一格式，没变的不重写），贴的图和文件拷进同月 `files/`；对话已经没了的留在 `chats/.catbox/history/<对话>/`。旧记录转换用 `bin/archive-import.mjs`。

相关测试：`tree-move`、`tree-move-data`、`features-tree`、`private-list`、`uid-book`、`chat-agents`、`hidden-mode`、`purge-outside`、`purge-files`。
