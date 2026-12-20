# MemoDock

MemoDock is a capture-first personal knowledge base with a runnable Web/PWA, Fastify API, PostgreSQL and pgvector stack. The current release covers the core capture, organization, search, citation and synchronization loop.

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
deploy/nginx.conf     Web container routing and MIME configuration
Dockerfile            Multi-stage API and Web images
docker-compose.yml    PostgreSQL, API and Web services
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

### Chromium extension

The `extension/` directory provides a standalone Chromium Manifest V3 clipper. It supports URL and title capture, full-page text capture, selection capture with context, visible-tab screenshots, Popup, context menus, keyboard shortcuts and an IndexedDB retry queue. The extension performs URL canonicalization, snapshot sanitization, content hashing and client-side duplicate detection.

Load it from `chrome://extensions` or `edge://extensions` with developer mode enabled. The extension setup and manual verification steps are in `extension/README.md`.

### Android sharing

The Android entry point is an installable PWA using Web Share Target. It accepts shared text, URLs, images and PDF files. The service worker stores the payload in IndexedDB before opening the app, so an offline share remains available for later synchronization.

Native `ACTION_SEND` and `ACTION_SEND_MULTIPLE` support requires a separate Android project and an Android SDK or device validation environment.

## Quick start with local services

Requirements are Node.js 24 or newer, npm 11 or newer and PostgreSQL 16 with pgvector.

```bash
cp .env.example .env
npm install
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

## Docker Compose

```bash
docker compose up --build
```

The stack exposes the Web app at `http://localhost:3000`, the API at `http://localhost:4000` and PostgreSQL at `localhost:55432`. Stop the stack with the following command.

```bash
docker compose down
```

Add `-v` only when the local PostgreSQL volume should be deleted.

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
| `SESSION_TTL_DAYS` | `30` | Session lifetime |
| `PROVIDER_ENCRYPTION_KEY` | development fallback | AES-GCM master key for provider credentials |
| `API_TOKEN_SECRET` | development fallback | Server-side pepper used to hash bearer API tokens |
| `VITE_API_BASE_URL` | `http://localhost:4000` | API origin baked into the Web build |

Provider credentials stay on the API side and are stored as AES-GCM ciphertext using `PROVIDER_ENCRYPTION_KEY`. Production deployments should supply this key from a secret manager and plan key rotation.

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
- `POST /api/v1/ai/ask`
- `POST /api/v1/ai/writeback/preview`
- `POST /api/v1/ai/writeback/commit`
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
docker compose up --build -d
curl -i http://localhost:4000/healthz
curl -i http://localhost:3000/manifest.webmanifest
```

- TypeScript checks passed for API and Web.
- API unit suite passed 5 tests with 1 database test skipped when integration mode was disabled.
- API integration suite passed 7 tests with PostgreSQL and migrations available. It covered registration, the 400 validation contract, idempotent capture, hybrid search, AI citations, deletion cleanup, privacy policy enforcement, scoped API tokens and sharing boundaries.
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
- Deployment review found the Compose manifest MIME mismatch. Nginx now explicitly serves `application/manifest+json` and `application/javascript` for the PWA files.

The remaining release verification work covers a browser compatibility matrix, penetration testing and a real Android device test.

## Remaining scope and risks

- Native Android APK, Firefox and Safari extensions, and an iOS client are not included.
- Attachment bytes are stored in PostgreSQL and limited to 25 MB. S3 or MinIO object storage is a follow-up deployment option.
- Background OCR, PDF extraction, transcription, YouTube or media extraction, site templates and snapshot refresh jobs are not enabled in this baseline.
- The extension preserves rich capture metadata in its queue, while the foundation item route currently persists the common title, body and source fields. A capture-aware persistence route is required for server-side author, publication date and snapshot fields.
- Advanced smart views, saved searches, knowledge graph entities, review queues, evaluation datasets and MCP server packaging remain follow-up work. The current open integration path uses scoped bearer API Tokens.
- A real Chrome or Edge install flow and Android system share flow were not executed in this environment. The README records reproducible manual steps for those checks.
- OAuth and Passkey are not included. The runnable authentication path is a local password session requiring at least 12 characters, with server-side bcrypt verification.
- Remote provider calls, OCR, transcription and reranking have interface implementations but were not exercised against external provider credentials in this environment, so those paths remain SKIPPED for external-service validation.
- Firefox and Safari extension packaging and native iOS clients are not delivered. The shared capture API and PWA share flow are documented as the integration boundary in `docs/cross-platform.md`.
- Public sharing uses single-item read-only links. Link possession is the access mechanism, so deployments should use TLS and configure expiry for sensitive workflows.

## Next steps

1. Add capture-aware persistence and asynchronous processing jobs for snapshots, OCR, PDF text and media transcription.
2. Add saved searches, smart views, related-content panels, review queues and user-confirmed entity suggestions.
3. Add a provider privacy policy per named space and background re-embedding queues when a provider model changes.
4. Add native Android sharing when an Android SDK and device validation environment are available.
5. Run browser compatibility, performance and security regression suites against a deployed HTTPS environment.
