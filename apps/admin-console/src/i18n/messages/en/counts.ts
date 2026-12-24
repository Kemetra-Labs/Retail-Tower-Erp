import type { counts as ar } from "../ar/counts";
import type { MessagesOf } from "../types";

export const counts: MessagesOf<typeof ar> = {
  "counts.value.unknown": "Unknown",
  "counts.value.none": "—",
  "counts.optional": "(optional)",
  "counts.scopePrompt": "Choose a tenant from the scope bar to see stock counts.",

  // --- Pages -------------------------------------------------------------------
  "counts.title": "Stock counts",
  "counts.back": "Store inventory",
  "counts.store.sub": "Count sessions of this store.",
  "counts.store.notFound":
    "Stock counts are not enabled for this tenant, or this store is not available to you.",
  "counts.note.blind":
    "Counting is blind: expected quantities appear only after the count is submitted for review.",
  "counts.note.deskGuard":
    "Record counts here only. Do not adjust stock yourself in ERPNext while a count session is open.",

  // --- Sessions list -----------------------------------------------------------
  "counts.list.title": "Count sessions",
  "counts.list.caption": "The store's count sessions, newest first",
  "counts.list.col.opened": "Opened",
  "counts.list.col.state": "Status",
  "counts.list.col.products": "Products",
  "counts.list.col.openedBy": "Opened by",
  "counts.list.col.findings": "Late findings",
  "counts.list.filter": "Filter by status",
  "counts.list.filter.all": "All statuses",
  "counts.list.loadingNoun": "count sessions",
  "counts.list.loadFailed": "Count sessions could not be loaded.",
  "counts.list.empty": "No count sessions in this store yet. Open one to start counting.",
  "counts.list.emptyFiltered": "No sessions with this status.",
  "counts.list.loadMore": "Load older sessions",

  // --- Open a count --------------------------------------------------------------
  "counts.open.title": "Open a count session",
  "counts.open.sub":
    "Choose the products to count. Each product is counted whole, across every location and status of the store.",
  "counts.open.search": "Search a product by name or code",
  "counts.open.searchAction": "Search",
  "counts.open.searchFailed": "The catalog search failed. Try again.",
  "counts.open.loadingNoun": "products",
  "counts.open.noProducts": "No matching products.",
  "counts.open.results": "Search results",
  "counts.open.tracked": "Batch or serial",
  "counts.open.selected": {
    one: "1 product chosen.",
    other: "{count} products chosen.",
  },
  "counts.open.error.empty": "Choose at least one product.",
  "counts.open.note": "Note",
  "counts.open.submit": "Open count session",
  "counts.open.failed": "The count session was not opened",

  // --- Session ---------------------------------------------------------------------
  "counts.session.title": "Count session",
  "counts.session.back": "All count sessions",
  "counts.session.loadingNoun": "the count session",
  "counts.session.loadFailed": "The count session could not be loaded.",
  "counts.session.notFound":
    "Stock counts are not enabled for this tenant, or this count session is not available.",

  "counts.state.open": "Open",
  "counts.state.cut_taken": "Cut taken",
  "counts.state.submitted": "Awaiting approval",
  "counts.state.approved": "Approved",
  "counts.state.posting": "Posting",
  "counts.state.confirmed": "Completed",
  "counts.state.needs_attention": "Needs attention",
  "counts.state.closed": "Closed",
  "counts.state.cancelled": "Cancelled",

  // --- Status and facts -------------------------------------------------------------
  "counts.status.title": "Status",
  "counts.erp.title": "ERPNext status",
  "counts.erp.posting":
    "The approved count is being posted to ERPNext. ERPNext has not confirmed the result yet.",
  "counts.erp.confirmed":
    "This count is complete: everything it had to post to ERPNext is confirmed.",
  "counts.erp.needs_attention":
    "The approved count needs attention: the posting was rejected or could not be confirmed, or a late event appeared after approval. No ERPNext document is cancelled to hide a mismatch.",
  "counts.zoneRefused.title": "ERPNext's time zone changed",
  "counts.zoneRefused.message":
    "Retail Tower can't confirm that this count corrected ERPNext's stock, because ERPNext's time zone changed after the approval. Unless these products were counted again since, make the time zones of the store and ERPNext the same, then start a new count. Retail Tower shows when counting is possible.",
  "counts.selfApproved.title": "Self-approved",
  "counts.selfApproved.message":
    "This session was approved by someone who took part in counting or submitting it, under the tenant owner's documented exception. It is marked in review and audit.",
  "counts.policy.strict": "Approved by another person",
  "counts.policy.exception": "Small-shop exception",
  "counts.fact.opened": "Opened",
  "counts.fact.cut": "Count Cut",
  "counts.fact.submitted": "Submitted for review",
  "counts.fact.approved": "Approved",
  "counts.fact.cancelled": "Cancelled",
  "counts.fact.note": "Note",
  "counts.fact.products": "Products",
  "counts.fact.findings": "Late event findings",

  // --- Capture -------------------------------------------------------------------------
  "counts.capture.title": "Counting",
  "counts.capture.sub":
    "Record what is on the shelf at each location and status. Expected quantities are not shown here, so they cannot influence the count.",
  "counts.capture.product": "Product",
  "counts.capture.location": "Stock location",
  "counts.capture.status": "Status",
  "counts.capture.quantity": "Counted quantity",
  "counts.capture.unit": "Counted unit",
  "counts.capture.choose": "Choose…",
  "counts.capture.submit": "Record count",
  "counts.capture.saved": "Count recorded.",
  "counts.capture.failed": "The count was not recorded",
  "counts.capture.locationsFailed": "Stock locations could not be loaded. Reload the page.",
  "counts.capture.error.product": "Choose the product.",
  "counts.capture.error.location": "Choose the stock location.",
  "counts.capture.error.quantity": "Enter a quantity of zero or more, with at most four decimals.",
  "counts.capture.error.unit": "Enter the unit you counted in (up to 32 characters).",
  "counts.capture.recorded": "Recorded in this visit",
  "counts.capture.recordedEmpty": "Nothing recorded in this visit yet.",
  "counts.capture.coverage": "Coverage",
  "counts.capture.covered": "Count recorded",
  "counts.capture.notCovered": "No count recorded",
  "counts.capture.coverageNote":
    "This list shows only what you recorded in this visit. The server checks every product when you submit and refuses the submit if a product has no count.",

  // --- Commands ------------------------------------------------------------------------
  "counts.actions.title": "Actions",
  "counts.cut.title": "Count Cut",
  "counts.cut.sub":
    "The Count Cut freezes the expected quantity of every product. Take it first, then count. The store can keep selling while you count.",
  "counts.cut.action": "Take the Count Cut",
  "counts.cut.failed": "The Count Cut was not taken",
  "counts.submit.title": "Submit for review",
  "counts.submit.sub":
    "Submit when every product is counted. Every POS device must have reported at least one minute after the last count, and the ERPNext import must have caught up. Then expected quantities and variances appear, and you can send chosen products back for a recount before approval.",
  "counts.submit.action": "Submit for review",
  "counts.submit.failed": "The count was not submitted",
  "counts.cancel.start": "Cancel this count session",
  "counts.cancel.title": "Cancel this count session",
  "counts.cancel.consequence":
    "Recorded counts and the audit trail are kept and no quantity changes. A cancelled session cannot be reopened.",
  "counts.cancel.reason": "Reason for cancelling",
  "counts.cancel.error.reason": "Write the reason for cancelling.",
  "counts.cancel.confirm": "Confirm cancel",
  "counts.cancel.keep": "Keep the session",
  "counts.cancel.failed": "The count session was not cancelled",

  // --- Review ----------------------------------------------------------------------------
  "counts.review.title": "Variance review",
  "counts.review.sub":
    "Expected is the quantity at the Count Cut, less what was sold before the product was counted. Variance is counted minus expected. Figures are as the server sent them. A product's first count can include sales made before sales started to reduce stock here, so a shortage alone does not mean goods are missing.",
  "counts.review.caption": "Count variances by product",
  "counts.review.col.product": "Product",
  "counts.review.col.expected": "Expected when counted",
  "counts.review.col.counted": "Counted",
  "counts.review.col.variance": "Variance",
  "counts.review.col.flags": "Flags",
  "counts.review.col.actions": "Action",
  "counts.review.loadingNoun": "variances",
  "counts.review.loadFailed": "Variances could not be loaded.",
  "counts.review.skipped": {
    one: "1 product is skipped: this count does not change its stock. The reason is on its line.",
    other:
      "{count} products are skipped: this count does not change their stock. The reason is on each line.",
  },
  "counts.review.empty": "There are no lines to review.",
  "counts.review.acknowledge": "I reviewed this line",
  "counts.review.acknowledgeLine": "Confirm review of {product}",
  "counts.review.acknowledged": "Reviewed",
  "counts.review.cannotPost": "Will not post",
  "counts.review.recount": "Recount",
  "counts.review.recountLine": "Recount {product}",
  "counts.flag.divergence": "Differs from ERPNext",
  "counts.flag.stale_snapshot": "Stale ERPNext snapshot",
  "counts.flag.pending": "Movements still posting",
  "counts.flag.unmapped": "Not mapped to ERPNext",
  "counts.flag.uom_mismatch": "Different unit",
  "counts.refusal.count_up_without_valuation_history":
    "An increase cannot be posted for a product with no earlier stock or valuation in ERPNext. A receipt or valuation is needed first. The rest of the session proceeds.",
  "counts.refusal.count_line_unmapped":
    "This product is not mapped to an ERPNext item, so it cannot be posted. The rest of the session proceeds.",
  "counts.refusal.count_line_uom_mismatch":
    "The units do not match, so it cannot be posted: either it was counted in another unit, or ERPNext's unit for it is not matched in the connector's unit list. The rest of the session proceeds.",
  "counts.refusal.count_line_movement_unclear.closed":
    "Stock of this product moved while it was being counted, so it was skipped. Check the clocks of the tills, then start a new count for this product once its waiting sales are processed.",
  "counts.refusal.count_line_movement_unclear":
    "Stock of this product moved while it was being counted, so it was skipped. Count it again; if it is skipped again, check the clocks of the tills and start a new count for this product once its waiting sales are processed. The rest of the session proceeds.",

  // --- Approval and recount --------------------------------------------------------------
  "counts.approve.action": "Approve the count",
  "counts.approve.failed": "The count was not approved",
  "counts.approve.loadingLines": "Loading every line before approval…",
  "counts.approve.pending": {
    zero: "Every flagged line is reviewed. You can approve.",
    one: "1 flagged line is not reviewed yet.",
    other: "{count} flagged lines are not reviewed yet.",
  },
  "counts.approve.tookPart":
    "You took part in counting or submitting this session. The server requires someone else to approve it, unless the tenant owner enabled the small-shop exception. The server decides.",
  "counts.recount.reason": "Reason for the recount",
  "counts.recount.error.reason": "Write the reason for the recount.",
  "counts.recount.action": {
    zero: "Send back for a recount",
    one: "Recount 1 product",
    other: "Recount {count} products",
  },

  // --- Late events -------------------------------------------------------------------------
  "counts.late.title": "Late events",
  "counts.late.sub":
    "A sale or ERPNext document from before the product was counted that arrived after the count was submitted. No stock movement is made automatically. Counting the product again puts it right.",
  "counts.late.caption": "Late event findings, oldest first",
  "counts.late.col.product": "Product",
  "counts.late.col.assessment": "Effect on availability",
  "counts.late.col.quantity": "Quantity",
  "counts.late.col.risk": "Oversell risk",
  "counts.late.col.event": "Event",
  "counts.late.col.detected": "Detected",
  "counts.late.understated": "The count understates availability",
  "counts.late.overstated": "The count overstates availability",
  "counts.late.oversell": "Oversell risk",
  "counts.late.noOversell": "No risk",
  "counts.late.loadingNoun": "findings",
  "counts.late.loadFailed": "Late event findings could not be loaded.",
  "counts.late.empty": "No findings.",
  "counts.late.loadMore": "Load more findings",
  "counts.late.col.next": "What to do",
  "counts.late.next.recount": "Count this product again",
  "counts.late.next.settled": "Put right by a later count",
  "counts.late.next.compensated": "Corrected by a stock movement",
  "counts.late.asSold": "No stock movement: quantity as sold",
  "counts.erpRefusal.refused": "ERPNext did not take this line.",
  "counts.erpRefusal.uncertain": "It is not certain that ERPNext took this line.",
  "counts.erpRefusal.next":
    "The count stands in Retail Tower. Correct the cause in ERPNext, then count the product again.",

  "counts.cut.devices": "POS devices blocking the submit",
  "counts.cut.warehouses": "ERPNext warehouses that must catch up first",
  "counts.cut.device.no_heartbeat": "The device has sent no health report",
  "counts.cut.device.stale_heartbeat":
    "The device has not reported since the last count, or reported less than a minute after it",
  "counts.cut.device.queue_unknown":
    "The device's report is incomplete: its queues, event sequence or clock is missing",
  "counts.cut.device.queue_pending":
    "A sale, void or return of this device is not settled yet, or a sale it could not send is still open",
  "counts.cut.refusedSales.act":
    "If the device has synced, a sale it could not send must be recorded or closed first.",
  "counts.cut.refusedSales.link": "Open sales the till could not send",
  "counts.cut.refusedSales.ask":
    "If the device has synced, a sale it could not send must be recorded or closed first. Ask an owner or a tenant admin to do it.",
  "counts.cut.warehouse.import_not_past_cut": "No completed stock import covers the last count yet",
  "counts.error.ownerOnly": "Only the owner of the business can change this setting.",

  "counts.selfSetting.title": "Small-shop self-approval",
  "counts.selfSetting.sub":
    "By default someone other than the counters and the submitter approves a count. If you run the shop alone or with very few people, you can allow self-approval with a recorded reason. Every change is audited and self-approved sessions are marked in review. There is no variance threshold and no override from outside the tenant.",
  "counts.selfSetting.on": "Self-approval is allowed.",
  "counts.selfSetting.off": "Self-approval is not allowed.",
  "counts.selfSetting.changed": "Changed by {who} at {when}.",
  "counts.selfSetting.enable": "Allow self-approval of counts",
  "counts.selfSetting.reason": "Reason for allowing it",
  "counts.selfSetting.error.reason": "Write the reason for allowing self-approval.",
  "counts.selfSetting.save": "Save setting",
  "counts.selfSetting.saved": "Setting saved.",
  "counts.selfSetting.failed": "The setting was not saved",
  "counts.selfSetting.loadingNoun": "the setting",
  "counts.selfSetting.loadFailed": "The setting could not be loaded.",
  "counts.selfSetting.notAvailable": "This setting is not available.",

  // --- Refusals (a typed code selects the message; the code stays visible) -----------------
  "counts.error.code": "Code: {code}",
  "counts.error.noAnswer":
    "The server did not answer, so it is not known whether the request was applied. Try again: the same request is never applied twice.",
  "counts.error.notInState":
    "This action is not available in the session's current status. Nothing changed. Refresh the page.",
  "counts.error.trackedRefused":
    "A batch or serial product cannot be counted yet. The session was not opened. Remove that product.",
  "counts.error.scopeInUse":
    "At least one product is already in another live count session of the store. The session was not opened.",
  "counts.error.cutBlocked":
    "The count cannot be submitted yet: a POS device of the store still has to report or send its sales, a sale a till could not send is still open, or the ERPNext import has not caught up. Your counts are kept. Try again in a few minutes; if it is still blocked, resolve what is listed.",
  "counts.error.timezoneNotReady":
    "Nothing changed. A count needs the store and ERPNext on the same time zone; otherwise ERPNext orders sales around midnight wrongly and its stock ends wrong.",
  "counts.zone.pair": "Store: {store}. ERPNext: {site}.",
  "counts.zone.site": "ERPNext: {site}.",
  "counts.zone.unreported":
    "ERPNext's time zone is not known: the Connector has not reported it in the last 15 minutes. Check that the Connector runs and is up to date, then try again.",
  "counts.zone.unrecognised":
    "ERPNext's time zone is not recognised. Choose an Area/City name, such as Africa/Cairo, in ERPNext's System Settings.",
  "counts.zone.fixStore":
    "Set the store's time zone in the store's settings. Counting is possible 26 hours after the change.",
  "counts.zone.fixEither":
    "Correct the one that is wrong: the store's in the store's settings, or ERPNext's in its System Settings. Counting is possible 26 hours after the change.",
  "counts.zone.changed":
    "One of the two time zones changed, or was reported for the first time, less than 26 hours before the count, or after it.",
  "counts.zone.retryAt": "Counting is possible again after {time}.",
  "counts.zone.clock":
    "The clock is set back now, so this hour occurs twice and ERPNext cannot order the count. Try again when the repeated hour is over.",
  "counts.zone.recount":
    "If this count is already waiting for approval, cancel it and start a new one.",
  "counts.error.approverConflict":
    "Whoever took part in counting or submitting cannot approve, unless the tenant owner enabled the small-shop exception. The count was not approved. Ask another person to approve it.",
  "counts.error.notAcknowledged":
    "A flagged line has not been reviewed. The count was not approved. Review every flagged line.",
  "counts.error.lineStale":
    "A line changed after you reviewed it (a recount). The count was not approved. The lines were reloaded: review again.",
  "counts.error.keyConflict": "The request key conflicts. Nothing was applied. Try again.",
  "counts.error.conflict":
    "The server refused the request because it conflicts with the session's state. Nothing changed.",
  "counts.error.validation": "The server rejected the values entered. Check them and try again.",
  "counts.error.session": "Your session has ended. Sign in again.",
  "counts.error.forbidden": "This action is not available to your role or for this store.",
  "counts.error.notFound": "The session or store is not available.",
  "counts.error.rateLimited": "Too many requests in a short time. Wait a moment, then retry.",
  "counts.error.rateLimitedFor": {
    one: "Too many requests in a short time. Retry in 1 second.",
    other: "Too many requests in a short time. Retry in {count} seconds.",
  },
  "counts.error.generic":
    "The request could not be completed. It is not known whether anything changed. Try again.",
  "counts.error.readinessUnmet":
    "Count Sessions were not switched on: something they depend on is not proven ready. Nothing changed. Fix the items listed, then try again.",
  "counts.error.sessionsOpen":
    "Count Sessions were not switched off: a count is still in progress. Nothing changed. Finish or cancel every open count first.",
  "counts.error.legacyBlocked":
    "This tenant counts through Count Sessions, so the immediate stock count is not accepted. Nothing changed.",
  "counts.boundary.no_live_store": "The tenant has no live store to count.",
  "counts.boundary.store_warehouse_unmapped":
    "The store has no active stock warehouse mapping to ERPNext.",
  "counts.boundary.store_barrier_unprovable":
    "The store's counts cannot be proven: a device has not reported, reports incompletely, or a warehouse has no completed stock import.",
  "counts.boundary.connector_not_seen": "The ERPNext Connector has not reported recently.",
  "counts.boundary.connector_version_unlisted":
    "The Connector has not reported that it accepts count postings.",
  "counts.boundary.erp_back_dated_role_unverified":
    "The Connector has not freshly verified the ERP back-dated stock role.",
  "counts.boundary.erp_timezone_unreported":
    "The Connector has not reported ERPNext's time zone in the last 15 minutes. Check that it runs and is up to date.",
  "counts.boundary.erp_timezone_unrecognised":
    "ERPNext's time zone is not recognised. Choose an Area/City name, such as Africa/Cairo, in ERPNext's System Settings.",
  "counts.boundary.store_timezone_mismatch":
    "The store and ERPNext are on different time zones, so a count would leave ERPNext with wrong stock. Counting is possible 26 hours after this is corrected.",
  "counts.activation.link.timezone": "Open the store's time zone",
  "counts.activation.title": "Count Sessions activation",
  "counts.activation.sub":
    "Switch the physical count journey on for this organization. While it is on, the immediate stock count is refused, so there is only one way to count. It is off until an owner or administrator turns it on.",
  "counts.activation.on": "Count Sessions are on.",
  "counts.activation.off": "Count Sessions are off.",
  "counts.activation.changed": "Changed by {who} at {when}.",
  "counts.activation.ready": "Everything Count Sessions depend on is ready.",
  "counts.activation.notReady": "Not ready to switch on. These items are not proven:",
  "counts.activation.storeScoped": "Store: {store}",
  "counts.activation.link.device": "Open the device page to clear this",
  "counts.activation.link.warehouse": "Open the ERP warehouse mappings",
  "counts.activation.turnOn": "Switch on Count Sessions",
  "counts.activation.turnOff": "Switch off Count Sessions",
  "counts.activation.readOnly": "Only an owner or administrator can change this.",
  "counts.activation.saved": "Setting saved.",
  "counts.activation.failed": "The setting was not changed",
  "counts.activation.loadingNoun": "the activation setting",
  "counts.activation.loadFailed": "The activation setting could not be loaded.",
  "counts.activation.notAvailable": "This setting is not available.",
  "counts.erpChange.agreesUp":
    "The count agrees with Retail Tower, but approving raises ERPNext's stock by {n}.",
  "counts.erpChange.agreesDown":
    "The count agrees with Retail Tower, but approving lowers ERPNext's stock by {n}.",
  "counts.erpChange.up":
    "Approving raises ERPNext's stock by {n}, which is not the same as the variance.",
  "counts.erpChange.down":
    "Approving lowers ERPNext's stock by {n}, which is not the same as the variance.",
  "counts.erpChange.unchanged": "Approving leaves ERPNext's stock as it is.",
  "counts.erpChange.unknown":
    "Approving sets ERPNext's stock to the count. How much that changes it is not known.",
  "counts.erpChange.noNetChange":
    "Approving sends this count to ERPNext. No net change is expected.",
  "counts.erpChange.inFlight":
    "The ERPNext change on a line does not include movements still on their way to ERPNext.",
  "counts.erpChange.lines": {
    one: "1 line may change ERPNext's stock by something other than the count variance.",
    other: "{count} lines may change ERPNext's stock by something other than the count variance.",
  },
};
