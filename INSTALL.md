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

装完在猫窝左栏「+ 新对话」，选对应的模板。用户要你接着用（比如规划一趟旅行）就在猫窝里新建那段对话去做；模板的页面（行程页这类）在猫窝里那段对话的右栏，做好了让用户切过去看，不要另开系统浏览器。模板要的工具（剪辑要 ffmpeg 这类）没装时，打开那段对话的页会先列出缺什么、一键装；也可以 `node $HOME/CatBox/platform/bin/tools.mjs ensure <编号>`（不带参数跑一遍看全部）。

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
- ★ **额度用完时**：`{ "onLimit": { … } }`，一般不用动：默认等额度恢复自动接着做；界面「额度用完时」还能选停下不动，或按用户勾的顺序换备用模型（没勾的不会用）。
- **语言**：装的时候 `setup.mjs --lang` 已经设了；以后在「语言」里改。
- **备份**：「设置 › 连接 › 备份与仓库」选 Google Drive、某个文件夹（外置盘、云盘的同步文件夹）或「整机备份」。没选这一行是红的；对话和文档只在这台电脑上，务必请用户选一个。
- **账号**：「设置 › 连接 › 账号」里授权 Google（Drive、Photos、YouTube、Health、Gmail）和各平台网页登录，Instagram 粘贴自己 Meta 应用里生成的钥匙。只有模板要用时才需要，授权都在浏览器里由用户完成。
- **手机与网页版**：手机照第 5 步；在别的电脑或手机浏览器里用，在「设置 › 连接 › 网页版」打开，把地址和固定密码给用户。
- **定时任务**：写在对话的 `.catbox/schedules.json`，或在对话里让 Agent 加，在「系统 › 任务」里看和管理；不要用系统的 cron、launchd 或 Agent 自带的定时。

## 升级（用户说有新版、升级一下）

有新版时「设置 › 通用 › 版本」会显示提醒，用户点「更新」就行：猫窝和装过的官方模板、技能一起换新，等对话空下来自动重启。版本那里没有「更新」按钮的老版本，或用户让你来升，照下面做。猫窝和装过的模板是各自的仓库，一起升：

```bash
git -C $HOME/CatBox pull
```

- 从老版本升上来的，先跑一次 `node $HOME/CatBox/platform/bin/chat-agents-migrate.mjs --write`：老版本把每段对话的长期上下文写在 `.catbox/context.md`，新版改用对话自己的 `AGENTS.md`，不跑这步会静默丢掉各段长期上下文。脚本会先原样备份再迁，空跑（不加 `--write`）只列出要改哪些；已经迁过的没有 `.catbox/context.md`，跑了也不会动。
- 再把装过的模板和技能挨个 `git -C <目录> pull`：`$HOME/CatBox/templates/` 下自己带 `.git` 的（旅游 `trip-planner` 这类）；`$HOME/CatBox/skills/` 下自己带 `.git` 的（游戏钞 `play-money` 这类）；装过 CupCat 的是 `$HOME/CupCat`，升完再跑一次 `node $HOME/CupCat/install.mjs`（重跑不会重复建）。
- 有本地改动或 `pull` 合不上：停下来告诉用户是哪个仓库、改了什么，别 `reset`、`stash` 或删掉。
- 都升完 `node $HOME/CatBox/platform/bin/start.mjs restart`，把它打出的网址给用户。
- 外壳代码（`platform/app/`）这次有变（`git -C $HOME/CatBox diff --stat ORIG_HEAD HEAD -- platform/app` 有输出）：跑 `node $HOME/CatBox/platform/scripts/build-app.mjs` 换新外壳。Windows 上外壳开着换不了（退出码 3），请用户在托盘右键「退出 CatBox」后你再跑，打好了请用户重新打开。对话、文档、归档都在 `~/CatBox/chats/`，升级不动它们。

## 桌面发行版（dmg / zip）

从 Releases 下载 `CatBox-macOS-arm64.dmg` 或 `CatBox-Windows-x64.zip` 装的，程序全在应用里面，没有 Git 仓库，上面的 `git pull` 和「更新」按钮都用不上：

