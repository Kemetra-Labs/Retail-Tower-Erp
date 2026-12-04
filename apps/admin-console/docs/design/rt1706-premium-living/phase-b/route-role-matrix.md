# RT-1706 Phase B — Design-to-route and role matrix

**Status:** Docs only. Reconciled against `origin/main` 01e2ce663 (`src/shell/nav-model.ts`, the role predicates named below, `DESIGN.md` §13.5).
**Purpose:** the inventory every RT-1708 phase must preserve and every RT-1709 check reads. No route is removed, no gate changes.

Roles: **O** owner, **TA** tenant_admin, **SM** store_manager, **SS** store_staff. A platform admin inside a tenant is mapped to `owner` (`roleCodeOf`).
"Gate" is the navigation predicate on `main`; it mirrors the API roles and is **not** an authorisation decision.
"Area / tab" follows the normative route-mapping table in `DESIGN.md` §13.5, which wins over any board or earlier README.

## Tenant destinations

| Route | Gate (predicate) | Roles on `main` | Target area / tab | Sidebar today | Notes |
| --- | --- | --- | --- | --- | --- |
| `/` | `always` | all signed-in | الرئيسية | yes | Pipeline-first Home (§13.6); D10 hides plumbing from SM |
| `/alerts` | `always` | all signed-in | top bar bell | yes | |
| `/search` | `always` | all signed-in | top bar search, `Ctrl K` | yes | |
| `/sales`, `/sales/:saleRef` | `canReadSales` | O, TA, SM | المبيعات | yes | |
| `/sales-daily` | `canReadSales` | O, TA, SM | المبيعات › اليومية (also Reports) | Ctrl K only | navigator-only |
| `/sales-by-store` | `canReadSales` | O, TA, SM | المبيعات › حسب المتجر (also Reports) | Ctrl K only | navigator-only |
| `/shift-closes` | `canReadShiftCloses` | O, TA, SM | المبيعات › إقفالات الورديات | yes | |
| `/offers` | `canReadOffers` | O, TA, SM (SM reads and pauses) | المبيعات › العروض والقسائم | yes | INVENTED placement: owner confirmation open |
| `/vouchers` | `canReadVouchers` | O, TA | المبيعات › العروض والقسائم | yes | INVENTED placement |
| `/payer-accounts` | `canReadPayers` | O, TA | المبيعات › جهات الدفع | yes | INVENTED placement; the route is `/payer-accounts`, not `/payers` |
| `/reports` | `canOpenAnyReport` | O, TA, SM (the sales report items open on `canReadSales`) | التقارير | yes | |
| `/catalog/products`, `/catalog/products/:productId` | `canReadCatalog` | O, TA, SM | الأصناف › الأصناف | yes | P2 reference surface |
| `/catalog/products/:productId/edit` | `canReadCatalog` to open, `canWriteCatalog` to edit (non-retired) | O, TA edit; SM sees a read-only notice (`catalog.edit.readOnly`); a non-reader or an invalid id gets not-available | الأصناف | no | The edit control is hidden from SM; the route is not a 404 for SM |
| `/catalog/import`, `/catalog/import/:batchId/:step?` | `canImportCatalog` | O, TA | الأصناف › استيراد | Ctrl K only | Opens from the list action |
| `/catalog/brands` | `canReadBrands` (= `canReadCatalog`) | O, TA, SM | الأصناف › العلامات التجارية | yes | |
| `/unknown-items` | `canReadUnknownItems` | O, TA, SM | الأصناف › أصناف غير معروفة | yes | |
| `/inventory` | `canReadInventory` | O, TA, SM | المخزون › الحركات | yes | Overview tab is a CONCEPT (no route today) |
| `/inventory/transfers` | `canReadInventory` | O, TA, SM | المخزون › التحويلات | in-page | Route exists on `main` |
| `/inventory/redistribution` | `canReadRedistribution` | O, TA | المخزون › إعادة التوزيع | Ctrl K only | Ships dark (RT-1600) |
| `/purchasing` | `canUseStorePurchasing` | O, TA, SM | المخزون (navigator-only) | Ctrl K only | Purchase posting not live (RT-1693); SM sees suppliers, receipts, returns |
| `/tracking` | `showTrackingNav` | signal-gated (tracked products and tracked selling on) | المخزون › الحجز والاستدعاء | conditional | |
| `/stock-discrepancies` | `canReadStockDiscrepancies` (D10b) | O, TA | المخزون › الفروقات | yes | Hidden from SM |
| `/erp-connection` | `canReadErpStatus` | O, TA | المحاسبة › حالة الربط | yes | |
| `/sales-needing-repair` | `canUseSaleSyncOps` | O, TA | المحاسبة | yes | |
| `/quarantined-sales` | `canUseSaleSyncOps` | O, TA | المحاسبة | yes | |
| `/product-reconciliation` | `canUseProductReconciliation` | O, TA | المحاسبة › مطابقة المنتجات | yes | |
| `/posting-health` | none in `nav-model` | NEEDS VERIFICATION | المحاسبة › صحة التسجيل | no | Route exists; tenant-facing status open (§13.10 item 7) |
| `/audit` | `canSeeSystemDetail` (D10) | O, TA | الإعدادات › سجل التدقيق | yes | Hidden from SM |
| `/stores` | `always` | all signed-in | الإعدادات › المتاجر | yes | |
| `/operators` | `always` | all signed-in | الإعدادات › المستخدمون | yes | |
| `/devices`, `/devices/pairing-codes`, `/devices/download-pos` | `canReadDevices` | O, TA, SM | الإعدادات › الأجهزة | `/devices` yes; the others Ctrl K only | D10a: SM keeps till management, loses ids, build and queue |
| `/settings` | `canOpenSettings` | O, TA | الإعدادات | yes | Owner and tenant admin only; never platform admin as such |
| `/tenants` | `always` | all signed-in | top bar organisation menu | yes | INVENTED placement |
| `/platform/*` | platform admin | platform admin | outside this shell | separate | Unchanged (RT-1589); excluded from RT-1708 |

