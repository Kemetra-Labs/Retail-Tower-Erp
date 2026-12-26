/**
 * What Retail Tower staff may do on each route a staff session can reach (RTV-58).
 *
 * This is the classification only. It changes no request.
 *
 *   - `platform` — running the platform itself, and the caller's own session: a staff account is enough;
 *   - `view`     — a GET that shows one merchant's data;
 *   - `repair:*` — a technical repair in one merchant's account, by group;
 *   - `never`    — not for staff inside a merchant's account: money, prices, stock, people, settings.
 *
 * Adding a route
 * --------------
 * `test/platform-support-sessions/support-access.registry.spec.ts` sweeps the real AppModule and fails
 * when a route that accepts a console session is missing here, or when an entry names no such route.
 * Add the handler under its controller, in the class that fits. In doubt choose `never`: a route that is
 * missing resolves to `never` too (`supportAccessClass`).
 */
export type SupportAccessClass =
  | "platform"
  | "view"
  | "repair:tills"
  | "repair:sync"
  | "repair:connection"
  | "never";

/** Controller class name → handler names. */
type Handlers = Readonly<Record<string, readonly string[]>>;

const PLATFORM: Handlers = {
  // The caller's own session.
  AuthController: ["changePassword", "refresh", "requestEmailVerification", "signOut"],
  ContextController: ["clearStore", "me", "switchStore", "switchTenant"],
  PlatformSupportAccessController: ["end", "list", "report", "request", "startEmergency", "withdraw"],
  PlatformSupportSessionsController: ["current", "end", "open", "renew"],
  // Running the platform.
  FirstOwnerInvitationController: ["cancel", "create", "read"],
  ItemSetupPlatformController: ["setCreationApproval"],
  OutboxAdminController: ["get", "list"],
  OwnerRecoveryController: ["cancel", "complete", "list", "start"],
  PilotReleaseActivationController: ["activate", "list"],
  PilotTenantsController: ["add", "list", "remove"],
  PlatformAuditController: ["listPlatformAuditEvents"],
  PosVersionPolicyController: ["list", "set"],
  ProvisionerCredentialController: ["issue", "revoke", "rotate"],
  TenantAccessEntitlementPlatformController: ["markProvisioned", "requestUnlock"],
  TenantsController: ["create", "list", "read"],
};

/**
 * Some of these reads also bring the merchant's records up to date, whoever opens them: the shipment
 * transfer reads expire lapsed reservations, and the count session reads record late events. A slice
 * that applies the classes must decide what those reads do for staff.
 */
