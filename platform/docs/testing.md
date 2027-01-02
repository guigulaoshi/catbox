# 测试档位、记录与测试框

四类怎么分、什么时候跑、写测试的规矩见 [AGENTS.md](../AGENTS.md)「测试」；这里是跑法细节和「开发 › 代码」的测试框。各测各的：平台、配了 `test` 的模板各有自己的提交、推送。

## 提交（`npm test`，`bin/test.mjs`）

- **工作树里只跑受影响的**，整档由每晚推送前那次兜底（推送前、别处直接跑 `npm test`、公开版都是整档）：
  - 提交档挑跑到过改动那几行的（`pickCommitTests`），加上自己改了的、对照表里没有的、用到改了的测试零件的、列过添删文件那个目录的，和总跑的几份（`SMOKE`）。改了测试工具、依赖清单，或还没有对照表，就整档跑。
  - 推送档挑专管这处的（`pickPushTests`），累计到 60 秒为止；备份、删数据、设备、离线、升级、钥匙这类，改到它们专管的代码就必跑、不限时间。剩下的当场列出名字，留给夜里。再加上改了界面文字时还认旧文字的。
  - 对照表 `test-touch.json` 由推送前那次记（提交档 `bin/test.mjs --map`、推送档 `--push`；`test/_touch.mjs` 收，页面文件和当文字读的整份算，脚本按真跑到的行算，进程被强杀的整份算），带着记它那时的提交，行号按那时到现在的差别去对。
  - 工作树里要整档跑加 `--all`。只跑了一部分的记录带 `picked`，推送前不当整档过了。
- 按上次各文件的耗时从长到短排着跑，整轮共用一个无头浏览器（`CATBOX_PW_WS`）；提交档没过就不再跑推送档的。
- 只在 WebKit 上坏的用 `test/_browser.mjs` 的 `openWebkit()` 测，放推送档；没装 WebKit 的电脑跳过，不算没过。
- 超时看最近三次机器不忙时跑的中位数：开跑时一分钟负载不超过 CPU 数，别的对话也在跑东西时不算。
- 模板的提交档是 `template.json` 的 `test.command`（`node bin/test.mjs --template <模板>`）。只跑模板的某几份时在后面跟绝对路径；直接 `node --test` 的环境（临时目录这些）跟推送档不一样，过了不算数。
- 工作树里半路跑的不直接写进 `main` 的柱状图：通过的先暂存到 `dev-tests-pending.json`（连同分支改动的补丁指纹），没过的不记、并划掉同一份代码以前暂存的通过，合回 `main` 后才入主记录。
- `worktree-done.mjs` 合回前按改动范围自动跑：改了 `core/test-plan.mjs` 的 `PLATFORM_COVER`（`platform/`、`skills/`、`.githooks/`、根上的 `AGENTS.md`、`DESIGN.md`）跑平台的，改了哪个配了 `test` 的模板跑哪个的，只改模板的另跑平台里查模板、直接读模板里文件的几份（`TEMPLATE_GUARDS`）；模板自己没改、它引到的别处改了也跑它的，改了哪个技能跑它自己的测试；改到它提交档不含的测试文件（或改了界面文字而模板推送档测试还认旧文字）也先跑一遍；本次新增或改过的测试文件**最先**并发多跑几遍（默认 3 遍，超过 12 个文件时 2 遍，可用 `CATBOX_FLAKE_RUNS` 覆盖）抓先后和偶发问题；这份改动已经全过的不重跑，无冲突 `git rebase main` 后也不重跑；没过不合。

## 推送（`npm run test:push`，`bin/push-test.mjs`）

- 提交档 ＋ 全部推送档（`bin/test.mjs --push`，顺带更新对照表）＋ 各模板的推送档（`test.push`，没写同 `test.command`）＋ 共享技能自己的测试（`skills/<名>/` 里的 `*.test.mjs`、`test.mjs`，自动收进来）＋ Windows 实机。整档约十分钟。
- 每一步各记各的代码指纹（`treeStamp`；模板连它引到的别处一起算，`templateDeps` 从代码和测试命令里扫，引到平台脚本的顺着它的 import 算进来；平台的提交档、推送档都读模板，模板改了也算变；Windows 按导出的仓库各算各的），对着同样的代码过了的那步不重跑：修好一处再推，只补跑没过的和改到的。点名跑某一步（`node bin/push-test.mjs <步>`）一定真跑，过了也算数。同一份代码有过有不过的，备注里写「不稳」，要查。
- 没过的是哪条、在哪、为什么、怎么只重跑它，当场打出来，也记进这一次（测试页点开看得到）；各步完整输出在数据目录的 `logs/test/push-<时间>-<步>.log`，留两周。
- 缺浏览器、浏览器起不来算没过（`CATBOX_NEED_BROWSER=1`），不当跳过。模板同时跑两个，最久的先跑。
- Windows 实机（`runtime/release/windows.json` 配的那台，没配跳过，连不上算没过）：把这份代码导一份，各仓库自带的测试在那台上再跑一遍；平台只跑提交档，所以只在 Windows 上才暴露的问题要拦就写进提交档。过了用 `bin/win-deploy.mjs` 把那台装着的猫窝、已装模板和技能换成这份，等它的对话空下来再重启。
- 推私有总仓库时 `.githooks/pre-push` 自动跑（`setup.mjs` 设好 `core.hooksPath`；公开版不带这个钩子，要测自己跑 `npm run test:push`），平台和模板代码都是整档全过的那份就直接放行，没过不让推。测的是 git 说要推的那几个提交（不一定是当前分支），另检出一份来测（`lib/push-snapshot.mjs`），测的时候别的对话照常合代码，不用等也不用重跑。加 `--if-changed` 可供夜间定时用：代码跟最近一次整档全过的完全一致就直接跳过。

