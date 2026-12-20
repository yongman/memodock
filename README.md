# MemoDock

MemoDock is a capture-first personal knowledge base with a runnable Web/PWA, Fastify API, PostgreSQL and pgvector stack. The current release covers the core capture, organization, search, citation and synchronization loop, plus user-confirmed knowledge discovery and review workflows.

## Project information

- GitHub repository: `https://github.com/yongman/memodock`
- Multica project: `知迹 · MemoDock`
- Local Web address: `http://localhost:3000`
- Local API address: `http://localhost:4000`
- API health check: `http://localhost:4000/healthz`

## Repository layout

```text
apps/api/             Fastify API, cookie sessions, capture, search, AI and sync routes
apps/web/             React and Vite responsive PWA
extension/            Chromium Manifest V3 clipper
public/               Static PWA assets and share-target service worker
apps/api/test/        API unit and integration tests
test/                 PWA and capture contract tests
db/migrations/        PostgreSQL and pgvector schema migrations
docs/                 Cross-platform support boundaries and integration notes
scripts/migrate.mjs   Idempotent migration runner
scripts/compose-smoke.mjs  Compose health and capture smoke test
deploy/               Nginx configuration and deployment runbook
Dockerfile            Multi-stage API and Web images
docker-compose.yml    PostgreSQL/pgvector, private MinIO, migrations, API and Web stack
```

## Implemented capabilities

### Web and PWA

- Inbox, all content, favorites, archive, collections, tags, global search, AI Q&A and settings
- Quick capture for text, Markdown, code, links, images and files
- Revision history, highlights, collections, tags and source URLs
- Offline capture queue with local recent-content cache and automatic synchronization
- Sync state, queue count, index state and failure messages
- Web Share Target manifest for text, URL, image and PDF sharing
- Citation cards that open the source URL or the item detail view
- JSON, Markdown and ZIP export plus JSON, Markdown and ZIP import
- Browser speech capture that saves an editable transcript draft and optionally keeps the original audio attachment
- Reading queue with unread, reading, snoozed and read states, progress, reminders, Reader font and dark-mode settings, table of contents, highlights and annotations
- Site templates with domain matching, enable/disable, selector preview, metadata variables and reset-to-default behavior

### API

- Cookie-based session authentication with PostgreSQL-backed sessions
- Stable error responses with request IDs
- Validation failures return HTTP 400 with `validation_error` and field details
- Idempotent item creation using the `Idempotency-Key` header
- PostgreSQL full-text search and deterministic local embeddings with hybrid ranking
- Evidence-grounded local AI answers with citations and write-back preview and commit routes
- Tags, collections, favorites, archive, revisions, highlights and attachments
- Sync pull and push endpoints with per-user data isolation
- Provider settings for OpenAI-compatible, Anthropic, Ollama, custom endpoints and no-AI mode
- Unified Provider contract for chat, embedding, reranker, OCR and transcription
- Per-account privacy policy and item-level `standard`, `sensitive` and `local_only` processing controls
- Server-encrypted provider credentials, scoped API Tokens and bearer-authenticated API access
- Public sharing disabled by default, single-item read-only shares with revocation, and authenticated item shares
- Account deletion with cascade cleanup for content, attachments, indexes, sessions, providers, tokens and shares
- JSON, Markdown and ZIP export and import
- Smart views and saved searches with keyword, type, source and date filters
- Similar content, related content, duplicate detection and reverse-link panels
- AI organization previews for summaries, tags, topics, entities and action items
- Explicit accept, reject, revert and audit records for AI organization suggestions
- Lightweight entity pages and user-created entity relations
- Optional review queues from favorites and highlights
- Topic summaries and time-based discovery views
- Personal evaluation sets with Recall@10, citation accuracy, abstention rate, latency and retrieval-channel metrics
- CSV evaluation export and unified helpful, irrelevant and citation-error feedback events
- Source metadata, capture method, HTML snapshot history and client-driven link freshness checks
- Voice draft, OCR, PDF page and transcription processing routes with idempotency keys and observable processing jobs

### Chromium extension

The `extension/` directory provides a standalone Chromium Manifest V3 clipper. It supports URL and title capture, full-page text capture, selection capture with context, visible-tab screenshots, Popup, context menus, keyboard shortcuts and an IndexedDB retry queue. The extension performs URL canonicalization, snapshot sanitization, content hashing and client-side duplicate detection.

