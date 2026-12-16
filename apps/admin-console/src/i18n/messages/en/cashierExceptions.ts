import type { cashierExceptions as ar } from "../ar/cashierExceptions";
import type { MessagesOf } from "../types";

/** English copy for the cashier exceptions view (RT-1838, VNext Insights › Cashier exceptions). */
export const cashierExceptions: MessagesOf<typeof ar> = {
  "cashierExceptions.nav.label": "Cashier exceptions",
  "cashierExceptions.title": "Cashier exceptions",
  "cashierExceptions.q":
    "How often does each cashier void, return or discount, next to the store median?",

  "cashierExceptions.range.note": "The period is at most 92 days, both ends included.",
  "cashierExceptions.range.tooWide": "The report covers at most 92 days. Narrow the range.",
  "cashierExceptions.range.rejected":
    "The server refused this period. Use real dates, at most 92 days.",

  "cashierExceptions.notice.title": "A reason to look, not proof",
  "cashierExceptions.notice.look":
    "A high rate is a reason to look into it, not proof of misconduct. A cashier on the returns desk or the evening shift handles more returns and voids for good reasons.",
  "cashierExceptions.notice.noRank":
    "This report does not rank or score anyone. Rows are in store and user order, and the only comparison is the store median.",
  "cashierExceptions.notice.floor":
    "A rate is shown only for a cashier with at least {floor} received sales in the period. Voids, returns and approvals are counted per received sale, so they can exceed 100%.",
  "cashierExceptions.notice.received":
    "The figures include only what the server had received when it was read. They do not include:",
  "cashierExceptions.gap.unsynced": "Activity still held on a till that has not been sent yet.",
  "cashierExceptions.gap.discounts":
    "Manual discounts whose source the server did not record (from older tills): a zero may be unrecorded.",
  "cashierExceptions.gap.approvals":
    "Manager approvals that never reached the central audit trail (from older tills): a zero may be unrecorded.",
  "cashierExceptions.gap.other": "Another limit the server named for these figures.",
  "cashierExceptions.notice.drill":
    "“View sales” opens the cashier's receipts on the last day of the period; pick another day there. Receipts list the sales the cashier created, voided ones included, so the counts need not match.",

  "cashierExceptions.context.store": "Store: {name}",
  "cashierExceptions.context.allStores": "Every store in your scope",
  "cashierExceptions.context.period": "Period: {from} – {to}",

  "cashierExceptions.table.caption": "Exceptions per cashier, with the store median",
  "cashierExceptions.col.cashier": "Cashier",
  "cashierExceptions.rate.voids": "Voids",
  "cashierExceptions.rate.returns": "Returns",
  "cashierExceptions.rate.discounts": "Manually discounted sales",
  "cashierExceptions.rate.approvals": "Manager approvals",
  "cashierExceptions.rate.forcedCloses": "Forced shift closes",
  "cashierExceptions.rate.variance": "Closes with a cash variance",
  "cashierExceptions.base.sales": "per received sale",
  "cashierExceptions.base.shifts": "per shift closed",
  "cashierExceptions.base.closes": "per counted close",

  "cashierExceptions.person.unnamed": "User {id}",
  "cashierExceptions.person.store": "Store: {name}",
  "cashierExceptions.person.storeRef": "Store {id}",
  "cashierExceptions.person.sales": "Received sales: {count}",
  "cashierExceptions.person.belowFloor": "Fewer than {floor} sales: no rates shown",
  "cashierExceptions.person.drill": "View sales",
  "cashierExceptions.person.drillFor": "View sales of {name}",

  "cashierExceptions.cell.tooFew": "Too few sales",
  "cashierExceptions.cell.noBase": "Nothing to measure against",
  "cashierExceptions.cell.median": "Store median: {value}",
  "cashierExceptions.cell.noMedian": "No store median",

  "cashierExceptions.shown": "Shown: {count}",
  "cashierExceptions.loadMore": "Show more",
  "cashierExceptions.empty.title": "No exceptions in this period",
  "cashierExceptions.empty.body":
    "The server received no sale or exception for any cashier in this period. An offline till may still send some later.",
  "cashierExceptions.error.failed": "Could not load the cashier exceptions.",
  "cashierExceptions.error.notFound": "This report is not available for this scope.",
};
