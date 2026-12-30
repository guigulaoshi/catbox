# 手机上用猫窝

电脑干活，手机遥控。先装一次 Tailscale，让手机在哪都连得上电脑，再装安卓 App（iPhone 加到主屏幕）。

## 1. Tailscale（只做一次，约 5 分钟）

[Tailscale](https://tailscale.com) 把你自己的几台设备连成一张免费的私人网络，还给猫窝一张正规的 HTTPS 证书，手机上不会弹安全警告。

1. **注册账号**：在 [tailscale.com](https://tailscale.com) 注册（免费的 Personal 就够），用 Google、微软、GitHub 或苹果账号登录。
2. **电脑**：装 Tailscale 并登录。
   - macOS：Mac App Store，或 [tailscale.com/download](https://tailscale.com/download)
   - Windows：`winget install Tailscale.Tailscale`，或 [tailscale.com/download](https://tailscale.com/download)
3. **手机**：从 Google Play 或 App Store 装 Tailscale，用**同一个账号**登录，打开连接。
4. **打开 HTTPS 证书**：进 Tailscale 后台的 [DNS 页](https://login.tailscale.com/admin/dns)，MagicDNS 保持打开，在 **HTTPS Certificates** 点 **Enable**。
5. **重启猫窝**，让它拿到证书：
   ```bash
   node $HOME/CatBox/platform/bin/start.mjs restart
   ```

检查：猫窝里打开 **猫窝 › 系统 › 设置 › 连接 › 设备 › 连一台新的**，第一条链接以 `.ts.net` 结尾就对了。

不装 Tailscale 也能在同一个 Wi‑Fi 里用，走电脑的局域网地址。这个地址是自签证书：安卓 App 自己认得，浏览器会提示「您的连接不是私密连接」，点 **高级**，再点 **继续前往**。

## 2a. 安卓：装 App

App 在本仓库的 [Releases](https://github.com/guigulaoshi/catbox/releases) 里（`CatBox.apk`），用 USB 线经 `adb` 装上，装的同时就配好对。

1. **打开 USB 调试**：手机 设置 › 关于手机，连点 **版本号** 7 次；再到 设置 › 系统 › 开发者选项，打开 **USB 调试**。
2. **连上电脑**：用 USB 线连电脑，手机问「允许 USB 调试吗」时点 **允许**（可以勾上「一律允许这台电脑」）。
3. **跟 Agent 说**：「把猫窝 App 装到我手机上」。它会跑：
   ```bash
   node $HOME/CatBox/platform/bin/phone.mjs
   ```
   缺 `adb` 会告诉你怎么装；有了就下载最新的 App、装上、和这台电脑配好对，App 打开就是连上的。

以后更新 App 可在手机端 **设置 › 通用 › 手机应用** 直接检查并无线更新，或重跑 `phone.mjs` 覆盖安装，配对均保留。

一台手机能连几台电脑：在每台装了猫窝的电脑上各跑一次同一条。App 都记着，点顶栏左边的电脑名就能换过去、添加或移除；正在连的电脑关着时，「连不上」的整屏页和离线小条上也有「换电脑」。

## 2b. iPhone、iPad：加到主屏幕

1. 猫窝里打开 **猫窝 › 系统 › 设置 › 连接 › 设备 › 连一台新的**。
2. 用手机 **Safari** 打开第一条链接，输入电脑上显示的 6 位数字。
3. 点 **分享 › 添加到主屏幕**，以后从这个图标打开。

## 要知道的

- 断网也能用：看过的对话照样能翻，能写稿、能新建对话、能说话，先存在手机上，连上电脑自动送到。
- 对话只先显示最近的一段，往上滑会接着读更早的。
- 配对码 10 分钟内有效，只能用一次。
- 开过的页面，电脑关了或连不上（走 Tailscale 时）手机上照样能看。
- 安卓 App 的通知在 猫窝 › 系统 › 设置 › 通用 › 通知 里选：**有事才通知**（等你回答、干完了、出错时提醒，手机省电时会晚几分钟）、**始终不通知**、**常驻通知**（通知栏一直留一条，显示正在干什么，有事马上提醒）。
- 不用的手机在 猫窝 › 系统 › 设置 › 连接 › 设备 里点 **移除**，它就再也连不上了。
