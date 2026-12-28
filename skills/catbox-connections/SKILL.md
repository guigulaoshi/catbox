---
name: catbox-connections
description: 用 CatBox 平台统一管理的账号连接，包括通过官方 Gmail API 查收件箱、取 Google 临时令牌、取 Instagram 钥匙、带各平台网页登录态发请求，以及查看和配置授权。
---

# CatBox 平台连接

账号连接归平台管，所有对话都能用。凭证不进对话文件夹、不进 Git；只在本机 `127.0.0.1:4500` 上取用。

## 看有哪些连接

```bash
curl -s "${CATBOX_API:-http://127.0.0.1:4500}/api/connections" | jq '.list[] | {id, name, connected, client, scope}'
```

- `connected: false`：请用户到「设置 › 连接」点「授权」（Google）、「登录」（网页平台）或「粘贴钥匙」（Instagram），不要自己去弄密钥。
- 网页登录项 `unknown: true` 表示桌面外壳（Mac 或 Windows）没开，暂时查不到也用不了。
- Google 各项 `client: false`（或授权时报「还没配 Google 客户端」）：先照下一节配客户端，再请用户点「授权」。

## 配 Google 客户端（第一次用 Google 时）

Google 授权要用户自己 Google Cloud 项目里的一个 OAuth 客户端。登录、点同意都由用户在主 Chrome 里做，Agent 只说下一步点哪里、最后把文件放好：

1. 打开 `https://console.cloud.google.com/`，新建一个项目（名字随意）。
2. 「API 和服务 › 库」里启用要用的接口：Drive 用 Google Drive API，Photos 用 Photos Library API，YouTube 用 YouTube Data API v3 和 YouTube Analytics API，健康数据用 Google Health API，邮件用 Gmail API。
3. 「OAuth 同意屏幕」：用户类型选「外部」，填应用名和邮箱，再点「发布应用」转成正式（停在「测试」的话授权 7 天就失效；自己用不用送审，授权时提示「未经验证」就点「高级」继续）。
4. 「凭据 › 创建凭据 › OAuth 客户端 ID」，应用类型选「桌面应用」，建好后下载 JSON。
5. 把下载的 JSON 存成 CatBox 根目录下的 `runtime/connections/google/client.json`（不进 Git、不进备份），再请用户到「设置 › 连接」点「授权」。

## Google：取临时令牌

```bash
curl -s -H 'X-Catbox: 1' "${CATBOX_API:-http://127.0.0.1:4500}/api/connections/token?id=google&scopes=photos"
# → { "access_token": "...", "expires_at": 1797... }
```

- `scopes` 用逗号分隔：`drive`、`photos`（appendonly + readonly.appcreateddata，只能往里传、只看得到本应用传的）、`youtube`（youtube.readonly + yt-analytics.readonly）、`health`（Google Health API 只读：活动与运动、健康指标、睡眠；Pixel Watch / Fitbit 的数据走它，不用 Fitbit Web API）。
- 然后自己带 `Authorization: Bearer <access_token>` 调 Google 官方接口；令牌约 1 小时过期，过期再取。
- 令牌不要写进文件、日志或回复里。

## Instagram：配钥匙与取用

走官方 Instagram 接口，只读自己的号。Meta 推荐新应用用 Unified Login，老的 Instagram Login 也收。账号要是公开的专业号（创作者或商家），不用绑 Facebook 主页，自己用不用送审。登录、建应用、生成和粘贴钥匙都由用户做，Agent 只说下一步点哪里，不经手钥匙：

1. 打开 `https://developers.facebook.com/apps/`，新建一个应用（归在自己的 business portfolio 下），用途选「Manage messaging & content on Instagram」，进「Customize › API setup with Unified login」。
2. 第 1 步「Create new configuration」，在预览里点「Edit permissions」勾上 `instagram_manage_insights`（默认没勾，不勾读不到播放和触达；`instagram_basic` 默认就有），再点「Use this configuration」。预览里会写钥匙多久到期。
3. 第 2 步「Generate access tokens」点「Add account」加上自己的账号，到 Instagram 网页版「设置 › 网站权限 › 应用和网站 › 测试者邀请」里接受，回来点「Generate token」，整段复制（只显示一次）。
   已有的老应用只有「API setup with Instagram login」的，在那里加账号、点「Generate token」，权限是 `instagram_business_basic` 和 `instagram_business_manage_insights`。
