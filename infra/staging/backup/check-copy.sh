#!/bin/sh
# check-copy.sh <database> <manifest> <compare.sql>: is this restored database the one the backup was made of, and still safe to use?
set -eu
db=$1 manifest=$2 compare=$3
out=/work/copy.$$.txt
trap 'rm -f "$out" "$out.want"' EXIT
psql -qAtX -d "$db" -f "$compare" >"$out"
grep -E '^(table|pictures|forced-rls|policies|triggers|functions|constraints|indexes|rights) ' "$manifest" >"$out.want"
if ! diff "$out.want" "$out" >/work/diff.$$; then
  echo "backup: the copy differs from the original (< original, > copy):" >&2
  head -20 /work/diff.$$ >&2
  rm -f /work/diff.$$
  exit 1
fi
rm -f /work/diff.$$

unbalanced=$(psql -qAtX -d "$db" -c "select count(*) from (select entry_id from journal_lines group by entry_id having sum(debit_minor) <> sum(credit_minor)) x")
[ "$unbalanced" = 0 ] || { echo "backup: $unbalanced journal entries do not balance in the copy" >&2; exit 1; }

# The app's own role, with no organisation chosen, must see nobody's records.
for t in orders memberships photos journal_entries; do
  n=$(psql -qAtX -d "$db" -c "set role tably_app" -c "select count(*) from $t")
  [ "$n" = 0 ] || { echo "backup: tably_app sees $n rows of $t without an organisation in the copy" >&2; exit 1; }
done
tables=$(grep -c '^table ' "$out")
rows=$(awk '/^table /{n+=$3} END{print n}' "$out")
pictures=$(awk '/^pictures /{printf "%s%s %s", s, $3, $2; s=", "}' "$out")
echo "backup: the copy is the same: $tables tables, $rows rows, pictures: ${pictures:-none}; books balance; row-level security holds"
