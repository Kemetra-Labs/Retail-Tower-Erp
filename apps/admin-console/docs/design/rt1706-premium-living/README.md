# RT-1706 Phase A — Premium Living Controlled Products Design Baseline & Gate G1 Package

**Status:** Phase A complete (v0.4). **Gate G1 approved by the owner on 2026-12-04; Phase B delivered** in [`phase-b/`](phase-b/migration-plan.md) and `DESIGN.md` §14 (docs only). Non-production design evidence.  
**Jira Issue:** `RT-1706` (Parent: `RT-5` | Origin: `RT-1608` | Blocks: `RT-1707` | Relates: `RT-994`)  
**Decision Authority:** Confluence `106790913` (*RT-1608 — Premium Living visual direction | Owner decision and design gates*, 2026-12-04)  
**Verified `origin/main` Baseline:** `0cf50f2543932f5901ce4f59427b329676532255`  
**Task Branch / Worktree:** `docs/rt-1706-premium-living-phase-a` (`.claude/worktrees/rt-1706`)

> **Guardrail Notice:** No production application code (`apps/admin-console/src/**`), `apps/admin-console/DESIGN.md`, `PRODUCT.md`, dependencies, lockfiles, CI workflows, commits, PRs, or Jira status transitions were modified in Phase A.

---

## 1. Durable Reference Package & Asset Provenance

Both official attachments from Confluence page `106790913` were downloaded via TWG CLI and verified by SHA-256 against the exact hashes recorded in `RT-1706`. **The two attachments are not committed to this repository** (15 MB and 2.6 MB); they remain on the Confluence page, which is their durable location. Only their hashes are committed (`reference-v0.1/CHECKSUMS.sha256`; to re-verify, download both attachments into `reference-v0.1/` under the names below and run `sha256sum -c CHECKSUMS.sha256`):

| Confluence attachment (not committed) | Confluence ID | Size (Bytes) | Verified SHA-256 | Match |
|---|---|---:|---|---|
| `Retail-Tower-Premium-Living-Reference-v0.1.zip` | `att106889217` | 15,343,024 | `5df23e417c6ed16ca42e581b0a8b91629ad2d53db148385a65ef239631f3f5bd` | **EXACT** |
| `Retail-Tower-Premium-Living-Design-Book-v0.1.html` | `att106823682` | 2,598,446 | `4d87e76e18c3ecb40e1276b4ce863566a56f7285653c7e92bd77188d66013561` | **EXACT** |

Committed under `reference-v0.1/`:

- `CHECKSUMS.sha256` — the SHA-256 of the two attachments above (checksum records only; sizes and IDs are comment lines).
- `extracted/DESIGN-REFERENCE.md` — the extracted reference text. Its nine workshop-mockup entries are text references to Confluence, not image embeds.
- `extracted/assets/00-owner-*.webp` — the four owner reference images.

**Confluence-only (not committed, no individual hash recorded):** the two attachments above and the nine workshop `.png` mockups (`01-products.png` … `09-products-dark.png`), which are inside the ZIP.

### Provenance Separation
- The four committed `.webp` images in `reference-v0.1/extracted/assets/` (and the Confluence-only workshop `.png` mockups) are **static illustrative design references only** — NOT working software screenshots, NOT executable specifications, and NOT licensed production artwork.
- **No product image data exists in `console-catalog.yaml` (`ConsoleCatalogProductSummary`)** on `origin/main` today (`CatalogResults.tsx` uses a first-letter monogram tile). Therefore, the controlled baseline defaults to a contract-honest monogram tile and isolates the proposed thumbnail slot behind a clearly labeled `CONCEPT Image Slot` toggle using vector wireframe geometry (never unverified generated drug photos).
- Natural botanical editorial artwork in production (`.pl-hero` / `.pl-sidebar` corner accents) will require licensed or owned SVG/image assets before `RT-1707` implementation.

---

## 2. Current `origin/main` Baseline & Existing CI Capture Evidence

