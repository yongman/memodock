# MemoDock deployment runbook

## Reproducible local deployment

Requires Node.js 24+ only for the credential generator and smoke script, Docker Engine, Compose v2.20+, approximately 2 GB free RAM and registry/npm network access. Run from the repository root:

```bash
node scripts/init-env.mjs
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
node scripts/compose-smoke.mjs
docker compose run --rm --no-deps -T --entrypoint /bin/sh storage-init < scripts/storage-check.sh
```

The generator creates `.env` mode 0600 with random, URL-safe credentials and refuses to overwrite an existing file. It does not print secrets. `.env*` and backups are excluded from the Docker context and Git (except the public template). For manual setup, copy `.env.example` to a private `.env`, generate independent values for `POSTGRES_PASSWORD`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `API_TOKEN_SECRET` and `PROVIDER_ENCRYPTION_KEY`, and use the matching password in `DATABASE_URL`. Follow the format requirements in the template. Do not commit credentials, environment dumps or rendered `docker compose config` output.

Open `http://localhost:3000`. Nginx proxies `/api/` and `/healthz` on the internal Compose bridge. The database, API and MinIO remain private. If you change `WEB_PORT` to 3100, set `WEB_ORIGIN`, `PUBLIC_APP_ORIGIN` and the smoke script's `SMOKE_BASE_URL` to `http://localhost:3100`. For an isolated instance, set a unique `COMPOSE_PROJECT_NAME` in `.env` or the shell before starting Compose. The volume names interpolate this variable directly, so `-p` alone can reuse an existing database and bucket.

Startup ordering: healthy PostgreSQL → one-shot SQL migrations; healthy MinIO → one-shot private bucket initialization; both successful → API readiness → Web readiness. One-shot containers exiting 0 is expected. Current indexing is synchronous in API transactions, so there is **no asynchronous job consumer to run**. The `processing_jobs` table is not a working queue/worker implementation. Future asynchronous extraction/OCR must add a real consumer before being advertised.

Volumes `postgres-data` and `minio-data` persist across `docker compose down`. `down -v` deletes them. Migrations run once per filename and are serialized by a PostgreSQL advisory lock. Rerun with `docker compose run --rm migrate`; upgrade with `docker compose up -d --build --wait --wait-timeout 180`. Schema downgrade is not automated: restore a matching backup and code version rather than running old code against unknown new schema.

## Configuration reference

`.env.example` is the complete template. Compose automatically reads `.env` for interpolation, but host Node/npm processes do **not**: use `set -a; . ./.env; set +a` in Bash for host development.

- `POSTGRES_PASSWORD`: database role password; use URL-safe hex because Compose embeds it in a URL. PostgreSQL DB/user are fixed to `memodock`. Reusing an existing volume requires its existing password. Editing `.env` does not rotate the DB role.
- `DATABASE_URL`, `API_HOST`, `API_PORT`: host development settings. Compose intentionally replaces them with its internal PostgreSQL URL, `0.0.0.0`, and 4000. Use a Compose override for managed PostgreSQL; do not accidentally point the dev host URL into production.
- `SESSION_COOKIE_NAME`, `CSRF_COOKIE_NAME`, `SESSION_TTL_DAYS`: session and CSRF cookie names plus cookie lifetime (positive integer, default 30). Sessions are server-side with HttpOnly, SameSite=Lax cookies, and state-changing requests also require the matching `X-CSRF-Token` header. `NODE_ENV=production` makes cookies Secure and requires browser HTTPS. No default administrator exists, register a local account.
- `WEB_ORIGIN`: exact browser origin for CORS, without a trailing slash. `BIND_ADDRESS` defaults to loopback, `WEB_PORT` to 3000. Production should keep loopback binding behind a TLS proxy.
- `VITE_API_BASE_URL`: only for host Vite development. Compose hardcodes an empty build-time value and uses same-origin API paths; it needs no per-domain image rebuild. Never put model keys in Vite variables.
- `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`: MinIO root credentials, used only by MinIO and its initialization/check container. `S3_BUCKET` defaults to `memodock`, with anonymous access explicitly disabled. `MINIO_IMAGE`/`MC_IMAGE` may override the pinned image digests with reviewed mirrored images. The tested digests are March 2025 amd64 images: other architectures and newer security fixes require separate verification. The release tags initially attempted returned registry denied; exact digest pulls succeed.
- `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE` are **reserved, commented coordinates**, not active API configuration. Current application attachment bytes are stored in PostgreSQL `bytea` (25 MB/file). Provisioning MinIO does not imply that attachments or snapshots are uploaded to it. Keep the DB backup; copying only MinIO loses application data.

