# 导出与上线公开版

怎么整理、验收、上线照 `skills/catbox-export`；这里是平台这边的做法。

- **导出档**（`bin/export-review.mjs`）：每次导出公开仓库、导到本机后紧接着审导出的这一份（只看会发出去的文件）：不该带的文件、本机路径与凭据、私人词、密钥扫描（gitleaks、trufflehog）、逐文件审查、导出仓库自测、Windows 实机自测（`bin/win-check.mjs`，经 SSH 搬到 `runtime/release/windows.json` 配的电脑上照新用户签出的样子跑同样那些测试，没配跳过）、上线仓库历史。整轮全过且测的是现在这份代码才能上线。本机自测与 Windows 实机按各仓库导出内容指纹记进 `runtime/release/export-cache.json`，同指纹已全过的仓库下次直接跳过（`--all-tests` 强制全测）。
- 结果记在数据目录的 `export-tests.json`，只在 `chat.json` 写了 `"tests": ["export"]` 的对话「开发 › 代码」里显示（`TEST_TIERS` 里 `scoped` 的档），猫窝的测试框不列。
- **上线**（`bin/release.mjs`）：`export` 锁住一个提交（默认上次推送到私有总仓库的那个，`core/release.mjs` 的 `lastPushed`；紧急上线才用 `--at main`）、在独立工作树里导出并跑导出档；`publish --yes` 提交、先合线上有本机没有的提交（`core/release.mjs` 的 `prepareClone`，同一处都改了停下报冲突）、把候选版推到临时分支 `release-check/<版本>` 等 GitHub 测试全过（`core/release-ci.mjs`，没过就删掉临时分支、谁都不发；已全绿且文件树与线上基准未变的仓库记住 `ciPassed`，只修别的仓库重发时直接复用）、打标签、推送、建 Release、从 GitHub 全新克隆复查。公开仓库的工作流在 `main`、`release-check/**` 和 PR 上跑。
- 公开仓库的本机克隆固定在 `runtime/oss/<仓库>`，导出测试默认也导到这；桌面发行包的外壳程序也取自导出的这份，不用本机 `app/`。
- 「发布」页（`GET /api/dev/release`，由 `core/release.mjs` 算）：各仓库本机导出和线上到哪一版、相对 `main` 落后的提交数、open Issue / PR / 失败 CI；导出档与弹窗同步显示距上次推送新增的提交数。

相关测试：`export-review`、`win-check`、`release-status`、`release-ci`、`features-dev`。
