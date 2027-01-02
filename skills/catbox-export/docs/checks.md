# 3. 导出前逐条检查

1. **个人信息**（`leak-scan`、`prompt-examples`、`agent-scan`、`history-scan` 四个扫描脚本都在本技能 `scripts/`，导出后在导出目录上跑，再配合人工核对）：
   - **私人词**：真名、家人名、学校、城市、账号名、手机号、邮箱、真实作品标题、对话名一行一个写进 `chats/猫窝/.catbox/docs/私人词.txt`（个人数据，不进仓库；自动检查只读这一份）；看过确认没问题的（公开仓库地址这类）写进同目录的 `导出白名单.txt`。跑 `node scripts/leak-scan.mjs <导出目录> --words <私人词.txt> --corpus <个人对话目录> --dict platform/web/i18n.js --ignore <白名单>`：私人词一条都不能有；后半段列出导出里引号括起来、在个人资料里原样出现过的词组，逐个看，真实做过的换成编的，通用词加进白名单。每轮新发现的私人词补进私人词表。
   - **提示词里的例子**：`node scripts/prompt-examples.mjs <导出目录>` 列出技能、规范、安装说明、模板说明里举例和写判例的句子，逐行看。提示词只写规则：例子一律编通用的，不拿真实做过的项目、作品、人、地点、账号、活动、链接当例子；判例（某天出过什么事、用户原话）改写成一句规则。
   - **代码和测试里的示例数据**：测试夹具、默认值、注释里的名字同样换成编的（示例旅行写虚构的京都三日游这种），改名时保住测试原来的意思（排序、前缀匹配这类依赖字面的要跟着核对）。
   - **逐文件 Agent 扫描**：`node scripts/agent-scan.mjs <导出目录> --model sonnet --cache <运行目录>/release/scan-cache.json --ignore <白名单>` 让 Agent 把每个文本文件读一遍，默认只查出口红线：关键词扫不出来的真人名字、真实作品和地点、账号、私人链接、本机路径、真密钥与明显的安全漏洞（常规代码缺陷通过 `--bugs` 留给优化时排查，不卡上线门禁）；查出来的逐条看，真的回源码改，有意为之的把那一行里的片段加进白名单。导出测试会跑。
   - **历史**：现在的文件干净不等于历史干净。`node scripts/history-scan.mjs <仓库> --words <私人词.txt> --ignore <白名单> --allow-author "<账号> <<账号>@users.noreply.github.com>"` 查全部分支、标签、提交说明、作者和打标签人；导出测试和模拟的长程脚本会跑。查出问题且仓库还没公开：用 `git filter-repo`（`uvx git-filter-repo`）改写（作者用 `--mailmap` 换成 noreply 地址，文件用 `--replace-text` 或 `--invert-paths`），改完再扫一遍干净、确认仓库还是私有。强推后 GitHub 上旧提交按编号仍取得到，所以不强推，而是删库用干净历史重建：先把镜像克隆、各 Release 的说明和附件、仓库设置备份进 `runtime/repo-backup/<日期>/`，`gh repo delete` 后用同名建私有库、`git push --mirror`，再照备份补回 Release（标签、标题、说明、附件、哪个是最新），核对引用、附件和说明都一致、旧提交编号取不到；本机的克隆跟着接到新历史上。已经公开的不改写，告诉用户。
