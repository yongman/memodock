# MemoDock

MemoDock is a capture-first personal knowledge base. This repository contains the runnable Web/PWA and API monolith for the core capture, organization, search, citation and synchronization loop.

## Repository layout

```text
apps/api/             Fastify API, cookie sessions, content/search/AI/sync endpoints
apps/web/             React + Vite responsive PWA interface
db/migrations/        PostgreSQL and pgvector schema migrations
scripts/migrate.mjs   idempotent migration runner
deploy/               production web server configuration
Dockerfile            multi-stage API and web images
docker-compose.yml    PostgreSQL/pgvector, private MinIO, migrations, API and Web stack
```

## Local development

Requirements are Node.js 24+, npm 11+, Docker Engine and Compose v2.20+. For Bash host development:

```bash
node scripts/init-env.mjs
# Skip init-env if .env already exists. Never regenerate passwords for existing volumes.
set -a; . ./.env; set +a
docker compose -f docker-compose.yml -f deploy/compose.dev.yml up -d --wait postgres
npm ci
npm run migrate
npm run dev
```

Open `http://localhost:3000`. The API health check is available at `http://localhost:4000/healthz`.

The explicit development override publishes PostgreSQL only on `127.0.0.1:55432`. The generated `.env` points host processes there; Compose overrides `DATABASE_URL` with its internal hostname. Do not run host Web and Compose Web on port 3000 simultaneously.

## Docker Compose

```bash
node scripts/init-env.mjs
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
node scripts/compose-smoke.mjs
```

Open `http://localhost:3000`; readiness is `http://localhost:3000/healthz`. Only Web is published, on loopback by default; API requests use nginx's same-origin proxy. Stop with `docker compose down`. Add `-v` **only** when intentionally deleting both database and object-store volumes. Never run smoke against real user data: it creates test accounts.

Compose uses `NODE_ENV=development` for the local HTTP demo cookie. Set `NODE_ENV=production`, `WEB_ORIGIN=https://your-host`, and an HTTPS reverse proxy before remote use. Full environment reference, diagnostics, provider examples, backup/restore and verified limitations: [deployment runbook](deploy/README.md).

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode |
| `API_HOST` | `0.0.0.0` | API bind address |
| `API_PORT` | `4000` | API port |
| `WEB_ORIGIN` | `http://localhost:3000` | CORS origin |
| `DATABASE_URL` | local PostgreSQL URL | PostgreSQL connection |
| `SESSION_COOKIE_NAME` | `memodock_session` | HttpOnly session cookie |
| `SESSION_TTL_DAYS` | `30` | Session lifetime |
| `VITE_API_BASE_URL` | `http://localhost:4000` | Host-dev Web API endpoint; Compose intentionally builds same-origin instead |
| `POSTGRES_PASSWORD` | generated | URL-safe database credential; do not change for existing volumes without rotating DB role |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | generated | Private MinIO admin credentials; not passed to Web |
| `S3_BUCKET` | `memodock` | Private bucket initialized by `storage-init` |
| `BIND_ADDRESS`, `WEB_PORT` | `127.0.0.1`, `3000` | Only published service |
| `AI_PROVIDER` | `none` | Server fallback: `none`, `openai-compatible`, `anthropic`, `ollama` |
| `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` | empty | Server-only model configuration, overridden by explicit per-user settings |

Provider API keys are accepted only by the API and are never returned to the Web client. This MVP stores the server-side value in the provider settings column. Production deployments need a secret manager or an encryption-at-rest implementation before storing sensitive keys.

## API contract

All API failures use this shape and include a request id.

```json
{
  "error": {
    "code": "invalid_credentials",
    "message": "Email or password is incorrect",
    "requestId": "req-..."
  }
}
```

Authentication uses an HttpOnly, SameSite=Lax cookie backed by PostgreSQL sessions. Item creation accepts an `Idempotency-Key` header and creates the first revision, local embedding and sync event in one transaction.

Implemented endpoint groups include the following.

- `GET /healthz`
- `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`
- `GET /api/v1/items`, `POST /api/v1/items`, `GET /api/v1/items/:id`, `PATCH /api/v1/items/:id`, `DELETE /api/v1/items/:id`
- `POST /api/v1/items/:id/favorite`, `POST /api/v1/items/:id/archive`, `GET /api/v1/items/:id/revisions`
- `GET/POST/DELETE /api/v1/tags`, `PUT /api/v1/items/:id/tags`
- `GET/POST/DELETE /api/v1/collections`, `PUT /api/v1/items/:id/collections`
- `POST /api/v1/items/:id/highlights`, `POST /api/v1/items/:id/attachments`, `GET /api/v1/attachments/:id/download`
- `GET /api/v1/search` with full-text, URL, highlight, attachment text, filters and weighted local vector recall
- `GET /api/v1/ai/conversations`, `GET /api/v1/ai/conversations/:id`, `POST /api/v1/ai/ask`
- `POST /api/v1/ai/writeback/preview`, `POST /api/v1/ai/writeback/commit`
- `GET/PUT/DELETE /api/v1/settings/providers/:provider`
- `GET /api/v1/sync/status`, `GET /api/v1/sync/pull`, `POST /api/v1/sync/push`
- `GET /api/v1/export?format=json|markdown|zip`, `POST /api/v1/import`

Search uses PostgreSQL FTS plus a deterministic 1,536-dimension local embedding index. The local index keeps the workflow runnable without a model credential. Configured OpenAI-compatible, Anthropic or Ollama providers are called only from the server. Evidence is wrapped as untrusted data and never receives tool permissions.

## Database migrations

Migrations are ordered SQL files in `db/migrations`. The runner records applied filenames in `schema_migrations` and wraps each migration in a transaction.

```bash
npm run migrate
```

The schema includes users, sessions, knowledge items, revisions, chunks, attachments, highlights, tags, collections, relations, conversations, chat messages, citations, sync events, processing jobs, provider settings, idempotency keys and write-back drafts. Full-text indexes use PostgreSQL `tsvector`, and local/provider embeddings use `pgvector`.

## Tests and checks

```bash
npm test
npm run typecheck
npm run build
# After the host-development env + database setup above:
MEMODOCK_INTEGRATION_TESTS=1 npm test
node scripts/compose-smoke.mjs
```

The default suite runs eight unit tests and skips the database integration case. With PostgreSQL and migrations available, the integration case verifies registration, idempotent capture, hybrid search, citation creation and deletion cleanup.

## Current scope and known limitations

The Web/PWA implements Inbox, all content, favorites, archive, collections, tags, global search, AI Q&A and settings. It supports text, Markdown, code, links, image/file attachments, revision history, a local offline capture queue, a recent-content cache, import/export and provider configuration. Attachments are stored in PostgreSQL `bytea` for this MVP and are limited to 25 MB per file.

The local AI mode produces evidence-grounded summaries and clickable citations. It does not claim model-quality semantic understanding. External model availability, browser extension behavior and Android share behavior are outside the deployment checks. Compose provisions a private MinIO bucket and its read/write/delete path is verified separately; the current attachment API still stores bytes in PostgreSQL, not MinIO. Indexing is synchronous in API transactions: no fake background worker is deployed. Background extraction, asynchronous attachment OCR and an application S3 adapter remain follow-up work.

The GitHub repository is `https://github.com/yongman/memodock`. It is private because no visibility requirement was provided. The repository is attached to the Multica MemoDock project after creation.
