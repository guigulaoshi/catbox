# 起停、退出、崩溃自愈与自更新

- **起停脚本**：`scripts/start.sh` 是 Mac 命令行入口，补好 PATH 转给跨平台的 `bin/start.mjs`：`restart`（= `boot`，全部收掉再起）、`stop`、`main`、`all [--wait|--force]`、`fresh`、`down`；起停前的判断在 `lib/start-plan.mjs`。Mac 上外壳开着时新服务由外壳起（`lib/start-desk.mjs` 递条子），辅助功能和屏幕录制权限才归 CatBox。起停脚本起的服务不带调用方对话的变量。
- **系统代理**（`lib/os.mjs` 的 `withSystemProxy`）：起服务和拍快照时读一次系统代理（Mac `scutil --proxy`，Windows 注册表），写进 `HTTP_PROXY` 等并设 `NODE_USE_ENV_PROXY=1`；用户自己配的环境变量不覆盖，本机地址一律进 `NO_PROXY`。加了哪几个记在 `CATBOX_PROXY_ADDED`，重启时先去掉再重读，系统代理关了、换了重启服务就跟着变。
- **`all`** 会收掉在线对话：默认有对话在干活或在后台等着就不重启、退出码 1；`--wait` 等它们空下来（最多 10 分钟，在对话里发起的不等发起的那段自己；等的时候记在那段对话的后台里，写明在等谁）；`--force` 直接重启。主服务没在跑时先把它起来再问谁在忙，起不来就只看对话服务自己报的，不让闲着的对话拦住重启。
- **退出就收工**：退出桌面外壳（Mac 菜单、Windows 托盘右键）= `start.sh down` → `bin/down.mjs`：对话服务连同 Agent、主服务、按需服务（`procs.json` 的进程号加各模板 `services` 端口上在听的）、临时进程、试用版、没人认领的残留和无头模拟器全部停掉，手机、平板连着也照停，定时任务不跑。外壳是唯一的「退出」入口；CatBox 在不在只看主服务，主服务不因外壳不在自己收。试用版和无头外壳退出不收正式版。
- **退出前先问**：外壳问 `GET /api/procs/quit`，有对话在干活、或对话的 `busy` 地址说在忙，弹窗列出来问「退出 / 取消」，确认了照样全停。
- **打开**：先收一遍再全新起两个（`bin/start.mjs boot`，窗口停在「正在启动」），所以出了问题退出重开就好。菜单「显示 › 重启服务（等对话空下来）」不退出也能换新代码，输出记在外壳数据目录的 `restart.log`。
- **接上被打断的**：
  - 停时正在干活的对话记进对话服务运行目录的 `interrupted.json`，下次起来报给主服务（`POST /api/chat/resume`），挨个在后台打开并提示被打断过：手头没做完的先发「接着做。」，用户排着的几句跟着一起，平台代发的随后一条一轮；这次停服务是它自己发起的（`runtime/run/restart-by.json`）改发「已经重启好了，不要再重启」。一天以上的不接。
  - 这一轮已说完、只在后台等着的由主服务接（`core/bg-resume.mjs`）：每 30 秒把各对话在等什么连同当时的对话服务（`term.json` 的 `boot`）记进 `runtime/bg-waiting.json`，起停脚本停对话服务之前再叫它当场记一次（`POST /api/chat/waiting/keep`），刚做完的不再当成没做完；后台命令自己又起的 Agent 进程跟着那条命令算，不另列。发现对话服务换了，就发一句写明停了什么、让它查做到哪接着做完。只重启主服务不发，发不出去下一圈再发，一天以上的不接。
  - `pendingWakes` 兜底：Antigravity（`agy acp`）后台任务或子 Agent 写入完成通知、满 15 秒仍空闲没续跑的，发一句唤醒，按时间戳去重。
