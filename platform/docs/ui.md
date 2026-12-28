# 外壳、页面与对话页

## 页面和外壳之间的消息

页面发给外壳的一律 `postMessage` 给 `window.top`，都带 `catbox` 键。

- **弹窗**：右栏页面不自己画弹窗，发 `{ catbox: 'popup', title, url }`（`url` 是本站路径），外壳在所有栏之上开（Esc、✕、点外面关；页面里可发 `{ catbox: 'popup-close' }`）。`url` 是文件预览（`tabs/file/`）、看的又是对话目录里没声明的网页时，外壳自动改交系统浏览器；要看代码的带行号或 `&code=1`，点明要在浏览器里开的带 `out: true`。
- **露没露出来**：外壳发 `{ catbox: 'shown', on }`，载入后先发一次、之后变了才发；切走的页面只是 `visibility` 藏起来，自己看不出，要知道就听它。切走的、手机上滑到屏幕外的页面会停画（动画、`requestAnimationFrame` 停；滚动位置、计时器、网络、录音照旧）；切走也不能停画的，开始时发 `{ catbox: 'working', on: true }`，做完发 `on: false`。
- **全屏**：右栏每一页都有全屏钮（手机在顶栏右边、刷新钮左边，只在「页面」栏），盖满整个屏幕、跟着手机方向转，退出钮、Esc、返回键退出；页面要自己进出发 `{ catbox: 'fullscreen', on: true|false }`。安全区由外壳发给全屏的那一页（`web/shell.js` 的 `safeTell`），外壳自己带页签的由外壳让开。
- **返回**（安卓返回键、边缘手势）：先一层层关浮层（弹窗里页面的、外壳的弹窗和菜单、露着的那页里的），关完才翻栏和退出（`web/shell.js` 的 `catboxBack`）。同源页面外壳直接关它开着的 `dialog`、`popover` 或调 `window.catboxPageBack()`；别的端口的模板页面开着浮层时发 `{ catbox: 'overlay', open: true | false }`，收到 `{ catbox: 'back' }` 关最上面那层（用原生 `dialog`、`popover` 的照抄 `templates/media/media/web/lang.js` 末尾那段，没装这个模板的看 github.com/guigulaoshi/cupcat 的同一路径）。
- **记日志**：往平台日志里记一条，发 `{ catbox: 'log', level, source, message, detail }`。

## 画面

- 手机布局的断点只有一个：820px（或触屏且高不过 500px）。`web/shell.css`、`web/shell.js` 的 `narrow`、`lib/agent/chat.js`、`web/tables.js`、写稿页要改一起改；iframe 里的页面按自己的宽度算，内容排版另定断点不受此限。
- 一直转的动画只给「正在干活」的指示；能挂很久的状态提示（有新版本、离线）只动几下就停，否则手机整夜按最高帧率重画整屏。
- Markdown 表格只有一套画法（`web/tables.js`，对话页和 `tabs/context/md.js` 共用），平台新页面要画就用它：短列不折行、长列给够宽，放不下在表格里左右滑，哪边还有内容哪边淡进蜂蜜黄（不放箭头和按钮），滑到头再滑一次才切栏。模板引用不到平台代码，自带的画法也要能左右滑看全。
- 页面里写 `tel:` 链接一律带 `target="_top"`，由外壳交给系统；外站链接（含地图）带 `target="_blank"`，框里直接打开的安卓拦不到。对话里的电话、邮箱由 `lib/agent/chat.js` 的 `phonesIn`、`mailsIn` 自动变成链接（订单号、日期、代码里的不认）。
- 慢网也要能用：外网口的文字类回应一律压缩，脚本、样式、图标带版本号、没变回 304（`lib/slim.mjs`；实时推送和分段取的不压）；`web/` 和对话页目录里的脚本、样式不在清单里也照发，新网页引用新文件时旧服务不回 404。图标的版本只跟图标文件走，全部重载和重启都不让设备重下。

## 左栏

- **图标**：每一层对话名字左边都显示模板图标，各层一样大；没模板、自己也没写 `icon` 的是空纸箱 `web/cat-default.svg`。分组草稿、定时、发布中、已发布在图标右下角挂角标（`web/shell.js` 的 `GROUP_BADGES`），别的分组是行尾小字。图标素材只放一份：页面、服务、App 图标要显示它，引用 `/api/chat/icon?id=<对话>` 或直接读模板的 `icon.svg`（软链也行），不另拷。怎么画、怎么动见 [templates.md](templates.md)。
- **忙的样子**：所有后台忙与等待由 `core/activity.mjs` 一处汇总（进程树、实时测试、锁排队、`claim/release` 登记的平台长任务），左栏、对话页底条、详情窗、防误报卡住、手机通知与重启等待共用，不另算一份。前台在干活（`phase: run`）底色流光；后台有活（节点带 `bg`）名字黄色、轻轻起伏；都有就都显示。

