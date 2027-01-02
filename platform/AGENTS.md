# CatBox 平台工作约定

CatBox 是薄平台层：干活的是各家 Agent 命令行（Claude / Codex / Antigravity，或任何 ACP Agent），平台只管对话列表、会话切换、外壳界面、服务与定时。全局规矩见上级 `~/CatBox/AGENTS.md`，此处不重复。

本文件只放每次改平台都要知道的；只在改某一块时才用到的在 `docs/`，**动手改那一块之前必须先读对应的一份**。路径没写全的都相对 `platform/`。加规矩：写进对应的一份，一条只写一处，本文件只留底线；新加一份就在下表加一行（`test/platform-docs.test.mjs` 拦没入口的、指向不存在的，以及本文件和总目录 `AGENTS.md` 超过 16 KB 的）。

## 按需读的细则

| 改这些之前必须读 | 文件 |
|---|---|
| 接口和响应头、外网口、网页和路径、钥匙、无痕对话、删文件、起停进程、起 Agent | [docs/security.md](docs/security.md) |
| 平台页、模板页、对话里的网页：语言、深浅色、加载动画、手机布局、空白默认态 | [docs/pages.md](docs/pages.md) |
| 实时推送、数据事件、共用的长连接 | [docs/events.md](docs/events.md) |
| 平台自己存的文件放哪、搬数据 | [docs/data.md](docs/data.md) |
| 起命令、路径、PowerShell、Python 等系统差别 | [docs/cross-platform.md](docs/cross-platform.md) |
| 外壳、右栏页面、对话页、左栏、「系统」页签；页面要跟外壳通消息（弹窗、全屏、返回、停画） | [docs/ui.md](docs/ui.md) |
| 安卓外壳、原生桥、手机通知、浮窗提词、选文件与存文件、App 更新 | [docs/android.md](docs/android.md) |
| 离线缓存、连没连上的判定、离线写稿与合并 | [docs/offline.md](docs/offline.md) |
| 桌面外壳与打包、多台电脑切换、配对设备、网页版 | [docs/desktop.md](docs/desktop.md) |
| 服务起停、退出收工、重启后接上、崩溃自愈、猫窝自更新 | [docs/lifecycle.md](docs/lifecycle.md) |
| Agent 会话、换模型和 Agent、额度、热重载、跨对话协作 | [docs/agents.md](docs/agents.md) |
| 临时进程、按需服务、按钮任务、定时任务、维护服务、出错上报与留痕 | [docs/background.md](docs/background.md) |
| 资源锁：屏幕、主浏览器、Windows 实机、手机和模拟器（用到它们之前也要读） | [docs/locks.md](docs/locks.md) |
| 对话树、`chat.json`、移动、归档、聊天记录档案 | [docs/chats.md](docs/chats.md) |
| 模板与 `template.json`、模板和技能的 `SKILL.md` 怎么写、模板服务和端口、图标、`compat/` | [docs/templates.md](docs/templates.md) |
| 模板页面上用户能自己挑的卡片和功能包（自带后台接口、服务、定时的） | [docs/cards.md](docs/cards.md) |
| 账号连接、Gmail、外部工具清单、共享浏览器 | [docs/connections.md](docs/connections.md) |
| 备份、快照、恢复、换电脑 | [docs/backup.md](docs/backup.md) |
| 测试脚本、测试记录、试用版、「开发 › 代码」的测试框 | [docs/testing.md](docs/testing.md) |
| 导出、上线公开版、「发布」页 | [docs/release.md](docs/release.md) |

## 安全底线

每条的做法和例外见 [docs/security.md](docs/security.md)，改到相关的先读。

- **谁能进来**：本机服务只听 `127.0.0.1`；外网口 4502 按需开，没配对的设备一律挡住，配过对的跟本机权限一样。会改东西的接口要带 `X-Catbox: 1`；回应都不许别的网站嵌，自己写 `Content-Security-Policy` 的要带上 `frame-ancestors`。
- **外来的内容**：对话目录里没在 `tabs` 声明的网页、上传和抓来的文件，不在平台同源里跑脚本；外面来的路径碰文件系统（`stat`、`realpath` 也算）之前先过 `strayNetPath`。
- **钥匙和个人信息**：钥匙、登录态、会话编号、设备配对只放 `runtime/`，不进快照、不进 Git；新加要备的 Agent 设置文件要登记。反馈问题只在本机拼草稿、抹个人信息，由用户自己提交。
- **无痕对话**（`hidden: true`）：不进快照、归档、设备缓存、日志和跨对话列表，按对话记的清单另存 `runtime/`；彻底删除立刻抹干净。新加按对话记的数据、存到设备上的东西，都要想到它。
- **删文件**：用户自己指定的外部目录、跟别的对话共用的目录只摘出列表、不删；归档、存手机、自更新、离线合并先留原件，成了才换。
- **收进程**用 `killTree` 整棵收，按存下的进程号收之前先用 `sameProc` 核对；重启模板服务用 `node platform/bin/svc-restart.mjs <端口|服务名>`，不许 `lsof` 接 `kill`（会误杀外壳）。平台命令一律认 `--help`。
- **平台不替用户叫 Agent**：平台自己发现的问题只发通知、记进「待办」，用户点了或打开了「出错自动排查」才发给 Agent；新加发话给对话、直接问 Agent 的调用点在 `test/repo-rules.test.mjs` 登记。
- **试用版的 Agent 不碰账户**：账户级连接器和云端能力一律断开（`lib/agent-isolate.mjs`），关不掉的只用假 Agent；新接 Agent 或起 Agent 的新路径要经 `spawnCommand` 并登记。

