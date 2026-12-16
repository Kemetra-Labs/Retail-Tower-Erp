import type { aiManagerOps as ar } from "../ar/aiManagerOps";
import type { MessagesOf } from "../types";

export const aiManagerOps: MessagesOf<typeof ar> = {
  // --- Panel ----------------------------------------------------------------------
  "aiManagerOps.title": "Ask about sync and posting",
  "aiManagerOps.sub":
    "Read only. Answers from the current sync state as the server reads it, no guessing.",
  "aiManagerOps.sync.note":
    "The question covers the store chosen in the filter at the top of the page.",
  "aiManagerOps.sync.noteAll":
    "The question covers every store available to you, as in the filter at the top of the page.",
  "aiManagerOps.sale.note": "The question covers this sale and its store only.",
  "aiManagerOps.chips.legend": "Suggested questions",
  "aiManagerOps.question.label": "Or type your question",
  "aiManagerOps.question.hint":
    "Typing only picks a supported question, in Arabic, English or Arabizi. It never changes the store or the sale.",
  "aiManagerOps.ask": "Ask",
  "aiManagerOps.loading": "Preparing the answer…",
  "aiManagerOps.announce.answer": "The answer is ready.",
  "aiManagerOps.announce.noAnswer": "There is no answer. Read the message below the form.",
  "aiManagerOps.retry": "Retry",
  "aiManagerOps.crashed": "The assistant is paused for now. Sync screens work as usual.",

  // --- Chips ------------------------------------------------------------------------
  "aiManagerOps.chip.OPS01": "What needs attention in sync?",
  "aiManagerOps.chip.OPS02": "When was the last sale posted?",
  "aiManagerOps.chip.OPS03": "Was this sale posted to ERPNext?",
  "aiManagerOps.chip.OPS04": "What happened to this sale?",
  "aiManagerOps.chip.OPS05": "Open quarantined sales",
  "aiManagerOps.chip.OPS06": "Why might a state be unknown?",

  // --- Answer -------------------------------------------------------------------------
  "aiManagerOps.table.region": "Answer table",
  "aiManagerOps.table.caption": "The values of the answer, each with a source",
  "aiManagerOps.cite.open": "Open source {n}",
  "aiManagerOps.figure.seeSource": "See the source",
  "aiManagerOps.figure.unknown": "Unknown",
  "aiManagerOps.diag.title": "Where the sale stopped",
  "aiManagerOps.diag.syncState": "Sync with the server",
  "aiManagerOps.diag.erpState": "Posting to ERPNext",
  "aiManagerOps.diag.boundary": "First stage that failed",
  "aiManagerOps.diag.rule": "Rule",
  "aiManagerOps.diag.notRead": "Not read",
  "aiManagerOps.diag.boundary.noneFailed": "No stage failed",
  "aiManagerOps.diag.boundary.bcProcessing": "Processing the sale on the server",
  "aiManagerOps.diag.boundary.erpPosting": "Posting the sale to ERPNext",
  "aiManagerOps.diag.boundary.erpReversal": "Posting the reversal to ERPNext",
  "aiManagerOps.diag.boundary.undetermined": "Can't be determined from the current data",
  "aiManagerOps.diag.boundary.notApplicable": "Not applicable",

  // --- Statements -----------------------------------------------------------------------
  "aiManagerOps.st.posted": "The sale was posted to ERPNext, as the current data shows.",
  "aiManagerOps.st.pending": "Posting the sale to ERPNext is still pending.",
  "aiManagerOps.st.bcProcessing": "The sale failed in server processing, before posting.",
  "aiManagerOps.st.erpPosting": "The sale is stuck in posting to ERPNext.",
  "aiManagerOps.st.erpReversal": "The sale's reversal is stuck in posting to ERPNext.",
  "aiManagerOps.st.undetermined": "The current data can't determine where this sale stands.",
  "aiManagerOps.st.noneQuarantined": "No open quarantined sales on the first page.",

  // --- Columns -------------------------------------------------------------------------
  "aiManagerOps.col.domain": "Area",
  "aiManagerOps.col.status": "Status",
  "aiManagerOps.col.headlineCount": "Count",
  "aiManagerOps.col.latestRunStatus": "Last run status",
  "aiManagerOps.col.latestRunAt": "Last run at",
  "aiManagerOps.col.instancesTotal": "Connectors",
  "aiManagerOps.col.instancesStale": "Connectors not seen lately",
  "aiManagerOps.col.instancesNeverSeen": "Connectors never seen",
  "aiManagerOps.col.lastPostedState": "Last posting state",
  "aiManagerOps.col.lastPostedAt": "Last posted at",
  "aiManagerOps.col.pendingCount": "Sales waiting to post",
  "aiManagerOps.col.oldestPendingAt": "Oldest waiting sale",
  "aiManagerOps.col.oldestPendingAge": "Age of the oldest waiting sale (seconds)",
  "aiManagerOps.col.syncStatus": "Sync status",
  "aiManagerOps.col.erpSaleState": "Sale posting to ERPNext",
  "aiManagerOps.col.erpDocumentRef": "ERPNext document ref",
  "aiManagerOps.col.erpReversalState": "Reversal posting to ERPNext",
  "aiManagerOps.col.reasonCode": "Reason code",
  "aiManagerOps.col.retryCount": "Attempts",
  "aiManagerOps.col.quarantinedAt": "Quarantined at",
  "aiManagerOps.col.rejectionClass": "Rejection type",
  "aiManagerOps.col.deadLetteredAt": "Stopped retrying at",
  "aiManagerOps.col.at": "Time",
  "aiManagerOps.col.event": "Event",
  "aiManagerOps.col.receivedAt": "Received at",
  "aiManagerOps.col.reasonKind": "Reason",
  "aiManagerOps.col.tillErrorCode": "Till error code",
  "aiManagerOps.col.state": "State",
  "aiManagerOps.col.repairCount": "Repairs",
  "aiManagerOps.col.occurredAt": "Sale time",
  "aiManagerOps.col.posTotal": "Till total",
  "aiManagerOps.col.lineCount": "Lines",
  "aiManagerOps.col.externalId": "External id",
  "aiManagerOps.col.completeness": "Data completeness",
  "aiManagerOps.asOfKind.source": "Source time",
  "aiManagerOps.asOfKind.readTime": "Read time",
  "aiManagerOps.col.asOfKind": "Time basis",

  // --- States ----------------------------------------------------------------------------
  "aiManagerOps.state.unknown": "Unknown",
  "aiManagerOps.state.domain.posting": "Posting",
  "aiManagerOps.state.domain.reconciliation": "Reconciliation",
  "aiManagerOps.state.domain.connectorHealth": "Connector health",
  "aiManagerOps.state.domain.productMaster": "Product data",
  "aiManagerOps.state.status.ok": "OK",
  "aiManagerOps.state.status.attention": "Needs attention",
  "aiManagerOps.state.status.notAvailable": "Not available",
  "aiManagerOps.state.run.running": "Running",
  "aiManagerOps.state.run.completed": "Completed",
  "aiManagerOps.state.run.failed": "Failed",
  "aiManagerOps.state.lastPosted.known": "Known",
  "aiManagerOps.state.lastPosted.none": "Nothing posted yet",
  "aiManagerOps.state.sync.captured": "Recorded, not synced yet",
  "aiManagerOps.state.sync.synced": "Synced",
  "aiManagerOps.state.sync.retryable": "Failed, will retry",
  "aiManagerOps.state.sync.needsRepair": "Failed, needs repair",
  "aiManagerOps.state.erp.posted": "Posted",
  "aiManagerOps.state.erp.pending": "Pending",
  "aiManagerOps.state.erp.failed": "Posting failed",
  "aiManagerOps.state.event.captured": "Sale recorded",
  "aiManagerOps.state.event.synced": "Synced",
  "aiManagerOps.state.event.needsRepair": "Needed repair",
  "aiManagerOps.state.event.retryable": "Failed, will retry",
  "aiManagerOps.state.event.repairResolved": "Repair resolved",
  "aiManagerOps.state.quarantine.open": "Open",
  "aiManagerOps.state.quarantine.captured": "Recorded",
  "aiManagerOps.state.quarantine.alreadyCaptured": "Already recorded",
  "aiManagerOps.state.quarantine.writtenOff": "Written off",
  "aiManagerOps.state.reason.refused": "Refused by the server",
  "aiManagerOps.state.reason.payloadDivergence": "Sale data differs",
  "aiManagerOps.state.reason.cashierClaimRefused": "Cashier identity refused",
  "aiManagerOps.state.reason.heldPreviousPairing": "Held from an earlier device pairing",
  "aiManagerOps.state.rejection.unmappedItem": "Product not mapped",
  "aiManagerOps.state.rejection.unmappedStore": "Store not mapped",
  "aiManagerOps.state.rejection.unmappedAccount": "Account not mapped",
  "aiManagerOps.state.rejection.validation": "Validation error",
  "aiManagerOps.state.rejection.closedPeriod": "Closed accounting period",
  "aiManagerOps.state.rejection.retryBudget": "Allowed attempts used up",
  "aiManagerOps.state.rejection.reconciliation": "Needs reconciliation",
  "aiManagerOps.state.rejection.other": "Other reason",

  // --- Notices, declines, gaps ---------------------------------------------------------
  "aiManagerOps.notices.label": "Notes on the values",
  "aiManagerOps.notice.currentStateOnly": "This is the current state only, not a past period.",
  "aiManagerOps.notice.readTime":
    "Some reads have no time of their own; they show what the server returned when read.",
  "aiManagerOps.notice.pageTruncated": "The list is cut short; do not read it as complete.",
  "aiManagerOps.notice.tenantLevel":
    "Connector health covers the whole organization, not one store.",
  "aiManagerOps.notice.processingPending": "The sale is still being processed on the server.",
  "aiManagerOps.notice.postingPending": "Posting to ERPNext is still pending.",
  "aiManagerOps.notice.stateUnknown":
    "Some states are unknown. That doesn't mean they weren't posted.",
  "aiManagerOps.notice.domainNotAvailable": "Some areas aren't available right now.",
  "aiManagerOps.notice.controlsOnly":
    "The store and the sale come from the page, not from the question text.",
  "aiManagerOps.declines.label": "What can't be said",
  "aiManagerOps.decline.postingNotProven":
    "This data can't confirm that the sale was posted to ERPNext.",
  "aiManagerOps.decline.causal":
    "These are the recorded facts; the data can't tell who is to blame.",
  "aiManagerOps.decline.partial": "This can't be treated as final: the data is partial.",
  "aiManagerOps.gaps.label": "What this answer does not include",
  "aiManagerOps.gap.tenantLevel":
    "Connector health is left out because the question is about one store.",
  "aiManagerOps.gap.timelineNoErp": "The sale's history holds no ERPNext posting events.",
  "aiManagerOps.gap.quarantineOpenOnly": "Only open quarantined sales are shown.",
  "aiManagerOps.gap.backlogNoMatch": "The sale wasn't found in the posting queue.",
  "aiManagerOps.gap.backlogCapped": "The posting queue search stopped at 10 pages.",

  // --- Sources ---------------------------------------------------------------------------
  "aiManagerOps.sources.title": "Sources",
  "aiManagerOps.op.summary": "Sync operations summary",
  "aiManagerOps.op.saleSyncStatus": "Sale sync status",
  "aiManagerOps.op.timeline": "Sale history",
  "aiManagerOps.op.quarantine": "Quarantined sales",
  "aiManagerOps.op.sale": "Sale",
  "aiManagerOps.op.backlog": "Posting queue",
  "aiManagerOps.source.asOf": "As of {asOf}",
  "aiManagerOps.source.noAsOf": "No time of its own; read {readAt}",
  "aiManagerOps.completeness.snapshot": "Snapshot with its own time",
  "aiManagerOps.completeness.readTime": "Read time only",
  "aiManagerOps.completeness.pageOnly": "Pages read only",

  // --- Refusals -------------------------------------------------------------------------
  "aiManagerOps.refusal.saleNotFound":
    "This sale can't be shown. Open a sale from the stores available to you.",
  "aiManagerOps.refusal.saleSelection":
    "This question is about one sale. Open the sale, then ask from its page.",
  "aiManagerOps.refusal.write":
    "The assistant doesn't retry or repair. Open the sync operations screen to do that yourself.",
  "aiManagerOps.refusal.personal": "The assistant doesn't show cashier or customer names.",
  "aiManagerOps.refusal.forecast":
    "The assistant doesn't forecast when the queue will clear. It shows the current state only.",
  "aiManagerOps.refusal.unsupported":
    "This question isn't supported yet. Choose a suggested question.",

  // --- Unavailable ------------------------------------------------------------------------
  "aiManagerOps.unavailable.system": "The assistant is turned off. Sync screens work as usual.",
  "aiManagerOps.unavailable.generic":
    "The assistant isn't available right now. Contact the account owner.",
  "aiManagerOps.unavailable.genericOwner":
    "The assistant isn't available right now for your organization.",
  "aiManagerOps.unavailable.optOutOwner":
    "You turned this feature off for your organization; turn it back on in AI settings.",
  "aiManagerOps.unavailable.quotaOwner":
    "Your organization reached its question limit for this period.",

  // --- Errors ---------------------------------------------------------------------------------
  "aiManagerOps.error.generic": "Couldn't get the answer. No data changed.",
  "aiManagerOps.error.session": "Your session has expired. Sign in again.",
  "aiManagerOps.error.rateLimited": "Too many requests in a short time.",
  "aiManagerOps.error.rateLimitedHint": "Wait a moment, then retry. No data changed.",
  "aiManagerOps.error.invalid": "The question wasn't accepted. Try a suggested question.",
  "aiManagerOps.error.filter": "The store filter isn't valid. Choose a store in the filter.",
  "aiManagerOps.error.oneStore": "Choose one store in the filter for this question.",
  "aiManagerOps.error.noChoice": "Choose a suggested question or type your own.",
  "aiManagerOps.error.questionTooLong": "The question is longer than 500 characters. Shorten it.",
  "aiManagerOps.denied": "No answer can be shown for this selection.",
  "aiManagerOps.deniedHint": "Choose from the stores available to you, then ask again.",
  "aiManagerOps.deniedHintSale": "Ask about sales from the stores available to you.",
};