- **崩溃自愈与熔断**（`core/crash-guard.mjs`、`app/crash-watch.mjs`、`bin/app-watchdog.mjs`）：看门狗守着外壳主进程，用户主动退出（写了 `clean-exit.json`）它也安静退出，崩溃或被强杀就重新拉起。主服务、对话服务、渲染进程和按需服务异常退出自动拉起，10 分钟内最多 3 次；外壳管的那几样第 4 次起停手，真的又起来过才从头数。打开应用时本机服务 30 秒里叫三次没起来，停在 `app/start-fail.html`：写明报错和日志在哪，重试、找日志、复制报错由用户点。异常经 `POST /api/system/crash` + `alerts` 告诉用户（带日志路径，模板服务记进对应对话，别的记进猫窝），同类 30 分钟内去重，停手时必报。
- **更新猫窝自己**（`core/self-update.mjs`、`bin/self-update.mjs`）：每 6 小时用 `git ls-remote` 比对公开仓库的版本标签（认指向公开仓库的远端，不认名字；没有的是开发版，不查也不更新），「设置 › 通用 › 版本」只读缓存。
  - **由 Agent 来做**（`core/upgrade.mjs`、`bin/upgrade.mjs`）：从哪一版来、改过什么、装了什么每台都不一样，固定脚本对不上所有组合。点「更新」时主服务用 `spawnAway` 起 `upgrade.mjs run`，它不在猫窝服务里，重启断不了。平台只做四件事：查事实（`survey`）、动手前留原样（`keep`，没提交的改动也留，`refs/catbox/before-upgrade`）、把活和规矩交给 Agent（`round`）、自己再核对（`unfinished`、`sick`）。
    - 怎么升写在公开版根目录的 `INSTALL.md`「升级」（私有仓库里的源头在 `platform/oss/root/`），从**新版**的提交里取给 Agent 看，老版本升上来也照最新的做法。某一版升级要多做的事写进那一节的「各版要多做的」，写清什么情况下做，不写成一版一条的流水账。
    - 顺序：Agent 查现状、写方案（`plan.md`）、换代码；核对没换到的说清哪里不对再做一回，还不行换下一家 Agent；都不行退回原样，换到一半的样子留成 `catbox-undone-…` 分支（更新那阵子别处的提交也在里面）。换好后由新版的 `self-update.mjs finish` 等空闲、重启、自检，不对劲叫同一家 Agent 接着修（`repair`），修好做重启后的几步（`after`），修不好才退。
    - 要用户定的（`ask`）：退回原样，报进猫窝问，用户定了再接着做。断电停在半路的，再点一次接着做，原样还是第一次留的那份；收尾成功、退好或者之后又改过的，那份作废，下次照当时的样子重新留。重启后的几步没做成不算更新成功，报出来、能重试。
    - 退回连数据一起退：Agent 改过、搬过的文件照 `moved.json` 放回（`putBack`）；退到的那版还不认 uid 的，停好服务把 `before-uid/` 放回（`putOldBack`）；不认无痕另存的（0.0.13 及更早），把运行目录里无痕的几条合回老清单（`core/private-back.mjs`）。手动退用 `self-update.mjs back <提交>`，同样连数据一起。改数据存法、换位置的一律由新版第一次起来时自己做（像 `core/agents-move.mjs`、`core/uid-book.mjs`），原件留底、能放回，不写成要人或 Agent 去跑的步骤；放回的那一步接进 `finish` 的退回里。上一次更新的整个目录留在 `<home>/upgrade-last/`。
    - 做到哪、方案、结果都在 `<home>/upgrade/`，设置页照着显示（`GET /api/update` 的 `upgrade`、`/api/update/plan`）。谁来做：「猫窝」这段用的那家排第一，再是别的登录着、能一次跑到底的（`HANDS`）；一家都没有、或用户在设置里选了「每步先问」的，走下面的 `apply`。
  - `apply` 是没有能用的 Agent 时的脚本做法，也管只差收尾的，按钮任务：猫窝和装过的官方模板、技能先全部查一遍，有本地改动、有冲突或连不上的一个都不动，都行才合进来；用户自己的仓库不碰。
  - `finish` 用 `lib/os.mjs` 的 `spawnAway` 脱开主服务跑：等对话空下来重启两个服务、把更新过的模板正在跑的服务换新、外壳代码变了重新打包重开（只动装着的、指向这一套的外壳，在直播、导出时不动）。做到哪记在 `self-update-run.json`，没做完的报进猫窝。每台都一样、每次都要做的步骤加在 `finish` 里，跑的是新版代码。

- **坏了怎么跟用户说**：主服务答不上时对话服务回 503 带 `main`，对话页说「对话还在，只是暂时打不开」、自己接着试，只有真没有这一段（404）才说「不在了」。猫窝里可能叫不动 Agent 的地方（对话打不开、更新没做完、外壳起不来服务）都给「让 AI 来修」：复制 `lib/rescue.mjs` 拼的一段话，用户贴给命令行 Agent，它照 `INSTALL.md`「出了问题」查。
- **更新后自检**（`bin/self-update.mjs` 的 `sick`、`rollback`）：重启后看主服务、对话服务、「猫窝」这段打不打得开，Agent 换的先叫它修，修不好（脚本换的直接）把各仓库退回更新前再重启，报给用户；更新后又有人提交过或改过的不退。外壳没打成不算更新没成（阶段记 `app`），服务照常用新的，再点「重试」只重打外壳。

## 合回后让正式版生效

网页一合回就是新的，服务不重启就是新网页配旧服务；`worktree-done.mjs` 最后会写明要跑哪条。

- `web/`、`tabs/` 前端：外壳右上角刷新钮亮起，点了换新。`lib/agent/chat.*`、`lib/term/` 前端：开着的对话页空下来（没在打字、没有正在发的、没在录音）自动换成新的，藏着的切过去时换。都不用重启。要不要重启照 `lib/restart-scope.mjs` 判断（只看两个服务加载着的文件），「设置 › 通用 › 版本」、合代码时的提醒、`start.mjs fresh` 都用它。
- `server.mjs`、`core/`、`lib/`：`scripts/start.sh main`（不断对话）。
- `lib/agent/`、`lib/term/` 服务端、`chat-server.mjs` 和它直接间接引到的文件：`scripts/start.sh all --wait`（会收掉在线对话，等它们空下来；在对话里怎么选、怎么跑照 `skills/catbox-restart`；公开版没有该技能时直接跑 `scripts/start.sh all --wait` 或 `node bin/start.mjs all --wait`）。
- `app/`、标志：`node scripts/build-app.mjs`，打包完请用户自己退出再打开（退出会停掉全部服务、断开所有对话；命令行里不在对话中时可用 `scripts/reopen-app.sh`，旧的没退出就报错）。Windows 外壳开着时文件被占、换不了（退出码 3），退出外壳再打。

相关测试：`bg-resume`、`crash-guard`、`app-shell`、`self-update`、`upgrade`、`rescue`、`quit-all`、`system-proxy`。
