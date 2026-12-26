import { Injectable, Module, type OnModuleInit, Inject } from "@nestjs/common";
import { GaugeHandleOwner } from "@data-pulse-2/shared";
import { APP_GUARD } from "@nestjs/core";
import { readdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Pool } from "pg";

import { AuditModule } from "./audit/audit.module";
import { RootLoggerModule } from "./common/root-logger.module";
import { AuthModule } from "./auth/auth.module";
import { DatabaseModule, PG_POOL } from "./database";
import { FailClosedAuthGuard } from "./auth/fail-closed-auth.guard";
import { ConsoleRateLimitGuard } from "./console-rate-limit/console-rate-limit.guard";
import { ConsoleRateLimitModule } from "./console-rate-limit/console-rate-limit.module";
import { PreAuthRateLimitModule } from "./preauth-rate-limit/preauth-rate-limit.module";
import { HealthModule } from "./health/health.module";
import { ErpnextBinViewModule } from "./erp-sync/erpnext-bin-view/erpnext-bin-view.module";
import { ErpnextStockImportModule } from "./erp-sync/erpnext-stock-import/erpnext-stock-import.module";
import { ErpnextItemSetupModule } from "./erp-sync/erpnext-item-setup/erpnext-item-setup.module";
import { ErpnextSupplierBalanceModule } from "./erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.module";
import { ErpnextItemMapModule } from "./erp-sync/erpnext-item-map/erpnext-item-map.module";
import { ErpnextPostingModule } from "./erp-sync/erpnext-posting/erpnext-posting.module";
import { ErpnextProductReconciliationModule } from "./erp-sync/erpnext-product-reconciliation/erpnext-product-reconciliation.module";
import { ErpnextReconciliationModule } from "./erp-sync/erpnext-reconciliation/erpnext-reconciliation.module";
import { ErpnextSyncOpsModule } from "./erp-sync/erpnext-sync-ops/erpnext-sync-ops.module";
import { ErpnextWarehouseMapModule } from "./erp-sync/erpnext-warehouse-map/erpnext-warehouse-map.module";
import { TrackingProfileModule } from "./catalog/tracking-profile/tracking-profile.module";
import { ProductSaleLinesPortModule } from "./sales/product-sale-lines-port.module";
import { ShiftRefundSettlementsModule } from "./sales/shift-refund-settlements.module";
import { ReadDownModule } from "./catalog/read-down/read-down.module";
import { ConnectorModule } from "./connector/connector.module";
import { ErpProvisioningModule } from "./erp-provisioning/erp-provisioning.module";
import { ConnectorHealthModule } from "./connector-health/connector-health.module";
import { PairingModule } from "./pos-terminal-pairing/pairing.module";
import { DeviceRotationModule } from "./pos-terminal-pairing/device-rotation.module";
import { ReconciliationModule } from "./catalog/reconciliation/reconciliation.module";
import { SalesModule } from "./sales/sales.module";
import { SaleSyncOpsModule } from "./sales/sale-sync-ops/sale-sync-ops.module";
import { UnknownItemsModule } from "./catalog/unknown-items/unknown-items.module";
import { LostDemandModule } from "./catalog/lost-demand/lost-demand.module";
import { ContextModule } from "./context/context.module";
import { DeviceHealthModule } from "./device-health/device-health.module";
import { PosPilotReleasesModule } from "./pos-pilot-releases/pos-pilot-releases.module";
import { InventoryModule } from "./inventory/inventory.module";
import { MembershipsModule } from "./memberships/memberships.module";
import { SignupsModule } from "./signups/signups.module";
import { OutboxAdminModule } from "./outbox/admin.module";
import { PosApproversModule } from "./pos-approvers/pos-approvers.module";
import { PosAuditEventsModule } from "./pos-audit-events/pos-audit-events.module";
import { CashierAdmissionsModule } from "./pos-cashier-admissions/cashier-admissions.module";
import { CashierAiSessionsModule } from "./ai/cashier-sessions/cashier-ai-sessions.module";
import { PosOperatorsModule } from "./pos-operators/pos-operators.module";
import { PosShiftsModule } from "./pos-shifts/pos-shifts.module";
import { PayerAccountsModule } from "./settlement/payer-accounts.module";
import { VouchersAdminModule } from "./vouchers-admin/vouchers-admin.module";
import { VouchersPosModule } from "./vouchers-pos/vouchers-pos.module";
import { ShiftClosesModule } from "./shift-closes/shift-closes.module";
import { AiEntitlementsModule } from "./ai-entitlements/ai-entitlements.module";
import { AnswerFeedbackModule, ManagerCatalogModule, ManagerOpsModule, ManagerSalesModule, ManagerShiftModule, ManagerStockModule } from "./ai";
import { CashVariancePolicyModule } from "./cash-variance-policy/cash-variance-policy.module";
import { TenantVatSettingModule } from "./tenant-vat-setting/tenant-vat-setting.module";
import { StoreReceiptDetailsModule } from "./store-receipt-details/store-receipt-details.module";
import { BooksCutoverModule } from "./books-cutover/books-cutover.module";
import { TenantVatSourceModule } from "./tenant-vat-setting/tenant-vat-source.module";
import { OffersModule } from "./offers/offers.module";
import { TenantBrandingModule } from "./tenant-branding/tenant-branding.module";
import { ConsolePeopleModule } from "./console-people/console-people.module";
import { ConsoleSalesModule } from "./console-sales/console-sales.module";
import { MorningBriefingModule } from "./morning-briefing/morning-briefing.module";
import { ConsoleSystemStatusModule } from "./console-system-status/console-system-status.module";
import { CatalogImportModule } from "./catalog/catalog-import/catalog-import.module";
import { ConsoleCatalogModule } from "./catalog/console-catalog/console-catalog.module";
import { PriceChangeSetsModule } from "./pricing/change-sets/price-change-sets.module";
import { PriceInquiryModule } from "./pricing/inquiry/price-inquiry.module";
import { PricingHealthModule } from "./pricing/health/health.module";
import { OfflineSettingsModule } from "./pricing/offline-settings/offline-settings.module";
import { PosPricingModule } from "./pricing/pos-stream/pos-pricing.module";
import { PricingSellPathModule } from "./pricing/pricing-sell-path.module";
import { PricingStoreLifecycleModule } from "./pricing/pricing-store-lifecycle.module";
import { InventoryStoreDirectoryModule } from "./stores/inventory-store-directory.module";
import { InventoryErpStockGapsModule } from "./erp-sync/inventory-erp-stock-gaps.module";
import { TransferErpPortModule } from "./erp-sync/erpnext-posting/transfer-erp-port.module";
import { SaleErpPortModule } from "./erp-sync/erpnext-posting/sale-erp-port.module";
import { ShiftDrawerPostingsModule } from "./erp-sync/shift-drawer-postings.module";
import { PurchaseFeedPortModule } from "./purchasing/purchase-feed-port.module";
import { PurchasingModule } from "./purchasing/purchasing.module";
import { SupplierReturnRequestsModule } from "./purchasing/supplier-return-requests.module";
import { PriceStructureModule } from "./pricing/structure/price-structure.module";
import { StockLevelsModule } from "./catalog/stock-levels/stock-levels.module";
import { ConsoleForceActionsModule } from "./console-force-actions/console-force-actions.module";
import { ConsoleLowStockModule } from "./inventory/low-stock/low-stock.module";
import { ConsoleReorderSuggestionsModule } from "./inventory/reorder-suggestions/reorder-suggestions.module";
import { ConsoleNotSellingModule } from "./inventory/not-selling/not-selling.module";
import { InventoryOpenQuarantineModule } from "./sales/inventory-open-quarantine.module";
import { InventoryPurchaseDatesModule } from "./purchasing/inventory-purchase-dates.module";
import { InventorySalesHistoryModule } from "./sales/inventory-sales-history.module";
import { ConsoleTelemetryModule } from "./console-telemetry/console-telemetry.module";
import { PosTelemetryModule } from "./pos-telemetry/pos-telemetry.module";
import { DevicesModule } from "./devices/devices.module";
import { StoresModule } from "./stores/stores.module";
import { TenantsModule } from "./tenants/tenants.module";
import { PlatformSupportSessionsModule } from "./platform-support-sessions/platform-support-sessions.module";
import { TenantAccessEntitlementModule } from "./tenant-access-entitlement/tenant-access-entitlement.module";
import { CashierSuspensionsModule } from "./cashier-suspensions/cashier-suspensions.module";
import {
  registerDbPoolGauges,
  registerDbMigrationStatusGauge,
} from "./observability/metrics/db.metrics";

