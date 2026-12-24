"""RTV-128: the ERPNext backup, its age check and the restore stop where they must. docker and restic are stand-ins."""

import os
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[1]
SHOP = DEPLOY / "shop"
BASH = shutil.which("bash")
pytestmark = pytest.mark.skipif(
	BASH is None or os.name == "nt" or shutil.which("flock") is None, reason="needs bash and flock (Linux)"
)

DOCKER = """#!/usr/bin/env bash
echo "docker $*" >> "$RT_CALLS"
[[ "$*" != *summary* ]] || printf '%s' "$FAKE_FACTS"
if [ "$1" = cp ]; then
  out="${!#}"
  printf '%s\\n' "${FAKE_DUMP:-row}" "${FAKE_END:--- Dump completed on 2026-12-24}" | gzip > "$out/20261224_100000-shop-database.sql.gz"
  echo a > "$out/a"; tar -C "$out" -cf "$out/20261224_100000-shop-files.tar" a
  tar -C "$out" -cf "$out/20261224_100000-shop-private-files.tar" a; rm "$out/a"
  printf '%s\\n' "${FAKE_CONFIG:-{\\"encryption_key\\": \\"k\\"\\}}" > "$out/20261224_100000-shop-site_config_backup.json"
fi
"""
RESTIC = """#!/usr/bin/env bash
echo "restic $*" >> "$RT_CALLS"
[ "$1" != "${FAKE_RESTIC_FAILS:-}" ] || exit 1
case "$1" in
  backup) ls | sort | tr '\\n' ' ' > "$RT_CALLS.stored" ;;
  snapshots) printf '%s' "$FAKE_SNAPSHOTS" ;;
  restore) while [ "$1" != --target ]; do shift; done; mkdir -p "$2"; cp "$FAKE_COPY"/* "$2/" ;;
esac
"""


@pytest.fixture
def host(tmp_path):
	stack, bin_dir = tmp_path / "stack", tmp_path / "bin"
	stack.mkdir()
	bin_dir.mkdir()
	(stack / "erp.env").write_text("RT_ERP_SITE=shop.example\n", encoding="utf-8")
	(stack / "backup.env").write_text("RESTIC_PASSWORD=x\n", encoding="utf-8")
	(stack / "compose.yml").write_text("services: {}\n", encoding="utf-8")
	for path, text in (
		(stack / "dc", "#!/bin/sh\necho dc $* >> $RT_CALLS\n[ $1 != ps ] || echo ${FAKE_CID-cid}\n"),
		(bin_dir / "docker", DOCKER),
		(bin_dir / "restic", RESTIC),
	):
		path.write_text(text, encoding="utf-8")
		path.chmod(0o755)
	env = os.environ | {
		"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
		"RT_STACK_DIR": str(stack),
		"RT_STAGE_DIR": str(tmp_path / "stage"),
		"RT_WORK_ROOT": str(tmp_path),
		"RT_DEPLOY_LOCK": str(tmp_path / "lock"),
		"RT_CALLS": str(tmp_path / "calls"),
	}

	def run(script, *args, typed="", **extra):
		done = subprocess.run(
			[BASH, str(SHOP / script), *args], env=env | extra, input=typed, capture_output=True, text=True
		)
		calls = tmp_path / "calls"
		return done, calls.read_text(encoding="utf-8") if calls.exists() else ""

	run.root = tmp_path
	return run


def test_a_backup_stores_the_four_files_with_the_compose_file_and_checksums(host):
	done, calls = host("backup.sh")
	assert done.returncode == 0, done.stderr
	stored = (host.root / "calls.stored").read_text(encoding="utf-8").split()
	assert stored == sorted(
		"SHA256SUMS compose.yml database.sql private.tar public.tar site site_config.json".split()
	)
	assert calls.index("restic backup") < calls.index("restic forget")
	assert not (host.root / "stage").exists()


