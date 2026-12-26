/**
 * T005 — Frozen forbidden allowlist for the source-scope guard.
 *
 * Originally authored for 003-pos-ui-shell, which had a strict no-touch
 * contract over the preload / IPC / bridge layers (those belonged to
 * 002 and were stable). 004-operator-session legitimately extends
 * those same layers (T014 extends `src/shared/bridge-api.ts` with the
 * `operator.*` namespace; T026–T028 add `src/main/ipc/operator.ts` and
 * `src/main/operator/*`; T032 wires the preload bridge), so the
 * 003-era prefixes for those layers are removed here. Any future
 * feature that wants to extend them MUST update this list with
 * justification.
 *
 * Permanently-forbidden paths (still off-limits to 004 S1 per the
 * user's hard constraints + the constitution):
 *
 *   - `src/main/pairing/`         — 002's territory; do not edit.
 *   - `src/main/secrets/`         — 001's safeStorage layer.
 *   - `src/shared/api-types.ts`   — generated; only `npm run codegen:api`
 *                                   may regenerate it (NOT in S1).
 *   - `scripts/codegen-api.ts`    — the codegen tool itself.
 *   - `scripts/openapi-snapshot.json` — pinned snapshot; S1 owner
 *                                   decision (b) keeps it untouched.
 *   - `.github/workflows/`        — CI config; S1 does not change CI.
 *
 * The list is a `readonly` const so it cannot be mutated at runtime.
 */
export const FORBIDDEN_PATH_PREFIXES = [
  'src/main/pairing/',
  'src/main/secrets/',
  'src/shared/api-types.ts',
  'scripts/codegen-api.ts',
  'scripts/openapi-snapshot.json',
  '.github/workflows/',
] as const satisfies readonly string[];

export type ForbiddenPathPrefix = (typeof FORBIDDEN_PATH_PREFIXES)[number];

/**
 * CI-maintenance branches (prefix `ci/`) are the sole exception to the
 * `.github/workflows/` block — their purpose IS CI config.  All other
 * forbidden prefixes remain blocked even on `ci/` branches.
 */
