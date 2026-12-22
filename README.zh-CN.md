# 知迹 · MemoDock

[English](README.md) · 简体中文 · [GitHub](https://github.com/yongman/memodock) · [MIT 许可协议](LICENSE)

知迹是可以自行部署的个人知识库。先把链接、摘录和想法存进收件箱，需要时再搜索或提问，点击引用就能回到原文。使用默认的本地证据模式，无需模型密钥就能体验从记录到查证的完整流程。

## 主要功能

- **快速记录**。支持文本、Markdown、代码、链接、图片和文件。先单独粘贴网址，再补充想法，笔记会保留来源。应用打开时，离线保存的无附件记录会进入浏览器队列，联网后自动重试。
- **语音草稿**。在支持语音识别和录音的浏览器中授权麦克风，即可保存原始音频并编辑转写稿。API 也能接收由外部 OCR 和 PDF 工具提取的文字。
- **阅读与整理**。用标签、集合、智能视图、收藏和归档管理内容。阅读时可记录进度、标注段落、查看修订历史，还能用收藏和高亮生成复习队列。
- **搜索与问答**。混合搜索结合 PostgreSQL 全文检索和向量排序。默认使用本地确定性向量，回答会列出匹配的原文和引用。可选配模型生成回答，预览、采纳或撤销整理建议，还能用自己的问题集评测并导出 CSV。
- **数据管理**。可设置账号和条目隐私策略、撤销只读分享链接、创建限定权限的 API Token。在设置中导入或导出 JSON、Markdown 和 ZIP。整套服务的备份与恢复请参阅[部署手册](deploy/README.md#backup--isolated-restore)。

## 用 Docker Compose 快速启动

准备 Node.js 24+（用于生成配置）、Docker Engine 和 Compose v2.20+。首次部署时运行以下命令。

```bash
git clone https://github.com/yongman/memodock.git
cd memodock
node scripts/init-env.mjs
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
```

1. 打开[知迹](http://localhost:3000)，选择「创建账户」，填写显示名称、邮箱和 12–128 位密码。
2. 在收件箱保存一条带有独特词组的笔记，例如「果园观察手记」，再到「混合搜索」中搜索这个词组。
3. 在「AI 问答」中用相同的词组提问，点击引用核对原文。

打开[健康检查](http://localhost:3000/healthz)，确认返回的 JSON 中 `database` 为 `ok`。运行 `docker compose ps -a` 可查看各服务状态。数据库迁移和存储桶初始化完成后，对应容器会以状态码 0 退出。用 `docker compose down` 停止服务并保留数据卷。加上 `-v` 会删除卷中的数据。

## 界面语言

在登录页、工作区顶栏或「设置 → 外观与 AI 模型 → 语言」选择 **简体中文** 或 **English**。笔记详情和公开分享页也有语言菜单。切换时可保留未保存的编辑、原文、引用和离线队列。新生成的本地证据回答跟随界面语言，外部模型的回答语言由服务商决定。

网页、已安装的 PWA 和独立分享示例首次使用时读取浏览器首选语言。中文环境使用简体中文，其余环境默认英文。手动选择优先，保存在当前浏览器、当前站点的 `localStorage`。浏览器禁用本地存储时，选择仅在当前页面有效。

Chromium 剪藏扩展通过「⚙ → 语言」单独设置。首次使用时跟随浏览器界面语言，手动选择立即写入 `chrome.storage.local`，应用于弹窗、设置、工具栏标题及右键菜单。扩展管理页和快捷键描述由浏览器按自身语言显示。

## 配置

[初始化脚本](scripts/init-env.mjs)根据 [.env.example](.env.example) 生成私有的 `.env`，已有文件会保留。后续启动复用此文件，请妥善保管并避免提交密钥。如果同一台主机上已有知迹实例，请在首次启动新实例前为 `.env` 中的 `COMPOSE_PROJECT_NAME` 指定独立名称。数据卷名称由此变量决定。

| 配置项 | 用途 |
| --- | --- |
| `BIND_ADDRESS`、`WEB_PORT` | Compose 默认只将 Nginx 映射到 `127.0.0.1:3000`，由它将 `/api/` 和 `/healthz` 转发给 Fastify。 |
| `WEB_ORIGIN`、`PUBLIC_APP_ORIGIN` | 两者均填写浏览器实际访问的源，包含协议和自定义端口，末尾不加斜线。分别用于跨域访问控制和生成分享链接。远程使用时在 Nginx 前配置可信的 HTTPS 代理，并设置 `NODE_ENV=production` 启用安全 Cookie。服务默认开放注册。 |
| `POSTGRES_PASSWORD`、`DATABASE_URL` | Compose 使用随机生成的密码连接内部数据库。生成的 `DATABASE_URL` 用于宿主机开发。 |
| `S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`、`S3_BUCKET` | Compose 初始化私有 MinIO 存储桶。应用目前将附件存入 PostgreSQL，单个文件最大 25 MiB。 |
| `AI_PROVIDER`、`AI_BASE_URL`、`AI_MODEL`、`AI_API_KEY` | 服务端默认配置。`none` 使用本地证据模式。OpenAI 兼容接口、Anthropic、Ollama 的配置见[模型说明](deploy/README.md#model-modes)。 |
| `OLLAMA_ALLOWED_HOSTS` | 默认留空。使用 HTTP 或内网 Ollama 服务时，按主机名或 IP 精确填写，多项用英文逗号分隔。管理员可设置 `OLLAMA_ALLOWED_HOSTS=*`，允许本实例所有账号通过 Ollama 访问任意 HTTP／HTTPS 主机。 |
| `AI_REQUEST_TIMEOUT_SECONDS` | 单次模型请求的超时时间，包含读取响应体。取值为 1–600 的整数，单位为秒，默认 30。Ollama 冷启动较慢时可设为 `600`。 |
| `PROVIDER_ENCRYPTION_KEY`、`API_TOKEN_SECRET` | 妥善保留脚本生成的服务端密钥。前者用 64 个十六进制字符表示，用于加密账号的模型密钥，后者用于校验 API Token。 |

选择「兼容 OpenAI」或「自定义兼容 OpenAI 的服务」后，可直接填写 API 能访问的任意 HTTP 或 HTTPS 服务地址，无需单独放行主机或端口。详见[局域网示例](deploy/README.md#trusted-lan-model-services)。

在「设置 → 外观与 AI 模型」中选择服务商并填写模型名称，账号选择优先于服务端默认值。首次设置隐私策略时，选择「保存并使用模型」会关闭本地优先，选择「仅保存」会保留本地优先。若已保存过隐私策略，请在「隐私处理范围」中允许云端处理并关闭本地优先，保存后即可使用服务商模型。AI 问答顶部显示配置的模型，每条回答下方显示实际使用的模型。

开启本地优先后，问答、评测和向量索引都在自建的知迹服务器上处理。允许云端处理且关闭本地优先时，默认的 `standard_only` 只允许向模型服务商发送标准条目，`all` 还允许发送敏感条目。两种策略都会排除 `local_only` 条目。所有条目仍会同步到自建服务器。

**运行私密评测前，请关闭云端处理并保存隐私策略。** 云端问答和评测会把问题原文和符合策略的证据一起发送给模型服务商。条目分类无法过滤写在问题里的私密信息。

## 浏览器剪藏与移动端

### Chrome 和 Edge

1. 打开 `chrome://extensions` 或 `edge://extensions`，开启开发者模式，选择「加载已解压的扩展程序」，选中 [extension/](extension/) 目录。扩展采用 Manifest V3。
2. 在「设置 → 开放 API Token」创建并复制 Token。打开扩展选项，填写 Token 和服务根地址，并授予该站点的访问权限。本机 Compose 用 `http://localhost:3000`，宿主机开发用 `http://localhost:4000`。
3. 打开 `https://example.com/`，在扩展弹窗点击「仅 URL」，到收件箱查看「Example Domain」。也可以选择「整页正文」，或选中文字后右键选择「保存选区到 MemoDock」。三种方式都支持没有发布日期的网页。
4. 如果旧版因缺少日期而保存失败，升级 API 后在弹窗点击「重试失败项」即可重新提交队列中的记录。条目接口目前会跳过截图附件。保存字段和快捷键见[剪藏指南](extension/README.md)。

### Android 与 PWA

在 Android Chrome 中打开已配置 HTTPS 的站点，若浏览器提供安装选项，可从菜单安装应用并登录。直接在收件箱粘贴文字、链接，或联网添加附件。React 应用清单声明了文本、网址、图片和 PDF 分享目标，但其 Service Worker 仅处理 GET 请求，Android 系统分享尚无法直接写入部署版收件箱。[独立 PWA 示例](public/) 演示了接收分享并写入 IndexedDB 的过程，具体差异见[跨平台说明](docs/cross-platform.md)。

## MCP 与 Agent 记忆

Compose 升级时自动执行 `005_agent_memories.sql`。直接运行 API 时，先执行 `npm run migrate` 再重启服务。迁移会新建空的记忆表和按用户查询的索引，已有笔记和令牌保留原有权限。

1. 打开 **设置 → 开放 API Token**，选择 **MCP · 笔记与 Agent 记忆**，填写客户端名称，点击 **创建 Token**。完整令牌只显示一次，复制到客户端的密钥存储。每个可信客户端单独创建一枚令牌，点击 **撤销** 后下次请求立即失效。
2. 使用无状态 **Streamable HTTP** 连接 `http://localhost:3000/api/v1/mcp`，直连 API 时端口为 `4000`。每次 POST 都需携带 `Authorization: Bearer <token>`，使用专用的 `mcp` 权限。远程连接使用 HTTPS。客户端如发送 `Origin`，其值须匹配 `WEB_ORIGIN` 或 `PUBLIC_APP_ORIGIN`。
3. 令牌允许读取、写入和删除本账号的所有 `note` 类型笔记（含归档、敏感和仅本机笔记）及记忆。客户端自行控制读取后的数据去向。同一账号的 Agent 共享记忆，用户可在 **Agent 记忆** 菜单管理。笔记列表、混合搜索、AI 问答及笔记导出只使用知识库数据。删除记忆会永久清除该条内容，删除账户会一并清除其所有记忆。

以 VS Code 的 `mcp.json` 为例，使用密码提示输入令牌。

```json
{
  "inputs": [{ "type": "promptString", "id": "memoToken", "description": "MemoDock MCP token", "password": true }],
  "servers": {
    "memodock": {
      "type": "http",
      "url": "http://localhost:3000/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${input:memoToken}" }
    }
  }
}
```

| 笔记 | 记忆 | 参数 |
| --- | --- | --- |
| `create_note` | `save_memory` | 笔记传 `body`，可选 `title` 和 `contentFormat`（`plain`、`markdown`、`code`）。记忆传 `content`（1–8000 字符）。 |
| `get_note` | `get_memory` | 创建或搜索工具返回的 `id` |
| `update_note` | `update_memory` | `id` 和至少一个要修改的笔记字段，或 `id` 和替换记忆全文的 `content` |
| `search_notes` | `search_memories` | 可选 `q`（最多 500 字符）、`limit`（1–50，默认 20）、`offset`（0–10000）。省略 `q` 按更新时间倒序返回。笔记按混合检索排序并返回摘要，记忆按字面子串匹配，忽略大小写。 |
| `delete_note` | `delete_memory` | `id` |

`create_note` 和 `update_note` 的 `body` 最多接受 1,000,000 个 Unicode 码点，`文` 和 `📚` 各占一个码点。MCP 请求与单条内容创建、编辑请求的 JSON 上限均为 12,065,536 字节，包含转义、元数据和可能的 RPC 消息结构。超过请求上限时返回 HTTP 413。

`update_note` 仅更新传入的字段。并发修改不同字段时，系统会合并这些修改。如果笔记持续变动，工具返回 `item_conflict`，请先用 `get_note` 读取当前版本再重试。

在仓库根目录执行 `npm ci` 后，运行以下 Bash 示例。它会创建并清理一条示例笔记和一条记忆，预期输出十个工具名、`Orchard journal` 和 `true`。

```bash
read -rsp 'MemoDock MCP token: ' MEMODOCK_MCP_TOKEN
MEMODOCK_MCP_TOKEN="$MEMODOCK_MCP_TOKEN" node --input-type=module <<'JS'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
const client = new Client({ name: 'example', version: '1' })
const url = new URL('http://localhost:3000/api/v1/mcp')
const headers = { Authorization: `Bearer ${process.env.MEMODOCK_MCP_TOKEN}` }
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args })
  if (result.isError) throw new Error(result.content[0].text)
  return JSON.parse(result.content[0].text)
}
try {
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
  console.log((await client.listTools()).tools.map(tool => tool.name))
  const note = await call('create_note', { title: 'MCP example', body: 'Orchard' })
  try {
    await call('update_note', { id: note.id, body: 'Orchard journal' })
    console.log((await call('get_note', { id: note.id })).body)
  } finally {
    await call('delete_note', { id: note.id })
  }
  const memory = await call('save_memory', { content: 'Prefer concise examples' })
  try {
    await call('update_memory', { id: memory.id, content: 'Prefer short examples' })
    const { memories } = await call('search_memories', { q: 'short examples', limit: 5 })
    console.log(memories.some(entry => entry.id === memory.id))
  } finally {
    await call('delete_memory', { id: memory.id })
  }
} finally {
  await client.close()
}
JS
unset MEMODOCK_MCP_TOKEN
```

## 本地开发

项目用 npm workspaces 管理 [React 19 和 Vite 前端](apps/web/)与 [Fastify API](apps/api/)，两者均使用 TypeScript。[SQL 迁移](db/migrations/)负责初始化 PostgreSQL 16 和 pgvector。[Dockerfile](Dockerfile) 构建 API 和 Nginx Web 镜像，供 [Compose](docker-compose.yml) 使用。

需要热更新时，先停止完整的 Compose 服务。准备 Node.js 24+、npm 11+ 和 Bash，在仓库根目录操作。首次使用且尚无 `.env` 时先运行 `node scripts/init-env.mjs`。只加载可信的本地配置文件。

```bash
npm ci
set -a
source .env
set +a
docker compose -f docker-compose.yml -f deploy/compose.dev.yml up -d --wait postgres
npm run migrate
npm run dev
```

[开发配置](deploy/compose.dev.yml)将 PostgreSQL 绑定到 `127.0.0.1:55432`。已有支持 pgvector 的 PostgreSQL 16 时，可跳过 Compose 命令，在迁移前设置 `DATABASE_URL`。Vite 默认监听 `http://localhost:3000`，通过 `VITE_API_BASE_URL` 访问 `http://localhost:4000` 的 API。可打开[宿主机 API 健康检查](http://localhost:4000/healthz)验证连接。

### 验证

完成 `npm ci` 后，在仓库根目录运行以下命令。

```bash
npm run typecheck
npm test
npm run test:pwa
npm run test:extension
npm run build
```

`npm test` 默认跳过数据库集成用例。如需运行，请在当前终端导出已完成迁移的测试库 `DATABASE_URL` 和测试环境 `.env` 中的 `PROVIDER_ENCRYPTION_KEY`，然后运行 `MEMODOCK_INTEGRATION_TESTS=1 npm test`。PWA 和扩展测试检查代码及清单，浏览器安装和 Android 系统分享需要另行实机验证。

在独立测试实例上执行 `CHROMIUM_PATH=/path/to/chromium node scripts/memory-smoke.mjs`，验证令牌创建、撤销和桌面、手机宽度下的记忆管理。`SMOKE_BASE_URL` 默认为 `http://localhost:3000`。脚本结束时清理测试账号。

在一次性测试实例上运行 `CHROMIUM_PATH=/path/to/chromium node scripts/language-smoke.mjs`，可验证中英文桌面和移动端主流程。网页地址默认为 `http://localhost:3000`，可用 `SMOKE_BASE_URL` 指定。脚本创建临时账号和只读分享，结束后删除测试账号。

使用相同的网页地址，在 API 所在主机上运行 `CHROMIUM_PATH=/path/to/chromium node scripts/provider-smoke.mjs`。脚本使用临时账号和本机 HTTP 模拟服务商，验证跨标签页保存冲突、问答配置刷新和旧版历史引用。

在一次性完整 Compose 测试实例上可运行以下检查。冒烟脚本会创建测试账号，重复提交同一条记录，验证搜索和引用，再删除该条目。若调整过网页端口，请先设置 `SMOKE_BASE_URL`。

```bash
node scripts/compose-smoke.mjs
docker compose run --rm --no-deps -T --entrypoint /bin/sh storage-init < scripts/storage-check.sh
```

### API 接入

在「设置 → 开放 API Token」创建 Token，完整值只显示一次。将其导出为当前终端的 `MEMODOCK_TOKEN` 环境变量。以下示例需要 `items:write` 权限，每条新记录生成一个幂等键。重试同一条记录时请复用原键。

```bash
capture_id=$(node -p 'crypto.randomUUID()')
curl --fail-with-body http://localhost:3000/api/v1/items \
  -H "Authorization: Bearer $MEMODOCK_TOKEN" \
  -H "Idempotency-Key: $capture_id" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Reading notes","body":"orchard notebook","contentFormat":"markdown"}'
```

| 接口 | 用途 |
| --- | --- |
| `GET /api/v1/items/:id` | 用 `items:read` 读取已保存的条目。 |
| `GET /api/v1/search?q=orchard&view=all` | 用 `search:read` 搜索账号内的内容。 |
| `GET /api/v1/sync/status`、`GET /api/v1/sync/pull` | 用 `sync:read` 查看索引状态和拉取变更。 |
| `POST /api/v1/sync/push` | 用 `sync:write` 提交队列事件。 |

[路由定义](apps/api/src/routes.ts)涵盖认证、分享、问答、阅读状态、快照、内容整理、复习和评测。使用登录会话写入时，需携带 CSRF Cookie 和匹配的 `X-CSRF-Token` 请求头。参数校验失败会返回 HTTP 400，并提供 `error.code`、`error.requestId` 和字段详情。请求及响应示例见 [API 测试](apps/api/test/)。

## 许可协议

知迹采用 [MIT 许可协议](LICENSE)。第三方依赖各自遵循其原有许可协议。