### Model modes

Accounts without saved settings use the server provider, model, endpoint and key. A personal setting overrides the provider, model and key, including an explicit choice of `none`. Use the account privacy policy to control external processing.

An empty personal URL keeps the server's `AI_BASE_URL` for the same provider type. This includes existing accounts and model-only edits when Settings hides a gateway path. The URL stays empty in the account record and follows the server configuration. To pin a specific endpoint, enter its full base URL. If `AI_BASE_URL` is set for a different provider type, enter an explicit URL before saving or calling the provider. Custom providers always require a URL. With `AI_BASE_URL` empty, OpenAI-compatible and Anthropic use their built-in public roots and Ollama uses `http://localhost:11434` subject to its allowlist.

| Mode | `AI_PROVIDER` | `AI_BASE_URL` | `AI_MODEL` | `AI_API_KEY` |
| --- | --- | --- | --- | --- |
| No external AI (default) | `none` | empty | empty | empty |
| OpenAI-compatible | `openai-compatible` | `https://api.openai.com` or compatible root | server-supported model | provider key if required |
| Anthropic | `anthropic` | `https://api.anthropic.com` | available Claude model | required |
| Ollama | `ollama` | `http://<reachable-host>:11434` | installed local model | usually empty |

Enter the service root as the base URL. OpenAI-compatible, custom and Ollama use `/v1/chat/completions` and `/v1/embeddings`. Anthropic uses `/v1/messages`. A trailing `/v1` or `/v1/` is accepted once, including after a proxy prefix such as `/models`. Use the final endpoint directly. The API rejects redirects, embedded credentials, query strings and fragments. `localhost` inside the API container refers to that container. Environment providers other than `none` require a model at startup. Anthropic also requires its key.

#### Trusted LAN model services

`OPENAI_COMPATIBLE_LAN_ENDPOINTS` defaults to empty. It allows **all accounts** using OpenAI-compatible or custom providers, and the `openai-compatible` server default, to reach the listed private IPv4 addresses and ports over HTTP or HTTPS. Supply comma-separated `IP:port` pairs in the existing `.env`. Only literal RFC 1918 addresses qualify. Use port `80` for implicit HTTP or `443` for implicit HTTPS. Hostnames, wildcards, CIDRs and public IPs never grant this exception. Use a dedicated model port on a trusted network because HTTP carries prompts, documents and keys in cleartext.

`OLLAMA_ALLOWED_HOSTS` controls Ollama separately. An unset or empty value permits only public HTTPS destinations. For HTTP or private services, enter comma-separated exact hostnames or IPs without ports. For example, use `OLLAMA_ALLOWED_HOSTS=192.168.31.2` for a single NAS.

To allow **every account on this instance** to use Ollama with **any HTTP or HTTPS host** reachable by the API, set `OLLAMA_ALLOWED_HOSTS=*` in the project's `.env`. This includes internal services and applies to the Ollama server default too. Only the entire value `*` enables this mode. A list containing `*` or a pattern such as `*.example.org` grants no wildcard access. HTTP sends content and keys in cleartext.

This example allows any Ollama host while limiting OpenAI-compatible and custom LAN access to one NAS endpoint.

```dotenv
OPENAI_COMPATIBLE_LAN_ENDPOINTS=192.168.31.2:11434
OLLAMA_ALLOWED_HOSTS=*
AI_REQUEST_TIMEOUT_SECONDS=600
```

Compose passes both variables through the API environment. From the existing Compose project directory, run `docker compose up -d --build api web` with the same project name and environment file used for deployment. For an environment-only update on the new version, recreate the API with `docker compose up -d --no-deps --force-recreate api`. Check the effective value with `docker compose exec -T api printenv OLLAMA_ALLOWED_HOSTS`.