## 平台规矩

- 界面不写操作说明或状态解释的小字；新加中文界面文案同步补进 `web/i18n.js`（用户内容元素标 `translate="no"`）。
- 没有全局默认 Agent：用哪个 Agent、模型、强度只记在各段对话上。待办、定时、跨对话和平台代某段对话发起的调用一律用那段的；新加要叫 Agent 的功能先说清替哪段对话叫（`chats.ownAgent`）。
- **先问再收**：平台自己发起的收和重起对话，一律先问 `GET /api/chat/waiting`，这段还在后台等着就先不动，等完了再做。
- 后台一直跑的一律经 `bin/catbox-run.mjs`，要跨过对话收掉还活着的长任务也是。
- **后台出错不许静悄悄**：没人在旁边看着时出的问题一律经 `alerts.report` 告诉用户，新加的后台活照此接上；脚本出错要让退出码不是 0，别只写日志照样算成功。
- 数据变动经 `GET /api/events` 推送、局部热更新，不做轮询；全站只有这一条长连接，新加要实时推送的加事件种类，不另开；只读接口不发事件。见 [docs/events.md](docs/events.md)。

## 数据放哪

三层划分见总目录「数据三层」。用户自己选的设置和不可再生的放 `chats/.catbox/`（`core/personal.mjs`，新加的登记进 `SETTINGS`），运行态放 `~/CatBox/runtime/`，`platform/` 只放程序。搬数据的升级要能退回旧版再升回来不丢。逐个文件见 [docs/data.md](docs/data.md)。

## 跨系统

Mac / Linux / Windows 都要能用（`test/portable.test.mjs`、`test/os.test.mjs` 拦），写法和常见坑见 [docs/cross-platform.md](docs/cross-platform.md)。

- 先找几边都能跑的同一套办法；实在没有才分叉，只写在兼容层：平台用 `lib/os.mjs`，模板和技能用同步进自己目录的 `portable.mjs`（源头 `lib/portable.mjs`，改了跑 `node platform/bin/portable-sync.mjs`），桌面外壳用 `app/os-shell.mjs`。
- 路径用 `path.join`，内容比较不靠换行，子进程输出按 UTF-8 读，PowerShell 走 `psArgs`、`ps1File`；只在 Windows 上暴露的问题在 `test/windows-only.test.mjs` 造出来。

## 测试

- 测试不靠定时：只等条件（页面状态、接口回应、事件、文件出现），不等时间；定时器驱动的代码注入假时钟或可控调度；「确认某事没发生」要等一个确定的信号再断言。超时只做失败兜底，撞上超时就是 bug，当场修；测完自己开的服务、子进程、定时器、连接都要收掉（`test/no-fixed-sleep.test.mjs` 拦按毫秒数的等待（轮询把等待和条件写在同一行循环里的除外）、吞掉错误又没写 `timeout` 的点击和等待，以及有根收尾钩子的文件里写在第一条测试之后的顶层 `await`）。
- 修 bug 要有测试覆盖：已有测试拦不住就补一个（界面行为用无头浏览器写，共用 `test/_browser.mjs`），确认撤掉修复时它会失败；实在没法自动测的，在提交说明里写清楚怎么手动验证的。
- **测试分四类**，每类一个技能写怎么跑、出了问题怎么办（`skills/catbox-test-commit`、`catbox-test-push`、`catbox-test-optimize`、`catbox-test-user`；这几个和 `catbox-triage`、`catbox-restart` 不随公开版发布，没有就照本文件和 `docs/testing.md` 做）：
  1. **提交**（`npm test`）：改完必跑，合回时 `worktree-done.mjs` 也会补跑没测过的。工作树里只跑这次改动碰到的，整档由推送前那次兜底。只测重要的，平台核心那批（`test/*.test.mjs`）两分钟以内；超过 130 秒就当场优化到 120 秒以下：把慢的改快，或把不重要的挪进 `*.push.test.mjs`，降档写进提交说明。手动跑只跑改到的那边；合回时按引用关系补跑，见 [docs/testing.md](docs/testing.md)。
  2. **推送**（`npm run test:push`）：提交档加全部 `*.push.test.mjs`、各模板的推送档和 Windows 实机，推私有总仓库前钩子自动跑，没过不让推；不设时长上限，不自动优化。
  3. **优化**、4. **模拟**：用户叫起才跑的 Agent 活，不自动跑；不用拍板的确定问题当场修掉合回，只有要用户拍板或客观解决不了的才照 `skills/catbox-triage` 记待议。优化做完就停；模拟一直跑，到用户喊停或叫起时说的停止条件到了才停。

  另有**导出**档：每次导出公开仓库就跑，全过才能上线，见 `docs/release.md`。

