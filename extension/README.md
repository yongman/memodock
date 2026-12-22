# MemoDock Chromium Web Clipper

这是一个独立的 Chromium Manifest V3 扩展目录。扩展无需打包器即可加载到 Chrome 或 Edge，目录与 Web/API 代码分离，方便独立构建和 review。

## 功能

- 整页正文剪藏，保留标题、作者、发布时间、站点、原始 URL、规范化 URL、抓取时间、清洗后的正文和清洗后的 HTML 快照。
- 当前选区剪藏，附带页面正文中的前后文。选区抽取失败时仍提交 URL、标题和选区文本。
- 当前 URL/标题剪藏。
- 可见区域截图剪藏。
- Popup、右键菜单和快捷键入口。
- 集合选择、标签、备注。未选择集合时发送 `collection_id: null`，服务端按 Inbox 处理。
- 内容 SHA-256 hash 和本地重复检测。重复提交使用 `Idempotency-Key`，服务端也可以用同一键保证幂等。
- IndexedDB 离线队列。网络恢复后由 alarm 自动重试，Popup 可手动重试失败项，Badge 显示待同步和失败数量。
- 状态反馈包含已排队、保存并索引、完成索引、重复和失败原因。

## 界面语言

打开弹窗右上角的齿轮，在「语言 / Language」选择「简体中文」或「English」。首次打开时读取 Chrome 界面语言，中文使用简体中文，其余语言默认英文。扩展使用独立的 `chrome.storage.local` 偏好，选择后立即生效。弹窗、设置页、工具栏标题和右键菜单会随之更新。扩展管理页和快捷键说明由 Chrome 选择语言。

## 加载扩展

1. 在仓库根目录运行 `npm run test:extension`。
2. 打开 `chrome://extensions` 或 `edge://extensions`。
3. 开启开发者模式。
4. 点击“加载已解压的扩展程序”，选择 `extension/` 目录。
5. 在 MemoDock 的「设置 → 开放 API Token」创建并复制 Token。打开扩展设置，填写服务根地址和 Token。使用本机 Compose 时填 `http://localhost:3000`，宿主机开发时填 `http://localhost:4000`。
6. 打开 `https://example.com/`，在扩展弹窗点击「仅 URL」，到收件箱查看「Example Domain」。也可以点击「整页正文」，或选中文字后右键选择「保存选区到 MemoDock」。三种方式都支持没有发布日期的网页。
7. 如果旧版 API 因缺少日期返回 400，升级 API 后点击弹窗中的「重试失败项」。扩展会用原来的幂等键重发队列记录。

首次保存 API 地址时，Chrome/Edge 会请求该地址的访问权限。扩展使用可选 host permission，只申请配置的 API origin。

默认 API 地址是 `http://localhost:4000`。扩展会请求以下路径：

- `GET /healthz`
- `GET /api/v1/auth/me`
- `GET /api/v1/collections`
- `GET /api/v1/tags`
- `POST /api/v1/items`

## Capture API 契约

扩展使用 JSON 请求体和 `Idempotency-Key` 请求头，配置 Token 后附带 `Authorization: Bearer …`，并以 `credentials: include` 请求发送会话 Cookie。请求体包含 `title`、`body`、`type`、`sourceUrl`、`idempotencyKey` 和下方示例中的 `capture` 对象。

```json
{
  "schema_version": "memodock.capture.v1",
  "idempotency_key": "uuid",
  "source_url": "https://example.com/article?utm_source=mail",
  "canonical_url": "https://example.com/article",
  "title": "Article title",
  "author": "Author",
  "published_at": "2026-12-20T01:00:00Z",
  "site_name": "Example",
  "captured_at": "2026-12-20T01:02:00Z",
  "capture_method": "page",
  "content_type": "text/html",
  "content": "Cleaned article text",
  "selection_text": "",
  "selection_context": "",
  "snapshot_html": "<html>...</html>",
  "content_hash": "sha256",
  "collection_id": null,
  "tags": ["research"],
  "note": "Read later",
  "attachments": []
}
```

当前[条目接口](../apps/api/src/routes.ts)保存标题、正文和来源 URL，自行规范化 URL，并读取 `capture` 中的作者、站点、剪藏方式、选区和上下文。提交 `snapshot_html` 时会创建首版快照。`capture.published_at` 接受字符串、`null` 或省略。扩展队列还包含发布时间、集合、标签、备注和截图，但该接口不会自动把这些嵌套字段写入条目或附件。

首次创建成功返回 HTTP 201。在幂等键有效期内重发相同请求会返回 HTTP 200 和原条目。扩展成功后移除队列记录，弹窗可能显示「已保存，正在索引」，可在收件箱确认结果。`408`、`425`、`429` 和 `5xx` 会进入指数退避队列，其他 HTTP 错误会保留失败原因并等待手动重试。

网页内容被当作不可信输入处理。注入的快照会移除脚本、样式、iframe、对象、canvas、事件属性和 `javascript:` 链接，API 服务端仍必须对 HTML 和 Markdown 做最终清洗。

## 验收路径

### URL、整页、选区和失败回退

1. 加载扩展并配置可访问的 MemoDock API。
2. 打开普通文章页，点击扩展图标后点击“整页正文”。成功响应后 Popup 显示索引状态。
3. 在文章中选择一段文字，使用右键菜单“保存选区到 MemoDock”。请求中包含 `selection_text` 和 `selection_context`。
4. 使用“仅 URL”按钮，验证 `content` 可以为空而 URL、标题和来源仍存在。
5. 在 `chrome://extensions` 页面或登录限制页面触发剪藏。脚本注入失败时请求仍包含当前 tab 的 URL 和标题，选区右键值仍会保留。

### 重复和离线同步

1. 对相同页面连续提交两次，服务端收到相同 `content_hash`，第二次本地会显示重复并避免重复上传。
2. 将 API 地址暂时改为不可达地址，提交内容。Popup 显示失败原因，扩展 Badge 显示失败队列数量。
3. 恢复 API 后等待一分钟，或点击“重试失败项”。同一条记录使用原来的 `Idempotency-Key` 重试，成功后队列和 Badge 清零。

### 截图、右键和快捷键

- Popup 的“截图”会调用 `captureVisibleTab`，同时保存正文和 PNG data URL。
- 右键菜单提供整页、选区和 URL。
- `Alt+Shift+M` / `MacCtrl+Shift+M` 触发整页剪藏，其他快捷键可在浏览器扩展快捷键设置中绑定。

## 测试

```bash
npm run test:extension
```

测试覆盖规范化 URL、中文/英文/代码混合正文清洗、标签解析、SHA-256 content hash、幂等 payload、API URL 和 Manifest 权限/入口。浏览器手工验收步骤见上文。

## 已知限制

- 账号登录和 Token 生命周期由 MemoDock API 负责。扩展只保存用户手动配置的 Bearer Token，不会把 API Key 写入网页上下文。
- 扩展的后台服务通过浏览器授予的站点访问权限请求 API。若更换服务地址，请重新保存设置、授权新地址并测试连接。
- 站点模板、复杂动态页面的正文识别和服务端索引由 API/后续处理任务负责。扩展提供通用 DOM 清洗和失败回退。
- Screenshot 使用当前可见视口，长页面截图拼接需要后续版本支持。
