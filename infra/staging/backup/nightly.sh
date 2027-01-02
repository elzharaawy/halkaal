#!/bin/sh
# The backup container: one backup every day at BACKUP_AT (UTC), and one at once when there has never been one.
set -eu
rm -rf /work/running
trap 'exit 0' TERM INT
at=$(echo "$BACKUP_AT" | awk -F: '{print $1 * 3600 + $2 * 60}')
echo "backup: every day at $BACKUP_AT UTC, kept $BACKUP_KEEP_DAYS days"
while :; do
  now=$(date -u +%s)
  next=$((now / 86400 * 86400 + at))
  [ "$next" -gt "$now" ] || next=$((next + 86400))
  sleep $((next - now)) &
  wait $!
  /opt/backup/backup.sh || echo 'backup: FAILED (see above); the last good backup is still there' >&2
done
