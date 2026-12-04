# RT-1706 Phase B — Validation contract

**Status:** Docs only. Defines the evidence each Premium Living slice must produce. It adds no CI job and no workflow change.
**Applies to:** RT-1707 (G2), each RT-1708 phase, RT-1709 (G3).

## Evidence rules

1. **Exact head.** Evidence names the source SHA. **V1 screenshots for G2 and for every RT-1708 phase come from the exact head being approved.** Another SHA's capture is reused only for a criterion that does not depend on the rendered UI, and only when the PR shows that the implementation files and fixtures the capture reads are unchanged between the two SHAs. The PR states which captures are reused and why.
2. **CI-only browsers.** Rendering, screenshots and axe come from the existing `admin-captures` workflow and the existing Playwright and Vitest suites. No browser runs on a developer laptop (rule of 2026-11-04). Adding a screen to `tests/captures/screens.ts` is allowed; editing a workflow is not. **Known gap:** `tests/captures/v4-evidence.capture.ts` captures light at 1280 and 390 but dark only at 1280, so `/catalog/products` and the product detail get no compact dark capture even after the screen is added. Extending that spec to a compact dark capture changes a test file, not a workflow, but this contract does not authorise it: RT-1707 asks the owner. Until the owner approves it, compact dark is `NOT VERIFIED` for G2 and the PR and the G2 evidence say so (rule 4).
3. **Synthetic data only.** One fixture set, identical across languages and themes. No real tenant data, no secrets, no real writes.
4. **No waiver.** Missing evidence is `NOT VERIFIED`. It is never rounded up to PASS, and it is never waived by an agent.
5. **Honest numbers.** Targets such as 95 percent task success and zero critical errors are proposals. They are reported as measured only when approved participants and results exist.

## Matrix every slice must cover

| Dimension | Values |
| --- | --- |
| Language and direction | Arabic RTL, English LTR |
| Theme | Light, Dark |
| Width | 1440, 1280 (desktop), 1024, 768 (intermediate), 390 (compact) |
| Role | owner, tenant_admin, store_manager, and a denied role (store_staff) |
| Scope | One store, all stores |
| States | default, focus, busy, disabled, loading, empty, filtered-empty, partial, stale, unknown, conflict, error, no-access |

A slice may cover a subset only if its PR names what is out of scope and why.

## Criteria

| # | Criterion | Check | Evidence source |
| --- | --- | --- | --- |
| V1 | Visual fidelity to the approved reference | Side-by-side screenshots on the same fixture | CI captures, owner review |
| V2 | Contract truth | No invented count, total, action or permission; the list shows the loaded count and a cursor load more; no new-product, bulk or numbered paging | Review against the Phase A corrections list; unit tests |
| V3 | Route and role preservation | Every row of the route and role matrix: same gate before and after, old URLs redirect, `Ctrl K` finds navigator-only entries | Unit tests on `nav-model`, e2e |
| V4 | D10, D10a, D10b | Store manager sees no system plumbing, keeps till management; owner sees everything | Tests for both audiences |
| V5 | Safety components | `BusyButton` and `GatedButton` still block double submit and explain disabled | Existing `busy-button` e2e plus new cases where restyled |
| V6 | Override drawer | Price stays read-only; stale write keeps the entered choice and reloads; tax role-gated; retire is two-step | e2e |
| V7 | Data requests | A hidden or collapsed panel makes no request | Network assertion in e2e |
| V8 | Accessibility | Keyboard order, focus visible and not obscured, focus trap and Escape in dialogs, labels, landmarks, zoom 200 percent and overflow, forced colours, reduced motion | Axe in CI, e2e, owner review |
| V9 | Contrast on real surfaces | Text 4.5:1, UI components and focus 3:1, on hover, selected, disabled and over any image | Script on rendered colours; not flat pairs only |
| V10 | Touch targets | 44px or more at 390px | e2e geometry check |
| V11 | Localisation | Arabic floor 13px, mirrored layout, `<bdi>` isolation, Arabic dates not reversed, UX-12 terms | Captures, review |
| V12 | Existing gates | `pnpm lint`, `pnpm build`, `pnpm test`, `pnpm code-health`, targeted e2e, and the repository `required` check on the exact head | CI |
| V13 | Scope discipline | No change to contracts, generated client, backend, migrations, dependencies, lockfile, workflows or fonts; no unrelated diff | PR diff review |
| V14 | Rollback | The PR states how to revert to the existing look without touching routes, data or schema | PR text |

## Per-slice gates

- **RT-1707 (G2):** V1 to V14 for the Products list and the product detail and override drawer. The owner approves visual fidelity explicitly. A rejection stops generalisation.
- **RT-1708 phase N:** V2 to V14 for that phase's screens, V1 against the approved reference. Merge SHA and remaining inventory recorded. No next phase before the evidence review.
- **RT-1709 (G3):** Read-only. A PASS, FAIL or NOT VERIFIED row for every applicable criterion, per priority journey (Home, product search and edit, receipt lookup, inventory and availability, reports, integration, settings as authorised), with source SHA, PR and CI URLs, durable captures, accessibility evidence, owner visual acceptance, unresolved defects and the first failing boundary for each FAIL. The recommendation is about release readiness only.

## Already known to be NOT VERIFIED (from Phase A)

1. Live rendering and axe of `/catalog/products`: the route is not in `tests/captures/screens.ts`.
2. Rendered IBM Plex Sans Arabic, Readex Pro and Dubai comparison: RT-994.
3. A product image contract and licensed artwork.
4. Representative owner and store-manager usability.
5. Whether `store_staff` reaches the Console at all.
6. Compact (390) dark captures of the Products list and product detail, until the owner approves extending `v4-evidence.capture.ts` (see rule 2).
