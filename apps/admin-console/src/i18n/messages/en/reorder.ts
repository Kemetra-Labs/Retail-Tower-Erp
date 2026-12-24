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
    "Every figure here is computed by the server. Nothing is ordered or reserved. A suggestion counts open purchase orders, never goes below the reorder level, and does not apply minimum order quantities, pack sizes or budgets.",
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

  "reorder.draft.open": "Draft a transfer",
  "reorder.draft.openFor": "Draft a transfer of {product} to {store}",
  "reorder.draft.allStores":
    "To draft a transfer into this store, choose All stores (or My stores) at the top. With one store selected, a transfer can only leave that store.",

  "reorder.lead.label": "Delivery takes",
  "reorder.change.label": "Expected sales",
  "reorder.change.same": "Same as recently",
  "reorder.change.more": "{percent}% more",
  "reorder.change.less": "{percent}% less",
  "reorder.onOrder": "On order: {qty} {unit}",
  "reorder.level": "Reorder level: {qty}",
  "reorder.ramadan.title": "Check the quantities around Ramadan",
  "reorder.ramadan.ahead":
    "Ramadan falls within the days these quantities cover, and the sales period had none of it. If you expect to sell more or less, change Expected sales.",
  "reorder.ramadan.after":
    "The sales period includes Ramadan, and the days these quantities cover do not. If you expect to sell more or less, change Expected sales.",
  "reorder.draft.order": "Draft an order",
  "reorder.draft.orderFor": "Draft a purchase order of {product} for {store}",
  "reorder.draft.count": "Count it",
  "reorder.draft.countFor": "Open a count of {product} at {store}",

  "reorder.next.label": "This page creates no order. To act, open:",
  "reorder.next.purchasing": "Purchasing (goods receipts)",
  "reorder.next.transfers": "Transfers between stores",
};