## 对话页

- **状态条**：输入框上方两类单行条（`.runbar`）：上面前台（当前步骤和计时），下面后台（各项后台任务，来自 `GET /api/chat/waiting?id=`；打开、重连、切回、测试状态变动和每轮干完时取，还有在等的隔 10 秒再看）。点开是同一个运行详情窗（`tabs/dev/waiting.html`，`GET /api/chat/waiting/detail?id=`）：本轮每步动作、后台任务、测试进展、命令实时输出。
- **Agent 起不来或自己退出**：不盖住对话页，顶上一条写明原因、给「重新打开」（没登录的另给登录钮），记录、输入框、换模型照常用。
- **欢迎区**：猫窝首页和有公开版的模板在空对话里显示介绍和快捷操作，聊过一句就收起；读的时候转圈，没读到下次连上再读；没有匹配文案的直接显示输入框。文案本地版和公开版共用 `web/chat-welcome.json`（英文在 `web/i18n.js`），对话可在 `chat.json` 用 `welcomeKey` 选。快捷操作带 `template` 的直接新建对话，没装时把安装的话填进输入框；其余只填文字，不替用户发。推荐项用 `project` 引用另一组配置的标志和仓库地址，缩略图随平台提供，装了模板的优先用左栏图标。
- **本机图片**（`/term/api/agent/image`、文件预览页）：同名文件会被 Agent 盖成新的，而同一页里同一个地址浏览器只取一次。对话里的图带消息时间 `t`，点开放大另取一遍并把小图一起换上；文件预览的地址带文件版本 `v`。新加显示本机图片的地方照此带上，服务端用 `ETag` 判断变没变。
- **语音输入**（`lib/term/voice.mjs`，`POST /api/voice`）：在电脑上离线识别，不传外面。边说边出字：录音在停顿处切成段（没停顿最长 28 秒），录完一段就定稿；正在说的那段每隔约一秒带 `X-Voice-Partial: 1` 先认一遍写进输入框，之后用更准的换掉。字一进框就存进草稿；断网、没转成时只留没定稿的几段，连上接着转，取消只丢还没转的录音、不收回已有的字。用户同时打字、改字时位置跟着挪，改过的那截不再覆盖。只有 whisper 时不边说边认，一段说完再出。先用 ffmpeg 转码，装了 Qwen3-ASR（工具清单的 `qwen3-asr`）优先用它，第一次用时载入、闲 15 分钟释放；没装或出错退回 `whisper-cli`（模型在 `tools/whisper-ggml/`），都没有就提示缺什么。没听出内容就当没录过，不提示、不给重试和取消；麦克风开不了就说原因，不换成手机系统的语音输入。

## 「系统」页签

每个对话右栏末尾都有，子页：

- **设置**（只有猫窝有）、**Token**。
- **任务**：进行中；待办 / 待议（按待办、待议、等别人处理、已完成分组）；定时。等别人处理（`status: "waiting"`）「执行」不派，默认 7 天到期（记的时候用 `waitDays` 另定），到期自动转成待议，让用户选现在解决、丢弃，或只延一次。
- **开发**：代码、后台（在跑的 Agent、服务、临时进程）、资源（独享资源和共用服务）、数据库、日志、依赖（外部工具与技能）。
- **文档**：「简介」把有 GitHub 同款 README 的按 README 排版渲染、配图随深浅色切换，下面接页面、专属下级模板、本级文档；「规范」按继承顺序列出这段对话生效的规范（各级 `AGENTS.md`、模板 `SKILL.md`、点名的共享技能，`GET /api/context/rules`）；「文件」是文件视图。

相关测试：`ui-rest`、`ui-perf`、`ui-fullscreen`、`safe-area`、`ui-rules`、`ui-tables`、`chat-phones`、`slow-net`、`activity`、`ui-bg-busy`、`waiting`、`ui-chat-down`、`ui-chat-welcome`、`voice-transcribe`、`ui-voice-offline`、`ui-voice-cancel`、`todo-waiting`、`ui-context-rules`、`ui-tree-sync`、`ui-chat-autoreload`。
