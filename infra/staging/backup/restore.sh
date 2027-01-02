#!/bin/sh
# restore.sh <backup name | latest> <new database>: open a backup with the key given on standard input, restore it into a
# NEW database and check it. It never touches the database in use: ./tably changes over once this succeeded.
set -eu
umask 077
here=/opt/backup
name=$1 target=$2
case "$target" in
tably | postgres | template*) echo "restore: refusing to restore over $target" >&2; exit 1 ;;
esac
work=/work/restore.$$
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
cat >"$work/key"

if [ "$name" = latest ]; then
  name=$(ls /backups | grep '^tably-.*\.tar\.age$' | sort | tail -1 || true)
  if [ -z "$name" ] && [ -n "${R2_BUCKET:-}" ]; then
    name=$(rclone lsf "r2:$R2_BUCKET" --include 'tably-*.tar.age' | sort | tail -1)
  fi
  [ -n "$name" ] || { echo 'restore: there is no backup' >&2; exit 1; }
fi
case "$name" in
*/* | *..*) echo 'restore: give the name of a backup, not a path' >&2; exit 1 ;;
tably-*.tar.age) ;;
*) echo "restore: $name is not a backup" >&2; exit 1 ;;
esac
file=/backups/$name
if [ ! -f "$file" ]; then
  [ -n "${R2_BUCKET:-}" ] || { echo "restore: there is no backup $name here" >&2; exit 1; }
  echo "restore: fetching $name from R2"
  rclone copyto "r2:$R2_BUCKET/$name" "$work/file"
  file=$work/file
fi
echo "restore: opening $name"
age -d -i "$work/key" -o "$work/tar" "$file" || { echo 'restore: the key does not open this backup' >&2; exit 1; }
rm -f "$work/key"
# compare.sql is the one the backup was made with: a later version of Tably may compare in another way.
tar -C "$work" -xf "$work/tar" dump manifest compare.sql
rm -f "$work/tar"
psql -qAtX -v ON_ERROR_STOP=1 -d postgres -c "create database $target owner tably_owner"
if ! pg_restore --no-password --exit-on-error --dbname="$target" "$work/dump" ||
  ! "$here/check-copy.sh" "$target" "$work/manifest" "$work/compare.sql"; then
  psql -qAtX -d postgres -c "drop database if exists $target with (force)"
  exit 1
fi
echo "restore: $name is restored in $target"
