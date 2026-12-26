# Runbook — Pilot terminal provisioning and readiness check

How a **packaged** Windows POS terminal receives its runtime settings before a
real-money pilot, how to prove each terminal is ready, and how to roll a terminal
back so it cannot keep taking payments.

> **Authority.** Jira **RT-163** (Work Mode: Docs), from RT-160 **FU-2 / H-2**
> ([audit §9 / §11–§12](../design/vnext/13-pos-simplification-responsibility-audit.md)).
> It builds on RT-162 / owner decision **D-1**, which is already on `main`: **PAYMENTS
> is never on while SALE_FINALIZATION is off.** Baseline: `Kemetra/POS`
> `main@4881eb6`. Code is the source of truth. If this runbook and `main`
> disagree, `main` wins and the runbook is corrected.
>
> **Scope.** Packaged builds only (`npm run package:dir` → `POS Pulse.exe`). Dev and
> lab launches are covered only in §8, to keep them apart from pilot use.

---

## 1. How a packaged terminal receives its configuration

There are **two** runtime configuration channels (RT-1346, decision RT-1345 D1/D2):

1. **The process environment `POS Pulse.exe` inherits when it starts.** This is
   the channel for everything in §3. For the feature flags it is the override
   and kill-switch channel (below).
2. **The lane configuration baked into the build** (`dist/lane-config.json`,
   inside the signed, integrity-protected `app.asar`). It carries only the public
   values below, so a terminal installed from the downloaded installer works
   **without any Windows environment variable**. The environment still wins over
   it (§4).

| Baked field | Replaces this variable when the variable is unset | Validation of the baked value |
| :-- | :-- | :-- |
| `lane` (`lab`, `pilot`, `production`) | none (identifies the lane in the log) | one of the three |
| `apiBaseUrl` | `VITE_API_BASE_URL` | `https` URL, no credentials, query or fragment |
| `descopeProjectId` | `DESCOPE_PROJECT_ID` | Descope id shape, US region only |
| `updateOrigin` | `ELECTRON_UPDATE_FEED_URL` | `https` URL, no credentials, query or fragment |
| `updateChannel` | `POS_PULSE_UPDATE_CHANNEL` | `lab`, `canary` or `stable`; `lab` only with the `lab` lane |

