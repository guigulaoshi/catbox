# CatBox 平台工作约定

CatBox 是薄平台层：干活的是各家 Agent 命令行（Claude / Codex / Antigravity，或任何 ACP Agent），平台只管对话列表、会话切换、外壳界面、服务与定时。全局规矩见上级 `~/CatBox/AGENTS.md`，此处不重复。

本文件只放每次改平台都要知道的；只在改某一块时才用到的在 `docs/`，**动手改那一块之前必须先读对应的一份**。路径没写全的都相对 `platform/`。加规矩：安全类写进本文件，别的写进对应的一份，一条只写一处；新加一份就在下表加一行（`test/platform-docs.test.mjs` 拦没入口的、指向不存在的和本文件超过 35 KB 的）。

## 按需读的细则

| 改这些之前必须读 | 文件 |
|---|---|
| 外壳、右栏页面、对话页、左栏、「系统」页签；页面要跟外壳通消息（弹窗、全屏、返回、停画） | [docs/ui.md](docs/ui.md) |
| 安卓外壳、原生桥、手机通知、浮窗提词、选文件与存文件、App 更新 | [docs/android.md](docs/android.md) |
| 离线缓存、连没连上的判定、离线写稿与合并 | [docs/offline.md](docs/offline.md) |
| 桌面外壳与打包、多台电脑切换、配对设备、网页版 | [docs/desktop.md](docs/desktop.md) |
| 服务起停、退出收工、重启后接上、崩溃自愈、猫窝自更新 | [docs/lifecycle.md](docs/lifecycle.md) |
| Agent 会话、换模型和 Agent、额度、热重载、跨对话协作 | [docs/agents.md](docs/agents.md) |
| 临时进程、按需服务、按钮任务、定时任务、维护服务、出错上报与留痕 | [docs/background.md](docs/background.md) |
| 资源锁：屏幕、主浏览器、Windows 实机、手机和模拟器（用到它们之前也要读） | [docs/locks.md](docs/locks.md) |
| 对话树、`chat.json`、移动、归档、聊天记录档案 | [docs/chats.md](docs/chats.md) |
| 模板与 `template.json`、模板服务和端口、图标、`compat/` | [docs/templates.md](docs/templates.md) |
| 模板页面上用户能自己挑的卡片和功能包（自带后台接口、服务、定时的） | [docs/cards.md](docs/cards.md) |
| 账号连接、Gmail、外部工具清单、共享浏览器 | [docs/connections.md](docs/connections.md) |
| 备份、快照、恢复、换电脑 | [docs/backup.md](docs/backup.md) |
| 测试脚本、测试记录、「开发 › 代码」的测试框 | [docs/testing.md](docs/testing.md) |
| 导出、上线公开版、「发布」页 | [docs/release.md](docs/release.md) |

## 安全底线

**谁能进来**

- 本机服务只听 `127.0.0.1`。外网口 4502 按需开（`lib/site-gate.mjs`）：有配过对的设备、开着网页版、有没过期的配对码，或刚移除过设备（再留 10 分钟，让那台看到要重新配对）才监听，都没有就关。
- 配过对的设备（手机、平板、网页版登录的浏览器）跟本机权限一样，没配对的一律挡住；只有 Google 授权要在电脑上点。没配对的请求内容最多收 4 KB、15 秒。配对码、网页版密码按对方的地址限次（`lib/devices.mjs`）：同一个地址配对码错 10 次、密码错 5 次先挡 1 分钟，手上的码和配对地址不作废；全部地址加起来错得太多时一个个慢慢看，不锁别人。
- 令牌、代发请求和会改东西的接口要带本机请求标记（`X-Catbox: 1`）。
- 平台发的回应默认都带 `frame-ancestors`（`lib/csp.mjs`，在 `lib/server.mjs` 入口统一加），不许别的网站嵌：接口自己写 `Content-Security-Policy` 会盖掉默认的，要把 `frame-ancestors` 一起写上；模板的服务在 CatBox 里跑（环境里有 `CATBOX_CODE`）也一样加；`/svc/`、`/term/` 转发的回应没带的由转发补上。模板服务页和对话页跟平台同源，权限等同本机。例外只有 `/svc/<端口>/vibecut/graphic/<64 位口令>/…`（HTML 动画的隔离框带不了登录 Cookie）：没配对的也转发，口令由剪辑服务现生成，只换得到那一个动画包（`lib/svc-proxy.mjs` 的 `ticketed`）。
- 安卓原生桥除 `app.info`、`notify.state`、`web.debugGet`、`update.state`、`permission.check`、`ui.setTheme` 外的方法都要带配对钥匙，跨源的框拿不到；提词只认同源框。App 更新包校验 SHA-256 与包名一致才装。

