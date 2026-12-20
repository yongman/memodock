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
docker-compose.yml    PostgreSQL/pgvector, API and Web stack
```

## Local development

Requirements are Node.js 24+, npm 11+, and PostgreSQL 16 with the `pgvector` extension. Copy `.env.example` to `.env`, then install and migrate.

```bash
cp .env.example .env
npm install
npm run migrate
npm run dev
```

Open `http://localhost:3000`. The API health check is available at `http://localhost:4000/healthz`.

The database-only service can be started with `docker compose up -d postgres`, after which local API and Web processes can run with `DATABASE_URL=postgres://memodock:memodock@localhost:55432/memodock npm run dev`. Compose uses host port `55432` so it does not collide with an existing PostgreSQL installation.

## Docker Compose

```bash
docker compose up --build
```

Open `http://localhost:3000` and check `http://localhost:4000/healthz`. Stop the stack with `docker compose down`. Add `-v` only when intentionally deleting the local PostgreSQL volume.

Compose uses `NODE_ENV=development` so the local HTTP demo can send the session cookie. Production deployments must serve the API through HTTPS.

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
| `VITE_API_BASE_URL` | `http://localhost:4000` | Web API endpoint |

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
DATABASE_URL=postgres://memodock:memodock@localhost:55432/memodock \
  MEMODOCK_INTEGRATION_TESTS=1 npm test
```

The default suite runs five unit tests and skips the database integration case. With PostgreSQL and migrations available, the integration case verifies registration, idempotent capture, hybrid search, citation creation and deletion cleanup.

## Current scope and known limitations

The Web/PWA implements Inbox, all content, favorites, archive, collections, tags, global search, AI Q&A and settings. It supports text, Markdown, code, links, image/file attachments, revision history, a local offline capture queue, a recent-content cache, import/export and provider configuration. Attachments are stored in PostgreSQL `bytea` for this MVP and are limited to 25 MB per file.

The local AI mode produces evidence-grounded summaries and clickable citations. It does not claim model-quality semantic understanding. Provider credentials, external model availability, browser extension behavior, Android share behavior and production object storage are outside the checks run in this issue. Background extraction and asynchronous attachment OCR remain follow-up work.

The GitHub repository is `https://github.com/yongman/memodock`. It is private because no visibility requirement was provided. The repository is attached to the Multica MemoDock project after creation.