The channel also selects the telemetry class and the channel the heartbeat reports, so a baked channel changes both exactly as the variable would; that is why a `pilot` or `production` file may not carry `lab`. The file holds **public, non-secret values only**. There is no field for a secret
and the build refuses a value that looks like one. It sits inside the asar, never
in `resources\`, because `resources\` is writable by the cashier on a per-user
install and a file there could redirect the API address. A build with **no
inputs writes no file**, and the terminal behaves exactly as described for the
environment alone. Nothing else is baked: `SENTRY_DSN`,
`OPERATOR_IDENTITY_PROVIDER` and every other variable stay environment-only.

**A pilot build carries its cashier profile (RT-1376).** The feature switches are not
baked as fields; the build derives the pilot profile from the baked `lane`. When the
baked `lane` is `pilot`, the four cashier switches `POS_PULSE_FEATURE_CART`,
`_PRODUCT_SEARCH`, `_PAYMENTS` and `_SALE_FINALIZATION` default to **on**, so a clean
install can sell with no Windows variable. Precedence for every switch, resolved in
one place (`resolveFeatureFlags`, `src/main/app/feature-flags.ts`):

1. **The environment**, when the variable is set to a non-blank value (it overrides
   the baked default, in either direction).
2. **The lane default:** on for the four cashier switches on a `pilot` lane, nothing
   for any other switch or lane.
3. **The switch's own default:** off unless set for every switch except `returns`,
   which is on unless set to a falsy value (RT-1180).

Any other lane (`lab`, `production`) or no baked file behaves exactly as §3 describes
(unset means off). The baked default covers the four cashier switches only. Sending
tender lines and the receipt snapshot to Backend-Core needs no variable on a build with
POS migration `0062`: the build records the capture instant once in its local database
(RT-1379); `POS_PULSE_FEATURE_SALE_TENDERS_SINCE` and `_RECEIPT_SINCE` only seed it (§3.2).

**Build-time inputs (stamp step, `apps/pos/scripts/stamp-lane-config.ts`).** Run as
part of `npm run build:main`, from dedicated variables that deliberately differ from
the runtime names (a developer machine that has `VITE_API_BASE_URL` set must never
bake it by accident):

| Build input | File field |
| :-- | :-- |
| `POS_LANE_CONFIG_LANE` | `lane` (required when any other input is set) |
| `POS_LANE_CONFIG_API_BASE_URL` | `apiBaseUrl` |
| `POS_LANE_CONFIG_DESCOPE_PROJECT_ID` | `descopeProjectId` |
| `POS_LANE_CONFIG_UPDATE_ORIGIN` | `updateOrigin` |
| `POS_LANE_CONFIG_UPDATE_CHANNEL` | `updateChannel` |

All blank means no file (and a stale `dist\lane-config.json` is removed). Any
other `POS_LANE_CONFIG_*` name, a missing lane, a wrong shape or a secret-looking
value **fails the build** with the input name (never its value). At start-up the
POS applies the same checks: a file that fails them is **refused entirely** (none of
it is applied), with one `lane_config.refused` log line naming the reason and the
field. The pilot release workflow (`release-pos-pilot.yml`, RT-1347) supplies these
inputs for the pilot lane only: `POS_LANE_CONFIG_LANE=pilot`, the API address and the
Descope project id from the repository variables `POS_PILOT_LANE_API_BASE_URL` and
`POS_PILOT_LANE_DESCOPE_PROJECT_ID` (public values; not committed), and an **empty**
update origin and channel (the pilot lane has no updater until RT-1345 D5 is approved).
The build job stops before installing anything if either variable is blank, the stamp
step refuses a malformed value, and `scripts/pilot/verify-pilot-lane-config.ts` then
reads `dist/lane-config.json` back out of the packaged `app.asar` and refuses anything
but lane `pilot` with both values present and no update origin or channel. The SHA-256
of that file is recorded in the release manifest (`lane_config.digest`). A pilot release
built from a `main` that includes RT-1347 therefore carries the file; one built before
it does not, and is still provisioned through the environment (§2 to §5).

| Surface | Packaged behaviour (verified at `main@4881eb6`; baked file added by RT-1346) |
| :-- | :-- |
| Main-process settings | Main is compiled with `tsc`, not Vite. It reads `process.env` directly (`src/main/index.ts`; flags in `src/main/app/feature-flags.ts`). The only values baked in at build time are the five lane fields above, read once at start-up (`src/main/config/lane-config.ts`). |
| `.env` file | **Not read by any build.** No `dotenv` or `--env-file` exists. `.env` is gitignored and not in `electron-builder.yml` `files`. A `.env` placed next to the exe does nothing. |
| Renderer | Gets settings only through the `app:config` bridge call (`window.api.appConfig()`), which main answers from its own `process.env` plus the baked lane (the resolved feature flags only, §1). No runtime `import.meta.env.VITE_*` value is inlined into the bundle, and the baked address, project id and update values never cross the bridge. |
| Installer / auto-update | The pilot build is now the pilot-signed installer (§5.0, `electron-builder.pilot.yml`); it ships no `app-update.yml`, so it does not self-update either. The older `package:dir` pilot artifact has no installer and no pinned publisher (`electron-builder.yml` targets `dir`), so `UpdateService` refuses it with `publisher_not_pinned` even when the variables below are set; only the lab installer build (`electron-builder.lab.yml`) can self-update today. The service reads its origin and channel from the process environment, then from the baked `updateOrigin` and `updateChannel` (§3.2, §4, `ELECTRON_UPDATE_FEED_URL`, `POS_PULSE_UPDATE_CHANNEL`); the pilot lane still ships no `app-update.yml` and so no updater. A per-launch override did **not** survive the installer relaunch in the RT-772 drill, so Machine scope is the chosen source; that it survives the relaunch is **expected, not yet proven** (RT-322 S-D lab drill). |
| In-app settings screen / DB | None for these settings. |
| Device credential | **Not** an environment value. Pairing stores the device token in the local DB, encrypted with Electron `safeStorage` (DPAPI). Never put it, or any credential, in the environment. |

When this matters:

- Feature flags are parsed at startup. The RT-162 D-1 check runs before the
  database opens. Flags are re-parsed for each `app:config` call, but **always
  from the process's own environment, which is frozen when the process starts.**
- **A registry or System-Properties change never reaches a POS that is already
  running.** It takes effect only for a `POS Pulse.exe` started *after* Windows
  has handed the new environment to the launching shell (§4).

## 2. Chosen pilot mechanism — Machine-scope Windows environment variables

**The pilot mechanism:** a Windows administrator sets the terminal's settings as
**Machine (system) environment variables**
(`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`), then
**reboots**. The cashier starts the POS from a plain shortcut that points straight
at `POS Pulse.exe` with **no arguments and no wrapper script**.

Why this one: it needs **no code, installer, or package change** (the RT-163
non-goal). Windows persists it across app restarts and reboots. Changing it needs
admin rights, which a standard cashier account does not have. It covers every
account that signs in on the terminal.

Rejected alternatives:

| Alternative | Why not for the pilot |
| :-- | :-- |
| User-scope env vars (`HKCU\Environment`) | Any cashier can edit their own without admin rights. They are per Windows account, so a second cashier account would start with a different profile. |
| Wrapper `.cmd` / `.ps1` launcher that sets vars and starts the exe | Bypassable. Starting the exe directly (Start menu, Explorer, a re-pinned taskbar icon) skips the wrapper. Edits to it are also untracked. |
| A `.env` file beside the exe | Not read by any build (§1). Supporting it would be a code change, outside this Docs task. |
| Settings baked in by an installer | When this was written no installer existed. The pilot-signed installer (§5.0) now bakes the lane fields (§1, RT-1347); the other settings in §3 still come from Machine scope. |

> **Owner note.** RT-160 FU-2 left the mechanism as an owner choice. This runbook
> records Machine scope as the recommended and documented path. If the owner picks
> another one, this runbook is revised before any terminal is provisioned.

## 3. Pilot settings

### 3.1 The pilot cashier profile (pinned)

Use the canonical values `1` and `0`. The parser accepts `1|true|yes|on`
(case-insensitive, trimmed) as on.

**On a pilot-lane build (a baked `lane` of `pilot`, §1), the four cashier variables
below are overrides and kill switches, not required settings (RT-1376).** Unset or
blank means **on**, `1` keeps it on, and an explicit `0|false|no|off` turns that
switch **off**: this is the support kill switch for one terminal. Any other value
fails closed (off). `VOUCHER_TENDER`, `CARD_TENDER`, `SHIFT_CASHUP` and `SALE_VOID`
stay off unless set, and `RETURNS` keeps its own default (on unless set to a falsy
value). The environment always wins over the baked default, so a stale variable set
by hand on an earlier build still applies: remove it, or set it to `1`, when the
terminal should follow the build.

**On every other build** (a `lab` or `production` lane, no baked file, or a build
made before RT-1376), the parser treats **anything other than the truthy values, or
unset, as off** (fail-closed) and the variables below are required settings.
Canonical values keep the readiness check unambiguous.

| Variable | Pilot value (required unless the build is a pilot lane, then optional; `0` is the kill switch) | Effect |
| :-- | :-- | :-- |
| `POS_PULSE_FEATURE_CART` | `1` | Live Sale cart |
| `POS_PULSE_FEATURE_PAYMENTS` | `1` | PaymentSurface at checkout (needs cart) |
| `POS_PULSE_FEATURE_SALE_FINALIZATION` | `1` | Sale row, receipt, sync outbox entry and Backend-Core capture |
| `POS_PULSE_FEATURE_PRODUCT_SEARCH` | `1` | Catalogue search and scan in the Sale screen (needs cart) |
| `POS_PULSE_FEATURE_VOUCHER_TENDER` | `0` | Voucher tile shown **disabled**. Vouchers are excluded from the pilot (RT-10 D2). |
| `POS_PULSE_FEATURE_CARD_TENDER` | `0` | «بطاقة» tile **not rendered**, and main refuses a card `tender.apply` (`card_tender_disabled`, audited). Card is excluded from the pilot (RT-536 D4, RT-700). |

**D-1 (RT-162): `PAYMENTS=1` with `SALE_FINALIZATION` not `1` is an invalid money
profile.** The POS refuses to start in that state. Main logs
`app:cashier_profile_refused` and shows «إعداد نقطة البيع غير صالح» («Invalid POS
setup»). The readiness check (§6) rejects the profile **before** anyone tries to
start the POS.

**Kill switches on a pilot-lane build.** Setting `POS_PULSE_FEATURE_CART`,
`_PRODUCT_SEARCH`, `_PAYMENTS` or `_SALE_FINALIZATION` to `0` turns that switch off on
this terminal only. Turning off `SALE_FINALIZATION` alone is refused by D-1, because
`PAYMENTS` is then on by default: the POS does not start. To stop taking payments, set
both `PAYMENTS` and `SALE_FINALIZATION` to `0` (§7 rollback).

### 3.2 Other runtime settings on a pilot terminal

| Variable | Pilot rule | Sensitivity |
| :-- | :-- | :-- |
| `VITE_API_BASE_URL` | **Required, unless the build bakes `apiBaseUrl` (§1).** The pilot Backend-Core base URL. Unset falls back to the non-routable `https://example.invalid`, so pairing, read-down and sync fail closed. | Not a secret, but environment endpoints are **not** published in the repo, Jira or screenshots. |
| `DESCOPE_PROJECT_ID` | **Required, unless the build bakes `descopeProjectId` (§1),** for manager/admin sign-in (Descope is the only identity provider, RT-945). Unset or malformed means sign-in refuses. Leave `OPERATOR_IDENTITY_PROVIDER` unset or `descope`; any other value refuses sign-in. | Not a secret (a public project id). Still kept out of the repo. |
| `SENTRY_DSN` | Optional. Unset means crash reporting is inert. | Treat as sensitive: never printed, pasted or screenshotted. |
| `POS_PULSE_FEATURE_SALE_VOID` | **Off (unset) until the Backend-Core void approval (RT-530, `sales.yaml` 1.8.0-draft, migration `0046_sale_void_approval`) is deployed.** Then `1` turns on «إلغاء بيع» (`/app/void`): a finalized sale is voided only the same business day, with another manager's RT-114 PIN (never the requester, never the sale's selling operator). The void is queued and sent under the requester's own operator envelope once the sale has synced and the requester is signed in online; Backend-Core may still refuse it, and a refusal stays visible until acknowledged. The terminal's clock and timezone must match the store's timezone (Backend-Core compares the sale's business day in the store timezone). | Not a secret. |
| `POS_PULSE_FEATURE_SHIFT_CASHUP` | **Off (unset) on every pilot terminal until the owner accepts the RT-17 evidence.** Then `1` turns on the shift cash-up: open a shift with a float, record pay-ins and pay-outs, close with a blind count. It needs Backend-Core `481eb26` or later with migration `0036_shift_cash_up` and both domain-grant scripts applied first (the Backend-Core deploy runbook, `deploy/README.md`). See §7 for the rule when a terminal is revoked, re-paired or moved. | Not a secret. |
| `POS_PULSE_FEATURE_SALE_TENDERS_SINCE` | **Normally unset: seed-only (RT-1379).** A build with POS migration `0062_sale_capture_cutover` records the tender and receipt capture instant **once**, in the local database, at its first start (paired or not): the later of the clock and the newest local sale + 1 ms. The log shows `sale_sync:capture_cutover_recorded` with `first_start`, and every sale finalized at or after that instant carries `tenders` (RT-79). If the clock was behind the newest local sale, the log also shows `sale_sync:capture_cutover_ahead_of_clock`: sales finalized before the clock catches up are sent without tenders and receipt, for good. If the log shows `sale_sync:capture_cutover_unrecorded` or `sale_sync:capture_cutover_missing_off`, that start sends no tenders and no receipt; the next start records the instant, so restart the POS and check for `capture_cutover_recorded`. This variable only **seeds** that first write: a valid explicit-zone ISO instant is stored as the same instant, never moved (`env_seed`). After the first write the stored value wins: a different value, or removing a seeded one, changes nothing and logs `sale_sync:capture_cutover_env_ignored`. Unparseable is ignored, with a warning. **On a terminal that already uses it, leave it set and unchanged until the new build has started once:** removed first, the build records a later instant, and a queued sale already sent with tenders would retry without them (a 409, dead-lettered). | Not a secret. |
| `POS_PULSE_FEATURE_SALE_RECEIPT_SINCE` | **Normally unset: seed-only (RT-1379),** exactly like `POS_PULSE_FEATURE_SALE_TENDERS_SINCE`. The stored receipt instant defaults to the tender instant, or later; a valid value seeds it as the same instant, even when earlier than the tender instant. Sales finalized at or after it send the optional `receipt` (sale number, terminal label, operator name, branch header, change given). A sale with a missing or oversized fact, or an operator name containing `@`, still syncs, without it. The same rule applies: on a terminal that already uses it, leave it unchanged until the new build has started once. Unparseable is ignored, with a warning. | Not a secret. |
| `POS_PULSE_FEATURE_SALE_TENDER_REFS_SINCE` | **Opt-in, normally unset: off until Backend-Core runs with `POS_SALE_TENDERS_SAME_METHOD_ENABLED` on (RT-360) and the Connector accepts same-method payment rows (RT-361).** A POS build with migration `0066_sale_tender_refs_cutover` (RT-363) records this capture instant **once**, in the local database, at the first start whose environment holds a valid explicit-zone ISO instant (no variable, or an invalid one, records nothing and the per-line body stays off; an invalid one logs `sale_sync:tender_refs_since_unparseable_refs_off`). The stored instant is the **later of the value, the clock and the newest local sale + 1 ms**, so it is never earlier than a sale that may already have been attempted; the log shows `sale_sync:tender_refs_cutover_recorded`. From then on every sale finalized at or after it (and past the tender instant above) sends one `tenders` entry per tender line, each with `tenderRef` and `sequence`; an earlier sale, or one frozen without line identities, keeps the merged body. **After the first write the stored value wins:** removing or losing the variable changes nothing; an equal or earlier value is already honoured; a later value, or an invalid one, is ignored and logs `sale_sync:tender_refs_env_ignored`. **Upgrading a terminal that already ran the RT-363 build of PR #785 with this variable set:** the first write moves the instant past the newest local sale, so a sale already sent per line and still retrying would retry as one entry per method (a 409, dead-lettered). Drain the outbox (no pending or retrying sale finalized after the old value) before starting the build with migration 0066, or unset the variable. There is no kill switch (the row is append-only): once recorded, turning the per-line body off is by hand, on a stopped terminal after the outbox has drained (the rollback note in the migration), and a record made while the Backend-Core flag is off makes every multi-line same-method sale get a 400 and be dead-lettered. If the log shows `sale_sync:tender_refs_cutover_unrecorded` or `sale_sync:tender_refs_cutover_read_failed_off`, that start runs with the per-line body off (body-stable); restart and check again. | Not a secret. |
| `ELECTRON_UPDATE_FEED_URL` | The update origin: an **`https://`** URL, supplied by the deployment owner. Unset or empty means updates are disabled (`update:disabled reason=no_origin`), which is the normal state for a terminal that does not self-update. A non-https or malformed value is refused (`origin_not_https`), never contacted. The origin confers no trust: authenticity is the publisher signature pinned in the build. Machine scope only (§4). | Not a secret, but environment endpoints are **not** published in the repo, Jira or screenshots. |
| `POS_PULSE_UPDATE_CHANNEL` | Exactly `lab`, `canary` or `stable`, set **once at provisioning** by the admin. Never cashier-editable (no UI, no renderer setter). Any other value, including a different case or stray whitespace, is refused (when an origin is set; with no origin the service reports `no_origin`); unset or empty means `stable`, so always set it explicitly on a terminal that has an origin. Machine scope only (§4). | Not a secret. |
| `POS_PULSE_RECEIPT_WEBSITE` | Optional. The website printed under the thank-you line of every sale receipt and its duplicates. Unset or blank prints no website. | Not a secret. |
| `POS_PULSE_SUPPORT_RESET_CASHIER_CLAIM_REFUSED` | **Support only, normally unset.** `1` re-queues, once per start, this terminal's sales dead-lettered as `cashier_claim_refused` (RT-225). See §7. Any other value does nothing. | Not a secret. |