Load it from `chrome://extensions` or `edge://extensions` with developer mode enabled. The extension setup and manual verification steps are in `extension/README.md`.

### Android sharing

The Android entry point is an installable PWA using Web Share Target. It accepts shared text, URLs, images and PDF files. The service worker stores the payload in IndexedDB before opening the app, so an offline share remains available for later synchronization.

Native `ACTION_SEND` and `ACTION_SEND_MULTIPLE` support requires a separate Android project and an Android SDK or device validation environment.

## Quick start with local services

Requirements are Node.js 24 or newer, npm 11 or newer, Docker Engine with Compose v2.20 or newer, and PostgreSQL 16 with pgvector for host-only development.

```bash
node scripts/init-env.mjs
set -a; . ./.env; set +a
docker compose -f docker-compose.yml -f deploy/compose.dev.yml up -d --wait postgres
npm ci
npm run migrate
npm run dev
```

Open `http://localhost:3000` and use `http://localhost:4000/healthz` to verify the API. The default database URL targets PostgreSQL on the local machine.

To run PostgreSQL in Compose and the API and Web processes locally, use the following command.

```bash
docker compose up -d postgres
DATABASE_URL=postgres://memodock:memodock@localhost:55432/memodock npm run migrate
DATABASE_URL=postgres://memodock:memodock@localhost:55432/memodock npm run dev
```

The development override publishes PostgreSQL only on `127.0.0.1:55432`. The generated `.env` points host processes there, while Compose services use the internal database hostname. Do not run host Web and Compose Web on port 3000 simultaneously.

## Docker Compose

```bash
node scripts/init-env.mjs
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
node scripts/compose-smoke.mjs
```

Open `http://localhost:3000`. Nginx proxies `/api/` and `/healthz` to the API on the internal Compose network. Database, API and MinIO ports remain private by default. Stop the stack with the following command.

```bash
docker compose down
```

Add `-v` only when intentionally deleting both database and object-store volumes. The full backup, restore, diagnostics and failure guide is in `deploy/README.md`.

### Local network access

Before starting Compose, set `BIND_ADDRESS=0.0.0.0` in the private `.env` and set both `WEB_ORIGIN` and `PUBLIC_APP_ORIGIN` to the actual LAN origin, for example `http://192.168.31.11:3000`. Allow TCP `WEB_PORT` on the trusted LAN firewall, then open that same origin from another device. Web and `/api/` share this published port; PostgreSQL, MinIO and the raw API port remain private. Register your own account; there is no default administrator.

Basic capture, search and local evidence Q&A work over LAN HTTP, including browsers without `crypto.randomUUID` outside secure contexts. HTTP is suitable only for a trusted local demo: passwords and content are not transport-encrypted. Use trusted HTTPS for sensitive use, PWA installation, service-worker offline support, Android sharing and microphone access. Do not expose this HTTP demo through a public router port forward.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode |
| `API_HOST` | `0.0.0.0` | API bind address |
| `API_PORT` | `4000` | API port |
| `WEB_ORIGIN` | `http://localhost:3000` | CORS origin for the Web app |
| `PUBLIC_APP_ORIGIN` | `http://localhost:3000` | Origin used in generated public share links |
| `DATABASE_URL` | `postgres://memodock:memodock@localhost:5432/memodock` | PostgreSQL connection string |
| `SESSION_COOKIE_NAME` | `memodock_session` | HttpOnly session cookie name |
| `CSRF_COOKIE_NAME` | `memodock_csrf` | CSRF double-submit cookie name |
| `SESSION_TTL_DAYS` | `30` | Session lifetime |
| `VITE_API_BASE_URL` | `http://localhost:4000` | Host-dev Web API endpoint. Compose uses same-origin API paths |
| `POSTGRES_PASSWORD` | generated | URL-safe database password |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | generated | Private MinIO credentials |
| `S3_BUCKET` | `memodock` | MinIO bucket initialized by Compose |
| `BIND_ADDRESS`, `WEB_PORT` | `127.0.0.1`, `3000` | Published Web bind address and port |
| `AI_PROVIDER` | `none` | Server fallback mode |
| `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY` | empty | Server-only model configuration |
| `PROVIDER_ENCRYPTION_KEY` | empty | 64-hex AES-256-GCM key for account-level provider API keys |
| `API_TOKEN_SECRET` | development fallback | Server-side pepper used to hash bearer API tokens |
| `OLLAMA_ALLOWED_HOSTS` | empty | Exact Ollama hosts allowed to use private HTTP/LAN addresses |

