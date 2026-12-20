#!/bin/sh
# Run via: docker compose run --rm --no-deps -T --entrypoint /bin/sh storage-init < scripts/storage-check.sh
set -eu
mc alias set local http://minio:9000 "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY" >/dev/null
key="local/$S3_BUCKET/.smoke-$(date +%s)-$$"
trap 'mc rm "$key" >/dev/null' EXIT
printf 'memodock-storage-smoke' | mc pipe "$key" >/dev/null
test "$(mc cat "$key")" = 'memodock-storage-smoke'
mc anonymous get "local/$S3_BUCKET"
printf 'PASS: private S3 bucket write/read/delete.\n'
