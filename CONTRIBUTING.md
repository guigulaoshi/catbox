# Contributing

Thanks for helping. CatBox is small on purpose: the agents do the work, CatBox keeps the chats, pages and services together.

- **Bugs**: open an issue with what you did, what you expected and what happened. Say which OS and which agent. Leave out keys, cookies and private chats.
- **Security problems**: don't open an issue; see [SECURITY.md](SECURITY.md).
- **Pull requests**: keep them focused. Run the tests first:

  ```bash
  cd platform && npm test
  ```

  The UI tests run in a headless browser and are skipped until you install it: `node platform/bin/tools.mjs ensure playwright`.

  Fix a bug together with a test that fails without the fix. UI text goes into `platform/web/i18n.js` in both Chinese and English.
  It must work on macOS and Windows. Put OS differences only in the compatibility layer: `platform/lib/os.mjs` for the platform, and the synced `portable.mjs` copies for templates and skills (source `platform/lib/portable.mjs`; run `node platform/bin/portable-sync.mjs` after changing it). Don't check `win32` elsewhere or spawn `npm` / `python3` directly; `platform/test/portable.test.mjs` catches it.
- **Templates and skills**: one repository each, on your own GitHub; others install it by pasting the link in Settings › General › Templates and skills. See [TravelCat](https://github.com/guigulaoshi/travelcat) for a small template and [platform/docs/templates.md](platform/docs/templates.md) for the contract.

By contributing you agree that your contribution is licensed under the MIT License.

---

# 参与

- **报 bug**：开 Issue，写清做了什么、想要什么、实际怎样，哪个系统、哪家 Agent；别贴钥匙、Cookie 和私人对话。
- **安全问题**：不要开 Issue，见 [SECURITY.md](SECURITY.md)。
- **提 PR**：一个 PR 做一件事，先跑 `cd platform && npm test`（界面测试要先 `node platform/bin/tools.mjs ensure playwright` 装好无头浏览器，不然跳过）；修 bug 带一条撤掉修复就会失败的测试；界面文字中英都写进 `platform/web/i18n.js`。Mac 和 Windows 都要能用：系统差别只写在兼容层（平台用 `platform/lib/os.mjs`，模板和技能用同步进去的 `portable.mjs`，源头 `platform/lib/portable.mjs`，改了跑 `node platform/bin/portable-sync.mjs`），别处不直接判断 `win32`、不直接起 `npm` 或 `python3`（`platform/test/portable.test.mjs` 拦）。
- **模板和技能**：一个仓库一个，放你自己的 GitHub，别人在「设置 › 通用 › 模板和技能」贴链接就能装；约定见 [platform/docs/templates.md](platform/docs/templates.md)。

提交即表示你同意以 MIT 许可发布你的贡献。
