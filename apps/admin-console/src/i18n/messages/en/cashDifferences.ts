import type { cashDifferences as ar } from "../ar/cashDifferences";
import type { MessagesOf } from "../types";

/** English copy for the cash differences view (RTV-144) and the caution line on a shift close. */
export const cashDifferences: MessagesOf<typeof ar> = {
  "cashDifferences.nav.label": "Cash differences",
  "cashDifferences.title": "Cash differences",
  "cashDifferences.q": "How much were each store's shift closes short, and how much over?",

  "cashDifferences.caution.lead":
    "A difference is something to review, not proof that anyone took money. Wrong change, a miscount or a cash movement that was not recorded can all cause one.",
  "cashDifferences.caution.zero":
    "A zero difference is not proof either: the till can ask for the count again when it is over an approval limit.",

  "cashDifferences.table.caption": "Cash differences at {store}, per currency",
  "cashDifferences.col.currency": "Currency",
  "cashDifferences.col.short": "Short total",
  "cashDifferences.col.over": "Over total",
  "cashDifferences.col.withDifference": "Closes with a difference",
  "cashDifferences.col.limit": "At or over the review limit",
  "cashDifferences.cell.ofCounted": "{count} of {counted} counted closes",
  "cashDifferences.cell.forced": "Forced by a manager, with a count: {count}",
  "cashDifferences.cell.limit": "{amount} or more",
  "cashDifferences.cell.noLimit": "No limit set",

  "cashDifferences.repeated.title": "Repeated shortage",
  "cashDifferences.repeated.figures":
    "Short closes: {count}, totalling {total}, from {from} to {to}.",
  "cashDifferences.repeated.note":
    "This always covers the last {days} days, whatever period is chosen. Small shortages can add up in a busy store.",

  "cashDifferences.gaps.title": "Not in these figures",
  "cashDifferences.gaps.uncounted":
    "Shifts closed by a manager without a count: {count}. The difference is unknown, not zero.",
  "cashDifferences.gaps.open":
    "Shifts still open, or whose close has not reached the server: {count}.",
  "cashDifferences.gaps.silent":
    "Tills not heard from: {count}. They may hold closes that were not sent.",

  "cashDifferences.empty.noCloses": "No counted closes in this period",
  "cashDifferences.empty.noDifference": "No difference in the closes received",
  "cashDifferences.note":
    "A shift whose opening never reached the server can't be shown. These figures need the till's cash count to be on.",

  "cashDifferences.drill.all": "View closes with a difference",
  "cashDifferences.drill.allFor": "View closes with a difference: {name}",
  "cashDifferences.drill.limit": "View closes of {amount} or more",
  "cashDifferences.drill.limitFor": "View closes of {amount} or more: {name}",

  "cashDifferences.error.failed": "Could not load the cash differences.",
  "cashDifferences.error.notFound": "This report is not available for this scope.",
};
