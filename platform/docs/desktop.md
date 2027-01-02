# 桌面外壳、多台电脑与网页版

- **打包**：Mac、Windows 共用 `app/main.mjs`，系统差别只在 `app/os-shell.mjs`。`scripts/build-app.mjs` 打本机版（Mac → `~/Applications/CatBox.app`；Windows → `%LOCALAPPDATA%\Programs\CatBox\CatBox.exe` 加开始菜单与桌面快捷方式），`setup.mjs` 装完自动打并打开；`scripts/build-release-app.mjs` 打零依赖自包含的 `CatBox-macOS-arm64.dmg` 与 `CatBox-Windows-x64.zip`，内置导出的平台代码、复用 `ELECTRON_RUN_AS_NODE=1`。
- **窗口排布**：「窗口 › 移动与调整大小」管半屏、居中、铺满、还原（`app/os-shell.mjs` 的 `windowMenu`）；Mac 上顶边 5px 和红绿灯那块不设成拖动区，留给系统缩放（`test/window-move.test.mjs`）。
- 只有 `app/` 打进 `app.asar`：里面的程序只能引 `app/` 里的文件、node 自带模块、`electron` 和 `app/package.json` 的 `dependencies`，要用平台里的代码就在 `app/` 里自带一份。
- **框的跳转**（`app/nav-guard.mjs`）：页面自己嵌的外站照常载入、绝不弹浏览器；已载入的框点去或被转去外站的交给系统浏览器（地图、YouTube 嵌入除外），对话页的外链一律交给系统。
- **手机和电脑多对多**：一台电脑配几台手机（`lib/devices.mjs`），一台手机或桌面外壳也能配几台电脑；配新电脑加进来不覆盖、切过去。电脑名来自 `lib/os.mjs` 的 `computerName`，经配对接口和 `/api/tree` 的 `computer` 报给客户端。
  - 安卓壳按证书指纹各记一台的地址、配对、离线版和名字；顶栏左边显示现在连的电脑名，点开能换、移除、添加（桥 `host.list / host.use / host.remove / host.add`），离线小条和连不上的整屏页也能换。
  - 桌面外壳（`app/hosts.mjs`）在 `userData/hosts.json` 记本机和已配对远端（含局域网自签证书指纹 TOFU），在「设置 › 连接 › 电脑」、菜单栏「电脑」、断线页 `app/remote-fail.html` 与离线小条切换、添加或移除。上次停在远端的下次直接连远端、不起本机服务，切回本机时按需起；退出只收在跑的本机服务、绝不碰远端。连远端时标题标 `CatBox · <电脑名>`，并隔离本机专属能力（选本地目录、加载本机插件、上报网页登录）。
- **网页版**：固定密码在「设置 › 连接 › 网页版」（`tabs/settings/web-access.js`、`GET/POST /api/devices/web`）开关与重置；浏览器打开外网地址（`web/pair.html`、`GET /api/devices/auth-mode`、`POST /api/devices/login`）输密码登录即发设备凭据并记入设备列表；锁着时 `auth-mode` 带剩余秒数 `retryAfter`，刷新登录页接着倒数。设备被移除、密码被重置后带着旧凭据回到登录页，`auth-mode` 的 `why`（`removed` / `password`）告诉它原因，页面写一句；那台靠这句清掉存着的对话（[offline.md](offline.md)「设备被移除以后」）；`devices.json` 的 `gone` 只记旧凭据的 sha256，留一年。iPad 的 Safari 把自己报成 Mac，登录页带 `touch` 说明是触屏，只用来起名和认手机，不当凭据。设备列表里标出「这台」，有同名的才多写地址尾段（只存最后一段）。移除设备只作废它的凭据，知道密码的还能再登，要彻底断开就重置密码。重置密码时，用密码登录的设备（`devices.json` 里 `by: 'pw'`）全部退出、连接当场断开，点重置的那台除外；用配对码连的不受影响，以前连的没记怎么连上的（没有 `by`）不动、告诉用户有几台。

退出、启动、崩溃后拉起见 [lifecycle.md](lifecycle.md)。

相关测试：`build-app`、`ui-hosts`、`desktop-hosts`、`web-access`、`site-gate`。
