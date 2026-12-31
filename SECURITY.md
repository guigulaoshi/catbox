# Security

## Reporting a vulnerability

Please report security problems privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Don't open a public issue for them. We aim to reply within a week and to ship a fix for confirmed problems as soon as we can. Only the latest release gets security fixes.

## What CatBox protects, and what it doesn't

CatBox runs on your own computer. It has no server of its own, no accounts and no telemetry.

| Area | How it works |
|---|---|
| Local service | The main service (`127.0.0.1:4500`) and the chat service (`4501`) listen only on this computer. Requests are checked against DNS rebinding (the `Host` header), cross-site requests (`Origin`, a required `X-Catbox` header on writes) and framing by other sites. |
| Phones and other computers | The HTTPS port `4502` only answers devices you paired (a one-time code or link from this computer) or browsers that signed in with the web-access password you turned on. It stays closed unless a device is paired, web access is on or a pairing code is waiting (and for 10 minutes after you remove a device). Pairing codes and the password lock out after repeated wrong guesses. Proxied template services (`/svc/<port>/`) only reach ports a chat declared, never CatBox's own ports. One exception to pairing: files of an HTML animation in the video editor are served at an unguessable address that changes on every start, because their sandboxed frame can't send the sign-in cookie; it only reaches that one animation's files. |
| Agents | Agents act without asking by default: they run commands and change files with the same rights you have in a terminal. You can turn on “Ask before acting” in Settings › Agent › Permissions. With it on, Codex asks only when it steps outside its sandbox (changing files outside the working folder, or using the network). |
| Templates and skills | Installing a template or skill means trusting its code, the same as installing any app. Its pages run with CatBox's origin. Only install ones you trust. |
| Prompt injection | Web pages, comments, live chat and other outside text can contain instructions aimed at your agent. CatBox can't fully prevent this; keep "ask before each step" on if your agent reads untrusted text. |
| Web pages in chat folders | Only pages a template or chat declares open inside CatBox. Any other HTML file opens in your system browser, sandboxed, so it can't read CatBox data or call its API. |
| Data | Chats, files and history stay in folders on your computer. Chats go only to the agent you picked. Keys and sign-ins live in `runtime/` and are never exported or backed up; snapshots carry your agents' settings with the secrets removed, and leave out incognito chats. Backups go only where you choose (Google Drive or your own folder). |
| Outside services | Your agent's vendor; Google and Instagram, only if you connect them; OpenStreetMap map tiles and its public routing demo, and Open-Meteo for weather (trip template); the platforms you sign in to (media template); GitHub and package managers when installing tools. |
| Desktop app | Pages run sandboxed with context isolation. Only the main window and this computer's own pages get the app bridge. A remote computer's self-signed certificate must be confirmed by fingerprint the first time. |
| Android app | Plain HTTP is refused except to this phone itself; mixed content is blocked; the computer's certificate is pinned at pairing. Every native bridge method needs a key that is only handed to the paired computer's main page, except reading status (app info, notification, debugging, update and permission state) and switching the light or dark system bars. In web pages, the microphone, camera and location are only available to pages from the paired computer's own origin, and only after you grant the app the Android permission. |

## Not covered

- Someone who already controls your computer or your user account.
- A template, skill, agent or MCP server you installed on purpose.
- Exposing port 4502 to the internet through router port forwarding. Use Tailscale instead.

---

# 安全

## 报告漏洞

请走 GitHub 私下报告：在本仓库的 **Security** 页点 **Report a vulnerability**，不要公开发 Issue。一周内回复，确认的问题尽快修。只有最新版会收到安全修复。

## 防什么、不防什么

猫窝跑在你自己的电脑上：没有自己的服务器，不用注册，没有遥测。

- **本机服务**：主服务（`127.0.0.1:4500`）和对话服务（`4501`）只听本机。请求会查 `Host`（防 DNS 重绑定）、`Origin` 和写操作必带的 `X-Catbox` 头（防跨站），页面不许被别的网站框起来。
- **手机和别的电脑**：HTTPS 口 `4502` 只认配过对的设备（电脑上给的一次性码或链接）和输了网页版密码的浏览器；没配过设备、没开网页版、也没有在等的配对码时这个口不开（移除设备后再留 10 分钟）。配对码和密码连错会锁。模板服务的反代（`/svc/<端口>/`）只通对话声明过的端口，永远不通猫窝自己的端口。只有一个不用配对的例外：剪辑里 HTML 动画的文件走一个猜不到、每次启动都换的地址（隔离的框带不了登录凭据），只取得到那一个动画自己的文件。
- **Agent**：默认直接动手，跑命令、改文件，权限和你自己在终端里一样。在「设置 › Agent › 执行权限」勾上「每步先问」就改成每步先问；其中 Codex 只在越界时才问（改工作目录以外的文件、联网）。
- **模板和技能**：装一个就等于信任它的代码，跟装软件一样；它的页面和猫窝同源。只装信得过的。
- **提示注入**：网页、评论、弹幕这些外来文字里可能藏着冲 Agent 去的指令，猫窝防不全；Agent 要读不可信的文字时，开着「每步先问」。
- **对话目录里的网页**：只有模板或对话声明过的页面在猫窝里打开；其余 HTML 一律交给系统浏览器，并且隔离着，读不到猫窝的数据、调不了接口。
- **数据**：对话、文件和记录都在你电脑的文件夹里，对话只发给你选的那家 Agent。钥匙和登录态放在 `runtime/`，不导出、不备份；快照带的 Agent 设置先抹掉里面的密钥，无痕对话不进快照。备份只存到你选的地方（Google Drive 或自己的文件夹）。
- **会连的外部服务**：你用的 Agent 厂商；Google 和 Instagram（只在你连了的时候）；OpenStreetMap 的地图瓦片和公共路线演示服务、取天气的 Open-Meteo（旅游模板）；你登录的各平台（自媒体模板）；装工具时的 GitHub 和包管理器。
- **桌面应用**：页面跑在沙箱里、上下文隔离；只有主窗口和本机自己的页面能用应用的通道；远端电脑的自签证书第一次要核对指纹。
- **安卓应用**：只许本机用明文 HTTP，禁止混合内容，配对时钉住电脑的证书；原生桥的方法都要带一把只交给配对电脑主页面的钥匙，只有读状态（应用信息，通知、调试、更新、权限的状态）和换系统栏深浅色不用；网页要用麦克风、相机、定位，只给和配对电脑同源的页面，而且要你先在系统里给了应用这项权限。

## 不在范围内

- 已经控制了你的电脑或用户账号的人。
- 你自己装上的模板、技能、Agent 或 MCP 服务。
- 用路由器端口转发把 4502 开到公网。要从外面连，用 Tailscale。
