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
export RT_DRILL_RECORD="$W/last-drill" RT_RIGHTS_DIR="$W"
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
# The two commands of the committed unit, both at once: the second must wait, not fail.
mkdir "$W/etc"; echo "local all all peer" > "$W/etc/pg_hba.conf"
unit() {
  sed -n 's/^ExecStart\(Pre\)\{0,1\}=//p' "$HERE/systemd/rt-pg-backup@.service" | sed -e "s|%i|$1|" -e "s|/etc/postgresql/16/main|$W/etc|g" \
    -e "s|/var/lib/postgresql/16/main|$W/pg|g" -e "s|/var/lib/postgresql/rt-backup.lock|$W/backup.lock|" | bash -e
}
unit 1 & DAILY=$!
unit 2 || fail "the monthly backup did not wait for the daily one"
wait "$DAILY" || fail "the daily backup did not wait for the monthly one"
echo "ok  two backups started together both succeed"
sql "INSERT INTO sales SELECT g, 'after-backup' FROM generate_series(1001, 1010) g"
GOOD_TIME="$(sql "SELECT now()")"
sleep 1
sql "DELETE FROM sales"
sql "INSERT INTO sales VALUES (1, 'after the mistake')"
sql "SELECT pg_switch_wal()" >/dev/null
for _ in $(seq 60); do [ "$(sql "SELECT count(*) FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'")" = 0 ] && break; sleep 1; done

out="$("$HERE/restore-drill.sh" --to "$W/r1" --time "$GOOD_TIME")"; echo "$out"
expect "a restore to the moment before the mistake has every sale" "$(grep ^sales= <<<"$out")" sales=1010
expect "the copy brings the server's own settings back" "$(grep ^settings= <<<"$out")" settings=saved
expect "the drill leaves nothing behind" "$(ls -A "$W/r1")" ""
expect "the running database was not touched" "$(sql "SELECT count(*) FROM sales")" 1
out="$("$HERE/restore-drill.sh" --to "$W/r2" --repo 2)"
expect "the monthly store restores to its newest change" "$(grep ^sales= <<<"$out")" sales=1
if timeout 120 "$HERE/restore-drill.sh" --to "$W/r4" --db nosuch >/dev/null 2>"$W/nosuch"; then fail "it read a database that is not there"; fi
expect "a database that is not in the copy ends the drill" "$(cat "$W/nosuch")" "restore-drill: the copy has no database nosuch"
if "$HERE/restore-drill.sh" --to "$W/pg" 2>/dev/null; then fail "it accepted a directory in use"; fi
echo "ok  a directory that is not empty is refused"
if PGBACKREST_REPO1_CIPHER_PASS=wrong pgbackrest --stanza=shop --repo=1 --log-level-console=off --output=json info | grep -q '"label"'; then
  fail "the store can be read with a wrong password"
fi
echo "ok  the store cannot be read without its password"

DB=postgres sql "CREATE ROLE shop_owner"; DB=postgres sql "CREATE ROLE shop_app"
DB=postgres sql "ALTER DATABASE rtlab OWNER TO shop_owner"; DB=postgres sql "GRANT CONNECT ON DATABASE rtlab TO shop_app"
DB=postgres sql "ALTER DATABASE rtlab SET timezone = 'Africa/Cairo'"; DB=postgres sql "ALTER ROLE shop_app IN DATABASE rtlab SET statement_timeout = '7s'"
sql "GRANT USAGE ON SCHEMA public TO shop_app"; sql "GRANT SELECT, INSERT (id) ON sales TO shop_app"
sql "CREATE EXTENSION pgcrypto"
like() { DB=postgres sql "SELECT datdba::regrole, encoding, datcollate, datctype, datlocprovider, datacl, (SELECT array_agg(setconfig::text ORDER BY setconfig::text) FROM pg_db_role_setting WHERE setdatabase = d.oid) FROM pg_database d WHERE datname = 'rtlab'"; sql "SELECT nspacl, (SELECT array_agg(extname ORDER BY extname) FROM pg_extension) FROM pg_namespace WHERE nspname = 'public'"; }
BEFORE="$(like)"
out="$("$HERE/wipe.sh")"
expect "the wipe is a dry run by default" "$(tail -n 1 <<<"$out")/$(sql "SELECT count(*) FROM sales")" "dry run: nothing was changed/1"
SAY="wipe rtlab with 2 sales on $(hostname)"
sql "INSERT INTO sales VALUES (3, 'after the drill')"
if "$HERE/wipe.sh" --apply <<<"$SAY" >"$W/refused" 2>&1; then fail "it wiped sales that are in no backup"; fi
expect "the wipe refuses rows the last drill did not read back" "$(grep -c 'read back these' "$W/refused")/$(sql "SELECT count(*) FROM sales")" 1/2
sql "SELECT pg_switch_wal()" >/dev/null
for _ in $(seq 60); do [ "$(sql "SELECT count(*) FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'")" = 0 ] && break; sleep 1; done
"$HERE/restore-drill.sh" --to "$W/r3" >/dev/null
sed "s/^at=.*/at=$(( $(date +%s) - 90000 ))/" "$RT_DRILL_RECORD" > "$W/old-drill"
if RT_DRILL_RECORD="$W/old-drill" "$HERE/wipe.sh" --apply <<<"$SAY" >/dev/null 2>&1; then fail "it accepted a drill of yesterday"; fi
if "$HERE/wipe.sh" --apply <<<"yes" >/dev/null 2>&1; then fail "it accepted another sentence"; fi
sql "SELECT pg_sleep(30)" >/dev/null 2>&1 & SLEEPER=$!
sleep 1
if "$HERE/wipe.sh" --apply <<<"$SAY" >/dev/null 2>&1; then fail "it wiped a database in use"; fi
DB=postgres sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'rtlab'" >/dev/null; wait "$SLEEPER" || true
expect "an old drill, a wrong sentence and an open connection change nothing" "$(sql "SELECT count(*) FROM sales")" 2
"$HERE/wipe.sh" --apply <<<"$SAY" > "$W/wiped"
expect "the wipe leaves an empty database" "$(sql "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" 0
expect "with the same owner, settings, rights and extensions" "$(like)" "$BEFORE"
OLD="$(DB=postgres sql "SELECT datname FROM pg_database WHERE datname LIKE 'rtlab_before_wipe_%' AND NOT datallowconn")"
sql "CREATE TABLE sales(id int primary key, note text)"
eval "$(grep '^  psql.*rights.sql' "$W/wiped")" >/dev/null
expect "the saved rights fit the tables that migrate makes" \
  "$(sql "SELECT has_table_privilege('shop_app', 'sales', 'SELECT'), has_table_privilege('shop_app', 'sales', 'INSERT'), has_column_privilege('shop_app', 'sales', 'id', 'INSERT')")" "t|f|t"
eval "$(grep '^  psql.*RENAME' "$W/wiped")" >/dev/null
expect "and can be undone" "$(sql "SELECT count(*) FROM sales")/$(DB=postgres sql "SELECT count(*) FROM pg_database WHERE datname = '$OLD'")" 2/0

expect "the check reports two fresh backups and nothing waiting" \
  "$(RT_STATSD_PORT=9 python3 "$HERE/backup_check.py" | awk -F= '{ print ($2 < 120) ? "fresh" : "late" }' | sort -u)" fresh
mv "$W/store" "$W/store.gone"
sql "SELECT pg_switch_wal()" >/dev/null; sql "INSERT INTO sales VALUES (2, 'x')"; sql "SELECT pg_switch_wal()" >/dev/null; sleep 3
if RT_STATSD_PORT=9 python3 "$HERE/backup_check.py" > "$W/late" 2>/dev/null; then fail "the check passed without a store"; fi
expect "without the store the check sends no backup age" "$(grep -c age_seconds "$W/late" || true)" 0
[ "$(sed -n 's/^backup-postgres rt.backup.wal_waiting_seconds=//p' "$W/late")" -ge 1 ] || fail "waiting changes were not reported"
echo "ok  waiting changes are reported"
echo PASS
