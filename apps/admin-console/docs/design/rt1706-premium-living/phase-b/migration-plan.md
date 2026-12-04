# RT-1706 Phase B — Premium Living bounded migration plan

**Status:** Docs only. Plans RT-1707 to RT-1709; authorises nothing by itself.
**Authority:** `apps/admin-console/DESIGN.md` §14; Confluence RETAIL 106790913; Gate G1 approved by the owner 2026-12-04.
**Baseline when written:** `origin/main` 01e2ce663 (PR #1021). Each slice refreshes `origin/main` at execution.

## Principles

1. Reuse the existing tokens, components and capture workflow. No new package, no remote font, no new contract, no new permission, no new business capability.
2. Legacy routes keep working. Premium Living is applied by scoped styles first; nothing is a global restyle until a slice says so.
3. One bounded PR per slice. Stop for evidence between slices. An owner gate is never passed by an agent.
4. Browser rendering and axe evidence come only from the existing CI `admin-captures` workflow (CI-only rule 2026-11-04). No workflow file is changed.
5. A slice that fails fidelity or semantics stops; it is not generalised.

## Order

| Step | Issue | Mode | Entry condition | Exit |
| --- | --- | --- | --- | --- |
| 0 | RT-1706 Phase B (this PR) | Docs | G1 approved | PR merged, green `required`, decision linked on RT-1706 and RT-1608 |
| 1 | RT-1707 P2 | Implementation | Step 0 merged on `main`; reference pack readable | **G2** owner visual approval after side-by-side evidence |
| 2 | RT-1708 P3, phases 1 to 5 | Implementation | G2 approved and merged; each phase after the previous phase's evidence review | All in-scope phases merged, remaining inventory recorded |
| 3 | RT-1709 P4 | Verification (read-only) | P3 complete; P1 and P2 approvals and merges verified on `main` | **G3** per-criterion matrix, owner visual acceptance |
| F | RT-994 | Implementation | Independent | Typeface decision. RT-1707 must not duplicate it |

RT-1681 (platform console, error copy, historical D10 evidence) and RT-1040 (pilot evidence) are separate: P4 does not duplicate them.

## RT-1707 (P2): scoped foundation and Products reference

Checkpoint A — foundation
- Scoped theme roles (§14.3) for light and dark under a scope selector that only the Products surface opts into. Existing `--color-*` roles are not renamed or removed. `tokens-identity.test.ts` keeps passing; new roles get their own pinned assertions.
- Spacing, radius, elevation, button hierarchy, focus, hover, pressed, busy, disabled, drawer, table, filter and list-state primitives only as the reference needs them.
- Font: consume `--font-sans` through the role tokens. RT-994 owns the face (P-4).
- Rollback: delete the scope selector and the added CSS; no route, schema or data change.

Checkpoint B — catalog list and product detail
- Existing route family only: `/catalog/products`, `/catalog/products/:productId`. Cursor load more, URL filters and scope, current price, availability and tax semantics, authorised import and edit are preserved.
- Contextual inspector only on existing reads, collapsible, with the full detail route kept.
- `StoreOverrideDrawer`: price stays read-only; stale write keeps the entered choice.
- Add `/catalog/products` to `tests/captures/screens.ts` (a screen-list change, not a workflow change).
- Decision for the owner before G2: extend `tests/captures/v4-evidence.capture.ts` to a compact (390) dark capture (a test-spec change, not a workflow change), or accept compact dark as `NOT VERIFIED` at G2 (validation contract, rule 2).
- Images: monogram default. A thumbnail only with a verified contract and provenance.

Stop at G2. The owner compares side-by-side screenshots (AR and EN, light and dark, desktop and compact) with the approved reference.

## RT-1708 (P3): five phases, one bounded PR each

| Phase | Scope | Must preserve | Not in scope |
| --- | --- | --- | --- |
| 1 | Shell, navigation, scope controls | Full destination inventory (route matrix), old URLs, `Ctrl K`, compact drawer, feature gating, navigator-only entries | Route removal, authorisation changes; a separate IA decision if needed |
| 2 | Home and Sales | Pipeline-first Home, D10 manager view, real received metrics, returns and voids, receipt lookup, posting versus sync separation; RT-1406 and RT-975 ownership | New KPI contract |
| 3 | Inventory | Physical, sellable and availability kept distinct; unknown is not zero; tracking and status disposition by role | Transfers or procurement launch |
| 4 | Reports and Accounting | Branch-by-day reports, currency and comparison eligibility, separate failure and unknown domains | Ledger, repost, or inferred profit |
| 5 | Settings and remaining tenant surfaces | Existing sections only; offers, vouchers, payers, alerts, devices, shift closes, import | New functionality; platform console (RT-1681) |

Each phase: route, role and API behaviour before and after (from the route matrix), tests, screenshots against the approved reference, green exact-head `required`, no unrelated diff, recorded merge SHA and rollback. A phase splits further if file ownership conflicts. A deferred surface is listed, never silently dropped.

## RT-1709 (P4): verification

Read-only. No code fixes. Uses one immutable synthetic build and one fixture set. Criteria and evidence rules are in `validation-contract.md`. Defects route to bounded issues only after owner approval. The output is a release-readiness recommendation, not a release approval.

## Risks

| Risk | Control |
| --- | --- |
| Visual drift from the reference | Side-by-side evidence at G2 and per phase; rules win over boards (§14) |
| Semantic drift (counts, totals, actions invented by mockups) | Functional corrections list in the Phase A README; route and role matrix; no-new-capability rule |
| Role regression | Matrix tests for owner, tenant admin, store manager and denied roles; D10 rows |
| Duplicate font work | RT-994 is the single owner |
| One sweeping PR | Phase split above; one PR per slice |
| Missing CI capture for the list | Add the screen entry in RT-1707 |
