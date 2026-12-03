#!/usr/bin/env python3
"""Lint, secret-scan and bundle the official help/runbook corpus (RT-1647, RT-1529 HC-1).

  help_corpus.py check  --repo PATH              lint every entry and scan the folder; exit 0 clean,
                                                 1 a violation, 2 unreadable input
  help_corpus.py bundle --repo PATH --out DIR    lint, then write DIR/entries.json + DIR/manifest.json
  help_corpus.py verify --bundle DIR             recompute the hashes of a bundle (consumer check, S-11)
  help_corpus.py hash   --repo PATH ENTRY.yaml   print the contentSha256 an entry must carry

The corpus lives in `docs/help-corpus/` (RT-1529 D-a): `corpus.yaml` holds the corpus id and version,
`entries/<surface>/<entryId>.yaml` one entry each. The contract is Confluence page 87916546 (v1.1):
the entry fields are its §5, the lifecycle and citation its §4, the audience rules §6, the safety rules
§7 (S-4 hidden admin steps, S-5 approval, S-7 medical, S-8 ERPNext, S-10 secrets, S-11 integrity) and
the ordinary/critical classes §8. docs/help-corpus/README.md explains each rule for authors.

Only `published` entries are bundled. `status: sample` exists for the illustrative entry and is never
bundled or served. The bundle is reproducible: the same commit gives byte-identical files (sorted keys,
no timestamps, LF line ends), so a consumer can pin `manifestSha256`.

Stdlib + PyYAML (already installed by the boundary-check job from tools/project-graph/requirements.txt).
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys

import yaml

CORPUS_DIR = "docs/help-corpus"
ENTRIES_DIR = CORPUS_DIR + "/entries"
CORPUS_FILE = CORPUS_DIR + "/corpus.yaml"
MANIFEST_SCHEMA = "retail-tower/help-corpus-manifest@1"
ENTRIES_SCHEMA = "retail-tower/help-corpus-entries@1"

STATUSES = ("draft", "in_review", "approved", "published", "superseded", "withdrawn", "sample")
CLASSES = ("ordinary", "critical")
SURFACES = ("pos", "admin_console")
# RT-1529 §6.1 / D-c: no separate store_staff audience (store_staff members ARE cashiers) and no
# platform_admin audience in v1. A cashier sees help only on the POS (store_staff has no Console route).
AUDIENCES = {"pos": {"cashier", "store_manager", "tenant_admin", "owner"},
             "admin_console": {"store_manager", "tenant_admin", "owner"}}
APPROVER_ROLES = {"store_manager", "tenant_admin", "owner"}
# D-d: neutral Arabic and English required; Egyptian overlay optional; Gulf deferred (not accepted).
REQUIRED_LOCALES = ("ar", "en")
LOCALES = ("ar", "en", "ar-EG")
PRODUCTS = ("pos", "admin_console", "backend_core")

ENTRY_ID = re.compile(r"^[a-z0-9]+(?:[.-][a-z0-9]+)*$")
SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
PERMISSION_CODE = re.compile(r"^[a-z][a-z0-9_]*(?:[.:][a-z0-9_*]+)+$")
PLACEHOLDER = re.compile(r"^\[.*\]$")

REQUIRED_FIELDS = ("entryId", "entryVersion", "status", "contentSha256", "class", "surface", "audience",
                   "approval", "applicability", "locales", "sourceRefs", "verifiedAgainst", "publishedAt",
                   "reviewBy", "owner", "verifier")
OPTIONAL_FIELDS = ("expiresAt", "permissionCodes")
LOCALE_FIELDS_REQUIRED = ("title", "steps")
LOCALE_FIELDS_OPTIONAL = ("summary", "permissionNote", "reviewedBy", "reviewedOn")

# A step is a string, or {text, gate: approval} when it needs an approver (S-5).
STEP_GATES = ("approval",)
# Wording that means a step needs someone's approval. Such a step must carry `gate: approval`,
# so the entry's `approval` block cannot be forgotten (RT-1647 scope 2).
APPROVAL_WORDS = re.compile(
    r"(?i)\b(?:approv\w*|manager (?:pin|code|card|override)|override)\b"
    r"|موافق[ةه]|يوافق|اعتماد|يعتمد|تصريح المدير|رمز المدير|بطاقة المدير")

# S-4: no hidden admin, debug or credential steps (env vars, IPC/bridge names, CLI/shell, DevTools,
# registry/file edits, tokens, secrets). Each pattern is (rule, compiled regex, reason).
DENYLIST = [
    ("S-4", re.compile(r"\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b"), "environment-variable-like name"),
    ("S-4", re.compile(r"(?i)process\.env|\$env:|%[A-Z_]+%|\.env\b"), "environment variable access"),
    ("S-4", re.compile(r"(?i)\b(?:ipcRenderer|ipcMain|contextBridge|preload|invoke\(|window\.[a-z]+\w*\.)"),
     "IPC or bridge name"),
    ("S-4", re.compile(r"(?i)\b(?:npm|npx|pnpm|yarn|node|python|powershell|pwsh|cmd\.exe|bash|curl|wget|"
                       r"sudo|ssh|psql|sqlite3?|regedit|reg add|git)\b"), "command line or shell tool"),
    ("S-4", re.compile(r"(?i)dev ?tools|developer tools|ctrl\s*\+\s*shift\s*\+\s*i|\bF12\b|"
                       r"أدوات المطور|سطر الأوامر|موجه الأوامر"), "developer tools or command prompt"),
    ("S-4", re.compile(r"(?i)\bregistry\b|السجل في ويندوز|\bappdata\b|\.(?:json|ini|db|sqlite|env|yaml|yml)\b"),
     "registry or file edit"),
    ("S-4", re.compile(r"(?i)\b(?:access|refresh|bearer|api|device|pairing)[ _-]?(?:token|key|secret)\b|"
                       r"\bjwt\b|\bpassword\s*[:=]"), "credential wording"),
    # S-7: no medical or drug advice (AI-WS05A §3).
    ("S-7", re.compile(r"(?i)\b(?:dos(?:e|age|ing)|prescri\w+|side[- ]effects?|contraindicat\w*|diagnos\w*|"
                       r"medical advice|drug interaction|substitute (?:medicine|drug)|\d+\s?mg/kg)\b|"
                       r"جرعة|الجرعة|وصفة طبية|روشتة|آثار جانبية|أعراض جانبية|تشخيص|استشارة طبية|"
                       r"تداخل دوائي|بديل (?:ال)?دواء"), "medical or drug advice"),
    # S-8: no ERPNext/Frappe steps or direct ERP actions (CLAUDE.md §4).
    ("S-8", re.compile(r"(?i)\berp ?next\b|\bfrappe\b|\bbench\b|\bdoctype\b|\bsales invoice\b|"
                       r"\bjournal entry\b|\bstock entry\b|\bpos invoice\b|إي آر بي|اي ار بي"),
     "ERPNext/Frappe step"),
]

# S-10 secret scan over every file in the corpus folder (raw text, not only entry fields). The root
# gitleaks job scans the whole history too; this one fails fast and names the corpus rule.
S10_PATTERNS = [
    ("aws-id", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("pem-block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("github", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b")),
    ("llm-provider", re.compile(r"\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}")),
    ("slack", re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}")),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")),
    ("assignment", re.compile(
        r"(?i)\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|token|dsn)\b['\"]?\s*[:=]\s*['\"]?"
        r"(?![\[<{])[A-Za-z0-9/+_.@:-]{12,}")),
]


class InputError(Exception):
    pass


class _Loader(yaml.SafeLoader):
    """SafeLoader without anchors/aliases, duplicate keys or implicit timestamps (dates stay strings)."""


_Loader.yaml_implicit_resolvers = {
    key: [(tag, rx) for tag, rx in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for key, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def _construct_mapping(loader, node, deep=False):
    keys = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in keys:
            raise yaml.constructor.ConstructorError(None, None, f"duplicate key {key!r}", key_node.start_mark)
        keys.add(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep=deep)


_Loader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping)


def _compose_node(self, parent, index):
    if self.check_event(yaml.events.AliasEvent) or getattr(self.peek_event(), "anchor", None):
        event = self.peek_event()
        raise yaml.composer.ComposerError(None, None, "YAML anchors and aliases are not allowed",
                                          event.start_mark)
    return yaml.composer.Composer.compose_node(self, parent, index)


_Loader.compose_node = _compose_node


def load_yaml(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return yaml.load(fh, Loader=_Loader)  # noqa: S506 - _Loader is a restricted SafeLoader
    except (OSError, UnicodeDecodeError, yaml.YAMLError) as exc:
        raise InputError(f"{path}: cannot read YAML: {exc}") from exc


def canonical_json(value):
    """The one byte form hashed and written: sorted keys, no spaces, UTF-8, trailing LF."""
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def content_sha256(entry):
    """sha256 of the canonical JSON of the entry without its own contentSha256 field."""
    body = {k: v for k, v in entry.items() if k != "contentSha256"}
    return hashlib.sha256(canonical_json(body)).hexdigest()


def _date(value):
    if not isinstance(value, str):
        return None
    try:
        return datetime.date.fromisoformat(value)
    except ValueError:
        return None


def _texts(entry):
    """(locale, field, text) for every author-written string a consumer may show or a model may read."""
    for locale, body in (entry.get("locales") or {}).items():
        if not isinstance(body, dict):
            continue
        for field in ("title", "summary", "permissionNote"):
            if isinstance(body.get(field), str):
                yield locale, field, body[field]
        for i, step in enumerate(body.get("steps") or []):
            text = step.get("text") if isinstance(step, dict) else step
            if isinstance(text, str):
                yield locale, f"steps[{i}]", text
    approval = entry.get("approval")
    if isinstance(approval, dict) and isinstance(approval.get("when"), str):
        yield "-", "approval.when", approval["when"]


def lint_entry(entry, rel_path, repo):
    """Problems for one parsed entry; `rel_path` is repo-relative. Sorted, one string per problem."""
    p = []
    if not isinstance(entry, dict):
        return [f"{rel_path}: an entry must be a mapping"]

    for field in REQUIRED_FIELDS:
        if field not in entry:
            p.append(f"{rel_path}: missing required field `{field}`")
    for field in entry:
        if field not in REQUIRED_FIELDS and field not in OPTIONAL_FIELDS:
            p.append(f"{rel_path}: unknown field `{field}`")

    status = entry.get("status")
    if status not in STATUSES:
        p.append(f"{rel_path}: status must be one of {', '.join(STATUSES)}")
    published = status == "published"
    strict = status in ("approved", "published", "superseded", "withdrawn")

    entry_id = entry.get("entryId")
    if not isinstance(entry_id, str) or not ENTRY_ID.match(entry_id):
        p.append(f"{rel_path}: entryId must be lowercase words joined by '.' or '-'")
    elif os.path.basename(rel_path) != entry_id + ".yaml":
        p.append(f"{rel_path}: file name must be `{entry_id}.yaml`")

    version = entry.get("entryVersion")
    if not isinstance(version, int) or isinstance(version, bool) or version < 0:
        p.append(f"{rel_path}: entryVersion must be a non-negative integer")
    elif status != "sample" and version < 1:
        p.append(f"{rel_path}: entryVersion 0 is reserved for `status: sample`")

    recorded = entry.get("contentSha256")
    if not isinstance(recorded, str) or not SHA256.match(recorded):
        p.append(f"{rel_path}: contentSha256 must be 64 lowercase hex characters")
    elif recorded != content_sha256(entry):
        p.append(f"{rel_path}: contentSha256 does not match the entry (run `help_corpus.py hash`)")

    cls = entry.get("class")
    if cls not in CLASSES:
        p.append(f"{rel_path}: class must be `ordinary` or `critical`")

    surface = entry.get("surface")
    if surface not in SURFACES:
        p.append(f"{rel_path}: surface must be `pos` or `admin_console`")
    elif rel_path.split("/")[-2] != surface:
        p.append(f"{rel_path}: an entry for surface `{surface}` belongs in {ENTRIES_DIR}/{surface}/")

    audience = entry.get("audience")
    if not isinstance(audience, list) or not audience or not all(isinstance(a, str) for a in audience):
        p.append(f"{rel_path}: audience must be a non-empty list")
    else:
        if len(set(audience)) != len(audience):
            p.append(f"{rel_path}: audience lists a role twice")
        allowed = AUDIENCES.get(surface, set())
        for role in audience:
            if role not in allowed:
                p.append(f"{rel_path}: audience `{role}` is not allowed on surface `{surface}` "
                         f"(allowed: {', '.join(sorted(allowed)) or 'none'})")

    # S-5: the approval block, and every approval-gated step marked.
    approval = entry.get("approval")
    approval_required = False
    if not isinstance(approval, dict):
        p.append(f"{rel_path}: approval must be a mapping {{required, approverRoles, when}}")
    else:
        for key in approval:
            if key not in ("required", "approverRoles", "when"):
                p.append(f"{rel_path}: unknown approval field `{key}`")
        if not isinstance(approval.get("required"), bool):
            p.append(f"{rel_path}: approval.required must be true or false")
        approval_required = approval.get("required") is True
        roles = approval.get("approverRoles", [])
        if not isinstance(roles, list) or any(r not in APPROVER_ROLES for r in roles):
            p.append(f"{rel_path}: approval.approverRoles must list roles from {', '.join(sorted(APPROVER_ROLES))}")
        elif approval_required and not roles:
            p.append(f"{rel_path}: approval.required is true but approval.approverRoles is empty")
        elif not approval_required and roles:
            p.append(f"{rel_path}: approval.approverRoles is set but approval.required is false")
        if approval_required and not (isinstance(approval.get("when"), str) and approval["when"].strip()):
            p.append(f"{rel_path}: approval.when must say when approval is needed")
        if approval_required and cls == "ordinary":
            p.append(f"{rel_path}: an entry with an approval step is class `critical` (RT-1529 §8.1)")

    codes = entry.get("permissionCodes")
    if codes is not None and (not isinstance(codes, list) or
                              not all(isinstance(c, str) and PERMISSION_CODE.match(c) for c in codes)):
        p.append(f"{rel_path}: permissionCodes must be a list of capability codes such as `sales.void:perform`")

    applicability = entry.get("applicability")
    if not isinstance(applicability, dict) or not isinstance(applicability.get("appVersionRange"), str) \
            or not isinstance(applicability.get("conditions"), list) \
            or set(applicability) - {"appVersionRange", "conditions"}:
        p.append(f"{rel_path}: applicability must be {{appVersionRange: string, conditions: list}}")
    elif strict and PLACEHOLDER.match(applicability["appVersionRange"]):
        p.append(f"{rel_path}: applicability.appVersionRange is a placeholder in a `{status}` entry")

    locales = entry.get("locales")
    gated_steps = 0
    if not isinstance(locales, dict):
        p.append(f"{rel_path}: locales must be a mapping of locale to content")
    else:
        for loc in REQUIRED_LOCALES:
            if loc not in locales:
                p.append(f"{rel_path}: locale `{loc}` is required (RT-1529 D-d)")
        for loc, body in locales.items():
            if loc not in LOCALES:
                p.append(f"{rel_path}: locale `{loc}` is not accepted (allowed: {', '.join(LOCALES)}; "
                         f"Gulf overlays are deferred by RT-1529 D-d)")
                continue
            if not isinstance(body, dict):
                p.append(f"{rel_path}: locales.{loc} must be a mapping")
                continue
            for key in body:
                if key not in LOCALE_FIELDS_REQUIRED and key not in LOCALE_FIELDS_OPTIONAL:
                    p.append(f"{rel_path}: unknown field `locales.{loc}.{key}`")
            if not (isinstance(body.get("title"), str) and body["title"].strip()):
                p.append(f"{rel_path}: locales.{loc}.title is required")
            steps = body.get("steps")
            if not isinstance(steps, list) or not steps:
                p.append(f"{rel_path}: locales.{loc}.steps must be a non-empty list")
                steps = []
            for i, step in enumerate(steps):
                if isinstance(step, dict):
                    if set(step) - {"text", "gate"} or not isinstance(step.get("text"), str) \
                            or step.get("gate") not in STEP_GATES:
                        p.append(f"{rel_path}: locales.{loc}.steps[{i}] must be a string or "
                                 f"{{text, gate: approval}}")
                        continue
                    gated_steps += 1
                    if not approval_required:
                        p.append(f"{rel_path}: locales.{loc}.steps[{i}] is approval-gated but "
                                 f"approval.required is not true (S-5)")
                elif isinstance(step, str):
                    if APPROVAL_WORDS.search(step):
                        p.append(f"{rel_path}: locales.{loc}.steps[{i}] mentions an approval; write it as "
                                 f"{{text: ..., gate: approval}} (S-5)")
                else:
                    p.append(f"{rel_path}: locales.{loc}.steps[{i}] must be a string or {{text, gate}}")
            if strict:
                for key in ("summary", "reviewedBy", "reviewedOn"):
                    if not (isinstance(body.get(key), str) and body[key].strip()):
                        p.append(f"{rel_path}: locales.{loc}.{key} is required in a `{status}` entry")
                if body.get("reviewedOn") is not None and _date(body.get("reviewedOn")) is None:
                    p.append(f"{rel_path}: locales.{loc}.reviewedOn must be an ISO date (YYYY-MM-DD)")
                if approval_required and loc in REQUIRED_LOCALES and not (
                        isinstance(body.get("permissionNote"), str) and body["permissionNote"].strip()):
                    p.append(f"{rel_path}: locales.{loc}.permissionNote must say who approves (S-5)")
    if approval_required and gated_steps == 0:
        p.append(f"{rel_path}: approval.required is true but no step is marked `gate: approval` (S-5)")

    refs = entry.get("sourceRefs")
    if not isinstance(refs, list) or not refs or not all(isinstance(r, str) and r for r in refs):
        p.append(f"{rel_path}: sourceRefs must be a non-empty list of repo paths")
    else:
        for ref in refs:
            path = re.sub(r":\d+(?:-\d+)?$", "", ref)
            if path.startswith("/") or ".." in path.split("/") or not os.path.exists(os.path.join(repo, path)):
                p.append(f"{rel_path}: sourceRef `{ref}` does not name a file in the repository")

    verified = entry.get("verifiedAgainst")
    if not isinstance(verified, dict) or verified.get("product") not in PRODUCTS \
            or not isinstance(verified.get("build"), str) or set(verified) - {"product", "build", "date"}:
        p.append(f"{rel_path}: verifiedAgainst must be {{product: {'|'.join(PRODUCTS)}, build, date?}}")
    elif strict and (PLACEHOLDER.match(verified["build"]) or _date(verified.get("date")) is None):
        p.append(f"{rel_path}: verifiedAgainst needs a real build and an ISO date in a `{status}` entry")

    for key in ("owner", "verifier"):
        if not (isinstance(entry.get(key), str) and entry[key].strip()):
            p.append(f"{rel_path}: `{key}` must name a role or person")
    if strict and entry.get("owner") == entry.get("verifier"):
        p.append(f"{rel_path}: owner and verifier must differ (RT-1529 §4 review discipline)")

    # Dates: placeholders allowed only before approval; critical entries carry a hard expiry (§8.2).
    published_at, review_by, expires_at = (_date(entry.get(k)) for k in ("publishedAt", "reviewBy", "expiresAt"))
    for key, parsed in (("publishedAt", published_at), ("reviewBy", review_by)):
        value = entry.get(key)
        if parsed is None and not (not strict and isinstance(value, str) and PLACEHOLDER.match(value)):
            p.append(f"{rel_path}: {key} must be an ISO date (a [placeholder] only before approval)")
    if "expiresAt" in entry and expires_at is None and not (
            not strict and isinstance(entry["expiresAt"], str) and PLACEHOLDER.match(entry["expiresAt"])):
        p.append(f"{rel_path}: expiresAt must be an ISO date (a [placeholder] only before approval)")
    if cls == "critical" and "expiresAt" not in entry:
        p.append(f"{rel_path}: a critical entry needs expiresAt (RT-1529 §8.2, D-b)")
    if cls == "ordinary" and "expiresAt" in entry:
        p.append(f"{rel_path}: an ordinary entry has no hard expiry; use reviewBy (RT-1529 §8.2)")
    if published_at and review_by and review_by <= published_at:
        p.append(f"{rel_path}: reviewBy must be after publishedAt")
    if published_at and expires_at and expires_at <= published_at:
        p.append(f"{rel_path}: expiresAt must be after publishedAt")
    if published and expires_at and review_by and review_by > expires_at:
        p.append(f"{rel_path}: reviewBy must not be after expiresAt")

    # S-4, S-7, S-8 denylists over every author-written text.
    for loc, field, text in _texts(entry):
        where = f"locales.{loc}.{field}" if loc != "-" else field
        for rule, rx, reason in DENYLIST:
            match = rx.search(text)
            if match:  # name the position, never echo the text: it may hold a credential
                p.append(f"{rel_path}: {rule} {reason} in {where} at character {match.start() + 1}")
    return sorted(set(p))


def s10_findings(repo):
    """S-10 problems for every file under the corpus folder (raw text)."""
    p = []
    for rel in list_files(repo, CORPUS_DIR):
        try:
            with open(os.path.join(repo, rel), encoding="utf-8") as fh:
                lines = fh.read().splitlines()
        except UnicodeDecodeError:
            p.append(f"{rel}: S-10 the corpus holds text only (file is not UTF-8)")
            continue
        except OSError as exc:
            raise InputError(f"cannot read {rel}: {exc}") from exc
        for number, line in enumerate(lines, 1):
            for name, rx in S10_PATTERNS:
                if rx.search(line):  # never print the match itself
                    p.append(f"{rel}:{number}: S-10 possible leaked value (pattern {name})")
    return p


def list_files(repo, prefix):
    """Tracked plus untracked, non-ignored files under prefix (same result locally and in CI)."""
    try:
        out = subprocess.run(["git", "-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard",
                              "--", prefix], capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError) as exc:
        raise InputError(f"git ls-files failed in {repo}: {exc}") from exc
    return sorted(p for p in out.decode("utf-8", "surrogateescape").split("\0")
                  if p and os.path.isfile(os.path.join(repo, p)))


def load_corpus(repo):
    """(corpus header, [(rel_path, entry)], problems). Fails closed when the corpus is missing."""
    problems = []
    corpus_path = os.path.join(repo, CORPUS_FILE)
    if not os.path.isfile(corpus_path):
        raise InputError(f"{CORPUS_FILE} not found in {repo}")
    header = load_yaml(corpus_path)
    if not isinstance(header, dict) or set(header) != {"corpusId", "corpusVersion"} \
            or not isinstance(header.get("corpusId"), str) or not ENTRY_ID.match(header["corpusId"]) \
            or not isinstance(header.get("corpusVersion"), str) or not SEMVER.match(header["corpusVersion"]):
        problems.append(f"{CORPUS_FILE}: must hold exactly corpusId (lowercase id) and corpusVersion (MAJOR.MINOR.PATCH)")
    entries, seen, files = [], {}, 0
    for rel in list_files(repo, CORPUS_DIR):
        if not rel.startswith(ENTRIES_DIR + "/"):
            continue
        if not rel.endswith(".yaml"):
            problems.append(f"{rel}: only <entryId>.yaml files belong under {ENTRIES_DIR}/")
            continue
        if rel.count("/") != ENTRIES_DIR.count("/") + 2:
            problems.append(f"{rel}: entries live at {ENTRIES_DIR}/<surface>/<entryId>.yaml")
            continue
        files += 1
        try:
            entry = load_yaml(os.path.join(repo, rel))
        except InputError as exc:
            problems.append(str(exc))
            continue
        problems.extend(lint_entry(entry, rel, repo))
        if isinstance(entry, dict) and isinstance(entry.get("entryId"), str):
            if entry["entryId"] in seen:
                problems.append(f"{rel}: entryId `{entry['entryId']}` is also used by {seen[entry['entryId']]}")
            seen[entry["entryId"]] = rel
        entries.append((rel, entry))
    if not files:  # fail closed: a moved folder must not pass as "clean"
        raise InputError(f"no entries found under {ENTRIES_DIR}/ in {repo}")
    return header, entries, problems


def check(repo):
    _, _, problems = load_corpus(repo)
    return sorted(set(problems + s10_findings(repo)))


def build_bundle(repo):
    """(entries bytes, manifest bytes). Only `published` entries; deterministic for a given tree."""
    header, entries, _ = load_corpus(repo)
    served = sorted((e for _, e in entries if isinstance(e, dict) and e.get("status") == "published"),
                    key=lambda e: e["entryId"])
    entries_bytes = canonical_json({"schema": ENTRIES_SCHEMA, "corpusId": header["corpusId"],
                                    "corpusVersion": header["corpusVersion"], "entries": served})
    manifest = {
        "schema": MANIFEST_SCHEMA,
        "corpusId": header["corpusId"],
        "corpusVersion": header["corpusVersion"],
        "entryCount": len(served),
        "entriesSha256": hashlib.sha256(entries_bytes).hexdigest(),
        "entries": [{
            "entryId": e["entryId"], "entryVersion": e["entryVersion"], "class": e["class"],
            "surface": e["surface"], "audience": sorted(e["audience"]), "locales": sorted(e["locales"]),
            "contentSha256": e["contentSha256"], "publishedAt": e["publishedAt"], "reviewBy": e["reviewBy"],
            "expiresAt": e.get("expiresAt"),
        } for e in served],
    }
    manifest["manifestSha256"] = hashlib.sha256(canonical_json(manifest)).hexdigest()
    return entries_bytes, canonical_json(manifest)


def verify_bundle(bundle_dir):
    """Problems for a bundle directory: what a consumer checks before serving (S-11, fail closed)."""
    try:
        with open(os.path.join(bundle_dir, "manifest.json"), "rb") as fh:
            manifest_bytes = fh.read()
        with open(os.path.join(bundle_dir, "entries.json"), "rb") as fh:
            entries_bytes = fh.read()
        manifest = json.loads(manifest_bytes)
        entries = json.loads(entries_bytes)
    except (OSError, ValueError) as exc:
        return [f"bundle unreadable: {exc}"]
    p = []
    if not isinstance(manifest, dict) or manifest.get("schema") != MANIFEST_SCHEMA:
        return [f"manifest schema is not {MANIFEST_SCHEMA}"]
    claimed = manifest.get("manifestSha256")
    body = {k: v for k, v in manifest.items() if k != "manifestSha256"}
    if claimed != hashlib.sha256(canonical_json(body)).hexdigest():
        p.append("manifestSha256 does not match the manifest")
    if manifest.get("entriesSha256") != hashlib.sha256(entries_bytes).hexdigest():
        p.append("entriesSha256 does not match entries.json")
    served = entries.get("entries") if isinstance(entries, dict) else None
    if not isinstance(served, list) or len(served) != manifest.get("entryCount"):
        p.append("entryCount does not match entries.json")
    else:
        records = manifest.get("entries")
        records = records if isinstance(records, list) else []
        ids = [e.get("entryId") if isinstance(e, dict) else None for e in records]
        served_ids = [e.get("entryId") if isinstance(e, dict) else None for e in served]
        if len(set(ids)) != len(ids) or sorted(map(str, ids)) != sorted(map(str, served_ids)):
            p.append("manifest entries do not match entries.json one to one")
        listed = {e.get("entryId"): e.get("contentSha256") for e in records if isinstance(e, dict)}
        for entry in served:
            if not isinstance(entry, dict) or entry.get("status") != "published":
                p.append("entries.json holds an entry that is not published")
            elif content_sha256(entry) != entry.get("contentSha256") or listed.get(entry["entryId"]) != entry["contentSha256"]:
                p.append(f"entry `{entry.get('entryId')}` does not match its contentSha256 or the manifest")
    return p


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check").add_argument("--repo", required=True)
    b = sub.add_parser("bundle")
    b.add_argument("--repo", required=True)
    b.add_argument("--out", required=True)
    sub.add_parser("verify").add_argument("--bundle", required=True)
    h = sub.add_parser("hash")
    h.add_argument("--repo", required=True)
    h.add_argument("entry")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "verify":
            problems = verify_bundle(args.bundle)
            for problem in problems:
                print(f"::error::help corpus bundle {problem}")
            print("help corpus bundle: OK" if not problems else "help corpus bundle: REJECTED (fail closed)")
            return 1 if problems else 0
        if args.cmd == "hash":
            print(content_sha256(load_yaml(args.entry)))
            return 0
        repo = os.path.abspath(args.repo)
        problems = check(repo)
        for problem in problems:
            print(f"::error::help corpus {problem}")
        if problems:
            return 1
        if args.cmd == "bundle":
            entries_bytes, manifest_bytes = build_bundle(repo)
            os.makedirs(args.out, exist_ok=True)
            for name, data in (("entries.json", entries_bytes), ("manifest.json", manifest_bytes)):
                with open(os.path.join(args.out, name), "wb") as fh:
                    fh.write(data)
            print(f"help corpus bundle: wrote {args.out}/manifest.json "
                  f"({json.loads(manifest_bytes)['entryCount']} published entries)")
        else:
            print("help corpus: OK (schema, S-4/S-5/S-7/S-8 lint and S-10 secret scan)")
        return 0
    except InputError as exc:
        print(f"::error::help corpus: unreadable input: {exc}")
        return 2


if __name__ == "__main__":
    sys.exit(main())