### Shipped Code Reality (`0cf50f2543932f5901ce4f59427b329676532255`)
- **Routes (`apps/admin-console/src/shell/catalogRoutes.tsx`):**
  - `/catalog/products` → `CatalogProductList` (v4 card list with `CatalogFilterBar`, `CatalogCategoryChips`, `CatalogImportLink`, cursor-based `Load more`)
  - `/catalog/import` & `/catalog/import/:batchId/:step?` → `CatalogImportUpload` / `CatalogImportWorkspace` (`owner`, `tenant_admin` only)
  - `/catalog/products/:productId` → `CatalogProductDetail` (full deep-linkable detail page: Tenant values, Identifiers, Store overrides + `StoreOverrideDrawer`, Stock levels)
  - `/catalog/products/:productId/edit` → `CatalogProductEdit` (`owner`, `tenant_admin` on non-retired items)
  - **No `/new` route:** Single-product creation remains deferred by owner decision D9 (`RT-768` comment `13487`).
- **Tokens & Fonts (`apps/admin-console/src/styles/tokens.css`, `index.html`):**
  - Ships v5.0 `Console system v3` neutral canvas (`#f3f4f2`) + Tower Teal (`#007560`) + v4.0 Ink (`#0a2125`) / Mint (`#5fe0cf`) + `Dubai` system font stack (zero self-hosted `.woff2` font files in `apps/admin-console`; CSP `default-src 'self'` blocks remote font CDNs).

### Reused CI Evidence & Explicit Capture Gap
- **Existing CI capture artifact:** GitHub Actions workflow `admin-captures.yml` run `45887576980` (`admin-v4-captures-45887576980`, artifact ID `15149917648`, 83 MB, unexpired) already holds CI-rendered Playwright + Axe captures for `RT-974__detail-product` (`/catalog/products/:id`) and `RT-1018__unknown-items` (`/unknown-items`).
- **Baseline Capture Gap:** `/catalog/products` (`CatalogProductList`) is **not** in `apps/admin-console/tests/captures/screens.ts` today, and local developer-laptop Chromium execution is prohibited by owner rule (2026-11-04 CI-only capture policy in `tests/captures/v4-evidence.capture.ts`). Local runtime browser screenshots and live DOM `axe` checks remain **`NOT VERIFIED`** locally until an authorized CI `admin-captures` run is triggered.

---

## 3. Controlled Products Design Baseline & Functional Corrections vs v0.1 Mockups

Interactive owner review packages (v0.4 Refined Baseline):
- **Self-contained single-file HTML review package (4 tabs, zero external deps):** [`rt1706-products-owner-review.html`](rt1706-products-owner-review.html) (143,501 bytes, SHA-256 `37eb1ed50353f67d9ada8772e220a552b1ed41fb31c29526a93b9b1ed93ae78d`)
- **Modular review board + dependencies:** [`products-baseline-board.html`](products-baseline-board.html) (64,942 bytes, SHA-256 `e7c09a20f8c75de06c7a1d5ba8f4712328b997f05dacc448eb190c2ab030a06c`) + [`products-baseline.css`](products-baseline.css) (35,242 bytes, SHA-256 `b5418055a044a4cf0374afe4c5a1a07924a8d23f001fd0f9aeaefc0a9c400c33`) + [`products-fixtures.js`](products-fixtures.js) (19,885 bytes, SHA-256 `31fd95e639518c6caecbbe2fe9f9f48b411c254ca6d25981e075763297ec2112`)