In **Settings → Appearance & AI**, select OpenAI-compatible, Custom OpenAI-compatible provider or Ollama. For this example enter `http://192.168.31.2:11434`, model `qwen4:latest` if installed, and `ollama` if a placeholder key is needed. Save and reload. The chat endpoint is `http://192.168.31.2:11434/v1/chat/completions`. Verify the `provider` field in an answer using content permitted by your privacy settings. LAN services follow the same content-sharing policy as other external providers.

To check available models directly on this service, use `GET http://192.168.31.2:11434/v1/models`. Enter the model name in Settings and omit `/v1` from the base URL. Anthropic and public compatible endpoints require HTTPS. The API rechecks saved destinations on every call, including after an administrator restricts access.

`AI_REQUEST_TIMEOUT_SECONDS` sets a server-wide deadline for each chat or embedding request, including reading the response body. It also applies to account-level providers. The default is 30 seconds. The API rejects empty values and values outside the whole-number range 1–600 at startup.

For slow Ollama cold starts, set `AI_REQUEST_TIMEOUT_SECONDS=600` in `.env`. When upgrading, rebuild both API and Web images. The bundled Nginx proxy allows 630 seconds between upstream reads to cover one maximum-length model call plus retrieval and storage. Allow at least that much time in any outer reverse proxy. Check `provider` on the `/api/v1/ai/ask` response because a timeout can return HTTP 200 with `local-fallback`.

Settings shows the server provider and model when an account has no saved provider. Only simple service origins are displayed for server defaults. Enter a personal key when required. Leaving the key blank retains an existing account key only for the same provider and unchanged base URL. Changing the URL clears the old key. A blank model name keeps chat in local evidence mode. Keys are never returned to Web and are stored as AES-256-GCM ciphertext. Set `PROVIDER_ENCRYPTION_KEY` before using per-user keys. Existing pre-hardening plaintext rows are re-encrypted on first use when the key is configured. Without the key, provider use fails closed and the key is not sent.

### Extension and Android clients

Set the [Chromium extension](../extension/README.md) server URL to the **Web origin** reachable from the browser. Use HTTPS for remote PWA installation. Android users can capture directly in the inbox. The deployed React service worker handles GET requests only. See [platform support](../docs/cross-platform.md) for the distinction between the Compose build and the standalone share receiver.

## HTTPS / production boundary

Use a TLS reverse proxy on the same host, forwarding the public domain to `127.0.0.1:3000`. Set `NODE_ENV=production` and point both `WEB_ORIGIN` and `PUBLIC_APP_ORIGIN` at the HTTPS origin, such as `https://knowledge.example.com`. Recreate the API and verify that browser login sets a Secure cookie. For a proxy in another container, use a shared network or explicit host-gateway route. Keep public MinIO, PostgreSQL and API ports closed.

This is not yet a public multi-tenant production-hardening claim: account registration is open, authentication lacks rate limiting, cloud/provider policy and secret-at-rest controls need the independent security review. Loopback default is intentional. Avoid public exposure before that review.

## Backup / isolated restore

Backups contain personal content, sessions and potentially provider credentials. Restrict permissions, encrypt off-host copies, retain by policy, and test restore. JSON/ZIP application exports are not a substitute for a complete DB backup.

For a consistent DB + object-store backup, stop writers (no separate worker exists today), then:

```bash
umask 077
mkdir -p backups
docker compose stop web api
docker compose exec -T postgres pg_dump -U memodock -d memodock -Fc > backups/memodock.dump
docker compose run --rm --no-deps -T -v "$PWD/backups:/backup" --entrypoint /bin/sh storage-init -ec '
  mc alias set local http://minio:9000 "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY" >/dev/null
  mc mirror "local/$S3_BUCKET" /backup/objects
'
# Store .env securely alongside the backup through your secret-management mechanism.
docker compose up -d --wait --wait-timeout 180
```

Keep a manifest with code revision, image digests and backup time; check command exit codes before declaring success. A failed backup must not silently replace the last good copy. For real scheduled backups use timestamped directories and monitoring, not repeated overwriting of the example filename.

