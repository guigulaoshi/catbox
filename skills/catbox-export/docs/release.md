# 6. 上线

导出和上线用的都是上次推送到私有总仓库的那个提交（推送档全过的那份）：`main` 上还没推送的不带，也不为了上线另外推送。说「上线」就只做上线。只有用户说明是紧急上线、要带还没推送的改动时，才用 `export --at main`。机械活全由 `platform/bin/release.mjs` 做，Agent 只看结果、修问题、请用户确认：

```sh
node platform/bin/release.mjs                 # 本机导出克隆（runtime/oss/<仓库>）和 GitHub 上各到哪一版、上次导出锁的哪个提交、正在导出没有
node platform/bin/release.mjs export          # 锁住上次推送的提交，在独立工作树里导进 runtime/oss/<仓库> 并跑完整导出测试（第 4 步，含 Windows 实机自测）
node platform/bin/release.mjs publish         # 只列要发哪些仓库、什么版本和各自的发版说明
node platform/bin/release.mjs publish --yes   # 提交、先合线上的改动、打附注标签、推送、核对标签、建 Release（猫窝仓库自动附带零依赖桌面发行版 CatBox-macOS-arm64.dmg / CatBox-Windows-x64.zip 与正式签名 CatBox.apk），再从 GitHub 全新克隆复查
node platform/bin/release.mjs abort           # 放弃没发完的这一版（某步一直失败时）：改本机状态并删掉线上 release-check/<版本> 临时分支，不推送、不删线上别的东西；之后重新 export
```

1. **导出**：跑 `export`。导出测试的「Windows 实机自测」一步连的是这台机器 `runtime/release/windows.json` 里写的电脑（`{ "ssh": "用户@地址", "key": "私钥路径" }`，那台开 OpenSSH 服务、公钥放进 `administrators_authorized_keys`）；没配就跳过并提示；有 Windows 电脑就配上，每次导出都在上面跑，Windows 上过了再推，不靠推上去等 CI。没全过的回源码修、合回 `main`，再把修复补到锁定的提交上（在锁定提交上 `cherry-pick` 修复，`export --at <补好的提交>`），不换成更新的 `main`。逐文件审查只是兜底：脚本查得出的不靠它。
2. **写发版说明**：`export` 全过后给每个有改动的仓库写好 `runtime/release/notes/<仓库>.src.md`（上次发这个仓库以来、改到它的私有提交说明）。照它写 `<仓库>.md` 发到 Release 上：中英文各一段，分「新功能 / 修好的问题 / 升级要注意的」，写用户看得懂、用得上的变化，不带内部细节、文件名和私有提交原话；最后一句写怎么升级。没写、或是这次导出前写的，`publish` 不推；说明照样过私人词扫描。
3. **先跟线上合并**：`publish` 每次先取线上最新的，线上有本机克隆没有的提交（网页上或别的电脑改的）先合进来再推，不强推、不重写历史；不带 `--yes` 时列出线上改过哪些文件。跟线上合出来的那份会先跑一遍自带测试（配了 Windows 实机的也跑），没过不推。合进来的线上改动要搬回源码，不然下次还得再合。同一处两边都改了会停下报冲突：在 `runtime/oss/<仓库>` 里按「谁的更新、谁更对」解决（拿不准问用户）、`git add`，再跑 `publish --yes` 接着发。
4. **确认一次再推送**：照 [SKILL.md](../SKILL.md#每次都守的底线) 的底线做，用户同意了才加 `--yes`。
5. **先在 GitHub 上跑过再发**：用户同意后，`publish --yes` 先把候选版推到公开仓库的临时分支 `release-check/<版本>`，仓库自己的 GitHub 测试（Mac 和 Windows）在上面跑；要发的仓库全过、安装包也打好了，才更新主分支、打标签、建 Release，再删临时分支。有一个没过，这一版谁都不发：打出没过的那几条、删临时分支，修进源码、重新 `export` 再发。GitHub 排不上机器被取消的自动重跑；3 小时没出结果就停下，重跑 `publish --yes` 接着等。没有工作流的仓库只看导出自测；新仓库的工作流要写 `push: branches: [main, 'release-check/**']` 和 `pull_request`。
6. **发布中断后续跑**：每个仓库先记下本次版本和提交，再一起推送分支和标签。已有标签且提交一致时，继续完成同一版的 Release 或补齐附件。上一轮仍有待完成的仓库时，先完成那一轮再重新导出。
7. **版本号**：每个有改动的仓库按它自己的上一版加修订号 0.0.1；没改动的仓库不发、不涨号。用户另说才用 `--version` 加次版本或主版本。
8. **推完**：脚本最后从 GitHub 全新克隆复查（私人词、全部历史、文件完整性对照本机 HEAD 与关键文件），查的是本机导出测不到的差别（没推上去的文件、漏推的标签），不再重复跑第 4 遍全套单测。没过说明线上仓库真有问题（缺文件、多文件、漏了私人词），马上修好再发一个修订号。状态在管上线的对话的「发布」页看（`GET /api/dev/release`）。
9. **复盘**：每次发完都做，不用用户叫。`publish --yes` 发成后结尾会打出这一轮的数据（导出测试跑了几趟、没过在哪、发布各段多久、跟平时比），想再看跑 `node platform/bin/retro.mjs release`。照 `catbox-test-push` 技能「复盘」一节的做法想和改，另外看三件上线才有的：导出测试没过的，是不是推送时就该拦住；GitHub 上没过的，是不是本机和 Windows 实机漏测了；从用户说「上线」到发出去，等人确认、等 GitHub、打安装包各占多少。存结论用 `node platform/bin/retro.mjs release --save '<结论>'`，讲给用户三四句。