@pytest.mark.parametrize(
	("broken", "message"),
	[
		({"FAKE_END": "cut off"}, "not complete"),
		({"FAKE_CONFIG": "{}"}, "no encryption key"),
		({"FAKE_CID": ""}, "not running"),
	],
)
def test_a_damaged_backup_never_reaches_the_store(host, broken, message):
	done, calls = host("backup.sh", **broken)
	assert done.returncode == 1
	assert message in done.stderr
	assert "restic" not in calls


def test_old_copies_stay_when_the_new_one_did_not_arrive(host):
	done, calls = host("backup.sh", FAKE_RESTIC_FAILS="backup")
	assert done.returncode == 1
	assert "restic forget" not in calls


def test_no_backup_while_an_update_holds_the_lock(host):
	with subprocess.Popen(
		["flock", str(host.root / "lock"), "sh", "-c", "echo held; read x"],
		stdin=subprocess.PIPE,
		stdout=subprocess.PIPE,
		text=True,
	) as held:
		held.stdout.readline()
		done, calls = host("backup.sh")
		held.communicate("\n")
	assert (done.returncode, calls) == (0, "")
	assert "skipped" in done.stdout


def _check(host, **extra):
	with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as agent:
		agent.bind(("127.0.0.1", 0))
		agent.settimeout(0.5)
		env = os.environ | {
			"PATH": f"{host.root / 'bin'}{os.pathsep}{os.environ['PATH']}",
			"RT_CALLS": str(host.root / "calls"),
			"RT_STATSD_PORT": str(agent.getsockname()[1]),
		}
		done = subprocess.run(
			[sys.executable, str(SHOP / "backup_check.py")], env=env | extra, capture_output=True, text=True
		)
		try:
			return done.returncode, agent.recv(1024).decode()
		except TimeoutError:
			return done.returncode, None


def test_the_age_of_the_newest_copy_goes_to_the_agent(host):
	snapshots = '[{"time":"2026-12-24T10:00:00.123456789Z"},{"time":"2026-12-24T09:00:00+02:00"}]'
	assert _check(host, FAKE_SNAPSHOTS=snapshots, RT_NOW="1798110000.5") == (
		0,
		"rt.backup.age_seconds:3600|g|#service:backup-erpnext",
	)


@pytest.mark.parametrize(
	"broken", [{"FAKE_SNAPSHOTS": "[]"}, {"FAKE_SNAPSHOTS": "", "FAKE_RESTIC_FAILS": "snapshots"}]
)
def test_an_unknown_age_is_not_sent(host, broken):
	assert _check(host, **broken) == (1, None)


@pytest.mark.parametrize("args", [(), ("--drill", "--live"), ("--drill", "--snapshot", "../x"), ("--force",)])
def test_restore_refuses_unclear_orders(host, args):
	done, calls = host("restore.sh", *args)
	assert (done.returncode, calls) == (1, "")


def test_a_live_restore_refuses_while_the_server_runs(host):
	done, calls = host("restore.sh", "--live")
	assert done.returncode == 1
	assert "stop it first" in done.stderr
	assert "docker" not in calls


def test_a_restore_stops_at_a_copy_that_does_not_match_its_checksums(host):
	copy = host.root / "copy"
	copy.mkdir()
	(copy / "site").write_text("shop.example\n", encoding="utf-8")
	(copy / "SHA256SUMS").write_text(f"{'0' * 64}  site\n", encoding="utf-8")
	done, calls = host("restore.sh", "--drill", FAKE_COPY=str(copy))
	assert done.returncode == 1
	assert "does not match its checksums" in done.stderr
	assert "docker" not in calls


def test_the_drill_cannot_reach_backend_core_and_no_restore_starts_the_workers():
	text = (SHOP / "restore.sh").read_text(encoding="utf-8")
	assert re.search(r"networks:\\n  default:\\n    internal: true", text)
	started = " ".join(re.findall(r"^c up (.*)$", text, re.M))
	assert started
	assert not re.search(r"scheduler|queue-short|queue-long|frontend", started)