**Backend precondition for the recorded capture instant (RT-1377 decision, Rule 4 and O-2).** A terminal on a build with migration `0062` sends `tenders` and the `receipt` snapshot without any variable, so the backend must be ready first:

- **Before promoting such a build to a lane,** the lane's Backend-Core must have `POS_SALE_TENDERS_ENABLED` on and must include RT-539 (receipt capture). When the lane's POS profile turns voucher on, it also needs `POS_SALE_VOUCHER_TENDER_ENABLED` and `POS_SALE_TENDERS_SAME_METHOD_ENABLED`.
- **One-way:** on a backend that serves such terminals, never turn `POS_SALE_TENDERS_ENABLED` off again. A backend that cannot take `tenders` or `receipt` answers 400, and the POS dead-letters every new sale.
- **Fresh state:** deleting the POS data folder (`%APPDATA%\pos-pulse`), or starting under another Windows user, behaves like a fresh install: a new instant is recorded and every sale from then on carries tenders and the receipt. Uninstalling and reinstalling keeps the data folder, and so the recorded instant.

### 3.3 Must be **unset** on a pilot terminal

| Variable | Why |
| :-- | :-- |
| `NODE_ENV` | `development` makes the packaged app load the renderer from `http://localhost:5173` and trust that origin for IPC. |
| `ELECTRON_RUN_AS_NODE` | Turns `POS Pulse.exe` into a plain Node runtime. |
| `POS_PULSE_DEV_*` | Ignored by the shipped app, including a renamed copy of the exe (RT-165 shipped-app guard, §11). Unset anyway, as hygiene. |

## 4. Source, precedence, ownership, persistence

**Precedence between channels (RT-1346, RT-1345 D2).** For each of the five
baked fields (§1) the POS uses the first source that has a value:

```text
process environment  >  baked lane-config.json  >  refuse (fail closed)
```

- A **non-blank** environment value always wins, **even when it is wrong**: a bad
  `DESCOPE_PROJECT_ID` is not silently replaced by the baked one, so a mistaken
  override stays visible. A blank value counts as unset.
- With neither source the behaviour is today's: the address falls back to the
  non-routable `https://example.invalid` (pairing and sync fail closed), a missing
  Descope id refuses sign-in, no update origin means updates stay disabled, and
  the channel defaults to `stable`.
- The baked file is **all or nothing**. A malformed file, an unknown field or a
  value that fails validation refuses the whole file (one `lane_config.refused`
  log line); nothing is partly applied and the terminal falls back to the
  environment alone.
- At start-up the main log records `lane_config.loaded` with the lane and, for each of
  the four settings, whether it came from `env`, `baked` or `none`. It never logs a value.

**What the cashier sees when a setting is missing (D4).** When, after this
resolution, the **server address** is missing or not a URL, or the **Descope project
id** is missing, malformed or regional, the manager sign-in screen shows an Arabic
message that names the problem («عنوان الخادم غير مضبوط» or «معرّف مشروع الهوية غير
مضبوط») and says the store administrator or Kemetra support fixes it, instead of the
generic credential refusal. Nothing is sent to the identity provider or Backend-Core
in that case. The main log carries `operator.sign_in.refused` with category
`server_address_unconfigured` or `identity_unconfigured` and stage `configuration`.
The pairing screen is unchanged: a missing address still shows its network error
there (the pairing change belongs to RT-1348).

**Precedence inside the environment channel.** Windows builds each logon session's environment from Machine
scope, then User scope; a User value **overrides** a Machine value with the same
name. Any process that starts the exe can override both for that one launch.

```text
launching process (wrapper / shell)  >  User (HKCU)  >  Machine (HKLM)  >  unset (= off; on for the four cashier switches on a pilot-lane build, §3.1)
```