## 试用版（`bin/staging.mjs`）

- 在工作树 `platform/` 跑 `node bin/staging.mjs` 起一套。对话、数据、端口全是临时的，放好各种状态的示例；Agent 默认是假的（`bin/fake-agent`，话里写「慢 / 问 / 错」演忙、等回答、出错），真要真 Agent 加 `--real-agent`（花额度）；只在真数据上才出现的问题用 `--copy <对话编号>` 复制进来查，只读原件；只换代码重启加 `--keep`。每个工作树各一套，端口从 4510 起找空的，`info` 给地址；记在起它的对话名下，对话闲 15 分钟平台自动收，用完 `stop`（连数据一起删）。要试 Mac 壳跑 `scripts/staging.sh shell`（默认无头，看窗口加 `CATBOX_HEADLESS=0`），不要自己起 Electron。
- 改到手机的，在模拟器或真手机上装「猫窝测试」（`scripts/build-android.sh --staging <设备号>`，连上面那套试用版，跟正式 App 并排，互不相碰；用完 `--staging-off` 卸掉）。
- 试用版的数据、对话落在正式版的 `runtime/`、`chats/` 里时两个服务都不让起（`lib/isolate.mjs`）。

## 优化、模拟

- 优化分三步：审规范、对齐规范和代码、审代码（含英文界面巡检和攻击测试 `bin/export-checks.mjs`）。
- 模拟：真 Agent、真设备组合，截图细看；含长程脚本 `npm run test:release`、新装与升级、设备两两互测、模板、快捷回复判定、真手机性能。停止条件照用户原话记进 `test-log.mjs --tier tester start --stop`，每开测一项前自己查，看门狗推它时也带上。新加跨设备、真 Agent 链路、起停相关的功能，往 `test/release/` 补一条。
- 跑着没收尾、负责的对话却停住了，主服务推它接着做（`core/bg-resume.mjs` 的看门狗：停住一分钟推一次，隔 5 分钟再推，最多 3 次；派给别的对话的活还没回话的不算停住）。

## 结果和测试框

- **复盘**：推成、发成之后自动打出这一轮的数据（`bin/retro.mjs push|release`，算法在 `core/retro.mjs`：一轮是上次全过之后到这次全过；发布各次记在 `release-runs.json`），Agent 照技能 `catbox-test-push`「复盘」写结论、改掉能改的，用 `--save` 存进 `retros.json`，下一轮带出来对照。
- 结果记在数据目录的 `dev-tests.json`（提交）、`push-tests.json`（推送）、`review-tests.json`（优化）、`release-tests.json`（模拟），模板的在 `dev-tests/<模板>.json`；正在跑的提交、推送记在 `tests-live.json`（跑完摘掉），优化、模拟用 `bin/test-log.mjs --tier review|tester now` 记进本次运行。
- 测试框：猫窝四排，配了测试的模板两排（提交、推送），每排一根柱子一次，显示最近结果或进度。
  - 标题行写记录数、未通过整档测试的推送数（按本机当前分支的上游引用日志算）和上次整档测试后的新增提交数（按当前分支里的提交时间算；优化、模拟按各自上次完成时间）；推送排另写未推送且待测的提交数，「提交历史」写提交总数与未推送数。
  - 优化、模拟写该次挑出的问题数；单独运行的长程脚本归入模拟历史并标「自动验收」，模拟标题以最近一轮手工检查为准。
  - 点「推送」看全部留存记录，点档名或「测些什么」看这一类测什么（`tabs/dev/tier.html`），点柱子看运行详情（`tabs/dev/run.html`），都在外壳弹窗里开。

相关测试：`ui-test-tiers`、`test-cover`、`features-dev`、`no-fixed-sleep`、`staging`。