It renders **one identical 5-item synthetic `console-catalog.yaml` fixture dataset** (`SKU-08019`..`SKU-08023`, including `active`, `inactive`, `retired`, store price/availability overrides, and `nextCursor`) with **Layer Tags defaulting OFF** for clean review (`Layer Tags: ON/OFF` toggle separates `[SHIPPED BEHAVIOR · 0cf50f2]`, `[PROPOSED VISUAL · RT-1706]`, and `[RT-994 / CONCEPT / NOT VERIFIED]`) and **1-click review presets** across:
- **Locales & Directions:** `ar-EG` (`dir="rtl"`) and `en` (`dir="ltr"`, genuine logical-CSS mirroring, `<bdi dir="ltr">` isolated SKUs/barcodes/money/brands/`req_id`s, `<bdi dir="rtl">` Arabic dates, Western digits)
- **Themes:** Light (`#F8F5EE` Canvas / `#FFFCF7` Surface / `#123B29` Forest Sidebar) and Dark (`#101D16` Canvas / `#1B2A21` Surface / `#123B29` Forest Sidebar) + **4-Up Matrix View** (each card renders a real 1280px layout, scaled down to fit — not a squeezed 1280 label)
- **Viewports:** `1440px`, `1280px` (5 prioritized columns + `Inspect` visible with `296px` inspector), `1024px` (4 columns + `role="dialog"` slide-over inspector drawer), `768px` (Escape-dismissible nav drawer + slide-over inspector drawer), `390px` (compact touch strips, `44px` min targets, collapsible filters, top-aligned modal inspector sheet)
- **Roles & Scopes:** `owner`, `tenant_admin`, `store_manager` (D10), `store_staff` (D10 read-only) × `Store (متجر المعادي)` / `All stores (كل المتاجر)`
- **13 Operational States:** `ready`, `override` (Store override drawer), `conflict` (`409 stale_write`), `busy` (`BusyButton`/`GatedButton`), `disabled` (retired item), `unknown` (dashed `؟ غير معروف` per `DESIGN.md §13.9b`), `loading` (skeleton), `partial` (page 1 kept + load-more retry + degraded category lookup note), `filtered-empty` (dynamic active-filter summary), `empty`, `stale` (store 404), `error` (`500` + `req_id`), `no-access` (non-disclosing)

### Explicit Functional Deviations / Corrections vs v0.1 Mockups

| v0.1 Mockup Item | Mockup Behavior | Controlled Baseline & Contract Truth |
|---|---|---|
| `00-owner-products.webp` | `+ منتج جديد` primary button, checkboxes + bulk bar (`تعديل السعر`, `تعديل المخزون`, `نقل بين الفروع`), numbered pagination `1..5` & `2,840`, stock bars & movement feed | **Removed:** no single-create (D9), no bulk catalog selection/writes without contract, no invented total or page numbers (`UX-10.16-.21`). Uses authorized `استيراد الأصناف` (`CatalogImportLink`, secondary) + cursor `تحميل المزيد` + honest loaded count (`المعروض: 5 أصناف`). |
| `01-products.png` | Generated product photos, English text `"Paracetamol"` on packaging, generated 4-bar gold logo, button wording `استيراد المنتجات` | **Corrected:** uses approved `TowerMark` SVG (`src/components/TowerMark.tsx`), contract-honest monogram tile by default (`CONCEPT Image Slot` behind toggle), Arabic terminology `استيراد الأصناف` (`UX-12`), and explicit `فتح صفحة الصنف الكاملة` deep link alongside contextual inspector. |
| `08-override-conflict.png` | Shows `إعادة تحميل البيانات` as bright green glow; omits `TaxField` and `RetireOverride` | **Corrected:** preserves operator's entered radio choice + keeps price strictly read-only, aligns reload action with `StoreOverrideDrawer.tsx` (`.btn-secondary`), includes `TaxField` for `owner`/`tenant_admin` (read-only note for `store_manager`), and preserves two-step `إزالة تخصيص المتجر` (`RetireOverride`). |
| `09-products-dark.png` | Different product list (`Amoxicillin`, `Atorvastatin`), un-mirrored EN failure, glowing gradients | **Corrected:** identical 5-product fixture dataset across Light/Dark/AR/EN; flat neutral shadows (zero dark-glow); verified Dark `Selected` contrast. |

---

## 4. Route, Role, Scope & 7-Area Target Navigation Reconciliation

