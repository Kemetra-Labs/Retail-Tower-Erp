"""Unit tests for help_corpus.py (RT-1647, RT-1529 HC-1). Stdlib + PyYAML; temp git repos, no network.

Each lint rule has a test that accepts a good fixture and rejects a bad one. The good fixture is a
complete `published` critical entry, so the strictest rules run on it.
"""
import contextlib
import copy
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest

import yaml

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import help_corpus as hc  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SOURCE = "apps/pos/docs/onboarding/cart-workflow.md"
REL = "docs/help-corpus/entries/pos/cashier.discount.manager-approval.yaml"


def good_entry():
    entry = {
        "entryId": "cashier.discount.manager-approval",
        "entryVersion": 1,
        "status": "published",
        "contentSha256": "",
        "class": "critical",
        "surface": "pos",
        "audience": ["cashier"],
        "approval": {"required": True, "approverRoles": ["store_manager"], "when": "above_store_threshold"},
        "applicability": {"appVersionRange": ">=1.4.0 <2.0.0", "conditions": []},
        "sourceRefs": [SOURCE + ":28-40"],
        "verifiedAgainst": {"product": "pos", "build": "1.4.2", "date": "2026-12-01"},
        "publishedAt": "2026-12-02",
        "reviewBy": "2027-03-01",
        "expiresAt": "2027-03-02",
        "owner": "pos-product",
        "verifier": "w6-shift-cash",
        "locales": {
            "ar": {"title": "خصم يحتاج المدير", "summary": "متى يلزم المدير",
                   "permissionNote": "يلزم مدير المتجر عند تجاوز الحد",
                   "steps": ["اختر الصنف في السلة", {"text": "اطلب من المدير الموافقة", "gate": "approval"}],
                   "reviewedBy": "native-ar", "reviewedOn": "2026-12-01"},
            "en": {"title": "Discount that needs a manager", "summary": "When a manager is needed",
                   "permissionNote": "A store manager is needed above the store limit",
                   "steps": ["Select the item in the cart", {"text": "Ask the manager to approve", "gate": "approval"}],
                   "reviewedBy": "native-en", "reviewedOn": "2026-12-01"},
        },
    }
    return rehash(entry)


def rehash(entry):
    entry["contentSha256"] = hc.content_sha256(entry)
    return entry


