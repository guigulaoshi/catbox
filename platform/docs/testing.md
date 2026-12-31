# 测试档位、记录与测试框

四类怎么分、什么时候跑、写测试的规矩见 [AGENTS.md](../AGENTS.md)「测试」；这里是跑法细节和「开发 › 代码」的测试框。各测各的：平台、配了 `test` 的模板各有自己的提交、推送。

## 提交（`npm test`，`bin/test.mjs`）

- 核心那批（`test/*.test.mjs`）按上次各文件的耗时从长到短排着跑，一次 `node --test` 一起跑、整轮共用一个无头浏览器（`CATBOX_PW_WS`），不带覆盖率。跑完再跑这次改动碰到的推送档测试（跑到过改动的那几行的，对照表 `test-touch.json` 由推送档记）以及改了界面文字时还认旧文字的推送档测试，这部分不计时。
- 超时看最近三次机器不忙时跑的中位数：开跑时一分钟负载不超过 CPU 数，别的对话也在跑东西时不算。
- 模板的提交档是 `template.json` 的 `test.command`（`node bin/test.mjs --template <模板>`）。只跑模板的某几份时在后面跟绝对路径；直接 `node --test` 的环境（临时目录这些）跟推送档不一样，过了不算数。
- 工作树里半路跑的不直接写进 `main` 的柱状图：失败的不记，通过的先暂存到 `dev-tests-pending.json`（连同分支改动的补丁指纹），合回 `main` 后才入主记录。
- `worktree-done.mjs` 合回前按改动范围自动跑：改了 `core/test-plan.mjs` 的 `PLATFORM_COVER`（`platform/`、`skills/`、`.githooks/`、根上的 `AGENTS.md`、`DESIGN.md`）跑平台的，改了哪个配了 `test` 的模板跑哪个的，只改模板的另跑平台里查模板、直接读模板里文件的几份（`TEMPLATE_GUARDS`）；模板自己没改、它引到的别处改了也跑它的，改了哪个技能跑它自己的测试；改到它提交档不含的测试文件（或改了界面文字而模板推送档测试还认旧文字）也先跑一遍；本次新增或改过的测试文件合回前再并发多跑几遍（默认 3 遍，超过 12 个文件时 2 遍，可用 `CATBOX_FLAKE_RUNS` 覆盖）抓先后和偶发问题；这份改动已经全过的不重跑，无冲突 `git rebase main` 后也不重跑；没过不合。

## 推送（`npm run test:push`，`bin/push-test.mjs`）

- 提交档 ＋ 全部推送档（`bin/test.mjs --push`，顺带更新对照表）＋ 各模板的推送档（`test.push`，没写同 `test.command`）＋ 共享技能自己的测试（`skills/<名>/` 里的 `*.test.mjs`、`test.mjs`，自动收进来）＋ Windows 实机。整档约十分钟。
- 每一步各记各的代码指纹（`treeStamp`；模板连它引到的别处一起算，`templateDeps` 从代码和测试命令里扫，引到平台脚本的顺着它的 import 算进来；平台的提交档、推送档都读模板，模板改了也算变；Windows 按导出的仓库各算各的），对着同样的代码过了的那步不重跑：修好一处再推，只补跑没过的和改到的。点名跑某一步（`node bin/push-test.mjs <步>`）一定真跑，过了也算数。同一份代码有过有不过的，备注里写「不稳」，要查。
- 没过的是哪条、在哪、为什么、怎么只重跑它，当场打出来，也记进这一次（测试页点开看得到）；各步完整输出在数据目录的 `logs/test/push-<时间>-<步>.log`，留两周。
- 缺浏览器、浏览器起不来算没过（`CATBOX_NEED_BROWSER=1`），不当跳过。模板同时跑两个，最久的先跑。
- Windows 实机（`runtime/release/windows.json` 配的那台，没配跳过，连不上算没过）：把这份代码导一份，各仓库自带的测试在那台上再跑一遍；平台只跑提交档，所以只在 Windows 上才暴露的问题要拦就写进提交档。过了用 `bin/win-deploy.mjs` 把那台装着的猫窝、已装模板和技能换成这份，等它的对话空下来再重启。
- 推私有总仓库时 `.githooks/pre-push` 自动跑（`setup.mjs` 设好 `core.hooksPath`；公开版不带这个钩子，要测自己跑 `npm run test:push`），平台和模板代码都是整档全过的那份就直接放行，没过不让推。测的是 git 说要推的那几个提交（不一定是当前分支），另检出一份来测（`lib/push-snapshot.mjs`），测的时候别的对话照常合代码，不用等也不用重跑。加 `--if-changed` 可供夜间定时用：代码跟最近一次整档全过的完全一致就直接跳过。

## 优化、模拟

- 优化分三步：审规范、对齐规范和代码、审代码（含英文界面巡检和攻击测试 `bin/export-checks.mjs`）。
- 模拟：真 Agent、真设备组合，截图细看；含长程脚本 `npm run test:release`、新装与升级、设备两两互测、模板、快捷回复判定、真手机性能。停止条件照用户原话记进 `test-log.mjs --tier tester start --stop`，每开测一项前自己查，看门狗推它时也带上。新加跨设备、真 Agent 链路、起停相关的功能，往 `test/release/` 补一条。
- 跑着没收尾、负责的对话却停住了，主服务推它接着做（`core/bg-resume.mjs` 的看门狗：停住一分钟推一次，隔 5 分钟再推，最多 3 次；派给别的对话的活还没回话的不算停住）。

## 结果和测试框

- 结果记在数据目录的 `dev-tests.json`（提交）、`push-tests.json`（推送）、`review-tests.json`（优化）、`release-tests.json`（模拟），模板的在 `dev-tests/<模板>.json`；正在跑的提交、推送记在 `tests-live.json`（跑完摘掉），优化、模拟用 `bin/test-log.mjs --tier review|tester now` 记进本次运行。
- 测试框：猫窝四排，配了测试的模板两排（提交、推送），每排一根柱子一次，显示最近结果或进度。
  - 标题行写记录数、未通过整档测试的推送数（按本机当前分支的上游引用日志算）和上次整档测试后的新增提交数（按当前分支里的提交时间算；优化、模拟按各自上次完成时间）；推送排另写未推送且待测的提交数，「提交历史」写提交总数与未推送数。
  - 优化、模拟写该次挑出的问题数；单独运行的长程脚本归入模拟历史并标「自动验收」，模拟标题以最近一轮手工检查为准。
  - 点「推送」看全部留存记录，点档名或「测些什么」看这一类测什么（`tabs/dev/tier.html`），点柱子看运行详情（`tabs/dev/run.html`），都在外壳弹窗里开。

相关测试：`ui-test-tiers`、`test-cover`、`features-dev`、`no-fixed-sleep`、`staging`。