Pilot rules that follow:

1. POS variables live **only** in Machine scope.
2. **User scope holds no `POS_PULSE_*` variable and no `ELECTRON_UPDATE_FEED_URL`**
   for any account that runs the POS. The readiness check fails if it finds one.
3. The POS is launched only from the plain shortcut. A wrapper, `--` switches
   (especially `--remote-debugging-port` or `--user-data-dir`; the packaged build
   refuses the debugging ones at startup since RT-164, §11) and launching from
   an admin's console are not allowed.

**Ownership.**

| Who | Owns |
| :-- | :-- |
| Pilot deployment owner (Retail Tower) | The approved profile for each terminal (this runbook) and the go/no-go decision |
| Store IT administrator (local admin on the terminal) | Setting and removing the Machine variables, rebooting, running the readiness check, recording sign-off |
| Release owner (Retail Tower) | The values stamped into a lane's build (RT-1347 supplies them from GitHub variables), never a secret. A wrong baked value is fixed by a new build, not on the terminal. |
| Cashier (standard Windows account, **not** a local admin) | Nothing in this runbook. Reports the refusal dialog if it ever appears. |

**Persistence.** Machine variables are stored in the registry. They survive POS
restarts and reboots, and Windows loads them into every new logon session. A
change reaches the POS only after the POS is **fully quit** and Windows has a
refreshed environment. The pilot rule is simple: **every change is followed by a
reboot, then the readiness check (§6).** This includes the update origin and
channel. Machine scope is expected to survive the installer's relaunch after an
update, but that is pending the RT-322 S-D lab drill. After the first update on a
terminal, check the main log for `update:disabled reason=no_origin`; if it
appears, the relaunch dropped the values.

## 5. Provisioning procedure (per terminal)

### 5.0 Get and verify the pilot build (RT-1006, RT-1290, RT-1294)

The pilot build is the **pilot-signed installer** `POS-Pulse-Setup-<X.Y.Z>.exe`
from a `pos-pilot/vX.Y.Z` release, signed with the private pilot certificate
`CN=Kemetra POS PILOT` (owner decision, RT-1006, 2026-11-19: locally signed,
local trust only). The approved pilot build is the one RT-1006 names:
`pos-pilot/v0.1.6` since 2026-11-26 (RT-1006 c19021). How the installer is
built and signed: [pilot-installer-signing.md](pilot-installer-signing.md).

Never put these on a pilot terminal:

- the unsigned `POS-Pulse-<X.Y.Z>-win-x64.zip` of a `pos/vX.Y.Z` release. It
  was the pilot hand-off before 2026-11-19 and is superseded;
- the lab installer `POS-Pulse-LAB-Setup-*.exe` (`LAB TEST` subject).

**Before installing: the device must be admitted.** Windows trusts the pilot
certificate only on a device where it was explicitly admitted. Admission is a
separate step that the owner approves per named device, recording who holds
local admin on it (RT-1290 P-6). Downloading does not grant it. Do not install
on a device that is not on the owner's admitted list. The admission procedure
and script: [pilot-installer-signing.md §7](pilot-installer-signing.md#7-admitting-a-pilot-device-rt-1611-rt-1290-p5).

**Get it from the Admin Console** (owner decision, RT-1006, 2026-11-26: the
Download POS page is how a pilot operator receives the build). Sign in as a
user of a pilot tenant, open **Devices → Download POS**, and note the
**Version**, **SHA-256** and **Expected publisher** the page shows. Select
**Download POS**. Each click creates a link that works for a few minutes. If
the page says no download is available, the tenant is not on the pilot
allowlist or no release is current: contact Kemetra, and do not take the file
from anywhere else.

**Verify the file** in the download folder, before running it:

```powershell
$exe = 'POS-Pulse-Setup-<X.Y.Z>.exe'
(Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()   # must equal the SHA-256 on the page
$sig = Get-AuthenticodeSignature $exe
$sig.Status                                            # Valid, on an admitted device
$sig.SignerCertificate.Subject                         # CN=Kemetra POS PILOT
```

The hash must equal the page's SHA-256, the status must be `Valid` and the
subject must be `CN=Kemetra POS PILOT`. On a device that was not admitted, the
status is not `Valid`: stop, the device is not ready. On any mismatch, delete
the file and contact Kemetra.

Optional extra check on a Kemetra machine with `gh` signed in. It proves the
file came from the pilot release workflow at that tag:

```powershell
gh attestation verify $exe --repo Kemetra-Labs/Retail-Tower-Erp `
  --signer-workflow Kemetra-Labs/Retail-Tower-Erp/.github/workflows/release-pos-pilot.yml `
  --source-ref refs/tags/pos-pilot/v<X.Y.Z>
```

**Install as the cashier.** The installer is per user (one-click, not
per-machine). Run it signed in as the **cashier's** Windows account, which is a
standard user (see the prerequisites below). By default it installs to
`%LOCALAPPDATA%\Programs\POS Pulse`. The SHA-256 of the installed
`POS Pulse.exe` is the **Build** recorded in §6.4.

- The installer carries its lane configuration (RT-1347): lane `pilot`, the
  pilot Backend-Core address and the Descope project id. §1 says which
  settings that covers and how the environment overrides them.
- It does **not** update itself. It ships no update configuration, and
  `UpdateService` refuses it with `publisher_not_pinned` (§1). A new version
  reaches a terminal by installing the new pilot installer over the old one,
  verified the same way, then the §6 readiness check.
- Supported Windows: Windows 10 22H2 x64 and Windows 11 x64.

Prerequisites: the pilot installer installed and verified (§5.0), terminal not yet
paired or already paired to the correct store, a separate local admin account,
**every cashier Windows account a standard user (not a local administrator)**,
and the pilot values from the deployment owner's secure channel (never from this
repo). A cashier account with admin rights can change Machine scope itself, which
removes the reason for choosing it. The §6.1 check fails on such an account.

1. Quit the POS and confirm no `POS Pulse` process is left running (Task
   Manager → Details).
2. Open **PowerShell as Administrator** and set the Machine variables. Replace
   every `<…>` placeholder; never paste real values into tickets or chat.

   ```powershell
   $machine = @{
     'POS_PULSE_FEATURE_CART'              = '1'
     'POS_PULSE_FEATURE_PAYMENTS'          = '1'
     'POS_PULSE_FEATURE_SALE_FINALIZATION' = '1'
     'POS_PULSE_FEATURE_PRODUCT_SEARCH'    = '1'
     'POS_PULSE_FEATURE_VOUCHER_TENDER'    = '0'
     'POS_PULSE_FEATURE_CARD_TENDER'       = '0'
     'VITE_API_BASE_URL'                   = '<pilot Backend-Core base URL>'
     'DESCOPE_PROJECT_ID'                  = '<pilot Descope project id>'
     # Only on a terminal that self-updates (RT-322): the https update origin and the channel, lab | canary | stable.
     'ELECTRON_UPDATE_FEED_URL'            = '<update origin, https>'
     'POS_PULSE_UPDATE_CHANNEL'            = '<lab|canary|stable>'
     # Optional, only when instructed: SENTRY_DSN, POS_PULSE_FEATURE_SALE_TENDERS_SINCE, POS_PULSE_FEATURE_SALE_RECEIPT_SINCE,
     # POS_PULSE_FEATURE_SALE_TENDER_REFS_SINCE, POS_PULSE_RECEIPT_WEBSITE
   }
   foreach ($k in $machine.Keys) { [Environment]::SetEnvironmentVariable($k, $machine[$k], 'Machine') }
   ```

   To **remove** a variable, pass `[NullString]::Value`, not `$null` or `''`.
   PowerShell turns `$null` into an empty string, which leaves an empty value
   behind instead of deleting the variable.

   ```powershell
   [Environment]::SetEnvironmentVariable('<NAME>', [NullString]::Value, 'Machine')
   ```

   **Terminal set up before RT-945 (Clerk retired):** remove the retired
   `CLERK_PUBLISHABLE_KEY` and any `OPERATOR_IDENTITY_PROVIDER` other than
   `descope`. A leftover `clerk` value refuses every manager/admin sign-in,
   even with `DESCOPE_PROJECT_ID` set. User scope belongs to whoever runs the
   command, so clean it in **two places**:

   - Machine scope, in this administrator PowerShell:

     ```powershell
     [Environment]::SetEnvironmentVariable('CLERK_PUBLISHABLE_KEY', [NullString]::Value, 'Machine')
     if ([Environment]::GetEnvironmentVariable('OPERATOR_IDENTITY_PROVIDER', 'Machine') -ne 'descope') {
       [Environment]::SetEnvironmentVariable('OPERATOR_IDENTITY_PROVIDER', [NullString]::Value, 'Machine')
     }
     ```

   - User scope, signed in as **each cashier account** in a normal (not
     elevated) PowerShell:

     ```powershell
     [Environment]::SetEnvironmentVariable('CLERK_PUBLISHABLE_KEY', [NullString]::Value, 'User')
     if ([Environment]::GetEnvironmentVariable('OPERATOR_IDENTITY_PROVIDER', 'User') -ne 'descope') {
       [Environment]::SetEnvironmentVariable('OPERATOR_IDENTITY_PROVIDER', [NullString]::Value, 'User')
     }
     ```

   The §6 readiness check, run as the cashier, fails if either scope still
   holds a retired value.