**外来的内容**

- 对话目录里的网页（`core/out-pages.mjs`）：平台自己的、各页声明的生成页面（模板 `tabs` 的 `file`、对话 `chat.json` 的 `tabs`，连同它同文件夹里的；声明的文件就在对话目录最上层时只认它自己）照常在右栏、弹窗里同源显示；其余 HTML 只在系统外部浏览器里开。服务端把 `/raw/` 上的这类网页转到一次性地址 `/page/<票>/…`（认票不认设备，12 小时作废，只给同文件夹里网页用得上的几类文件），带 CSP sandbox（没有 `allow-same-origin`），框里请求的只回提示页。生成的页面要读平台接口、用本机存储的，必须在 `tabs` 里声明。
- 外面来的文件（上传的附件、浏览器抓的、聊天记录里存的）直接打开时不跑脚本。
- 外面来的路径（请求参数、消息里的图和链接、命令输出里写的文件）碰文件系统之前先过 `strayNetPath`（`stat`、`realpath` 也算碰）：Windows 上看一眼 `\\主机\共享` 就会去连那台主机、可能交出登录凭据。先查权限再碰文件挡不住，因为查权限要先 `realpath`；用户登记过的目录作 `roots` 传进去，在里面的放行。

**钥匙和个人信息**

- 钥匙、登录态、会话编号、设备配对和运行状态只放 `runtime/`，不跟用户的设置写在同一个文件里。
- 快照里不许有密钥：Agent 设置文件（用户目录下的、平台的 `agents.json`、各对话和项目自己的 `.mcp.json` 等）里写着密钥的，原件不动也不进快照，改备一份抹掉密钥、拿掉无痕对话条目的拷贝；读不懂的那份不备并报出来。新加要备的 Agent 设置文件登记进 `core/snapshot-plan.mjs` 的 `AGENT_FILES` 或 `core/agent-config.mjs` 的 `LOCAL_CONFIGS`。
- `~/.claude`、`~/.codex` 下的东西一律经 `lib/agent/dirs.mjs` 取（认 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`）；起 Agent 时的环境变量由 `lib/login-env.mjs` 定：会话变量（`sessionVar`）始终去掉，登录配置变量（`loginVar`）只在命令行没有订阅登录时带上。起 Claude 的地方都经它；自媒体模板（`templates/media/media/platform/agent/login-env.mjs`）带一份相同的拷贝。
- 反馈问题（「设置 › 通用 › 提示提交问题」默认开，关掉后开场说明不叫 Agent 附、对话页连以前的一起藏掉；Agent 照开场说明附的 `catbox-issue` 卡片：能在本地修的修好了才附，修不了的直接附；还有「设置 › 通用 › 反馈问题」，同一个预览页 `tabs/feedback/`）：草稿在本机拼、本机抹个人信息（`core/feedback.mjs` 的 `scrub`，新增会带个人信息的字段要接进去），平台只用系统浏览器打开预填好的公开 issue 网址，不带令牌、不代为提交。

**无痕对话**（`chat.json` 写 `hidden: true`，目录根写 `.catbox-nobackup`，下级自动继承；新建时勾选，左栏底部与 `⌘⇧H` 一键显隐）

- 不进快照和本地备份统计、不进归档；起 Claude 时关掉它的自动记忆。
- 不往设备上存：不预取，页面、接口、说过的话都不存，汇总接口里属于它的几条剔掉再存，草稿只放 `sessionStorage`。
- 会进快照、又按对话记名字、编号或路径的清单，无痕的一律另存到 `runtime/`，读出来是一份、顺序不变：顶层条目和置顶在 `hidden-roots.json`、`hidden-pins.json`，下级的按上级的 `uid` 在 `hidden-children.json`，选的模型在 `hidden-chat-models.json`（`core/private-list.mjs`，新加这类清单照此接上）。
- 跨对话协作里不列出、按名字也找不到，只有写准确编号才能读、能发。
- 手机藏起了无痕对话时（cookie `catbox_nohidden`）照样提醒、图标点照亮，只写「无痕对话」，不带名字、编号、正文和在做什么；编号换成别名 `aliasOf`，点进去打开那一段，左栏仍旧藏着。
- 「彻底删除」立刻永久抹除目录、会话、定时结果、上传附件与本地缓存，用量只留总数；各家 Agent 自己存的会话记录按这段用过的编号一起删，别的对话（含归档的）还在用的编号不删，试用版和另起的实例不碰。

**删文件**

- 彻底删除时，用户自己指定的外部目录（含新建下级时名字正好对上、里面已有东西的外部目录）和跟别的对话共用的目录留着、只从列表摘出，套在要删的外部目录里面的绕开；CatBox 自己建的照删，包括总目录外的上级下面新建的、按 `chat.json` 自动认出来的无痕下级，删留着目录的上级时它们也一起删；对话目录本身是软链的只删链接。是不是同一个目录按真实路径认（软链、大小写）；确认框写明目录留不留（`core/tree.mjs` 的 `takesDir`、`purgeDirs`，`/api/tree` 的 `outside`、`inner`）。
- 归档、存到手机、自更新、离线合并都不丢用户的东西：先留原件，成了才换，不行就回到原样。

**进程和 Agent**

- 执行权限：默认全部自动放行；勾了「每步先问」的，Claude 和 ACP Agent 每步都问，Codex 用 `on-request`、只在越界（改工作目录以外的文件、联网）时问，设置页和安全说明照这个写。
- 更新猫窝起的 Agent（`core/upgrade.mjs`）没有人在旁边，自动放行、不逐步问，点「更新」前在界面上写明由谁来做；Claude、Codex 断开账户级连接器和云端能力，Antigravity 断不开；勾了「每步先问」的不起 Agent，走脚本。
- 收进程一律用 `killTree` 整棵收（只杀外层，真跑命令的子进程会留着空转；测试收尾同样）；按存下来的进程号收之前先用 `core/proc-id.mjs` 的 `sameProc` 核对是不是当初那个（存号时一并存起始时间），进程号会被系统复用。Windows 上要确认收干净的用 `endTreeWin`（照进程表定名单，收完再对一遍，后冒出来的子进程也收；名单外的不碰）；不从 `taskkill` 的输出里认进程号，它把上级的号也写在里面。
- Windows 上有进程的工作目录停在里面的目录改不了名、挪不走：要挪对话目录前先 `procs.unpin(目录)`，挪完（没挪成也一样）调它交回的函数把服务起回来。
- 平台命令一律认 `--help`：只打文件开头的用法，什么都不做。新加的命令第一个 import 写 `import '../lib/help.mjs';`，或自己处理（`test/bin-help.test.mjs` 拦着）。
- 重启模板服务用 `node platform/bin/svc-restart.mjs <端口|服务名>`，严禁手写 `lsof -ti tcp:<端口>` 直接 `kill`（会误杀连着该端口的 CatBox 外壳网络进程）。
- **平台不替用户叫 Agent**：没人点的时候，平台发现的问题（崩溃、起不来、后台出错、授权失效）一律不发给 Agent，只发通知、记进「待办」页，由用户点「让 Agent 排查」；「设置 › Agent › 出错自动排查」（`agents.json` 的 `autoCheck`，默认关，只认 `true`）打开了才自动发。新加的自动检查、自动修复照此接 `alerts.report`，不自己调 `agent/send`。用户自己交代过的事不算：定时任务、额度恢复后接着做、重启后接上被打断的活、后台任务做完没续跑时叫醒、离线稿两边改了同一句时交给 Agent 合并。新加发话给对话或直接问 Agent 的调用点要在 `test/repo-rules.test.mjs` 登记。
- 试用版走 `bin/staging.mjs` 起：记在起它的对话名下，由平台收。没走它、直接带 `CATBOX_STAGING=1` 起的，和测试掐断留下的，一小时没人用自己退（`CATBOX_STAGING_IDLE_MIN` 可改），数据目录没了马上退（`lib/isolate.mjs`）。
- 试用版（和从它里面起的进程）起任何 Agent 都断开账户级连接器与云端能力（`lib/agent-isolate.mjs`）：Claude 关 claude.ai 连接器、MCP 配置、Chrome、云端定时；Codex 关 apps、plugins、浏览器与电脑操控、自己配的 MCP 服务；确认不了能关掉的（Antigravity、Goose、CodeBuddy 等）不起，只用假 Agent。新接一种 Agent 或起 Agent 的新路径要经 `spawnCommand` 并在这里登记。验证只读进程参数、环境和可用工具清单，不实际调用发信、建任务类工具。

相关测试：`out-pages`、`ui-out-pages`、`net-path`、`security-isolation`、`site-gate`、`agent-config`、`feedback`、`ui-feedback`、`hidden-mode`、`private-list`、`ui-incognito`、`purge-outside`、`purge-files`、`problem-items`、`ask-verdict`、`staging`、`data-tiers`、`chat-models`。

## 平台规矩

- 界面不写操作说明或状态解释的小字；新加中文界面文案同步补进 `web/i18n.js`（用户内容元素标 `translate="no"`）。
- 没有全局默认 Agent：用哪个 Agent、模型、强度只记在各段对话上。待办、定时、跨对话和平台代某段对话发起的调用一律用那段的；新加要叫 Agent 的功能先说清替哪段对话叫（`chats.ownAgent`）。
- **先问再收**：平台自己发起的收和重起对话，一律先问 `GET /api/chat/waiting`，这段还在后台等着就先不动，等完了再做。
- 后台一直跑的一律经 `bin/catbox-run.mjs`，要跨过对话收掉还活着的长任务也是。
- **后台出错不许静悄悄**：没人在旁边看着时出的问题一律经 `alerts.report` 告诉用户，新加的后台活照此接上；脚本出错要让退出码不是 0，别只写日志照样算成功。
- 数据类变动（待办、测试、提交、服务、设备、定时、技能等）经 `GET /api/events`（SSE）+ 局部 AJAX 原地热更新，不做轮询（外壳隔 30 秒兜底取一次左栏；看正在跑的东西的实时输出可以隔几秒取）；前端页面代码更新才走右上角手动刷新按钮。汇总下级对话数据的页面听外壳广播的 `chats`（对话归档、恢复、移动、改名、新建后才发，`web/shell.js` 的 `tellShape`）整份重取；`tree` 事件忙闲一变就发，不拿它重取。
- 只有数据真变了才发事件：只读接口（连带的顺手检查也算）一律不发，否则页面收到就取、取了又发，成死循环；页面收到事件重画要排队，不同时画两遍。事件总线兜底：同一种 1 秒超过 10 次合成每秒一次，主服务日志记「事件风暴」。

## 数据放哪

三层划分见总规范「数据三层」。平台自己的落点：

- **个人数据** `chats/.catbox/`（`core/personal.mjs`，随快照走）：对话清单 `roots.json`；用户自己选的设置（`SETTINGS`：皮肤和界面语言 `theme.json`、Agent 设置 `agents.json`、置顶 `pins.json`）；每段对话选的 Agent、模型强度、生图用哪家 `chat-models.json`；归档 `archived/`；已没了的对话的聊天记录 `history/`；备份设置与统计 `backup.json`、`backup-stats.json`；新手引导状态 `start.json`；抹密钥后的 Agent 设置 `agent-config/`。新加用户自己选的设置写进这里并登记进 `SETTINGS`。
- **运行态** `~/CatBox/runtime/`：`chats.json`（会话编号等；里面另留一份选的模型只为退回旧版能用）、`devices.json`、`hidden-*.json`、`procs.json`、`seen.json`、`uids.json`（对话的 uid 在哪个目录）、`before-uid/`、`catbox.sqlite3`、`logs/`、`schedules/`、`handoffs/`、`uploads/`、`browser-output/`。
- `platform/` 只放程序；猫窝自己的对话数据在 `chats/猫窝/`。
- 搬数据的升级要能退回旧版再升回来不丢（老名字、老位置起来时自动搬，搬过留标记如 `settings-moved.json`，旧版那阵子改的并进来）；端口上已有一份主服务时不搬。试用版和测试的个人数据目录跟着 `CATBOX_HOME`。

## 跨系统

Mac / Linux / Windows 都要能用（`test/portable.test.mjs`、`test/os.test.mjs` 拦）。

- 先找几边都能跑的同一套办法；实在没有才按系统分叉，分叉只写在兼容层，各系统的那几行放在一起。查系统信息的命令（进程表、端口）慢且会超时：拿空了当「不知道」不当「没有」，一轮里共用一份，别反复起。
- 兼容层分两层：`lib/portable.mjs` 不依赖仓库里任何文件，管是不是 Windows（`IS_WIN`）、PATH 叫什么（`pathKey`）、补 PATH（`withPath`）、找命令（`which`）、拆一行命令（`splitCommand`）、起命令（`command`：npm 装的 `.cmd` 直接起它背后的程序，参数原样；认不出的（`npm`、`npx`、手写的批处理）经 `cmd.exe` 起，带 `& | < > ^ % "` 的参数直接报错）、起 Python（`python`、`venvPython`）；`lib/os.mjs` 在它之上管跑 shell 命令（Windows 用 Git bash）、收进程树、查端口、系统通知、软链目录、插电不睡。平台代码调 `lib/os.mjs`，别处不直接写 `/bin/zsh`、`lsof`、`ps`、`osascript`、`process.kill(-pid)`；桌面外壳自己的系统差别只在 `app/os-shell.mjs`。
- 模板和技能要导成独立仓库，不能引用平台：用拷进自己目录的那份 `portable.mjs`（位置登记在 `lib/portable.json`，改了源头跑 `node platform/bin/portable-sync.mjs`；拷贝跟源头不一样、拷了没人 import 都会被测试拦）。进平台仓库的新模板要用先加进清单再同步（只给自己用的照 `docs/templates.md`「从零做一个」自己拷），不用了就从清单去掉并删拷贝。缺的系统差别先加进 `lib/portable.mjs` 再用，不在模板里另写一份。
- 写代码和测试时：
  - 拼路径用 `path.join`，比路径先统一分隔符；认真实路径用 `realpathSync.native` 或 `fs/promises` 的 `realpath`（不带 `native` 的不展开 Windows 的 8.3 短名；只有拿 `process.argv[1]` 判断入口的除外）。
  - 文件内容比较不靠换行（Windows 的 Git 签出成 CRLF；测试建的仓库要比内容就设 `core.autocrlf=false`）；子进程输出按 UTF-8 读（Python 照 `test/python-utf8.test.mjs` 的写法）。
  - `package.json` 的脚本不用 `$(…)`、管道接 `grep`、`rm -rf` 这类只有 Unix shell 认的写法（要挑文件写成 Node 小脚本）；`node --test` 都带 `--test-timeout`，也不只给目录（Node 22 不认）；只支持某些系统的包在 `package.json` 写 `os`。
  - 测试缺工具（浏览器、Python 库、ffmpeg）要跳过并写明原因，不能卡住：起了本地服务再起浏览器失败时先关服务。
