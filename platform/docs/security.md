# 安全细则

底线见 [AGENTS.md](../AGENTS.md)「安全底线」；这里是每条的做法、数值和例外。

## 谁能进来

- 本机服务只听 `127.0.0.1`。外网口 4502 按需开（`lib/site-gate.mjs`）：有配过对的设备、开着网页版、有没过期的配对码，或刚移除过设备（再留 10 分钟，让那台看到要重新配对）才监听，都没有就关。
- 外网口的请求可能是 HTTP/2：取主机名写 `req.headers.host || req.headers[':authority']`；转给本机服务的请求头先过 `proxyReqHeaders`；掐断请求用 `cutRequest`，不用 `req.destroy()`；回话发到一半断了用 `cutResponse`，不补正常结尾、也不用 `res.destroy()`（HTTP/2 会当成发完了）；等过东西再接着回话的，先看 `res.destroyed`；回话发完了没有，看 `res.stream` 的 `finish`（`res` 的要等流关了才报）；上传收没收全，写了 `content-length` 的数字节（`relayRequest`）（`lib/server.mjs`、`lib/proxy-relay.mjs`，`test/http2-sse.test.mjs`）。
- 配过对的设备（手机、平板、网页版登录的浏览器）跟本机权限一样，没配对的一律挡住；只有 Google 授权要在电脑上点。没配对的请求内容最多收 4 KB、15 秒。配对码、网页版密码按对方的地址限次（`lib/devices.mjs`）：同一个地址配对码错 10 次、密码错 5 次先挡 1 分钟，手上的码和配对地址不作废；全部地址加起来错得太多时一个个慢慢看，不锁别人。
- 设备被移除、被换密码退出后，它上面存着的对话等它再连上一次就清掉，没发出去的留着；只认电脑明说的，拿不准的不清（`web/wipe.js`，逐样见 [offline.md](offline.md)「设备被移除以后」）。没配对也给的文件（`server.mjs` 的 `open`）只放不含个人内容的程序和图标。
- 令牌、代发请求和会改东西的接口要带本机请求标记（`X-Catbox: 1`）。
- 平台发的回应默认都带 `frame-ancestors`（`lib/csp.mjs`，在 `lib/server.mjs` 入口统一加），不许别的网站嵌：接口自己写 `Content-Security-Policy` 会盖掉默认的，要把 `frame-ancestors` 一起写上（模板的服务把 `res.getHeader('Content-Security-Policy')` 接在自己那份后面）；模板的服务在 CatBox 里跑（环境里有 `CATBOX_CODE`）也一样加；`/svc/`、`/term/` 转发的回应没带的由转发补上。模板服务页和对话页跟平台同源，权限等同本机。例外只有 `/svc/<端口>/vibecut/graphic/<64 位口令>/…`（HTML 动画的隔离框带不了登录 Cookie）：没配对的也转发，口令由剪辑服务现生成，只换得到那一个动画包（`lib/svc-proxy.mjs` 的 `ticketed`）。
- 安卓原生桥除 `app.info`、`notify.state`、`web.debugGet`、`update.state`、`permission.check`、`ui.setTheme` 外的方法都要带配对钥匙，跨源的框拿不到；提词只认同源框。App 更新包校验 SHA-256 与包名一致才装。

## 外来的内容

- 对话目录里的网页（`core/out-pages.mjs`）：平台自己的、各页声明的生成页面（模板 `tabs` 的 `file`、对话 `chat.json` 的 `tabs`，连同它同文件夹里的；声明的文件就在对话目录最上层时只认它自己）照常在右栏、弹窗里同源显示；其余 HTML 只在系统外部浏览器里开。服务端把 `/raw/` 上的这类网页转到一次性地址 `/page/<票>/…`（认票不认设备，12 小时作废，只给同文件夹里网页用得上的几类文件），带 CSP sandbox（没有 `allow-same-origin`），框里请求的只回提示页。生成的页面要读平台接口、用本机存储的，必须在 `tabs` 里声明。
- 外面来的文件（上传的附件、浏览器抓的、聊天记录里存的）直接打开时不跑脚本；模板的服务送用户的 SVG 也一样，带 CSP `sandbox`（经 `/svc/` 跟平台同源）。
- 贴进来的大图，页面另传一张缩小的（`POST /term/api/file/small`，`lib/agent/small-pic.mjs`）放在原图旁边的 `.small/`，对话里那一格用它（`small=1`），看大图和没有小图的用原图；只认这段对话自己上传目录里的文件，照文件头认是不是图，不信报来的类型。
- 外面来的路径（请求参数、消息里的图和链接、命令输出里写的文件）碰文件系统之前先过 `strayNetPath`（`stat`、`realpath` 也算碰）：Windows 上看一眼 `\\主机\共享` 就会去连那台主机、可能交出登录凭据。先查权限再碰文件挡不住，因为查权限要先 `realpath`；用户登记过的目录作 `roots` 传进去，在里面的放行。

