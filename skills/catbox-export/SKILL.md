---
name: catbox-export
description: 把 CatBox 的平台、某个模板（Template）或全局技能（Skill）整理成能公开发布的干净仓库：拆开程序和个人规范、写导出清单 oss.json、去掉个人信息和私有素材、配好开源许可、保证脱离 CatBox 也能用并且第一步就打开自己的界面，导到本机目录后当新用户在别的 Agent App 里试一遍；导出和上线分开：「导出」只到本机目录，用户说「上线」时才把干净版和 GitHub 上的公开仓库合并（保留线上历史和别人的改动），测完推送并打版本号。用于「导出平台/模板/技能」「导出测试」「准备开源」「发布前查漏补缺」「上线」。Export the CatBox platform, a template or a skill as a clean, publishable repository.
---

# 导出（发布前整理）

把自己做的东西变成别人拿去就能用的仓库。第 1–5 步只动源码和本机导出目录；第 6 步用 `release.mjs` 锁提交、导出、推送，只在用户当次说「上线」时做；只说「导出」都不推送。上线真推送之前还要用户确认一次（见下面「每次都守的底线」），明确同意才推。改可见性、删仓库永远另外问。

下文路径都相对 CatBox 根目录（`~/CatBox`）。程序是平台自带的 `platform/scripts/export-oss.sh`。

## 每次都守的底线

- **确认一次再推送**：推送前先跑不带 `--yes` 的 `publish`，把要推的仓库、版本号、发版说明、导出测试结果和没验到的给用户看，说明会先推临时分支（推上去就公开）、GitHub 上全过就自动发布，问一次「推送到 GitHub，测试全过后打 <版本> 标签并发布吗？」。明确同意就加 `--yes` 一直做完，不再问第二次；没同意、没回答或含糊，都停下不推。确认后要发的仓库、版本或代码变了，重新确认。
- 改仓库可见性、删仓库、改别人的提交，都不在上线这一步，另外问。

## 做到哪一步读哪份

细则在 `docs/`（相对本技能目录）。**动手做那一步之前把那一份整份读完**，跨几步就读几份；没做到的不读，这次对话里读过的不重读。

| 要做什么 | 先读 |
|---|---|
| 分清程序、做法和个人的，写导出清单 | [第 1、2 步：拆开和写清单](docs/prepare.md) |
| 导出前检查，或者扫出问题要改 | [第 3 步：导出前逐条检查](docs/checks.md) |
| 导出到本机、审导出的那一份 | [第 4 步：导出测试](docs/review.md) |
| 当新用户试装 | [第 5 步：当新用户试一遍](docs/new-user.md) |
| 发第一版、或大改之后再发 | [上线前整套验收](docs/acceptance.md) |
| 用户说「上线」 | [第 6 步：上线](docs/release.md) |

## 入口命令

```sh
node platform/bin/export-review.mjs              # 导到本机 runtime/oss/ 并审
node platform/bin/export-review.mjs --repo <名>  # 只导、只审一个
node platform/bin/release.mjs                    # 各仓库本机和线上到哪一版
node platform/bin/release.mjs publish            # 只列要发什么，不推送
```