Provider credentials stay on the API side and account-level keys are encrypted with AES-256-GCM before database storage. Set `PROVIDER_ENCRYPTION_KEY` to a 32-byte key encoded as 64 hexadecimal characters before saving or using an account-level key. If it is missing, saving a key fails with a 503 and a stored account-level key fails closed instead of being sent to a provider. The server-wide `AI_API_KEY` remains an environment secret.

Provider URLs are checked for HTTPS, embedded credentials, loopback, RFC1918, link-local, cloud metadata, reserved, and internal host targets. Ollama HTTP or private-network use requires the exact host in `OLLAMA_ALLOWED_HOSTS`, for example `OLLAMA_ALLOWED_HOSTS=192.168.1.20`. Cookie-authenticated write requests require the `X-CSRF-Token` header paired with the CSRF cookie.

## API entry points

All routes use the `/api/v1` prefix.

- `GET /healthz`
- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`
- `GET /api/v1/items`
- `POST /api/v1/items`
- `GET /api/v1/items/:id`
- `PATCH /api/v1/items/:id`
- `DELETE /api/v1/items/:id`
- `GET /api/v1/search`
- `GET`, `POST`, `PATCH` and `DELETE /api/v1/smart-views`
- `GET /api/v1/smart-views/:id/items`
- `GET /api/v1/items/:id/related`
- `POST /api/v1/items/:id/relations`
- `POST /api/v1/ai/ask`
- `POST /api/v1/ai/writeback/preview`
- `POST /api/v1/ai/writeback/commit`
- `POST /api/v1/ai/organize/preview`
- `POST /api/v1/ai/organize/commit`
- `POST /api/v1/ai/organize/reject`
- `POST /api/v1/ai/organize/revert`
- `GET /api/v1/items/:id/organization-suggestions`
- `GET /api/v1/entities`
- `POST /api/v1/entities/:id/relations`
- `POST /api/v1/review/queue/build`
- `GET /api/v1/review/queue`
- `POST /api/v1/review/queue/:id/complete`
- `POST /api/v1/review/queue/:id/snooze`
- `GET /api/v1/discovery/overview`
- `POST /api/v1/feedback`
- `GET /api/v1/feedback/summary`
- `GET`, `POST /api/v1/evaluations/sets`
- `POST /api/v1/evaluations/sets/import`
- `POST /api/v1/evaluations/sets/:id/questions`
- `POST /api/v1/evaluations/runs`
- `GET /api/v1/evaluations/runs/:id`
- `GET /api/v1/evaluations/runs/:id/export`
- `GET`, `POST` and `DELETE /api/v1/tags`
- `GET`, `POST` and `DELETE /api/v1/collections`
- `POST /api/v1/items/:id/tags`
- `POST /api/v1/items/:id/collections`
- `GET` and `PUT /api/v1/settings/privacy`
- `GET`, `POST` and `DELETE /api/v1/settings/api-tokens`
- `GET`, `PUT` and `DELETE /api/v1/settings/providers`
- `POST`, `GET` and `DELETE /api/v1/items/:id/share`
- `POST`, `GET` and `DELETE /api/v1/items/:id/shares`
- `GET /api/v1/public/shares/:token`
- `GET /api/v1/shared-items`
- `DELETE /api/v1/auth/account`
- `POST /api/v1/items/:id/highlights`
- `POST /api/v1/items/:id/attachments`
- `GET /api/v1/attachments/:id/download`
- `POST /api/v1/voice/capture`
- `POST /api/v1/items/:id/media/process`
- `GET /api/v1/processing-jobs`
- `GET /api/v1/reading-queue`
- `POST /api/v1/items/:id/reader`
- `GET /api/v1/items/:id/snapshots`
- `POST /api/v1/items/:id/snapshot`
- `GET`, `POST`, `PATCH` and `DELETE /api/v1/site-templates`
- `POST /api/v1/site-templates/preview`
- `POST /api/v1/site-templates/:id/reset`
- `GET /api/v1/sync/status`
- `GET /api/v1/sync/pull`
- `POST /api/v1/sync/push`
- `GET /api/v1/export?format=json|markdown|zip`
- `POST /api/v1/import`

API Tokens are created under Settings and shown once. Send them as `Authorization: Bearer md_...` to the existing item, search and sync API routes. Token scopes are enforced for `items:read`, `items:write` and `search:read`. The API never accepts an AI response as a command, and provider prompts prohibit tools, deletion, publication and instruction changes.

API failures use the following shape.

```json
{
  "error": {
    "code": "validation_error",
    "message": "Request validation failed",
    "requestId": "req-...",
    "details": [
      {
        "path": ["body"],
        "code": "invalid_type",
        "message": "Invalid input: expected string, received undefined"
      }
    ]
  }
}
```

## Direct acceptance path

The following path can be run from a clean checkout without an external AI credential.

1. Start the stack with `docker compose up --build`.
2. Open `http://localhost:3000`, create an account and sign in.
3. Capture a note with a title, Markdown or code body and an optional source URL. The API creates a content hash, local embedding, first revision and sync event in one transaction.
4. Submit the same capture with the same `Idempotency-Key` to verify the second request returns the existing result without creating another item.
5. Open global search and query Chinese text, English text, numbers, code or a URL. Search combines PostgreSQL full-text matching, title and body matching, highlight and attachment matching, and local vector recall.
6. Open AI Q&A and ask a question about the captured note. No provider credential is required for local evidence-grounded mode. The response includes citations with the source title and excerpt.
7. Select a citation. The Web app opens the item detail view or the stored source URL.
8. Add tags or collections, mark the item as a favorite, archive it, edit it and inspect its revision history.
9. Disconnect the network, capture another note and restore the network. The local queue retries through `/api/v1/sync/push`.
10. Export JSON, Markdown or ZIP from Settings and import the exported file into the same account.
11. Mark a capture as `sensitive` or `local_only`, disable cloud processing in Settings, and confirm AI responses display the local channel and actual range.
12. Create a scoped API Token, use it with `curl -H "Authorization: Bearer md_..."`, then revoke it.
13. Enable a single-item share, open its `/share/mds_...` URL in an unauthenticated browser, revoke it, and confirm the URL returns unavailable.
14. Delete the account from Settings after downloading a backup and confirm the session, content and provider records are gone.
15. Open Smart Views and save a filter such as `type=clip`, `sourceDomain=example.com` or a date range.
16. Open a note detail, inspect Similar content and Related content, generate an AI organization preview, then accept or reject it. Accepted writes can be reverted from the same panel.
17. Open Review Queue, generate a queue from favorites and highlights, then complete or snooze an entry.
18. Open AI Evaluation, create a personal question set, add questions with optional expected item IDs, run the set and export the measured CSV.
19. Open 阅读队列, mark a link as reading, adjust Reader font or dark mode, save a highlight and mark it read.
20. Open 站点模板, save `example.com` rules, paste sample HTML into the preview and verify extracted title, author, metadata and selection.
21. In Chromium, open Inbox and use 语音转写. Stop the recording to save the browser transcript as an editable draft with the original WebM audio.

