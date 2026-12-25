#!/bin/sh
# One backup: dump, restore the dump into a throw-away database and compare it row by row, encrypt, copy to R2, tidy up.
# A backup that does not restore is reported as failed and never replaces a good one.
set -eu
umask 077
here=/opt/backup
name="tably-$(date -u +%Y%m%dT%H%M%SZ)"
work=/work/$name
check=tably_backup_check
: "${BACKUP_PUBLIC_KEY:?}"

mkdir -p "$work"
# One backup at a time: a second one would drop the first one's throw-away copy.
if ! mkdir /work/running 2>/dev/null; then
  echo 'backup: another backup is running' >&2
  rm -rf "$work"
  exit 1
fi
session=''
cleanup() {
  [ -z "$session" ] || kill "$session" 2>/dev/null || true
  psql -qAtX -d postgres -c "drop database if exists $check with (force)" >/dev/null 2>&1 || true
  rm -rf "$work" /work/running
}
trap cleanup EXIT
trap 'exit 1' INT TERM

echo "backup: $name"

# The dump and the list of what is in it are taken from one moment, while the till goes on: a session keeps a snapshot
# open and both read it.
mkfifo "$work/ask"
psql -qAtX -d tably <"$work/ask" >"$work/snapshot" 2>"$work/session.err" &
session=$!
exec 3>"$work/ask"
echo "begin isolation level repeatable read read only; select pg_export_snapshot();" >&3
tries=0
until [ -s "$work/snapshot" ]; do
  tries=$((tries + 1))
  if [ "$tries" -gt 100 ] || ! kill -0 "$session" 2>/dev/null; then
    cat "$work/session.err" >&2
    echo 'backup: the database did not answer' >&2
    exit 1
  fi
  sleep 0.1
done
snapshot=$(head -1 "$work/snapshot")
pg_dump --format=custom --no-password --snapshot="$snapshot" --dbname=tably --file="$work/dump"
{
  echo "begin isolation level repeatable read read only; set transaction snapshot '$snapshot';"
  cat "$here/fingerprint.sql"
} >"$work/fingerprint.sql"
psql -qAtX -d tably -f "$work/fingerprint.sql" >"$work/manifest"
echo '\q' >&3
exec 3>&-
wait "$session" || true
session=''

# Prove it: the same steps as a real restore.
psql -qAtX -d postgres -c "drop database if exists $check with (force)" -c "create database $check owner tably_owner" 2>/dev/null
pg_restore --no-password --exit-on-error --dbname="$check" "$work/dump"
"$here/check-copy.sh" "$check" "$work/manifest" "$here/fingerprint.sql"

# What is written to disk is encrypted; only the key in the password manager opens it.
cp "$here/fingerprint.sql" "$work/compare.sql"
tar -C "$work" -cf - dump manifest compare.sql | age -r "$BACKUP_PUBLIC_KEY" -o "/backups/$name.tar.age.part"
mv "/backups/$name.tar.age.part" "/backups/$name.tar.age"
echo "backup: saved $name.tar.age ($(du -k "/backups/$name.tar.age" | cut -f1) KB)"

if [ -n "${R2_BUCKET:-}" ]; then
  rclone copyto "/backups/$name.tar.age" "r2:$R2_BUCKET/$name.tar.age" --immutable --retries 3 --low-level-retries 3 --contimeout 15s
  # Read back what R2 holds, rather than believe the upload.
  here_sum=$(sha256sum <"/backups/$name.tar.age")
  there_sum=$(rclone cat "r2:$R2_BUCKET/$name.tar.age" | sha256sum)
  [ "$here_sum" = "$there_sum" ] || { echo 'backup: the copy in R2 differs' >&2; exit 1; }
  echo 'backup: copied to R2 and read back'
else
  echo 'backup: no R2 bucket is set, so this backup is only on this server'
fi

# Old copies here go only after a good one. In R2 the bucket's own rule removes them.
find /backups -name 'tably-*.tar.age' -mtime "+$BACKUP_KEEP_DAYS" -delete
find /backups -name '*.part' -delete
date -u +%s >/backups/last-success
echo 'backup: OK'
