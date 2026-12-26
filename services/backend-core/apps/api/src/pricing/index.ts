/**
 * The public surface of `pricing` (RT-1453 port convention): the only file other api modules import
 * besides the root `*.module.ts` files. Everything else in this directory is internal. Add an export
 * here when another module needs it; `tools/module-boundaries` enforces this.
 *
 * RT-1485 (spec 044 PR-16a-2a): the legacy price import, for the operator CLI.
 */
export { runLegacyImport, type LegacyImportResult } from "./legacy-import/legacy-import";
export { BLOCKS_SHADOW_WINDOW } from "./legacy-import/equivalence";
export { runEquivalenceSweep, type SweepResult } from "./legacy-import/equivalence-sweep";
export type { ImportInputs } from "./legacy-import/legacy-import-plan";
export { assertTimeZone } from "./resolution/store-local-time";
// RTV-21 (spec 044 §6.3, §8.2): the cutover and rollback procedures, for the operator CLI.
export { tenantAuthority } from "./pricing-authority";
export { runCutover, abortCutover } from "./cutover/cutover";
export { runRollback } from "./cutover/rollback";
export { cutoverStatus, type CutoverStatus } from "./cutover/status";
export type { CutoverOutcome, PricingRunner } from "./cutover/runs";
export type { CutoverEvidence } from "./cutover/evidence";
