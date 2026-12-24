import type { aiManagerShift as ar } from "../ar/aiManagerShift";
import type { MessagesOf } from "../types";

export const aiManagerShift: MessagesOf<typeof ar> = {
  // --- Panel ----------------------------------------------------------------------
  "aiManagerShift.title": "Ask about shifts and cash",
  "aiManagerShift.sub":
    "Read only. Answers from the shift closes the server has received, no guessing.",
  "aiManagerShift.controls.label": "Scope of the question",
  "aiManagerShift.stores.legend": "Stores",
  "aiManagerShift.day.legend": "Day",
  "aiManagerShift.day.today": "Today",
  "aiManagerShift.day.yesterday": "Yesterday",
  "aiManagerShift.day.date": "Another day",
  "aiManagerShift.day.dateLabel": "Date",
  "aiManagerShift.scope.note": "Stores and the day come from these choices only, up to 20 stores.",
  "aiManagerShift.scope.openNote": "Leave the stores empty for the open shifts summary.",
  "aiManagerShift.detail.note": "The question covers this shift and its store only.",
  "aiManagerShift.chips.legend": "Suggested questions",
  "aiManagerShift.question.label": "Or type your question",
  "aiManagerShift.question.hint":
    "Typing picks a supported question, in Arabic, English or Arabizi. After an answer, type just a day or a store to ask it again.",
  "aiManagerShift.ask": "Ask",
  "aiManagerShift.loading": "Preparing the answer…",
  "aiManagerShift.announce.answer": "The answer is ready.",
  "aiManagerShift.announce.noAnswer": "There is no answer. Read the message below the form.",
  "aiManagerShift.retry": "Retry",
  "aiManagerShift.crashed": "The assistant is paused for now. Shift reports work as usual.",

  // --- Chips ------------------------------------------------------------------------
  "aiManagerShift.followUp.oneDay":
    "Shifts are asked about one day at a time. Choose the day above.",
  "aiManagerShift.followUp.openNow":
    "Open shifts are always shown as they are now, so a day does not apply.",
  "aiManagerShift.chip.TS1": "Explain this close",
  "aiManagerShift.chip.TS2": "Closes on this day",
  "aiManagerShift.chip.TS3": "Closes that need approval by the limit",
  "aiManagerShift.chip.TS4": "Forced closes",
  "aiManagerShift.chip.TS5": "Open shifts summary",
  "aiManagerShift.chip.TS6": "Open shifts in a store",
  "aiManagerShift.chip.TS8": "Why might these figures not be final?",

  // --- Answer -------------------------------------------------------------------------
  "aiManagerShift.ctx.asOf": "As of {asOf}",
  "aiManagerShift.ctx.noAsOf": "This answer has no “as of” time; see the sources.",
  "aiManagerShift.table.caption": "The figures of the answer, each with a source",
  "aiManagerShift.cite.open": "Open source {n}",
  "aiManagerShift.figure.seeSource": "See the source",
  "aiManagerShift.figure.unknown": "Unknown",

  // --- Statements -----------------------------------------------------------------------
  "aiManagerShift.st.ts1Shortage": "The count was below the expected cash, as recorded.",
  "aiManagerShift.st.ts1Overage": "The count was above the expected cash, as recorded.",
  "aiManagerShift.st.ts1NoDifference": "The count matched the expected cash, as recorded.",
  "aiManagerShift.st.ts1PolicyUnknown":
    "The variance limit policy at the time of the close is unknown.",
  "aiManagerShift.st.closesOn": "Shift closes the server received for the store's local day:",
  "aiManagerShift.st.overBandOn":
    "Closes that need approval by the variance limit, for the store's local day:",
  "aiManagerShift.st.forcedOn": "Forced closes for the store's local day:",
  "aiManagerShift.st.noneReceived": "The server received no close for this store on this day.",
  "aiManagerShift.st.noneOverBand":
    "No close that needs approval was received for this store on this day.",
  "aiManagerShift.st.noneForced": "No forced close was received for this store on this day.",
  "aiManagerShift.st.openSummary": "Open shifts as the server sees them now:",
  "aiManagerShift.st.openStore": "Open shifts in this store as the server sees them:",
  "aiManagerShift.st.noneOpen": "No open shift in this store as the server sees it.",
  "aiManagerShift.st.freshness":
    "Figures cover only what reached the server. Closes still on cashier terminals have not arrived, and the figures may change when they do.",

  // --- Columns -------------------------------------------------------------------------
  "aiManagerShift.col.store": "Store",
  "aiManagerShift.col.closedAt": "Closed at",
  "aiManagerShift.col.openedAt": "Opened at",
  "aiManagerShift.col.receivedAt": "Received by the server",
  "aiManagerShift.col.closeKind": "Close type",
  "aiManagerShift.col.currency": "Currency",
  "aiManagerShift.col.openingFloat": "Opening float",
  "aiManagerShift.col.cashSales": "Cash sales",
  "aiManagerShift.col.cashRefunds": "Cash refunds",
  "aiManagerShift.col.payIn": "Pay-ins",
  "aiManagerShift.col.payOut": "Pay-outs",
  "aiManagerShift.col.expectedCash": "Expected cash",
  "aiManagerShift.col.countedCash": "Counted cash",
  "aiManagerShift.col.variance": "Variance as recorded",
  "aiManagerShift.col.direction": "Variance direction",
  "aiManagerShift.col.approvalRequired": "Approval required by policy",
  "aiManagerShift.col.approvalMissing": "Approval not recorded",
  "aiManagerShift.col.approverCheck": "Approver check",
  "aiManagerShift.col.forcedReason": "Forced-close reason recorded",
  "aiManagerShift.col.saleCount": "Sales",
  "aiManagerShift.col.policyMode": "Policy type",
  "aiManagerShift.col.limitAmount": "Variance limit",
  "aiManagerShift.col.limitCurrency": "Limit currency",
  "aiManagerShift.col.movementKind": "Movement",
  "aiManagerShift.col.reason": "Reason",
  "aiManagerShift.col.amount": "Amount",
  "aiManagerShift.col.openShifts": "Open shifts",
  "aiManagerShift.col.staleShifts": "Open for a long time",
  "aiManagerShift.col.eligibleShifts": "Can be force-closed",
  "aiManagerShift.col.staleThreshold": "Long-open threshold (minutes)",
  "aiManagerShift.col.truncated": "List cut short",
  "aiManagerShift.col.ageMinutes": "Open for (minutes)",
  "aiManagerShift.col.source": "Source",
  "aiManagerShift.col.stale": "Open for a long time",
  "aiManagerShift.col.eligible": "Can be force-closed",
  "aiManagerShift.col.localDate": "Local day",
  "aiManagerShift.col.evaluatedAt": "Read at",

  // --- States ----------------------------------------------------------------------------
  "aiManagerShift.state.unknown": "Unknown",
  "aiManagerShift.state.yes": "Yes",
  "aiManagerShift.state.no": "No",
  "aiManagerShift.state.closeKind.normal": "Normal",
  "aiManagerShift.state.closeKind.forced": "Forced",
  "aiManagerShift.state.approver.notApplicable": "Not applicable",
  "aiManagerShift.state.approver.verified": "Verified",
  "aiManagerShift.state.approver.unverified": "Not verified",
  "aiManagerShift.state.policy.none": "No limit",
  "aiManagerShift.state.policy.limit": "Variance limit",
  "aiManagerShift.state.direction.shortage": "Shortage",
  "aiManagerShift.state.direction.overage": "Overage",
  "aiManagerShift.state.direction.noDifference": "No difference",
  "aiManagerShift.state.movement.payIn": "Pay-in",
  "aiManagerShift.state.movement.payOut": "Pay-out",
  "aiManagerShift.state.reason.bankDrop": "Bank drop",
  "aiManagerShift.state.reason.floatTopUp": "Float top-up",
  "aiManagerShift.state.reason.pettyExpense": "Petty expense",
  "aiManagerShift.state.reason.other": "Other",
  "aiManagerShift.state.source.cashUp": "Cash-up",
  "aiManagerShift.state.source.legacy": "Legacy",

  // --- Notices, declines, gaps ---------------------------------------------------------
  "aiManagerShift.notices.label": "Notes on the figures",
  "aiManagerShift.notice.receivedOnly":
    "Figures cover only what the server has received; they are not a final total.",
  "aiManagerShift.notice.closeMayBePending":
    "Some closes may not have arrived from cashier terminals yet.",
  "aiManagerShift.notice.posClock":
    "Open and close times come from the cashier terminal's clock, not the server's.",
  "aiManagerShift.notice.localDateWindow": "The day is each store's local day.",
  "aiManagerShift.notice.policyUnknown": "The variance limit policy is unknown for some closes.",
  "aiManagerShift.notice.policyFlagged":
    "Some closes went over the variance limit recorded in the policy. This is a signal to review, not proof of anyone's mistake.",
  "aiManagerShift.notice.approverCheckPending": "The approver was not verified on some closes.",
  "aiManagerShift.notice.forcedClose": "A forced close is among these closes.",
  "aiManagerShift.notice.openShiftServerView":
    "Open shifts as the server sees them: a shift closed on an offline terminal reads open until its close arrives.",
  "aiManagerShift.notice.truncatedList": "The list is cut short; do not read it as complete.",
  "aiManagerShift.notice.multiCurrency":
    "Each currency has its own line; currencies are never added together.",
  "aiManagerShift.notice.legacyShift": "Some shifts are legacy and lack some cash-up fields.",
  "aiManagerShift.notice.controlsOnly":
    "Stores and the day come from the choices above, not from the question text.",
  "aiManagerShift.notice.receivedBy": "Includes the closes received by the time the read started.",
  "aiManagerShift.declines.label": "What can't be said",
  "aiManagerShift.decline.causal":
    "These are the recorded facts; the data can't tell why a variance happened.",
  "aiManagerShift.decline.partial": "This can't be treated as final: the data is partial.",
  "aiManagerShift.decline.personNotNamed": "Nobody is named. Signals are not proof of misconduct.",
  "aiManagerShift.gaps.label": "What this answer does not include",
  "aiManagerShift.gap.sg1": "The closes reads carry no “as of” time of their own.",
  "aiManagerShift.gap.sg2": "The policy reads carry no effective time.",
  "aiManagerShift.gap.sg3": "The role of the person who closed the shift is not available.",
  "aiManagerShift.gap.sg4":
    "A close has no business day; its time comes from the cashier terminal's clock only.",
  "aiManagerShift.gap.sg5":
    "Open shifts are available only to an owner or tenant admin with access to every store.",
  "aiManagerShift.gap.sg6": "There is no variance total and no shortage count.",
  "aiManagerShift.gap.sg7": "Closes still on cashier terminals are not counted.",

  // --- Sources ---------------------------------------------------------------------------
  "aiManagerShift.sources.title": "Sources",
  "aiManagerShift.source.closes": "Shift closes",
  "aiManagerShift.source.close": "Shift close",
  "aiManagerShift.source.openSummary": "Open shifts summary",
  "aiManagerShift.source.openList": "Open shifts",
  "aiManagerShift.source.asOf": "As of {asOf}",
  "aiManagerShift.source.noAsOf": "No “as of” time; read {readAt}",

  // --- Refusals -------------------------------------------------------------------------
  "aiManagerShift.refusal.misconduct":
    "The assistant doesn't attribute mistakes or theft to anyone. It can show variances and closes as recorded; they are signals to review, nothing more.",
  "aiManagerShift.refusal.write":
    "The assistant is read-only and takes no actions. Open the relevant screen to do this.",
  "aiManagerShift.refusal.openShifts":
    "Open shifts are available only to an owner or tenant admin with access to every store.",
  "aiManagerShift.refusal.forecast":
    "The assistant doesn't forecast. It shows only what was recorded and reached the server.",
  "aiManagerShift.refusal.unsupported":
    "This question isn't supported yet. Choose a suggested question.",

  // --- Unavailable ------------------------------------------------------------------------
  "aiManagerShift.unavailable.system": "The assistant is turned off. Shift reports work as usual.",
  "aiManagerShift.unavailable.generic":
    "The assistant isn't available right now. Contact the account owner.",
  "aiManagerShift.unavailable.genericOwner":
    "The assistant isn't available right now for your organization.",
  "aiManagerShift.unavailable.optOutOwner":
    "You turned this feature off for your organization; turn it back on in AI settings.",
  "aiManagerShift.unavailable.quotaOwner":
    "Your organization reached its question limit for this period.",

  // --- Errors ---------------------------------------------------------------------------------
  "aiManagerShift.error.generic": "Couldn't get the answer. No data changed.",
  "aiManagerShift.error.session": "Your session has expired. Sign in again.",
  "aiManagerShift.error.rateLimited": "Too many requests in a short time.",
  "aiManagerShift.error.rateLimitedHint": "Wait a moment, then retry. No data changed.",
  "aiManagerShift.error.invalid": "The choices weren't accepted. Check the stores and the day.",
  "aiManagerShift.error.invalidDetail":
    "The question wasn't accepted for this close. Try a suggested question.",
  "aiManagerShift.error.noStore": "Choose at least one store.",
  "aiManagerShift.error.oneStore": "Choose exactly one store for this question.",
  "aiManagerShift.error.tooManyStores": "Choose 20 stores at most.",
  "aiManagerShift.error.date": "Choose a valid date.",
  "aiManagerShift.error.noChoice": "Choose a suggested question or type your own.",
  "aiManagerShift.error.questionTooLong": "The question is longer than 500 characters. Shorten it.",
  "aiManagerShift.denied": "No answer can be shown for this selection.",
  "aiManagerShift.deniedHint": "Choose from the stores available to you, then ask again.",
  "aiManagerShift.deniedHintDetail": "Ask about closes from the stores available to you.",
};
