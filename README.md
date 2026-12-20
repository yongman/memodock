# MemoDock PWA Android 分享入口

这是 MemoDock 的 Android 分享入口子任务交付物。它采用可安装 PWA 和 Web Share Target API，Android Chrome 安装后可以在系统分享菜单中选择 MemoDock，将文本、URL、图片或 PDF 送入 Inbox。

## 已实现

- `manifest.webmanifest` 声明 Web Share Target，接收 `title`、`text`、`url`、图片和 PDF 文件。
- service worker 拦截 `/share-target` 的 `POST`，先把分享文本、URL 和附件 Blob 写入 IndexedDB，再打开应用页面。页面关闭或网络离线时也不会因为请求失败而丢失分享内容。
- PWA Inbox、快速记录、搜索和 AI 问答界面。
- 本地离线捕获队列，记录 `pending`、`syncing`、`synced`、`failed` 状态、失败原因和重试次数。
- 网络恢复后自动将待同步项以 `multipart/form-data` 发送到 `POST /api/items`，带 `Idempotency-Key` 和客户端 ID。
- 图片和 PDF 保留附件名称、MIME 类型、大小和 Blob。服务端接收后可以继续进入 OCR/PDF 文本处理链。
- `#note/<id>` 深链接。未同步项从本地打开，已同步项请求 `GET /api/items/:id`。
- 搜索调用 `GET /api/search?q=...`，AI 问答调用 `POST /api/ai/ask`。API 不可用时，Inbox 和搜索仍可使用本地数据，AI 会显示明确的连接状态。
- 安装提示、响应式移动端布局、同步状态和队列计数。

## 真实限制

当前交付是 PWA 分享入口，没有 Android 原生 APK。Web Share Target 需要 HTTPS 或 localhost，Android Chrome 需要先安装 PWA 才会把 MemoDock 加入系统分享菜单。浏览器、WebView 或未安装状态不支持系统级分享目标时，仍可直接打开 PWA 进行快速记录。

本地代码不会声称完成 OCR。图片和 PDF 会可靠保存附件元数据与原始 Blob，并由 `POST /api/items` 的服务端处理链决定是否产生 OCR 或 PDF 文本。没有可用 API 时，内容仍可离线保存在本机，服务端索引不会被伪造为完成。

## 本地运行

```bash
npm test
npm run serve
```

然后打开 `http://localhost:4173`。`python3 -m http.server` 只能提供静态 PWA 和本地离线队列。需要真实同步、服务端搜索和 AI 问答时，在反向代理下提供同源 `/api`，或在页面加载前设置 `window.MEMODOCK_API_BASE`。

## API 约定

同步请求使用 `POST /api/items` 和 `multipart/form-data` 字段 `client_id`、`idempotency_key`、`title`、`body`、`source_url`、`source_url_normalized`、`capture_method`、`captured_at`、重复的 `attachment_metadata`，以及重复的 `attachments` 文件字段。请求头包含 `Idempotency-Key` 和 `X-MemoDock-Client-Id`。

客户端使用以下接口获取服务端数据：

- `GET /api/items?view=inbox&limit=50`
- `GET /api/items/:id`
- `GET /api/search?q=<query>&limit=20`
- `POST /api/ai/ask`，JSON 为 `{ "question": "...", "scope": "inbox" }`

响应中的笔记可以使用 `id`、`title`、`body` 或 `content`、`source_url` 或 `sourceUrl`、`created_at`。AI 响应使用 `answer` 或 `content`，可选 `citations` 数组。

## Android 手工验收

1. 用 HTTPS 部署静态目录，或在 Android Chrome 使用可访问的开发服务器地址。
2. 打开 MemoDock，使用浏览器菜单选择“安装应用”或“添加到主屏幕”。
3. 在 Chrome、文章阅读器或文件管理器中选择一段文字、一个 URL、图片或 PDF，点击系统分享，选择 MemoDock。
4. MemoDock 打开后确认分享内容已填入快速记录表单，点击“保存到 Inbox”。
5. 关闭网络后重复分享，确认队列显示待同步并且 Inbox 仍可查看。
6. 恢复网络，确认队列自动尝试同步。服务端失败时确认条目显示“同步失败”和错误原因，点击“重试同步”。
7. 使用 `/#note/<server-or-local-id>` 打开已保存条目，确认未同步内容从本地打开。

## 后续原生 Android 工作

如果需要无需安装 PWA 的原生系统分享目标，应增加 Android 项目并声明 `ACTION_SEND`、`ACTION_SEND_MULTIPLE`、`text/plain`、`text/uri-list`、`image/*` 和 `application/pdf` intent filter。原生端可复用本 README 的 API、幂等键、附件字段和深链接协议。当前环境没有 Android SDK 和设备，因此没有把未验证的 APK 写成已交付能力。