3. Create (or check) the cashier shortcut. **Target** is the full path to
   `POS Pulse.exe` with **nothing after it**; **Start in** is its folder.
4. **Reboot** the terminal.
5. Run the readiness check (§6) from the **cashier's** Windows account.

## 6. Readiness check (before every terminal takes real money)

Run it after initial provisioning, after **any** environment change, after a
build swap, and after a rollback (with the rollback profile). All three parts must
pass, and the result is recorded (§6.4).

### 6.1 Part A — environment check (cashier account, **not** elevated)

Sign in to Windows as the cashier, open a normal (non-admin) PowerShell window
from the Start menu, and paste the block below. It prints names and PASS/FAIL
only: URL, key and DSN values are never shown. The process scope it reads is the
environment a POS launched from the same session would receive.

> **Baked configuration (RT-1346).** This block checks the **environment channel**
> and still requires `VITE_API_BASE_URL` and `DESCOPE_PROJECT_ID` in Machine scope.
> It does not know about a baked `lane-config.json`: pilot releases built after
> RT-1347 carry one, and the readiness check for a baked build belongs to the
> verification RT-1349. Until then, a terminal that relies on a baked file is not
> checked by this block. That includes the feature switches: on a pilot-lane build
> they default on with no variable (§1, §3.1), but this block still expects each
> variable set in Machine scope and reports an unset one as FAIL.

```powershell
# RT-163 pilot readiness - environment check. Prints no secret values.
# Set $expectRollback = $true when verifying a rollback (runbook section 7).
# ASCII-only on purpose: works when pasted into Windows PowerShell 5.1 or PowerShell 7.
$expectRollback = $false
$expected = [ordered]@{
  POS_PULSE_FEATURE_CART              = -not $expectRollback
  POS_PULSE_FEATURE_PAYMENTS          = -not $expectRollback
  POS_PULSE_FEATURE_SALE_FINALIZATION = -not $expectRollback
  POS_PULSE_FEATURE_PRODUCT_SEARCH    = -not $expectRollback
  POS_PULSE_FEATURE_VOUCHER_TENDER    = $false
  POS_PULSE_FEATURE_CARD_TENDER       = $false
}
function On([string]$v) { $null -ne $v -and @('1','true','yes','on') -contains $v.Trim().ToLower() }
$fail = 0
function Check([bool]$ok, [string]$msg) { if ($ok) { "[PASS] $msg" } else { "[FAIL] $msg"; $script:fail++ } }
# S-1-5-32-544 = local Administrators. whoami lists it even for a non-elevated (UAC-filtered) admin.
# Full path so no other 'whoami' on PATH can answer; no output at all fails closed.
$groups = @(& "$env:SystemRoot\System32\whoami.exe" /groups 2>$null)
$isLocalAdmin = ($groups.Count -eq 0) -or [bool]($groups | Select-String 'S-1-5-32-544')
Check (-not $isLocalAdmin) 'this Windows account is a standard user (not a local administrator)'
foreach ($n in $expected.Keys) {
  $p = [Environment]::GetEnvironmentVariable($n, 'Process')
  $m = [Environment]::GetEnvironmentVariable($n, 'Machine')
  $want = $expected[$n]
  Check ((On $p) -eq $want) "$n effective = $(if (On $p) {'on'} else {'off'}) (expected $(if ($want) {'on'} else {'off'}))"
  Check ($p -eq $m) "$n effective value comes from Machine scope"
  Check ($m -eq $(if ($want) {'1'} else {'0'})) "$n Machine value is canonical ($(if ($want) {'1'} else {'0'}))"
}
$pay = On ([Environment]::GetEnvironmentVariable('POS_PULSE_FEATURE_PAYMENTS', 'Process'))
$fin = On ([Environment]::GetEnvironmentVariable('POS_PULSE_FEATURE_SALE_FINALIZATION', 'Process'))
Check (-not ($pay -and -not $fin)) 'D-1: PAYMENTS is not on while SALE_FINALIZATION is off'
$userPos = @((Get-Item 'HKCU:\Environment').Property | Where-Object { $_ -like 'POS_PULSE_*' })
Check ($userPos.Count -eq 0) "no POS_PULSE_* variable in User scope (found: $($userPos -join ', '))"
$runtimeUser = @((Get-Item 'HKCU:\Environment').Property |
  Where-Object { $_ -in @('VITE_API_BASE_URL', 'DESCOPE_PROJECT_ID') })
Check ($runtimeUser.Count -eq 0) "no API or Descope project override in User scope (found: $($runtimeUser -join ', '))"
foreach ($n in 'VITE_API_BASE_URL','DESCOPE_PROJECT_ID') {
  $m = [Environment]::GetEnvironmentVariable($n, 'Machine')
  $p = [Environment]::GetEnvironmentVariable($n, 'Process')
  Check (-not [string]::IsNullOrWhiteSpace($m)) "$n is set in Machine scope (value not shown)"
  Check ($p -ceq $m) "$n effective value comes from Machine scope (value not shown)"
}
# RT-945: Descope is the only provider; any other effective value refuses manager/admin sign-in.
# Check each scope too: a User-scope value can hide a stale Machine-scope one that other cashiers inherit.
foreach ($scope in 'Process','Machine','User') {
  $idp = [Environment]::GetEnvironmentVariable('OPERATOR_IDENTITY_PROVIDER', $scope)
  Check ([string]::IsNullOrWhiteSpace($idp) -or $idp.Trim() -eq 'descope') "OPERATOR_IDENTITY_PROVIDER ($scope) is unset or descope (found: $idp)"
}
# The same shape the POS accepts: P + 27 letters/digits, US region (a regional id, 32+ chars, is refused). Value not shown.
$dpid = [Environment]::GetEnvironmentVariable('DESCOPE_PROJECT_ID', 'Process')
Check ("$dpid".Trim() -cmatch '^P[A-Za-z0-9]{27,30}$') 'DESCOPE_PROJECT_ID is a well-formed US-region project id (value not shown)'
# RT-322 update origin and channel. Skip this block on a terminal that does not self-update
# (all four values empty); if any is set at any scope, every check must pass (process-only values fail). The origin value is never printed.
$userUpd = @((Get-Item 'HKCU:\Environment').Property | Where-Object { $_ -eq 'ELECTRON_UPDATE_FEED_URL' -or $_ -like 'POS_PULSE_UPDATE_*' })
Check ($userUpd.Count -eq 0) "no update origin/channel in User scope (found: $($userUpd -join ', '))"
$feedM = [Environment]::GetEnvironmentVariable('ELECTRON_UPDATE_FEED_URL', 'Machine')
$feedP = [Environment]::GetEnvironmentVariable('ELECTRON_UPDATE_FEED_URL', 'Process')
$chanM = [Environment]::GetEnvironmentVariable('POS_PULSE_UPDATE_CHANNEL', 'Machine')
$chanP = [Environment]::GetEnvironmentVariable('POS_PULSE_UPDATE_CHANNEL', 'Process')
if (-not [string]::IsNullOrEmpty($feedM + $chanM + $feedP + $chanP)) {
  $feedUri = $null
  $feedOk = [Uri]::TryCreate($feedM, [UriKind]::Absolute, [ref]$feedUri) -and $feedUri.Scheme -eq 'https'
  Check $feedOk 'ELECTRON_UPDATE_FEED_URL is an https URL in Machine scope (value not shown)'
  Check ($feedP -ceq $feedM) 'ELECTRON_UPDATE_FEED_URL effective value comes from Machine scope'
  Check (@('lab','canary','stable') -ccontains $chanM) 'POS_PULSE_UPDATE_CHANNEL is exactly lab, canary or stable in Machine scope'
  Check ($chanP -ceq $chanM) 'POS_PULSE_UPDATE_CHANNEL effective value comes from Machine scope'
}
foreach ($n in 'NODE_ENV','ELECTRON_RUN_AS_NODE') {
  Check ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($n, 'Process'))) "$n is unset"
}
$dev = @(Get-ChildItem Env: | Where-Object { $_.Name -like 'POS_PULSE_DEV_*' -and $_.Value -ne '' })
Check ($dev.Count -eq 0) 'no POS_PULSE_DEV_* variable set'
if ($fail -eq 0) { '[READY] environment check passed' } else { "[NOT READY] $fail check(s) failed - do not take payments" }
```