### Catalog Route & Action Gates (`origin/main`)
| Route / Control | `owner` | `tenant_admin` | `store_manager` | `store_staff` | Source Authority |
|---|---|---|---|---|---|
| `/catalog/products` (read) | Allowed | Allowed | Allowed | Allowed | `canReadCatalog` (`catalogLogic.ts`) |
| `/catalog/import` (`CatalogImportLink`) | Allowed | Allowed | Hidden (404) | Hidden (404) | `canImportCatalog` (`catalogImportLogic.ts`) |
| `/catalog/products/:productId` (detail) | Allowed | Allowed | Allowed | Allowed | `CatalogProductDetail.tsx` |
| `/catalog/products/:productId/edit` & Retire | Allowed | Allowed | Hidden (404) | Hidden (404) | `canWriteCatalog` (`productFormLogic.ts`, non-retired) |
| `StoreOverrideDrawer` (availability) | Allowed | Allowed | Allowed | Hidden | `canWriteOverrides` (`storeOverrideLogic.ts`, non-retired + store scope) |
| `StoreOverrideDrawer` (tax override) | Editable | Editable | Read-only note | Hidden | `canOverrideTax` (`storeOverrideLogic.ts`) |
| `StoreOverrideDrawer` (price) | Never editable | Never editable | Never editable | Hidden | `StoreOverrideDrawer.tsx` (`catalog.override.priceKept`) |

### 7-Area Target Navigation Reconciliation (`src/shell/nav-model.ts`)
Preserves **every** authorized destination on `origin/main` and enforces **D10/D10a/D10b**:
1. **الرئيسية (`Home`):** `/` (`Overview`), `/alerts` (notifications/attention), `/search` (`Ctrl+K` global search) — Home keeps governing pipeline-first order (`D10` hides till→server→ERPNext plumbing & discrepancy plumbing rows from `store_manager`/`store_staff`).
2. **المبيعات (`Sales`):** `/sales`, `/shift-closes`, `/sales/:id` (detail).
3. **الأصناف (`Products`):** `/catalog/products` (active), `/catalog/import` (via action link / `Ctrl+K`), `/catalog/brands`, `/unknown-items`, `/product-reconciliation` (`D10`: owner/tenant_admin only).
4. **المخزون (`Inventory`):** `/inventory`, `/stock-discrepancies` (`D10b`: ERPNext discrepancy plumbing hidden from store roles), `/tracking` (signal-gated), `/purchasing` (`Ctrl+K`), `/inventory/redistribution` (`Ctrl+K`).
5. **التقارير (`Reports`):** `/reports`, `/sales-daily` (`Ctrl+K`), `/sales-by-store` (`Ctrl+K`).
6. **المحاسبة (`Accounting` — `D10`: hidden for `store_manager` & `store_staff`, no layout gap):** `/erp-connection`, `/sales-needing-repair`, `/quarantined-sales`, `/payers`, `/vouchers`.
7. **الإعدادات (`Settings`):** `/devices` (+ `/devices/pairing-codes`, `/devices/download-pos` — `D10a`: kept for `store_manager` minus technical IDs/build/queue), `/stores`, `/operators`, `/offers`, `/settings`, `/audit` (`D10`: hidden for `store_manager` & `store_staff`), `/tenants` (top bar), `/platform/*` (separate Platform Console, `RT-1589`).

> **Board gating (v0.4.1):** only `Accounting` is hidden for `store_manager` and `store_staff` (`D10`). `Settings` stays visible for every role because `/stores` and `/operators` are ungated on `origin/main` (`nav-model.ts`) and `/devices` (till management, `D10a`) is readable by `store_manager`; the destinations inside it remain role-gated as listed above.

---

## 5. Typography, Contrast & `RT-994` Ownership Reconciliation

