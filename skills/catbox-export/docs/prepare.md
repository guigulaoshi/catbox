# 拆开和写清单

## 1. 先把三样东西分开

每个要导出的包，先分清哪些是程序、哪些是做法、哪些是个人的：

| 是什么 | 放哪 | 进不进仓库 |
|---|---|---|
| 程序：代码、脚本、页面、默认值 | 包目录本身 | 进 |
| 模板做法：`SKILL.md` 里的通用流程、中性默认（如「字幕约在画面 80% 高度」） | 包目录本身 | 进 |
| 个人规范和档案：口味偏好、人设、家人、账号、选题、本人形象素材 | 对话的 `.catbox/docs/`（如 `剪辑规范.md`、`创作档案.md`） | **不进** |

技能里只留中性默认，再加一句「开工前读对话的 `.catbox/docs/` 里的规范，有就读，规范写了的优先于本篇默认」。别人用的时候写自己的规范就行。

## 2. 写导出清单 `oss.json`

清单放在包自己的目录里（`platform/oss.json`、`templates/<名>/oss.json`、`skills/<名>/oss.json`）：

```json
{
  "repo": "仓库名",
  "include": [
    { "from": "templates/<名>/oss/root", "to": "." },
    { "from": "templates/<名>", "to": "templates/<名>" }
  ],
  "exclude": ["templates/<名>/media/assets/本人形象素材目录"]
}
```

- 只拿 Git 跟踪的文件；`.git`、`.catbox`、`.local`、`node_modules`、日志永远跳过。
- 仓库根目录要的 `README.md`、`LICENSE`、`install.sh` 放在包里的 `oss/root/`，用 `"to": "."` 拼到根上（单个模板自己就是根时直接放在模板目录）。
- 本人形象、私人照片、真实素材用 `exclude` 排掉；`.gitignore` 不算数，按实际文件查。