## 钥匙和个人信息

- 钥匙、登录态、会话编号、设备配对和运行状态只放 `runtime/`，不跟用户的设置写在同一个文件里。
- 快照里不许有密钥：Agent 设置文件（用户目录下的、平台的 `agents.json`、各对话和项目自己的 `.mcp.json` 等）里写着密钥的，原件不动也不进快照，改备一份抹掉密钥、拿掉无痕对话条目的拷贝；读不懂的那份不备并报出来。新加要备的 Agent 设置文件登记进 `core/snapshot-plan.mjs` 的 `AGENT_FILES` 或 `core/agent-config.mjs` 的 `LOCAL_CONFIGS`。
- `~/.claude`、`~/.codex` 下的东西一律经 `lib/agent/dirs.mjs` 取（认 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`）；起 Agent 时的环境变量由 `lib/login-env.mjs` 定：会话变量（`sessionVar`）始终去掉，登录配置变量（`loginVar`）只在命令行没有订阅登录时带上。起 Claude 的地方都经它；自媒体模板（`templates/media/media/platform/agent/login-env.mjs`）带一份相同的拷贝。
- 反馈问题（「设置 › 通用 › 提示提交问题」默认开，关掉后开场说明不叫 Agent 附、对话页连以前的一起藏掉；Agent 照开场说明附的 `catbox-issue` 卡片：能在本地修的修好了才附，修不了的直接附；还有「设置 › 通用 › 反馈问题」，同一个预览页 `tabs/feedback/`）：草稿在本机拼、本机抹个人信息（`core/feedback.mjs` 的 `scrub`，新增会带个人信息的字段要接进去），平台只用系统浏览器打开预填好的公开 issue 网址，不带令牌、不代为提交。

## 无痕对话

`chat.json` 写 `hidden: true`，目录根写 `.catbox-nobackup`，下级自动继承；新建时勾选，左栏底部与 `⌘⇧H` 一键显隐。

- 不进快照和本地备份统计、不进归档；起 Claude 时关掉它的自动记忆。
- 不往设备上存：不预取，页面、接口、说过的话都不存，汇总接口里属于它的几条剔掉再存，草稿只放 `sessionStorage`。
- 会进快照、又按对话记名字、编号或路径的清单，无痕的一律另存到 `runtime/`，读出来是一份、顺序不变：顶层条目和置顶在 `hidden-roots.json`、`hidden-pins.json`，下级的按上级的 `uid` 在 `hidden-children.json`，选的模型在 `hidden-chat-models.json`（`core/private-list.mjs`，新加这类清单照此接上）。
- 跨对话协作里不列出、按名字也找不到，只有写准确编号才能读、能发。
- 手机藏起了无痕对话时（cookie `catbox_nohidden`）照样提醒、图标点照亮，只写「无痕对话」，不带名字、编号、正文和在做什么；编号换成别名 `aliasOf`，点进去打开那一段，左栏仍旧藏着。
- 「彻底删除」立刻永久抹除目录、会话、定时结果、上传附件与本地缓存，用量只留总数；各家 Agent 自己存的会话记录按这段用过的编号一起删，别的对话（含归档的）还在用的编号不删，试用版和另起的实例不碰。

## 删文件

- 彻底删除时，用户自己指定的外部目录（含新建下级时名字正好对上、里面已有东西的外部目录）和跟别的对话共用的目录留着、只从列表摘出，套在要删的外部目录里面的绕开；CatBox 自己建的照删，包括总目录外的上级下面新建的、按 `chat.json` 自动认出来的无痕下级，删留着目录的上级时它们也一起删；对话目录本身是软链的只删链接。是不是同一个目录按真实路径认（软链、大小写）；确认框写明目录留不留（`core/tree.mjs` 的 `takesDir`、`purgeDirs`，`/api/tree` 的 `outside`、`inner`）。
- 归档、存到手机、自更新、离线合并都不丢用户的东西：先留原件，成了才换，不行就回到原样。

## 进程和 Agent

- 执行权限：默认全部自动放行；开了「每步先问」的，Claude 和 ACP Agent 每步都问，Codex 用 `on-request`、只在越界（改工作目录以外的文件、联网）时问，设置页和安全说明照这个写。
- 更新猫窝起的 Agent（`core/upgrade.mjs`）没有人在旁边，自动放行、不逐步问，点「更新」前在界面上写明由谁来做；Claude、Codex 断开账户级连接器和云端能力，Antigravity 断不开；开了「每步先问」的不起 Agent，走脚本。
- 收进程一律用 `killTree` 整棵收（只杀外层，真跑命令的子进程会留着空转；测试收尾同样）；按存下来的进程号收之前先用 `core/proc-id.mjs` 的 `sameProc` 核对是不是当初那个（存号时一并存起始时间），进程号会被系统复用。要等真收干净再往下走的用 `stopTree`：先请它退，到时还在的强停，整组没了才回；Windows 上它走 `endTreeWin`（照进程表定名单，收完再对一遍，后冒出来的子进程也收；名单外的不碰）；不从 `taskkill` 的输出里认进程号，它把上级的号也写在里面。
- Windows 上有进程的工作目录停在里面的目录改不了名、挪不走：要挪对话目录前先 `procs.unpin(目录)`，挪完（没挪成也一样）调它交回的函数把服务起回来。
- 平台命令一律认 `--help`：只打文件开头的用法，什么都不做。新加的命令第一个 import 写 `import '../lib/help.mjs';`，或自己处理（`test/bin-help.test.mjs` 拦着）。
- 重启模板服务用 `node platform/bin/svc-restart.mjs <端口|服务名>`，严禁手写 `lsof -ti tcp:<端口>` 直接 `kill`（会误杀连着该端口的 CatBox 外壳网络进程）。
- **平台不替用户叫 Agent**：没人点的时候，平台发现的问题（崩溃、起不来、后台出错、授权失效）一律不发给 Agent，只发通知、记进「待办」页，由用户点「让 Agent 排查」；「设置 › Agent › 出错自动排查」（`agents.json` 的 `autoCheck`，默认关，只认 `true`）打开了才自动发。新加的自动检查、自动修复照此接 `alerts.report`，不自己调 `agent/send`。用户自己交代过的事不算：定时任务、额度恢复后接着做、重启后接上被打断的活、后台任务做完没续跑时叫醒、离线稿两边改了同一句时交给 Agent 合并。新加发话给对话或直接问 Agent 的调用点要在 `test/repo-rules.test.mjs` 登记。
- 试用版走 `bin/staging.mjs` 起：记在起它的对话名下，由平台收。没走它、直接带 `CATBOX_STAGING=1` 起的，和测试掐断留下的，一小时没人用自己退（`CATBOX_STAGING_IDLE_MIN` 可改），数据目录没了马上退（`lib/isolate.mjs`）。
- 试用版（和从它里面起的进程）起任何 Agent 都断开账户级连接器与云端能力（`lib/agent-isolate.mjs`）：Claude 关 claude.ai 连接器、MCP 配置、Chrome、云端定时；Codex 关 apps、plugins、浏览器与电脑操控、自己配的 MCP 服务；确认不了能关掉的（Antigravity、Goose、CodeBuddy 等）不起，只用假 Agent。新接一种 Agent 或起 Agent 的新路径要经 `spawnCommand` 并在这里登记。验证只读进程参数、环境和可用工具清单，不实际调用发信、建任务类工具。

相关测试：`out-pages`、`ui-out-pages`、`net-path`、`security-isolation`、`site-gate`、`agent-config`、`feedback`、`ui-feedback`、`hidden-mode`、`private-list`、`ui-incognito`、`purge-outside`、`purge-files`、`problem-items`、`ask-verdict`、`staging`、`data-tiers`、`chat-models`。
