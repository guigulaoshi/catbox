# 备份与换电脑

- **存到哪**（`core/backup-target.mjs`，选择记在个人数据目录的 `backup.json`）：「设置 › 连接 › 备份与仓库」选一种：Google Drive、本机或外置盘的文件夹（快照仓库建在它下面的 `catbox-snapshots/`，不能选 CatBox 里面的）、整机备份（用户说有就信，平台不拍快照）。没选过时 Drive 授权了算 Drive，否则那一行标红，不主动弹出来问。
  - 选 Drive / 文件夹时平台在猫窝挂上三条定时（`hourly-snapshot`、`daily-snapshot-prune`、`monthly-restore-drill`，已有的时间和命令不动）并装 restic（Drive 另加 rclone）；改选整机备份就把这三条关掉。
  - **选完马上拍第一张**（`core/backup-shot.mjs`）：跑一次「每小时快照」那条定时，出错照按时跑的报进猫窝；工具没装好的先装，装不上也照样跑，由脚本说清缺什么。先选了 Drive、后授权的，授权好了补拍；重选位置也拍，上一张还在往旧地方拍就先停掉；选整机备份不拍。试用版和测试不拍（`createDev` 的 `snapshots`）。
  - 代码仓库不算备份：「更改」交给猫窝的 Agent，引导把自己的私有仓库设成 `origin`、公开版改成 `upstream`。
- **快照**（`bin/snapshot.mjs`、`core/snapshot-plan.mjs`）：restic 存到选的地方，选 Drive 时经 rclone 用平台的 Google 授权（只放进进程环境变量）存到 Drive `CatBox/snapshots/`。每张快照带着拍它的那台电脑的记号（`runtime/snapshot-owner`，随机，不进快照；重装、换电脑就是新的），以前没记号的自成一组；`list` 写明是哪台拍的，`restore --from <记号>` 只在那台的里挑。密码固定 `catbox`：防硬盘坏、误删、丢电脑，不防存放处本身。没选地方或选的是整机备份时退出码 2。
- **仓库没了**：选的文件夹不在，所有操作都停下说清是哪个；文件夹在、里面的仓库没了，只在这台往同一个地址拍成过（`snapshot-status.json` 的 `made`，之后没重选过地方）、并且确认它不在或是空的时候停下报错，不另建空的；读不到、没权限照原因报。头一次备份、换了地方、老版本没留记录的照常新建。
- **范围**：默认整个根目录都备（新数据不用声明），排除 `tools/`、`runtime/`、`.worktrees/`、依赖缓存、各对话的 `.local/`、所有视频文件（`VIDEO_EXTS`，`backup.keep` 里的也不进）和放了 `.catbox-nobackup` 的目录。
  - `.local/` 里不可再生的由 `template.json`（或 `chat.json`）的 `backup.keep` 声明（相对对话目录，可用 `*`），快照前拷进 `.catbox/keep/`（路径里的 `.local` 写成 `local`，恢复时拷回原处）；SQLite 用 `VACUUM INTO` 拍一致的一份。
  - 哪个文件拷不了、读不了只跳过它，快照照拍，结论第一行以 ⚠️ 开头并在「设置 › 备份」列出（同样的问题 12 小时只提醒一次）。
  - 自包含发行版的根目录是应用包，对话总目录（`CATBOX_CHATS`）另外整个带上；个人数据目录跟钥匙同在一处，只带 `core/personal.mjs` 的 `BACKED_UP` 那几样。
- **Agent 设置**（`core/agent-config.mjs`）：另带三家 Agent 的设置和记忆（记忆目录原样备），不带登录钥匙和会话记录；抹密钥的规矩见 [AGENTS.md](../AGENTS.md)「安全底线」。
  - 抹掉的：MCP 的 `env`、`headers` 整个抹，另按名字、令牌样子、带凭据的网址和命令参数认，注释掉的旧配置也抹；拷贝在个人数据目录 `agent-config/`。
  - `restore`、`pull` 自动放回原处，并列出要重新填哪几处（恢复目录里的「要重新填的密钥.txt」）。