FACTS = "submitted_invoices=2\nnewest_invoice=2026-12-24 10:00:00\nposting_log=3\n"
SENTENCE = f"wipe shop.example with 2 invoices on {socket.gethostname()}\n"


def _wipe(host, *args, drill=None, typed="", age=60):
	record = host.root / "drill"
	if drill is not None:
		record.write_text(f"at={int(time.time()) - age}\n{drill}scheduler=off\n", encoding="utf-8")
	done, calls = host("wipe.sh", *args, typed=typed, FAKE_FACTS=FACTS, RT_DRILL_RECORD=str(record))
	return done, calls, (host.root / "stack" / "erp.env").read_text(encoding="utf-8")


def test_the_wipe_is_a_dry_run_by_default(host):
	done, calls, env = _wipe(host, "--site", "books.example")
	assert done.returncode == 0
	assert "missing: a restore drill" in done.stdout
	assert done.stdout.endswith("dry run: nothing was changed\n")
	assert env == "RT_ERP_SITE=shop.example\n"
	assert "dc down" not in calls


@pytest.mark.parametrize(
	("site", "drill", "typed", "age", "reason"),
	[
		("shop.example", f"site=shop.example\n{FACTS}", SENTENCE, 60, "needs another name"),
		("books.example", None, SENTENCE, 60, "refused"),
		("books.example", f"site=shop.example\n{FACTS}", SENTENCE, 86500, "refused"),
		("books.example", f"site=other.example\n{FACTS}", SENTENCE, 60, "refused"),
		("books.example", f"site=shop.example\n{FACTS.replace('=2\n', '=1\n')}", SENTENCE, 60, "refused"),
		("books.example", f"site=shop.example\n{FACTS}", "yes\n", 60, "not the sentence"),
	],
)
def test_the_wipe_refuses(host, site, drill, typed, age, reason):
	done, calls, env = _wipe(host, "--site", site, "--apply", drill=drill, typed=typed, age=age)
	assert done.returncode == 1
	assert reason in done.stderr
	assert env == "RT_ERP_SITE=shop.example\n"
	assert "dc down" not in calls


def test_the_wipe_keeps_the_old_volumes_and_points_at_new_ones(host):
	drill = f"site=shop.example\n{FACTS}"
	done, calls, env = _wipe(host, "--site", "books.example", "--apply", drill=drill, typed=SENTENCE)
	assert done.returncode == 0, done.stderr
	assert re.fullmatch(
		r"RT_ERP_SITE=books\.example\nRT_ERP_DB_VOLUME=rt-erp_erp_db-(\d{14})\nRT_ERP_SITES_VOLUME=rt-erp_sites-\1\n",
		env,
	)
	assert "dc down\n" in calls
	assert not re.search(r"--volumes|down -v|volume rm", calls)
	assert len(list((host.root / "stack").glob("erp.env.before-wipe-*"))) == 1


def test_the_lab_restore_can_still_rewrite_this_compose_file(tmp_path):
	script = (DEPLOY / "lab" / "restore.sh").read_text(encoding="utf-8")
	fold = re.search(r"^PY_COMPOSE='(.*?)'$", script, re.M | re.S).group(1)
	out = tmp_path / "compose.yml"
	subprocess.run(
		[sys.executable, "-c", fold, "fold", str(SHOP / "compose.yml"), "restored", str(out)], check=True
	)
	assert "- restored:/var/lib/mysql" in out.read_text(encoding="utf-8")


def test_every_unit_runs_a_script_that_exists():
	for unit in (SHOP / "systemd").glob("*.service"):
		for name in re.findall(r"^ExecStart=\S*?/opt/rt-erp/(\S+)", unit.read_text(encoding="utf-8"), re.M):
			assert (SHOP / name).exists(), unit.name
	for timer in (SHOP / "systemd").glob("*.timer"):
		assert timer.with_suffix(".service").exists(), timer.name
