import type { inventory as ar } from "../ar/inventory";
import type { MessagesOf } from "../types";

export const inventory: MessagesOf<typeof ar> = {
  // --- Navigation (under the Inventory section) ----------------------------------
  "inventory.nav.label": "Stock movements",
  "inventory.counts.link": "Stock counts for this store",

  // --- Shared states ----------------------------------------------------------
  "inventory.scopePrompt": "Choose a tenant from the scope bar to see inventory.",
  "inventory.retry": "Retry",
  "inventory.inlineError": "This section could not be refreshed. Showing the last successful read.",
  "inventory.error.session": "Your session has ended. Sign in again.",
  "inventory.error.forbidden": "This section is not available to your role.",
  "inventory.error.rejected": "The server rejected this request.",
  "inventory.error.rateLimited": "Too many requests in a short time. Wait a moment, then retry.",
  "inventory.error.keyConflict":
    "This attempt's key was used for another command, so nothing was recorded. Check the details, then press the button again.",
  "inventory.error.rateLimitedFor": {
    one: "Too many requests in a short time. Retry in 1 second.",
    other: "Too many requests in a short time. Retry in {count} seconds.",
  },
  "inventory.value.unknown": "Unknown",
  "inventory.value.notRecorded": "Not recorded",
  "inventory.value.none": "—",
  "inventory.note.readOnly": "Read only. No movement, transfer or count is recorded here.",
  "inventory.note.erpBook":
    "Balances here are derived from Retail Tower movements. ERPNext book stock is on Stock discrepancies.",

  // --- RT-1016: header band facts (each from a served read) ---------------------
  "inventory.band.store.label": "Store summary",
  "inventory.band.locations": "Stock locations",
  "inventory.band.activeLocations": "Active",
  "inventory.band.onHand.label": "On-hand summary",

  // --- Store picker -------------------------------------------------------------
  "inventory.stores.subTenant":
    "Stores of {tenant}. Choose one to see its stock locations and movement ledger.",
  "inventory.stores.caption": "Stores available to you",
  "inventory.stores.col.store": "Store",
  "inventory.stores.loadingNoun": "stores",
  "inventory.stores.loadFailed": "Stores could not be loaded.",
  "inventory.stores.empty": "No stores are available to you in this tenant.",

  // --- One store ------------------------------------------------------------------
  "inventory.store.back": "All stores",
  "inventory.store.title": "Store inventory",
  "inventory.store.sub": "This store's stock locations and every stock movement, newest first.",
  "inventory.store.notFound": "This store is not available.",

  "inventory.locations.title": "Stock locations",
  "inventory.locations.caption": "The store's stock locations, primary first",
  "inventory.locations.col.name": "Name",
  "inventory.locations.col.code": "Code",
  "inventory.locations.col.kind": "Kind",
  "inventory.locations.col.active": "Status",
  "inventory.locations.kind.primary": "Primary",
  "inventory.locations.kind.storage": "Storage",
  "inventory.locations.active": "Active",
  "inventory.locations.inactive": "Inactive",
  "inventory.locations.loadingNoun": "stock locations",
  "inventory.locations.loadFailed": "Stock locations could not be loaded.",
  "inventory.locations.empty": "This store has no stock locations.",

  "inventory.movements.title": "Stock movement ledger",
  "inventory.movements.sub":
    "Every movement at the store, for every product and with no product. Open a product to see its on-hand.",
  "inventory.movements.caption": "Stock movements, newest first",
  "inventory.movements.col.occurredAt": "Occurred",
  "inventory.movements.col.type": "Type",
  "inventory.movements.col.product": "Product",
  "inventory.movements.col.quantity": "Quantity",
  "inventory.movements.col.position": "Location and status",
  "inventory.movements.col.reason": "Reason",
  "inventory.movements.col.erp": "ERPNext state",
  "inventory.movements.adhoc": "No product",
  "inventory.movements.openProduct": "Open on-hand for product {ref}",
  "inventory.movements.loadingNoun": "stock movements",
  "inventory.movements.loadFailed": "Stock movements could not be loaded.",
  "inventory.movements.empty": "No stock movements at this store yet.",
  "inventory.movements.loadMore": "Load older movements",

  // --- Modern concept 2/6: the ledger's details toggle (rule 1) ---------------
  "inventory.movements.showMore": "Show more details",
  "inventory.movements.showLess": "Show fewer details",

  "inventory.movementType.inbound": "Inbound",
  "inventory.movementType.outbound": "Outbound",
  "inventory.movementType.adjustment": "Adjustment",
  "inventory.movementType.transfer_out": "Transfer out",
  "inventory.movementType.transfer_in": "Transfer in",
  "inventory.movementType.count_correction": "Count correction",

  "inventory.status.sellable": "Sellable",
  "inventory.status.return_inspection": "Return inspection",
  "inventory.status.quality_hold": "Quality hold",
  "inventory.status.damaged": "Damaged",
  "inventory.status.expired": "Expired",
  "inventory.status.recall_hold": "Recall hold",

  "inventory.integration.not_posted": "No posting needed",
  "inventory.integration.pending": "Posting pending",
  "inventory.integration.confirmed": "Confirmed by ERPNext",
  "inventory.integration.rejected": "Rejected by ERPNext",
  "inventory.integration.reconciliation_required": "Needs reconciliation",
  "inventory.integration.external": "From ERPNext",
  "inventory.integration.erp_absorbed": "Already in the ERPNext count",
  "inventory.integration.erp_neutral": "Not sent to ERPNext",

  // --- One product at one store --------------------------------------------------
  "inventory.product.back": "Store movement ledger",
  "inventory.product.title": "Product on-hand at this store",
  "inventory.product.sub": "Product {ref}",
  "inventory.product.notFound": "This product is not available at this store.",

  "inventory.onHand.title": "Physical on-hand",
  "inventory.onHand.physical": "Physical on-hand",
  "inventory.onHand.sellable": "Sellable, all locations",
  "inventory.onHand.byStatus": "On-hand by inventory status",
  "inventory.onHand.col.status": "Status",
  "inventory.onHand.col.quantity": "Quantity",
  "inventory.onHand.negative": "On-hand is below zero. It is recorded and flagged, never refused.",
  "inventory.onHand.note":
    "Computed on read from this product's movements at the store, across every location. Not ERPNext book stock.",
  "inventory.onHand.loadingNoun": "on-hand",
  "inventory.onHand.loadFailed": "On-hand could not be loaded. The balance is unknown.",

  // --- Modern concept 2/6: the product page's smart insight (rule 4) -----------
  "inventory.insight.title": "What this balance means",
  "inventory.insight.allSellable": "All on-hand stock is sellable.",
  "inventory.insight.otherStatuses":
    "Stock also sits in other statuses — the by-status table below shows where.",

  // --- RT-1579: the stock quantities panel (Available To Sell and its facts) ---
  "inventory.availability.title": "Stock quantities",
  "inventory.availability.note":
    "Each figure is a different quantity. Available to sell is computed on the server at the store's primary location. It is not ERPNext book stock.",
  "inventory.availability.asOf": "As of {time}",
  "inventory.availability.loadingNoun": "stock quantities",
  "inventory.availability.group.store": "Whole store",
  "inventory.availability.group.ats": "Available to sell, primary location",
  "inventory.availability.group.outside": "Not part of available to sell",
  "inventory.availability.sellableAll": "Sellable, all locations",
  "inventory.availability.primarySellable": "Sellable at the primary location",
  "inventory.availability.expired": "Less: expired tracked lots",
  "inventory.availability.reserved": "Less: active reservations",
  "inventory.availability.safety": "Less: safety protection",
  "inventory.availability.ats": "Available to sell",
  "inventory.availability.inTransitInbound": "In transit, inbound",
  "inventory.availability.inTransitOutbound": "In transit, outbound",
  "inventory.availability.onOrder": "On order",
  "inventory.availability.onOrderNone": "Not available yet",
  "inventory.availability.hint.physical": "All locations, every status",
  "inventory.availability.hint.sellableAll": "Only the sellable status",
  "inventory.availability.hint.primarySellable": "The only location sold from",
  "inventory.availability.hint.expired": "Sellable stock past its expiry date",
  "inventory.availability.hint.reserved": "Reserved and not yet lapsed",
  "inventory.availability.hint.safety": "Held back by a safety-stock policy",
  "inventory.availability.hint.inTransitInbound": "On its way here; counts only once received",
  "inventory.availability.hint.inTransitOutbound": "Already left this store",
  "inventory.availability.hint.onOrder": "Ordered from suppliers, not yet received",
  "inventory.availability.negative":
    "Available to sell is below zero. It is shown as computed and never raised to zero.",

  "inventory.tracking.title": "Batches and serials",
  "inventory.tracking.caption": "This product's tracking identities",
  "inventory.tracking.col.kind": "Kind",
  "inventory.tracking.col.code": "Code",
  "inventory.tracking.col.expiry": "Expiry date",
  "inventory.tracking.col.manufactured": "Manufactured on",
  "inventory.tracking.kind.batch": "Batch",
  "inventory.tracking.kind.serial": "Serial",
  "inventory.tracking.loadingNoun": "tracking identities",
  "inventory.tracking.loadFailed": "Tracking identities could not be loaded.",
  "inventory.tracking.empty": "No batches or serials are recorded for this product.",
  "inventory.tracking.loadMore": "Load more",

  // --- RT-436: ERP Book label and the status-disposition action ---------------
  "inventory.onHand.erpBook": "ERP Book (ERPNext snapshot)",
  "inventory.onHand.erpBookLink": "See this store's ERPNext snapshot",
  "inventory.onHand.erpBookNone": "Not shown for your role",
  "inventory.onHand.erpBookNote":
    "ERP Book is ERPNext's own recorded quantity. It is not read per product here, so no number is shown; the ERPNext snapshot view holds it.",
  "inventory.move.title": "Move stock between statuses",
  "inventory.move.sub":
    "Reclassify stock that is already at this store, for example Sellable to Damaged. Physical on-hand does not change.",
  "inventory.move.unitUnknown": "The stocking unit is not known, so a move cannot be recorded:",
  "inventory.move.from": "Move from",
  "inventory.move.to": "Move to",
  "inventory.move.reason": "Reason",
  "inventory.move.quantity": "Quantity",
  "inventory.move.location": "Location",
  "inventory.move.location.primary": "Primary location",
  "inventory.move.note": "Note",
  "inventory.move.optional": "(optional)",
  "inventory.move.submit": "Record status move",
  "inventory.move.recorded":
    "Status move recorded. The quantities above are re-read from the server.",
  "inventory.move.note.physical":
    "The server decides who may move stock and between which statuses; the reason for any refusal shows here.",
  "inventory.move.failed":
    "No confirmation arrived, so it is not known whether the move was recorded. Press the same button again before you change anything or leave: it will not be recorded twice.",
  "inventory.move.failedChanged":
    "The details on screen are not the ones you sent. The move you sent may already be recorded, so look for it in Stock movements before you send this one.",
  "inventory.move.attemptRefused": "This attempt was refused",
  "inventory.move.earlier":
    "An earlier move from this form may already be recorded: no confirmation of it arrived. Look for it in Stock movements.",
  "inventory.move.rejected.title": "The status move was not recorded",
  "inventory.move.rejected.noBody":
    "The server refused the request (status {status}) without a reason.",
  "inventory.move.refusal.tracked":
    "This product is tracked by batch or serial number, and this form cannot move it yet.",
  "inventory.move.refusal.erpTransfer":
    "This move would change stock between ERPNext warehouses, which is not supported yet.",
  "inventory.move.refusal.sensitive":
    "Only the owner or a tenant admin can move stock out of this status.",
  "inventory.move.refusal.forbidden": "This move is not available to your role.",
  "inventory.move.refusal.notFound":
    "The store, product or location was not found, or is not available to you.",
  "inventory.move.rejected.code": "Code: {code}",
  "inventory.move.reason.damage": "Damage",
  "inventory.move.reason.expiry": "Expiry",
  "inventory.move.reason.inspection_restock": "Inspection: return to sellable",
  "inventory.move.reason.inspection_damage": "Inspection: damaged",
  "inventory.move.reason.correction": "Correction (note required)",
  "inventory.move.error.quantity": "Enter a quantity above zero, with at most 4 decimal places.",
  "inventory.move.error.reason": "Choose a reason that fits these two statuses.",
  "inventory.move.error.note": "Add a note of up to 500 characters; a correction needs one.",
  "inventory.move.error.unit":
    "The product's stocking unit is not known, so a move cannot be recorded.",
};
