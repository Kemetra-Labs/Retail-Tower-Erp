import type { stockWhy as ar } from "../ar/stockWhy";
import type { MessagesOf } from "../types";

/** English copy for the "why this number" panel (RTV-54, VNext Stock › Reorder and Today). */
export const stockWhy: MessagesOf<typeof ar> = {
  "stockWhy.open": "Why?",
  "stockWhy.openFor": "Why? {product}, {store}",
  "stockWhy.title": "Why this number?",
  "stockWhy.close": "Close",
  "stockWhy.loading": "Reading the records",
  "stockWhy.error.failed": "Could not load the explanation.",
  "stockWhy.error.notFound": "There is no explanation for this product in this store.",

  "stockWhy.trusted.title": "The stock figure can be trusted",
  "stockWhy.trusted.body":
    "Last counted {at}, and nothing the server knows of contradicts it since.",
  "stockWhy.untrusted.title": "Do not rely on this stock figure yet",
  "stockWhy.reason.tracked":
    "This product is tracked by batch or serial number, and such products cannot be counted yet.",
  "stockWhy.reason.countRefused":
    "The last approved count was not applied to this product, so its stock was not corrected.",
  "stockWhy.reason.countWaiting": "A newer count of this product is waiting for approval.",
  "stockWhy.reason.neverCounted": "This product has never been counted in this store.",
  "stockWhy.reason.salesOff":
    "It was sold or returned since the last count, and sales in this business do not lower recorded stock.",
  "stockWhy.reason.salesMissing":
    "A sale or return since the last count is not in the stock figure.",
  "stockWhy.reason.saleHeld":
    "A sale held or refused since the last count may include this product.",
  "stockWhy.reason.till":
    "A till in this store has sales or returns it has not finished syncing with the server.",
  "stockWhy.reason.erp":
    "Stock of this product moved in ERPNext since the last count, and the movement is not recorded here.",
  "stockWhy.reason.countUnclear":
    "It is not clear whether some stock moved before or after the last count, so the figure may hold it twice or not at all.",
  "stockWhy.reason.belowZero": "Recorded stock is below zero.",
  "stockWhy.reason.other":
    "The server does not trust this figure, for a reason this page does not know yet.",
  "stockWhy.salesOff": "Sales in this business do not lower recorded stock.",
  "stockWhy.salesOff.list":
    "An item sold since its last count shows more stock than there is. Count it to get a figure you can rely on.",
  "stockWhy.salesOff.low":
    "An item sold since its last count shows more stock than there is, so an item that is really low can be missing here. Count it to get a figure you can rely on.",
  "stockWhy.notReliable": "Not reliable yet",

  "stockWhy.facts": "Figures",
  "stockWhy.store": "Store",
  "stockWhy.onHand": "Recorded stock",
  "stockWhy.cover": "Days of cover",
  "stockWhy.sold": "Sold in the period",
  "stockWhy.velocity": "Sold per day",
  "stockWhy.pace.last7": "Sold per day, last 7 days",
  "stockWhy.pace.previous21": "Sold per day, the 21 days before",
  "stockWhy.inbound": "On the way",
  "stockWhy.lastDelivery": "Last delivery",
  "stockWhy.lastDelivery.none": "No delivery on record",
  "stockWhy.lastDelivery.supplier": "{qty} from a supplier, {at}",
  "stockWhy.lastDelivery.transfer": "{qty} by transfer, {at}",
  "stockWhy.lastCounted": "Last applied count",
  "stockWhy.lastCounted.never": "None",
  "stockWhy.asked": "Customers turned away",

  "stockWhy.causes": "What the records show",
  "stockWhy.causes.note": "From the records of {from} – {to}. Not a proven cause.",
  "stockWhy.causes.none": "The records show none of the causes this page checks.",
  "stockWhy.cause.sellingFaster":
    "Selling faster: {qty} more in the last 7 days than the earlier pace gives",
  "stockWhy.cause.transferredOut": "Sent to other stores: {qty}",
  "stockWhy.cause.returnedToSupplier": "Returned to the supplier: {qty}",
  "stockWhy.cause.correctedDown": "Lowered by counts: {qty}",
  "stockWhy.cause.soldMore": "Sold more than was received: {qty} more",
  "stockWhy.cause.noDelivery": "Nothing was received in this period",

  "stockWhy.movements": "Stock movements in the period",
  "stockWhy.movements.none": "No stock movements in this period.",
  "stockWhy.movements.count": "Entries: {count}",
  "stockWhy.kind.sold": "Sold",
  "stockWhy.kind.customerReturns": "Customer returns and voids",
  "stockWhy.kind.delivered": "Delivered by suppliers",
  "stockWhy.kind.returnedToSupplier": "Returned to suppliers",
  "stockWhy.kind.transferredIn": "Transferred in",
  "stockWhy.kind.transferredOut": "Transferred out",
  "stockWhy.kind.countCorrections": "Count corrections",
  "stockWhy.kind.other": "Other entries",

  "stockWhy.asOf": "Computed {at}",
};