- **升级**：不会自动提示新版（「版本」那里显示「开发版」），到 Releases 看。先退出 CatBox（Windows 在托盘右键），下载新包换掉旧应用（macOS 覆盖「应用程序」里的 `CatBox.app`，Windows 换掉解压出来的 `CatBox` 文件夹），再打开。
- **数据在应用外面，换应用不动它**：对话和文档在 `$HOME/CatBox/chats/`；对话清单、归档、设置、钥匙、配对和日志在 `$HOME/.catbox/`。
- **自己加的模板和技能也在外面**：放 `$HOME/CatBox/templates/`、`$HOME/CatBox/skills/`，升级不丢；应用自带的会自动链进去，同名时用你自己那份，删掉你那份、重开应用就换回自带的。工具在应用里面（macOS 是 `CatBox.app/Contents/Resources/catbox/tools/`，Windows 是 `CatBox\resources\catbox\tools\`），换应用后用到时重装。
- **卸载**：退出后删掉应用；对话也不要了，再删 `$HOME/CatBox/chats/` 和 `$HOME/.catbox/`。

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

When the user asks you to install CatBox from GitHub: `git clone https://github.com/guigulaoshi/catbox.git $HOME/CatBox`, then run `node $HOME/CatBox/platform/bin/setup.mjs --check`, install whatever it marks ✗ using the hint it prints (Node.js 22.16+, Git — plus Git Bash on Windows — and at least one logged-in agent CLI such as Claude Code), then `node $HOME/CatBox/platform/bin/setup.mjs --lang en` (pass `zh` if the user is talking to you in Chinese; this sets the interface and agent reply language, don't go by the OS or browser locale) to start the services; on macOS and Windows it then builds and opens the CatBox desktop app, which owns the services (starts them on open, stops them on quit), so tell the user to use the app rather than a browser — on Linux hand over the printed URL instead (`--no-app` skips the app anywhere). When handing over, mention that chats and docs live only on this computer and the user should pick a backup in Settings › Connections › Backup & Repository (Google Drive, a folder on an external drive or a synced cloud folder, or "Whole-computer backup" if they already use Time Machine or similar); that row stays red until they do. Don't create test chats in CatBox to verify the install; a template's pages (such as a trip page) live in that chat's right panel inside CatBox, so point the user there instead of opening a separate browser window. Run password-free commands yourself; anything needing `sudo`, a browser login or a system dialog goes to the user. To upgrade: when a new version is out, Settings › General › Version shows it with an Update button that does everything; on older versions without that button, or when the user asks you to do it: `git -C $HOME/CatBox pull`; when coming from an older version run `node $HOME/CatBox/platform/bin/chat-agents-migrate.mjs --write` once (older versions kept each chat's long-term context in `.catbox/context.md`, the new one uses the chat's own `AGENTS.md`; skipping this silently drops that context; it backs up first and leaves already-migrated chats alone); then `git -C <dir> pull` every installed template and skill repo (folders under `$HOME/CatBox/templates/` and `$HOME/CatBox/skills/` that have their own `.git`, and `$HOME/CupCat` followed by `node $HOME/CupCat/install.mjs`); if a repo has local changes or the pull fails, stop and tell the user instead of resetting; finally `node $HOME/CatBox/platform/bin/start.mjs restart` and hand over the printed URL; if `platform/app/` changed, also run `node $HOME/CatBox/platform/scripts/build-app.mjs` (on Windows, exit code 3 means the app is open: ask the user to quit it from the tray, then run it again). Chats live in `$HOME/CatBox/chats/` and are not touched. Works on macOS, Windows and Linux; on Windows only the chat mode is available and the app lives in the tray when its window is closed. The full guide above is in Chinese and is the reference for everything else — settings (step 6, including the settings API you can call yourself: `POST http://127.0.0.1:4500/api/agents` with header `X-Catbox: 1`, e.g. `{ "askBeforeAct": true }` to make agents ask before each step; Codex then asks only when it changes files outside the working folder or uses the network), templates and the CatMoney skill (step 4), phone (step 5), uninstall and the quick reference table; every command there is the same in any language.

### Desktop packages (dmg / zip)

If CatBox was installed from `CatBox-macOS-arm64.dmg` or `CatBox-Windows-x64.zip`, the program lives inside the app and there is no Git repository, so neither `git pull` nor the Update button applies:

- **Update**: new versions are not announced (Version shows "Development build"); check Releases. Quit CatBox (on Windows, from the tray), download the new package, replace the old app (`CatBox.app` in Applications, or the unzipped `CatBox` folder on Windows) and open it again.
- **Data lives outside the app and is left alone**: chats and docs are in `$HOME/CatBox/chats/`; the chat list, archived chats, settings, keys, pairing and logs are in `$HOME/.catbox/`.
- **Templates and skills you add live outside too**: put them in `$HOME/CatBox/templates/` and `$HOME/CatBox/skills/`; updates leave them alone. The built-in ones are linked in automatically. When names clash yours wins; delete yours and reopen the app to go back to the built-in one. Tools stay inside the app (`CatBox.app/Contents/Resources/catbox/tools/` on macOS, `CatBox\resources\catbox\tools\` on Windows) and are reinstalled when needed after an update.
- **Uninstall**: quit and delete the app; if the chats aren't needed either, also delete `$HOME/CatBox/chats/` and `$HOME/.catbox/`.
