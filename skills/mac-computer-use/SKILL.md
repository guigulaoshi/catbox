---
name: mac-computer-use
description: 在 Mac 上操控桌面应用、录屏。Agent 自带 computer use 工具时优先用它，没有才用本技能：后台模式（scripts/mac-ax，AX 读写 + 窗口截屏 + 本地 OCR，不抢焦点）或前台直接操作（scripts/mac-input）。普通网页优先用 Web Search / 隔离 browser / Agent 自带主 Chrome 工具 / browser-chrome。Control Mac desktop apps and record the screen. Prefer the agent's built-in computer use tool when available; otherwise use mac-ax (background) or mac-input (direct foreground mouse and keyboard).
---

# 操控 Mac：后台模式和前台模式

- **优先用自带工具**：当前 Agent 自带 computer use 工具（截屏、点击、打字等）时，优先直接用它；没有自带 computer use 时，再用本技能的 `mac-ax` / `mac-input` 脚本。两种方式都遵守下面的边界与安全规矩。

**浏览器与操控分工（先按对象选）**：

| 对象 | 用哪个方式 | 为什么 |
|---|---|---|
| 公开网页 / 查资料 / 查旅游信息 | **Web Search / 脚本 / 隔离无头 `browser`** | 毫秒级读内容，不碰屏幕不抢键鼠 |
| 需登录态的普通网页（看邮件、学校门户、订票、图书馆等） | **Agent 自带的、能操作主 Chrome 的浏览器工具**，没有或用不了再用 `browser-chrome` | 直接操作主 Chrome 标签页，不占键鼠、速度快，用完关掉标签页 |
| 桌面应用（备忘录、访达、系统设置……） | **后台模式 `mac-ax`**（或自带 computer use） | 不抢焦点、不动鼠标、快，用户照常用电脑 |
| 系统文件选择框、自绘画布、AX 摸不到的界面 | **前台 `mac-input`**（或自带 computer use） | 直达坐标，速度快 |

- 应用内置的浏览器面板没有登录态，不算「能操作主 Chrome 的浏览器工具」。
- 在网页上**读**可以走后台：`mac-ax tree Chrome` 读控件和坐标、`mac-ax ocr Chrome` 认字、`mac-ax shot` 截图；要**动**（点、打字、滚、拖）用浏览器工具或前台 `mac-input`。
- 不可撤回的操作（付款、发送、公开、删除）无论哪个模式，执行前都先问用户。

---

## 一、后台模式（桌面应用）

```bash
AX="$HOME/CatBox/skills/mac-computer-use/scripts/mac-ax"
```

### 1. 检查权限与找应用

```bash
"$AX" doctor                             # 只读检查辅助功能与录屏权限，并显示真正的宿主 App（不弹窗）
"$AX" doctor --prompt                    # 缺权限时用：自动调用系统申请接口把宿主 App 登记进列表并打开设置页
"$AX" doctor --prompt --only screen      # 仅补录屏权限时，自动登记并直达「录屏与系统录音」设置页
"$AX" apps                               # 列出运行中的桌面应用、PID 和 Bundle ID
"$AX" windows 备忘录                        # 列出窗口编号、标题与位置（支持应用名/子串/Bundle ID/PID）
```

**缺权限引导规矩**：
- 先跑 `"$AX" doctor`（不弹窗）确认缺少哪项权限；
- 确实需要用户授权时，**先跑 `"$AX" doctor --prompt`**（若只缺录屏则加 `--only screen`），它会自动调用系统主动申请接口（`AXIsProcessTrustedWithOptions(prompt: true)`、`CGRequestScreenCaptureAccess()`）把 `CatBox.app`（或当前宿主 App）登记进系统设置列表并打开对应设置页；
- 然后告诉用户直接在已打开的「系统设置」页面里拨开开关即可，**不要让用户手动点 `+` 找应用文件**（若在 CatBox 桌面版里，用户也可从顶部菜单「显示 › 系统权限」里一键触发）。
- 无人值守测试或仅排查状态时，只跑不带 `--prompt` 的 `"$AX" doctor`，不要弹窗抢焦点。

### 2. 看界面（控件树 + 增量 Diff，省 Token）

