#!/bin/sh
# Unhealthy when the last good backup is over 26 hours old. A new copy has a day to make its first.
set -eu
last=$(cat /backups/last-success 2>/dev/null || stat -c %Y /proc/1)
[ $(($(date -u +%s) - last)) -lt 93600 ]
