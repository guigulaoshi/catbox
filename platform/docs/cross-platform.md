# 跨系统的写法

底线见 [AGENTS.md](../AGENTS.md)「跨系统」；这里是兼容层怎么分和常见坑。

- 分叉的地方，各系统的那几行放在一起。查系统信息的命令（进程表、端口）慢且会超时：拿空了当「不知道」不当「没有」，一轮里共用一份，别反复起。
- 兼容层分两层：`lib/portable.mjs` 不依赖仓库里任何文件，管是不是 Windows（`IS_WIN`）、PATH 叫什么（`pathKey`）、补 PATH（`withPath`）、找命令（`which`）、拆一行命令（`splitCommand`）、起命令（`command`：npm 装的 `.cmd` 直接起它背后的程序，参数原样；认不出的（`npm`、`npx`、手写的批处理）经 `cmd.exe` 起，带 `& | < > ^ % "` 的参数直接报错）、起 Python（`python`、`venvPython`）；`lib/os.mjs` 在它之上管跑 shell 命令（Windows 用 Git bash）、收进程树、查端口、系统通知、软链目录、插电不睡。平台代码调 `lib/os.mjs`，别处不直接写 `/bin/zsh`、`lsof`、`ps`、`osascript`、`process.kill(-pid)`；桌面外壳自己的系统差别只在 `app/os-shell.mjs`。
- 模板和技能要导成独立仓库，不能引用平台：用拷进自己目录的那份 `portable.mjs`（位置登记在 `lib/portable.json`，改了源头跑 `node platform/bin/portable-sync.mjs`；拷贝跟源头不一样、拷了没人 import 都会被测试拦）。进平台仓库的新模板要用先加进清单再同步（只给自己用的照 `docs/templates.md`「从零做一个」自己拷），不用了就从清单去掉并删拷贝。缺的系统差别先加进 `lib/portable.mjs` 再用，不在模板里另写一份。
- 写代码和测试时：
  - 拼路径用 `path.join`，比路径先统一分隔符；认真实路径用 `realpathSync.native` 或 `fs/promises` 的 `realpath`（不带 `native` 的不展开 Windows 的 8.3 短名；只有拿 `process.argv[1]` 判断入口的除外）。
  - 文件内容比较不靠换行（Windows 的 Git 签出成 CRLF；测试建的仓库要比内容就设 `core.autocrlf=false`）；读人或 Agent 会手改的 JSON 先去掉开头的 BOM（`readJson`、`readJsonStrict` 已经去了）；子进程输出按 UTF-8 读（Python 照 `test/python-utf8.test.mjs` 的写法）。
  - `package.json` 的脚本不用 `$(…)`、管道接 `grep`、`rm -rf` 这类只有 Unix shell 认的写法（要挑文件写成 Node 小脚本）；`node --test` 都带 `--test-timeout`，也不只给目录（Node 22 不认）；只支持某些系统的包在 `package.json` 写 `os`。
  - 测试要拿临时目录当用户目录时用 `test/_userdirs.mjs` 的 `fakeUser`，不只换 `HOME`（Windows 认 `USERPROFILE`、`APPDATA`）；测试进程往这台电脑真的外壳数据目录、装好的 App 里写会被 `test/_tmp.mjs` 当场拦下、算没过。
  - 测试缺工具（浏览器、Python 库、ffmpeg）要跳过并写明原因，不能卡住：起了本地服务再起浏览器失败时先关服务。
- PowerShell 一律 UTF-8：起命令用 `psArgs(脚本)`，不拼 `-Command "…"`（外面再套一层 shell 会先把 `$变量` 展开掉）；落成 `.ps1` 用 `ps1File(脚本)`，`param(…)` 留在第一句；PowerShell 5.1 里不用 `>`、`*>` 写文件（写出来是 UTF-16），用 `Out-File -Encoding utf8`。
- 只在 Windows 上才暴露的问题：在 `test/windows-only.test.mjs` 照原样造出那个场景，别的系统跳过；新加的先在实机上确认旧代码会挂、新代码能过。推送和导出自动在 Windows 实机上跑，中途要单独验跑 `node platform/bin/win-check.mjs <仓库目录...>`；GitHub 的 Windows CI 只跑一部分、没有浏览器，不能代替实机。