/**
 * Nest-aware registrar for the `db_pool_in_use` and `db_pool_waiters`
 * ObservableGauge callbacks (T483 / P4 W1).
 *
 * On `onModuleInit` registers both callbacks against the API's pg.Pool
 * (injected via PG_POOL, exported by AuthModule). On `onModuleDestroy`
 * removes them so the callbacks do not reference a closed pool during
 * graceful shutdown.
 *
 * The pool reads are synchronous in-memory counters — no DB round-trip,
 * no re-entrancy risk, no async I/O.
 */
@Injectable()
class ApiDbPoolGaugeRegistrar extends GaugeHandleOwner implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {
    super();
  }

  onModuleInit(): void {
    this.handle = registerDbPoolGauges({ pool: this.pool });
  }
}

/**
 * Walk upward from `startDir` looking for the pnpm workspace root.
 * Returns the absolute path to the directory that contains
 * `pnpm-workspace.yaml`, or `null` if no such ancestor exists.
 *
 * Exported for unit tests; not part of the public API surface.
 */
export async function findWorkspaceRoot(
  startDir: string,
): Promise<string | null> {
  let current = resolve(startDir);
  // Hard ceiling on traversal depth to avoid infinite loops on broken FS.
  // sequential: walks up one directory at a time and returns at the first match.
  for (let i = 0; i < 32; i += 1) {
    try {
      const sentinel = resolve(current, "pnpm-workspace.yaml");
      const s = await stat(sentinel);
      if (s.isFile()) return current;
    } catch {
      // sentinel not present at this level — keep walking up
    }
    const parent = dirname(current);
    if (parent === current) return null; // reached filesystem root
    current = parent;
  }
  return null;
}