```bash
"$AX" tree 备忘录                          # 输出交互与关键文本节点 @a1..@aN 及坐标
"$AX" tree 备忘录 --find "发送"            # 按关键字过滤
"$AX" tree 备忘录 --window "#1" --all      # 指定窗口、展开非交互节点
"$AX" tree 备忘录 --diff                   # 仅输出相对上次快照的 +/~/- 增量变化（无变化输出 unchanged）
"$AX" get 备忘录 @a12                      # 读取完整长文本（不截断，密码框自动脱敏为 ***）
```

### 3. 后台点、写、调菜单、批处理（0 鼠标移动、不碰剪贴板）

```bash
"$AX" click 备忘录 @a5                     # 按上次 tree 的 @aN 点（不移动物理鼠标）
"$AX" click 备忘录 "发送"                  # 或直接按标签 / Role:标签（如 Button:"保存"）
"$AX" set 备忘录 @a3 "今天要买牛奶"   # 后台直接写值并回读校验，绝不覆盖剪贴板
"$AX" menu 预览 --list                   # 先看顶层菜单名（避免猜中英文）
"$AX" menu 预览 "文件" --list            # 看子菜单项
"$AX" menu 预览 "文件 > 导出"            # 后台直接触发菜单项
```

连续多步用 `batch` 一次跑完，减少来回轮次并直接拿最终 `diff`：

```bash
"$AX" batch Calculator --steps '[
  {"op":"click","target":"7"},
  {"op":"click","target":"×"},
  {"op":"click","target":"6"},
  {"op":"click","target":"="},
  {"op":"sleep","ms":100},
  {"op":"diff"}
]'
```

### 4. 自绘界面 / 画布：本地 Vision OCR 与后台单窗截屏

当 AX 树读不到文字（如视频剪辑软件的时间线、Canvas 画面），**先跑本地 Vision OCR**，不把整张图塞进视觉模型：

```bash
"$AX" ocr 预览                           # 后台截该窗口并跑本地中英文 Vision OCR，输出 @oN 与屏幕逻辑坐标
"$AX" ocr-file /tmp/screen.png           # 对任意本地图片跑本地 OCR（不消耗视觉 Token）
"$AX" shot 预览 /tmp/win.png --max-dim 1600   # 真要看画面时再后台截单个窗口（哪怕被挡住也能截）
```

`ocr` 输出的坐标 `[x,y wxh]` 已换算为 macOS 屏幕逻辑点；如果该区域连 AX 点击也不支持，可直接拿中心点和宽高交给前台模式的 `mac-input click`。

---

## 二、前台模式（`mac-input`）

直接移到、点、打字、滚动，一步到位，每一步只留系统反应过来的几十毫秒。首次运行自动编译（和 `mac-ax` 共用缓存目录）。坐标是屏幕逻辑点，`mac-ax tree` / `ocr` 给的坐标直接能用。

```bash
IN="$HOME/CatBox/skills/mac-computer-use/scripts/mac-input"
"$IN" click 640 400                   # 点；--double 双击、--right 右键
"$IN" move 640 400                    # 只移过去（悬停）
"$IN" type 'hello 123'                # 敲英文、数字、标点
"$IN" paste '中文标题'                # 中文和长文字走粘贴，贴完把剪贴板原样还原
"$IN" key enter                       # 单键；组合键加 --cmd --shift --alt --ctrl，如 key a --cmd
"$IN" scroll 600 --at 800 500         # 先移到那一块，再往下滚 600 点（负数往上）
"$IN" drag 100 200 400 200            # 按住拖
"$IN" wait 500                        # 等界面反应
"$IN" where                           # 现在鼠标在哪
"$IN" click 640 400 --dry             # 只打印计划，不真动（调试用）
```

**规矩**：

