#!/usr/bin/env bash
# RTV-128: restore the shop's PostgreSQL from the off-server store into a NEW directory, and read it.
#
#   restore-drill.sh --to <new empty dir> [--time "2027-01-10 07:55:00+02"] [--repo 1|2] [--db rtlab] [--keep]
#
# Run as postgres on a temporary server (or this one, with room for a second copy) that has pgBackRest and the shop's
# /etc/pgbackrest/pgbackrest.conf. Without --time it restores everything that reached the store.
#
# It never touches the running database: it refuses a directory that is not empty, the copy listens on no network, and
# archiving is off in it, so it cannot write into the shop's store. It prints counts and times only, then removes the
# copy unless --keep is given. It notes what it read in /var/lib/postgresql/rt-last-drill, which wipe.sh asks for.
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RECORD="${RT_DRILL_RECORD:-/var/lib/postgresql/rt-last-drill}"
die() { echo "restore-drill: $*" >&2; exit 1; }
TO=""; TIME=""; REPO=1; DB=rtlab; KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --to) TO="${2:?}"; shift ;;
    --time) TIME="${2:?}"; shift ;;
    --repo) REPO="${2:?}"; shift ;;
    --db) DB="${2:?}"; shift ;;
    --keep) KEEP=1 ;;
    *) die "unknown option $1" ;;
  esac
  shift
done
[[ "$TO" = /* ]] || die "--to needs an absolute path"
[[ "$DB" =~ ^[a-z][a-z0-9_]{0,62}$ ]] || die "--db is not a plain database name"
[[ "$REPO" =~ ^[12]$ ]] || die "--repo is 1 (daily) or 2 (monthly)"
[ "$(id -u)" != 0 ] || die "run it as the postgres user"
mkdir -p "$TO"
[ -z "$(ls -A "$TO")" ] || die "$TO is not empty"

BIN="${RT_PG_BIN:-/usr/lib/postgresql/16/bin}"
PORT="${RT_DRILL_PORT:-5499}"
SOCKET="$(mktemp -d)"
finish() {
  [ ! -f "$TO/postmaster.pid" ] || "$BIN/pg_ctl" -D "$TO" -m fast -w stop >/dev/null || true
  rm -rf "$SOCKET"
  if [ "$KEEP" = 0 ]; then find "$TO" -mindepth 1 -delete; fi
}
trap finish EXIT

STARTED=$(date +%s)
target=(--type=default)
[ -z "$TIME" ] || target=(--type=time "--target=$TIME" --target-action=promote)
pgbackrest --stanza=shop --repo="$REPO" --pg1-path="$TO" --archive-mode=off "${target[@]}" restore

# Ubuntu keeps these files outside the data directory, so the copy gets its own.
printf '%s\n' "listen_addresses = ''" "port = $PORT" "unix_socket_directories = '$SOCKET'" \
  "hot_standby = off" "shared_buffers = 128MB" > "$TO/postgresql.conf"
echo "local all all peer" > "$TO/pg_hba.conf"
: > "$TO/pg_ident.conf"
"$BIN/pg_ctl" -D "$TO" -l "$TO/drill.log" -w -t 3600 start >/dev/null || { tail -n 20 "$TO/drill.log" >&2; die "the copy did not start"; }

q() { "$BIN/psql" -XAtq -h "$SOCKET" -p "$PORT" -d "${2:-$DB}" -c "$1"; }
# While the changes are replayed the copy refuses connections; if it stops, so does the drill.
until [ "$(q 'SELECT pg_is_in_recovery()' postgres 2>/dev/null)" = f ]; do
  "$BIN/pg_ctl" -D "$TO" status >/dev/null || { tail -n 20 "$TO/drill.log" >&2; die "the copy stopped while replaying"; }
  sleep 1
done
[ "$(q "SELECT count(*) FROM pg_database WHERE datname = '$DB'" postgres)" = 1 ] || die "the copy has no database $DB"
echo "last_change_restored=$(q "SELECT coalesce(pg_last_xact_replay_timestamp()::text, 'none')")"
echo "tables=$(q "SELECT count(*) FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')")"
if [ "$(q "SELECT to_regclass('public.sales') IS NOT NULL")" = t ]; then
  echo "sales=$(q 'SELECT count(*) FROM sales')"
fi
ROWS="$("$BIN/psql" -XAtq -v ON_ERROR_STOP=1 -h "$SOCKET" -p "$PORT" -d "$DB" -f "$HERE/rows.sql")"
echo "rows=$ROWS"
# The server's own settings, which rt-pg-backup@.service puts beside the data before each copy.
if [ -f "$TO/rt-etc/pg_hba.conf" ]; then echo "settings=saved"; else echo "settings=missing"; fi
echo "seconds=$(( $(date +%s) - STARTED ))"
printf '%s\n' "at=$STARTED" "db=$DB" "rows=$ROWS" > "$RECORD"
[ "$KEEP" = 0 ] || echo "kept in $TO; start it with: $BIN/pg_ctl -D $TO start"
