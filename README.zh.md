<h1><img src="platform/web/logo.svg" width="48" align="center" alt=""> 猫窝 CatBox</h1>

**猫窝：自己动手搭建你的 AI 工作台。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-zh-dark.png">
  <img alt="猫窝：一段旅行对话和它的行程页" src="docs/images/hero-zh.png">
</picture>

- **Gemini、Claude 随时切换**：Antigravity、Claude Code、Codex 或任何 ACP 协议的 Agent，同一段对话里随时换，换过去接着干。
- **所有功能由你来定义**：每段对话都能长出自己的界面，连猫窝本身也能在对话里改。
- **一切看得见**：Agent 在做什么、改了什么、后台挂着什么、额度还剩多少，都摆在界面上，发生的一切你都心里有数。

免费开源（MIT），免注册，支持 macOS 和 Windows（Linux 可在浏览器里用），手机也能连。

## 快速上手

**方式一：直接下载桌面发行版（免装 Node / Git）**

先在电脑上装好并登录至少一个命令行 Agent（Claude Code、Codex 或 Antigravity CLI），猫窝靠它干活；再到 [GitHub Releases](https://github.com/guigulaoshi/catbox/releases) 下载对应安装包：

- **macOS（Apple Silicon）**：下载 `CatBox-macOS-arm64.dmg`，把 `CatBox.app` 拖进「应用程序」。因安装包未经 Apple 公证，首次打开请右键 `CatBox.app` › **打开**（或在终端执行 `xattr -cr /Applications/CatBox.app`）。
- **Windows（x64 便携版）**：下载 `CatBox-Windows-x64.zip`，解压到任意目录后双击 `CatBox.exe`（无需管理员权限）。首次打开如遇 SmartScreen 拦截，点 **更多信息 › 仍要运行**。
- **升级与数据**：这两种桌面包不会提示新版，升级是下载新包换掉旧应用。对话在 `~/CatBox/chats/`，自己加的模板和技能在 `~/CatBox/templates/`、`~/CatBox/skills/`，设置和运行数据在 `~/.catbox/`，换应用都不影响，见[安装说明](INSTALL.md#桌面发行版dmg--zip)。
- **Android**：在 Releases 下载 `CatBox.apk` 安装，按引导与电脑局域网或 Tailscale 配对。

**方式二：交给命令行 Agent 从源码安装**

直接把下面这句话发给你平时用的命令行 Agent：

> 把 github.com/guigulaoshi/catbox 装到我电脑上，调试到能用。

装好后是一个普通的桌面软件（Mac 和 Windows 都有），打开就能直接用。想在手机上远程链接，直接在电脑上的猫窝里问一句就行。电脑上需要至少一个登录好的命令行版 Agent（Antigravity CLI、Claude Code CLI 或 Codex CLI）。

## 聊到一半随时换Agent

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/switch-zh-dark.png">
  <img alt="随便挑 Agent、模型和强度，额度一眼看到" src="docs/images/switch-zh.png">
</picture>

Antigravity 额度用完了，或者想让 Claude 帮着换个思路看看？不用重开窗口，在当前对话底下直接切就行。猫窝会自动整理一份交接记录，新切过来的 Agent 能顺着刚才的进度接着干。

## 每段对话自带UI

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/apps-zh-dark.png">
  <img alt="剪辑对话旁边是它自己的时间轴" src="docs/images/apps-zh.png">
</picture>

规划旅行时，右边直接是带路线地图的行程页；剪视频时，右边就是能拖能剪的时间线；做游戏道具时，右边直接看打印预览、点一下就打印。Agent 干活时界面会实时刷新，定好时间后，你不在电脑前它也会按点帮你把活干完。

这里有现成的模板和共享技能可以直接装来试试：

- **[旅游猫 TravelCat](https://github.com/guigulaoshi/travelcat)**（模板）：告诉它去哪玩、玩几天，它给你做出一个手机上特别好翻的行程页，按天的路线地图、预订二维码、行前清单和预算全齐。
- **[哈基杯 CupCat](https://github.com/guigulaoshi/cupcat)**（模板）：给个人创作者用的一整套视频工作台。聊着天剪视频、对着提词器录口播、六个平台同时开播看合并弹幕，所有平台数据一页看完。
- **[CatMoney 游戏钞](https://github.com/guigulaoshi/catmoney)**（共享技能）：在家给孩子打印玩的玩具钞票。选好面额和银行名字，直接排好正反面对齐的 PDF，双面打印裁开就是一叠。

想一次性全装上，直接跟猫窝说：

> 把 github.com/guigulaoshi/travelcat、github.com/guigulaoshi/cupcat 和 github.com/guigulaoshi/catmoney 装进我的猫窝。

别人做的模板和技能也能装：在「设置 › 通用 › 模板和技能」贴上 GitHub 链接就行（非官方，风险自负）。你做的放到自己的 GitHub，别人也能这样装，做法见[模板约定](platform/docs/templates.md)。

不想留下来的话题，新建对话时勾「无痕模式」：不进备份，左栏能一键藏起，删掉就真没了。

## 手机和浏览器随时访问

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-zh-dark.png">
  <img alt="手机上的对话列表、这段对话和它的行程页" src="docs/images/phone-zh.png">
</picture>

桌面版是运行在你电脑上的服务器，电脑开着猫窝，你就能直接从手机或者任意浏览器访问它。用 [Tailscale](https://tailscale.com) 配对一次，出门在外也能随时打开接着用，不需要注册。一台手机能同时连好几台电脑（比如家里的 Mac 和公司的 Windows）。安卓有专门的 App（让猫窝帮你装），iPhone、iPad 或另一台电脑直接用浏览器打开就能用。

## 按你自己的习惯随便改

猫窝的代码量很小，从一开始就是为了方便让 Agent 帮你改造而写的，包括改造猫窝它自己。想要加个新页面、做个专属模板，或者改一下界面布局，直接在「猫窝」对话里提需求就行。它会先在独立的试用版里改好、测通，确认没问题再切回你日常用的版本。

[安装说明](INSTALL.md) · [设计文档](docs/design.zh.md) · [English](README.md) · [MIT 许可](LICENSE)
