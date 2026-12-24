#!/usr/bin/env python3
"""RTV-128: tell the Datadog agent on this server how late the PostgreSQL backups are.

Run by rt-pg-backup-check.timer as the postgres user, every 5 minutes. Three gauges, in seconds:

  rt.backup.age_seconds          since the newest good daily backup in the off-server store
  rt.backup.age_seconds          the same for the monthly one, under the service backup-postgres-monthly
  rt.backup.wal_waiting_seconds  the oldest change still waiting to be copied there (0 = none)

A value it cannot read is not sent, and the run fails: the monitors alert on missing data, so "unknown" is never
reported as "fine". Nothing about the shop's data is read or sent.
"""

import json
import os
import socket
import subprocess
import sys
import time

DAILY_REPO, MONTHLY_REPO = 1, 2
WAL_SQL = (
    "SELECT current_setting('archive_mode'), "
    "coalesce(floor(extract(epoch FROM now() - min(modification))), 0)::bigint "
    "FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'"
)


def run(*command: str) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True, timeout=60).stdout


def backup_age(now: int, repo: int = DAILY_REPO) -> int:
    stanzas = json.loads(run("pgbackrest", "--stanza=shop", "--output=json", "info"))
    stops = [
        backup["timestamp"]["stop"]
        for stanza in stanzas
        for backup in stanza["backup"]
        if backup["database"]["repo-key"] == repo and not backup.get("error")
    ]
    if not stops:
        raise ValueError(f"no good backup in repository {repo}")
    return max(0, now - max(stops))


def monthly_age(now: int) -> int:
    return backup_age(now, MONTHLY_REPO)


def wal_waiting(_now: int) -> int:
    mode, seconds = run("psql", "-XAtq", "-d", "postgres", "-c", WAL_SQL).strip().split("|")
    if mode != "on":
        raise ValueError("archive_mode is off: no change leaves the server")
    return max(0, int(seconds))


GAUGES = (
    ("rt.backup.age_seconds", "backup-postgres", backup_age),
    ("rt.backup.age_seconds", "backup-postgres-monthly", monthly_age),
    ("rt.backup.wal_waiting_seconds", "backup-postgres", wal_waiting),
)


def main() -> int:
    now = int(os.environ.get("RT_NOW") or time.time())
    agent = ("127.0.0.1", int(os.environ.get("RT_STATSD_PORT") or 8125))
    failed = 0
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as out:
        for metric, service, read in GAUGES:
            try:
                value = read(now)
            except (subprocess.SubprocessError, OSError, ValueError, KeyError, TypeError) as err:
                print(f"{service} {metric}: not sent ({type(err).__name__}: {err})", file=sys.stderr)
                failed = 1
                continue
            out.sendto(f"{metric}:{value}|g|#service:{service}".encode(), agent)
            print(f"{service} {metric}={value}")
    return failed


if __name__ == "__main__":
    sys.exit(main())
