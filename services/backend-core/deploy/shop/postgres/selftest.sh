#!/usr/bin/env bash
# RTV-128: proves the backup and the restore on this machine, with a throwaway PostgreSQL 16 and the committed
# configuration. The store is a local directory instead of S3; everything else (encryption, both repositories,
# change shipping, retention) is the committed file. Touches nothing outside its temporary directory.
#
#   sudo -u postgres deploy/shop/postgres/selftest.sh        needs postgresql-16 and pgbackrest
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="${RT_PG_BIN:-/usr/lib/postgresql/16/bin}"
export RT_PG_BIN="$BIN" PATH="$BIN:$PATH"
W="$(mktemp -d)"
cleanup() { "$BIN/pg_ctl" -D "$W/pg" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$W"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
expect() { [ "$2" = "$3" ] || fail "$1: expected $3, got $2"; echo "ok  $1"; }

mkdir "$W/store" "$W/spool" "$W/log" "$W/lock" "$W/sock"
sed -e "s|^pg1-path=.*|pg1-path=$W/pg\npg1-port=5498\npg1-socket-path=$W/sock|" -e "s|^spool-path=.*|spool-path=$W/spool|" \
    -e 's|^\(repo[12]\)-type=s3|\1-type=posix|' -e '/^repo[12]-s3-/d' -e "s|^\(repo[12]\)-path=|\1-path=$W/store|" \
    -e "s|^\(repo[12]-cipher-pass\)=.*|\1=selftest-only|" \
    -e "s|^\[global\]|[global]\nlog-path=$W/log\nlock-path=$W/lock|" "$HERE/pgbackrest.conf.example" > "$W/pgbackrest.conf"
export PGBACKREST_CONFIG="$W/pgbackrest.conf"

"$BIN/initdb" -D "$W/pg" -A peer >/dev/null
{ echo "listen_addresses = ''"; echo "port = 5498"; echo "unix_socket_directories = '$W/sock'"; cat "$HERE/90-rt-backup.conf"; } >> "$W/pg/postgresql.conf"
"$BIN/pg_ctl" -D "$W/pg" -l "$W/log/pg" -w start >/dev/null
export PGHOST="$W/sock" PGPORT=5498
sql() { psql -XAtq -v ON_ERROR_STOP=1 -d "${DB:-rtlab}" -c "$1"; }
DB=postgres sql "CREATE DATABASE rtlab"
sql "CREATE TABLE sales(id int primary key, note text)"
sql "INSERT INTO sales SELECT g, 'before-backup' FROM generate_series(1, 1000) g"

pgbackrest --stanza=shop stanza-create
pgbackrest --stanza=shop check
pgbackrest --stanza=shop --repo=1 --type=full backup
pgbackrest --stanza=shop --repo=2 --type=full backup
sql "INSERT INTO sales SELECT g, 'after-backup' FROM generate_series(1001, 1010) g"
GOOD_TIME="$(sql "SELECT now()")"
sleep 1
sql "DELETE FROM sales"
sql "INSERT INTO sales VALUES (1, 'after the mistake')"
sql "SELECT pg_switch_wal()" >/dev/null
for _ in $(seq 60); do [ "$(sql "SELECT count(*) FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'")" = 0 ] && break; sleep 1; done

out="$("$HERE/restore-drill.sh" --to "$W/r1" --time "$GOOD_TIME")"; echo "$out"
expect "a restore to the moment before the mistake has every sale" "$(grep ^sales= <<<"$out")" sales=1010
expect "the drill leaves nothing behind" "$(ls -A "$W/r1")" ""
expect "the running database was not touched" "$(sql "SELECT count(*) FROM sales")" 1
out="$("$HERE/restore-drill.sh" --to "$W/r2" --repo 2)"
expect "the monthly store restores to its newest change" "$(grep ^sales= <<<"$out")" sales=1
if "$HERE/restore-drill.sh" --to "$W/pg" 2>/dev/null; then fail "it accepted a directory in use"; fi
echo "ok  a directory that is not empty is refused"
if PGBACKREST_REPO1_CIPHER_PASS=wrong pgbackrest --stanza=shop --repo=1 --log-level-console=off --output=json info | grep -q '"label"'; then
  fail "the store can be read with a wrong password"
fi
echo "ok  the store cannot be read without its password"

expect "the check reports a fresh backup and nothing waiting" \
  "$(RT_STATSD_PORT=9 python3 "$HERE/backup_check.py" | awk -F= '{ print ($2 < 120) ? "fresh" : "late" }' | sort -u)" fresh
mv "$W/store" "$W/store.gone"
sql "SELECT pg_switch_wal()" >/dev/null; sql "INSERT INTO sales VALUES (2, 'x')"; sql "SELECT pg_switch_wal()" >/dev/null; sleep 3
if RT_STATSD_PORT=9 python3 "$HERE/backup_check.py" > "$W/late" 2>/dev/null; then fail "the check passed without a store"; fi
expect "without the store the check sends no backup age" "$(grep -c age_seconds "$W/late" || true)" 0
[ "$(sed -n 's/^rt.backup.wal_waiting_seconds=//p' "$W/late")" -ge 1 ] || fail "waiting changes were not reported"
echo "ok  waiting changes are reported"
echo PASS
