/**
 * Public surface of `@data-pulse-2/db`.
 *
 * The `./schema` subpath remains the canonical source for table objects;
 * importing from here gets you the helpers + middleware + schema in one
 * spot. The CLI (src/cli/migrate.ts) is reached via the `bin` entry, not
 * via this barrel.
 *
 * Named re-exports (not `export *`) from audit-insert intentionally omit
 * `_makeInsertAuditEvent` — that internal seam is for tests only and must
 * not become part of the package's public API.
 */
export * from "./schema";
export { LOCALE_V1 } from "./locale";
export * from "./helpers/with-tenant";
export { isTenantRestricted, readTenantAccessState } from "./helpers/tenant-access";
export {
  sweepErpProvisioning,
  type SweepInput as ErpProvisioningSweepInput,
  type SweepResult,
} from "./helpers/erp-provisioning-sweep";
export * from "./middleware/tenant-context";
export { listAllTenantIds } from "./helpers/all-tenant-ids";
export {
  isTenantStore,
  readStoreDays,
  UNUSUAL_MIN_WEEKS,
  UNUSUAL_WEEKS,
  type CurrencyDay,
  type StoreDay,
  type UnusualFinding,
  type UnusualKind,
} from "./helpers/unusual-sales";
export {
  CASH_DIFFERENCE_LIMITS,
  readCashDifferences,
  type StoreCashDifferences,
} from "./helpers/cash-differences";
export { postingFailedSql, type PostingClosedReason } from "./helpers/posting-failure";
export {
  booksOpenedAtSql,
  booksWaitSql,
  closeBooksHistory,
  readBooksWait,
  releaseWaitingPostings,
  settleReceiptsOfClosedDispatches,
  type BooksWait,
} from "./helpers/books-opening";
export { reheadInOrder } from "./helpers/posting-rehead";
export { assertPricingAuthoritySupported, BUILD_SUPPORTS_PRICING_AUTHORITY, PRICING_RUNTIME_APPLICATION_NAME } from "./helpers/pricing-startup-guard";
export { runWithSystemPrivilege, type SystemContext, type SystemPrivilege } from "./middleware/system-privilege";
export { ERP_PROVISIONING_ALLOWED_TRANSITIONS, erpProvisioningTransitionAllowed } from "./helpers/erp-provisioning-transitions";
export { insertAuditEvent, type AuditEventInsertRow } from "./helpers/audit-insert";
export * from "./outbox";
export {
  lockPostingFeedSequence,
  POSTING_FEED_LOCK_NAMESPACE,
} from "./helpers/posting-feed-lock";
export {
  EXPIRED_HELD_LINES_SQL,
  EXPIRED_HOLD_WAS_RELEASED_SQL,
  RESOLUTION_TRACKING_COLUMNS,
  resolutionTrackingJoin,
  resolutionTrackingSelect,
  resolutionTrackingSelectReleasingExpired,
} from "./helpers/posting-resolution-tracking";
export { LOST_CREDIT_SALE_MESSAGE, recordLostCreditSale } from "./helpers/credit-reversal-message";
export {
  AI_USAGE_RESERVATION_LOCK_NAMESPACE,
  listExpiredAiReservations,
  settleAiReservation,
  type AiUsageTelemetry,
  type AiUsageTerminalKind,
  type ExpiredAiReservationQuery,
  type SettleAiReservationInput,
  type SettleAiReservationResult,
} from "./helpers/ai-usage-settle";
export {
  AWAITING_POSTING_INTENT,
  INVENTORY_SETTINGS_LOCK_NAMESPACE,
  linkEffectsToPostingIntent,
  readSaleEffectsActivation,
  writeReturnEffects,
  writeSaleLineEffects,
  writeVoidEffects,
  type LinkEffectsInput,
  type ReturnEffectsInput,
  type SaleEffectsInput,
  type SaleEffectsOutcome,
  type SkippedEffectLine,
  type VoidEffectsInput,
} from "./helpers/inventory-effects/sale-effects";
export {
  commitResolvedSale,
  type ResolvedSaleInput,
  type ResolvedSaleOutcome,
} from "./helpers/inventory-effects/tracking-resolution";
export {
  activateSaleEffects,
  anchorStoreAfterActivation,
  compareAnchorsToBin,
  LATEST_BIN_CTES,
  type ActivateSaleEffectsInput,
  type AnchorStoreInput,
  type ActivationOutcome,
  type ActivationRefusal,
  type ActivationRefusalCode,
  type AnchorComparisonRow,
  type AnchoredStore,
  type StoreAnchorOutcome,
  type StoreAnchorRefusal,
  type StoreAnchorRefusalCode,
} from "./helpers/inventory-effects/activation";
export {
  listMapsUnit,
  unitMapOf,
  unitsMatch,
  unitsMatchSql,
  type UnitMap,
} from "./helpers/inventory-effects/unit-map";
export {
  applyTrackingMasterEvidence,
  birthBatchIdentity,
  correctExpiryFromErpEvidence,
  ERP_EVIDENCE_REASON_CODE,
  IDENTITY_BIRTH_LOCK_NAMESPACE,
  lockIdentityBirth,
  lotCodeFromBatchName,
  recordIdentityBirth,
  type BatchBirthInput,
  type BirthEvidence,
  type BirthOutcome,
  type BirthRefusal,
  type TrackingMasterSummary,
} from "./helpers/inventory-effects/identity-birth";
export {
  hasUndatedErpBatchSince,
  lastReportedErpExpiry,
  latestErpBatchExpiriesRelationSql,
  outlives,
  recordErpBatchExpiries,
  type ErpBatchExpiry,
  type RecordedErpExpiry,
} from "./helpers/inventory-effects/erp-batch-expiry";
export {
  anchorTrackedIdentities,
  hasIdentityAnchor,
  readIdentityPositions,
  readUntrackedTrackedEffects,
  SINCE_IDENTITY_ANCHOR,
  type AnchoredIdentityStore,
  type AnchorTrackedIdentitiesInput,
  type IdentityAnchorOutcome,
  type IdentityAnchorRefusal,
  type IdentityAnchorRefusalCode,
  type IdentityPosition,
} from "./helpers/inventory-effects/identity-anchor";
export {
  buildCutoverEquivalenceReport,
  isStorePendingAware,
  readPendingAwarePositions,
  readSwitchDifferences,
  type CutoverEquivalenceRow,
  type PendingAwarePosition,
  type SwitchDifference,
} from "./helpers/inventory-effects/pending-aware";
export { hasUnsettledLateEvent, lateEventsSettledBy } from "./helpers/inventory-effects/late-events-settled";
export { IS_POSTED_WRITE_OFF, IS_SHIPMENT_LEG, IS_WRITE_OFF_ALREADY_COUNTED, notInAnchor, SINCE_ANCHOR, visibleIn } from "./helpers/inventory-effects/settled-by-count";
export {
  countLineRefusals,
  hasEarlierMovementOpen,
  hasHeldErpStock,
  latestAnchorActivatedAt,
  NO_BOOK_FAULT,
  doubtfulBookReadAt,
  openDivergenceReadAt,
  settledByCountSince,
  SITE_TIMEZONE_CHANGED,
  unansweredCountWorkItems,
  wasCutBeforeAnchor,
  wasRefusedForSiteZone,
  type UnansweredCountWorkItem,
} from "./helpers/inventory-effects/count-evidence";
export {
  decideEffectLine,
  returnLineEffectKey,
  saleLineEffectKey,
  SKIPPED_EFFECT_REASONS,
  voidEffectKey,
  type EffectLineDecision,
  type EffectLineFacts,
  type SaleEffectEvent,
  type SkippedEffectReason,
} from "./helpers/inventory-effects/effect-lines";
export { isPieceUnit, isSameSaleUnit, pieceUnitNames, sameSaleUnitSql } from "./helpers/inventory-effects/piece-units";
export {
  createStockReconciliationRun,
  failStockReconciliationRun,
  STOCK_RECONCILIATION_RUN_COLUMNS,
  stockRunReportCompleteSql,
  type CreateStockReconciliationRunInput,
  type CreateStockReconciliationRunResult,
  type FailStockReconciliationRunInput,
  type StockReconciliationRunFailureReason,
  type StockReconciliationRunRow,
  type StockReconciliationRunTrigger,
} from "./helpers/stock-reconciliation-run";
export { compareCodeUnits } from "./helpers/pricing/compare-code-units";
export { minorUnitExponent } from "./helpers/pricing/iso4217-minor-units";
export { IANA_TIMEZONE_PATTERN, isIanaTimezoneShape } from "./helpers/pricing/iana-timezone";
export {
  assertTimeZone,
  formatInstantInZone,
  instantToWallClock,
  localWallClockToInstant,
} from "./helpers/pricing/store-local-time";
export { representablePrice } from "./helpers/pricing/representable-price";
export {
  eventInterval,
  isKeyEvent,
  isStoreMembership,
  membershipInterval,
  resolvePrice,
  traceResolution,
  usableBook,
  visibleAt,
  type Interval,
  type LayerEval,
  type ResolutionKey,
  type ResolutionTrace,
} from "./helpers/pricing/resolve";
export { nextChange, priceBoundaries, resolveTimeline, resolveTimelineAfter, type TimelineSegment } from "./helpers/pricing/timeline";
export type {
  PriceResolution,
  PriceScope,
  ResolutionData,
  ResolutionPriceBook,
  ResolutionPriceEvent,
  ResolutionStore,
  ResolutionZoneMembership,
} from "./helpers/pricing/types";
export {
  DEVICE_CLOCK_AHEAD_TOLERANCE_MS,
  evaluateSaleLinePricing,
  normalizePriceScale4,
  type ClockState,
  type CriticalKeyChange,
  type EpisodeIncidents,
  type EvaluateSaleLineInput,
  type RevalidationCaptureInput,
  type RevalidationFindingDraft,
  type RevalidationLineInput,
  type RevalidationProvenanceInput,
} from "./helpers/pricing/sale-revalidation";
export {
  revalidateDeviceEpisodesOnIncidents,
  revalidateSalePricing,
} from "./helpers/pricing/pricing-sale-revalidation";
export {
  loadPricingBook,
  loadPricingEvents,
  loadPricingMemberships,
  mapPricingEventRow,
  pricingLocalTextSql,
  pricingVisibleAtSql,
  pricingWallClock,
  SELECT_PRICING_EVENT_SQL,
  type PricingEventRow,
} from "./helpers/pricing/pricing-data-loader";