1. 开始前跟用户说一句：「接下来要用前台操控屏幕，先别动鼠标键盘，做完告诉你。」用户在用电脑时不开始。在 CatBox 里运行时，先占 `screen` 锁亮起屏幕右上角「请勿操作键鼠」浮窗（`mac-input` 每次执行前台操作会自动续占 `screen` 锁，别的对话占着时等 60 秒，等不到退出 75、不动键鼠；使用 Agent 自带 computer use 工具时，开始前向 `${CATBOX_API:-http://127.0.0.1:4500}/api/locks/take` 发 POST（带请求头 `X-Catbox: 1`）传 `{"name":"screen","chat":"<对话编号>","what":"正在做什么","hold":true}`，做完向 `/api/locks/give` 发 POST（带 `X-Catbox: 1`）传 `{"name":"screen","chat":"<对话编号>","hold":true}` 收掉浮窗）。
2. 先把要操作的窗口切到前台（`osascript -e 'tell application "Google Chrome" to activate'`），网页要在前台、可见、有焦点时才动。
3. 每一步先看再动：`mac-ax tree "Google Chrome" --find …` 拿按钮坐标和大小，读不到用 `mac-ax ocr` 或截图，点它的中心。
4. 点、打字、滚动、拖动、按键用 `mac-input`；网页上不用 `mac-ax click/set`（不少网页不认）。
5. 中文用 `mac-input paste`，英文短词用 `mac-input type`。**地址栏一律粘贴、不逐字敲**：`mac-input key l --cmd` 选中地址栏，`mac-input paste '<完整网址>'`，再 `mac-input key enter`；自带 computer use 工具的也一样，⌘L 后用工具的剪贴板或 `pbcopy` 放好网址、按 ⌘V，原来剪贴板里的内容用完放回去。
6. 等界面反应用 `mac-input wait`，再看一眼结果才做下一步。
7. `mac-input` 退出码 3 表示鼠标被人动过（离上一步停的位置变了）：立刻停手问用户，不加 `--force` 硬来。
8. 做完把鼠标移到不碍事的地方，释放 `screen` 锁（向 `${CATBOX_API:-http://127.0.0.1:4500}/api/locks/give` 发 POST，带请求头 `X-Catbox: 1`，传 `{"name":"screen","chat":"<对话编号>","hold":true}`）收掉屏幕浮窗，告诉用户「做完了，可以用电脑了」。

### 截屏

```bash
"$HOME/CatBox/skills/mac-computer-use/scripts/mac-ax" shot "Google Chrome" /tmp/win.png --max-dim 1600   # 截单个窗口
screencapture -x /tmp/screen.png                  # 整屏，不出声
```

整屏截图是 Retina 像素，`mac-input` 用逻辑点；比例 = 截图宽 ÷ 屏幕逻辑宽（一般是 2）。`mac-ax` 输出的坐标已经是逻辑点。

### 系统文件选择框填路径

网页点「上传」弹出系统选择框后，用「前往文件夹」**先跳到目录、再选文件**。贴完路径**不要按回车**：贴的是目录还是文件、末尾带不带「/」都一样，回车会把整个选择框关掉。要双击下拉里的首项。`AX`、`IN` 照前两节设好：

```bash
"$IN" key g --cmd --shift                 # 打开「前往文件夹」；里面留着上次的路径
"$IN" key a --cmd                         # 先全选，粘贴才是整条换掉，不接在上次的后面
"$IN" paste '/Users/me/Movies'            # 只贴目录，不贴到文件名
"$IN" wait 800                            # 等下拉列表出来
"$AX" windows "Google Chrome"             # 选择框的位置和大小 [x,y 宽x高]
screencapture -x -R<x>,<y>,<宽>,<高> /tmp/panel.png   # 看图找高亮的首项；下拉的高低每次不一样，不写死坐标
"$IN" click <首项x> <首项y> --double      # 双击首项进目录
```

- 下拉列表是系统另一个进程画的：`mac-ax tree` 里没有它，`mac-ax ocr` 也认不到，只能截图看。图上的点换成屏幕坐标：选择框的 x、y 加上图上的像素除以缩放比例。
- 双击完再截一次图，看清进的是要的那个目录，再点选目标文件，确认选中后按「打开」。
- 每次按键前确认选择框在最前面；背后往往就是没提交的发布页，键落到那里会误触。

## 三、录屏

依赖 `ffmpeg`（没装就 `node ~/CatBox/platform/bin/tools.mjs ensure ffmpeg`）：

```bash
ffmpeg -f avfoundation -list_devices true -i "" 2>&1 | grep -i "capture screen"   # 找屏幕编号，如 [3] Capture screen 0
ffmpeg -y -f avfoundation -framerate 30 -capture_cursor 1 -i "3:none" -t 60 /tmp/rec.mp4
```

需要后台持续录、做完再停时，在 CatBox 里用 `catbox-run.mjs` 起（去掉 `-t`），录完发 `SIGINT`（`kill -INT <pid>`）让 `ffmpeg` 正常写完封装头。