The HKCU (User scope) check reads the account that runs the check, so it must be run as, or also against, the account that runs the POS, not only the admin's own HKCU.

Any `[FAIL]` line means **not ready**. Fix the Machine values (§5), reboot, and run
the check again. A `[FAIL]` on "effective value comes from Machine scope" usually
means a User-scope override, or a change made without a reboot.

### 6.2 Part B — in-app check (no money moves)

Start the POS **from the cashier shortcut** and confirm:

1. The POS opens. **No** «إعداد نقطة البيع غير صالح» dialog appears. If the POS
   closes at once with **no** dialog, look in the main log for
   `app:debug_switch_refused`: the shortcut carries a debugging switch (§11).
   Fix the shortcut (Target = the exe path, nothing after it).
2. The terminal is paired to the intended store, and an operator can sign in.
3. The Sale screen shows the catalogue search/scan field, and a scanned or
   searched product can be added to the cart (CART + PRODUCT_SEARCH).
4. **Void the test cart while it is still being edited**, before handing it to
   payment. A cashier may do this. The cart never reaches payment and no money
   moves.

Never complete a settled test sale: it would create a durable Sale, a receipt, a
sync outbox entry and a Backend-Core capture with ERP posting.

PAYMENTS, SALE_FINALIZATION and VOUCHER_TENDER are proven by Part A, which reads
the same environment the POS receives. D-1 adds a second guard: if PAYMENTS were
on with finalization off, step 1 would already have failed, because the POS
refuses to open.

**Optional B2 — PAYMENTS observed in the app (manager present).** Add a line and
hand the cart to payment. Check that «المتابعة إلى الدفع» ("Continue to payment")
is **enabled**; it shows disabled when PAYMENTS is off. **Do not press it.** A
**manager** then voids the handed-off cart. That void is a recorded, manager-only
action: it leaves one `cart.cancel.post_handoff` audit event
(`manager_voided_post_handoff`). Note it in §6.4 so later review does not treat it
as a real cancellation.

### 6.3 Part C — D-1 guard self-test (optional, once per new build)

This confirms the build in front of you carries the RT-162 guard. It is harmless:
the refusal happens before the database is opened, and a process-scope override
affects this one launch only. From the non-admin PowerShell window:

```powershell
$env:POS_PULSE_FEATURE_SALE_FINALIZATION = '0'   # this window only
& '<full path to>\POS Pulse.exe'
```

Expect the «إعداد نقطة البيع غير صالح» dialog. Close it; the process exits. Then
**close that PowerShell window** so the override is gone. The next normal launch
from the shortcut must open as usual.

The self-test leaves one real `app:cashier_profile_refused` line in that
account's POS log. Note its time in §6.4 so incident triage can tell it apart
from a genuine refusal.

### 6.4 Record