/**
 * Resolve the directory holding up-migration `*.sql` files.
 *
 * Resolution order:
 *   1. `DB_MIGRATIONS_DIR` env var, if set — used verbatim (absolute or
 *      relative to `process.cwd()`).
 *   2. Walk upward from `startDir` to the pnpm workspace root and resolve
 *      `<root>/packages/db/drizzle/`.
 *
 * Returns `null` if neither path can be resolved. Callers MUST treat
 * `null` as a discovery failure (never as "zero migrations").
 *
 * Exported for unit tests.
 */
export async function resolveMigrationsDir(
  startDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const override = env["DB_MIGRATIONS_DIR"];
  if (override !== undefined && override.length > 0) {
    return resolve(override);
  }
  const root = await findWorkspaceRoot(startDir);
  if (root === null) return null;
  return resolve(root, "packages", "db", "drizzle");
}

/**
 * Count UP migration SQL files in `<workspace>/packages/db/drizzle/`.
 *
 * Counting rules:
 *   - Match `^\d{4}_.+\.sql$` (e.g. `0007_catalog.sql`).
 *   - Exclude `*.down.sql` (rollback companions) so the count equals the
 *     up-migration ledger.
 *
 * Throws on any filesystem error (directory missing, unreadable, …) so
 * the caller can fall back to a safe "unknown total" state rather than
 * silently emitting a false-healthy signal.
 *
 * Exported for unit tests.
 */
export async function countMigrationFiles(
  startDir: string = __dirname,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const drizzleDir = await resolveMigrationsDir(startDir, env);
  if (drizzleDir === null) {
    throw new Error(
      "could not locate migrations directory: no DB_MIGRATIONS_DIR override " +
        "and no pnpm-workspace.yaml found in any ancestor of " +
        startDir,
    );
  }
  const files = await readdir(drizzleDir);
  return files.filter(
    (f) => /^\d{4}_.+\.sql$/.test(f) && !f.endsWith(".down.sql"),
  ).length;
}

/**
 * Nest-aware registrar for the `db_migration_status` ObservableGauge
 * callback (T483 / P4 W3).
 *
 * On `onModuleInit` resolves the total migration count from the filesystem,
 * then registers the scrape-time callback. On `onModuleDestroy` removes it
 * so a stale callback doesn't fire against a closed pool.
 *
 * If the filesystem count fails, the gauge falls back to `Number.MAX_SAFE_INTEGER`
 * as the total so `pending=1` is always observed — never a false "applied" signal.
 */
@Injectable()
class ApiDbMigrationStatusGaugeRegistrar extends GaugeHandleOwner implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {
    super();
  }

  async onModuleInit(): Promise<void> {
    let totalMigrations: number;
    try {
      totalMigrations = await countMigrationFiles();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        JSON.stringify({
          level: "warn",
          component: "migration.status.gauge",
          message: "could not count migration files; gauge will report pending until resolved",
          error: message,
        }) + "\n",
      );
      // Unknown total → never mark as applied to avoid a false healthy signal.
      totalMigrations = Number.MAX_SAFE_INTEGER;
    }
    this.handle = registerDbMigrationStatusGauge({
      pool: this.pool,
      totalMigrations,
    });
  }
}

