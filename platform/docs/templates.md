# 模板契约

一段对话只来自一个模板（不拼多个），模板的页面固定，对话自己要加的页写在 `chat.json` 的 `tabs`（见 [chats.md](chats.md)）；不选模板就是空对话。

## `templates/<名>/template.json`

| 字段 | 说明 |
|---|---|
| `name`、`description`、`welcome` | `welcome` 是对话列表接口的欢迎说明，没写用 `description` |
| `en` | 英文：`{ name, description, welcome, tabs: { <页编号>: { name, description } }, words? }`，界面切英文时跟着换，缺了 `npm test` 拦；`words` 是 `{ "<中文>": "<英文>" }`，模板在平台别处露出的字（「存储」里报的条目这类） |
| `os` | 只支持哪些系统（`mac`、`win`、`linux` 的数组，不写就都支持）；别的系统上建不了对话，已有的页面换成说明页、不起服务 |
| `icon`、`iconMotion` | 左栏图标和动法，见下 |
| `tabs` | `[{ id, name, description, url\|file, empty?, keep?, mobile? }]`：`description` 一句话写这页干什么，显示在「简介」；`url` 是网址（自己的服务写 `http://127.0.0.1:<端口>/…`，不写 `/svc/<端口>`，手机上由平台换；页面里写的根绝对地址也由平台补前缀，图片、视频、内嵌页在脚本里照写 `/api/…` 就行，不自己拼；自己设内容安全策略的，`script-src` 要留 `'self'`，平台靠引一个同源脚本来补，`/__catbox/` 这段路径归平台用）；`file` 是**对话目录**里的相对路径，不能用 `{template}`，必须带 `empty`；`empty` 是**模板目录**里的相对路径，一个自包含的网页，`file` 还没生成时显示它（`{{name}}` 换成对话名），软链跟到底也要在模板目录里，指到外面的不给看；`id` 不带斜杠、不重复；`mobile: false` 的手机上不显示（名叫「设置」的页不受它管：排在「系统 › 设置」，手机和电脑上都显示，要做好手机布局） |
| `services` | `[{ name, command?, cwd?, port, idle?, auto? }]`：有 `command` 与 `port` 默认按需起停、闲 `idle` 分钟睡；服务里找平台地址按 `CATBOX_API`、`CATBOX_PORT`、4500 的顺序 |
| `requires` | 需要的上级模板：一个编号，或几种都行时写一组 |
| `requiresTemplates` | 代码里引用了别的模板的程序就必须写：没装齐建不了对话，导出清单也要带上 |
| `suggests` | 推荐的下级模板，在「新对话」里排在空白对话后面；上级有 `childrenIn` 时只有推荐的建进那个子目录 |
| `childrenIn`、`dirs` | 下级对话子目录；新建时自动建的子目录 |
| `limit` | 同一上级下最多几份，`1` = 只能一份，满了显示「打开」 |
| `connections` | 用到的账号连接，见 [connections.md](connections.md) |
| `requiresSkills` | 依赖的共享技能 |
| `requiresTools` | 外部工具，编号在 `platform/tools.json`：`["ffmpeg", { "id": "chrome", "optional": true }]`，见 [connections.md](connections.md)「工具清单」 |
| `backup` | `{ keep: [...] }`，`.local/` 里不可再生的，见 [backup.md](backup.md) |
| `cards` | `{ <页编号>: <放卡片的目录> }`，这一页有用户能自己挑的卡片，见 [cards.md](cards.md) |
| `test` | `{ command, push?, cwd }`，提交档和推送档的命令 |
| `busy` | 本机地址，返回 `{ live: true }` 或 `{ busy: true }` 就算在忙：不停服务，退出前先问 |
| `app` | 桌面外壳进程里挂的程序，导出 `setup(ctx)`，`ctx` 见 `app/main.mjs` |
| `list`、`groups` | 列下级的命令（输出 JSON，可带分组）；分组的先后 |
| `inventory` | 列文件清单的命令，输出 JSON |
| `offline` | 能离线改的文稿，见 [offline.md](offline.md) |
| `location` | 布尔值，一般不写：安卓上开了「同步位置与时区」就对所有对话生效；这个模板不该拿到位置的写 `false`，下级（含无痕）跟着上级，单个对话在 `.catbox/chat.json` 写，见 [android.md](android.md) |

URL 占位符：`{dir}`、`{name}`、`{up}`（上级 `/raw/<id>`）、`{template}`（模板目录）、`{data}`（`<对话>/.catbox/tabs/<页编号>`）。

## 从零做一个

放在 `templates/<编号>/`（编号用字母、数字、`. _ -`），最少两个文件，建好就在「新对话」里，不用重启：

- `template.json`：

  ```json
  {
    "name": "便签",
    "description": "记几条便签",
    "en": { "name": "Notes", "description": "Keep a few notes", "tabs": { "board": { "name": "Board", "description": "All notes" } } },
    "tabs": [{ "id": "board", "name": "便签板", "description": "全部便签", "file": "{data}/index.html", "empty": "empty.html" }]
  }
  ```

- `empty.html`：自包含的网页（样式、脚本都写在里面），文件没生成时显示。

再按需要加 `SKILL.md`（告诉 Agent 在这种对话里怎么做，格式见下面「在别的 Agent App 里也能用」）和 `icon.svg`。页面三种来法：

