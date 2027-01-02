# 做页面

平台页、模板页、对话里的网页都照这里做。

- **移动端布局（`<= 820px`）**：顶部固定三主 Tab（列表 / 对话 / 页面，点击与左右滑动同步），右侧「页面」内所有功能页签统一固定在底部 Tab 栏（适配安全区）；全屏模式统一铺满到屏幕挖孔区（display cutout），各模板页面自己避让：外壳给全屏的页面发 `{ catbox: 'safe', top, right, bottom, left, exit }`（像素，不全屏全是 0；`exit` 是右上角退出钮占的宽，顶栏右边有按钮的让开），页面记进 `--safe-top` 等 CSS 变量，样式写 `max(env(safe-area-inset-top, 0px), var(--safe-top, 0px))`；不能只写 `env()`，安卓上框里它恒为 0。
- **国际化（i18n）统一规范**：
  1. **语言下发协议**：CatBox 外壳统一给右栏所有页的 iframe URL 注入 `?lang=zh|en`（与 `?tone=dark|light`），并在加载与切换时向 iframe `postMessage({ catbox: 'lang', lang })`（与 `{ catbox: 'tone', tone }`）。所有模板页面均按 `?lang=zh|en` > `postMessage({ catbox: 'lang', lang })` > 本域 `localStorage`（统一键名 `catbox.lang`） > 浏览器语言（`navigator.language` 以 `zh` 开头走 `zh`，其余走 `en`） > 兜底默认 `en` 读取，禁止硬编码轮询 `4500/api/theme`。平台的界面语言由安装参数（`setup.mjs --lang`）写入；未写入的全新安装第一次打开时按浏览器语言定下并记住，之后照设置。
  2. **翻译与样式规范**：平台内置页走 `platform/web/i18n.js`；模板页面自备词典（同一模板内可共享一份 `lang.js`）。所有用户数据/专有名词必须标 `translate="no"`；所有按钮、页签、徽章与分段控件必须 `white-space: nowrap` 防止英文折行。
  3. **自动验收门禁**：改动界面后用 `node ~/CatBox/platform/bin/audit-i18n.mjs <url...>` 跑无头 `chrome-headless-shell` 巡检，自动拦截残留中文、按钮折行与横向溢出。
- **主题（深浅色）统一规范**：外壳给右栏所有页和弹窗的 iframe URL 统一注入 `?tone=dark|light`，加载和切换时再发 `postMessage({ catbox: 'tone', tone })`；平台自带页引 `/theme.css`；模板页面统一在 `<head>` 样式表之前同步引入同步拷贝 `tone.js`（源头 `platform/web/tone.js`，登记在 `platform/lib/portable.json`；单文件自包含页在 `<head>` 样式前内联同等逻辑），统一写入 `:root[data-mode="dark"|"light"]` 和 `color-scheme`（不另造 `data-tone` / `data-theme`），避免深色模式下刷新首帧闪白，`platform/test/tone-one.test.mjs` 拦着。
- **等数据要有加载动画**：页面要读的不是页面本地就有的信息（接口、本机服务、远端），等的时候一律显示加载动画，不留白、不先显示「没有」再变：平台页面在要填数据的地方先放 `/loading.css` 的 `.cb-loading`，数据来了换掉；模板页面用同步过去的同一份（`platform/lib/portable.json` 登记，源头 `platform/web/loading.css`）。圈的大小、样子、动画、落点都由这一份定死，页面和模板只挑类名，不改宽高、边距、位置，不写行内样式：整页在等加 `cb-page`（和外壳垫在框底下的圈同一点），并排几栏里的一栏加 `cb-pane`，页面里的一块什么都不加，盖在图、视频、地图上加 `cb-cover`，一行里的小位置加 `inline`；框底、样式表到之前用 `/loading.svg` 写 `center 30% / 26px`（按钮、勾选框在等就写 `aria-busy="true"`，字后面自己转；刷新这类图标自己转的用 `cb-spin .9s linear infinite`），`platform/test/loading-one.test.mjs` 拦着。读完确实是空的才显示空白默认态；外壳在载入右栏页面和弹窗时垫加载动画。
- **点了马上有反应**：按钮按下去当场要看得出点上了（按下变淡，见 `platform/web/shell.css`）；点了要等网络或服务的，当场转圈或换成「正在…」，等真做完或失败了才变回来，不设固定时长，等的时候再点不重复发。
- **不把原始错误露给用户**：右栏页面缺数据、缺文件或服务没起来时，一律显示空白默认态或说明页，不出现 JSON 报错、堆栈或浏览器连不上的错误页。页面自己的脚本、样式没取到（服务正重启）时自动重载、救不回来写「没连上」给重试：平台页由 `web/shell-heal.js` 管，模板页由 `tone.js` 里的那段管，不另写。模板的生成型页面（`tabs` 里用 `file` 指向对话里生成的文件）必须同时声明 `empty`（模板目录里自包含的默认空白页，`{{name}}` 会换成对话名），缺文件时平台代为显示、文件生成后自动换成真页面；没声明的由平台显示「页面还没生成」。服务型页面（`url` 指向本机服务）连不上时平台显示等待页（能一键启动），服务起来自动换回。页面自己读不到数据时也要显示空白默认态。`npm test` 会拦下没声明 `empty` 的生成型页面。
- **刷新后留在原处**：不管是点刷新钮、页面自动刷新还是整页重载，刷新前在哪个子页、选着哪个筛选、打开哪个目录，刷新后还在那里，不跳回第一个。有子页或切换的页面用共用的 `catboxKeep`（源头 `platform/web/keep.js`，按页面和对话分开记在 `sessionStorage`；平台页引 `/raw/catbox/web/keep.js`，模板页引同步过去的 `keep.js`）；要跨天记住的自己存 `localStorage`，无痕对话不存。记着的那一项没有了就回默认。`platform/test/keep-place.test.mjs` 拦没接的。
- **页面自动刷新**：改动对话的静态页或 `icon.svg` 后外壳自动防抖刷新（跳过 `keep: true` 与 `busy`）；构建脚本亦可调 `POST ${CATBOX_API:-http://127.0.0.1:4500}/api/ui/reload`（带 `X-Catbox: 1`，可选 `{ id, tab }`：`id` 是对话编号（Agent 里有 `CATBOX_EDIT_ID`），`tab` 是页编号、要和 `id` 一起写）立即刷新。

相关测试：`keep-place`、`ui-keep-place`、`tone-one`、`loading-one`、`safe-area`、`empty-states`、`ui-tab-heal`、`ui-template-heal`。