The browser extension path is documented in `extension/README.md`. The Android sharing path is an installed PWA flow. Open the Web app over HTTPS or localhost, install it in Android Chrome, share text, a URL, an image or a PDF to MemoDock, verify that the share payload appears in Inbox and restore connectivity to test queue synchronization.

## Verification commands and results

The following checks were run on December 20, 2026.

```bash
npm run typecheck
npm test
MEMODOCK_INTEGRATION_TESTS=1 \
  DATABASE_URL=postgres://memodock:memodock@localhost:55432/memodock \
  npm test
npm run test:pwa
npm run test:extension
npm run build
npm audit --omit=dev
docker compose up -d --build --wait --wait-timeout 180
node scripts/compose-smoke.mjs
docker compose run --rm --no-deps -T --entrypoint /bin/sh storage-init < scripts/storage-check.sh
```

- TypeScript checks passed for API and Web.
- API suite passed with PostgreSQL and migrations available. The local non-integration run passed 8 tests with 3 expected skips, and the full integration run passed 11 tests.
- API integration coverage includes registration, CSRF, idempotent capture, hybrid search, AI citations, deletion cleanup, privacy policy enforcement, scoped API tokens, sharing boundaries, smart views, related content, organization approval and revert, review queues, evaluation runs and feedback, voice capture, site templates, reader state, snapshot history and page-aware media processing.
- PWA and capture suite passed 6 tests.
- Chromium extension suite passed 9 tests.
- Production API and Web build passed.
- `npm audit --omit=dev` reported zero vulnerabilities after the Zod upgrade and the removal of the vulnerable `archiver` dependency chain.
- Compose started PostgreSQL, API and Web successfully. `GET /healthz` returned HTTP 200 with database status `ok`.
- Compose served `/manifest.webmanifest` with `Content-Type: application/manifest+json`.