- **Agent 生成的页**：`file` 写 `{data}/index.html`，Agent 生成到 `<对话>/.catbox/tabs/<页编号>/index.html`，页面自己换过去。
- **模板自带、不用存东西的页**：同上，网页就写在 `empty` 里，一直不生成 `file`。
- **要存东西、要算的页**：写一个服务，`services` 写 `{ "name": "便签", "command": "node {template}/server.mjs --port 4777", "port": 4777 }`，页面写 `"url": "http://127.0.0.1:4777/?dir={dir}"`。
  - 用这个模板的几段对话共用一个服务：是哪段对话看网址里的 `dir`，不看启动目录。服务只收 `dir` 里有 `.catbox/chat.json` 的，别的不认。
  - 数据写进 `<dir>/.catbox/`，不写模板目录（更新会冲突、几段对话会混在一起、备份不到）。
  - 只听 `127.0.0.1`。

### 说明分两层

`SKILL.md` 只放每次用得上的，不超过 14 KB：什么时候用、每次都守的底线和授权边界、最常用的命令。只在某一步才用到的细则放同目录 `docs/`（文件名英文小写，一份尽量不超过 16 KB），正文有「做到哪一步读哪份」的表，每份一行。模板、模板的私有技能和共享技能都照这个写（`test/skill-docs.test.mjs` 拦）。

### 写完

写完跑 `node platform/bin/template-check.mjs <目录>`，没问题再给用户看。平台读到写坏的 `template.json` 也会查，问题记进猫窝的「待办」，修好自动了结（`core/template-check.mjs`）。

装的是公开版时，只给自己用的模板不进平台仓库：不 `git add`（要留底在模板目录里自己建一个 Git 仓库），不改 `platform/` 里的任何清单；页面要用平台的公用件（`portable.mjs`、`loading.css`）就拷一份进自己目录。

## 给别人装

- 一个仓库一个，放 GitHub：根上有 `template.json`（要有 `name`）的是模板，没有它、有 `SKILL.md` 的是技能。装的人在「设置 › 通用 › 模板和技能」贴仓库链接（`core/addons.mjs`），装进 `templates/<编号>/` 或 `skills/<编号>/`；编号取 `SKILL.md` 的 `name`（字母数字和 `. _ -`），不合用就用仓库名，定了就别改。
- 跟默认分支走：推上去就算新版，装的人看到「有新版」自己点更新。没做完的别推到默认分支；`template.json` 改坏了的那一版不会被换上。
- 只下载仓库，不跑里面的安装程序；外部工具写 `requiresTools`，依赖的模板、技能写 `requiresTemplates`、`requiresSkills`，让平台去认。
- 非官方的只提示一句「风险自负」，不审代码、不锁版本。装的人本机改过的不覆盖：没提交的先不更新，提交过的合进新版，合不上原样不动。移除进废纸篓，有对话在用或别的模板靠着它时不让移除。

## 服务和端口

- `template.json` 和模板代码写默认端口。同一台电脑另装一套（`CATBOX_PORT` 不是 4500）时整体平移，偏移 = `CATBOX_PORT − 4500`，`CATBOX_SVC_OFFSET` 盖过。平台加载模板时平移页面地址、`busy`、`services` 端口和命令里的 `--port`（`core/svc-ports.mjs`），超出 1024–65535 或撞猫窝自己端口的页换成说明页。
- 模板代码里认端口的地方（服务、脚本、启动命令、页面脚本）一律经 `portable.mjs` 的 `svcPort(默认端口)` 取，不直接写死；独立运行时偏移 0。
- 每个服务的回应用 `tagResponse` 带 `X-Catbox-Set`；端口上是别套的服务时不连（反代、叫醒、停、忙不忙都一样；没带标识的看进程工作目录是不是另一套的）。
- 服务里没有的接口、缺的脚本样式图片一律回 404，不拿首页顶；只有页面地址（没有扩展名或 `.html`）才落到首页。
- 服务怎么起、怎么停见 [background.md](background.md)「按需服务」。

## 图标

- 画模板本身是什么，不用盒子；可以带一点猫的元素点题，主体仍是模板本身，各模板同一套画风。
- 动法（`iconMotion`）：左栏只有一级对话的图标会动：平时不动，悬停整行抖一下（`perk`），点中时按 `iconMotion` 动一遍（手机上点了就翻走，改在中栏顶上的图标动）。不写 = `wobble`；可写 `wobble` / `bounce` / `tilt` / `none`，或分层 `{ layers: [...] }`（每层单独的动法另可写 `shake`；样板是 `templates/media/template.json`，没装时看 github.com/guigulaoshi/cupcat 的同一路径，分层图由 `scripts/icon-layers.py` 切）。新做图标时一并定好动法。

## 在别的 Agent App 里也能用

- **兼容代码单独放**：在 CatBox 以外用的代码和说明一律放进模板自己的 `compat/`：`compat.json` 记各家状态，README 表由 `node bin/compat-sync.mjs` 生成（没同步 `npm test` 拦），`open-ui.mjs` 一条命令起好界面并打印各家打开方法。平台往外的兼容记在 `lib/agent/drivers/compat.json`。
- **模板一律打开自己的界面**：每个带 `SKILL.md` 的模板第一个 `##` 小节必须是「第一步：打开「<页签>」页（每次都做）」，分 CatBox / 别的 Agent App（跑 `compat/open-ui.mjs`）写（`npm test` 拦）。

相关测试：`template-check`、`skill-docs`、`addons`、`ui-addons`、`svc-ports`、`template-ui-first`、`empty-states`、`ui-svc-src`。
