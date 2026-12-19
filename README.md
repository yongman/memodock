# MemoDock

MemoDock is a capture-first personal knowledge base. This repository contains the runnable foundation for the Web/PWA and API monolith that later browser and Android clients will use.

## Repository layout

```text
apps/api/             Fastify API, cookie sessions, item capture endpoints
apps/web/             React + Vite responsive Inbox shell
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

Production deployments must provide a strong database password, HTTPS, and a secret-management strategy for provider API keys. The current foundation stores provider settings as an encrypted-key placeholder column. Key management and object storage are follow-up work.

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

Implemented endpoints are `GET /healthz`, `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`, `GET /api/v1/items`, and `POST /api/v1/items`. Authentication uses an HttpOnly, SameSite=Lax cookie backed by PostgreSQL sessions. Item creation accepts an `Idempotency-Key` header and creates the first revision in one transaction.

## Database migrations

Migrations are ordered SQL files in `db/migrations`. The runner records applied filenames in `schema_migrations` and wraps each migration in a transaction.

```bash
npm run migrate
```

The initial schema includes users, sessions, knowledge items, revisions, chunks, attachments, highlights, tags, collections, relations, conversations, chat messages, citations, sync events, processing jobs, provider settings, and idempotency keys. Full-text indexes use PostgreSQL `tsvector`, while vector columns are ready for `pgvector` embeddings.

## Tests and checks

```bash
npm test
npm run typecheck
npm run build
```

The current smoke suite validates the stable API error object. Database integration tests, search, AI citation behavior, extension, Android sharing, import/export, and conflict resolution are planned for the follow-up implementation issues.

## Current scope and known limitations

This foundation intentionally keeps the first running surface small. It has account registration/login, session isolation, a responsive Inbox capture flow, persisted revisions, idempotent note creation, health checks, migration tooling, and the schema contracts needed by the next work streams. Search, ingestion, vector generation, AI providers, browser extension, Android share target, object storage, background processing, import/export, and full PWA offline replay are not implemented yet.

The GitHub repository is `https://github.com/yongman/memodock`. It is private because no visibility requirement was provided. The repository is attached to the Multica MemoDock project after creation.
