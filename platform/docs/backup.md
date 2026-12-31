# 备份与换电脑

- **存到哪**（`core/backup-target.mjs`，选择记在个人数据目录的 `backup.json`）：「设置 › 连接 › 备份与仓库」选一种：Google Drive、本机或外置盘的文件夹（快照仓库建在它下面的 `catbox-snapshots/`，不能选 CatBox 里面的）、整机备份（用户说有就信，平台不拍快照）。没选过时 Drive 授权了算 Drive，否则那一行标红，不主动弹出来问。
  - 选 Drive / 文件夹时平台在猫窝挂上三条定时（`hourly-snapshot`、`daily-snapshot-prune`、`monthly-restore-drill`，已有的时间和命令不动）并装 restic（Drive 另加 rclone）；改选整机备份就把这三条关掉。
  - 代码仓库不算备份：「更改」交给猫窝的 Agent，引导把自己的私有仓库设成 `origin`、公开版改成 `upstream`。
- **快照**（`bin/snapshot.mjs`、`core/snapshot-plan.mjs`）：restic 存到选的地方，选 Drive 时经 rclone 用平台的 Google 授权（只放进进程环境变量）存到 Drive `CatBox/snapshots/`。每张快照带着拍它的那台电脑的记号（`runtime/snapshot-owner`，随机，不进快照；重装、换电脑就是新的），以前没记号的自成一组；`list` 写明是哪台拍的，`restore --from <记号>` 只在那台的里挑。密码固定 `catbox`：防硬盘坏、误删、丢电脑，不防存放处本身。没选地方或选的是整机备份时退出码 2。
- **范围**：默认整个根目录都备（新数据不用声明），排除 `tools/`、`runtime/`、`.worktrees/`、依赖缓存、各对话的 `.local/`、所有视频文件（`VIDEO_EXTS`，`backup.keep` 里的也不进）和放了 `.catbox-nobackup` 的目录。
  - `.local/` 里不可再生的由 `template.json`（或 `chat.json`）的 `backup.keep` 声明（相对对话目录，可用 `*`），快照前拷进 `.catbox/keep/`（路径里的 `.local` 写成 `local`，恢复时拷回原处）；SQLite 用 `VACUUM INTO` 拍一致的一份。
  - 哪个文件拷不了、读不了只跳过它，快照照拍，结论第一行以 ⚠️ 开头并在「设置 › 备份」列出（同样的问题 12 小时只提醒一次）。
  - 自包含发行版的根目录是应用包，对话总目录（`CATBOX_CHATS`）另外整个带上；个人数据目录跟钥匙同在一处，只带 `core/personal.mjs` 的 `BACKED_UP` 那几样。
- **Agent 设置**（`core/agent-config.mjs`）：另带三家 Agent 的设置和记忆（记忆目录原样备），不带登录钥匙和会话记录；抹密钥的规矩见 [AGENTS.md](../AGENTS.md)「安全底线」。
  - 抹掉的：MCP 的 `env`、`headers` 整个抹，另按名字、令牌样子、带凭据的网址和命令参数认，注释掉的旧配置也抹；拷贝在个人数据目录 `agent-config/`。
  - `restore`、`pull` 自动放回原处，并列出要重新填哪几处（恢复目录里的「要重新填的密钥.txt」）。
- **定时**：`backup` 每小时；`prune` 每天（两天内每小时、一个月内每天、三个月内每周、再往前每月一张永久保留；每台电脑各算各的，几台备到同一个地方互不顶掉，`prune --dry-run` 只说会删几张）；`drill` 每月恢复演练（抽查数据块并恢复一个目录核对）。出错照定时任务报进猫窝（同一条 12 小时只报一次），结果记在 `runtime/snapshot-status.json`。
- **统计**：每次拍完、清理完算一份（仓库多大、每张快照多少文件多大新传多少、占用随时间的点，一周前的每天留一笔）写进个人数据目录的 `backup-stats.json`（`snapshot.mjs stats` 现场重算），「设置 › 备份」据此画（`GET/POST /api/dev/backup-stats`、`GET /api/dev/backup-local`）。
- **状态**（`backupHealth`）：脚本自己的记录之外，也看「每小时快照」那条定时的运行记录，没跑起来、被半路收掉的算失败；两天没拍成一张的标「很久没拍」。
- **恢复**：`snapshot.mjs restore <目标目录> [--at "YYYY-MM-DD HH:mm" | --latest] [--repo <文件夹>] [路径…]`；给用户照做的步骤在 `INSTALL.md`「从备份恢复」。最新一张的文件数不到前面某张的一半时（新装的电脑刚拍了空的）停下，给出该用的 `--at`；一处数据坏了接着恢复别处，最后列出没恢复全的；按路径取回一个目录（找最近一张有它的）：`snapshot.mjs pull <目标目录> <候选路径…>`。
- **误带了钥匙**：`snapshot.mjs find <模式>…` 查出在哪几张里，`snapshot.mjs scrub <模式>…` 从所有快照里剔掉（删了就恢复不回来）。
- **换电脑**：拉取总仓库，照公开版根目录的 `INSTALL.md`「从备份恢复」（私有仓库里在 `platform/oss/root/`）做（`snapshot.mjs restore` 先恢复到空的临时目录，停服务后拷回 `chats/` 和 Agent 设置，照清单重新填密钥）；工具照 `node platform/bin/tools.mjs` 装回，钥匙和登录在「设置 › 连接」重新授权。

相关测试：`backup-target`、`snapshot`、`agent-config`、`ui-settings`。
