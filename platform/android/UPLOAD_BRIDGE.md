# 安卓外壳：选文件与原生后台上传

网页照常用 `<input type=file>` 选文件；在安卓 App 里想切后台、锁屏也传得完的，选完交给下面的桥。桥不存在（浏览器、电脑、旧版 App）时网页照旧用 XHR。

## 选文件弹什么

| `accept` | 弹出 |
|---|---|
| 只有 `image/*`、`video/*`（含扩展名） | 系统照片选择器（安卓 13+；11、12 要有 Google Play 系统更新带下来的版本，没有退回文件管理器）；只要一类时只列那一类 |
| 图片、视频之外还有别的 | 先问「照片和视频 / 其他文件」 |
| 允许图片且 App 有相机权限 | 多一项「拍照」；带 `capture` 直接进相机 |
| 不含图片、视频，或含认不出的类型、没写 | 文件管理器，认得出的类型清单用来筛选 |

带不带 `multiple` 决定能不能多选。照片选择器给的文件名是系统编号（如 `1000000001.mp4`），不是相册里的原文件名；要好认的名字由网页自己起。

## 调用

```js
const native = (() => { try { return window.top.catboxNativeHas?.('upload.start') ? window.top.catboxNative : null; } catch { return null; } })();
```

`native(方法, 参数)` 返回 Promise，出错时 `reject(new Error(错误值))`。页面要跟外壳同源（项目服务经 `/svc/<端口>/` 打开的就是）。外壳给钥匙晚于页面载入时（`catbox-key` 事件）之前调用会得到 `unauthorized`。

| 方法 | 参数 | 返回 |
|---|---|---|
| `upload.picked` | 无 | `{ items: [{ ref, name, size, mime }] }`：本次打开 App 以来在这台电脑的页面上选过的文件，后选的在后（最多 300） |
| `upload.start` | `{ items: [Item] }` | `{ tasks: [Task] }` |
| `upload.list` | `{ tag? }` | `{ tasks: [Task] }`：当前这台电脑的全部任务 |
| `upload.cancel` | `{ id }` | `{ task }` |
| `upload.retry` | `{ id }`（`failed`、`cancelled` 的） | `{ task }` |
| `upload.remove` | `{ id }`（已结束的） | `{ task }`；只从清单里拿掉，欠电脑的清理请求照发、收尾通知照算 |

`Item`：

| 字段 | 说明 |
|---|---|
| `ref` | 必填，`upload.picked` 给的。拿它和 `File` 按 `name` + `size` 对上（`change` 事件里当场调） |
| `url` | 必填，绝对地址，只能是当前页面同一来源。服务经反代打开时要带上 `/svc/<端口>` 前缀 |
| `method` | `POST`（默认）、`PUT`、`DELETE` |
| `headers` | 自定请求头；`Cookie`、`Host`、`Origin`、`Referer`、`Content-Length` 等由 App 管，不收。配对凭据 App 自己带 |
| `abort` | 可选 `{ url, method?, headers? }`：某次尝试没传成或取消时发它，让电脑删掉那一份（空 body）。电脑回了非 5xx 就算送到 |
| `tag` | 自己分组用，≤200 字，`upload.list` 可按它筛 |
| `data` | 原样带回的字符串，≤4000 字（页面重开后靠它认回是哪件事） |
| `giveUpSeconds` | 一直没进展多久算失败，默认 1800 |
| `replySeconds` | 发完后等电脑回话多久，默认 120；电脑要转码的调大（≤3600） |

`url`、`abort.url`、请求头里的 `{nonce}` 每次尝试换成一个新的 32 位十六进制编号；`abort` 里的换成没传成那一次的编号。请求体是文件原始字节。

## Task 与事件

`{ id, tag, data, name, size, loaded, state, error, status, response, attempt, createdAt, updatedAt }`

- `state`：`queued` → `uploading` →（`waiting` 等着重试 →）`done` / `failed` / `cancelled`
- `status` 电脑回的 HTTP 状态；`response` 回的正文（字符串，最多 64 KB），`done` 时自己 `JSON.parse`
- `size`、`loaded` 是字节数；`size` 量不出时是 -1

进度和状态变化发 `window` 事件 `catbox-upload`（顶层页和同源的框都收得到，`event.detail` 就是 Task）。事件只在页面在时发、同一状态可能发两次：按 `id` 覆盖着画，页面载入和重新可见时用 `upload.list` 对一遍。

`error`：

| 值 | 意思 |
|---|---|
| `network` | 连不上，超过 `giveUpSeconds`（`waiting` 时是当前原因） |
| `stalled` | 30 秒写不出数据 |
| `http` | 电脑回了非 2xx；408、429、5xx 会重试（整个发完了还回这些，最多传 8 遍），其余直接失败 |
| `auth` | 401、403，配对失效 |
| `file` | 手机上的文件读不到了或大小变了 |
| `expired` | 一天还没传完 |

调用本身的错误值：`unauthorized`、`bad ref`、`bad url`、`bad method`、`bad header`、`too large`、`too many`（未完成超过 300）、`missing items`、`not found`、`still running`、`unavailable`（系统不让起上传服务，App 要在前台调）。

```js
input.onchange = async () => {
  const files = [...input.files];
  const { items } = await native('upload.picked');
  const used = new Set();
  const prefix = location.pathname.match(/^\/svc\/\d+/)?.[0] || '';
  await native('upload.start', { items: files.map(f => {
    const hit = [...items].reverse().find(x => !used.has(x.ref) && x.name === f.name && x.size === f.size);
    used.add(hit.ref);
    return {
      ref: hit.ref, tag: 'demo',
      url: `${location.origin}${prefix}/api/upload?name=${encodeURIComponent(f.name)}&up={nonce}`,
      headers: { 'Content-Type': 'application/octet-stream' },
      abort: { url: `${location.origin}${prefix}/api/upload?drop={nonce}` },
    };
  }) });
  input.value = '';
};
addEventListener('catbox-upload', e => render(e.detail));
```

## 后台与被收掉

- 要传几个文件，选完就全部交给 `upload.start`（App 自己一个一个传）：网页自己排队的话，页面一关，还没交出去的就丢了。
- 上传在前台服务里，通知栏有进度和「取消上传」；切后台、锁屏照传，一次传一个。页面不在屏幕上时做完另留一条通知，回到猫窝自动收掉（没传上的留着）。
- 断网进 `waiting`，网络回来马上重试，从头传（不续传）；这台电脑有几个地址时换着试。
- 任务记在 App 自己的目录，做完的留一天（最多 100 条）。
- 进程被系统收掉：系统会把服务拉起来，拉不起来就等下次打开 App；没传完的先发 `abort`，再从头传。被用户强行停止、手机重启后同样在下次打开 App 时接着传。
- 从手机上移除这台电脑，它的任务一起清掉。