Record one line per terminal in the pilot go/no-go record (Jira comment or the
store's pilot log). Include no values, only results:

| Terminal | Date/time | Build (exe SHA-256) | Cashier account standard user? | Part A | Part B (B2?) | Part C (time) | Checked by |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| `<terminal name>` | `<ISO time>` | `<hash>` | yes / **no = not ready** | READY / NOT READY | pass / fail (B2 void time or skipped) | pass at `<time>` / skipped | `<admin>` |

`Get-FileHash '<full path to>\POS Pulse.exe'` gives the build hash.

## 7. Rollback and recovery

Rollback stops **all** POS payment-taking on the terminal. It never leaves
payments on with sale finalization off. This expands
[008 runbook T525](008-sale-finalization-and-receipts.md#t525--rollback-strategy)
into terminal steps; T525 remains the authority on *what* rollback means.

1. **Stop trading on the POS.** Quit the POS and confirm in Task Manager that no
   `POS Pulse` process is left. A running POS keeps its launch-time profile
   whatever the registry says.
2. In **admin** PowerShell, turn **PAYMENTS off first**, then SALE_FINALIZATION.
   This order never creates the D-1 state; if the POS were started between the
   two steps, it would open with payments off.

   ```powershell
   # Order matters: PAYMENTS first.
   [Environment]::SetEnvironmentVariable('POS_PULSE_FEATURE_PAYMENTS', '0', 'Machine')
   [Environment]::SetEnvironmentVariable('POS_PULSE_FEATURE_SALE_FINALIZATION', '0', 'Machine')
   [Environment]::SetEnvironmentVariable('POS_PULSE_FEATURE_CART', '0', 'Machine')
   [Environment]::SetEnvironmentVariable('POS_PULSE_FEATURE_PRODUCT_SEARCH', '0', 'Machine')
   ```

3. **Reboot.**
4. Run §6.1 with `$expectRollback = $true`. It must print `[READY]`, which here
   means "ready in the rolled-back state": all four flags off, voucher off.
5. Any trading continues **only** through the store's separate manual procedure,
   outside the POS financial flow (T525). It is never done by re-enabling payments
   on a terminal whose finalization is off.

Never do these:

- Set **only** `SALE_FINALIZATION=0`. That is the D-1 state: the POS refuses to
  open, and it is not a rollback.
- Down-migrate or delete the 008 tables (`sales`, `print_events`,
  `drawer_events`, `sale_sync_outbox`). They are durable financial records; fix
  forward (T525 (b)).
- Hand-edit a User-scope variable to "quickly" re-enable a terminal.
- On a pilot-lane build, roll back by **deleting** the four cashier variables. Unset is on
  there (§3.1), so the terminal keeps selling. Set them to `0`.

**Device lifecycle: revoke, replace, move, retire (RT-287, RT-374).** Backend-Core enforces
the rules below; the Admin-Console Devices destination (RT-371, RT-372) shows what each
action would do before you confirm it. The authority is the
[devices contract](../../../../services/backend-core/packages/contracts/openapi/devices.openapi.yaml).
Read the impact preview first: the server decides again when you confirm, and what it
answers wins.

**A revoke is never undone.** There is no un-revoke, no un-retire and no delete of a device
(RT-287 D-Q5, D-Q2). **A mistaken revoke means re-pairing the terminal with a new pairing
code, never "restoring" the device.** The old device keeps its sales, shifts and cash facts
under its old identity.

**Before you revoke, replace, move or retire an active terminal (RT-17 shift cash-up):**
unless the terminal is lost, stolen or compromised (a security revoke) or the revoke is a
`hardware_failure` recovery revoke, or you are replacing or moving a device that is
already revoked (all in the table below, each leaves a custody exception on the old
shift), close the open shift first, then wait until **Pending** (قيد الانتظار,
"waiting to send") on the manager's shift status screen reaches **0** and nothing is
stuck. Shift facts (open, pay-in,
pay-out, close) that were made under the old pairing stay on the terminal and are never
sent after it is revoked or re-paired, so the shift would stay open in Backend-Core.
Cashiers close their own shift: a count variance of any size is recorded against the
closing cashier and does not need a manager (RT-17 decision 2026-10-07; a per-tenant limit
is RT-236).

**What the server does when a shift is still open on the device:**

| Action and reason | Result |
| --- | --- |
| Revoke, no open shift (any reason) | Allowed. |
| Revoke, security reason (`lost`, `stolen`, `suspected_compromise`) | Allowed at once. The open shift becomes a **custody exception** on the old device. No count is invented. |
| Revoke, `hardware_failure` | A recovery revoke: **owner or tenant admin only**, with a note saying what happened and where the drawer cash is, and an explicit acknowledgement of the custody exception. A store manager is refused (403); a missing note or acknowledgement is refused (422). Then allowed, with a custody exception. |
| Revoke, any other reason (`replaced`, `moved`, `retired`, `admin_error`, `other`) | Refused (409 `unresolved_cash_session`). Close the shift first. A revoke with reason `other` also needs a note, or it is refused (400). For a lost till, make a security revoke instead. |
| Replace or move an **active** device | Refused (409 `unresolved_cash_session`) while it has an open shift. |
| Replace or move a **revoked** device | Allowed, including one with a custody exception. The exception stays on the old device and its shift; it is never transferred to the new terminal. |
| Replace or move a **retired** device | Refused (409 `device_retired`). |
| Retire | Refused while the device has an open shift (409 `unresolved_cash_session`) or is revoked with a custody exception (409 `unresolved_custody_exception`). |

**Before retiring a revoked device**, decide whether a replacement or move is still
wanted. If it is, pair the pending code first. If not, confirm the retirement: it cancels
any pending replacement or move code. Either way, a retired device can never be replaced
or moved afterwards (`device_retired`).

A custody exception stays visible on the old device until a later force-seal or custody
reconciliation slice exists; do not try to close it from the terminal or edit the database.

**Replace or move a terminal:** issue a one-time **pairing code** in the Admin-Console for
the store the new terminal belongs to, naming the device it replaces. The server derives the
kind: the same store is a **replace** (reason `replaced`), another store of the same tenant
is a **move** (reason `moved`). The code is shown **once**; it is valid for 60 minutes by
default and at most 24 hours. A device can be replaced only once: cancel a pending code or
let it expire before issuing another (`replacement_already_pending`; a used code gives
`device_already_replaced`). Pairing the new terminal with the code creates a **new** device
identity and revokes the replaced one if it is still active. A revoke also cancels any
pairing code still pending for that device. Never write the code in a ticket, a chat or a
screenshot.

**Recovery from a bad profile found by the readiness check:** do not open the
till. Correct the Machine values (§5), reboot, and run §6 again from the top. If
the POS showed the refusal dialog in production, the main log holds one
`app:cashier_profile_refused` line with the parsed flag values: booleans only, no
secrets. The log lives under `%APPDATA%\pos-pulse\logs` for the account that
launched it. Attach the line (not a screenshot of the environment dialog) to the
incident.

**Recovery of cashier sales refused as `cashier_claim_refused` (RT-225):** a cashier sale whose cashier claim Backend-Core refused (device-path 403) is dead-lettered and never retried on its own. The sale stays intact on the terminal. Before RT-225 this hit sales finalized late by boot recovery. A POS build with RT-225 sends those with `admissionCheckAt` (the settled time), and it needs Backend-Core #710 or later deployed first. To re-send the existing ones: in **admin** PowerShell set `POS_PULSE_SUPPORT_RESET_CASHIER_CLAIM_REFUSED` to `1` (Machine), restart the POS, and check the main log for one `sale_sync:cashier_claim_refused_reset` line with the count. Then remove the variable (`[NullString]::Value`, §5) and restart again. A sale refused again is dead-lettered again. A sale made in offline grace after the admission expired can still be refused; that case stays with RT-113.

**Recovery from a forward clock jump (RT-113 offline sign-in):** after a clock that ran ahead is corrected, offline cashier admission stays refused until real time passes the highest time the POS saw (5 min tolerance); fix the time source (NTP) and keep trading online. Never set the clock forward again or edit the database.

## 8. Lab and dev launches — not pilot provisioning

These exist for development and lab evidence. **None of them is a supported way to
configure a pilot terminal**, and a pilot terminal must not depend on any of them.

| Mechanism | Where it is used | Why it is not pilot provisioning |
| :-- | :-- | :-- |
| Shell-exported vars + `npm run dev` | Developer machines | Unpackaged build; `NODE_ENV=development`; Vite renderer on `localhost:5173` |
| `.env` / `.env.example` | Developer reference only | Main reads no `.env` in **any** build (`.env.example`'s "read in main" means the variable names, not the file) |
| `POS_PULSE_DEV_*` bypasses and seeds | Developer machines | Ignored by packaged builds |
| Lab launchers (rt9 `start-pos.ps1`, Orchestrator smoke runbook, RT-110 bench) | Isolated labs | Process-scope env, a scratch `--user-data-dir`, a CDP port. All three are forbidden on a pilot shortcut (§4). Since RT-164 they must drive the **unpackaged** build (`electron .`): a packaged exe refuses CDP (§11) |
| `--remote-debugging-port` / `-pipe`, `--inspect*`, `ELECTRON_RUN_AS_NODE` | Lab automation and evidence, **unpackaged builds only** | Hand control of the running POS to anything on the machine. Since RT-164 the packaged exe refuses or ignores all of them (§11); **never** put one on a pilot terminal |

## 9. Secrets handling

- Nothing in this runbook is a real value. Every URL, key and DSN is a `<…>`
  placeholder.
- Values travel from the deployment owner to the store admin through the
  owner's secure channel. They never go in Jira, Confluence, chat or Git.
- The readiness check prints names and PASS/FAIL only. Do not screenshot
  *System Properties → Environment Variables*, because it shows values.
- The device token and PIN credentials are not environment values. They live
  in the local DB, with the token protected by DPAPI (`safeStorage`).

## 10. Evidence (RT-163, 2026-10-03)

Run on the packaged build from `main@4881eb6`
(`npm run build && npm run package:dir`; `POS Pulse.exe` SHA-256
`E4B1D2E3…C225AD`). Each launch went **through Explorer**
(`explorer.exe <shortcut>`), so the process received the registry environment and
not the test shell's own. Each used a scratch `--user-data-dir`; `app:config` was
read over CDP from the running packaged renderer.

| Phase | Registry profile | Result |
| :-- | :-- | :-- |
| P0 control | all five empty | `app:config.features` all `false` |
| P1 launch 1 + restart | `PAYMENTS=1`, finalization off | Refused both times: two `app:cashier_profile_refused` lines, `reason: payments_without_sale_finalization` |
| P2 launch 1 + restart | `CART/PAYMENTS/SALE_FINALIZATION/PRODUCT_SEARCH=1`, voucher unset | Both launches: `{cart:true, payments:true, saleFinalization:true, productSearch:true, voucherTender:false}`; no new refusal line |

The §6.1 environment check was run verbatim, extracted from this file, in both
Windows PowerShell 5.1 and PowerShell 7, under three process-scope profiles. No
registry writes were involved.

| Case | Result (both shells) |
| :-- | :-- |
| Nothing provisioned | `[NOT READY]`: four flags off, URL/key missing |
| D-1 invalid (`PAYMENTS=1`, finalization off) | `[NOT READY]` with an explicit `[FAIL] D-1: PAYMENTS is not on while SALE_FINALIZATION is off` |
| Pilot profile set **only** in process scope (a wrapper-style override) | Flags evaluate as expected, but each `effective value comes from Machine scope` line fails, giving `[NOT READY]` |
| Every case, run from a non-elevated local-admin account | `[FAIL] this Windows account is a standard user`. A UAC-filtered admin is still detected. The check calls `System32\whoami.exe` by full path: an earlier draft ran plain `whoami`, which Git Bash's `whoami` answered, so it passed wrongly. |

Limits, stated plainly:

- The `[READY]` path needs real Machine-scope values, so it was not run here
  (session not elevated). Its first run is the pilot terminal's own §6.1.

- **User scope (HKCU) stood in for Machine scope**, because the session was not
  elevated. Explorer's environment inheritance is the same for both, and
  Machine is still the one to use for the pilot. The first Machine-scope run
  happens on the pilot terminal, and §6 is its proof.
- **Reboot survival was not exercised in this session.** Machine variables are
  persistent registry state by design. Each terminal proves it through the
  mandatory "reboot → §6" step.
- **Residual risk recorded here — closed by RT-164 (§11).** At `main@4881eb6`
  the packaged build set no Electron fuses: it accepted
  `--remote-debugging-port` (this evidence relied on it), `ELECTRON_RUN_AS_NODE`
  and `--inspect`. RT-164 hardened the packaged build, so this section's CDP
  method can no longer be repeated on a packaged exe.
- The owner's real POS profile (`%APPDATA%\pos-pulse`) was not touched. The test
  variables were removed afterwards, and a `reg query` confirmed none were left.

## 11. Packaged-build hardening (RT-164, 2026-10-03)

Owner decisions (RT-164): **D-1** the hardening is pilot-blocking; **D-2** there
is one packaged build and it is always hardened. Lab and automation that need
Node, an inspector or CDP use the unpackaged build (`electron .`).

**What the packaged build does now**

| Vector | Control | Behaviour |
| :-- | :-- | :-- |
| `ELECTRON_RUN_AS_NODE=1` | Fuse `RunAsNode` off | Ignored; the exe starts as the POS, not as Node |
| `NODE_OPTIONS=--require …` | Fuse `EnableNodeOptionsEnvironmentVariable` off (Electron already restricted most options in packaged apps) | Ignored |
| `--inspect`, `--inspect-brk`, `--inspect-port` | Fuse `EnableNodeCliInspectArguments` off, plus the startup guard | No inspector; the POS exits, logging `app:debug_switch_refused` |
| `--remote-debugging-port`, `--remote-debugging-pipe` (any of `--` `-` `/` prefixes, any case) | Startup guard in main (`src/main/app/launch-switch-guard.ts`); no fuse exists for these | The POS exits before the DB, IPC or a window exists, logging `app:debug_switch_refused` with the switch **name** only |
| App code replaced outside `app.asar`, or `app.asar` tampered | Fuses `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation` on | Only the integrity-checked archive loads |

Kept at Electron's default, with reasons:

- `GrantFileProtocolExtraPrivileges` stays **on**. Turned off, the packaged
  renderer (Vite ES-module scripts from `file://`) failed to load: the window
  landed on `chrome-error://`. Turning it off needs the renderer served from a
  custom protocol first, which is a separate change.
- `EnableCookieEncryption` stays **off**. The POS keeps no secret in Chromium
  cookies, and turning it on is a one-way cookie-store migration.

**Evidence.** The same harness ran against the packaged build before
(`main@4881eb6` code, which `cd9dfa2` leaves unchanged; no fuses) and after (RT-164 branch, SHA-256
`94dc43a5…29ec51b`). Each launch used a scratch `--user-data-dir`.

| Vector | Before | After |
| :-- | :-- | :-- |
| `ELECTRON_RUN_AS_NODE=1` + script | Script ran (`ran:40.9.3`) | Did not run |
| `NODE_OPTIONS=--require` | Did not run (Electron's packaged-app restriction) | Did not run |
| `--inspect=9339` | Inspector reachable | Not reachable; process exited; refusal logged (`switches: ["inspect"]`) |
| `--remote-debugging-port=9334` | CDP reachable | Not reachable; exited; refusal logged |
| `/remote-debugging-port=9335` | CDP reachable | Not reachable; exited; refusal logged |
| `--REMOTE-DEBUGGING-PORT=9336` | CDP reachable | Not reachable; exited; refusal logged |
| `--remote-debugging-pipe` | Process kept running | Exited; refusal logged |
| Copy of the shipped folder, exe **renamed** `electron.exe`, `--remote-debugging-port` | (probed during RT-164) CDP reachable, pairing page open | Not reachable; exited; refusal logged |
| **Stock** `electron.exe` + the shipped `app.asar`, `--remote-debugging-port` | (probed during RT-164) CDP reachable, pairing page open | Not reachable; exited; refusal logged |
| Normal launch | Started; DB migrated; `app:ready` | Same. The window's accessibility tree shows the pairing screen («ربط الجهاز», «أدخل رمز الربط الظاهر في لوحة الإدارة.»; English before RT-244), so the renderer, preload bridge and IPC all work |

The two rename rows exist because Electron's `app.isPackaged` comes from the
exe **file name**. The first guard used it alone, and both probes got past it.
The guard now also treats "the app is running from an `.asar`" as shipped,
which a rename cannot change.

Fuse read-back after (`npx electron-fuses read --app "POS Pulse.exe"`):
`RunAsNode` Disabled · `EnableNodeOptionsEnvironmentVariable` Disabled ·
`EnableNodeCliInspectArguments` Disabled · `OnlyLoadAppFromAsar` Enabled ·
`EnableEmbeddedAsarIntegrityValidation` Enabled ·
`GrantFileProtocolExtraPrivileges` Enabled · `EnableCookieEncryption` Disabled.

Limits:

- Chromium opens a `--remote-debugging-port` listener at process start, before
  main runs. The guard closes it within the first moments of startup, before
  any page, preload or POS state exists, but the port is briefly open.
- **This stops switches and shortcuts, not someone already running code as the
  cashier.** Anyone who can run their own programs as the cashier can extract
  `app.asar` and run it with a stock Electron, and can read that account's POS
  profile, whose DPAPI protection is per-user. The defence there is the
  Windows account and application control on the terminal (a standard user
  with no way to run unapproved programs), not the POS binary.
- **Finding, not fixed in RT-164 (owner decision); fixed in RT-165, see below:** in a renamed copy of the
  shipped exe, `app.isPackaged` is false. The `POS_PULSE_DEV_*` bypasses (and
  any other `isPackaged`-keyed check, such as the SecretStore's production
  refusal) then activate: the probe logged `pairing.dev_bypass.active` and
  `operator.dev_bypass.active`, a fixture pairing plus an auto-signed-in
  fixture **manager** session. The shipped exe, as a control, ignored them.
  Electron takes the default profile folder from the app's `package.json` name,
  not the exe name, so a renamed copy is expected to open the real
  `%APPDATA%\pos-pulse` profile. That last point was not exercised, to keep
  the real profile untouched. Remedy candidate: key those checks on the same
  "shipped" signal as the launch guard.

**RT-165: renamed exe keeps production behaviour.** `src/main/app/shipped-app.ts`
holds the launch guard's "shipped" signal (`app.isPackaged`, or running from an
`.asar`). Every check that used `app.isPackaged` alone now keys on it: the four
`POS_PULSE_DEV_*` bypasses (pairing, operator sign-in, catalogue seed, cart item
resolver), the SecretStore production refusal, and the migrations directory.
That last one also mattered. A renamed exe used to read `migrations/*.sql` from
whatever folder it was launched in, so it would run any SQL placed there.
Unpackaged `electron .` keeps every dev bypass.

Probe: all four `POS_PULSE_DEV_*` flags set. Each run had its own scratch
`--user-data-dir` and `APPDATA`, and was launched from a folder holding the real
migrations plus a decoy `9999_rt165_decoy.sql`.

| Run | Bypass log lines | Fixture pairing row | Fixture products | Decoy SQL applied |
| :-- | :-- | :-- | :-- | :-- |
| `main@607bbfe`, exe renamed `electron.exe` (control) | seed, pairing, operator | yes | 12 | **yes** |
| RT-165, exe renamed `electron.exe` | none | no | 0 | no |
| RT-165, `POS Pulse.exe` | none | no | 0 | no |
| RT-165, unpackaged `electron .` | seed, pairing, operator | yes | 12 | n/a |
| RT-165, renamed + `--remote-debugging-port` | refused, exited before the DB opened | – | – | – |

The cart item resolver and the SecretStore refusal leave no log line or DB
trace in a launch, and the refusal needs DPAPI to be unavailable. Unit tests
cover those two, not the probe. Residual: a stock `electron.exe` pointed at an
**extracted** app folder is not detected. That is the code-running case under
"Limits" above.