### Mathematical WCAG 2.2 AA Contrast Audit (Verified by Python Luminance Check)
All 16 Light and 16 Dark candidate roles from `DESIGN-REFERENCE.md` were checked **plus composite surface pairs** actually occurring in the Products UI:
- **Passing candidate pairs (highlights):** `Ink / Canvas` (**11.96:1** L / **15.26:1** D), `Ink / Surface` (**12.73:1** L / **13.18:1** D), `Ink / Selected` (**10.30:1** L / **8.21:1** D), `Muted / Surface` (**6.29:1** L / **8.68:1** D), `Muted / Selected` (**5.09:1** L / **5.40:1** D), `OnPrimary / Primary` (**7.68:1** L / **8.67:1** D), `OnSidebar / Sidebar` (**11.46:1**), `Bronze / Surface` (**5.87:1** L / **8.20:1** D), `Success/Warning/Danger/Info` on soft fills (**5.91–9.34:1**).
- **Two composite defects caught & fixed in controlled baseline:**
  1. **Dark `ControlBorder` on `Selected` (`#839587` on `#304D3A`):** measured **2.94:1** (**FAIL** < 3.0:1 UI component threshold). Fixed in controlled baseline to **`#92A697`** (**3.61:1** on Dark `Selected`, **5.80:1** on Dark `Surface`).
  2. **Sidebar Focus Ring (`#275D43` on `#123B29`):** measured **1.62:1** (**FAIL**). Fixed so `.pl-nav__item:focus-visible` on the Forest Sidebar uses **`#A7D3B0`** (**7.48:1** on `#123B29`, **4.61:1** on `#275D43` active state).

### Font Provenance & `RT-994` Single-Owner Reconciliation
- **Licensing:** `IBM Plex Sans Arabic`, `IBM Plex Sans`, and `Readex Pro` are all **SIL Open Font License 1.1 (OFL-1.1)**; `Dubai` is Microsoft/Windows-distributed and already the shipped `--font-sans` stack on `origin/main` (present on developer Windows OS, not bundled in `apps/admin-console`).
- **CSP Rule (`apps/admin-console/index.html`):** Hosted CSP `default-src 'self'` prohibits external Google Fonts / CDN calls.
- **Reconciliation with `RT-994`:** `RT-994` already owns OFL licensing documentation, self-hosted Arabic+Latin `.woff2` subsetting in `apps/admin-console`, and same-screen A/B renders against `Dubai`. **`RT-1706` and `RT-1707` will NOT bundle or migrate fonts independently**; `RT-994` remains the single owner of self-hosted font delivery and the rendered `IBM Plex Sans Arabic` vs `Readex Pro` vs `Dubai` A/B gate.
- **Rendered Font Status:** `NOT VERIFIED` in Chromium on laptop (no `.woff2` bundled in `apps/admin-console` yet; CI/local OS rendering depends on installed fonts).

---

## 6. Impeccable (`distill`, `layout`, `harden`, `critique`, `audit`), JSDOM & `ux-pos-console` Assessment

- **Deterministic Detector (`impeccable detect --json` on v0.4 HTML):**
  - Ran against both `products-baseline-board.html` and `rt1706-products-owner-review.html`: exited **`0`** with **28 advisory findings only** (`design-system-color` and `design-system-radius` against `origin/main` v5.0 `DESIGN.md`) and **0 non-advisory findings** (no `dark-glow`, no `side-tab`, no `flat-type-hierarchy`, no `cramped-padding`).
- **Offline JSDOM Behavioral Suite (`verify_dom.js`, 10+ assertions on both HTML files):**
  - Verified `PASS` on both `products-baseline-board.html` and `rt1706-products-owner-review.html`: `Layer Tags: OFF` default (`0` tags), collapsible/re-openable inspector, `1280px` 5-column layout with visible `Inspect` triggers, `390px` `role="dialog" aria-modal="true"` overlay sheet, Store Override target-SKU parity (`SKU-08021`) + `hasOverride` `RetireOverride` gate (`SKU-08019` vs `SKU-08021`) + `store_manager` non-tax retire parity + `Follow tenant` default tax select, real filter counts (`5` ready -> `0` dynamic filtered-empty -> `5` cleared), hidden loaded count during `loading`, localized `tax`/`tracking` labels (`ضريبة قياسية` / `بالتشغيلة`), RTL Arabic `updatedAt` preservation, `>=13px` UI floor inside `.pl-app`, and D10 `store_staff` read-only hides.