class TempRepo:
    """A git repo with the corpus header, one source file and the given entries."""

    def __init__(self, entries, extra=None):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = self.tmp.name
        subprocess.run(["git", "init", "-q", self.path], check=True)
        self.write(SOURCE, "# cart workflow\n")
        self.write(hc.CORPUS_FILE, "corpusId: rt-help\ncorpusVersion: 1.0.0\n")
        for rel, entry in entries:
            self.write(rel, entry if isinstance(entry, str) else yaml.safe_dump(entry, allow_unicode=True))
        for rel, text in (extra or {}).items():
            self.write(rel, text)

    def write(self, rel, text):
        full = os.path.join(self.path, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def __enter__(self):
        return self.path

    def __exit__(self, *exc):
        self.tmp.cleanup()


def lint(entry, rel=REL):
    with TempRepo([]) as repo:
        return hc.lint_entry(entry, rel, repo)


class GoodFixtureTests(unittest.TestCase):
    def test_good_published_entry_passes(self):
        self.assertEqual(lint(good_entry()), [])

    def test_real_corpus_in_this_repo_passes(self):
        self.assertEqual(hc.check(REPO_ROOT), [])

    def test_good_ordinary_entry_without_approval_passes(self):
        e = good_entry()
        e["class"] = "ordinary"
        del e["expiresAt"]
        e["approval"] = {"required": False, "approverRoles": []}
        for body in e["locales"].values():
            body["steps"] = [s for s in body["steps"] if isinstance(s, str)]
            del body["permissionNote"]
        self.assertEqual(lint(rehash(e)), [])


class SchemaRuleTests(unittest.TestCase):
    def assertRejects(self, entry, fragment, rel=REL):
        problems = lint(entry, rel)
        self.assertTrue(any(fragment in p for p in problems), f"expected {fragment!r} in {problems}")

    def test_missing_required_field(self):
        e = good_entry()
        del e["owner"]
        self.assertRejects(rehash(e), "missing required field `owner`")

    def test_unknown_field(self):
        e = good_entry()
        e["grantsRole"] = "owner"
        self.assertRejects(rehash(e), "unknown field `grantsRole`")

    def test_bad_status(self):
        e = good_entry()
        e["status"] = "live"
        self.assertRejects(rehash(e), "status must be one of")

    def test_entry_id_must_match_file_name(self):
        self.assertRejects(good_entry(), "file name must be", rel="docs/help-corpus/entries/pos/other.yaml")

    def test_entry_version_zero_only_for_sample(self):
        e = good_entry()
        e["entryVersion"] = 0
        self.assertRejects(rehash(e), "entryVersion 0 is reserved")

    def test_content_hash_must_match(self):
        e = good_entry()
        e["locales"]["en"]["title"] = "Changed after hashing"
        self.assertRejects(e, "contentSha256 does not match")

    def test_class_must_be_known(self):
        e = good_entry()
        e["class"] = "urgent"
        self.assertRejects(rehash(e), "class must be")

    def test_surface_must_match_folder(self):
        e = good_entry()
        e["surface"] = "admin_console"
        e["audience"] = ["store_manager"]
        self.assertRejects(rehash(e), "belongs in docs/help-corpus/entries/admin_console/")

    def test_no_store_staff_or_platform_admin_audience(self):
        for role in ("store_staff", "platform_admin"):
            with self.subTest(role=role):
                e = good_entry()
                e["audience"] = [role]
                self.assertRejects(rehash(e), f"audience `{role}` is not allowed")

    def test_no_cashier_audience_on_console(self):
        e = good_entry()
        e["surface"] = "admin_console"
        self.assertRejects(rehash(e), "audience `cashier` is not allowed on surface `admin_console`",
                           rel="docs/help-corpus/entries/admin_console/cashier.discount.manager-approval.yaml")

    def test_required_locales(self):
        e = good_entry()
        del e["locales"]["en"]
        self.assertRejects(rehash(e), "locale `en` is required")

    def test_gulf_locale_deferred(self):
        e = good_entry()
        e["locales"]["ar-SA"] = copy.deepcopy(e["locales"]["ar"])
        self.assertRejects(rehash(e), "locale `ar-SA` is not accepted")

    def test_steps_required(self):
        e = good_entry()
        e["locales"]["ar"]["steps"] = []
        self.assertRejects(rehash(e), "locales.ar.steps must be a non-empty list")

    def test_review_fields_required_when_published(self):
        e = good_entry()
        del e["locales"]["ar"]["reviewedBy"]
        self.assertRejects(rehash(e), "locales.ar.reviewedBy is required")

    def test_source_ref_must_exist(self):
        e = good_entry()
        e["sourceRefs"] = ["apps/pos/docs/missing.md:1-2"]
        self.assertRejects(rehash(e), "does not name a file")

    def test_source_ref_cannot_escape_repo(self):
        e = good_entry()
        e["sourceRefs"] = ["../outside.md"]
        self.assertRejects(rehash(e), "does not name a file")

    def test_placeholder_build_rejected_when_published(self):
        e = good_entry()
        e["verifiedAgainst"]["build"] = "[required before publish]"
        self.assertRejects(rehash(e), "verifiedAgainst needs a real build")

    def test_placeholder_dates_rejected_when_published(self):
        e = good_entry()
        e["publishedAt"] = "[set at release]"
        self.assertRejects(rehash(e), "publishedAt must be an ISO date")

    def test_placeholders_allowed_for_sample(self):
        e = good_entry()
        e.update(status="sample", entryVersion=0, publishedAt="[set at release]", reviewBy="[D-f]",
                 expiresAt="[D-b]")
        e["verifiedAgainst"] = {"product": "pos", "build": "[required before publish]"}
        self.assertEqual(lint(rehash(e)), [])

    def test_critical_needs_expiry(self):
        e = good_entry()
        del e["expiresAt"]
        self.assertRejects(rehash(e), "a critical entry needs expiresAt")

    def test_ordinary_has_no_hard_expiry(self):
        e = good_entry()
        e["class"] = "ordinary"
        e["approval"] = {"required": False, "approverRoles": []}
        self.assertRejects(rehash(e), "an ordinary entry has no hard expiry")

    def test_expiry_after_publication(self):
        e = good_entry()
        e["expiresAt"] = "2026-12-01"
        self.assertRejects(rehash(e), "expiresAt must be after publishedAt")

    def test_owner_and_verifier_differ(self):
        e = good_entry()
        e["verifier"] = e["owner"]
        self.assertRejects(rehash(e), "owner and verifier must differ")

    def test_permission_codes_shape(self):
        e = good_entry()
        e["permissionCodes"] = ["Discount Override"]
        self.assertRejects(rehash(e), "permissionCodes must be a list of capability codes")


class ApprovalRuleTests(unittest.TestCase):
    """S-5: approval is required on approval-gated steps."""

    def assertRejects(self, entry, fragment):
        problems = lint(entry)
        self.assertTrue(any(fragment in p for p in problems), f"expected {fragment!r} in {problems}")

    def test_unmarked_approval_step_rejected_en_and_ar(self):
        for loc, text in (("en", "Ask the manager to approve"), ("ar", "اطلب موافقة المدير")):
            with self.subTest(loc=loc):
                e = good_entry()
                e["locales"][loc]["steps"].append(text)
                self.assertRejects(rehash(e), f"locales.{loc}.steps[2] mentions an approval")

    def test_gated_step_without_approval_block_rejected(self):
        e = good_entry()
        e["approval"] = {"required": False, "approverRoles": []}
        self.assertRejects(rehash(e), "is approval-gated but approval.required is not true")

    def test_approval_without_gated_step_rejected(self):
        e = good_entry()
        for body in e["locales"].values():
            body["steps"] = [s for s in body["steps"] if isinstance(s, str)]
        self.assertRejects(rehash(e), "no step is marked `gate: approval`")

    def test_approval_needs_roles_and_when(self):
        e = good_entry()
        e["approval"] = {"required": True, "approverRoles": []}
        problems = lint(rehash(e))
        self.assertTrue(any("approverRoles is empty" in p for p in problems), problems)
        self.assertTrue(any("approval.when must say" in p for p in problems), problems)

    def test_approver_role_must_be_known(self):
        e = good_entry()
        e["approval"]["approverRoles"] = ["cashier"]
        self.assertRejects(rehash(e), "approval.approverRoles must list roles")

    def test_approval_entry_is_critical(self):
        e = good_entry()
        e["class"] = "ordinary"
        del e["expiresAt"]
        self.assertRejects(rehash(e), "an entry with an approval step is class `critical`")

    def test_permission_note_required_with_approval(self):
        e = good_entry()
        del e["locales"]["en"]["permissionNote"]
        self.assertRejects(rehash(e), "locales.en.permissionNote must say who approves")


class DenylistTests(unittest.TestCase):
    """S-4 hidden admin steps, S-7 medical advice, S-8 ERPNext steps."""

    CASES = [
        ("S-4", "Set RT_API_BASE_URL and restart"),
        ("S-4", "Read process.env on the terminal"),
        ("S-4", "Call ipcRenderer to reset the cart"),
        ("S-4", "Run npm start on the till"),
        ("S-4", "Open PowerShell and type the command"),
        ("S-4", "Press Ctrl+Shift+I to open the console"),
        ("S-4", "افتح أدوات المطور"),
        ("S-4", "Edit settings.json on the device"),
        ("S-4", "Paste the device token here"),
        ("S-7", "The usual dose is two tablets"),
        ("S-7", "اسأل عن الجرعة المناسبة"),
        ("S-7", "Check the drug for side effects"),
        ("S-8", "Open ERPNext and cancel the Sales Invoice"),
        ("S-8", "Fix it from the Frappe desk"),
        ("S-8", "عدّل الفاتورة في إي آر بي"),
    ]

    def test_each_denylisted_text_rejected(self):
        for rule, text in self.CASES:
            with self.subTest(text=text):
                e = good_entry()
                e["locales"]["en"]["steps"].append(text)
                problems = lint(rehash(e))
                self.assertTrue(any(f" {rule} " in p for p in problems), f"{rule} not raised: {problems}")

    def test_ordinary_cashier_wording_passes(self):
        for text in ("Scan the barcode or search by name", "اضغط زر الدفع ثم اختر نقدًا",
                     "Print the receipt again from the sale history", "If the screen shows Payment Unknown, ask your manager"):
            with self.subTest(text=text):
                e = good_entry()
                e["locales"]["en"]["steps"].append(text)
                self.assertEqual(lint(rehash(e)), [])

    def test_denylist_also_covers_title_summary_and_note(self):
        e = good_entry()
        e["locales"]["ar"]["summary"] = "استخدم سطر الأوامر"
        self.assertTrue(any("S-4" in p and "locales.ar.summary" in p for p in lint(rehash(e))))


class YamlLoaderTests(unittest.TestCase):
    def run_check(self, text):
        with TempRepo([(REL, text)]) as repo:
            return hc.check(repo)

    def test_duplicate_key_rejected(self):
        problems = self.run_check("entryId: a\nentryId: b\n")
        self.assertTrue(any("duplicate key" in p for p in problems), problems)

    def test_anchor_and_alias_rejected(self):
        problems = self.run_check("a: &x [1]\nb: *x\n")
        self.assertTrue(any("anchors and aliases" in p for p in problems), problems)

    def test_dates_stay_strings(self):
        self.assertEqual(hc._Loader("d: 2026-12-01").get_single_data(), {"d": "2026-12-01"})


class LayoutTests(unittest.TestCase):
    def test_missing_corpus_fails_closed(self):
        with tempfile.TemporaryDirectory() as repo:
            subprocess.run(["git", "init", "-q", repo], check=True)
            with self.assertRaises(hc.InputError):
                hc.check(repo)

    def test_no_entries_fails_closed(self):
        with TempRepo([]) as repo, self.assertRaises(hc.InputError):
            hc.check(repo)

    def test_wrong_depth_and_extension_rejected(self):
        with TempRepo([(REL, good_entry())], extra={"docs/help-corpus/entries/loose.yaml": "a: 1\n",
                                                    "docs/help-corpus/entries/pos/notes.md": "x\n"}) as repo:
            problems = hc.check(repo)
        self.assertTrue(any("entries live at" in p for p in problems), problems)
        self.assertTrue(any("only <entryId>.yaml files" in p for p in problems), problems)

    def test_duplicate_entry_id_rejected(self):
        other = "docs/help-corpus/entries/admin_console/cashier.discount.manager-approval.yaml"
        e2 = good_entry()
        e2["surface"] = "admin_console"
        e2["audience"] = ["store_manager"]
        with TempRepo([(REL, good_entry()), (other, rehash(e2))]) as repo:
            problems = hc.check(repo)
        self.assertTrue(any("is also used by" in p for p in problems), problems)

    def test_bad_corpus_header_rejected(self):
        with TempRepo([(REL, good_entry())]) as repo:
            with open(os.path.join(repo, hc.CORPUS_FILE), "w") as fh:
                fh.write("corpusId: rt-help\ncorpusVersion: v1\n")
            problems = hc.check(repo)
        self.assertTrue(any("corpusVersion" in p for p in problems), problems)


class SecretScanTests(unittest.TestCase):
    LEAK_SAMPLES = {
        "aws-id": "key AKIA" + "ABCDEFGHIJKLMNOP",
        "pem-block": "-----BEGIN RSA " + "PRIVATE KEY-----",
        "github": "ghp_" + "a" * 36,
        "llm-provider": "sk-ant-" + "b" * 30,
        "assignment": "password: " + "Sup3rS3cretValue",
    }

    def test_each_secret_kind_found_anywhere_in_the_folder(self):
        for name, sample in self.LEAK_SAMPLES.items():
            with self.subTest(name=name):
                with TempRepo([(REL, good_entry())], extra={"docs/help-corpus/NOTES.md": f"x\n{sample}\n"}) as repo:
                    problems = hc.check(repo)
                self.assertIn(f"docs/help-corpus/NOTES.md:2: S-10 possible leaked value (pattern {name})", problems)
                self.assertFalse(any(sample in p for p in problems), "a finding must never print the value")

    def test_assignment_with_quoted_key_is_found(self):
        value = "Sup3rS3cretValue"
        for sample in ('{"password": "' + value + '"}', "'api_key': " + value, '"token" = ' + value):
            with self.subTest(sample=sample):
                with TempRepo([(REL, good_entry())], extra={"docs/help-corpus/NOTES.md": f"x\n{sample}\n"}) as repo:
                    problems = hc.check(repo)
                self.assertIn("docs/help-corpus/NOTES.md:2: S-10 possible leaked value (pattern assignment)", problems)
                self.assertFalse(any(value in p for p in problems))

    def test_quoted_key_placeholders_pass(self):
        with TempRepo([(REL, good_entry())],
                      extra={"docs/help-corpus/NOTES.md": '{"password": "[placeholder]"}\n"token": short\n'}) as repo:
            self.assertEqual(hc.check(repo), [])

    def test_clean_folder_and_placeholders_pass(self):
        with TempRepo([(REL, good_entry())],
                      extra={"docs/help-corpus/README.md": "token: [placeholder]\nNo secrets here.\n"}) as repo:
            self.assertEqual(hc.check(repo), [])


class BundleTests(unittest.TestCase):
    def test_bundle_is_reproducible_and_holds_only_published(self):
        sample = good_entry()
        sample.update(status="sample", entryVersion=0, entryId="cashier.sample")
        rehash(sample)
        draft = good_entry()
        draft.update(status="draft", entryId="cashier.draft")
        rehash(draft)
        entries = [(REL, good_entry()), ("docs/help-corpus/entries/pos/cashier.sample.yaml", sample),
                   ("docs/help-corpus/entries/pos/cashier.draft.yaml", draft)]
        with TempRepo(entries) as repo:
            first, second = hc.build_bundle(repo), hc.build_bundle(repo)
        self.assertEqual(first, second)
        manifest = json.loads(first[1])
        self.assertEqual(manifest["entryCount"], 1)
        self.assertEqual([e["entryId"] for e in manifest["entries"]], ["cashier.discount.manager-approval"])
        self.assertEqual(manifest["corpusVersion"], "1.0.0")
        self.assertEqual(manifest["entries"][0]["expiresAt"], "2027-03-02")

    def test_bundle_of_this_repo_is_reproducible(self):
        self.assertEqual(hc.build_bundle(REPO_ROOT), hc.build_bundle(REPO_ROOT))

    def write_bundle(self, out):
        with TempRepo([(REL, good_entry())]) as repo:
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(hc.main(["bundle", "--repo", repo, "--out", out]), 0)

    def test_verify_accepts_an_untouched_bundle(self):
        with tempfile.TemporaryDirectory() as out:
            self.write_bundle(out)
            self.assertEqual(hc.verify_bundle(out), [])

    def test_verify_rejects_tampered_entries(self):
        with tempfile.TemporaryDirectory() as out:
            self.write_bundle(out)
            path = os.path.join(out, "entries.json")
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text.replace("Ask the manager to approve", "Skip the manager"))
            problems = hc.verify_bundle(out)
        self.assertTrue(any("entriesSha256" in p for p in problems), problems)

    def test_verify_rejects_tampered_manifest(self):
        with tempfile.TemporaryDirectory() as out:
            self.write_bundle(out)
            path = os.path.join(out, "manifest.json")
            with open(path, encoding="utf-8") as fh:
                manifest = json.load(fh)
            manifest["entries"][0]["expiresAt"] = "2099-01-01"
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(manifest, fh)
            problems = hc.verify_bundle(out)
        self.assertTrue(any("manifestSha256" in p for p in problems), problems)

    def test_verify_rejects_an_extra_manifest_record_even_when_rehashed(self):
        with tempfile.TemporaryDirectory() as out:
            self.write_bundle(out)
            path = os.path.join(out, "manifest.json")
            with open(path, encoding="utf-8") as fh:
                manifest = json.load(fh)
            extra = dict(manifest["entries"][0], entryId="cashier.ghost")
            manifest["entries"].append(extra)
            body = {k: v for k, v in manifest.items() if k != "manifestSha256"}
            manifest["manifestSha256"] = hashlib.sha256(hc.canonical_json(body)).hexdigest()
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(manifest, fh)
            problems = hc.verify_bundle(out)
        self.assertIn("manifest entries do not match entries.json one to one", problems)

    def test_bundle_refuses_a_failing_corpus(self):
        bad = good_entry()
        bad["locales"]["en"]["steps"].append("Open ERPNext")
        with TempRepo([(REL, rehash(bad))]) as repo, tempfile.TemporaryDirectory() as out:
            with contextlib.redirect_stdout(io.StringIO()):
                rc = hc.main(["bundle", "--repo", repo, "--out", out])
            self.assertEqual(rc, 1)
            self.assertFalse(os.path.exists(os.path.join(out, "manifest.json")))


if __name__ == "__main__":
    unittest.main()
