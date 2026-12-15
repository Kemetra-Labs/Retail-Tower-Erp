import type { lostDemand as ar } from "../ar/lostDemand";
import type { MessagesOf } from "../types";

/** English copy for the lost-demand report (RT-1835, VNext Insights › Lost demand). */
export const lostDemand: MessagesOf<typeof ar> = {
  "lostDemand.nav.label": "Lost demand",
  "lostDemand.title": "Lost demand",
  "lostDemand.q": "What did customers ask for that the store could not sell?",

  "lostDemand.options": "Report options",
  "lostDemand.groupBy.label": "Group by",
  "lostDemand.groupBy.item": "Item",
  "lostDemand.groupBy.reason": "Reason",
  "lostDemand.groupBy.store": "Store",
  "lostDemand.groupBy.day": "Business day",
  "lostDemand.reason.label": "Reason",
  "lostDemand.reason.all": "All reasons",
  "lostDemand.reason.outOfStock": "Out of stock",
  "lostDemand.reason.notCarried": "Not carried",

  "lostDemand.range.note": "The period is at most 92 business days, both ends included.",
  "lostDemand.range.tooWide": "The report covers at most 92 business days. Narrow the range.",
  "lostDemand.range.rejected":
    "The server refused these options. Use real dates, at most 92 business days.",

  "lostDemand.notice.title": "What the tills have sent so far",
  "lostDemand.notice.received":
    "These figures include only the requests the tills have sent. A till that is offline may still hold requests it has not sent yet.",
  "lostDemand.notice.notSales":
    "A request means a customer asked for an item the store could not sell. It is not a confirmed sale and not an amount the store lost.",

  "lostDemand.context.store": "Store: {name}",
  "lostDemand.context.allStores": "Every store in your scope",
  "lostDemand.context.storeCount": "Stores that sent requests: {count}",
  "lostDemand.truncated":
    "The table shows only the top {shown} groups; more exist. Narrow the period or pick a reason to see the rest. The totals cover every request.",

  "lostDemand.table.caption": "Requests the store could not meet",
  "lostDemand.col.events": "Requests",
  "lostDemand.col.quantity": "Quantity asked",
  "lostDemand.col.first": "First asked",
  "lostDemand.col.last": "Last asked",
  "lostDemand.col.next": "Next step",
  "lostDemand.row.total": "Total",

  "lostDemand.subject.product": "Product {id}",
  "lostDemand.subject.barcode": "Barcode",
  "lostDemand.subject.text": "Typed by the cashier, not checked",
  "lostDemand.subject.store": "Store {id}",

  "lostDemand.lowStock": "See low stock",

  "lostDemand.empty.title": "No requests in this period",
  "lostDemand.empty.body":
    "No till has sent a request the store could not meet for this period and these options. An offline till may still send some later.",
};
