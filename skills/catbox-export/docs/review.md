# 4. 导出到本机，紧接着审（导出测试）

每次导出都跑一条命令，导完立刻审导出的这一份，不另外导：

```sh
node platform/bin/export-review.mjs                    # 全部清单导到 runtime/oss/<repo>/（公开仓库的本机克隆，固定在这） 并审
node platform/bin/export-review.mjs --repo <repo 名>   # 只导、只审一个（记成只跑了一部分）
```

- 审的是导出到本机的那一份、只看会发出去的文件（导出目录里 Git 忽略的不算），先审文件再跑测试。各步：不该带的文件（钥匙、签名、数据库、视频、模型、个人数据目录、超过 5 MB 的）、本机路径与凭据、私人词、密钥扫描（gitleaks、trufflehog，没装的按工具清单装）、逐文件审查（`agent-scan.mjs`，默认查四类出口红线，没改的文件不再问；`--no-ai` 跳过）、导出仓库自测（`test-export.mjs`；`--no-tests` 跳过）与 Windows 实机自测（同一套测试到配好的 Windows 电脑上并行跑，见第 6 步；`--no-windows` 跳过；两项默认只测有改动的仓库，传 `--all-tests` 强制全仓跑；前面红线检查任一失败则直接中止跳过测试）、上线仓库历史（`runtime/oss/<仓库>` 的全部历史）。
- 结果记进导出那档（数据目录的 `export-tests.json`），在管导出上线的对话「开发 › 代码」里看：这段对话的 `chat.json` 写 `"tests": ["export"]` 才显示。
- 没过的回源码改，测完合回 `main` 再跑一遍，不在导出目录里改。跳过了步骤的（`--repo`、`--no-ai`、`--no-tests`、`--no-windows`）记成只跑了一部分，不算审过。
- 单技能还是用 `platform/scripts/export-oss.sh --skill <技能名> <导出目录>`（只带 Git 跟踪的文件；目录里有不是上次导出的东西就停下，不删），导完对它跑第 3 步的几个扫描。