const VIEW: Handlers = {
  ShopOwnerRecoveryController: ["list"],
  ShopSupportAccessController: ["list", "listNotices"],
  AiEntitlementsController: ["read"],
  AuditController: ["listAuditEvents"],
  BooksCutoverController: ["olderPurchases", "read"],
  BooksStartController: ["read"],
  CashVariancePolicyConsoleController: ["storeRead", "storeRevisions", "tenantRead", "tenantRevisions"],
  CashierSuspensionsController: ["list"],
  CatalogImportController: ["errorReport", "get", "preview", "rows", "template"],
  ConnectorHealthReadController: ["detail", "list"],
  ConnectorRegistrationController: ["list"],
  ConsoleCashDifferencesController: ["list"],
  ConsoleCashierExceptionsController: ["summary"],
  ConsoleCatalogController: ["get", "list", "listBrands", "listCategories"],
  ConsoleForceActionsController: ["getForceClosePreview", "getOpenShiftsSummary", "listOpenShifts"],
  ConsoleLowStockController: ["list"],
  ConsoleNotSellingController: ["list"],
  ConsolePeopleController: ["listPeopleNames"],
  ConsoleReorderSuggestionsController: ["explain", "list"],
  ConsoleSalesByProductController: ["byProduct"],
  ConsoleSalesByStoreController: ["byStore"],
  ConsoleSalesChangeController: ["change"],
  ConsoleSalesController: ["get", "list"],
  ConsoleSalesSummaryController: ["summary"],
  ConsoleSystemStatusController: ["systemStatus"],
  ItemSetupConsoleController: ["list", "read"],
  // A member's own setting; a support session has none.
  MorningBriefingController: ["read"],
  ConsoleUnusualResultsController: ["list"],
  CountSessionsController: [
    "getCountSelfApprovalSetting",
    "getCountSession",
    "listCountLateEventFindings",
    "listCountSessions",
    "listCountVarianceLines",
  ],
  CountSessionsSettingController: ["getCountSessionsSetting"],
  DeviceBuildsController: ["baseline"],
  DeviceHealthController: ["get", "list"],
  DevicesController: ["get", "impact", "list"],
  ErpnextItemMapController: ["list"],
  ErpnextProductReconciliationController: ["listBacklog", "listResults", "listRuns"],
  ErpnextReconciliationController: ["getRun", "listExpiredHeldPostings", "listPostingBacklog", "listResults"],
  ErpnextSyncOpsController: ["getSummary", "listPostingBacklog", "listReconciliationRuns"],
  ErpnextWarehouseMapController: ["getTransit", "list"],
  InventoryController: ["getOnHand", "listStockLocations", "listStockMovements"],
  InventoryPositionEventsController: ["getReturnLandingPolicy"],
  InventorySafetyController: [
    "getInventoryRecall",
    "getSafetyTtlSetting",
    "getTrackingHold",
    "listInventoryRecalls",
    "listInventorySafetyFindings",
    "listTrackingHolds",
    "listTrackingIdentityExpiryCorrections",
  ],
  LostDemandController: ["consoleGetLostDemandSummary"],
  NegativeOnHandController: ["listErpnextNegativeOnHand", "listErpnextNegativeOnHandStores"],
  OffersConsoleController: ["get", "list", "versions"],
  OfflineSettingsController: ["storeRead", "tenantRead"],
  PairingCodesController: ["list"],
  PayerAccountsController: ["list"],
  PriceChangeSetsController: ["get", "list", "preview"],
  PriceInquiryController: ["explain", "price", "timeline"],
  PriceStructureController: ["getBook", "listBooks", "listZoneStores", "storeMemberships"],
  PricingHealthController: ["listFindings", "storeHealth"],
  PurchaseOrderController: [
    "consoleGetPurchaseOrder",
    "consoleGetPurchaseOrdersSetting",
    "consoleListPurchaseOrders",
  ],
  PurchasingController: [
    "consoleGetGoodsReceipt",
    "consoleGetSupplier",
    "consoleGetSupplierBalance",
    "consoleGetSupplierBalanceReading",
    "consoleGetSupplierInvoice",
    "consoleListGoodsReceipts",
    "consoleListSupplierInvoices",
    "consoleListSupplierPayments",
    "consoleListSupplierReturns",
    "consoleListSuppliers",
  ],
  RedistributionProposalsController: ["getRedistributionProposal", "listRedistributionProposals"],
  SaleLineFindingsController: ["listSaleLineFindings"],
  SaleQuarantineOpsController: ["get", "list"],
  SaleSyncOpsController: ["getAuditTimeline", "getStatus", "listNeedsRepair"],
  ShiftClosesController: ["get", "list"],
  ShipmentTransfersController: [
    "getShipmentTransfer",
    "listShipmentTransferReceipts",
    "listShipmentTransfers",
  ],
  ShipmentTransfersSettingController: ["getShipmentTransfersSetting"],
  StockLevelsController: ["read"],
  StoresController: ["list", "previewTimezoneChange", "read"],
  TenantAccessEntitlementConsoleController: ["read"],
  TenantBrandingConsoleController: ["read"],
  StoreReceiptDetailsConsoleController: ["read"],
  TenantVatSettingController: ["read", "revisions"],
  TenantsController: ["listMembers"],
  TrackedSellingSettingController: ["getTrackedSellingSetting"],
  TrackingIdentitiesController: [
    "getTrackingIdentity",
    "getTrackingIdentityPositions",
    "listTrackingIdentities",
  ],
  TrackingProfileController: ["get", "getTenantTrackingSummary"],
  TrackingResolutionController: ["listTrackingResolutionQueue"],
  UnknownItemsController: ["tenantAdminInspectUnknownItem", "tenantAdminListUnknownItems"],
  VouchersAdminController: ["get", "list"],
  WriteOffApprovalsController: ["getWriteOffLimit", "getWriteOffRequest", "listWriteOffRequests"],
  WriteOffBatchesController: ["listWriteOffBatches"],
};