- **v0.4 Refinement & Independent UX Critique Resolution (`16fb98af-d2a7-46ec-9ad7-8b47ae69467f`):**
  - Independent UX critic returned **0 P0 blockers** and identified **5 P1** + **3 P2** polish items, **all resolved before renewal**:
    1. Removed `.num-ltr` override from Arabic `updatedAt` `<bdi dir="rtl">` so `4 ديسمبر 2026، 10:30` never renders backwards.
    2. Enforced `>=13px` (`0.8125rem`) Arabic UI text floor across labels/headers/badges/hints (12px reserved strictly for mono machine codes/kbd).
    3. Added `role="dialog" aria-modal="true"` + `Tab`/`Shift+Tab` focus trapping to overlay drawers/sheets and moved `390px` sheet top offset to `12px` so it never bisects a wrapped topbar.
    4. Gated `RetireOverride` on `storeView.hasOverride && !ovConflict && (canEditCatalog || (canOverride && !overrideDraft.taxCategory))` and defaulted `TaxField` to `Follow tenant` (`""`).
    5. Made `filtered-empty` summary dynamic from `appliedFilters` (no hardcoded `"Insulin"`), hid loaded count during `loading`, synced query on in-app locale switch, fixed doubled `"متجر متجر المعادي"`, added per-filter chip `aria-label`s, and switched to logical margin/padding properties.

---

## 7. Exact Proposed `DESIGN.md` Supersession Matrix (For Owner Gate G1 Review — NOT Applied)

> Nothing in `apps/admin-console/DESIGN.md` is changed in Phase A. Phase B applies only the clauses explicitly approved by the owner at Gate G1.

