#!/usr/bin/env bash
# Tests the private test copy on this machine, with production settings: `bash infra/staging/test.sh [--keep]`. CI runs it.
# It drives ./tably the way the owner will on the server, in a Compose project of its own (`tably-staging-test`) with its
# own settings, volumes and made-up domain, and takes them down at the end (`--keep` leaves them, to look at in a browser:
# http://pos-staging.localhost:18080 needs a `Cf-Access-Jwt-Assertion` header).
set -euo pipefail
# Git Bash on Windows would rewrite the paths meant for the containers.
export MSYS_NO_PATHCONV=1
cd "$(dirname "${BASH_SOURCE[0]}")"

keep=${1:-}
export COMPOSE_PROJECT_NAME=tably-staging-test
export TABLY_COMPOSE_EXTRA=compose.test.yml
export TABLY_IMAGES=tably-staging
export TABLY_DOMAIN=localhost.test TABLY_YES=1
files=$(mktemp -d)
if command -v cygpath >/dev/null; then files=$(cygpath -m "$files"); fi
export TABLY_ENV_FILE=$files/settings.env
export TABLY_BACKUP_KEY_OUT=$files/backup.key TABLY_BACKUP_KEY_FILE=$files/backup.key

step() { printf '\n######## %s\n' "$*"; }
fail() { printf 'test: FAILED: %s\n' "$*" >&2; exit 1; }
dc() { docker compose --env-file "$TABLY_ENV_FILE" -f compose.yml -f compose.test.yml "$@"; }
db() { dc exec -T postgres psql -qAtX -v ON_ERROR_STOP=1 -U tably_owner -d "${2:-tably}" -c "$1"; }
finish() {
  local code=$?
  if [ "$code" != 0 ] && [ -f "$TABLY_ENV_FILE" ]; then dc logs --tail 40 || true; fi
  if [ "$keep" = --keep ]; then
    echo "test: left running; settings in $files"
  elif [ -f "$TABLY_ENV_FILE" ]; then
    dc --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
    rm -f "$files/settings.env" "$files/settings.env.release" "$files/backup.key" "$files/tably-relay-ca.pem" "$files/other.key" "$files/log.txt"
    rmdir "$files"
  fi
  exit "$code"
}
trap finish EXIT

step 'Settings: made new, readable by their owner only, nothing from git in them'
./tably settings
printf '%s\n' test-backups | ./tably set R2_BUCKET
printf '%s\n' http://fake-r2:9000 | ./tably set R2_ENDPOINT
printf '%s\n' test-key-id | ./tably set R2_ACCESS_KEY_ID
printf '%s\n' test-key-secret | ./tably set R2_SECRET_ACCESS_KEY
printf '%s\n' venue-staging.localhost.test | ./tably set RELAY_DOMAIN
if grep -qE 'change-me|dev-only|tably-dev|dev-terminal|=1234$|=4321$|AGE-SECRET' "$TABLY_ENV_FILE"; then
  fail 'a value from git, or the backup key, is in the settings'
fi
if ./tably settings 2>/dev/null; then fail 'settings were made twice'; fi

step 'First start: images, database, demo data, a backup and the check'
./tably setup --build | tee "$files/log.txt"
password=$(sed -n 's/^SEED_OWNER_PASSWORD=//p' "$TABLY_ENV_FILE")
if grep -q "$password" "$files/log.txt"; then fail 'the seed printed a password'; fi
./tably relay-ca
./tably start
./tably check

step 'The logins written in git do not work'
known=$(dc exec -T api node -e "
  const post = (path, body, headers = {}) => fetch('http://127.0.0.1:4000/api/v1' + path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }).then((r) => r.status);
  (async () => {
    console.log(await post('/auth/login', { email: 'owner@harbour.test', password: 'tably-dev-password' }),
      await post('/auth/pin-login', { membershipId: '019b2a00-0000-7000-8000-000000000032', pin: '1234' }, { 'x-device-token': 'dev-terminal-token' }));
  })();")
[ "$known" = '401 401' ] || fail "a login from git answered $known"