- PowerShell 一律 UTF-8：起命令用 `psArgs(脚本)`，不拼 `-Command "…"`（外面再套一层 shell 会先把 `$变量` 展开掉）；落成 `.ps1` 用 `ps1File(脚本)`，`param(…)` 留在第一句；PowerShell 5.1 里不用 `>`、`*>` 写文件（写出来是 UTF-16），用 `Out-File -Encoding utf8`。
- 只在 Windows 上才暴露的问题：在 `test/windows-only.test.mjs` 照原样造出那个场景，别的系统跳过；新加的先在实机上确认旧代码会挂、新代码能过。推送和导出自动在 Windows 实机上跑，中途要单独验跑 `node platform/bin/win-check.mjs <仓库目录...>`；GitHub 的 Windows CI 只跑一部分、没有浏览器，不能代替实机。

## 测试

- 测试不靠定时：只等条件（页面状态、接口回应、事件、文件出现），不等时间；定时器驱动的代码注入假时钟或可控调度；「确认某事没发生」要等一个确定的信号再断言。超时只做失败兜底，撞上超时就是 bug，当场修；测完自己开的服务、子进程、定时器、连接都要收掉（`test/no-fixed-sleep.test.mjs` 拦按毫秒数的等待（轮询把等待和条件写在同一行循环里的除外）、吞掉错误又没写 `timeout` 的点击和等待，以及有根收尾钩子的文件里写在第一条测试之后的顶层 `await`）。
- 修 bug 要有测试覆盖：已有测试拦不住就补一个（界面行为用无头浏览器写，共用 `test/_browser.mjs`），确认撤掉修复时它会失败；实在没法自动测的，在提交说明里写清楚怎么手动验证的。
- **测试分四类**，每类一个技能写怎么跑、出了问题怎么办（`skills/catbox-test-commit`、`catbox-test-push`、`catbox-test-optimize`、`catbox-test-user`；这几个和 `catbox-triage`、`catbox-restart` 不随公开版发布，没有就照本文件和 `docs/testing.md` 做）：
  1. **提交**（`npm test`）：改完必跑，合回时 `worktree-done.mjs` 也会补跑没测过的。只测重要的，平台核心那批（`test/*.test.mjs`）两分钟以内；超过 130 秒就当场优化到 120 秒以下：把慢的改快，或把不重要的挪进 `*.push.test.mjs`，降档写进提交说明。手动跑只跑改到的那边；合回时按引用关系补跑，见 [docs/testing.md](docs/testing.md)。
  2. **推送**（`npm run test:push`）：提交档加全部 `*.push.test.mjs`、各模板的推送档和 Windows 实机，推私有总仓库前钩子自动跑，没过不让推；不设时长上限，不自动优化。
  3. **优化**、4. **模拟**：用户叫起才跑的 Agent 活，不自动跑；不用拍板的确定问题当场修掉合回，只有要用户拍板或客观解决不了的才照 `skills/catbox-triage` 记待议。优化做完就停；模拟一直跑，到用户喊停或叫起时说的停止条件到了才停。

  另有**导出**档：每次导出公开仓库就跑，全过才能上线，见 `docs/release.md`。

