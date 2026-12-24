import type { briefing as ar } from "../ar/briefing";
import type { MessagesOf } from "../types";

/** English copy for the morning summary on Today (RTV-67). */
export const briefing: MessagesOf<typeof ar> = {
  "briefing.title": "Morning summary",
  "briefing.sub":
    "Read only. Each line is an answer from your records, with its sources and a link to the screen that handles it.",
  "briefing.check": "Prepare the summary",
  "briefing.checkAgain": "Refresh the summary",
  "briefing.cost": "Each press counts as one question on the monthly limit of each part included.",
  "briefing.retry": "Retry",
  "briefing.unread": "There is no answer to show for this part. That does not mean all is well.",
  "briefing.selectStore": "Select one store at the top of the page to include this part.",
  "briefing.leftOut":
    "Not included, because it is not switched on for your business or not part of your role:",
  "briefing.crashed":
    "This part of the summary can't be shown. The rest of the page works as usual.",
  "briefing.status.checking": "Checking…",
  "briefing.status.answered": "Answered",
  "briefing.status.couldNotCheck": "Could not check",
  "briefing.status.notChecked": "Not checked",
  "briefing.announce.checking": "Preparing the summary…",
  "briefing.announce.ready": "The summary is ready.",
  "briefing.announce.partial": "The summary is ready, but some parts were not checked.",
  "briefing.announce.none": "No part could be checked.",
  "briefing.line.sales": "Sales",
  "briefing.line.shifts": "Shift closes",
  "briefing.line.sync": "Sync and posting",
  "briefing.line.stock": "Stock",
  "briefing.line.catalog": "Catalog",
  "briefing.question.sales": "How much did we sell on the last full day?",
  "briefing.question.shifts": "Which of yesterday's closes need approval by the limit?",
  "briefing.open.sales": "Open sales by day",
  "briefing.open.shifts": "Open shift closes",
  "briefing.open.sync": "Open sync",
  "briefing.open.stock": "Open reorder",
  "briefing.open.catalog": "Open unmatched barcodes",
};