| `DESIGN.md` Section / Clause | Current `origin/main` (`0cf50f2`) State | Proposed Disposition | Exact Proposed Phase B Change (Draft) | Owner Decision / Gate Impact |
|---|---|---|---|---|
| **Frontmatter Token Block** | `status: current-shipped-tokens` recording `src/styles/tokens.css` (v5.0 light neutrals + Tower Teal + `Dubai`) | **RETAIN AS SHIPPED RECORD** (until P2 PR) | Keep shipped token YAML truthful in Phase B; add `§14 v6.0 "Premium Living" (Target)` rather than misstating `tokens.css` or breaking `tokens-identity.test.ts` | Updated to shipped only in `RT-1707` PR |
| **§1 Precedence & Superseded List** | RT-24 & UX Constitution > DESIGN.md; lists v1/mockups as reference-only | **AMEND** | Keep RT-24 & UX-01..13 precedence; record v0.1 reference pack provenance (illustrative only) and record Premium Living visual approval | **APPROVED** (2026-12-04) |
| **§2 Product character (UX-01, UX-09)** | Adaptive operational workbench; light-first; Arabic-first | **AMEND** | Add Premium Living workspace character (warm ivory clarity, forest navigation, editorial restraint, zero SaaS card-bloat) | **APPROVED** (2026-12-04) |
| **§3 Color & §13.2 Colour roles** | `#f3f4f2` canvas, `#007560` Tower Teal, `#0a2125` Ink, `#5fe0cf` Mint, `3px` selection bar, `--color-viz-*`, `UX-02` dashed `UNKNOWN` | **REPLACE** (Tenant palette) / **RETAIN** (Truth & Viz) | Replace tenant surface/primary/selection tokens with 16 Light + 16 Dark Premium Living tokens + approved WCAG fixes (`#92A697` Dark Selected border & `#A7D3B0` Sidebar focus). **RETAIN** `UX-02` dashed `UNKNOWN` & `--color-viz-*` (`UX-13`) | Contrast fixes **APPROVED** (2026-12-04) |
| **§4 & §13.4 Typography & Icons** | System `Dubai`; 13px Arabic floor (`§13.9b`); Fluent 20px stroke icons (`D-263-1..9`); `TowerMark` outside registry | **AMEND** | **RETAIN** Fluent 20px uniform stroke icons, 13px Arabic UI floor (12px mono codes only), LTR/tabular rules, and `TowerMark` shield. Document `IBM Plex Sans Arabic` + `IBM Plex Sans` (OFL-1.1) as candidate; `RT-994` remains sole owner of self-hosted `.woff2` + A/B | **DECIDED:** `RT-994` sole font owner (2026-12-04) |
| **§5 & §13.3 Layout, Signatures & Table Grammar** | Ink area header band, receipt strip, 9px controls, 12px panels, `3px` side-tab selection bar, `DetailPanel` template, `UX-10` table rules | **AMEND** | Replace Ink/Mint band with Ivory editorial header band + subtle corner botanical motif (headers/sidebar only); replace `3px` bar with `1px` border + Sage fill (`#DDE8D7`/`#304D3A`); adopt responsive collapsible contextual inspector + deep links; retain `UX-10` table rules | Pending Gate G1 after v0.4 review |
| **§6 & §13.5 Shell, Scope & 7-Area Nav** | Light v5.0 sidebar + Ink top bar + top-bar Tenant/Store scope (`UX-09`) + 7 areas + `D10/D10a/D10b` (`§13.5a`) | **AMEND** (Visual shell) / **RETAIN** (`D10` & Scope) | Adopt Forest Green (`#123B29`) standalone sidebar (drawer `<=768px`) + warm Ivory top scope bar keeping Tenant/Store menus & `Ctrl+K`; **RETAIN** 7-area structure, `/platform/*` separation (`RT-1589`), and all `D10/D10a/D10b` visibility gates unchanged | Pending Gate G1 after v0.4 review |
| **§7 Accessibility, RTL & Forced Colors** | Logical CSS, `<bdi>` isolation, outline focus, `prefers-reduced-motion`, `forced-colors: active` | **RETAIN** | All UX-11 accessibility, RTL, keyboard trap, and forced-colors requirements remain mandatory without relaxation | Mandatory floor unchanged |
| **§8 Content & Localization (UX-12)** | Arabic-first, «المتجر», «الصنف», «المؤسسة», Western digits, `EGP` formatting, error shape | **RETAIN** | Unchanged; enforces localized tax/tracking labels, «استيراد الأصناف», «مسح عوامل التصفية», and «المرجع: req_...» | Unchanged |
| **§9 Components & Public `AuthLayout`** | Shipped component CSS vocabulary (`DataTable`, `Drawer`, `ConfirmModal`, `BusyButton`/`GatedButton`, `AuthLayout`) | **AMEND** (Visual mapping) | Map existing safety components (`BusyButton`, `GatedButton`, `Drawer`, `Banner`) to Premium Living tokens in `RT-1707` without weakening safety semantics; keep `AuthLayout` on retained `§12.1` night frame | `§12.1` **RETAINED** (2026-12-04) |
| **§10 Migration Debts & §11 Do's/Don'ts** | Tracked debts (`RT-267..270`, `RT-399`, `RT-401`) & hard bans | **RETAIN** | Debts remain tracked separately; add ban on unverified mockup product artwork or external font CDNs | Unchanged |
| **§12 v4.0 "Ink & Receipt" (`D-V1..D-V10`)** | Ink/Mint fills, receipt cards, `§12.4` Overview, `§12.1` dark "night frame" for sign-in/accept-invitation | **REPLACE** (Tenant) / **RETAIN §12.1** | Supersede `D-V1..D-V10` tenant workspace rules with Premium Living. **RETAIN §12.1** public authentication "night frame" (`sign-in`, `accept-invitation`) unchanged | **DECIDED:** `§12.1` **RETAINED** (2026-12-04) |
| **§13 v5.0 "Console system v3" (`D7–D10`)** | `D7–D10` decisions, `§13.6` pipeline-first Home, `§13.7` truth rules, `§13.9b` Constitution amendments, `§13.11` slices | **AMEND** (Visual) / **RETAIN** (`D7–D10` & Home) | **RETAIN** `D7–D10/D10a/D10b`, `§13.6` pipeline-first Home order, `§13.7` truth rules, and `§13.9b` Constitution amendments. Reconcile `§13.11` slice roadmap to `RT-1706`–`RT-1709` while keeping `RT-994` independent | Pending Gate G1 |

