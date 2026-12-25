import type { notSelling as ar } from "../ar/notSelling";
import type { MessagesOf } from "../types";

/** English copy for VNext Stock › Not selling (RTV-143). */
export const notSelling: MessagesOf<typeof ar> = {
  "notSelling.title": "Not selling",
  "notSelling.lead":
    "Nothing sold in the last {days} days once returns are taken off, or we can't tell. Longest waiting first.",
  "notSelling.notes.title": "Read this first",
  "notSelling.notes.received":
    "This list covers only sales the server received. A till may still hold sales it hasn't sent.",
  "notSelling.notes.shelf": "It isn't proof the goods are on the shelf.",

  "notSelling.stores.title": "Some stores weren't checked",
  "notSelling.stores.openedRecently": "{store}: opened less than {days} days ago.",
  "notSelling.stores.noSales":
    "{store}: no sales received in {days} days. It may be closed, or its till hasn't sent them.",

  "notSelling.empty.title": "Nothing to show",
  "notSelling.empty.body":
    "Every older product we checked sold something in the last {days} days. New arrivals, and products recorded as out of stock {days} days ago, aren't listed.",
  "notSelling.empty.partialTitle": "Not every store was checked",
  "notSelling.empty.partialBody": "An empty list doesn't mean everything sells.",
  "notSelling.error.failed": "Could not load this list.",
  "notSelling.error.notFound": "This list is not available for this scope.",

  "notSelling.lastArrival": "Last arrival",
  "notSelling.arrivalUnknown": "Arrival unknown",
  "notSelling.source.supplier": "From a supplier",
  "notSelling.source.transfer": "By transfer",
  "notSelling.source.manufactured": "Made here",
  "notSelling.source.manual_entry": "Entered by hand",

  "notSelling.status.retired": "Withdrawn product",
  "notSelling.status.inactive": "Inactive product",
  "notSelling.status.not_at_store": "Not offered at this store",
  "notSelling.cannotTell": "Sold in another unit name, so we can't tell.",
  "notSelling.soldReturned": "Sold and returned.",
  "notSelling.returns": "More came back than was sold, by {qty} {unit}.",

  "notSelling.suggestion": "Suggestion",
  "notSelling.do.count": "Count it",
  "notSelling.do.countAgain": "Count it again",
  "notSelling.do.countSales": "Sales don't lower this stock. Count it",
  "notSelling.do.approve": "Approve the waiting count",
  "notSelling.do.waitTill": "Wait for the till to sync",
  "notSelling.do.held": "Resolve the held sale if it is still open, then count it",
  "notSelling.do.heldOwner": "Ask the owner to resolve the held sale",
  "notSelling.do.heldOwnerCount": "Ask the owner to resolve the held sale, then count it",
  "notSelling.do.erp": "Count it again, or ask the owner to settle the ERPNext movement",
  "notSelling.do.erpOwner": "Ask the owner to settle the ERPNext movement",
  "notSelling.do.shelf": "Check the shelf",
  "notSelling.do.asked": "Count it first: customers asked for it and were told it wasn't there",
  "notSelling.do.unit": "Check how it is sold",
  "notSelling.do.offer": "Consider an offer",
  "notSelling.do.look": "Look at it",

  "notSelling.openCounts": "Open counts",
  "notSelling.openCountsFor": "Open counts at {store}",
  "notSelling.openHeld": "Open refused sales",
  "notSelling.offer.prepare": "Prepare an offer",
  "notSelling.offer.prepareFor": "Prepare an offer for {product} at {store}",

  "notSelling.expiry.title": "Expired or expiring soon",
  "notSelling.expiry.lead":
    "Batches still recorded as sellable: expired first, then those expiring within 30 days.",
  "notSelling.expiry.note": "The recorded quantity can be higher or lower than the shelf.",
  "notSelling.expiry.empty": "No recorded batch is expired or expiring within 30 days.",
  "notSelling.expiry.batch": "Batch",
  "notSelling.expiry.serial": "Serial number",
  "notSelling.expiry.date": "Expiry date",
  "notSelling.expiry.status": "Status",
  "notSelling.expiry.expired": "Expired",
  "notSelling.expiry.soon": "Expiring soon",
  "notSelling.expiry.expiredDays": {
    one: "Expired 1 day ago",
    other: "Expired {count} days ago",
  },
  "notSelling.expiry.today": "Expires today",
  "notSelling.expiry.daysLeft": { one: "1 day left", other: "{count} days left" },
  "notSelling.expiry.recorded": "{qty} {unit} recorded, check the shelf",
  "notSelling.expiry.unknownQty": "Unknown quantity, check the shelf",
  "notSelling.expiry.writeOff": "Write off",
  "notSelling.expiry.writeOffFor": "Write off {product} at {store}",
  "notSelling.expiry.failed": "Could not load the expiry list.",
  "notSelling.expiry.notFound": "The expiry list is not available for this scope.",
};
