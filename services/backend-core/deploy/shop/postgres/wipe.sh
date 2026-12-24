#!/usr/bin/env bash
# RTV-128: put the test data aside and start the shop with an empty database of the same name.
#
#   wipe.sh              dry run: what is there, what would happen, what is still missing. Changes nothing.
#   wipe.sh --apply      asks for a typed sentence, then does it
#
# Run as postgres on the database server, once, before the shop opens. Never after: then it holds real sales.
#
# The old database is renamed and closed, not deleted, so this can be undone until someone drops it. The new one gets
# the same owner, language settings, rights and extensions, and no table: `migrate` builds those. Who may read and write
# each table is saved in a file to run after `migrate`: the oldest of those rights are in no script of this repository.
# It refuses unless
#   - a restore drill of the last 24 hours (restore-drill.sh) read back exactly the rows that are here now;
#   - nothing is connected to the database.
# The steps around it: docs/operations/shop-backup-restore.md, "From the lab to the shop".
set -euo pipefail
export LC_ALL=C
umask 077

die() { echo "wipe: $*" >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RECORD="${RT_DRILL_RECORD:-/var/lib/postgresql/rt-last-drill}"
DB="${RT_DB:-rtlab}"
APPLY=0
case "${1:-}" in "") ;; --apply) APPLY=1 ;; *) die "unknown option $1" ;; esac
[ $# -le 1 ] || die "too many options"
[[ "$DB" =~ ^[a-z][a-z0-9_]{0,30}$ ]] || die "RT_DB is not a plain database name"

q() { psql -XAtq -v ON_ERROR_STOP=1 -d "${2:-$DB}" -c "$1"; }
[ "$(q 'SELECT rolsuper FROM pg_roles WHERE rolname = current_user' postgres)" = t ] || die "run it as the postgres user"
[ "$(q "SELECT count(*) FROM pg_database WHERE datname = '$DB'" postgres)" = 1 ] || die "there is no database $DB"
ROWS="$(psql -XAtq -v ON_ERROR_STOP=1 -d "$DB" -f "$HERE/rows.sql")"
SALES=none
[ "$(q "SELECT to_regclass('public.sales') IS NOT NULL")" = f ] || SALES="$(q 'SELECT count(*) FROM sales')"
OLD="${DB}_before_wipe_$(date -u +%Y%m%d%H%M%S)"

MISSING=()
drill() { sed -n "s/^$1=//p" "$RECORD" 2>/dev/null || true; }
AT="$(drill at)"
if [[ ! "$AT" =~ ^[0-9]+$ ]] || [ $(( $(date +%s) - AT )) -gt 86400 ]; then
  MISSING+=("a restore drill of the last 24 hours (restore-drill.sh, without --time)")
elif [ "$(drill db)" != "$DB" ] || [ "$(drill rows)" != "$ROWS" ]; then
  MISSING+=("a restore drill that read back these $ROWS rows; the last one read $(drill rows). Stop the shop's programs, back up, drill again")
fi
OTHERS="$(q "SELECT count(*) FROM pg_stat_activity WHERE datname = '$DB' AND pid <> pg_backend_pid()" postgres)"
[ "$OTHERS" = 0 ] || MISSING+=("$OTHERS connection(s) to $DB to end: stop the api, the worker and the Datadog agent of this server")

echo "server=$(hostname) database=$DB rows=$ROWS sales=$SALES size=$(q "SELECT pg_size_pretty(pg_database_size('$DB'))" postgres)"
echo "would rename it to $OLD, close it, and make an empty $DB"
for m in "${MISSING[@]}"; do echo "missing: $m"; done
if [ "$APPLY" = 0 ]; then echo "dry run: nothing was changed"; exit 0; fi
[ "${#MISSING[@]}" = 0 ] || die "refused: see above"

SENTENCE="wipe $DB with $SALES sales on $(hostname)"
echo "Type exactly:  $SENTENCE"
read -r typed || true
[ "$typed" = "$SENTENCE" ] || die "that is not the sentence; nothing was changed"

# pg_dump knows how to make a database like this one; keep the lines about the database itself, not its tables.
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
pg_dump --format=custom --schema-only --create --file="$W/dump" "$DB"
pg_restore --create --list "$W/dump" | grep -E '^[0-9]+; [0-9]+ [0-9]+ (DATABASE|DATABASE PROPERTIES|EXTENSION|ACL - DATABASE|ACL - SCHEMA public) ' > "$W/list" \
  || die "the database's own settings could not be read; nothing was changed"
pg_restore --create --use-list="$W/list" --file="$W/create.sql" "$W/dump"
RIGHTS="${RT_RIGHTS_DIR:-/var/lib/postgresql}/$OLD-rights.sql"
pg_restore --list "$W/dump" | grep -E '^[0-9]+; [0-9]+ [0-9]+ (DEFAULT )?ACL ' > "$W/rights" || true
pg_restore --use-list="$W/rights" --file="$RIGHTS" "$W/dump"
grep -q '^CREATE DATABASE' "$W/create.sql" || die "the database's own settings could not be read; nothing was changed"

q "ALTER DATABASE $DB RENAME TO $OLD" postgres
if ! psql -Xq -v ON_ERROR_STOP=1 -d postgres -f "$W/create.sql" >/dev/null; then
  q "DROP DATABASE IF EXISTS $DB" postgres
  q "ALTER DATABASE $OLD RENAME TO $DB" postgres
  die "the empty database could not be made; the old one is back"
fi
q "ALTER DATABASE $OLD ALLOW_CONNECTIONS false" postgres
rm -f "$RECORD"
cat <<EOF
done: $DB is empty; the old data is in $OLD, closed.
After \`migrate\`, with the same release as before:
  psql -d $DB -v ON_ERROR_STOP=1 -q -1 -f $RIGHTS
Undo, while the new one is still empty:
  psql -d postgres -c 'DROP DATABASE $DB' -c 'ALTER DATABASE $OLD ALLOW_CONNECTIONS true' -c 'ALTER DATABASE $OLD RENAME TO $DB'
EOF