---

## 8. `NOT VERIFIED` Ledger, Blockers & Owner Gate G1 Checklist

### Explicitly `NOT VERIFIED` in Phase A
1. **Live Chromium / Playwright rendering & DOM `axe-core` audit** of `products-baseline-board.html` and `/catalog/products` (prohibited on developer laptop by CI-only rule; `/catalog/products` is not yet in `tests/captures/screens.ts`).
2. **Self-hosted `IBM Plex Sans Arabic` / `Readex Pro` `.woff2` rasterization** & Arabic/English A/B comparison against `Dubai` (owned by `RT-994`; no `.woff2` bundled in `apps/admin-console`).
3. **Production product-image data contract & licensed botanical/brand artwork** (`ConsoleCatalogProductSummary` has no image field).
4. **Representative operator usability testing** (owner & store manager task completion).

### Owner Gate G1 Sign-Off Checklist (Updated 2026-12-04)
- [x] Approve the Premium Living visual identity direction (Owner decision 2026-12-04).
- [x] Approve composite Dark `ControlBorder` (`#92A697`, 3.61:1 on `#304D3A`) and Sidebar focus ring (`#A7D3B0`, 7.48:1 on `#123B29`) contrast corrections (Owner decision 2026-12-04).
- [x] Retain `§12.1` public authentication "night frame" (`sign-in`, `accept-invitation`) unchanged (Owner decision 2026-12-04).
- [x] Confirm `RT-994` retains sole ownership of self-hosted font bundling & A/B testing (`IBM Plex Sans Arabic` / `Readex Pro` vs `Dubai`) (Owner decision 2026-12-04).
- [x] Approve the refined v0.4 Products design baseline (`products-baseline-board.html`, `rt1706-products-owner-review.html`) after renewed owner visual review (Owner decision 2026-12-04).
- [x] Issue final Gate G1 sign-off and authorize **Phase B** (Owner decision 2026-12-04) (docs-only PR updating `apps/admin-console/DESIGN.md`, bounded migration plan, component/state inventory, and route matrix).

---

> **Repository note:** The 15 MB reference ZIP, the 2.6 MB Design Book HTML and the nine large workshop PNG mockups are intentionally **not committed**; they remain attached to Confluence page 106790913. SHA-256 values are recorded in `reference-v0.1/CHECKSUMS.sha256` and §1 above **for the ZIP and the Design Book only**; the nine individual PNGs have no recorded hash (they are covered only through the ZIP's hash). Only `DESIGN-REFERENCE.md` and the four owner `.webp` images are committed.

---

## Erratum (Phase B reconciliation against `origin/main` 01e2ce663)

These corrections are recorded in [`phase-b/route-role-matrix.md`](phase-b/route-role-matrix.md). The Phase A board and owner review page are unchanged static evidence; where they differ from this erratum, `main` and `DESIGN.md` win.

1. **`store_staff` has no Console read access on `main`.** Section 4's route table and the board's `store_staff` read-only view show catalog read as allowed. The shipped gates (`canReadCatalog` and its siblings) allow only `owner`, `tenant_admin` and `store_manager`. Treat the `store_staff` view as the no-access state; it adds no permission.
2. **`/payers` is `/payer-accounts`** on `main`.
3. **Area placement:** `DESIGN.md` §13.5 (normative route-mapping table) places offers, vouchers and payer accounts under Sales and `/audit` under Settings. Section 4's seven-area list is superseded by that table.
4. **The `nav-model.ts` reconciliation in section 4 describes the target.** `main` still has four navigation groups; the seven-area shell is delivered by RT-1708 phase 1.