## 开发、试用与上线

正式版固定运行在 `~/CatBox/platform/`（`main` 分支，端口 4500/4501），严禁直接在正式版上试改：

1. 在 `~/CatBox` 开工作树：`git worktree add .worktrees/<名> -b <名>`。
2. 测试、调试一律在自动测试的临时目录或试用版里做，不在正式版里建、改、删对话或发消息；实在只能在正式版上测的，先说清会动什么，用完还原。从快到慢，前一步过了才做下一步：
   - 跑这次改动相关的测试文件（平台的 `node bin/test.mjs <文件…>`，模板的 `node bin/test.mjs --template <名> <绝对路径…>`）。
   - 在工作树 `platform/` 跑 `node bin/staging.mjs` 起一套试用版走一遍；改到界面、外壳（`web/`、`tabs/`、`lib/agent/chat.*`、`app/`、`android/`）或真实服务链路的，必须在这里后台静默 E2E 验过再合。对话、数据、端口全是临时的，放好各种状态的示例；Agent 默认是假的（`bin/fake-agent`，话里写「慢 / 问 / 错」演忙、等回答、出错），真要真 Agent 加 `--real-agent`（花额度）；只在真数据上才出现的问题用 `--copy <对话编号>` 复制进来查，只读原件；只换代码重启加 `--keep`。每个工作树各一套，端口从 4510 起找空的，`info` 给地址；记在起它的对话名下，对话闲 15 分钟平台自动收，用完 `stop`（连数据一起删）。要试 Mac 壳跑 `scripts/staging.sh shell`（默认无头，看窗口加 `CATBOX_HEADLESS=0`），不要自己起 Electron。
   - 改到手机的，在模拟器或真手机上装「猫窝测试」（`scripts/build-android.sh --staging <设备号>`，连上面那套试用版，跟正式 App 并排，互不相碰；用完 `--staging-off` 卸掉）。
   - 试用版的数据、对话落在正式版的 `runtime/`、`chats/` 里时两个服务都不让起（`lib/isolate.mjs`）。
