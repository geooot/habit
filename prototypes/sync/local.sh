#!/usr/bin/env bash
# One disposable source and one disposable bucket database per run.
set -euo pipefail
command -v initdb >/dev/null
tmp=$(mktemp -d)
service=
export PGDATA="$tmp/data" PGHOST="$tmp" PGPORT=55439 PGUSER=habit
export PGPASSWORD=$(node -p "crypto.randomUUID()")
export SIGNING_KEY=$(node -p "crypto.randomBytes(32).toString('base64url')")
export SOURCE="postgres://habit:$PGPASSWORD@127.0.0.1:$PGPORT/habit"
cleanup() {
  if [[ -n ${service:-} ]]; then
    kill "$service" 2>/dev/null || true
    wait "$service" || true
  fi
  pg_ctl -m immediate stop >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT
initdb --no-locale -E UTF8 -U habit -A scram-sha-256 --pwfile=<(echo "$PGPASSWORD") >/dev/null
pg_ctl -l "$tmp/postgres.log" -o "-k $tmp -h 127.0.0.1 -p $PGPORT -c wal_level=logical" start || { cat "$tmp/postgres.log"; exit 1; }
createdb habit
createdb buckets
psql -Xq -v ON_ERROR_STOP=1 habit -f schema.sql
if [[ ${1:-} == --restore ]]; then
  pg_restore --exit-on-error --data-only -d habit "$2"
  shift 2
fi
node service.mjs >"$tmp/service.log" 2>&1 &
service=$!
for i in {1..100}; do
  if grep -q 'Activated new replication stream' "$tmp/service.log"; then
    "$@" || { tail -50 "$tmp/service.log"; exit 1; }
    exit 0
  fi
  kill -0 "$service" || break
  sleep .2
done
cat "$tmp/service.log"
exit 1
