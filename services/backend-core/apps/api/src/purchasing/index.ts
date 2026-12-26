/**
 * The public surface of `purchasing` (RT-1453): the only file other api modules import (besides its `*.module.ts`).
 * A port that touches the database takes the caller's `PoolClient`. `tools/module-boundaries` enforces this.
 */
export { purchasePostedBefore, supplierNames } from "./opening-parties";
/** RTV-81: the settings lock and the Connector readiness the books start date shares with purchase posting. */
export { unmetPurchaseConnectorReadiness, unpostedPurchasesFrom } from "./purchase-posting-activation.service";
export { lockPurchasingSettings } from "./purchasing.store";
/** RTV-127: what is still open on the purchases from before the books start, which the opening must carry. */
export { olderPurchases, olderReturnsWaiting, type OlderPurchases } from "./older-purchases";