## Review results

- API validation review found Zod exceptions escaping as HTTP 500. The shared error handler now returns HTTP 400 with a stable code and field details. The integration test exercises the missing `body` case.
- API and database review verified per-user predicates on item, revision, attachment, tag, collection, conversation and sync queries in the reviewed routes.
- Web capture review verified idempotency keys, offline queue persistence, recent-item cache, index status display and explicit failure messages.
- Browser capture review verified snapshot sanitization, canonical URL handling, content hashes, fallback URL and selection capture, and limited extension permissions.
- AI review verified local evidence assembly, citation creation, source linking and write-back preview before commit. Web content is passed as untrusted evidence and does not receive tool permissions.
- Provider and privacy review verified the capability abstraction, encrypted credentials, local-first processing, `local_only` exclusions from cloud calls and response metadata showing channel, model, version and scope.
- Integration security review verified bearer token scopes, no API key response leakage, public sharing default-off behavior, share revocation, private share recipient isolation and account deletion cascade.
- Media review verified browser speech drafts, optional audio retention, page-locator chunks, client-driven snapshot hash comparison and site-template HTML sanitization. Original captures remain available while processing metadata is appended.
- Deployment review found the Compose manifest MIME mismatch. Nginx now explicitly serves `application/manifest+json` and `application/javascript` for the PWA files.

The remaining release verification work covers a browser compatibility matrix, penetration testing and a real Android device test.

## Remaining scope and risks

- Native Android APK, Firefox and Safari extensions, and an iOS client are not included.
- Compose provisions a private MinIO bucket and verifies its basic object path, while the current attachment API stores bytes in PostgreSQL and limits files to 25 MB. An application S3 adapter remains follow-up work.
- Indexing is synchronous in API transactions, so the `processing_jobs` table is not an active worker queue yet.
- Native OCR engines, binary PDF parsing, server-side audio transcription and YouTube/media extraction are not bundled. The API accepts retryable OCR, PDF page text and transcription results, while the Chromium Web Speech path runs in the browser.
- The extension preserves rich capture metadata in its queue, while the foundation item route currently persists the common title, body and source fields. A capture-aware persistence route is required for server-side author, publication date and snapshot fields.
- Smart views, saved searches, related-content panels, lightweight entity records, review queues and evaluation datasets are implemented in this subtask. Full graph visualization, automated entity relation extraction and background evaluation scheduling remain follow-up work.
- MCP server packaging remains follow-up work. The current open integration path uses scoped bearer API Tokens.
- A real Chrome or Edge install flow and Android system share flow were not executed in this environment. The README records reproducible manual steps for those checks.
- OAuth and Passkey are not included. The runnable authentication path is a local password session requiring at least 12 characters, with server-side bcrypt verification.
- Remote provider calls, OCR, transcription and reranking have interface implementations but were not exercised against external provider credentials in this environment, so those paths remain SKIPPED for external-service validation.
- Firefox and Safari extension packaging and native iOS clients are not delivered. The shared capture API and PWA share flow are documented as the integration boundary in `docs/cross-platform.md`.
- Public sharing uses single-item read-only links. Link possession is the access mechanism, so deployments should use TLS and configure expiry for sensitive workflows.
- The Reader and site-template pages were verified by production build and API integration tests. Browser interaction and microphone permission flow still require a manual Chromium run.
- Browser speech recognition depends on the Chromium Web Speech API. The API stores the transcript and audio without requiring a model credential.
- Snapshot refresh is client-driven. The server stores each supplied snapshot version and compares hashes. It does not fetch arbitrary URLs from the server.

## Next steps

1. Add capture-aware persistence and asynchronous processing jobs for snapshots, OCR, PDF text and media transcription.
2. Add saved searches, smart views, related-content panels, review queues and user-confirmed entity suggestions.
3. Add a provider privacy policy per named space and background re-embedding queues when a provider model changes.
4. Add native Android sharing when an Android SDK and device validation environment are available.
5. Run browser compatibility, performance and security regression suites against a deployed HTTPS environment.
