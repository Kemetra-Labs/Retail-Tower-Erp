import type { dayClose as ar } from "../ar/dayClose";
import type { MessagesOf } from "../types";

/** English copy for the day-close view (RTV-156). */
export const dayClose: MessagesOf<typeof ar> = {
  "dayClose.title": "Day close",
  "dayClose.q": "Did the store's day close cleanly?",
  "dayClose.day": "Business day",
  "dayClose.chooseStore": "Choose a store at the top of the page to see how its day closed.",
  "dayClose.context": "Store time {zone} · as of {asOf}",
  "dayClose.failed": "The day could not load. Nothing changed.",
  "dayClose.checks": "Closing checks",

  "dayClose.verdict.loading": "Checking…",
  "dayClose.verdict.clean": "The day closed cleanly: all five checks are done.",
  "dayClose.verdict.open": "The day is not closed yet: some checks are not done.",
  "dayClose.verdict.unknown": "Can't say the day closed cleanly: some checks are not known.",

  "dayClose.status.done": "Done",
  "dayClose.status.open": "Not done",
  "dayClose.status.unknown": "Not known",
  "dayClose.status.loading": "Checking",

  "dayClose.check.tills": "Every till has sent its sales",
  "dayClose.check.posting": "Received sales are posted to ERPNext",
  "dayClose.check.refused": "No sale is quarantined or needs repair",
  "dayClose.check.shifts": "Every shift is closed with a cash count",
  "dayClose.check.cash": "No cash difference at or over the review limit",

  "dayClose.proves.tills":
    "Every active till has reported since the day ended and holds no unsent sale. A till removed before the day is not checked.",
  "dayClose.proves.posting":
    "Every sale received for this day is posted, apart from sales from before the books start. Posting of returns and voids is not part of this.",
  "dayClose.proves.refused":
    "No sale is quarantined in the store and no sale of this day needs repair.",
  "dayClose.proves.shifts":
    "No shift the server knows of is still open, no close on this day was made without a count, and each till in use has a counted close.",
  "dayClose.proves.cash":
    "No counted close on this day is short or over by {amount} or more, and none has void cash to check.",

  "dayClose.reason.noRead": "The figures could not be read.",
  "dayClose.reason.noRole": "Your role does not show this. Ask the owner or an account admin.",
  "dayClose.reason.dayRunning": "The day has not ended yet, so this can still change.",
  "dayClose.reason.noTill": "This store has no active till.",
  "dayClose.reason.moreTills": "There are more tills than were checked.",
  "dayClose.reason.unnamedTill": "unnamed",
  "dayClose.reason.neverReported": "Till “{till}” has not reported its sales queue.",
  "dayClose.reason.silent": "Till “{till}” has not reported since the day ended.",
  "dayClose.reason.pendingNewer":
    "Till “{till}” has sales not sent yet ({count}). Some may be from this day.",
  "dayClose.reason.revokedSilent":
    "Till “{till}” was removed and had not reported since the day ended.",
  "dayClose.reason.tillsUnheard": "A till that has not reported may still hold a shift close.",
  "dayClose.reason.tillNotCounted":
    "Till “{till}” has no counted close on this day. It may not have been used, or its shift count may be off.",
  "dayClose.reason.tillsNotConfirmed":
    "Not confirmed for each till: the store has {count} tills and a shift close does not say which one it came from.",
  "dayClose.reason.laterClose":
    "Closes without a count on the next day, which may belong to this day: {count}.",
  "dayClose.reason.laterShort":
    "Closes short or over by the limit on the next day, which may belong to this day: {count}.",
  "dayClose.reason.laterVoid":
    "Closes on the next day with void cash to check or not reported, which may belong to this day: {count}.",
  "dayClose.reason.voidCash": "Closes with void cash a manager has to check: {count}.",
  "dayClose.reason.voidCashUnknown": "Closes from a till too old to report void cash: {count}.",
  "dayClose.reason.moreCloses": "There are more shift closes than were checked.",
  "dayClose.reason.pending": {
    one: "Till “{till}”: {count} sale not sent yet.",
    other: "Till “{till}”: {count} sales not sent yet.",
  },
  "dayClose.reason.refusedOnTill": "Till “{till}” holds sales the server refused: {count}.",
  "dayClose.reason.heldOnTill": "Till “{till}” holds sales from an earlier pairing: {count}.",
  "dayClose.reason.notPosted": "Sales waiting to be posted: {count}.",
  "dayClose.reason.postingFailed": "Sales ERPNext refused to post: {count}.",
  "dayClose.reason.postingUnknown": "Sales whose posting state is not known: {count}.",
  "dayClose.reason.needsRepair": "Sales of this day that need repair: {count}.",
  "dayClose.reason.quarantined":
    "Sales a till could not send are waiting for a decision. They may be from another day.",
  "dayClose.reason.openShifts": "Shifts still open, or whose close has not arrived: {count}.",
  "dayClose.reason.uncounted": "Shifts a manager closed without a count: {count}.",
  "dayClose.reason.silentTills":
    "Tills not heard from since the day ended, which may hold closes: {count}.",
  "dayClose.reason.noCount":
    "No shift close with a cash count has arrived for this day. The till's shift count may be off.",
  "dayClose.reason.atLimit": "Closes short or over by the review limit or more: {count}.",
  "dayClose.reason.noLimit": "There are differences in a currency with no review limit.",

  "dayClose.link.devices": "Tills",
  "dayClose.link.posting": "Posting by day",
  "dayClose.link.repair": "Sales needing repair",
  "dayClose.link.refused": "Quarantined sales",
  "dayClose.link.shifts": "This day's shift closes",
  "dayClose.link.openShifts": "Open shifts",
  "dayClose.link.differences": "Closes with a difference at the limit",

  "dayClose.note":
    "This page uses what the server has received. Till figures describe each till now, not as it was on that day. It cannot see voids, returns or shift closes a till has not sent yet.",
};