## 开发、试用与上线

正式版固定运行在 `~/CatBox/platform/`（`main` 分支，端口 4500/4501），严禁直接在正式版上试改：

1. 在 `~/CatBox` 开工作树：`git worktree add .worktrees/<名> -b <名>`。
2. 测试、调试一律在自动测试的临时目录或试用版里做，不在正式版里建、改、删对话或发消息；实在只能在正式版上测的，先说清会动什么，用完还原。从快到慢，前一步过了才做下一步：
   - 跑这次改动相关的测试文件（平台的 `node bin/test.mjs <文件…>`，模板的 `node bin/test.mjs --template <名> <绝对路径…>`）。
   - 在工作树 `platform/` 跑 `node bin/staging.mjs` 起一套试用版走一遍；改到界面、外壳（`web/`、`tabs/`、`lib/agent/chat.*`、`app/`、`android/`）或真实服务链路的，必须在这里后台静默 E2E 验过再合，用完 `stop`。Agent 默认是假的；参数、复制真数据、试 Mac 壳和手机见 [docs/testing.md](docs/testing.md)「试用版」。
3. `npm test` 与 E2E 通过后提交，跑 `node ~/CatBox/platform/bin/worktree-done.mjs <名>`：合回 `main`（`main` 有新提交且无冲突时自动 `rebase`，不重跑已跑过的提交档；有冲突才停下解冲突重测）、停这份试用版连同外壳、收掉还在工作树里跑的进程、删工作树与分支。
4. 合回后马上照 `worktree-done.mjs` 最后写明的那条让正式版生效（细则见 [docs/lifecycle.md](docs/lifecycle.md)「合回后让正式版生效」）：`web/`、`tabs/`、对话页前端不用重启；`server.mjs`、`core/`、`lib/` 跑 `scripts/start.sh main`（不断对话）；对话服务那边跑 `scripts/start.sh all --wait`（会收掉在线对话）；`app/`、标志跑 `node scripts/build-app.mjs`，再请用户退出重开。

## 目录速查

| 路径 | 职责 |
|---|---|
| `server.mjs` / `lib/server.mjs` | 主服务：本机 `127.0.0.1:4500`，外网配对设备 `https://<主机>:4502`（HTTP/2，兼容 HTTP/1.1；含 `/svc/<端口>/` 同源反代） |
| `chat-server.mjs` | 独立对话服务（`4501`，仅本机），经主服务 `/term/` 转发 |
| `lib/` | 平台无对话耦合层：`agent/`（驱动、会话、交接、换 Agent、额度、对话页）、`term/`、跨系统兼容层、外网口、配对、反代 |
| `core/` | 平台功能，一个文件管一件事，用途写在各文件头一行。常用的：`tree.mjs`（对话树与模板加载）、`chats.mjs`（会话）、`relay.mjs`（跨对话）、`activity.mjs`（忙与等待的唯一来源）、`waiting.mjs`（后台等待）、`events.mjs`、`schedules.mjs`、`procs.mjs`（按需服务）、`runs.mjs`（临时进程）、`alerts.mjs`、`notices.mjs`、`locks.mjs`、`personal.mjs`、`tokens.mjs`（SQLite 用量库）、`ui-watch.mjs`（静态页监测）、`dev.mjs`（「待办」「开发」页的数据） |
| `web/` & `tabs/` | 外壳页（`shell.*`、`i18n.js`、`logo.svg`）与「系统」各页签（`settings/`、`context/`、`tokens/`、`inventory/`、`dev/`），以及归档（`trash/`）、等服务（`wait/`）、看文件（`file/`）、缺工具（`need/`）、反馈问题（`feedback/`）、离线写稿与合稿（`write/`） |
| `app/` & `android/` | 桌面 Electron 外壳（Mac、Windows 共用）与 Android 原生 WebView 外壳（`scripts/build-android.sh`） |
| `bin/` | 命令行：`catbox-run.mjs`（起后台进程的唯一入口）、`lock.mjs`（独占一个资源跑一条命令）、`staging.mjs`（试用版）、`worktree-done.mjs`（工作树收工）、`start.mjs` / `down.mjs`（起停）、`setup.mjs`、`snapshot.mjs`（快照与恢复）、`tools.mjs`（外部工具）、`test-log.mjs`（优化、模拟的进度记录）、`retro.mjs`（推送、上线后的复盘数据）等 |
| `scripts/` | `start.sh`、`staging.sh`（Mac 入口）、`reopen-app.sh`、`build-app.mjs`、`build-android.sh`、`export-oss.sh` |
| `docs/` | 按需读的细则，见上表 |
