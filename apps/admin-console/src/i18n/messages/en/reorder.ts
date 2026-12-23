import type { reorder as ar } from "../ar/reorder";
import type { MessagesOf } from "../types";

/** English copy for the reorder proposals view (RT-1841, VNext Stock › Reorder). */
export const reorder: MessagesOf<typeof ar> = {
  "reorder.title": "Reorder suggestions",
  "reorder.lead":
    "How many days the sellable stock lasts at the recent pace, and how much would bring it to the chosen cover.",

  "reorder.options": "Suggestion options",
  "reorder.cover.label": "Target cover",
  "reorder.days": { one: "1 day", other: "{count} days" },

  "reorder.notice.title": "A proposal to review, not a purchase order",
  "reorder.notice.proposal":
    "Every figure here is computed by the server. Nothing is ordered or reserved, and minimum order quantities, pack sizes, supplier lead times and budgets are not applied.",
  "reorder.notice.received":
    "The figures cover only what has reached the server. An offline till may still hold sales it has not sent.",

  "reorder.context.asOf": "Computed {asOf}",
  "reorder.context.window": "Sales period: {from} – {to}",
  "reorder.context.target": "Target: {days}",

  "reorder.table.caption": "Reorder suggestions, shortest cover first",
  "reorder.col.product": "Product",
  "reorder.col.store": "Store",
  "reorder.col.sold": "Sold in the period",
  "reorder.col.velocity": "Sold per day",
  "reorder.col.onHand": "Sellable on hand",
  "reorder.col.cover": "Days of cover",
  "reorder.col.suggested": "Suggested quantity",
  "reorder.storeInactive": "Inactive store",
  "reorder.unknown": "Unknown",
  "reorder.inbound": "On the way: {qty} {unit}",
  "reorder.history.short": "Days of sales counted: {count} of 28",
  "reorder.history.none": "No complete day of sales yet",

  "reorder.cover.noRecentSales": "No recent sales",
  "reorder.cover.noHistory": "Not known yet: no complete day of sales",
  "reorder.cover.unknown": "Unknown",
  "reorder.cover.unknownNoRecord": "Unknown: no stock record",
  "reorder.cover.unknownNegative": "Unknown: recorded stock is below zero",

  "reorder.flag.understate": "Demand may be higher than sales",
  "reorder.flag.emptyShelf": "The shelf was empty",
  "reorder.flag.asked": "Customers turned away: {events}, quantity asked: {qty}",
  "reorder.flag.askedNote": "These requests are not added to sales: a request is not a sale.",
  "reorder.flag.unitMismatch": "Lines in another unit, not counted: {count}",

  "reorder.shown": "Shown: {count}",
  "reorder.loadMore": "Show more",
  "reorder.empty.title": "No suggestions",
  "reorder.empty.body": "No product in this scope sold in the last 28 days or has sellable stock.",
  "reorder.error.failed": "Could not load the reorder suggestions.",
  "reorder.error.notFound": "Reorder suggestions are not available for this scope.",

  "reorder.next.label": "This page creates no order. To act, open:",
  "reorder.next.purchasing": "Purchasing (goods receipts)",
  "reorder.next.transfers": "Transfers between stores",

  "reorder.why.open": "Why?",
  "reorder.why.openFor": "Why is it running out? {product}, {store}",
  "reorder.why.title": "Why is it running out?",
  "reorder.why.close": "Close",
  "reorder.why.error.failed": "Could not load the explanation.",
  "reorder.why.error.notFound": "No explanation is available for this product at this store.",

  "reorder.why.trusted": "The recorded stock can be trusted",
  "reorder.why.trustedBody":
    "It was counted, and every sale of it that reached the server since then is in the figure. A sale recorded without its product, or theft or damage nobody recorded, does not show.",
  "reorder.why.notTrusted": "The recorded stock can't be trusted yet",
  "reorder.why.listNote":
    "The list still shows days of cover and a quantity worked out from this figure. Don't rely on them for this product.",
  "reorder.why.reason.noRecord": "This store has no stock record for the product.",
  "reorder.why.reason.negative":
    "The recorded stock is below zero, so something is missing from it.",
  "reorder.why.reason.tracked":
    "The product is tracked by batch or serial number, and those can't be counted in the system yet.",
  "reorder.why.reason.neverCounted":
    "The product was never counted at this store, so the figure was never checked against the shelf.",
  "reorder.why.reason.refusedSale":
    "A sale was refused and still waits for review. It may include this product, and it is not in the figure.",
  "reorder.why.reason.writtenOffSale":
    "A refused sale was written off. It was made since the last count, or its time is not known. It may include this product, and it is not in the figure.",
  "reorder.why.reason.countedWithHeld":
    "When it was last counted, the store also had damaged or held stock of this product. That count mixes the two, so the figure may be wrong.",
  "reorder.why.reason.erpnextNotImported":
    "Stock was changed in ERPNext since the last count, and that change is not in the figure.",
  "reorder.why.reason.movedWhileCounting":
    "The product was sold or moved while it was being counted, so the count may be off.",
  "reorder.why.reason.salesOff":
    "In this business, sales don't lower the recorded stock. The product was sold, returned or voided after its last count, so the figure may no longer match the shelf. A new count would hold only until the next sale.",
  "reorder.why.reason.soldBefore":
    "The product was sold, returned or voided after its last count, before sales began to lower the recorded stock. Those sales are not in the figure.",
  "reorder.why.reason.recordedLate":
    "Something that may have happened before the last count was recorded after it, or two counts overlapped. The figure may count it twice.",
  "reorder.why.reason.salesMissing":
    "At least one sale, return or void since the last count did not change the recorded stock, for example a sale in another unit.",
  "reorder.why.reason.other": "The server does not trust this figure.",

  "reorder.why.recorded": "Recorded stock",
  "reorder.why.onTheWay": "On the way from other stores",
  "reorder.why.lastCount": "Last count",
  "reorder.why.neverCounted": "Never counted",
  "reorder.why.salesLower": "Sales lower the recorded stock",
  "reorder.why.yes": "Yes",
  "reorder.why.no": "No",
  "reorder.why.coverUnits": "Not given: some sales are in another unit",
  "reorder.why.coverNotJudged": "Not given: the stock can't be trusted",

  "reorder.why.causes": "What may explain it",
  "reorder.why.noCause": "The records show no clear reason.",
  "reorder.why.cause.faster":
    "It has been selling faster in the last 7 days than in the 3 weeks before.",
  "reorder.why.cause.left":
    "At least a fifth of what left the store was not sold: it was moved to another store, returned to the supplier or taken off by hand.",
  "reorder.why.cause.noDelivery":
    "It sold, but no receipt is recorded in the last 28 days and nothing is on the way from another store.",
  "reorder.why.pace": "Sold per day: {recent} in the last 7 days, {earlier} in the 3 weeks before.",

  "reorder.why.moved": "What else moved since {since}",
  "reorder.why.nothingMoved": "Nothing except sales, returns and voids.",
  "reorder.why.lastReceived": "Last received: {qty}, {at} ({kind}).",
  "reorder.why.neverReceived": "No receipt is recorded.",
  "reorder.why.kind.supplierReceipt": "Received from a supplier",
  "reorder.why.kind.supplierReturn": "Returned to a supplier",
  "reorder.why.kind.transferIn": "Came from another store",
  "reorder.why.kind.transferOut": "Sent to another store",
  "reorder.why.kind.added": "Added by hand",
  "reorder.why.kind.removed": "Taken off by hand",
  "reorder.why.kind.takenOffSale": "Set aside as not for sale",
  "reorder.why.kind.putBackOnSale": "Put back on sale",
  "reorder.why.kind.count": "Corrected by a count",
  "reorder.why.kind.erpnext": "Changed in ERPNext",
  "reorder.why.kind.other": "Other",
};
