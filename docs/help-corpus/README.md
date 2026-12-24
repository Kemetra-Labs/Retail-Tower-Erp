# Official help and runbook corpus

This folder is the one versioned source of help content for the Retail Tower assistants and help
screens: the POS help viewer (cashier S03), the Admin Console help surface (manager S12) and
Backend-Core AI grounding. The contract is Confluence page 87916546, *RT-1529 Official Versioned
Help/Runbook Corpus Contract v1.1* (owner-ratified 2026-11-20). This folder is its HC-1 foundation
(RT-1647): layout, entry schema, lint, secret scan and bundle manifest. It holds first drafts of the cashier entries (RTV-72) and no published entry yet.
Real entries arrive with HC-2 (cashier) and HC-3 (manager).

The corpus is content, not authorization. An audience tag or approval note never grants a role, a
store scope or an approval (RT-1529 §6 P-1). Every consumer checks the caller on its own.

## Layout

```
docs/help-corpus/
  corpus.yaml                          corpusId and corpusVersion (MAJOR.MINOR.PATCH)
  entries/<surface>/<entryId>.yaml     one entry per file; surface is pos or admin_console
```

`entries/pos/cashier.discount.manager-approval.yaml` is the illustrative entry from the contract. It
has `status: sample`, so it is never bundled or served.

## Commands

The lint runs in CI in the `boundary-check` job on every pull request (it always runs, so a change
under this folder is always checked). Run it locally from the repository root:

```bash
python .github/scripts/help_corpus.py check  --repo .                    # lint and secret scan
python .github/scripts/help_corpus.py hash   --repo . <entry.yaml>       # the contentSha256 to write
python .github/scripts/help_corpus.py bundle --repo . --out <dir>        # entries.json + manifest.json
python .github/scripts/help_corpus.py verify --bundle <dir>              # what a consumer checks
python -m unittest discover -s .github/scripts -p 'test_help_corpus.py' -v
```

It needs PyYAML (`tools/project-graph/requirements.txt`) and Python 3.

## Entry fields (contract §5)

| Field | Rule |
|---|---|
| `entryId` | Lowercase words joined by `.` or `-`; the file name is `<entryId>.yaml`; unique in the corpus |
| `entryVersion` | Integer; `0` only for `status: sample` |
| `status` | `draft`, `in_review`, `approved`, `published`, `superseded`, `withdrawn` or `sample`. Only `published` is bundled |
| `contentSha256` | sha256 of the canonical JSON of the entry without this field. Use the `hash` command after every edit |
| `class` | `ordinary` or `critical` (§8.1). Money, approval, cash, returns, discounts, shift close, payment-unknown, pairing, sync or security is `critical`. When in doubt, `critical` |
| `surface` | `pos` or `admin_console`, and the entry sits in that folder |
| `audience` | POS: `cashier`, `store_manager`, `tenant_admin`, `owner`. Console: the same without `cashier`. No `store_staff` (they are cashiers) and no `platform_admin` (§6.1, D-c) |
| `approval` | `{required, approverRoles, when}`. See S-5 below |
| `permissionCodes` | Optional list of capability codes such as `sales.void:perform` |
| `applicability` | `{appVersionRange, conditions[]}` |
| `locales` | `ar` and `en` required, `ar-EG` optional overlay; Gulf overlays deferred (D-d). Each has `title` and `steps`, plus `summary`, `permissionNote`, `reviewedBy`, `reviewedOn` |
| `sourceRefs` | Repository paths the entry derives from, optional `:line-line`; each path must exist |
| `verifiedAgainst` | `{product, build, date}`; `product` is `pos`, `admin_console` or `backend_core` |
| `publishedAt`, `reviewBy`, `expiresAt` | ISO dates. `critical` entries need `expiresAt`; `ordinary` entries have none (they get a stale banner after `reviewBy`) |
| `owner`, `verifier` | Roles or people; they must differ once an entry is approved |

A `[bracketed placeholder]` is accepted for `appVersionRange`, `build` and the dates only while an
entry is `sample`, `draft` or `in_review`. From `approved` on, the lint also requires per-locale
`summary`, `reviewedBy` and `reviewedOn`, a real build and dates.

## Safety rules the lint enforces (contract §7)

| Rule | What fails |
|---|---|
| S-4 no hidden admin, debug or credential steps | Environment variable names, IPC or bridge names, command-line tools, DevTools or the command prompt, registry or config-file edits, tokens, keys or passwords, in English or Arabic |
| S-5 no approval bypass | `approval.required: true` with no roles or no `when`; a step that mentions an approval (approve, override, موافقة, اعتماد, رمز المدير…) that is not written as `{text: ..., gate: approval}`; a gated step when `approval.required` is false; an approval entry that is not `critical` or that has no `permissionNote` once approved |
| S-7 no medical or drug advice | Dose, prescription, side effects, diagnosis, drug substitution, in English or Arabic |
| S-8 no ERPNext/Frappe steps | ERPNext, Frappe, bench, DocType, Sales Invoice, Journal Entry, Stock Entry, POS Invoice |
| S-10 no secrets | Any file in this folder holding an AWS key id (`aws-id`), a PEM private key block (`pem-block`), a GitHub, Anthropic/OpenAI or Slack token (`github`, `llm-provider`, `slack`), a JWT (`jwt`) or an assigned password, key or token (`assignment`). The finding names the file, line and pattern, never the value; S-4 findings likewise give the character position, not the text. The root gitleaks job scans the whole history as well |
| S-11 integrity | `verify` recomputes `manifestSha256`, `entriesSha256` and every `contentSha256`; any mismatch rejects the bundle (fail closed) |

The lint also rejects YAML anchors, aliases and duplicate keys, and keeps dates as strings.

## Bundle and manifest

`bundle` lints first and refuses a failing corpus. It writes `entries.json` (the published entries)
and `manifest.json` (corpus id and version, entry count, per-entry id, version, class, surface,
audience, locales, contentSha256 and dates, `entriesSha256` and `manifestSha256`). Both are canonical
JSON (sorted keys, no timestamps), so the same commit always gives the same bytes. A consumer pins the
`manifestSha256` it was built with and runs the `verify` checks before serving.

## Review (contract §4 and D-f)

A change here is a pull request to `main`, reviewed by the content owner, the domain verifier who
checked each step against a named build, the W8 safety reviewer and a native reviewer for each locale;
every `critical` entry and the first release also need owner approval. An agent never approves an
entry it wrote. `CODEOWNERS` routes this folder to the owner until named reviewers exist (advisory,
like the rest of `CODEOWNERS`).