3. `npm test` 与 E2E 通过后提交，跑 `node ~/CatBox/platform/bin/worktree-done.mjs <名>`：合回 `main`（`main` 有新提交且无冲突时自动 `rebase`，不重跑已跑过的提交档；有冲突才停下解冲突重测）、停这份试用版连同外壳、收掉还在工作树里跑的进程、删工作树与分支。
4. 合回后马上按改动范围让正式版生效（网页一合回就是新的，服务不重启就是新网页配旧服务；`worktree-done.mjs` 最后会写明要跑哪条）：
   - `web/`、`tabs/` 前端：外壳右上角刷新钮亮起，点了换新。`lib/agent/chat.*`、`lib/term/` 前端：开着的对话页空下来（没在打字、没有正在发的、没在录音）自动换成新的，藏着的切过去时换。都不用重启。要不要重启照 `lib/restart-scope.mjs` 判断（只看两个服务加载着的文件），「设置 › 通用 › 版本」、合代码时的提醒、`start.mjs fresh` 都用它。
   - `server.mjs`、`core/`、`lib/`：`scripts/start.sh main`（不断对话）。
   - `lib/agent/`、`lib/term/` 服务端、`chat-server.mjs` 和它直接间接引到的文件：`scripts/start.sh all --wait`（会收掉在线对话，等它们空下来；在对话里怎么选、怎么跑照 `skills/catbox-restart`；公开版没有该技能时直接跑 `scripts/start.sh all --wait` 或 `node bin/start.mjs all --wait`）。
   - `app/`、标志：`node scripts/build-app.mjs`，打包完请用户自己退出再打开（退出会停掉全部服务、断开所有对话；命令行里不在对话中时可用 `scripts/reopen-app.sh`，旧的没退出就报错）。Windows 外壳开着时文件被占、换不了（退出码 3），退出外壳再打。

