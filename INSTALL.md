# 装猫窝（写给 Agent 的步骤）

In English: [jump to the English guide](#english-for-agents).

用户跟你（Claude Code、Codex 或别的 Agent）说「把 https://github.com/guigulaoshi/catbox 装到我电脑上」时，照下面做。macOS、Windows、Linux 都一样，全程不要管理员权限。

这一份就是全部：安装、设置、装模板和手机、升级、卸载、出了问题去哪看，都在这里，照着做就行，不用去读代码。最后的「速查」列了目录、端口、命令和能直接调的设置接口。

**被拦了怎么办**：Agent App 的安全模式（如 Claude 桌面的 auto mode）可能拦下运行下载来的脚本（`install.ps1`、`install.mjs`……）或起后台服务。别自己换一套做法绕过去（手动建链接、换包管理器装，容易漏步骤）：停下来跟用户说清要跑哪条命令、它做什么，请用户回一句「同意跑 <命令>」再跑；还是不行，就把完整路径的命令交给用户自己跑。

**分工**：不用密码的命令你直接跑；要密码（`sudo`）、要在浏览器里登录、会弹系统窗口要人点的，把命令和原因告诉用户，等用户做完再接着来。别替用户输密码，也别说「已经装好」除非下面第 3 步真的给出了网址。

## 1. 拿代码

```bash
git clone https://github.com/guigulaoshi/catbox.git $HOME/CatBox
```

- 命令里一律写 `$HOME`、不写 `~`：bash、zsh、PowerShell 都认 `$HOME`，PowerShell 不会把传给 `node`、`git` 的 `~` 展开。命令之间也别用 `&&` 串（Windows 自带的 PowerShell 5.1 不认），一行一条。
- 已经有 `~/CatBox` 的是升级，照下面「升级」做。
- 没有 git：macOS 让用户跑 `xcode-select --install`（会弹窗）；Windows 跑 `winget install --id Git.Git -e`；Linux 让用户 `sudo apt install git`。

## 2. 查依赖

```bash
node $HOME/CatBox/platform/bin/setup.mjs --check
```

打 ✗ 的照它下面那行装，装完再跑一遍，直到全是 ✓。常见的：

| 缺 | macOS | Windows |
|---|---|---|
| Node.js 22.16+ | `brew install node`（没有 Homebrew 让用户从 nodejs.org 装） | `winget install OpenJS.NodeJS.LTS` |
| Git（Windows 还要它带的 bash） | `xcode-select --install` | `winget install --id Git.Git -e` |
| 命令行 Agent | `curl -fsSL https://claude.ai/install.sh \| bash` | `powershell -c "irm https://claude.ai/install.ps1 \| iex"` |

- 连 `node` 都没有，就先按上表装 Node 再跑这条。
- Windows 用 winget 装完，新的 PATH 要新开一个终端才生效；在当前会话里可以先用完整路径（如 `C:\Program Files\nodejs\node.exe`）。`winget` 本身不在 PATH 里时，它在 `%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe`。
- **猫窝要的是命令行版 Agent**（`claude`、`codex`……）。桌面版 Claude / ChatGPT App 自带的那份猫窝调不到。装完让用户在终端里跑一次 `claude`（或 `codex login`），在浏览器里登录，这一步只能用户来。

## 3. 起服务

```bash
node $HOME/CatBox/platform/bin/setup.mjs --lang zh
```

`--lang` 照用户跟你说话用的语言传：说中文传 `zh`，别的传 `en`。界面和猫窝里 Agent 回话都用它（用户以后能在设置里改）；别看系统或浏览器的语言。

它再查一遍，都齐了就起主服务（4500）和对话服务（4501），打出 `http://127.0.0.1:4500/`。macOS 和 Windows 上接着打桌面外壳 CatBox（第一次要下载 Electron，一两分钟）并打开它：服务归外壳管，打开时起、退出时收；告诉用户在这个应用里用，不用开浏览器（macOS 在「应用程序」里，Windows 在开始菜单和桌面上）。Linux 没有外壳，把网址给用户在浏览器里打开。第一次打开，「猫窝」对话里有介绍和几个快捷操作（装模板、开空白对话）；用哪家 Agent 在对话框底下选。不要外壳、只起服务加 `--no-app`。

- 你所在的 Agent App 不让你起后台服务（权限拦了）时，把这条命令交给用户跑，路径写成完整的绝对路径（如 `node C:\Users\<用户名>\CatBox\platform\bin\setup.mjs`）：用户可能在 PowerShell、cmd 或 App 自带的运行按钮里跑，那里不一定认 `$HOME`。
- 重启：`node $HOME/CatBox/platform/bin/start.mjs restart`；停：`… start.mjs stop`。
- 日志在 `~/CatBox/runtime/logs/`，没起来先看 `main.log`、`chat.log`（Windows 上错误另在 `main.err.log`、`chat.err.log`）。
- 电脑重启后服务不会自己起来：macOS、Windows 打开 CatBox 应用就起；Linux 再跑一次第 3 步。外壳没打成或删了，跑 `node $HOME/CatBox/platform/scripts/build-app.mjs` 重打。
- 交给用户时提一句：对话和文档只在这台电脑上，在「设置 › 连接 › 备份与仓库」选个备份地方（Google Drive、外置盘或云盘的同步文件夹，已经有 Time Machine 这类整机备份的选「整机备份」）；没选那一行是红的。
- 验证到网址能打开、`setup.mjs` 说装好了就够了，别为了测试在猫窝里新建对话；真建了，测完在左栏右键「归档」掉。

## 4. 装模板（用户要的话）

```bash
git clone https://github.com/guigulaoshi/travelcat.git $HOME/CatBox/templates/trip-planner   # 旅行行程
git clone https://github.com/guigulaoshi/cupcat.git $HOME/CupCat
node $HOME/CupCat/install.mjs   # 自媒体（剪辑、直播、数据）
```

游戏钞 CatMoney 是一个技能，不是模板，装进共享技能目录（目录名就用技能名 `play-money`），三家 Agent 都能用：

```bash
git clone https://github.com/guigulaoshi/catmoney.git $HOME/CatBox/skills/play-money
```

别人做的模板和技能：用户在「设置 › 通用 › 模板和技能」贴 GitHub 仓库链接就能装、更新、移除；让你装的，先说一句非官方、风险自负，再调同一个接口（开始了就回，隔几秒看 `GET /api/addons` 的 `last` 成没成、为什么）：

```bash
curl -s -X POST http://127.0.0.1:4500/api/addons/install -H 'X-Catbox: 1' -H 'Content-Type: application/json' -d '{"url":"https://github.com/<作者>/<仓库>"}'
```

装完在猫窝左栏「新对话」，选对应的模板。用户要你接着用（比如规划一趟旅行）就在猫窝里新建那段对话去做；模板的页面（行程页这类）在猫窝里那段对话的右栏，做好了让用户切过去看，不要另开系统浏览器。模板要的工具（剪辑要 ffmpeg 这类）没装时，打开那段对话的页会先列出缺什么、一键装；也可以 `node $HOME/CatBox/platform/bin/tools.mjs ensure <编号>`（不带参数跑一遍看全部）。

Windows 上：旅游（trip-planner）和 CupCat 的数据页可以直接用；CupCat 的直播暂时只支持 macOS，剪辑（`templates/vibecut`）单独跑，照它的 `SKILL.md` 做。

## 5. 装手机 App（用户要的话）

步骤见 `docs/phone.md`（中文 `docs/phone.zh.md`）。

- 先让用户照第 1 节装好 Tailscale：注册、登录、在 Tailscale 后台打开 HTTPS 证书都只能用户来；用户做完你跑 `node $HOME/CatBox/platform/bin/start.mjs restart`。不装也行，只是只能在同一个 Wi‑Fi 里用。
- 安卓：请用户打开 USB 调试、用线连上电脑、在手机上点「允许」，然后跑 `node $HOME/CatBox/platform/bin/phone.mjs`。它装好 App 并配对；卡住时它打出下一步，照做再跑。缺 adb 时它给出安装命令（Windows `winget install Google.PlatformTools`，macOS `brew install android-platform-tools`）。
- iPhone、iPad：没有 App，照 `docs/phone.md` 2b 让用户自己在 Safari 里配对、加到主屏幕。

## 6. 设置（交给用户前过一遍）

设置在左栏「猫窝」的「系统 › 设置」。下面打 ★ 的你能直接调接口改（本机 `http://127.0.0.1:4500`，POST 带请求头 `X-Catbox: 1`、`Content-Type: application/json`），其余的只能用户在界面上点，告诉用户在哪就行。

- ★ **用哪家 Agent、模型和强度**：只记在各段对话上，没有全局默认；全新安装自动用第一个可用且已登录的，新对话沿用上级的，一般不用动。要换某一段：`GET /api/chat/model?id=<对话编号>`（猫窝是 `catbox`）看能选的和现在用的，再 `POST /api/chat/model`，`{ "id": "catbox", "agent": "…", "model": "…", "effort": "" }`（`agent`、`model` 照清单里的填）。界面上在对话页底下的按钮换。
- ★ **执行权限**：默认情况下 Agent 不逐步问就执行（和在终端里给它全部权限一样）。用户想每一步先确认，`POST /api/agents` 带 `{ "askBeforeAct": true }`，界面上是「执行权限 › 每步先问」；Codex 只在越界时才问（改工作目录以外的文件、联网）。交给用户时说一句默认是哪种。
- ★ **出错自动排查**：默认关，平台自己出了问题只发通知、记进「待办」页，不会自己叫 Agent 花额度。用户想让它自动查，`POST /api/agents` 带 `{ "autoCheck": true }`，界面上是「出错自动排查」。不要替用户打开。
- ★ **提示提交问题**：默认开，Agent 修好或碰到猫窝自己的问题时，回复末尾出一张卡片，由用户决定要不要报给作者。不想看到就 `POST /api/theme` 带 `{ "issueCard": false }`，界面上是「通用 › 提示提交问题」。
- ★ **额度用完时**：`{ "onLimit": { … } }`，一般不用动：默认等额度恢复自动接着做；界面「额度用完时」还能选停下不动，或按用户勾的顺序换备用模型（没勾的不会用）。
- **语言**：装的时候 `setup.mjs --lang` 已经设了；以后在「语言」里改。
- **备份**：「设置 › 连接 › 备份与仓库」选 Google Drive、某个文件夹（外置盘、云盘的同步文件夹）或「整机备份」。没选这一行是红的；对话和文档只在这台电脑上，务必请用户选一个。选完马上拍第一张，拍成了那一行才变绿；以后想马上备一次，点「设置 › 备份 › 立刻备份」，怎么恢复也在那一页。
- **账号**：「设置 › 连接 › 账号」里授权 Google（Drive、Photos、YouTube、Health、Gmail）和各平台网页登录，Instagram 粘贴自己 Meta 应用里生成的钥匙。只有模板要用时才需要，授权都在浏览器里由用户完成。
- **手机与网页版**：手机照第 5 步；在别的电脑或手机浏览器里用，在「设置 › 连接 › 网页版」打开，把地址和固定密码给用户。
- **定时任务**：写在对话的 `.catbox/schedules.json`，或在对话里让 Agent 加，在「系统 › 任务」里看和管理；不要用系统的 cron、launchd 或 Agent 自带的定时。

## 升级（用户说有新版、升级一下）

升级由 Agent 来做：每台电脑从哪一版来、改过什么、装了哪些模板都不一样，先查清再动手，不要不看就 `git pull`。

- **点按钮**：「设置 › 通用 › 版本」有新版时点「更新」，平台在猫窝服务之外叫起用户登录着的 Agent，照这一节做，做到哪、方案都看得到。
- **用户在命令行里让你升**（版本那里没有「更新」、按钮更新失败、猫窝打不开）：你自己照下面从头做到尾，包括重启和核对。

正在干活的对话不要打断；`chats/`、运行数据目录、`$HOME/.catbox/` 里的东西不删、不挪、不重置，要改其中的文件先原样拷一份。

### 1. 查现状

平台叫你来的，这些多半已经写在给你的 `survey.json` 里，缺什么再查：

- 是不是源码安装：`$HOME/CatBox/.git` 在才照这里做；只有桌面应用的看「桌面发行版」。
- 哪些仓库要升：猫窝自己，`templates/` 和 `skills/` 下自己带 `.git` 或链到别处仓库的官方模板、技能（装过 CupCat 的是 `$HOME/CupCat`）。用户自己的仓库不碰。
- 每个仓库：现在的版本（`git describe --tags`）、最新的版本标签、没提交的改动、公开版里没有的提交、会被新版同名文件挡住的未跟踪文件、有没有合到一半的。
- 从现在到最新隔着哪些版本：每版的说明在公开仓库的 Releases（`https://github.com/guigulaoshi/catbox/releases`），再看两边代码的差别，重点看数据搬家、依赖、端口、启动方式的改动。下面「各版要多做的」里起点以后的都要做。
- 环境：先不合，用 `git archive <最新标签>` 解到临时目录，在那里跑 `platform/bin/setup.mjs --check` 看有没有新版多要的；服务起着没有、谁在忙（`curl --noproxy '*' http://127.0.0.1:4500/api/busy`）；装没装桌面外壳。

### 2. 写方案

写下来再动手（平台叫你来的写进 `plan.md`，自己做的给用户看）：这台电脑的情况；每一步做什么、为什么；哪一步可能出问题、怎么退；怎么算做完。会不会丢用户的东西查不清的，停下来问用户，给出选法和推荐。

### 3. 换代码

1. 记下每个仓库现在的提交，退的时候用。
2. 没提交的改动先提交成一个单独的提交，别 `stash` 了忘掉，也别丢。挡路的未跟踪文件拷走，合完对照一遍，用户要的内容合回去；同名但内容不相干的，把用户那份改个名，用到它的地方跟着改。
3. 取最新的版本标签来合（`git fetch <公开仓库的远端> tag <标签>`、`git merge <标签>`），不合没发布的主线。有冲突的看懂两边各为什么改再解：用户改的功能要留住，新版修的问题也要在；解完看一遍差别。
4. 模板、技能的仓库同样做；自己带 `install.mjs` 的（CupCat），升完再跑一次它，重跑不会重复建。
5. 做「各版要多做的」和新版多要的依赖。

### 4. 重启和核对

平台叫你来的，换好代码就停，等空闲、重启、换外壳由平台接着做；出了问题会再叫你。自己做的：

1. 等对话空下来：`node $HOME/CatBox/platform/bin/start.mjs all --wait`。
2. 逐个请求 `/api/ping`、`/term/api/sessions`、`/api/chat/resolve?id=catbox`、`/api/tree`，都要 200；对话数跟升级前一样（动手前先数一遍）。
3. 不对就看日志找根因来修，照「出了问题」；一时修不好的，照「出了问题」第 5 条退回第 3 步记下的提交，再把用户没提交过的改动（第 3 步单独提交的那个）`cherry-pick` 回来，告诉用户卡在哪。
4. 外壳的代码变了（`git diff --stat <原来的提交> HEAD -- platform/app` 有输出）又装着外壳的：`node $HOME/CatBox/platform/scripts/build-app.mjs`。Windows 上外壳开着换不了（退出码 3），请用户在托盘右键「退出 CatBox」后你再跑，打好了请用户重新打开。外壳没换成不影响使用。
5. 告诉用户：从哪版到哪版、碰到什么怎么办的、还有什么要他做。

### 各版要多做的

- 数据换存法、换位置的，新版第一次起来时自己做，不用手动跑：对话的长期上下文从 `.catbox/context.md` 搬到对话自己的 `AGENTS.md`（原件在运行数据目录的 `before-agents-md/`），按对话记的数据改用 uid（旧的在 `before-uid/`）。平台的自动退回和 `self-update.mjs back` 会一起放回去。
- 端口、运行数据目录改过的，所有命令都带上那一组环境变量（见「速查」）。

## 桌面发行版（dmg / zip）

从 Releases 下载 `CatBox-macOS-arm64.dmg` 或 `CatBox-Windows-x64.zip` 装的，程序全在应用里面，没有 Git 仓库，上面「升级」那一节和「更新」按钮都用不上：

- **升级**：不会自动提示新版（「版本」那里显示「开发版」），到 Releases 看。先退出 CatBox（Windows 在托盘右键），下载新包换掉旧应用（macOS 覆盖「应用程序」里的 `CatBox.app`，Windows 换掉解压出来的 `CatBox` 文件夹），再打开。
- **数据在应用外面，换应用不动它**：对话和文档在 `$HOME/CatBox/chats/`；对话清单、归档、设置、钥匙、配对和日志在 `$HOME/.catbox/`。
- **自己加的模板和技能也在外面**：放 `$HOME/CatBox/templates/`、`$HOME/CatBox/skills/`，升级不丢；应用自带的会自动链进去，同名时用你自己那份，删掉你那份、重开应用就换回自带的。工具在应用里面（macOS 是 `CatBox.app/Contents/Resources/catbox/tools/`，Windows 是 `CatBox\resources\catbox\tools\`），换应用后用到时重装。
- **卸载**：退出后删掉应用；对话也不要了，再删 `$HOME/CatBox/chats/` 和 `$HOME/.catbox/`。

## 出了问题

用户说猫窝打不开、对话打不开、更新以后不对劲时，照这里查。**`chats/`、`runtime/` 和 `$HOME/.catbox/` 里的东西不许删、挪、重置**：对话、设置、钥匙都在里面；拿不准就先整个拷一份再动。

1. **先看是哪种装法**：`$HOME/CatBox/.git` 在就是源码安装，照下面做；只有桌面应用的（dmg / zip）程序在应用里面，能做的是退出重开、换成 Releases 里最新的包，数据不受影响。
2. **看服务和日志**：`curl --noproxy '*' http://127.0.0.1:4500/api/ping` 有回应就是主服务起着；再看 `curl --noproxy '*' "http://127.0.0.1:4500/api/chat/resolve?id=catbox"`，不是 200 的，回的 `error` 就是原因。日志在运行数据目录的 `logs/`：`main.log`、`chat.log`、`self-update.log`（Windows 另有 `*.err.log`），从最后一条报错往前看。
3. **重起一次**：`node $HOME/CatBox/platform/bin/start.mjs restart`，它会说起没起来、为什么。
4. **常见原因**：
   - 端口被占（日志里 `EADDRINUSE`，或说被别的程序占着）：找出是谁，别的猫窝就停掉那一套，别的程序让用户关。
   - 开着系统代理，本机的请求被拐进代理（日志里有 502、`bad gateway`）：把 `127.0.0.1,localhost` 加进环境变量 `NO_PROXY` 再重起。
   - Node 太旧或换过位置：`node $HOME/CatBox/platform/bin/setup.mjs --check`，照它打 ✗ 的装。
   - 更新换到一半：`git -C $HOME/CatBox status` 看有没有没合完的；猫窝还打得开的，请用户到「设置 › 通用 › 版本」再点一次「更新」，会从停的地方接着做。打不开的，先看运行数据目录 `upgrade/` 里的 `plan.md`、`progress.txt`（有的话），照「升级」第 3、4 节把合并解完、重启、核对；动手前的原样在各仓库的 `refs/catbox/before-upgrade`。本地改动不要 `reset`、`stash`。
   - 只有桌面外壳没换新：不影响使用。跑 `node $HOME/CatBox/platform/scripts/build-app.mjs` 看它说什么；多半是 Electron 没下载下来（网络），Windows 上外壳开着换不了（托盘右键退出再跑）。
5. **退回上一版**：新版确实有问题、一时修不好才退，先跟用户说一声。`git -C $HOME/CatBox log --oneline -5` 找到更新前的提交，跑 `node $HOME/CatBox/platform/bin/self-update.mjs back <那个提交>`：它停服务、退代码、把那版读得懂的数据放回去、再起来，退掉的留成一个 `catbox-undone-…` 分支。有没提交的改动它不动手，先提交成一个单独的提交，退好以后 `cherry-pick` 回来。不要自己 `reset`：数据换过存法，只退代码会让旧版读不到对话的记录。
6. **修好以后**：告诉用户原因。是猫窝自己的毛病，请用户在「设置 › 通用 › 反馈问题」提一下，日志里的个人信息会先抹掉。

## 从备份恢复（用户换了电脑、东西丢了）

下面的命令在源码版里。装的是桌面发行版（dmg / zip）的，先退出它，照第 1–3 步装源码版再恢复；对话都在 `$HOME/CatBox/chats/`，两种装法是同一处。

1. 新电脑先照第 1–3 步装好。**先别去「备份与仓库」选地方**：一选就马上给这台空的拍快照。工具先装上：`node $HOME/CatBox/platform/bin/tools.mjs ensure restic`（备在 Google Drive 的再装 `rclone`，并请用户在「设置 › 连接 › 账号」授权 Google）。
2. 看有哪些快照，要的是旧电脑拍的（写着「别的电脑」；新电脑的空壳也有几千个文件，别只看文件数）：备在文件夹里的 `node $HOME/CatBox/platform/bin/snapshot.mjs list --repo <放备份的文件夹>`，备在 Drive 的不加 `--repo`。
3. 恢复到一个空的临时目录：`node $HOME/CatBox/platform/bin/snapshot.mjs restore <临时目录> --repo <放备份的文件夹>`。要更早的加 `--at "YYYY-MM-DD HH:mm"`。它停下来说最新一张对话少、少了一大半时，照它给的命令再跑。个别数据坏了会说清哪几处没恢复，别的照样恢复。
4. 里面按旧电脑的绝对路径摆着。先停服务（`node $HOME/CatBox/platform/bin/start.mjs stop`），把其中 `CatBox/chats/` 里的全部内容（带上隐藏的 `.catbox/`）拷进新电脑的 `$HOME/CatBox/chats/`，用户自己加的模板、技能拷进 `templates/`、`skills/`。
   新电脑上已经建过对话的，直接拷会盖掉对话清单，那几段从左栏消失（文件夹还在）。这样做：拷之前把新电脑的 `chats/` 整个另存一份；跟旧电脑同名的文件夹先改名，另存的清单里的 `id`、`dir` 一起改；拷完以后，把另存的 `chats/.catbox/roots.json` 里旧清单没有的那几条，加到现在的 `chats/.catbox/roots.json` 末尾（都是 JSON 数组，`id` 不能重复）；新电脑上归档过的，`chats/.catbox/archived/index.json` 也照样补。都做完再起服务。
5. Agent 的设置和记忆在旧用户目录下的 `.claude`、`.codex`、`.gemini` 里，逐个问过用户再放回 `$HOME` 下。备份里不带密钥，要重填的列在临时目录的「要重新填的密钥.txt」里，由用户自己填。
6. 起服务，跟用户一起看对话、待办都在，再到「设置 › 连接 › 备份与仓库」选备份地方，最后删掉临时目录。无痕对话和视频从来不进备份，找不回来，跟用户说清。

## 卸载（用户说不要了）

1. 先问用户对话要不要留：全部对话、文档和生成的页面都在 `$HOME/CatBox/chats/`，删了就没了（除非选过备份）。要留就先把这个文件夹拷走。
2. 停掉全部服务：`node $HOME/CatBox/platform/bin/start.mjs down`。
3. 删外壳：macOS 删 `~/Applications/CatBox.app`；Windows 先请用户在托盘右键「退出 CatBox」，再删 `%LOCALAPPDATA%\Programs\CatBox`，以及开始菜单和桌面上的 `CatBox.lnk`。
4. 删代码和数据：`$HOME/CatBox`（装过 CupCat 的还有 `$HOME/CupCat`）。数据目录没在 `$HOME/CatBox/runtime/` 的（单独跑的老装法）在 `$HOME/.catbox`。
5. 共享技能的链接：`~/.claude/skills/`、`~/.codex/skills/`、`~/.gemini/skills/` 里指向 `$HOME/CatBox/skills/` 的链接会变成断链，一并删掉。
6. 手机上卸掉 CatBox App；Tailscale 是用户自己的，不要动。

## Windows 上的差别

- 只有「对话」方式，没有「终端」方式（终端方式要伪终端，Windows 上暂不支持）。
- 定时任务、模板服务里写的命令用 Git 带的 bash 跑，写法跟 macOS 一样。
- 桌面外壳是 `%LOCALAPPDATA%\Programs\CatBox\CatBox.exe`：关掉窗口它留在右下角托盘里，退出在托盘右键菜单（退出就把服务一起收掉）。

## 速查

| 什么 | 在哪 |
|---|---|
| 网址 | 主服务 `http://127.0.0.1:4500/`（只听本机）；对话服务 4501（只给主服务转发）；对外的 HTTPS 口 4502（只给配过对的设备和网页版密码登录的浏览器；没配过设备、没开网页版时不监听） |
| 对话与文档 | `$HOME/CatBox/chats/<对话>/`（源码安装和桌面发行版一样），规矩和长期上下文在各自的 `AGENTS.md`，逐级继承 |
| 运行数据 | 源码安装在 `$HOME/CatBox/runtime/`（钥匙、配对、证书、日志），能再生，不进 Git、不备份；对话清单、皮肤语言和 Agent 设置、归档在 `$HOME/CatBox/chats/.catbox/`，随备份走。桌面发行版两样都在 `$HOME/.catbox/`，别当缓存删 |
| 日志 | 运行数据目录的 `logs/`：`main.log`、`chat.log`（Windows 另有 `*.err.log`） |
| 起停 | `node $HOME/CatBox/platform/bin/start.mjs restart` · `stop` · `down`（连按需服务一起收） |
| 换端口、另装一套 | 环境变量 `CATBOX_PORT`（主服务，默认 4500）、`CATBOX_CHAT_PORT`（对话服务，4501）、`CATBOX_SITE_PORT`（对外口，4502）、`CATBOX_HOME`（运行数据目录）；起服务时带上这一组；模板服务的端口跟着整体平移（偏移 = `CATBOX_PORT` − 4500，可用 `CATBOX_SVC_OFFSET` 指定；偏移后要在 1024–65535 之内）；装 CupCat 到这一套跑 `node $HOME/CupCat/install.mjs --port <这一套的主服务端口>`（或直接给根目录 `node $HOME/CupCat/install.mjs <根目录> --port …`），明确给的端口、根目录盖过对话里继承来的环境变量，在一套的对话里替另一套装也不会装偏 |
| 查依赖、重装外壳 | `setup.mjs --check` · `node $HOME/CatBox/platform/scripts/build-app.mjs` |
| 外部工具 | `node $HOME/CatBox/platform/bin/tools.mjs`（看全部）· `… ensure <编号>`（装一个） |
| 模板 | `$HOME/CatBox/templates/<名>/`（`template.json` 写了有哪几页、要哪些工具） |
| 共享技能 | `$HOME/CatBox/skills/<名>/`，自动链进三家 Agent 的技能目录 |
| 跨对话 | `GET /api/chat/list`、`GET /api/chat/read?id=<对话>`、`POST /api/chat/send` |
| 想改猫窝本身 | 在「猫窝」对话里说要改什么；代码的规矩在 `platform/AGENTS.md`，各块细则在 `platform/docs/` |

---

## English (for agents)

When the user asks you to install CatBox from GitHub: `git clone https://github.com/guigulaoshi/catbox.git $HOME/CatBox`, then run `node $HOME/CatBox/platform/bin/setup.mjs --check --lang en`, install whatever it marks ✗ using the hint it prints (Node.js 22.16+, Git — plus Git Bash on Windows — and at least one logged-in agent CLI such as Claude Code), then `node $HOME/CatBox/platform/bin/setup.mjs --lang en` (pass `zh` if the user is talking to you in Chinese; this sets the interface and agent reply language, don't go by the OS or browser locale) to start the services; on macOS and Windows it then builds and opens the CatBox desktop app, which owns the services (starts them on open, stops them on quit), so tell the user to use the app rather than a browser — on Linux hand over the printed URL instead (`--no-app` skips the app anywhere). When handing over, mention that chats and docs live only on this computer and the user should pick a backup in Settings › Connections › Backup & Repository (Google Drive, a folder on an external drive or a synced cloud folder, or "Whole-computer backup" if they already use Time Machine or similar); that row stays red until they do. Don't create test chats in CatBox to verify the install; a template's pages (such as a trip page) live in that chat's right panel inside CatBox, so point the user there instead of opening a separate browser window. Run password-free commands yourself; anything needing `sudo`, a browser login or a system dialog goes to the user. To upgrade, follow “Upgrading” below. Chats live in `$HOME/CatBox/chats/` and are not touched. Works on macOS, Windows and Linux; on Windows only the chat mode is available and the app lives in the tray when its window is closed. The full guide above is in Chinese and is the reference for everything else — settings (step 6, including the settings API you can call yourself: `POST http://127.0.0.1:4500/api/agents` with header `X-Catbox: 1`, e.g. `{ "askBeforeAct": true }` to make agents ask before each step; Codex then asks only when it changes files outside the working folder or uses the network), templates and the CatMoney skill (step 4), phone (step 5), uninstall and the quick reference table; every command there is the same in any language.

### Upgrading

An agent does the upgrade: every computer starts from a different version with different local changes and templates, so look first and never just `git pull`. Either the user clicks **Update** under Settings › General › Version and CatBox starts their agent outside its own services to follow this section, or the user asks you directly (no Update button, the button failed, CatBox won't open) and you do all of it. Never interrupt a chat that is working. Never delete, move or reset anything in `chats/`, the data folder or `$HOME/.catbox/`; copy a file before changing it.

1. **Look.** Is it a source install (`$HOME/CatBox/.git` exists)? Which repositories need it: CatBox itself, official templates and skills under `templates/` and `skills/` that are their own Git repositories, `$HOME/CupCat` if installed; leave the user's own repositories alone. For each: current version, newest version tag, uncommitted changes, local commits, untracked files a new file would overwrite, half-finished merges. Read the release notes in between (GitHub Releases) and the code differences for data moves, dependencies, ports and startup changes. Check new requirements before merging: extract the new tag with `git archive` into a temporary folder and run its `platform/bin/setup.mjs --check` there. Count the chats now so you can compare later. If CatBox started you, most of this is in `survey.json`.
2. **Write the plan** before touching anything (`plan.md` if CatBox started you): the situation, each step and why, what could go wrong and how to undo it, how you will know it is done. If you cannot rule out losing something of the user's, stop and ask.
3. **Change the code.** Note each repository's current commit. Commit uncommitted changes as their own commit; copy blocking untracked files aside and put back what the user needs (same name but unrelated content: rename the user's file and update what uses it). Merge the newest version **tag**, not the unreleased main branch. For conflicts, understand both sides: keep what the user changed and what the new version fixed. Re-run `install.mjs` in repositories that have one. Install anything `setup.mjs --check` newly asks for.
4. **Restart and check.** If CatBox started you, stop here: it waits for chats to finish, restarts, and calls you back if something is wrong. Otherwise run `node $HOME/CatBox/platform/bin/start.mjs all --wait`, then request `/api/ping`, `/term/api/sessions`, `/api/chat/resolve?id=catbox` and `/api/tree`: all must return 200 with the same chats as before. If not, find the cause in the logs and fix it; if you cannot, go back as described in step 5 of “If something breaks” and cherry-pick the commit that holds the user's uncommitted changes. If `platform/app/` changed and the desktop app is installed, run `node $HOME/CatBox/platform/scripts/build-app.mjs` (on Windows, exit code 3 means the app is open: ask the user to quit it from the tray, then run it again). Tell the user what changed, what you ran into, and what is left for them.

Data moves run by themselves the first time the new version starts: each chat's long-term context moves from `.catbox/context.md` to its own `AGENTS.md`, and per-chat records switch to permanent ids. The originals stay in `before-agents-md/` and `before-uid/` in the data folder. The automatic rollback and `self-update.mjs back` put them back.

If this install uses its own ports or data folder, pass the same `CATBOX_PORT`, `CATBOX_CHAT_PORT`, `CATBOX_SITE_PORT` and `CATBOX_HOME` with every command; otherwise you will act on the default install.

### If something breaks

When CatBox or its chats won't open, or something is off after an update. **Never delete, move or reset anything in `chats/`, `runtime/` or `$HOME/.catbox/`**: chats, settings and keys live there. When unsure, copy the folder first.

1. **Which install is it?** If `$HOME/CatBox/.git` exists it is a source install; follow the steps below. With the desktop package only, the program is inside the app: quit and reopen it, or replace it with the latest package from Releases. Data is not affected.
2. **Services and logs**: `curl --noproxy '*' http://127.0.0.1:4500/api/ping` answers when the main service is up. Then `curl --noproxy '*' "http://127.0.0.1:4500/api/chat/resolve?id=catbox"`: anything but 200 carries the reason in `error`. Logs are in `logs/` of the runtime data folder: `main.log`, `chat.log`, `self-update.log` (plus `*.err.log` on Windows). Start from the last error.
3. **Restart**: `node $HOME/CatBox/platform/bin/start.mjs restart` says whether the services came up and why not.
4. **Common causes**: a port is taken (`EADDRINUSE`); a system proxy catches local requests (502 in the log: add `127.0.0.1,localhost` to `NO_PROXY` and restart); Node is too old or moved (`node $HOME/CatBox/platform/bin/setup.mjs --check`); an update stopped halfway (if CatBox still opens, ask the user to click **Update** again under Settings › General › Version and it resumes; if not, read `plan.md` and `progress.txt` in `upgrade/` of the data folder, finish the merge and restart following “Upgrading” steps 3–4; the state from before is kept in each repository at `refs/catbox/before-upgrade`; never `reset` or `stash` local changes); only the desktop shell was not rebuilt (harmless: run `node $HOME/CatBox/platform/scripts/build-app.mjs` and read what it says, usually Electron could not be downloaded, or on Windows the app is still open).
5. **Go back one version** if the new one is really broken: tell the user first, find the commit from before the update with `git -C $HOME/CatBox log --oneline -5`, and run `node $HOME/CatBox/platform/bin/self-update.mjs back <commit>`. It stops the services, goes back, restores data that version can read, starts again, and keeps what was undone in a `catbox-undone-…` branch. It refuses when there are uncommitted changes: commit them on their own first and cherry-pick them afterwards. Do not `reset` by hand; an older version cannot read records stored in the new format.
6. **Afterwards** tell the user the cause. If it is a CatBox bug, ask them to report it from Settings › General › Report a problem; personal details in the log are removed first.

### Restoring from a backup

These commands come with the source install. If this computer has the desktop package (dmg / zip), quit it and do the source install first; both keep chats in `$HOME/CatBox/chats/`.

Install CatBox on the new computer first, but do not choose a location under Backup & Repository yet: choosing one takes a snapshot of the empty install right away. Install the tool with `tools.mjs ensure restic` (plus `rclone` and a Google sign-in for Drive backups). List snapshots with `snapshot.mjs list --repo <backup folder>` (leave out `--repo` for Drive), then run `snapshot.mjs restore <empty temporary folder> --repo <backup folder>`; add `--at "YYYY-MM-DD HH:mm"` for an earlier one. Pick one taken by the old computer (listed as 别的电脑, "another computer"); an empty install also has thousands of files, so do not judge by the file count. If it stops because the newest snapshot has fewer chats or far fewer files, run the command it prints. Files are laid out by their old absolute paths: stop the services, copy everything inside the old `CatBox/chats/` (including the hidden `.catbox/`) into `$HOME/CatBox/chats/`. If chats were already created on the new computer, a plain copy overwrites the chat list and they disappear from the sidebar (their folders stay). In that case: save a copy of the new computer's whole `chats/` first; rename any folder that has the same name as an old one, and change its `id` and `dir` in the saved list to match; after copying, append the entries of the saved `chats/.catbox/roots.json` that the restored one lacks to the current `chats/.catbox/roots.json` (both are JSON arrays; each `id` must be unique); do the same for `chats/.catbox/archived/index.json` if anything was archived there. Start the services only after that. Ask before putting agent settings back. Secrets are never backed up; the list to fill in again is in the temporary folder. Start the services, check the chats with the user, then choose the backup location and delete the temporary folder. Incognito chats and videos are never in a backup.

### Desktop packages (dmg / zip)

If CatBox was installed from `CatBox-macOS-arm64.dmg` or `CatBox-Windows-x64.zip`, the program lives inside the app and there is no Git repository, so neither the “Upgrading” steps nor the Update button applies:

- **Update**: new versions are not announced (Version shows "Development build"); check Releases. Quit CatBox (on Windows, from the tray), download the new package, replace the old app (`CatBox.app` in Applications, or the unzipped `CatBox` folder on Windows) and open it again.
- **Data lives outside the app and is left alone**: chats and docs are in `$HOME/CatBox/chats/`; the chat list, archived chats, settings, keys, pairing and logs are in `$HOME/.catbox/`.
- **Templates and skills you add live outside too**: put them in `$HOME/CatBox/templates/` and `$HOME/CatBox/skills/`; updates leave them alone. The built-in ones are linked in automatically. When names clash yours wins; delete yours and reopen the app to go back to the built-in one. Tools stay inside the app (`CatBox.app/Contents/Resources/catbox/tools/` on macOS, `CatBox\resources\catbox\tools\` on Windows) and are reinstalled when needed after an update.
- **Uninstall**: quit and delete the app; if the chats aren't needed either, also delete `$HOME/CatBox/chats/` and `$HOME/.catbox/`.
