# 独享资源（`core/locks.mjs`）

整台电脑只有一份、一次只能一段对话用的，先拿锁再用：电脑屏幕 `screen`、本机主浏览器 `chrome`、Windows 实机 `windows`、USB 手机和模拟器 `adb:<序列号>`。能隔开的（各用各的目录、端口）先隔开，隔不开的才锁。

- **拿锁**：命令行 `bin/lock.mjs <资源名…> [--what 在干什么] -- <命令…>`，脚本里 `lib/lock-client.mjs` 的 `withLock`。改动装机、重启那一步由脚本自己拿（`win-check`、`win-deploy`、安卓装机已接），不靠 Agent 记。
- **要几样一次全申请**（`lock A B -- <命令>`、`withLock([A, B], …)`，全拿或一个都不拿）。同一段对话拿着一把时，不管哪个进程再申另一把都直接拒绝（退出码 75，写明占着什么）：不嵌套、不另开一条命令分着拿，等前一条做完再申。同一票里的子进程用外层拿着的不用再拿（`CATBOX_LOCK_HELD`）；按对话占的（`adb`、`screen`）有时限，不算在内。
- **排队**：先来先轮，拿锁的进程没了自动放。排队的对话算后台忙，「开发 › 进行中」列在等谁；「开发 › 资源」列谁在用、谁在等，能强制放开。主服务重启后谁占着照旧认，排队的等它回来接着排；电脑重启过就全清。
- **屏幕**：持有 `screen` 时桌面外壳（`app/screen-overlay.mjs`）在主屏右上角显示不抢焦点、鼠标穿透、置顶的「请勿操作键鼠」浮窗（占用对话与正在做什么），释放后收起；窗口必须 `fullscreenable: false`，被系统拉大就当场收掉、停用到下次打开；`mac-computer-use` 前台脚本 `mac-input` 自动续占。
- **手机和模拟器按对话占**：
  - 对话里敲 `adb` 先走 `bin/agent-path/adb`（`bin/adb-lock.mjs`），碰设备的命令自动替这段占住，接着用不用再拿，它自己的脚本照常能用。
  - 说完话一分钟没用、或忙着但 10 分钟没用就放；早用完了跑 `bin/lock.mjs --release adb:<序列号>`。
  - 别的对话占着时等 60 秒，等不到退出码 75 并写明谁在用：先做别的，不绕开。
  - 登录 shell 会把 PATH 重排，`which adb` 不是 `agent-path/adb` 时改用 `node platform/bin/adb-lock.mjs <同样的参数>`。
  - 试用版里的对话也去正式版拿这把锁。

相关测试：`locks`、`screen-overlay`、`ui-resources`。