/**
 * Root module.
 *
 * Domain modules wired so far:
 *   - `AuditModule`         — audit event queue producer + global APP_INTERCEPTOR (Scope A)
 *   - `AuthModule`          — sign-in, sign-out, refresh, password-reset (slice 3c)
 *   - `ContextModule`       — active tenant/store switching (US3)
 *   - `TenantsModule`       — tenant CRUD (US2)
 *   - `StoresModule`        — store CRUD within active tenant (US2)
 *   - `MembershipsModule`   — membership revoke (US4, first slice)
 *   - `OutboxAdminModule`   — outbox dead-letter triage (T591, 1C-C1)
 *   - `PosOperatorsModule`  — POS operator sign-in (Wave 1, PR-5)
 *   - `CashierAdmissionsModule` — POS cashier admissions (RT-113 BC2)
 *   - `CashierAiSessionsModule` — POS cashier AI operator sessions (RT-1700)
 *   - `PosApproversModule` — POS approver eligibility (RT-788, RT-114 MA-BC2)
 *   - `DeviceHealthModule` — POS device heartbeat, device health reads and the
 *                             platform version policy (RT-327)
 *   - `PosPilotReleasesModule` — POS pilot release resolver and pilot tenant
 *                             allowlist (RT-1292)
 *   - `PosAuditEventsModule`— POS audit-event batch sync (Wave 2, PR-6)
 *   - `PosTelemetryModule`  — POS device telemetry tunnel to Sentry (RT-1252)
 *
 * Cross-cutting interceptors, the global filter, and the global Zod
 * pipe are registered in `main.ts`.
 */
@Module({
  imports: [RootLoggerModule, DatabaseModule, AuditModule, AuthModule, ContextModule, TenantsModule, PlatformSupportSessionsModule, StoresModule, MembershipsModule, SignupsModule, OutboxAdminModule, PosOperatorsModule, CashierAdmissionsModule, CashierAiSessionsModule, CashierSuspensionsModule, PosApproversModule, DeviceHealthModule, PosPilotReleasesModule, PosAuditEventsModule, PosShiftsModule, ConsoleForceActionsModule, ShiftClosesModule, CashVariancePolicyModule, OffersModule, TenantBrandingModule, TenantVatSettingModule, StoreReceiptDetailsModule, TenantVatSourceModule, BooksCutoverModule, AiEntitlementsModule, TenantAccessEntitlementModule, ErpProvisioningModule, ConsoleSalesModule, MorningBriefingModule, ManagerSalesModule, ManagerOpsModule, ManagerCatalogModule, ManagerShiftModule, ManagerStockModule, AnswerFeedbackModule, ConsoleSystemStatusModule, ConsolePeopleModule, ConsoleCatalogModule, CatalogImportModule, PriceStructureModule, PricingStoreLifecycleModule, PricingSellPathModule, InventoryStoreDirectoryModule, InventorySalesHistoryModule, InventoryOpenQuarantineModule, InventoryErpStockGapsModule, InventoryPurchaseDatesModule, TransferErpPortModule, SaleErpPortModule, PriceInquiryModule, PriceChangeSetsModule, PosPricingModule, OfflineSettingsModule, PricingHealthModule, StockLevelsModule, ConsoleLowStockModule, ConsoleReorderSuggestionsModule, ConsoleNotSellingModule, DevicesModule, UnknownItemsModule, LostDemandModule, PurchaseFeedPortModule, ShiftDrawerPostingsModule, PurchasingModule, SupplierReturnRequestsModule, ReconciliationModule, SalesModule, InventoryModule, ReadDownModule, ErpnextItemMapModule, ErpnextWarehouseMapModule, TrackingProfileModule, ProductSaleLinesPortModule, ShiftRefundSettlementsModule, ErpnextPostingModule, ErpnextReconciliationModule, ErpnextProductReconciliationModule, ErpnextBinViewModule, ErpnextStockImportModule, ErpnextSupplierBalanceModule, ErpnextItemSetupModule, ErpnextSyncOpsModule, SaleSyncOpsModule, PayerAccountsModule, VouchersAdminModule, VouchersPosModule, ConnectorModule, ConnectorHealthModule, PairingModule, DeviceRotationModule, HealthModule, ConsoleTelemetryModule, PosTelemetryModule, ConsoleRateLimitModule, PreAuthRateLimitModule],
  controllers: [],
  providers: [
    ApiDbPoolGaugeRegistrar,
    ApiDbMigrationStatusGaugeRegistrar,
    { provide: APP_GUARD, useClass: FailClosedAuthGuard },
    // RT-619 (RT-574 D1/L9): MUST stay immediately after FailClosedAuthGuard in
    // this array, so request.principal is set and the guard runs before every
    // controller guard and interceptor (a 429 never claims an idempotency key).
    // Pinned by test/console-rate-limit/console-rate-limit.ratchet.spec.ts.
    // Default mode off: no Redis call, no behaviour change (owner O3b).
    { provide: APP_GUARD, useClass: ConsoleRateLimitGuard },
  ],
})
export class AppModule {}