**Non-destructive DB restore drill** into another database (do not target live `memodock`):

```bash
docker compose exec -T postgres createdb -U memodock restore_check
docker compose exec -T postgres pg_restore -U memodock --no-owner --exit-on-error -d restore_check < backups/memodock.dump
docker compose exec -T postgres psql -U memodock -d restore_check -c 'SELECT count(*) FROM schema_migrations; SELECT count(*) FROM knowledge_items;'
docker compose exec -T postgres dropdb -U memodock restore_check
```

For disaster recovery, create a **new** Compose project and volumes, start postgres/minio, restore into its empty DB with `pg_restore --no-owner --exit-on-error`, restore objects using `mc mirror /backup/objects "local/$S3_BUCKET"`, then start the matching application revision and run migrations/health/smoke. Never run `--clean`/`--overwrite` against the live instance without an intentional recovery plan. Copying a live PostgreSQL data directory is not a logical backup. User deletion does not erase retained backups; document retention and expiry separately.

## Diagnostics and tests

```bash
docker compose ps -a
docker compose logs --tail 100 migrate storage-init api web
docker compose exec postgres pg_isready -U memodock -d memodock
node scripts/compose-smoke.mjs
docker compose run --rm --no-deps -T --entrypoint /bin/sh storage-init < scripts/storage-check.sh
npm ci
npm run typecheck
npm test
npm run build
# Source/test mounts are needed: release images intentionally do not contain test sources.
docker compose run --rm --no-deps \
  -v "$PWD/apps/api/test:/app/apps/api/test:ro" \
  -v "$PWD/apps/api/src:/app/apps/api/src:ro" \
  -v "$PWD/extension/src:/app/extension/src:ro" \
  -e MEMODOCK_INTEGRATION_TESTS=1 api npm test
```

- Missing required secrets: `compose config` exits before creating containers; run the generator, do not paste live secrets into issue comments.
- Password authentication failed / migrate exited 1: existing DB volume password differs from `.env`. Restore the matching secret or deliberately rotate the DB role; do **not** delete user data to fix login.
- Bucket init failed: check MinIO credentials/bucket name and image accessibility. Changing roots does not migrate S3 application policies.
- Build/pull denied: check registry/network availability; override MinIO/MC with a reviewed mirror at the same digest when needed. Do not silently fall back to `latest`.
- Web unhealthy / 502: inspect API/migration logs first. Health checks verify DB connectivity, not all schema/storage/provider functions. Compose dependency ordering only runs at startup; it does not auto-restart all dependents when a DB becomes unhealthy.
- Cookie absent on HTTP: `NODE_ENV=production` requires HTTPS. Avoid switching production to insecure cookies as a workaround.

## Verified delivery evidence (2026-12-20)

Docker 26.1.3 / Compose 2.27.0, Linux amd64, Node 24.12.0. Validation used isolated project `dat1274check` and fresh DB/MinIO volumes, not existing user volumes.

- PASS: `npm ci`, typecheck, build; eight unit tests (integration skipped by default).
- PASS: Compose build, required-secret validation, clean-volume migrations 001/002, repeat migration, four long-running services healthy and both one-shot services exit 0.
- PASS: HTTP smoke through nginx: registration/cookie, capture, duplicate idempotency, hybrid search, citation, deletion excluded from search.
- PASS: final suite against real PostgreSQL: nine tests (eight unit + integration), zero skipped.
- PASS: private MinIO bucket write/read/delete; object mirror backup and isolated bucket restore; exact pinned digest registry pulls.
- PASS: PostgreSQL custom-format dump restored into isolated `restore_check` (two migration records, content rows preserved); application restart with existing volumes and repeat smoke.
- SKIPPED: real external AI credentials, live TLS/domain, cross-architecture MinIO, browser extension / Android integration, performance at 10k items, asynchronous jobs and actual application S3 adapter.
- Known inherited dependency risk: `npm audit --omit=dev` reports four findings (one high Zod, three moderate archiver/readdir-glob/minimatch). Fixes propose major-version changes and are deferred to the independent review/fix stage, not force-upgraded without regression checks.
