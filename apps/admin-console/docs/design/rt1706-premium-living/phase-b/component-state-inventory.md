# RT-1706 Phase B — Reusable component and state inventory

**Status:** Docs only. Inventory of what exists on `origin/main` (01e2ce663) and what RT-1707 and RT-1708 may restyle. Behaviour is never changed by a restyle.
**Rule:** reuse before build. A component is restyled through the §14.3 role tokens; a new component is added only where the reference needs one and no existing component fits (Official-first: this is project reuse, there is no external platform capability involved).

## Components that are restyled, not rebuilt

| Component (`src/components` unless noted) | What the reference changes | What must not change |
| --- | --- | --- |
| `PageHeader`, `ListHeaderBand` | Ivory editorial band, quiet title, botanical motif at the corner (header only) | Heading semantics, band placement rules of §13 |
| `DataTable`, `DataTableParts`, `DataTableScroll`, `DataTableSkeleton` | One work surface, light separators, sage selected row with 1px border, aligned numeric columns | UX-10 rules, sort and scroll behaviour, `useRowSelection`, no horizontal scroll at 1280 for the Products list |
| `CatalogFilterBar` (`catalog/CatalogFilterBar.tsx`, with the generic `components/FilterBar`) | Quiet controls, collapsible extra filters at 1024px and below | URL-synced filters, scoped search, applied-filter summary |
| `Drawer`, `FormDrawer` | Slide-over inspector and drawer surface | Focus trap, Escape, `role="dialog"`, `aria-modal`, scroll lock, dirty guard |
| `Banner`, `FailureBanner`, `LoadErrorBanner`, `RateLimitBanner`, `InlineError`, `FormErrorSummary` | Token mapping | Message copy keys, `req_id` display, actionable error text |
| `BusyButton`, `GatedButton` | Hierarchy (one primary), hover, pressed, busy, disabled looks | **Safety:** no double submit, the disabled reason is readable, gate semantics |
| `ConfirmModal`, `ConfirmDelete` | Token mapping | Two-step, cancel-first confirmations (for example `RetireOverride`) |
| `FormField`, `FormPage` | Control border and focus tokens | Labels bound with `for`, error association |
| `ListState` | Loading, empty, filtered-empty, partial, stale, error looks | Which state shows when; unknown is never drawn as zero |
| `Avatar`, `TowerMark` | Frame only | `TowerMark` is the approved mark and is not redrawn or replaced |
| `DetailPanel`, `ReadingNote`, `SelectionSummary`, `ImpactList`, `ScopePrompt` | Token mapping | Content and gating |
| `PipelineRail`, `ReceiptCard`, `SectionIndex` | Reviewed in RT-1708 phase 2 against §13.6 and the Home order | Pipeline-first Home order; D10 rows |
| `shell/*` (`AppShell`, `ShellFrame`, `Navigator`, `ScopeHeader`, `UserMenu`, `ShellMenu`) | Forest sidebar, ivory top bar (RT-1708 phase 1) | `nav-model.ts` as the single source for sidebar, drawer and `Ctrl K`; scope guard; D10 gates |
| `catalog/*` (`CatalogResults`, `CatalogProductList`, `CatalogProductDetail`, `StoreOverrideDrawer`, `CatalogPager`; the category chips are inside `CatalogFilterBar`; `CatalogImportLink` is in `src/catalog-import/`) | RT-1707 reference surface | Routes, cursor load more, price read-only in the override drawer, tax role gate |

## Components that may be new (only if the reference needs them)

| Candidate | Reason | Condition |
| --- | --- | --- |
| Contextual inspector panel for the product list | Not in the shipped list; the full detail page stays | Built from `Drawer` and existing reads. No new endpoint. Collapsible. RT-1707 checkpoint B |
| Scoped theme root (`data-` selector or class) | Lets Products adopt §14.3 without a global restyle | Removed when RT-1708 completes, or kept as the permanent theme; recorded in the RT-1707 PR |
| Product tile with monogram | Exists as the first-letter tile in `CatalogResults` | Image thumbnail only with a verified contract and provenance |

## State vocabulary (all surfaces)

| State | Meaning | Owner of the look | Required behaviour |
| --- | --- | --- | --- |
| default, hover, focus-visible, pressed | Interaction | controls CSS | Focus ring meets 3:1 on the real surface; the sidebar uses `#A7D3B0` (P-2) |
| busy | A write is in flight | `BusyButton` | One submit; the control stays labelled |
| disabled | Not allowed or retired | `GatedButton` | Reason readable, not colour alone |
| loading | First read in flight | `ListState`, `DataTableSkeleton` | No loaded count shown |
| empty | No records exist | `ListState` | Says so; offers only an allowed action |
| filtered-empty | Filters match nothing | `ListState` | Summarises the applied filters; one clear action |
| partial | Some pages or a lookup degraded | `ListState`, `Banner` | Keep page 1; retry the load more; say what is missing |
| stale | The scoped record is gone (404) or old | `Banner` | Non-disclosing; reload |
| unknown | The Console cannot tell | UX-02 dashed style | «؟ غير معروف»; never zero, never success |
| conflict | 409 `stale_write` | `StoreOverrideDrawer`, `Banner` | Keep the entered choice, reload the latest data, say the drawer does not change price |
| error | A read or write failed | `FailureBanner`, `InlineError` | Actionable copy and `req_id` («المرجع: req_…») |
| no-access | The role cannot read this | `SystemDetailNoAccess`, route guards | Non-disclosing; no data request for hidden panels |

## Cross-cutting requirements for every restyled component

- Arabic text at 13px or more; 12px only for machine codes.
- Logical CSS properties; `<bdi dir="ltr">` for SKUs, barcodes, money and ids; Western digits.
- Touch targets 44px or more at 390px; keyboard order matches reading order in both directions.
- `forced-colors: active` and `prefers-reduced-motion` honoured.
- No hard-coded hex outside the token files (§1.2).
- Contrast is checked on the real surface (including hover, selected and disabled), not only flat pairs.
