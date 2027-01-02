# 账号连接、外部工具与共享浏览器

- **平台级连接**（`core/connections.mjs`、`core/google-auth.mjs`、`app/web-logins.mjs`）：Google（Drive / Photos / YouTube / Health / Gmail，钥匙在 `runtime/connections/google/`）与各平台网页登录（B站、抖音、视频号、小红书、YouTube 后台、TikTok，登录态在桌面外壳共享登录空间 `persist:logins`，经 `/api/connections/shell` 报到）以及粘贴钥匙的 Instagram（`core/instagram-auth.mjs`，钥匙在 `runtime/connections/instagram/`）统一归平台管，所有对话都能用（用法见 `skills/catbox-connections`）。
  - 模板用 `connections`（`["google:photos", { id, scopes }, "bilibili"]`）声明，平台据此算「谁在用」；没人用的标「闲置」，用户在「设置 › 连接」确认后才删除。
  - 粘贴的钥匙（Instagram）：先问出是哪个账号、该用哪个接口才存（Unified Login 问 `graph.facebook.com`，Instagram Login 问 `graph.instagram.com`，两个都试）；后一种按时续期（头一次满一天，之后每 7 天），前一种续不了、每天问一次还能不能用，试用版都不问；到期或接口明说钥匙不行才记成失效并提醒用户；删除只删本机那份。
  - 删网页登录清 Cookie。Google 按用途分行，各算使用方与闲置；Health 和 Gmail 分别单独授权；删其中一项＝吊销含它的那把钥匙，按那把里剩下的范围重新授权一次，别的钥匙不动。
  - 换 Google 令牌时只有 400、401 算授权失效（记下来、退避、提醒用户）；别的是谷歌一时没回应，接口回 503、不记，调用方过会儿再试，不叫用户重新授权。
  - 代码仓库（GitHub）与备份目标是平台基础设置，在「备份与仓库」一组，不算账号连接。备份往 Drive 传时用 Google 连接的 Drive 授权（备份选的是 Drive 或没选过时，Drive 的使用方显示「平台备份」）。
- **Gmail**（`core/gmail.mjs`）：Agent 用 `POST /api/connections/gmail` 查未读、搜邮件、读正文与附件、按消息编号标已读；平台核对目标邮箱并保管凭证。接口见 `skills/catbox-connections`（装有 `skills/check-inbox` 时可照它核对收件箱）。
- **工具目录往下传**：起 Agent、终端和模板服务时带 `CATBOX_TOOLS_DIR`（这一套的 `tools/` 绝对路径，`lib/places.mjs` 的 `toolsEnv`）。模板和技能的脚本先认它，没有再照自己的规矩找：模板可能是软链进来的，按真实路径往上找不到这一套。`CATBOX_TOOLS` 是指定实例用哪份工具的开关，不往下传。
- **工具清单**（`platform/tools.json`，`core/tools.mjs`，`bin/tools.mjs`）：平台和模板要用的外部工具先登记进清单，不在技能或安装说明里另写装法：名字、中英文用途、大概多大、怎么判断装好了（PATH 里的命令、路径，`*` 结尾按前缀）、Mac / Windows / Linux 各怎么装（`run` 平台直接跑，命令打一行 `progress <0–100>` 报进度、没装上打一行 `why <原因>`，页面照着显示；`needs` 要先有 brew / winget / npm；`user` 要密码或手动下载，只给用户看）；`managed` 的装在 `tools/<编号>/`、装好写 `tool.json`，能在「开发 › 依赖」删。
  - 按需装：`requiresTools` 里必须的没装时，外壳打开模板页先换成 `tabs/need/`（缺什么、多大、一键装或给命令），装好经等待页换回；可选的由用到它的功能跑 `node platform/bin/tools.mjs ensure <编号>`（几百兆以上退出码 3 先问用户，同意了加 `--yes`；要用户自己装的退出码 2 并打印命令）。
  - 「开发 › 依赖」：猫窝列全部工具与共享技能（装没装、多大、谁在用，没人用的标「闲置」），其余对话只列本模板的工具和本对话用到的技能。装好、删掉发 `tools` 事件。
- **共享免弹窗浏览器**（`~/CatBox/tools/browser-mcp/`）：统一注册给三家 Agent：`browser`（无头 `chrome-headless-shell`、独立隔离，不弹窗）与 `browser-chrome`（经官方扩展复用主 Chrome 登录态，配置 `runtime/browser-extension-token` 后免弹窗）。什么网页用哪个见总规范；那条由 `core/chats.mjs` 下发给每段对话并写入导出版根目录 `AGENTS.md`，技能里写到时照同一说法。

相关测试：`tools`、`ui-tools`、`tree-and-auth`、`repo-rules`。