4. 到「设置 › 连接」，在 Instagram 那一行点「粘贴钥匙」。平台会问出是哪个账号再存。

```bash
curl -s -H 'X-Catbox: 1' "${CATBOX_API:-http://127.0.0.1:4500}/api/connections/token?id=instagram"
# → { "access_token": "...", "api": "https://graph.facebook.com", "expires_at": 0, "user_id": "...", "username": "..." }
```

- 拿它调 `api` 给的那个官方接口，路径里写 `user_id`（`graph.facebook.com` 上 `me` 不是 Instagram 账号）；`expires_at` 是 0 表示不知道或不会到期。钥匙放请求头 `Authorization: Bearer`，不写进文件、日志或回复里，报错里带网址的先去掉 `access_token` 参数。
- 能续的平台自动续，每次用都重新取、不自己存一份。接口报没连接、到期或失效时，请用户重新粘贴。
- 在「设置 › 连接」删除只删本机这份；要彻底撤掉授权，请用户到 Instagram 的「网站权限 › 应用和网站」里移除那个应用。

## Gmail：查信与标已读

在「设置 › 连接」单独授权 Gmail。Agent 调用 `POST ${CATBOX_API:-http://127.0.0.1:4500}/api/connections/gmail`，发 JSON 并带 `X-Catbox: 1`。每次都传目标邮箱 `account` 和 `action`。平台核对授权邮箱，再向 Gmail 官方 API 发送请求。

| `action` | 请求与返回 |
|---|---|
| `unread` | 按 `INBOX` 与 `UNREAD` 列消息；有 `nextPageToken` 时用 `pageToken` 取下一页 |
| `search` | 传 Gmail 查询 `query`；分页同上 |
| `read` | 传 `messageId`；返回含 MIME 正文的邮件，文本部分的 `body.data` 用 Base64URL 解码 |
| `attachment` | 传 `messageId` 和邮件返回的 `attachmentId`；返回 Base64URL 数据 |
| `mark-read` | 传本次已检查的 `messageIds`，每批最多 1000 封；只移除未读标签 |

Google Cloud 项目须启用 Gmail API。Gmail 授权与其他 Google 用途分开在 CatBox 发起。邮箱不匹配、授权缺失或请求失败时，接口返回明确错误。这个接口只查信和标已读，不发信；用户要发邮件或消息、改用别的工具发时，先列出收件人、主题和正文全文，等用户确认再发。本机装有 `check-inbox` 技能时，可用它处理收件箱简报和浏览器补查。

## 网页平台：带登录态发请求

```bash
curl -s -X POST -H 'X-Catbox: 1' -H 'Content-Type: application/json' "${CATBOX_API:-http://127.0.0.1:4500}/api/connections/fetch" \
  -d '{"id":"bilibili","url":"https://api.bilibili.com/x/web-interface/nav"}'
# → { "status": 200, "headers": {...}, "body": "<响应原文>" }
```

- `id`：`bilibili`、`douyin`、`weixin`（视频号）、`xiaohongshu`、`youtube-studio`、`tiktok`。
- 只许发到该平台自己的域名（其他域名直接拒绝）；可带 `method`、`headers`、`body`。
- 请求由桌面外壳在共享登录空间里发出，Cookie 不会交给你；需要操作网页本身（点按钮、上传）仍用各自的浏览器工具。
- `youtube-studio` 不开登录窗（Google 不让内嵌浏览器登录），从主 Chrome 导入：用 browser-chrome 读出 `youtube.com`、`google.com` 的 Cookie（这一步固定用它，Agent 自带的浏览器工具读不到 Cookie），在同一段代码里直接 `POST /api/connections/import`（`{ id: "youtube-studio", cookies }`，带 `X-Catbox: 1`），不打印、不读出 Cookie。设置里点「登录」会把这段代码发给猫窝对话。

## 模板声明要用的连接

在模板的 `template.json` 里写，平台据此显示「谁在用」、提示缺的授权；卸掉后没人用的连接标「闲置」，用户确认后才删：

```json
"connections": ["google:photos", { "id": "google", "scopes": ["drive"] }, "instagram", "bilibili"]
```
