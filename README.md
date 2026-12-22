# MemoDock · 知迹

English · [简体中文](README.zh-CN.md) · [GitHub](https://github.com/yongman/memodock) · [MIT License](LICENSE)

MemoDock is a self-hosted personal knowledge base. Save a link, a passage or a note in your inbox, then find it again by searching your collection or asking a question. Each citation takes you back to the saved evidence. You can try the entire workflow locally without a model key.

## What you can do

- **Capture** text, Markdown, code, links, images and files. Paste a URL on its own, then add a comment to keep the source with your note. In an open app, offline captures without attachments queue in the browser and retry on reconnect.
- **Record voice drafts** with microphone access in browsers that support speech recognition and recording. Edit the transcript alongside the original audio. The API also accepts extracted text from OCR and PDF tools you supply.
- **Read and organize** with tags, collections, saved searches, favorites and an archive. Track reading progress, highlight a passage, inspect revisions and build a review queue from favorites and highlights.
- **Search and ask** across your notes with PostgreSQL full-text search and vector ranking. The default mode uses deterministic local vectors and returns matching excerpts with citations. Optional model providers can generate answers. Preview suggested edits, accept or reject them and revert accepted organization suggestions. Run your own evaluation questions and export results as CSV.
- **Control your data** with account and item privacy settings, revocable read-only links and scoped API tokens. Import and export JSON, Markdown or ZIP from Settings. For a complete instance backup, follow the [backup and restore guide](deploy/README.md#backup--isolated-restore).

## Quick start with Docker Compose

Use Node.js 24+ for the setup script, Docker Engine and Compose v2.20+. Run these commands from a fresh checkout.

```bash
git clone https://github.com/yongman/memodock.git
cd memodock
node scripts/init-env.mjs
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
```

1. Open [MemoDock](http://localhost:3000). Select **Create account** and enter a display name, email and a password of 12–128 characters.
2. In the inbox, save a note containing a distinctive phrase such as `orchard notebook`. Find it under **Hybrid search**.
3. Open **AI Q&A**, ask about the same phrase and select a citation to check its source.

The [health endpoint](http://localhost:3000/healthz) should return `"database":"ok"`. Use `docker compose ps -a` to inspect startup. The migration and bucket initialization containers exit with code 0 after setup. Stop with `docker compose down` to keep your volumes. Adding `-v` deletes the stored data.

## Interface language

Choose **English** or **简体中文** on the sign-in page, in the top bar, or under **Settings → Appearance & AI → Language**. A selector is also available inside note details and on public shares. Switching languages keeps unsaved edits, source text, citations, and queued captures intact. New local evidence answers use the selected language. External providers control the language of their responses.

The Web app, installed PWA and standalone share example use the browser’s primary language on first use. Chinese selects Simplified Chinese and other languages default to English. An explicit choice takes precedence and is stored in `localStorage` for that browser and site. If storage is blocked, it lasts for the current page.

In the Chromium clipper, open **⚙ → Language**. The extension starts with Chrome’s UI language and saves your choice immediately in `chrome.storage.local`, independently of the website. It applies to the popup, settings, toolbar title, and context menus. Chrome controls the extension listing and keyboard shortcut descriptions.

## Configuration

The [setup script](scripts/init-env.mjs) creates a private `.env` from [.env.example](.env.example) once. Reuse it on subsequent starts. Keep this file and its generated secrets out of version control. If you already run MemoDock on the same host, give a new installation a unique `COMPOSE_PROJECT_NAME` in `.env` before starting it. This value determines the data volume names.

| Setting | How to use it |
| --- | --- |
| `BIND_ADDRESS`, `WEB_PORT` | Compose publishes only Nginx on `127.0.0.1:3000` by default. It proxies `/api/` and `/healthz` to Fastify. |
| `WEB_ORIGIN`, `PUBLIC_APP_ORIGIN` | Set both to the browser origin including any custom port, without a trailing slash. They control CORS and generated share links. For remote use, put a trusted HTTPS proxy in front of Nginx and set `NODE_ENV=production` for secure cookies. Registration is open. |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | Compose builds an internal connection URL from the generated password. The generated `DATABASE_URL` targets the host development port. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` | Compose provisions a private MinIO bucket. The application currently stores attachment bytes in PostgreSQL, with a 25 MiB limit per file. |
| `AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` | Server defaults. Start with `none` for local evidence. See [model configuration](deploy/README.md#model-modes) for OpenAI-compatible endpoints, Anthropic and Ollama. |
| `OLLAMA_ALLOWED_HOSTS` | Empty by default. For HTTP or private Ollama services, list exact hostnames or IPs separated by commas. Administrators can set `OLLAMA_ALLOWED_HOSTS=*` to allow any HTTP(S) host for every account using Ollama. |
| `AI_REQUEST_TIMEOUT_SECONDS` | Deadline per model request, including the response body. Accepts 1–600 whole seconds and defaults to 30. Set `600` for slow Ollama cold starts. |
| `PROVIDER_ENCRYPTION_KEY`, `API_TOKEN_SECRET` | Keep these generated server secrets stable. The first is a 64-character hex key for encrypting account provider keys. The second is used to verify API tokens. |

For OpenAI-compatible and custom providers, enter any HTTP or HTTPS base URL reachable by the API. No host or port approval is required. See the [LAN example](deploy/README.md#trusted-lan-model-services).

Under **Settings → Appearance & AI**, select a provider and enter a model name. Your choice overrides the server default. If you have never saved a privacy policy, choose **Save and use model** to turn off local-first processing or **Save only** to keep it on. If you already saved a policy, enable cloud processing and turn off local-first processing under **Privacy settings** to use the provider. AI Q&A shows the configured model above the conversation and the actual model below each answer.

Local-first mode keeps Q&A, evaluations and vector indexing on your MemoDock server. With cloud processing enabled and local-first off, `standard_only` (the default) allows only standard items to reach the provider. `all` also allows sensitive items. Both scopes exclude `local_only` items from cloud processing. All items still sync to your server.

**For private evaluations, disable cloud processing and save the policy before starting a run.** Cloud Q&A and evaluations send the question itself along with eligible evidence. The item filter cannot redact private details you type into a question.

## Capture from other devices

### Chrome and Edge

1. Enable developer mode at `chrome://extensions` or `edge://extensions` and load [extension/](extension/) as an unpacked Manifest V3 extension.
2. Create a token in **Settings → API tokens** and copy it when it appears. In the extension options, enter the token and the server root. Use `http://localhost:3000` for local Compose or `http://localhost:4000` for the host API. Grant access to that origin.
3. Open `https://example.com/`, choose **URL only** in the popup and look for **Example Domain** in your inbox. You can also save the full page (**Full page**) or select text and choose **Save selection to MemoDock** from the context menu. All three work without a publication date.
4. If a capture previously failed because the date was missing, upgrade the API and click **Retry failed items** in the popup to replay the queued entry. The item endpoint currently skips screenshot attachments. See the [clipper guide](extension/README.md) for saved fields and shortcuts.

### Android and PWA

Open the HTTPS deployment in Android Chrome, install the web app from the browser menu where available and sign in. Use the inbox to paste text or links and attach files while online. The React app declares a share target for text, URLs, images and PDFs, but its service worker handles only GET requests. Android system sharing into the deployed inbox is incomplete. The [standalone PWA example](public/) demonstrates receiving shares in IndexedDB. See [platform support](docs/cross-platform.md) for the implementation details.

## MCP and agent memory

Compose runs migration `005_agent_memories.sql` on upgrade. For a host install run `npm run migrate` before restarting the API. The migration adds an empty table and an owner index. Existing notes and API tokens keep their current permissions.

1. In **Settings → API tokens**, choose **MCP · Notes and agent memories**, name the client and click **Create token**. Copy the token once into the client's secret store. **Revoke** disables it on the next request. Use a separate token for each trusted client.
2. Connect with stateless **Streamable HTTP** at `http://localhost:3000/api/v1/mcp` (direct API port `4000`). Every POST requires `Authorization: Bearer <token>` with the dedicated `mcp` scope. Use HTTPS for remote connections. If the client sends `Origin`, it must match `WEB_ORIGIN` or `PUBLIC_APP_ORIGIN`.
3. This grants read, write and delete access to all of your `note` items, including archived, sensitive and local-only notes, and your agent memories. The client controls where it sends the data it reads. Agents on one account share memories. Manage them in **Agent memories**. Memory text lives outside note lists, hybrid search, Q&A and note exports. Deleting a memory or its account permanently removes the corresponding memory data.

For example, in VS Code's `mcp.json` use a password prompt.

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

| Notes | Memories | Arguments |
| --- | --- | --- |
| `create_note` | `save_memory` | Notes take `body`, optional `title` and `contentFormat` (`plain`, `markdown`, `code`). Memories take `content` (1–8000 characters). |
| `get_note` | `get_memory` | `id` returned by the create or search tool |
| `update_note` | `update_memory` | `id` and one or more note fields, or `id` and the full replacement `content` |
| `search_notes` | `search_memories` | Optional `q` (up to 500 characters), `limit` (1–50, default 20), `offset` (0–10000). Omit `q` for recent entries. Notes use hybrid ranking and return snippets. Memory search matches literal substrings ignoring case. |
| `delete_note` | `delete_memory` | `id` |

`create_note` and `update_note` accept up to 1,000,000 Unicode code points in `body`. Both `文` and `📚` count as one code point each. MCP requests and individual item creation and edit requests can use up to 12,065,536 bytes of JSON, including escapes, metadata and any RPC envelope. Larger requests receive HTTP 413.

`update_note` applies only the fields you supply. Concurrent edits to different fields are combined. If the note keeps changing and the tool returns `item_conflict`, read it with `get_note` before retrying your changes.

After `npm ci`, run this Bash example from the repository root. It creates and removes a sample note and memory. Expect ten tool names, `Orchard journal` and `true`.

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

## Development

The npm workspaces contain a [React 19 and Vite web app](apps/web/) and a [Fastify API](apps/api/), both written in TypeScript. [SQL migrations](db/migrations/) set up PostgreSQL 16 with pgvector. The [Dockerfile](Dockerfile) builds the API and the Nginx web image used by [Compose](docker-compose.yml).

For hot reload, stop the full stack first. Use Node.js 24+, npm 11+ and Bash at the repository root. Run `node scripts/init-env.mjs` once if you do not already have `.env`. Load only a trusted local file.

```bash
npm ci
set -a
source .env
set +a
docker compose -f docker-compose.yml -f deploy/compose.dev.yml up -d --wait postgres
npm run migrate
npm run dev
```

The [development override](deploy/compose.dev.yml) binds PostgreSQL to `127.0.0.1:55432`. To use an existing PostgreSQL 16 instance with pgvector instead, set `DATABASE_URL` before migration and skip the Compose command. Vite serves `http://localhost:3000` and uses `VITE_API_BASE_URL` to reach the API at `http://localhost:4000` by default. Check the [host API health](http://localhost:4000/healthz).

### Verification

Run from the repository root after `npm ci`.

```bash
npm run typecheck
npm test
npm run test:pwa
npm run test:extension
npm run build
```

`npm test` skips database integration cases by default. To include them, export `DATABASE_URL` for a migrated test database and `PROVIDER_ENCRYPTION_KEY` from your test `.env`, then run `MEMODOCK_INTEGRATION_TESTS=1 npm test`. PWA and clipper tests check code and manifests. Device installation and Android system sharing require separate browser checks.

To check both languages on desktop and mobile, run `CHROMIUM_PATH=/path/to/chromium node scripts/language-smoke.mjs` on a disposable instance. Set `SMOKE_BASE_URL` to the web origin if it differs from `http://localhost:3000`. The script creates temporary accounts and read-only shares, then deletes each test account.

Run `CHROMIUM_PATH=/path/to/chromium node scripts/provider-smoke.mjs` with the same web origin and the API running on the same host as the test. It uses a temporary account and a loopback HTTP provider to check stale saves across tabs, chat refreshes and legacy citations.

Run `CHROMIUM_PATH=/path/to/chromium node scripts/memory-smoke.mjs` against a disposable Compose instance to exercise token creation, revocation and memory management at desktop and mobile widths. `SMOKE_BASE_URL` defaults to `http://localhost:3000`. The script removes its test account.

For a disposable full Compose instance, run the following checks. The smoke script creates a test account, retries the same capture, verifies search and citations, then deletes the item. Set `SMOKE_BASE_URL` if you changed the web port.

```bash
node scripts/compose-smoke.mjs
docker compose run --rm --no-deps -T --entrypoint /bin/sh storage-init < scripts/storage-check.sh
```

### API integration

Create a scoped token under **Settings → API tokens**. The full token appears once. Export it as `MEMODOCK_TOKEN` in your shell. This example needs `items:write` and uses a fresh idempotency key. Reuse the same key when retrying the same capture.

```bash
capture_id=$(node -p 'crypto.randomUUID()')
curl --fail-with-body http://localhost:3000/api/v1/items \
  -H "Authorization: Bearer $MEMODOCK_TOKEN" \
  -H "Idempotency-Key: $capture_id" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Reading notes","body":"orchard notebook","contentFormat":"markdown"}'
```

| Route | Purpose |
| --- | --- |
| `GET /api/v1/items/:id` | Read the saved item with `items:read`. |
| `GET /api/v1/search?q=orchard&view=all` | Search across the account with `search:read`. |
| `GET /api/v1/sync/status`, `GET /api/v1/sync/pull` | Inspect indexing and fetch changes with `sync:read`. |
| `POST /api/v1/sync/push` | Submit queued events with `sync:write`. |

The [route definitions](apps/api/src/routes.ts) cover authentication, sharing, Q&A, reader state, snapshots, organization, reviews and evaluation. Session-authenticated writes use the CSRF cookie and matching `X-CSRF-Token` header. Validation errors return HTTP 400 with `error.code`, `error.requestId` and field details. See the [API tests](apps/api/test/) for request and response examples.

## License

MemoDock is released under the [MIT License](LICENSE). Third-party dependencies retain their respective licenses.