2. **密钥**：导出测试查钥匙类文件、令牌、凭据字段、本机用户目录和个人邮箱，再用 gitleaks、trufflehog 扫一遍；测试里明显的假数据可以留（那一行的片段加进白名单），真的就改源码。
3. **许可**：一律 MIT。仓库根放标准全文 `LICENSE`（版权方写 `CatBox contributors`），不另加商标或别的条款；随附的第三方代码保留原许可，在 `THIRD_PARTY_NOTICES.md` 里列出；`package.json` 和 `package-lock.json` 根上的 `license` 同步改成 `MIT`。没有权利授权的素材不放进去（用户点名保留的 README 示例图除外，图旁注明版权归原作者、不在许可内）。
4. **离开 CatBox 也能跑**：
   - 有服务的给出独立启动方式（`--dir <项目目录> --port <端口>`），不依赖平台 `4500` 的接口，自带语言文件。
   - 脚本的「是不是直接运行」判断要用真实路径：`import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href`。技能常被软链进 `~/.claude/skills/`，用 `path.resolve(argv[1])` 比较会静默什么都不做。
   - 生成的静态页如果要双击 `file://` 打开，构建后把 `<script type="module" crossorigin src>` 和 `crossorigin` 样式内联进页面，否则浏览器会拦掉，页面一片空白。
5. **兼容代码单独放**：为别的 Agent App 写的东西只放模板的 `compat/`（做法照 `platform/docs/templates.md`「兼容代码单独放」，样板是 `templates/vibecut/compat/`），核心代码不为某一家改。
6. **第一步打开界面**：每个模板的界面是它的精华。`SKILL.md` 第一个 `##` 小节写「第一步：打开「<页签>」页（每次都做）」，分两条，照 `platform/docs/templates.md`「模板一律打开自己的界面」：
   - CatBox：切到右栏对应页签。写明判断方法：只有系统提示里写明在 CatBox 工作台的对话里才算；项目文件夹叫 CatBox、本机开着 CatBox 服务都不算，否则别的 App 里的 Agent 会以为在 CatBox 里而跳过打开界面。
   - 别的 Agent App：跑 `compat/open-ui.mjs`（一条命令起好界面并打印各家打开方法）；各家怎么开到侧边栏、预览或浏览器（Claude 桌面 App 的 `launch.json` 与 `preview_start`、豆包的 `present_files` 等）写在 `compat/README.md` 和 `open-ui.mjs` 里，不写进 `SKILL.md`。静态页也走本机服务，别直接开 `file://`。
   简介（frontmatter `description`）里也写一句「第一步永远是把某页打开给用户看」。平台测试 `platform/test/template-ui-first.test.mjs` 会拦下没写的模板。
7. **会上传技能的 App 有上限**：豆包会把用户技能目录打包上传，文件太多会标成 FILE_COUNT_EXCEEDED 不加载：技能目录里不放 `node_modules`，依赖装在仓库里，README 写清楚怎么只把技能目录放进去。
8. **README 与分享图**：写清是什么、两种装法（装进 CatBox / 单独把技能目录放进 `~/.claude/skills/` 等）、运行要求、许可、仓库地址。没实测过的话不写。README、INSTALL 和配图的定稿就放在包的 `oss/root/`（或模板目录）里直接改，不另存一份再盖；导出测试会查 README 里引用的文件都在。标题前的图标不另存拷贝：照导出后的路径直接指向模板或技能自己的 `icon.svg`（平台是 `platform/web/logo.svg`），技能要有图标就放 `skills/<名>/icon.svg`，用它的对话在 `chat.json` 写 `"icon": "/api/skills/icon/<名>"`；`docs/images` 里不放 logo（`platform/test/oss-icon.test.mjs` 拦）。每个公开仓库另配一张 1280×640 PNG 的 GitHub Social Preview 分享图（含各自矢量图标、仓库名、定位文案与产品主图，四周留足安全边），经用户确认后在 GitHub 仓库网页端 Settings › General › Social preview 上传。
9. **测试**：在源码里各包的测试全过之后，导出目录里再跑 `node scripts/test-export.mjs <导出目录>`：每个包的 `test` 和全部 `test:*`（界面、手机这些也跑；推送档和模拟的 `test:push`、`test:release` 不在这跑），加上没有 `package.json` 的 `test/` 目录。导出版少了私有的技能、文档和本机资料，只在导出版里挂的测试照样算挂；跳过的逐条看是不是这个仓库本来就该跳。挂了回源码修（程序或测试），合回 `main` 再重新导出，不在导出目录里改。