## 目录速查

| 路径 | 职责 |
|---|---|
| `server.mjs` / `lib/server.mjs` | 主服务：本机 `127.0.0.1:4500`，外网配对设备 `https://<主机>:4502`（含 `/svc/<端口>/` 同源反代） |
| `chat-server.mjs` | 独立对话服务（`4501`，仅本机），经主服务 `/term/` 转发 |
| `lib/` | 平台无对话耦合层：`agent/`（驱动、会话、交接、换 Agent、额度、对话页）、`term/`、跨系统兼容层、外网口、配对、反代 |
| `core/` | 平台功能，一个文件管一件事，用途写在各文件头一行。常用的：`tree.mjs`（对话树与模板加载）、`chats.mjs`（会话）、`relay.mjs`（跨对话）、`activity.mjs`（忙与等待的唯一来源）、`waiting.mjs`（后台等待）、`events.mjs`、`schedules.mjs`、`procs.mjs`（按需服务）、`runs.mjs`（临时进程）、`alerts.mjs`、`notices.mjs`、`locks.mjs`、`personal.mjs`、`tokens.mjs`（SQLite 用量库）、`ui-watch.mjs`（静态页监测）、`dev.mjs`（「待办」「开发」页的数据） |
| `web/` & `tabs/` | 外壳页（`shell.*`、`i18n.js`、`logo.svg`）与「系统」各页签（`settings/`、`context/`、`tokens/`、`inventory/`、`dev/`），以及归档（`trash/`）、等服务（`wait/`）、看文件（`file/`）、缺工具（`need/`）、反馈问题（`feedback/`）、离线写稿与合稿（`write/`） |
| `app/` & `android/` | 桌面 Electron 外壳（Mac、Windows 共用）与 Android 原生 WebView 外壳（`scripts/build-android.sh`） |
| `bin/` | 命令行：`catbox-run.mjs`（起后台进程的唯一入口）、`lock.mjs`（独占一个资源跑一条命令）、`staging.mjs`（试用版）、`worktree-done.mjs`（工作树收工）、`start.mjs` / `down.mjs`（起停）、`setup.mjs`、`snapshot.mjs`（快照与恢复）、`tools.mjs`（外部工具）、`test-log.mjs`（优化、模拟的进度记录）等 |
| `scripts/` | `start.sh`、`staging.sh`（Mac 入口）、`reopen-app.sh`、`build-app.mjs`、`build-android.sh`、`export-oss.sh` |
| `docs/` | 按需读的细则，见上表 |