step 'Only the web server is on the web network with a port; the database is not reachable from there'
[ -z "$(dc config --format json | tr -d ' \n' | grep -o '"published":"[0-9]*"' | grep -v 18080 || true)" ] || fail 'a port is open'
address=$(dc exec -T backup getent hosts postgres | cut -d' ' -f1)
# The same question from a container that may, so a "no" below means something.
dc exec -T backup nc -z -w 3 "$address" 5432 || fail 'the backup container does not reach the database'
if dc exec -T web nc -z -w 3 "$address" 5432; then fail 'the web server reaches the database'; fi

step 'Backup: made, restored and compared, encrypted, copied away'
./tably backup | tee "$files/log.txt"
grep -q 'pictures: 1 logo, 4 menu' "$files/log.txt" || fail 'the pictures are not in the backup'
grep -q 'copied to R2 and read back' "$files/log.txt" || fail 'no copy went to R2'
name=$(sed -n 's/^backup: saved \(tably-[0-9TZ]*\.tar\.age\).*/\1/p' "$files/log.txt")
dc exec -T backup sh -c "head -c 21 /backups/$name" | grep -q '^age-encryption.org/v1' || fail 'the backup is not encrypted'
if dc exec -T backup sh -c "grep -aqE 'PGDMP|harbour' /backups/$name"; then fail 'the backup can be read without the key'; fi

step 'A backup with damaged pictures or a missing row is noticed'
dc exec -T backup sh -euc "
  psql -qAtX -d postgres -c 'create database tably_bad owner tably_owner template template0'
  pg_dump -Fc -d tably | pg_restore --exit-on-error -d tably_bad
  psql -qAtX -d tably -f /opt/backup/fingerprint.sql > /work/good
  /opt/backup/check-copy.sh tably_bad /work/good /opt/backup/fingerprint.sql
  psql -qAtX -d tably_bad -c \"set session_replication_role = replica; update photos set thumb = 'x' where kind = 'menu'\"
  if /opt/backup/check-copy.sh tably_bad /work/good /opt/backup/fingerprint.sql 2>/dev/null; then echo 'the damage was not noticed' >&2; exit 1; fi
  psql -qAtX -d postgres -c 'drop database tably_bad with (force)'
  rm /work/good"

step 'Restore: pictures, logo and sales come back after they are gone'
pictures() { db "select md5(string_agg(id::text || encode(sha256(\"full\"), 'hex') || coalesce(encode(sha256(thumb), 'hex'), ''), '' order by id)) from photos"; }
before=$(pictures)
orders=$(db 'select count(*) from orders')
db 'update menu_items set photo_id = null; update businesses set receipt_logo_id = null; delete from photos'
[ "$(db 'select count(*) from photos')" = 0 ] || fail 'the pictures were not deleted'
# The copy on the server is lost too: only the one in R2 is left.
dc exec -T backup sh -c 'find /backups -name "tably-*.tar.age" -delete'
./tably restore-test "$name"
./tably restore "$name"
[ "$(pictures)" = "$before" ] || fail 'the restored pictures are not the same'
# `tably restore` ends with a check, which makes one sale more.
[ "$(db 'select count(*) from orders')" = "$((orders + 1))" ] || fail 'the sales did not come back'
[ "$(db 'select count(*) from businesses b join photos p on p.id = b.receipt_logo_id')" = 1 ] || fail 'the logo is not on the receipt'

step 'Another key does not open a backup'
dc exec -T backup age-keygen 2>/dev/null | grep '^AGE-SECRET-KEY' >"$files/other.key"
if TABLY_BACKUP_KEY_FILE=$files/other.key ./tably restore-test 2>/dev/null; then fail 'another key opened the backup'; fi

step 'Update: backup, new images, migrations, check'
./tably update --build

step 'Wipe: fresh demo data'
./tably wipe
[ "$(db 'select count(*) from orders')" = 1 ] || fail 'orders were left after the wipe'
[ "$(db "select count(*) from pg_database where datname like 'tably_%'" postgres)" = 0 ] || fail 'an old copy was left after the wipe'

step 'Secrets stay out of the logs'
dc logs >"$files/log.txt" 2>&1
while IFS='=' read -r key value; do
  case "$key" in *PASSWORD | *SECRET* | *TOKEN | *KEYS | RELAY_CA_KEY) ;; *) continue ;; esac
  if grep -qF -- "$value" "$files/log.txt"; then fail "$key is in the logs"; fi
done <"$TABLY_ENV_FILE"

printf '\ntest: OK\n'