## Findings from the reconciliation (corrections to Phase A text)

1. **`store_staff` has no Console read access on `main`.** `READ_ROLES` for catalog, sales, shift closes, devices, inventory and offers is owner, tenant_admin and store_manager. The Phase A board shows a `store_staff` read-only catalog view. That view is **not** supported by `main`: treat it as the no-access state and add no permission. Role tests for P2 and P4 use owner, tenant_admin, store_manager and a denied role (store_staff). Whether store_staff can sign in to the Console at all is NOT VERIFIED here.
2. **`/payers` is `/payer-accounts`** on `main`.
3. **Area placement:** Phase A README section 4 grouped payers, vouchers and offers elsewhere and put `/audit` in Settings with a different gate note. `DESIGN.md` §13.5 is normative; this matrix follows it. The INVENTED placements stay open for the owner.
4. **Navigation today is four groups** (`daily`, `stock`, `integration`, `management`) in `nav-model.ts`. The seven-area shell is the target, not shipped (V3-4 has no issue; RT-1708 phase 1 delivers it).
5. **Settings visibility:** Settings is gated to O and TA by `canOpenSettings`; `/stores` and `/operators` are ungated, so a role that cannot open Settings still has those two destinations. RT-1708 phase 1 decides their tab placement without changing a gate (RT-1289 S2).

## Action gates on the Products surface (P2 reference)

| Control | O | TA | SM | SS | Source |
| --- | --- | --- | --- | --- | --- |
| Read list and detail | yes | yes | yes | no (denied) | `canReadCatalog` |
| Import link | yes | yes | hidden | hidden | `canImportCatalog` |
| Edit, retire product | yes (non-retired) | yes (non-retired) | hidden | hidden | `canWriteCatalog` |
| Store override: availability | yes (store scope, non-retired) | yes | yes | hidden | `canWriteOverrides` |
| Store override: tax | editable | editable | read-only note | hidden | `canOverrideTax` |
| Store override: price | never | never | never | hidden | `StoreOverrideDrawer` keeps price |
| Create a single product | no | no | no | no | D9 (RT-768): no `/new` route |

## How RT-1708 and RT-1709 use this

- Every phase PR lists the rows it touches, the gate before and after (it must be identical), and the old URL behaviour.
- Moved pages keep their old URL (redirect) and show the one-time notice of §13.5.
- RT-1709 samples each row for the four roles and records PASS, FAIL or NOT VERIFIED. A destination that disappears for a role that had it is a FAIL, not a design choice.