const REPAIR_TILLS: Handlers = {
  DevicesController: ["retire", "revoke"],
  PairingCodesController: ["cancel"],
};

const REPAIR_SYNC: Handlers = {
  ErpnextProductReconciliationController: ["triggerRun"],
  // `repairPosting` also takes opening stock and opening ledger items, which are not a staff repair: the
  // slice that applies this class must refuse those kinds.
  ErpnextReconciliationController: ["reResolvePosting", "repairPosting", "repairStock", "triggerRun"],
  // Captures a sale the till already made.
  SaleQuarantineOpsController: ["repair"],
  SaleSyncOpsController: ["repair"],
};

const REPAIR_CONNECTION: Handlers = {
  ConnectorAdoptionController: ["adopt"],
  ConnectorRegistrationController: ["disable", "issue", "register", "revoke", "rotate"],
  // A suggestion only; the merchant confirms it.
  ErpnextItemMapController: ["suggest"],
};

const NEVER: Handlers = {
  ItemSetupConsoleController: ["askAgain", "chooseUnit", "setMode"],
  ShopOwnerRecoveryController: ["cancel"],
  MorningBriefingController: ["write"],
  ShopSupportAccessController: ["approve", "closeReview", "decline", "markNoticeSeen", "stop"],
  AiEntitlementsController: ["optOut"],
  AnswerFeedbackController: ["rate"],
  BooksCutoverController: ["offerAgain", "submit"],
  BooksStartController: ["set"],
  CashVariancePolicyConsoleController: ["storePublish", "tenantPublish"],
  CashierSuspensionsController: ["reactivate", "suspend"],
  CatalogImportController: [
    "cancel",
    "publish",
    "replaceFile",
    "resolve",
    "setMapping",
    "upload",
    "validate",
  ],
  ConsoleCatalogWriteController: [
    "addIdentifier",
    "create",
    "createBrand",
    "createCategory",
    "renameBrand",
    "renameCategory",
    "retire",
    "retireCategory",
    "retireIdentifier",
    "retireOverride",
    "setDefaultPrice",
    "update",
    "upsertOverride",
  ],
  ConsoleForceActionsController: ["forceCloseShift"],
  CountSessionsController: [
    "approveCountSession",
    "cancelCountSession",
    "createCountSession",
    "recordCountObservations",
    "requestCountRecount",
    "resolveCountLateEvent",
    "setCountSelfApprovalSetting",
    "submitCountSession",
    "takeCountCut",
  ],
  CountSessionsSettingController: ["setCountSessionsSetting"],
  ErpnextItemMapController: ["confirm", "retire"],
  ErpnextProductReconciliationController: ["repair"],
  ErpnextWarehouseMapController: ["retire", "retireTransit", "set", "setTransit"],
  InventoryController: ["createStockMovement", "recordStockCount"],
  InventoryPositionEventsController: ["createRelocation", "createStatusMove", "setReturnLandingPolicy"],
  InventorySafetyController: [
    "correctTrackingIdentityExpiry",
    "createInventoryRecall",
    "placeQualityHold",
    "releaseTrackingHold",
    "setSafetyTtlSetting",
  ],
  InvitationsController: ["invite"],
  ManagerCatalogController: ["explain"],
  ManagerOpsController: ["explain"],
  ManagerSalesController: ["explain"],
  ManagerShiftController: ["explain"],
  ManagerStockController: ["explain"],
  MembershipsController: ["revoke", "update"],
  OffersConsoleController: [
    "archive",
    "create",
    "end",
    "pause",
    "preview",
    "publish",
    "resume",
    "updateDraft",
  ],
  OfflineSettingsController: ["storePublish", "tenantPublish"],
  PairingCodesController: ["issue"],
  PayerAccountsController: ["create", "update"],
  // Issues a download link for the till installer, which is not merchant data.
  PilotReleasesController: ["latest"],
  PriceChangeSetsController: [
    "approve",
    "cancel",
    "create",
    "publish",
    "reject",
    "rollback",
    "submit",
    "update",
    "validate",
  ],
  PriceStructureController: ["createBook", "createZone", "retireZone"],
  PurchaseOrderController: [
    "consoleCancelPurchaseOrder",
    "consoleClosePurchaseOrder",
    "consoleCreatePurchaseOrder",
    "consoleSetPurchaseOrdersSetting",
  ],
  PurchasingController: [
    "consoleCreateGoodsReceipt",
    "consoleCreateSupplier",
    "consoleCreateSupplierInvoice",
    "consoleCreateSupplierPayment",
    "consoleCreateSupplierReturn",
    "consoleRequestSupplierReturn",
    "consoleRequestSupplierBalanceReading",
    "consoleUpdateSupplier",
  ],
  ReconciliationController: [
    "tenantAdminCreateProductFromUnknownItem",
    "tenantAdminLinkUnknownItem",
    "tenantAdminReopenUnknownItem",
  ],
  RedistributionProposalsController: [
    "acceptRedistributionProposal",
    "createRedistributionProposal",
    "rejectRedistributionProposal",
    "reviewRedistributionProposal",
  ],
  SaleQuarantineOpsController: ["writeOff"],
  ShipmentTransfersController: [
    "approveShipmentTransfer",
    "cancelShipmentTransfer",
    "closeShipmentTransfer",
    "createShipmentTransfer",
    "dispatchShipmentTransfer",
    "recordShipmentTransferReceipt",
  ],
  ShipmentTransfersSettingController: ["setShipmentTransfersSetting"],
  StockLevelsController: ["retireStore", "retireTenant", "setStore", "setTenant"],
  StoreDeletionController: ["delete", "preview", "reauthenticate"],
  StoresController: ["create", "softDelete", "update"],
  TenantBrandingConsoleController: ["preview", "remove", "save"],
  StoreReceiptDetailsConsoleController: ["save"],
  TenantVatSettingController: ["publish"],
  TenantsController: ["softDelete", "update"],
  TrackedSellingSettingController: ["setTrackedSellingSetting"],
  TrackingProfileController: ["set"],
  TrackingResolutionController: ["bindTrackingResolution"],
  UnknownItemsController: ["tenantAdminBulkDismissUnknownItems", "tenantAdminDismissUnknownItem"],
  VouchersAdminController: ["cancel", "issue"],
  WriteOffApprovalsController: [
    "approveWriteOffRequest",
    "cancelWriteOffRequest",
    "createWriteOffRequest",
    "rejectWriteOffRequest",
    "requestTransferShortClose",
    "setWriteOffLimit",
  ],
};

const BY_CLASS: Readonly<Record<SupportAccessClass, Handlers>> = {
  platform: PLATFORM,
  view: VIEW,
  "repair:tills": REPAIR_TILLS,
  "repair:sync": REPAIR_SYNC,
  "repair:connection": REPAIR_CONNECTION,
  never: NEVER,
};

/** Every classified route as `[Controller.handler, class]`, in declaration order (duplicates kept). */
export const SUPPORT_ACCESS_ENTRIES: ReadonlyArray<readonly [string, SupportAccessClass]> = (
  Object.entries(BY_CLASS) as Array<[SupportAccessClass, Handlers]>
).flatMap(([accessClass, controllers]) =>
  Object.entries(controllers).flatMap(([controller, handlers]) =>
    handlers.map((handler) => [`${controller}.${handler}`, accessClass] as const),
  ),
);

const CLASS_BY_HANDLER: ReadonlyMap<string, SupportAccessClass> = new Map(SUPPORT_ACCESS_ENTRIES);

/** The class of `Controller.handler` (`handlerKey`); a route that is not listed is `never`. */
export function supportAccessClass(key: string): SupportAccessClass {
  return CLASS_BY_HANDLER.get(key) ?? "never";
}
