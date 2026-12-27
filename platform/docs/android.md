# 安卓外壳、原生桥与手机通知

打包、装到手机或模拟器、配对与 WebView 验收统一按 `catbox-android-deploy` 技能做。

- **通用原生桥**（`android/src/.../MainActivity.java`、`ShareFiles.java`、`Saver.java`、`web/android-bridge.js`）：安卓壳只暴露 3 个单入口 JSON-RPC 方法（`capabilities()`、`callSync(method, paramsJson, key)`、`call(reqId, method, paramsJson, key)`），网页一律经 `catboxNative` / `catboxNativeSync` / `catboxNativeHas` 调；有没有某个功能看 `capabilities().methods`。
  - 方法：`upload.*`、`notify.*`（建删通道、静音震动、发撤通知）、`overlay.*`、`ui.*`（含 `keepAwake`）、`haptic.*`、`permission.*`、`clipboard.*`、`share.open`、`share.takePending`（接收别的 App 分享来的）、`camera.capture`、`intent.open`、`location.get`、`device.info`、`kv.*`、`outbox.*`（离线待交箱）、`host.*`、`web.debug*`、`app.info`、`update.*`。
  - 权限在 `AndroidManifest.xml` 一次性预埋，用到时才动态申请，不调不弹；`WebChromeClient` 只对已配对主机按需放行相机、麦克风、定位与拍照。
- **选文件与后台上传**：`accept` 只要图片、视频的弹系统照片选择器，别的走文件管理器按类型筛；`upload.*` 把选中的文件交前台服务传给当前这台电脑，接口见 [UPLOAD_BRIDGE.md](../android/UPLOAD_BRIDGE.md)。
- **存到手机**（`Saver.java`）：同名不同内容绝不删旧的，内容一字不差才算「已有」；同一来源重新导出的成片，新的写完才换掉旧的。
- **浮窗提词**（`Prompter.java`）：页面发 `{ catbox: 'prompter', text, title }` 给外壳，外壳经桥调 `overlay.show`。没有「显示在其他应用上层」权限先带去系统设置，开好后起前台服务把稿子浮在别的 App 上，再打开相机直接进录像（带前置参数，认不认看相机）。浮窗全透明、字 80% 不透明；竖屏占屏幕高 60%、横屏左半屏；没有自动滚，手指拖着念；底下只有字号和关闭，关闭＝收起回猫窝；字号和念到的位置记在本机；猫窝回到前台自动收起，页面上再点一下浮出来。
- **手机通知**（`Notify.java`，电脑这边 `core/phone-notify.mjs`）：「设置 › 通用 › 通知」三选一，记在手机上，只在安卓壳里显示。
  - 有事才通知（默认）：不留常驻的，由系统定时任务来问，有对话在忙隔 2 分钟、都闲着隔 15 分钟，系统省电时会更晚。
  - 常驻通知：前台服务一直连着电脑，通知栏留一条写着在忙哪段、做到哪一步，有事另外提醒。从最近任务里划掉 App 只停这条常驻的和一直连着的服务，系统定时任务照旧来问、有事照样提醒，要全停选「始终不通知」（设置里写明这一点）。
  - 「有事」是等回答、干完没看、出错停下。猫窝在屏幕上时不弹，电脑上看过的自动收掉，打开、离开猫窝时马上核对一次。「干完没看、出错停下」由 `core/notices.mjs` 记一份，左栏黄点和通知都读它，进程收掉、服务重启都不丢。点通知打开那段（`window.catboxOpenChat`）。
  - 通知上的字由 `GET /api/notify` 按界面语言写好，手机只管画；带 `sig`、`wait` 时挂着等，有事马上回，只是步骤变了攒 15 秒。
- **App 无线更新**（`core/android-update.mjs`、`Updater.java`）：安卓源码变了，电脑在 `worktree-done.mjs` 合回、主服务启动或手动 `build-android.sh` 时用 `signing/android.keystore` 打出 `runtime/CatBox.apk` 与 `CatBox.apk.json`（含 `srcStamp`，没变就复用、不涨 `versionCode`）。手机在「设置 › 通用 › 手机应用」只读检查现成包（`GET /api/android/update`），不触发打包，比手机上的新才提示「更新」；点了经配对认证的 `GET /api/android/apk` 下载、校验后走系统确认原地升级，保留配对、数据与设置。缺安装权限只在点更新时引导，不常驻提示；旧版安卓壳给「下载安装包」入口。

相关测试：`android-share-camera`、`android-upload`、`android-saver`、`android-prompter`、`phone-notify`、`android-update`。