export const CI_MAINTENANCE_BRANCH_PREFIX = 'ci/' as const;
export const CI_MAINTENANCE_EXEMPT_PREFIXES = [
  '.github/workflows/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `feat/002-dev-skip-pairing-fixture` is an explicitly approved 002
 * terminal-pairing dev fixture branch.  Its sole purpose is to add
 * `POS_PULSE_DEV_SKIP_PAIRING` dev-only support inside `src/main/pairing/`.
 *
 * `src/main/pairing/` remains forbidden for all other feature slices.
 * This exemption is NOT a general permission for future pairing changes —
 * any future branch touching `src/main/pairing/` must add its own
 * justified exemption here.
 */
export const PAIRING_DEV_FIXTURE_BRANCH_PREFIX = 'feat/002-dev-skip-pairing-fixture' as const;
export const PAIRING_DEV_FIXTURE_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `feat/006-*` branches implement 006-payments-tender Slice 4 §A2 voucher
 * V-A contract pin (T200–T203) and may regenerate the two codegen artefacts.
 *
 * Authority: §A2 voucher contract sign-off recorded in
 * `specs/006-payments-tender/coordination.md` (Plan v1.0 — Slice 4 §A2
 * verification subsection). Upstream contract: Data-Pulse-2 PR #316,
 * merge commit 90261f2 (source commit aedb757).
 *
 * Exemption is narrow: only the two codegen artefacts. All other forbidden
 * prefixes (`src/main/pairing/`, `src/main/secrets/`, `scripts/codegen-api.ts`,
 * `.github/workflows/`) remain blocked on `feat/006-*` branches.
 */
export const FEAT_006_PAYMENTS_BRANCH_PREFIX = 'feat/006-' as const;
export const FEAT_006_PAYMENTS_EXEMPT_PREFIXES = [
  'src/shared/api-types.ts',
  'scripts/openapi-snapshot.json',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `feat/008-t094a-*` branches implement 008 T094a's POS-Pulse-side
 * pairing extension: six new `TerminalAssignmentRow` fields
 * (branch_name, branch_address, tenant_tax_registration_id,
 * printer_vendor_id, printer_product_id, printer_com_port) populated
 * from the post-PR #272 pinned `TerminalPairResponse`. Touches
 * `src/main/pairing/` store + service + dev fixture (002's territory)
 * because the contract pin from #272 cannot be consumed without
 * extending the row shape it's projected into.
 *
 * Authority: 008 plan §AD-12 + Slice 1 closeout-gap audit (POS-Pulse
 * PRs #267 / #268 / #271) + Slice 3 prep audit (PR #270) + the
 * contract pin landed in PR #272. Upstream contract: Data-Pulse-2
 * PR #388, merge commit 6c9dda2.
 *
 * Exemption is narrow: ONLY `src/main/pairing/`. All other forbidden
 * prefixes (`src/main/secrets/`, `src/shared/api-types.ts`,
 * `scripts/codegen-api.ts`, `scripts/openapi-snapshot.json`,
 * `.github/workflows/`) remain blocked on `feat/008-t094a-*`
 * branches. This exemption does NOT extend to other 008 work
 * (T094b/T094c/T028a etc. all touch their own non-forbidden
 * territory and need no exemption).
 */
export const FEAT_008_T094A_BRANCH_PREFIX = 'feat/008-t094a-' as const;
export const FEAT_008_T094A_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `fix/pos-pairing-path` corrects the pairing client's request path from the
 * non-existent `/api/v1/terminals/pair` to the canonical contract path
 * `/api/pos/v1/terminals/pair` (matching the sibling `/api/pos/v1/sales` +
 * `/api/pos/v1/catalog/snapshot` clients). The old path 404s against the
 * deployed DP-2 backend, whose `posPairTerminal` consume endpoint shipped at
 * `/api/pos/v1/terminals/pair` (Data-Pulse-2 PR #541). The fix necessarily
 * touches `src/main/pairing/` (network.ts + its test).
 *
 * Exemption is narrow: ONLY `src/main/pairing/`. All other forbidden prefixes
 * (`src/main/secrets/`, `src/shared/api-types.ts` — the #349 api-types re-pin is
 * a SEPARATE task and is intentionally NOT touched here, `scripts/codegen-api.ts`,
 * `scripts/openapi-snapshot.json`, `.github/workflows/`) remain blocked on this
 * branch.
 */
export const FIX_POS_PAIRING_PATH_BRANCH_PREFIX = 'fix/pos-pairing-path' as const;
export const FIX_POS_PAIRING_PATH_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `fix/380-*` is the P0 #380 fix for F-007 (the payment/sales/cart session
 * adapters stamped `terminal_id = session.branch_id`, collapsing every terminal
 * at a branch into one payment scope so one stuck attempt bricked them all). The
 * fix adds a synchronous `getCurrentTerminalId()` accessor to `PairingStore`
 * (`src/main/pairing/store.ts` + its service mock) so the adapters can source the
 * REAL terminal_id. The pairing module is the authoritative home of the
 * terminal_id, so the accessor must live there.
 *
 * Authority: issue #380 (P0, area:004-operator-session). Exemption is narrow:
 * ONLY `src/main/pairing/`. All other forbidden prefixes (`src/main/secrets/`,
 * `src/shared/api-types.ts`, `scripts/codegen-api.ts`,
 * `scripts/openapi-snapshot.json`, `.github/workflows/`) remain blocked.
 */
export const FIX_380_F007_BRANCH_PREFIX = 'fix/380' as const;
export const FIX_380_F007_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `feat/349-*` is the #349 re-pin: replace the stale pharmacy-era catalogue
 * surface in the pinned OpenAPI snapshot with the DEPLOYED read-down contract
 * (`/api/pos/v1/catalog/snapshot` + `/deltas`, from DP-2
 * `packages/contracts/openapi/catalog/read-down.yaml`), then regenerate the
 * types. Its sole purpose is to update the two codegen artefacts — exactly the
 * `feat/006-` precedent.
 *
 * Authority: issue #349 (D-DEPLOY cleared 2026-06-15 — DP-2 main deployed to
 * the configured backend environment; `/api/pos/v1/catalog/snapshot` + `/deltas` serve 401, stale
 * `/catalog/products` → 404). Design:
 * `docs/superpowers/specs/2026-06-15-349-repin-readdown-contract-design.md`.
 *
 * Exemption is narrow: ONLY the two codegen artefacts. All other forbidden
 * prefixes (`src/main/pairing/`, `src/main/secrets/`, `scripts/codegen-api.ts`,
 * `.github/workflows/`) remain blocked on `feat/349-*` branches.
 */
export const FEAT_349_REPIN_BRANCH_PREFIX = 'feat/349-' as const;
export const FEAT_349_REPIN_EXEMPT_PREFIXES = [
  'src/shared/api-types.ts',
  'scripts/openapi-snapshot.json',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `claude/rt-215-*` implements Jira RT-215 (RT-138 P-1): the durable
 * device-revoked state and the pairing-recovery flow. A confirmed device 401
 * must be recorded on the pairing row (`terminal_assignment.device_revoked_at`,
 * migration 0042), reported by `PairingStore.getStatus()` as
 * `invalid / device_revoked`, cleared by a re-pair, and must stop the device
 * token from being read for sending. The pairing module is the single owner of
 * that state, so the change necessarily touches `src/main/pairing/` (store +
 * the device-401 detector + the sendable-token reader, and their tests).
 *
 * Authority: owner approval, Jira RT-215 comment 10875 (2026-10-05), decision
 * (4) — "a narrow, owner-approved exemption in `source-scope-guard.const.ts`
 * for the `claude/rt-215-` branch prefix, covering `src/main/pairing/` only".
 *
 * Exemption is narrow: ONLY `src/main/pairing/`, ONLY on `claude/rt-215-*`.
 * All other forbidden prefixes (`src/main/secrets/`, `src/shared/api-types.ts`,
 * `scripts/codegen-api.ts`, `scripts/openapi-snapshot.json`,
 * `.github/workflows/`) remain blocked on these branches. Narrowness is
 * asserted by `source-scope-guard-rt215.test.ts`.
 */
export const RT_215_DEVICE_REVOKED_BRANCH_PREFIX = 'claude/rt-215-' as const;
export const RT_215_DEVICE_REVOKED_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `claude/rt-228-*` implements Jira RT-228: Backend-Core returns terminal-pairing
 * errors in the canonical envelope `{ "error": { "code", "message" } }`
 * (`pos-terminal-pairing.openapi.yaml` `components.schemas.Error`), but POS's
 * `mapFailure` switched on a flat top-level `body.code`, so every pairing error
 * (INVALID_CODE, EXPIRED_CODE, ALREADY_PAIRED, BRANCH_MISMATCH, RATE_LIMITED)
 * collapsed to `unknown_error`. The pairing module owns that mapping
 * (`src/main/pairing/failure-mapping.ts` + the `PairFailureBody` type in
 * `network.ts`), so the fix necessarily touches `src/main/pairing/`.
 *
 * Authority: owner approval, Jira RT-228 (2026-10-05) — "a narrow source-scope
 * exemption for the `claude/rt-228-` branch prefix, covering `src/main/pairing/`
 * only", following the RT-215 pattern.
 *
 * Exemption is narrow: ONLY `src/main/pairing/`, ONLY on `claude/rt-228-*`.
 * All other forbidden prefixes (`src/main/secrets/`, `src/shared/api-types.ts`,
 * `scripts/codegen-api.ts`, `scripts/openapi-snapshot.json`,
 * `.github/workflows/`) remain blocked on these branches. Narrowness is
 * asserted by `source-scope-guard-rt228.test.ts`.
 */
export const RT_228_PAIRING_ERROR_ENVELOPE_BRANCH_PREFIX = 'claude/rt-228-' as const;
export const RT_228_PAIRING_ERROR_ENVELOPE_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `claude/rt-306-*` implements Jira RT-306 (RT-215 10901-(a), owner decision
 * 10906): the sealed device token is bound to the pairing row it was issued
 * for, so a crash between the token write and the row write during a re-pair
 * fails closed (`invalid/inconsistent`, never sent) instead of sending the new
 * token under the old terminal's identity. The binding lives in the pairing
 * store and its token readers (`src/main/pairing/store.ts`, `device-token.ts`,
 * `token-binding.ts`), so the fix necessarily touches `src/main/pairing/`.
 *
 * Authority: owner approval, 2026-10-08 (recorded on Jira RT-306): "a narrow
 * source-scope exemption for the `claude/rt-306-` branch prefix, covering
 * `src/main/pairing/` only", following the RT-215 / RT-228 pattern.
 *
 * Exemption is narrow: ONLY `src/main/pairing/`, ONLY on `claude/rt-306-*`.
 * All other forbidden prefixes (`src/main/secrets/`, `src/shared/api-types.ts`,
 * `scripts/codegen-api.ts`, `scripts/openapi-snapshot.json`,
 * `.github/workflows/`) remain blocked on these branches. Narrowness is
 * asserted by `source-scope-guard-rt306.test.ts`.
 */
export const RT_306_PAIRING_TOKEN_BINDING_BRANCH_PREFIX = 'claude/rt-306-' as const;
export const RT_306_PAIRING_TOKEN_BINDING_EXEMPT_PREFIXES = [
  'src/main/pairing/',
] as const satisfies readonly ForbiddenPathPrefix[];

/**
 * `claude/rt-591-replacement-blocked-af1e3e` implements Jira RT-591: the
 * terminal-pairing error `REPLACEMENT_BLOCKED` (409, RT-367) gets its own
 * `replacement_blocked` outcome and cashier guidance instead of the generic
 * `unknown_error`. The failure mapping and the service's outcome switch live in
 * `src/main/pairing/`, so the change necessarily touches four files there.
 *
 * Authority: owner approval typed in the RT-591 implementation session,
 * 2026-10-18 (narrow exemption, exactly these four files, this branch only),
 * following the RT-676 file-list pattern.
 *
 * Exemption is narrow, and deliberately not a prefix exemption: exactly FOUR
 * files, on exactly ONE branch (exact name, no `startsWith`). No other
 * `src/main/pairing/` path, and every forbidden prefix stays blocked for every
 * other file and branch. Narrowness is asserted by
 * `source-scope-guard-rt591.test.ts`.
 */
export const RT_591_REPLACEMENT_BLOCKED_BRANCH =
  'claude/rt-591-replacement-blocked-af1e3e' as const;
export const RT_591_REPLACEMENT_BLOCKED_EXEMPT_FILES = [
  'src/main/pairing/failure-mapping.ts',
  'src/main/pairing/service.ts',
  'src/main/pairing/__tests__/failure-mapping.test.ts',
  'src/main/pairing/__tests__/service.test.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-591 exemption allows on `branch`. */
export function isRt591ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_591_REPLACEMENT_BLOCKED_BRANCH &&
    (RT_591_REPLACEMENT_BLOCKED_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt307-pairing-snapshot-regen` implements Jira RT-307: regenerate the
 * legacy `TerminalPairErrorResponse` schema in the OpenAPI snapshot, and the
 * generated `api-types.ts`, from the canonical Backend-Core pairing error
 * envelope pinned under `contracts/backend-core` (Kemetra/POS#769). Both files
 * are forbidden paths, so the change cannot land without an exemption.
 *
 * Authority: owner approval typed in the coordination session, 2026-10-18
 * ("Yes, add exemption"), following the RT-591 / RT-676 file-list pattern.
 *
 * Exemption is narrow, and deliberately not a prefix exemption: exactly TWO
 * files, on exactly ONE branch (exact name, no `startsWith`). Every forbidden
 * prefix stays blocked for every other file and branch. Narrowness is asserted
 * by `source-scope-guard-rt307.test.ts`.
 */
export const RT_307_SNAPSHOT_REGEN_BRANCH = 'claude/rt307-pairing-snapshot-regen' as const;
export const RT_307_SNAPSHOT_REGEN_EXEMPT_FILES = [
  'scripts/openapi-snapshot.json',
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-307 exemption allows on `branch`. */
export function isRt307ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_307_SNAPSHOT_REGEN_BRANCH &&
    (RT_307_SNAPSHOT_REGEN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `chore/rt-869-monorepo-readiness` implements Jira RT-869 (monorepo readiness,
 * MR-2 / MR-6): `npm run codegen:api` now generates `api-types.ts` only from the
 * vendored Backend-Core contract set, the legacy snapshot is deleted, and the one
 * pairing call site that imported a legacy schema moves to the generated
 * `PosTerminalPairing` namespace (a type-only import change, no wire change).
 * All four files are forbidden paths, so the change cannot land without an
 * exemption.
 *
 * Authority: Jira RT-869 scope (owner-authored), following the RT-591 / RT-307
 * file-list pattern.
 *
 * Exemption is narrow, and deliberately not a prefix exemption: exactly FOUR
 * files, on exactly ONE branch (exact name, no `startsWith`). Every forbidden
 * prefix stays blocked for every other file and branch. Narrowness is asserted
 * by `source-scope-guard-rt869.test.ts`.
 */
export const RT_869_MONOREPO_READINESS_BRANCH = 'chore/rt-869-monorepo-readiness' as const;
export const RT_869_MONOREPO_READINESS_EXEMPT_FILES = [
  'scripts/codegen-api.ts',
  'scripts/openapi-snapshot.json',
  'src/main/pairing/network.ts',
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-869 exemption allows on `branch`. */
export function isRt869ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_869_MONOREPO_READINESS_BRANCH &&
    (RT_869_MONOREPO_READINESS_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-889-in-tree-contracts` implements Jira RT-889 (scope 4): POS repins
 * to the in-tree Backend-Core contract of this monorepo and regenerates
 * `src/shared/api-types.ts` from it. The generated file is a forbidden path, so
 * the regeneration cannot land without an exemption.
 *
 * Authority: Jira RT-889 scope (owner-authored), following the RT-307 / RT-869
 * file-list pattern.
 *
 * Exemption is narrow, and deliberately not a prefix exemption: exactly ONE
 * file, on exactly ONE branch (exact name, no `startsWith`). Every forbidden
 * prefix stays blocked for every other file and branch. Narrowness is asserted
 * by `source-scope-guard-rt889.test.ts`.
 */
export const RT_889_IN_TREE_CONTRACTS_BRANCH = 'claude/rt-889-in-tree-contracts' as const;
export const RT_889_IN_TREE_CONTRACTS_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-889 exemption allows on `branch`. */
export function isRt889ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_889_IN_TREE_CONTRACTS_BRANCH &&
    (RT_889_IN_TREE_CONTRACTS_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `fix/rt-1051-bound-request-arrays` implements Jira RT-1051: Backend-Core adds
 * `maxItems` to request arrays (zod GHSA-mrhx-c7xc-m3w5), and `contracts/check`
 * accepts that only with the POS repinned in the same PR (`npm run
 * contracts:repin`), which regenerates `src/shared/api-types.ts`.
 *
 * Authority: owner decision 2026-11-01 ("Repin in this PR", RT-1051), following
 * the RT-889 pattern: exactly ONE file on exactly ONE branch (exact name, no
 * `startsWith`). Narrowness is asserted by `source-scope-guard-rt1051.test.ts`.
 */
export const RT_1051_BOUND_ARRAYS_BRANCH = 'fix/rt-1051-bound-request-arrays' as const;
export const RT_1051_BOUND_ARRAYS_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1051 exemption allows on `branch`. */
export function isRt1051ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1051_BOUND_ARRAYS_BRANCH &&
    (RT_1051_BOUND_ARRAYS_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1181-pos-pin-repin` repins the POS to the in-tree Backend-Core contract
 * after RT-1181 (#313) made the pair response's printer ids nullable, which
 * regenerates `src/shared/api-types.ts` (`npm run contracts:repin`).
 *
 * Authority: owner decision 2026-11-04 (RT-1165 / RT-1181: merge #313 with the
 * known-red `contracts/check` POS pin, then repin), following the RT-889 / RT-1051
 * pattern: exactly TWO files on exactly ONE branch (exact name, no `startsWith`).
 * Narrowness is asserted by `source-scope-guard-rt1181.test.ts`.
 */
export const RT_1181_POS_PIN_REPIN_BRANCH = 'claude/rt-1181-pos-pin-repin' as const;
export const RT_1181_POS_PIN_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
  // RT-1184: the repin makes a cast in this test unnecessary (lint), so it is edited on this branch.
  'src/main/pairing/__tests__/service.test.ts',
] as const satisfies readonly string[];

/**
 * `claude/sentry-pathway-completion-b6a25b` implements Jira RT-1253: the POS reports errors through the
 * Backend-Core telemetry tunnel. Scope item 1 of RT-1253 pins `pos-telemetry.openapi.yaml`
 * (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`.
 *
 * Authority: RT-1253 scope item 1 (the issue names the contract pin), following the RT-1181
 * pattern: exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is
 * asserted by `source-scope-guard-rt1253.test.ts`.
 */
export const RT_1253_TELEMETRY_TUNNEL_BRANCH = 'claude/sentry-pathway-completion-b6a25b' as const;
export const RT_1253_TELEMETRY_TUNNEL_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1253 exemption allows on `branch`. */
export function isRt1253ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1253_TELEMETRY_TUNNEL_BRANCH &&
    (RT_1253_TELEMETRY_TUNNEL_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-1312-p1-pos-heartbeat` implements Jira RT-1312 Phase 1 (owner decision P1-D1): the POS sends
 * the device heartbeat with the till's unsent sale counts. It pins `pos-device-health.openapi.yaml`
 * (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`.
 *
 * Authority: the RT-1312 Phase 1 POS heartbeat slice (the contract pin is its first requirement),
 * following the RT-1253 pattern: exactly ONE file on exactly ONE branch (exact name, no
 * `startsWith`); the codegen tool stays refused. Narrowness is asserted by
 * `source-scope-guard-rt1312.test.ts`.
 */
export const RT_1312_POS_HEARTBEAT_BRANCH = 'rt-1312-p1-pos-heartbeat' as const;
export const RT_1312_POS_HEARTBEAT_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1312 exemption allows on `branch`. */
export function isRt1312ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1312_POS_HEARTBEAT_BRANCH &&
    (RT_1312_POS_HEARTBEAT_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/** True when `file` is one of the files the RT-1181 exemption allows on `branch`. */
export function isRt1181ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1181_POS_PIN_REPIN_BRANCH &&
    (RT_1181_POS_PIN_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1183-pos-stop-storing-printer-fields` implements Jira RT-1183 (RT-1165 S3): the POS stops
 * storing the printer USB and COM fields from the pairing response, which lives in
 * the pairing store and service under `src/main/pairing/`.
 *
 * Authority: owner decision 2026-11-04 (RT-1165, comment 15479, remove the printer
 * fields from pairing), following the RT-591 file-list pattern: exactly SEVEN files on
 * exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rt1183.test.ts`.
 */
export const RT_1183_STOP_STORING_PRINTER_FIELDS_BRANCH =
  'claude/rt-1183-pos-stop-storing-printer-fields' as const;
export const RT_1183_STOP_STORING_PRINTER_FIELDS_EXEMPT_FILES = [
  'src/main/pairing/__tests__/service.test.ts',
  'src/main/pairing/__tests__/store-device-revoked.test.ts',
  'src/main/pairing/__tests__/store-token-binding.test.ts',
  'src/main/pairing/__tests__/store.test.ts',
  'src/main/pairing/dev-skip-pairing.ts',
  'src/main/pairing/service.ts',
  'src/main/pairing/store.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1183 exemption allows on `branch`. */
export function isRt1183ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1183_STOP_STORING_PRINTER_FIELDS_BRANCH &&
    (RT_1183_STOP_STORING_PRINTER_FIELDS_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-1231-pos-audit-sync` implements Jira RT-1231: the POS uploads the RT-160 D-2
 * audit events to `POST /api/pos/v1/audit-events`, so it repins the POS to the
 * in-tree Backend-Core contract after RT-1230 (#390) to vendor
 * `pos-audit-events.openapi.yaml` (`npm run contracts:repin`), which regenerates
 * `src/shared/api-types.ts`.
 *
 * Authority: owner approval for RT-1231 (2026-11-06: "If the POS contract
 * snapshot needs a repin to pick up the merged audit-events contract, that is in
 * scope"), following the RT-889 / RT-1051 / RT-1181 repin pattern: exactly ONE
 * file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted
 * by `source-scope-guard-rt1231.test.ts`.
 */
export const RT_1231_AUDIT_SYNC_REPIN_BRANCH = 'rt-1231-pos-audit-sync' as const;
export const RT_1231_AUDIT_SYNC_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1231 exemption allows on `branch`. */
export function isRt1231ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1231_AUDIT_SYNC_REPIN_BRANCH &&
    (RT_1231_AUDIT_SYNC_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1110-voucher-va-amendment` implements Jira RT-1110 (RT-1098 R-1): it amends the
 * Backend-Core voucher contract V-A and, in the same PR, repins the POS to that contract
 * commit (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`.
 *
 * Authority: owner decision 2026-11-10 (RT-1110 c16412, "fold it in": the POS repin goes into
 * the contract PR, as #348 / #354 did for RT-1051), following the RT-889 / RT-1051 / RT-1181
 * repin pattern: exactly ONE file on exactly ONE branch (exact name, no `startsWith`).
 * Narrowness is asserted by `source-scope-guard-rt1110.test.ts`.
 */
export const RT_1110_VOUCHER_REPIN_BRANCH = 'claude/rt-1110-voucher-va-amendment' as const;
export const RT_1110_VOUCHER_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1110 exemption allows on `branch`. */
export function isRt1110ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1110_VOUCHER_REPIN_BRANCH &&
    (RT_1110_VOUCHER_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1316-pos-pairing-557e08` implements Jira RT-1316 Phase 2: the Ready card shows the
 * store name "taken from the pair response's existing `branch_name`". That name is already
 * stored at pair time; the pairing store's status builder (`src/main/pairing/store.ts`) now
 * projects it onto the paired status, and its unit test (`__tests__/store.test.ts`) pins the
 * new shape. Both are under the forbidden `src/main/pairing/` prefix.
 *
 * Authority: Jira RT-1316 Phase 2 scope (owner-authored), following the RT-869 file-list
 * pattern: exactly TWO files on exactly ONE branch (exact name, no `startsWith`; the
 * `-preflight` branch is not exempt). Narrowness is asserted by
 * `source-scope-guard-rt1316.test.ts`.
 */
export const RT_1316_STORE_NAME_BRANCH = 'claude/rt-1316-pos-pairing-557e08' as const;
export const RT_1316_STORE_NAME_EXEMPT_FILES = [
  'src/main/pairing/__tests__/store.test.ts',
  'src/main/pairing/store.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1316 exemption allows on `branch`. */
export function isRt1316ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1316_STORE_NAME_BRANCH &&
    (RT_1316_STORE_NAME_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-1114-voucher-tender` implements Jira RT-1114 (RT-1098 R-4a): it adds `voucher` to the
 * Backend-Core `SaleTender.method` enum (`pos-sales/sales.yaml` 1.23.0-draft) and, in the same
 * PR, repins the POS to that contract commit (`npm run contracts:repin`), which regenerates
 * `src/shared/api-types.ts`. The POS voucher tender stays off (RT-103).
 *
 * Authority: coordinator decision RT-1114 c16672 (option A, under the owner's standing
 * delegation), following the RT-1110 repin pattern: exactly ONE file on exactly ONE branch
 * (exact name, no `startsWith`; the `-preflight` branch is not exempt). Narrowness is asserted
 * by `source-scope-guard-rt1114.test.ts`.
 */
export const RT_1114_VOUCHER_TENDER_REPIN_BRANCH = 'rt-1114-voucher-tender' as const;
export const RT_1114_VOUCHER_TENDER_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1114 exemption allows on `branch`. */
export function isRt1114ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1114_VOUCHER_TENDER_REPIN_BRANCH &&
    (RT_1114_VOUCHER_TENDER_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1348-pairing-origin-faee33` implements Jira RT-1348 (RT-1345 S3, decision D3): the pairing
 * records the Backend-Core origin it was made against (`terminal_assignment.api_origin`, migration
 * 0061), a terminal started against another origin reports `invalid / other_server` and never sends
 * the device token there, and a legacy pairing adopts the origin on the first accepted device call.
 * The pairing store, the sendable-token reader, the device-401 detector (the accepted-call hook) and
 * the new origin helper live in `src/main/pairing/`, so the change necessarily touches it.
 *
 * Authority: Jira RT-1348 scope (owner-authored; items 1 to 3 name `pairing/store.ts` and the
 * device-401 detector), following the RT-1183 file-list pattern: exactly EIGHT files on exactly ONE
 * branch (exact name, no `startsWith`; the `-preflight` branch is not exempt). Narrowness is asserted
 * by `source-scope-guard-rt1348.test.ts`.
 */
export const RT_1348_PAIRING_ORIGIN_BRANCH = 'claude/rt-1348-pairing-origin-faee33' as const;
export const RT_1348_PAIRING_ORIGIN_EXEMPT_FILES = [
  'src/main/pairing/__tests__/api-origin.test.ts',
  'src/main/pairing/__tests__/device-auth-detector-accepted.test.ts',
  'src/main/pairing/__tests__/store-api-origin.test.ts',
  'src/main/pairing/__tests__/store.test.ts',
  'src/main/pairing/api-origin.ts',
  'src/main/pairing/device-auth-detector.ts',
  'src/main/pairing/device-token.ts',
  'src/main/pairing/store.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1348 exemption allows on `branch`. */
export function isRt1348ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1348_PAIRING_ORIGIN_BRANCH &&
    (RT_1348_PAIRING_ORIGIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1339-pos-offers-5cf01b` implements Jira RT-1339 (RT-286 S7): the POS applies the automatic
 * offers of the Offer Pack. It reads `posGetOfferPack` (`offers.openapi.yaml`), so the same PR pins that
 * contract (`npm run contracts:repin -- --add offers.openapi.yaml`), which regenerates
 * `src/shared/api-types.ts`.
 *
 * Authority: Jira RT-1339 scope (owner-authored: Pack sync, capture with `CaptureSaleLine.promotion`)
 * and the coordinator's delegation (RT-1339 comment 16722), following the RT-1114 repin pattern: exactly
 * ONE file on exactly ONE branch (exact name, no `startsWith`; the `-preflight` branch is not exempt).
 * Narrowness is asserted by `source-scope-guard-rt1339.test.ts`.
 */
export const RT_1339_OFFERS_REPIN_BRANCH = 'claude/rt-1339-pos-offers-5cf01b' as const;
export const RT_1339_OFFERS_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1339 exemption allows on `branch`. */
export function isRt1339ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1339_OFFERS_REPIN_BRANCH &&
    (RT_1339_OFFERS_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1343-voucher-response-enums` implements Jira RT-1343 item 4: `voucher` joins the
 * `SaleTenderView.method` response enum of `pos-sales/sale-history.yaml` (1.1.0-draft), and, in the same
 * PR, the POS is repinned to that contract commit (`npm run contracts:repin`), which regenerates
 * `src/shared/api-types.ts`. The POS voucher tender stays off (RT-103).
 *
 * Authority: the owner's decision in chat on 2026-11-12 (RT-1343 item 4, repin in the same PR), following
 * the RT-1114 repin pattern: exactly ONE file on exactly ONE branch (exact name, no `startsWith`; the
 * `-preflight` branch is not exempt). Narrowness is asserted by `source-scope-guard-rt1343.test.ts`.
 */
export const RT_1343_VOUCHER_ENUMS_REPIN_BRANCH = 'claude/rt-1343-voucher-response-enums' as const;
export const RT_1343_VOUCHER_ENUMS_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1343 exemption allows on `branch`. */
export function isRt1343ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1343_VOUCHER_ENUMS_REPIN_BRANCH &&
    (RT_1343_VOUCHER_ENUMS_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-1343-credit-void-voucher` implements Jira RT-1343 item 2: `voucher` joins
 * `CreditReversalRefundTender.method` in `pos-sales/sales.yaml` (1.24.0-draft), a breaking response-enum
 * addition that `contracts/check` refuses until the POS PIN names it, so the POS is repinned to that
 * contract commit in the same PR (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`.
 * No POS code sends or reads a credit reversal; the POS voucher tender stays off (RT-103).
 *
 * Authority: the owner's decisions in chat on 2026-11-12 (RT-1343: accepted breaks for this enum approved)
 * and 2026-11-13 (do the remaining RT-1343 work), following the RT-1114 / RT-1343 item 4 repin pattern:
 * exactly ONE file on exactly ONE branch (exact name; the `-preflight` branch is not exempt). Narrowness is
 * asserted by `source-scope-guard-rt1343-credit-void.test.ts`.
 */
export const RT_1343_CREDIT_VOID_REPIN_BRANCH = 'rt-1343-credit-void-voucher' as const;
export const RT_1343_CREDIT_VOID_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1343 item 2 exemption allows on `branch`. */
export function isRt1343CreditVoidExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1343_CREDIT_VOID_REPIN_BRANCH &&
    (RT_1343_CREDIT_VOID_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1372-pos-od10-guidance` implements Jira RT-1372: Backend-Core records reward-line returns since
 * RT-1367 PR 2 (#589), so the POS restores the OD-10 "add the reward units" guidance and is repinned to that
 * contract commit on `main` (`npm run contracts:repin`, acceptance criterion 1), which regenerates
 * `src/shared/api-types.ts` (description text only: the RT-1367 return text and one RT-1343 voucher sentence
 * that reached `main` after the previous PIN).
 *
 * Authority: Jira RT-1372 acceptance criterion 1 ("the pinned `sales.yaml` (after a repin, if needed)") and
 * the owner's instruction in chat on 2026-11-14 ("Start RT-1372"), following the RT-1114 / RT-1343 repin
 * pattern: exactly ONE file on exactly ONE branch (exact name; the `-preflight` branch is not exempt).
 * Narrowness is asserted by `source-scope-guard-rt1372.test.ts`.
 */
export const RT_1372_OD10_REPIN_BRANCH = 'claude/rt-1372-pos-od10-guidance' as const;
export const RT_1372_OD10_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1372 exemption allows on `branch`. */
export function isRt1372ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1372_OD10_REPIN_BRANCH &&
    (RT_1372_OD10_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/rt-1487-pos-catalog-deltas` implements Jira RT-1487: the POS catalogue read-down syncs by
 * delta (`GET /api/pos/v1/catalog/deltas`, `posGetCatalogDeltas`) after a snapshot. That route uses
 * the same device bearer as the snapshot, so the device-401 detector must count a 401 on it as a
 * `read_down` 401; otherwise a revoked terminal that only syncs by delta would never be detected.
 * The detector and its unit test live under the forbidden `src/main/pairing/` prefix.
 *
 * Authority: the owner's approval in chat on 2026-11-19 ("Add narrow exemption", then "do all
 * recommended / pr and merge authorized"), following the RT-1316 file-list pattern: exactly TWO
 * files on exactly ONE branch (exact name; the `-preflight` branch is not exempt). Narrowness is
 * asserted by `source-scope-guard-rt1487.test.ts`.
 */
export const RT_1487_CATALOG_DELTAS_BRANCH = 'claude/rt-1487-pos-catalog-deltas' as const;
export const RT_1487_CATALOG_DELTAS_EXEMPT_FILES = [
  'src/main/pairing/__tests__/device-auth-detector.test.ts',
  'src/main/pairing/device-auth-detector.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-1487 exemption allows on `branch`. */
export function isRt1487ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1487_CATALOG_DELTAS_BRANCH &&
    (RT_1487_CATALOG_DELTAS_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `claude/eager-turing-0o0mhg-pos-repin` is the Jira RT-1312 POS repin: `npm run contracts:repin --
 * --add pos-sales/sale-quarantine.yaml` vendors the quarantine upload contract the till uploader
 * (#724) already calls, and regenerates `src/shared/api-types.ts` (the same `[GATED: generated
 * client pin]` step as the RT-1312 heartbeat and RT-1253 pins above).
 *
 * Authority: the RT-1312 Phase 3 remaining-work brief (the POS repin and its known-violation
 * deletion are listed there) and the owner's approval in chat on 2026-11-20 ("Recommended
 * approved"), following the RT-1253 pattern: exactly ONE file on exactly ONE branch (exact name,
 * no `startsWith`); the codegen tool stays refused. Narrowness is asserted by
 * `source-scope-guard-rt1312-repin.test.ts`.
 */
export const RT_1312_QUARANTINE_REPIN_BRANCH = 'claude/eager-turing-0o0mhg-pos-repin' as const;
export const RT_1312_QUARANTINE_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1312 quarantine repin exemption allows on `branch`. */
export function isRt1312QuarantineRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1312_QUARANTINE_REPIN_BRANCH &&
    (RT_1312_QUARANTINE_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-592-stale-policy-flag` implements Jira RT-592: `policy_revision_stale_at_receipt` joins the
 * `PolicyFlag` response enum of `pos-shifts.openapi.yaml` (1.6.0-draft), a response-enum addition that
 * `contracts/check` refuses until the POS PIN names it, so the POS is repinned to that contract commit in
 * the same PR (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`. No POS code reads
 * `policyFlags` (a type-only union).
 *
 * Authority: the owner's decision in chat on 2026-11-21 ("Yes, like #559", recorded on RT-592 comment
 * 18031), following the RT-1343 repin pattern: exactly ONE file on exactly ONE branch (exact name, no
 * `startsWith`; the `-preflight` branches are not exempt). Narrowness is asserted by
 * `source-scope-guard-rt592.test.ts`.
 */
export const RT_592_POLICY_FLAG_REPIN_BRANCH = 'rt-592-stale-policy-flag' as const;
export const RT_592_POLICY_FLAG_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-592 exemption allows on `branch`. */
export function isRt592ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_592_POLICY_FLAG_REPIN_BRANCH &&
    (RT_592_POLICY_FLAG_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-592-repin-after-merge` is the follow-up PR the RT-592 work owed: after `rt-592-stale-policy-flag`
 * merged to `main` (79090b509), the POS PIN, which named a branch-only commit that the squash merge dropped,
 * is repinned to the merge commit (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`
 * (one description line of the `pos-shifts` open operation catches up). No POS code changes.
 *
 * Authority: RT-592 comment 18031 (the owner's "Yes, like #559": a later PR repins both consumers to the
 * merge commit; the RT-1343 pattern). Exactly ONE file on exactly ONE branch (exact name, no `startsWith`).
 * Narrowness is asserted by `source-scope-guard-rt592-repin.test.ts`.
 */
export const RT_592_REPIN_AFTER_MERGE_BRANCH = 'rt-592-repin-after-merge' as const;
export const RT_592_REPIN_AFTER_MERGE_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-592 post-merge repin exemption allows on `branch`. */
export function isRt592RepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_592_REPIN_AFTER_MERGE_BRANCH &&
    (RT_592_REPIN_AFTER_MERGE_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-1403-repin-after-merge` is the follow-up PR the RT-1403 work owed: after `rt-1403-cashier-device-path-void`
 * merged to `main` (PR #790, 87ecfc803), the POS PIN, which still named 1.25.0-draft of `pos-sales/sales.yaml`,
 * is repinned to the merge commit (`npm run contracts:repin`), which regenerates `src/shared/api-types.ts`
 * (the new `recordCashierVoid` operation, `POST /api/pos/v1/sales/{saleRef}/cashier-void`, catches up).
 * No POS code changes beyond dropping the RT-1403 known violation from the conformance suite.
 *
 * Authority: the owner's "Yes, repin now" in chat on 2026-11-21 (RT-1403: a later PR repins POS to the
 * merge commit; the RT-592 / RT-1343 pattern). Exactly ONE file on exactly ONE branch (exact name, no
 * `startsWith`). Narrowness is asserted by `source-scope-guard-rt1403-repin.test.ts`.
 */
export const RT_1403_REPIN_AFTER_MERGE_BRANCH = 'rt-1403-repin-after-merge' as const;
export const RT_1403_REPIN_AFTER_MERGE_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1403 post-merge repin exemption allows on `branch`. */
export function isRt1403RepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1403_REPIN_AFTER_MERGE_BRANCH &&
    (RT_1403_REPIN_AFTER_MERGE_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-1498-close-unknown-return` carries the POS repin the RT-1498 close slice needs: after RT-1548 merged
 * to `main` (contract PR #802, runtime PR #807, ef40cdd83), the POS PIN, which still named 1.26.0-draft of
 * `pos-sales/sales.yaml`, is repinned to the merge commit (`npm run contracts:repin`), which regenerates
 * `src/shared/api-types.ts` (the new `readReturnStatusByProvenance` operation,
 * `GET /api/pos/v1/sales/{saleRef}/returns/by-provenance/status`, and the already-merged additive RT-1544
 * return-policy types catch up). It is the first commit of the branch; the close writer follows.
 *
 * Authority: the RT-1498 slice plan (c18283: "POS repin to ef40cdd83 ... Needs a narrow source-scope-guard
 * exemption, the same pattern as #795 and #787"), under the owner's delegation to the orchestrator
 * (chat 2026-11-22). Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is
 * asserted by `source-scope-guard-rt1498-repin.test.ts`.
 */
export const RT_1498_CLOSE_REPIN_BRANCH = 'rt-1498-close-unknown-return' as const;
export const RT_1498_CLOSE_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1498 close-slice repin exemption allows on `branch`. */
export function isRt1498CloseRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1498_CLOSE_REPIN_BRANCH &&
    (RT_1498_CLOSE_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * `rt-373-device-token-rotation` implements Jira RT-373 (RT-287 F12 / RT-138 L4): the POS device token
 * rotation client. Its owner-authored scope says to "persist `expires_at` from the pair and rotate
 * responses beside the sealed device token (RT-306 binding preserved)", which is pairing territory:
 * `token-binding.ts` (the sealed envelope carries the expiry), `store.ts` (read the credential for a
 * rotation and swap the rotated token in under the same binding) and `service.ts` (pass the pair
 * response's `expires_at` to the store). The rotation client itself lives outside, in
 * `src/main/device-token-rotation/`.
 *
 * Authority: the RT-373 Jira scope (Implementation), executed at the owner's instruction in chat
 * (2026-11-23). Exactly THREE files on exactly ONE branch (exact name, no `startsWith`); every other
 * pairing file and every other forbidden prefix stays blocked. Narrowness is asserted by
 * `source-scope-guard-rt373.test.ts`.
 */
export const RT_373_DEVICE_TOKEN_ROTATION_BRANCH = 'rt-373-device-token-rotation' as const;
export const RT_373_DEVICE_TOKEN_ROTATION_EXEMPT_FILES = [
  'src/main/pairing/service.ts',
  'src/main/pairing/store.ts',
  'src/main/pairing/token-binding.ts',
] as const satisfies readonly string[];

/** True when `file` is one of the files the RT-373 exemption allows on `branch`. */
export function isRt373ExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_373_DEVICE_TOKEN_ROTATION_BRANCH &&
    (RT_373_DEVICE_TOKEN_ROTATION_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-1578 (RT-1511 slice S3, POS availability cache): the repin of the POS contract PIN to the `main` commit
 * that carries RT-1577 (`inventory/pos-availability.yaml`, `posGetStoreAvailability`) regenerates
 * `src/shared/api-types.ts`.
 *
 * Authority: the owner-authored RT-1578 scope ("The POS contract PIN is repinned ... with its source-scope
 * guard exemption"). Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is
 * asserted by `source-scope-guard-rt1578-repin.test.ts`.
 */
export const RT_1578_AVAILABILITY_REPIN_BRANCH = 'claude/rt-1578-s3-ats-2e2482' as const;
export const RT_1578_AVAILABILITY_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1578 repin exemption allows on `branch`. */
export function isRt1578AvailabilityRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1578_AVAILABILITY_REPIN_BRANCH &&
    (RT_1578_AVAILABILITY_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-1587 (follow-up to RT-1577/RT-1578): the repin of the POS contract PIN to the `main` commit 58e0b8691 that
 * carries the `pos-availability.yaml` `nextCursor` `minLength: 1` and the closed-success-responses wording
 * regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner-authored RT-1587 scope item 3 ("Repin POS ... with the source-scope guard exemption").
 * Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rt1587.test.ts`.
 */
export const RT_1587_AVAILABILITY_REPIN_BRANCH = 'ccr-bea21095-o3cxj5-rt1587' as const;
export const RT_1587_AVAILABILITY_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1587 repin exemption allows on `branch`. */
export function isRt1587AvailabilityRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1587_AVAILABILITY_REPIN_BRANCH &&
    (RT_1587_AVAILABILITY_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-388 (shift variance policy fetch/cache, closing gap): the repin of the POS contract PIN to the `main` commit
 * 3f3e96e7e that adds `cash-variance-policy.openapi.yaml` regenerates `src/shared/api-types.ts` (additive types only;
 * no other pinned contract moves).
 *
 * Authority: the owner-directed RT-388 reconciliation item ("vendor cash-variance-policy.openapi.yaml into the POS
 * contract pin"). Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rt388.test.ts`.
 */
export const RT_388_VARIANCE_POLICY_REPIN_BRANCH = 'ccr-bea21095-o3cxj5-rt388' as const;
export const RT_388_VARIANCE_POLICY_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-388 repin exemption allows on `branch`. */
export function isRt388VariancePolicyRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_388_VARIANCE_POLICY_REPIN_BRANCH &&
    (RT_388_VARIANCE_POLICY_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-1622 (RT-1619 decision D5, POS slice): the repin of the POS contract PIN to the `main` commit ecf050d59, which
 * carries `pos-cashier-admissions` 1.3.0-draft (`error.admission_ended`), regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner approved this exemption on a decision card in the Claude Code chat on 2026-11-29 (RT-1622,
 * decision 3). Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rt1622-repin.test.ts`.
 */
export const RT_1622_ADMISSION_ENDED_REPIN_BRANCH = 'rt-1622-pos-admission-ended' as const;
export const RT_1622_ADMISSION_ENDED_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1622 repin exemption allows on `branch`. */
export function isRt1622AdmissionEndedRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1622_ADMISSION_ENDED_REPIN_BRANCH &&
    (RT_1622_ADMISSION_ENDED_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-1635 (RT-1491 slice B, POS part): the repin of the POS contract PIN to the `main` commit 5fc94e09f (#960), which
 * carries `pos-device-health` 1.2.0-draft (`void_queue` / `return_queue`), regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner approved this exemption on a decision card in the Claude Code chat on 2026-12-02 (RT-1635).
 * Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rt1635-repin.test.ts`.
 */
export const RT_1635_UNSETTLED_QUEUES_REPIN_BRANCH = 'claude/project-thread-h07umo' as const;
export const RT_1635_UNSETTLED_QUEUES_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1635 repin exemption allows on `branch`. */
export function isRt1635UnsettledQueuesRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1635_UNSETTLED_QUEUES_REPIN_BRANCH &&
    (RT_1635_UNSETTLED_QUEUES_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-1636 (RT-1491 slice C, POS part): the repin of the POS contract PIN to the `main` commit af6076348 (#963), which
 * carries `pos-device-health` 1.3.0-draft (`device_seq`) and `sales` 1.31.0-draft (`deviceSeq`), regenerates
 * `src/shared/api-types.ts`.
 *
 * Authority: the owner approved this exemption on a decision card in the Claude Code chat on 2026-12-02 (RT-1636).
 * Exactly ONE file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rt1636-repin.test.ts`.
 */
export const RT_1636_DEVICE_SEQ_REPIN_BRANCH = 'claude/project-thread-fm6n5m' as const;
export const RT_1636_DEVICE_SEQ_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1636 repin exemption allows on `branch`. */
export function isRt1636DeviceSeqRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1636_DEVICE_SEQ_REPIN_BRANCH &&
    (RT_1636_DEVICE_SEQ_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-454 S1 (tracked selling, POS): the repin of the POS contract PIN to the `main` commit 1a4c3e4f5 (#965),
 * adding `pos-sales/tracked-lines.yaml` and `inventory/inventory-safety-feed.yaml`, regenerates
 * `src/shared/api-types.ts`.
 *
 * Authority: the owner approved S1's gated POS contract re-pin on a decision card in the Claude Code chat on
 * 2026-12-02 (RT-454 comment 19474). Exactly ONE file on exactly ONE branch (exact name, no `startsWith`).
 * Narrowness is asserted by `source-scope-guard-rt454-repin.test.ts`.
 */
export const RT_454_TRACKED_SELLING_REPIN_BRANCH = 'claude/project-thread-qxm052' as const;
export const RT_454_TRACKED_SELLING_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-454 repin exemption allows on `branch`. */
export function isRt454TrackedSellingRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_454_TRACKED_SELLING_REPIN_BRANCH &&
    (RT_454_TRACKED_SELLING_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RT-1836 (lost demand, POS): the repin of the POS contract PIN to the `main` commit 3e93dd0cf (#1163),
 * adding `catalog/lost-demand.yaml` (and moving `pos-sales/sales.yaml` 1.31 to 1.32 and
 * `pos-terminal-pairing.openapi.yaml`), regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner delegated the POS contract repin with a branch-scoped source-scope-guard exemption,
 * recorded on RT-1836 (owner-delegated 2026-12-15). Exactly ONE file on exactly ONE branch (exact name, no
 * `startsWith`). Narrowness is asserted by `source-scope-guard-rt1836-repin.test.ts`.
 */
export const RT_1836_LOST_DEMAND_REPIN_BRANCH = 'claude/project-thread-uzi50o' as const;
export const RT_1836_LOST_DEMAND_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RT-1836 repin exemption allows on `branch`. */
export function isRt1836LostDemandRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RT_1836_LOST_DEMAND_REPIN_BRANCH &&
    (RT_1836_LOST_DEMAND_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RTV-20 B4 (till pricing stream): the repin of the POS contract PIN to the `main` commit 73bfd9765, adding
 * `pricing/pos-pricing.yaml` (and moving `catalog/read-down.yaml`, `pos-sales/sale-quarantine.yaml` and
 * `pos-sales/sales.yaml`), regenerates `src/shared/api-types.ts`.
 *
 * Authority: spec 044 §14.5 gives this repin to RTV-20 B4, delegated by the owner on 2026-12-23. Exactly ONE
 * file on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rtv20-repin.test.ts`.
 */
export const RTV_20_PRICING_REPIN_BRANCH = 'claude/pos-pricing-stream' as const;
export const RTV_20_PRICING_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RTV-20 repin exemption allows on `branch`. */
export function isRtv20PricingRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RTV_20_PRICING_REPIN_BRANCH &&
    (RTV_20_PRICING_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RTV-101 (void cash in the shift close): the repin of the POS contract PIN to the `main` commit that
 * carries `closeShift` 1.8 (`cashVoidPayouts`, `cashVoidExceptions`) regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner allowed this once, on 2026-12-24 ("Allow this once"). Exactly ONE file on exactly
 * ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rtv101-repin.test.ts`.
 */
export const RTV_101_VOID_CASH_REPIN_BRANCH = 'claude/project-thread-j5f2pr' as const;
export const RTV_101_VOID_CASH_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RTV-101 repin exemption allows on `branch`. */
export function isRtv101VoidCashRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RTV_101_VOID_CASH_REPIN_BRANCH &&
    (RTV_101_VOID_CASH_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RTV-166 (store receipt details): the repin of the POS contract PIN that adds
 * `store-receipt-details.openapi.yaml` regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner allowed this once, on 2026-12-26 ("Allow once"). Exactly ONE file on exactly
 * ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rtv166-repin.test.ts`.
 */
export const RTV_166_RECEIPT_DETAILS_REPIN_BRANCH = 'claude/project-thread-9ez7e3' as const;
export const RTV_166_RECEIPT_DETAILS_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RTV-166 repin exemption allows on `branch`. */
export function isRtv166ReceiptDetailsRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RTV_166_RECEIPT_DETAILS_REPIN_BRANCH &&
    (RTV_166_RECEIPT_DETAILS_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}

/**
 * RTV-170 (wallet and InstaPay at the till): the repin of the POS contract PIN to the contracts that
 * carry the `mobile_wallet` and `instapay` tenders regenerates `src/shared/api-types.ts`.
 *
 * Authority: the owner allowed this on 2026-12-26 ("Allow it for this change only"). Exactly ONE file
 * on exactly ONE branch (exact name, no `startsWith`). Narrowness is asserted by
 * `source-scope-guard-rtv170-repin.test.ts`.
 */
export const RTV_170_TRANSFER_TENDER_REPIN_BRANCH = 'claude/project-thread-j0wy1u' as const;
export const RTV_170_TRANSFER_TENDER_REPIN_EXEMPT_FILES = [
  'src/shared/api-types.ts',
] as const satisfies readonly string[];

/** True when `file` is the file the RTV-170 repin exemption allows on `branch`. */
export function isRtv170TransferTenderRepinExemptFile(branch: string, file: string): boolean {
  return (
    branch === RTV_170_TRANSFER_TENDER_REPIN_BRANCH &&
    (RTV_170_TRANSFER_TENDER_REPIN_EXEMPT_FILES as readonly string[]).includes(file)
  );
}