- **定时**：`backup` 每小时；`prune` 每天（两天内每小时、一个月内每天、三个月内每周、再往前每月一张永久保留；每台电脑各算各的，几台备到同一个地方互不顶掉，`prune --dry-run` 只说会删几张）；`drill` 每月恢复演练（抽查数据块，再恢复猫窝的 `.catbox/` 和一段别的对话的 `chat.json` 加聊天记录核对；优先挑有聊天记录的，每月换一段，没有别的对话就只核对猫窝的）。仓库被别的快照操作占着就等：拍、清理、演练最多等 1 小时，看清单、恢复、取回最多 2 分钟（`CATBOX_SNAPSHOT_RETRY_LOCK` 可改），没主的锁先清掉。出错照定时任务报进猫窝（同一条 12 小时只报一次），结果记在 `runtime/snapshot-status.json`。出错和结论按界面语言写（`core/cli-lang.mjs`）。
- **统计**：每次拍完、清理完算一份（仓库多大、每张快照多少文件多大新传多少、占用随时间的点，一周前的每天留一笔）写进个人数据目录的 `backup-stats.json`（`snapshot.mjs stats` 现场重算），「设置 › 备份」据此画（`GET/POST /api/dev/backup-stats`、`GET /api/dev/backup-local`）；快照跑完的 `schedules` 事件一到，「备份」页和「连接」那一行重取。
- **状态**（`backupHealth`）：脚本自己的记录之外，也看「每小时快照」那条定时的运行记录，没跑起来、被半路收掉的算失败（收掉的写明被打断、下次再拍）；两天没拍成一张的标「很久没拍」。
  - 在这台电脑上往现在这个地方拍成过才亮绿（`backupView` 的 `made`）：没拍成过写「还没拍成过」，正在拍（或在等工具装好）写「正在拍第一张」，「连接」那一行和「备份」页一致；整机备份不核实，照旧。
- **立刻备份**（「设置 › 备份」，`POST /api/dev/backup-now`）：也是跑「每小时快照」那条，正在拍的不重来；按钮转圈看接口的 `running`，刷新后照样认得，跑完由 `schedules` 事件更新（定时每 20 秒收一次跑完的）。没跑起来的原因写在同一块。
- **怎么恢复**（「设置 › 备份」收着的一块，`tabs/settings/data.js` 的 `restore`）：误删的对话去「归档」，误删的文件和换电脑把话填进猫窝的输入框由用户补完再发，照存的地方换说法；恢复的做法变了，这里和 `INSTALL.md` 一起改。
- **恢复**：`snapshot.mjs restore <目标目录> [--at "YYYY-MM-DD HH:mm" | --latest] [--repo <文件夹>] [路径…]`；给用户照做的步骤在 `INSTALL.md`「从备份恢复」。没写 `--at` 时先看最新一张是不是新电脑刚拍的空壳：对话数比别的电脑最近那张少、不到这台以前的一半，或文件数不到前面某张的一半，都停下，给出该用哪张和现成的命令；按路径恢复、那张里没有的，给出最近一张有它的；一处数据坏了接着恢复别处，最后列出没恢复全的；按路径取回一个目录（找最近一张有它的）：`snapshot.mjs pull <目标目录> <候选路径…>`。
- **误带了钥匙**：`snapshot.mjs find <模式>…` 查出在哪几张里，`snapshot.mjs scrub <模式>…` 从所有快照里剔掉（删了就恢复不回来）。
- **换电脑**：拉取总仓库，照公开版根目录的 `INSTALL.md`「从备份恢复」（私有仓库里在 `platform/oss/root/`）做（`snapshot.mjs restore` 先恢复到空的临时目录，停服务后拷回 `chats/` 和 Agent 设置，照清单重新填密钥）；工具照 `node platform/bin/tools.mjs` 装回，钥匙和登录在「设置 › 连接」重新授权。

相关测试：`backup-target`、`backup-shot`、`ui-backup-now`、`snapshot`、`agent-config`、`ui-settings`。
