import type { booksCutover as ar } from "../ar/booksCutover";
import type { MessagesOf } from "../types";

/** English copy for the books cutover (opening balances) page (RT-1704). */
export const booksCutover: MessagesOf<typeof ar> = {
  "booksCutover.nav.label": "Opening balances",
  "booksCutover.title": "Opening balances and books cutover",
  "booksCutover.sub.manage":
    "The tenant's previous books enter the accounting system on one date: counted stock with its cost, the open invoices and the opening Trial Balance the accountant signed. Only the tenant owner sends them.",
  "booksCutover.sub.view": "View only. The tenant owner sends the opening balances.",
  "booksCutover.unavailable": "Opening balances are not available for this tenant.",
  "booksCutover.sessionExpired": "Your session has ended. Sign in again.",
  "booksCutover.loadFailed": "The opening balances status could not be loaded.",
  "booksCutover.retry": "Try again",
  "booksCutover.loadingNoun": "opening balances status",
  "booksCutover.statusTitle": "Status",
  "booksCutover.corrections":
    "The opening balances were sent. Any later correction is an adjusting entry the accountant records in the accounting system, not a second batch.",
  "booksCutover.stillPosting":
    "The opening balances were sent. Wait until every part is posted before correcting anything. If a part is refused, it is recovered from this page.",

  "booksCutover.status.not_started": "Not sent yet",
  "booksCutover.status.submitted": "Sent, waiting to post",
  "booksCutover.status.posting": "Posting",
  "booksCutover.status.posted": "Fully posted",
  "booksCutover.status.failed": "Refused by the accounting system",
  "booksCutover.store.waiting": "Waiting to post",
  "booksCutover.store.posting": "Posting",
  "booksCutover.store.posted": "Posted",
  "booksCutover.store.failed": "Refused",

  "booksCutover.field.status": "Status",
  "booksCutover.field.cutoverDate": "Cutover date",
  "booksCutover.field.submitted": "Sent",
  "booksCutover.field.never": "No batch has been sent yet.",
  "booksCutover.field.submittedAt": "{at}, by",
  "booksCutover.field.preCutoverSales": "Sales before the cutover",
  "booksCutover.field.preCutoverSalesValue": "{count}, never posted to the accounting system.",
  "booksCutover.field.statements": "Financial statements",
  "booksCutover.statements.closed":
    "Not opened yet. They open once the opening balances are fully posted.",
  "booksCutover.statements.open": "Open from",
  "booksCutover.stores.caption": "Opening stock per store",
  "booksCutover.stores.store": "Store",
  "booksCutover.stores.status": "Status",
  "booksCutover.stores.heldForOpening": "Sales waiting for the opening balances",
  "booksCutover.stores.held": "Sales waiting on its opening stock",

  "booksCutover.form.label": "Send the opening balances",
  "booksCutover.form.warnTitle": "Sent once",
  "booksCutover.form.warnBody":
    "Once sent, the balances post to the accounting system on the cutover date, and a second batch is possible only if the system refuses this one. Review the files with the accountant before sending.",
  "booksCutover.form.cutoverDate": "Cutover date",
  "booksCutover.form.cutoverDateHint":
    "The first day of the books in the accounting system; today or earlier.",
  "booksCutover.form.startDateHint":
    "The books start date recorded for this tenant. It cannot be changed here.",
  "booksCutover.form.currency": "Company currency",
  "booksCutover.form.submit": "Send the opening balances",

  "booksCutover.form.replaceTitle": "Send the whole corrected opening",
  "booksCutover.form.replaceBody":
    "The corrected opening replaces the refused one. Send every file again, signed again by the accountant, not only the part that was refused. Stock already posted is not posted twice.",
  "booksCutover.form.submitCorrected": "Send the corrected opening",

  "booksCutover.wait.title": "Nothing goes to ERPNext until the opening is in",
  "booksCutover.wait.titleOver": "The opening is in",
  "booksCutover.wait.body":
    "Sales and other work go on as usual. Their documents wait here and are sent automatically once the whole opening has posted. This wait is intended; it is not a broken connection.",
  "booksCutover.wait.bodyOver": "Documents go to ERPNext as usual since the whole opening posted.",
  "booksCutover.wait.startDate": "Books start date:",
  "booksCutover.wait.days": {
    one: "{count} day ago",
    other: "{count} days ago",
  },
  "booksCutover.wait.since": "Waiting since {at}",
  "booksCutover.wait.waiting": {
    one: "{count} document is waiting.",
    other: "{count} documents are waiting.",
  },
  "booksCutover.wait.olderNotSent":
    "Those from before the start are not sent; they are closed when the opening is sent.",
  "booksCutover.wait.closed": {
    one: "{count} document from before the start is never sent: the opening balances include it.",
    other:
      "{count} documents from before the start are never sent: the opening balances include them.",
  },
  "booksCutover.wait.returns": {
    one: "{count} return or void made after the start, of an older sale, is not sent and is not in the opening balances. The accountant records its money in ERPNext by hand, and a stock count corrects its quantity.",
    other:
      "{count} returns or voids made after the start, of older sales, are not sent and are not in the opening balances. The accountant records their money in ERPNext by hand, and a stock count corrects their quantities.",
  },
  "booksCutover.wait.block":
    "Sending is off until the conditions above are met. This page updates by itself, and your files stay here.",

  "booksCutover.unmet.title": "What is needed before sending",
  "booksCutover.unmet.startDayNotBegun":
    "The books start day has not begun in every store yet. Wait until it has.",
  "booksCutover.unmet.storeUnmapped":
    "A store has no warehouse in ERPNext. Link it on the links page.",
  "booksCutover.unmet.storeTimeZoneDiffers":
    "A store's time zone differs from the ERPNext site's, or the site's was not reported lately. Make them the same.",
  "booksCutover.unmet.connectorNotSingle":
    "There is not exactly one active connection to the accounting system. Keep only one, then wait 15 minutes.",
  "booksCutover.unmet.openingKindsNotAccepted":
    "The accounting system connector is not connected or does not accept opening balances. Connect or update it.",
  "booksCutover.unmet.connectorUpdateNeeded":
    "The accounting system connector cannot check that ERPNext's books are empty. Update it, then check ERPNext.",
  "booksCutover.unmet.erpHistoryUnknown":
    "Whether ERPNext's books are empty is not known. Check ERPNext; a check counts for 15 minutes.",
  "booksCutover.unmet.erpHistoryExists":
    "ERPNext's books are not empty. Cancel the documents in them there, POS Invoices that are not consolidated included, then check again.",
  "booksCutover.unmet.fiscalYearUnknown":
    "Whether ERPNext's fiscal years cover every date is not known. Check ERPNext.",
  "booksCutover.unmet.fiscalYearMissing":
    "ERPNext has no fiscal year for the start date or for the date of an old invoice. Create it there, then check again.",
  "booksCutover.unmet.saleEffectsOn":
    "Sales already change stock, and that must stay off until the opening is in. Contact support.",
  "booksCutover.unmet.trackedSellingOn":
    "Selling tracked items is on, and it must stay off until the opening is in. Contact support.",
  "booksCutover.unmet.purchasesBeforeStart":
    "A purchase from before the start is meant for ERPNext. Contact support.",
  "booksCutover.unmet.transfersOnTheWay":
    "Goods that were on the way between two stores when the books started are not all confirmed, or the receiving store's opening stock holds less than was on the way to it.",
  "booksCutover.unmet.other": "A condition this version does not know. Reload the page.",
  "booksCutover.unmet.days": "Dates without a fiscal year:",

  "booksCutover.goods.title": "Goods on the way when the books started",
  "booksCutover.goods.body":
    "These goods were on neither store's shelf at the count. The receiving store's opening stock must include them, even if they arrived later.",
  "booksCutover.goods.route": "From {from} to {to}, dispatched {at}",
  "booksCutover.goods.unnamed":
    "Only the first 30 product names are shown here; the others show as their code.",
  "booksCutover.goods.confirm":
    "I confirm these quantities are counted in the receiving store's opening stock.",

  "booksCutover.short.caption": "Opening stock is less than what was on the way",
  "booksCutover.short.product": "Product",
  "booksCutover.short.onTheWay": "Was on the way",
  "booksCutover.short.opening": "In the sent file",

  "booksCutover.old.caption": "Documents in ERPNext from before the start",
  "booksCutover.old.advice":
    "The opening balances include these documents, so leaving them counts them twice. Cancel them in ERPNext if that is not done yet. They stay listed here after they are cancelled.",

  "booksCutover.recovery.title": "Recover the refused opening",
  "booksCutover.recovery.nextLabel": "Next step:",
  "booksCutover.recovery.next.partsWaiting":
    "Wait. A part is still waiting for the accounting system. This page updates by itself.",
  "booksCutover.recovery.next.connectorNotSingle":
    "Keep exactly one active connection to the accounting system, then wait 15 minutes. Until then it is not certain which site answers.",
  "booksCutover.recovery.next.lookNeeded":
    "Check the accounting system (ERPNext). A check counts for 15 minutes, and only if it was asked for after the last change to a part.",
  "booksCutover.recovery.next.documentsUnsettled":
    "Deal with the documents listed below in ERPNext, then check again. Retail Tower does not cancel them.",
  "booksCutover.recovery.next.ready":
    "Nothing stands in the way. The owner can send the corrected opening now.",
  "booksCutover.recovery.next.unknown":
    "The opening cannot be replaced yet, for a reason this version does not know. Reload the page.",
  "booksCutover.recovery.block.partsWaiting":
    "Sending is off: a part is still waiting for the accounting system. Your files stay here.",
  "booksCutover.recovery.block.connectorNotSingle":
    "Sending is off: it is not certain which accounting site answers. Your files stay here.",
  "booksCutover.recovery.block.lookNeeded":
    "Sending is off until the accounting system is checked. Your files stay here.",
  "booksCutover.recovery.block.documentsUnsettled":
    "Sending is off until the documents above are dealt with and checked again. Your files stay here.",
  "booksCutover.recovery.ways":
    "If every file is right, fix the cause in the accounting system and send the refused part again. If a file is wrong, or a document of the part was cancelled, send the whole corrected opening instead.",
  "booksCutover.recovery.listed": "Showing the first {listed} of {total}.",

  "booksCutover.look.ask": "Check ERPNext",
  "booksCutover.look.awaited": "Checking. The answer normally arrives within a minute or two.",
  "booksCutover.look.awaitedTooEarly":
    "A check is running, but it was asked for before the last change, so it will not count. Wait for it to end (at most 5 minutes), then check again.",
  "booksCutover.look.missed":
    "The last check ended without an answer that counts. Check again; if it repeats, check the connection to the accounting system.",
  "booksCutover.look.lost": "Whether the check ended could not be read. Check again.",
  "booksCutover.look.failed": "The check could not be asked for. Try again.",
  "booksCutover.look.unknown":
    "No clear answer arrived, so whether the check was asked for is unknown. Asking again is safe.",
  "booksCutover.look.rateLimited": "Too many requests in a short time. Try again shortly.",
  "booksCutover.look.lookedAt": "Checked at {at}",
  "booksCutover.look.keptWrong":
    "If posted stock is itself wrong and nothing has been sold, received or moved in that store in ERPNext since, cancel its document there and check again; the corrected opening then sends it again. Otherwise do not cancel it. Keep its lines and ask the accountant to correct it.",
  "booksCutover.look.kept": {
    one: "{count} posted stock part stays. Keep its lines, the cutover date and the currency unchanged in the corrected file.",
    other:
      "{count} posted stock parts stay. Keep their lines, the cutover date and the currency unchanged in the corrected file.",
  },
  "booksCutover.look.gone": {
    one: "{count} posted stock part is no longer in the accounting system. The corrected opening sends its stock again.",
    other:
      "{count} posted stock parts are no longer in the accounting system. The corrected opening sends their stock again.",
  },

  "booksCutover.part.caption": "Refused parts",
  "booksCutover.part.part": "Part",
  "booksCutover.part.reason": "Reason",
  "booksCutover.part.action": "Action",
  "booksCutover.part.stock": "Opening stock:",
  "booksCutover.part.ledger": "Invoices and Trial Balance",
  "booksCutover.part.send": "Send this part again",
  "booksCutover.part.queued": "The part was sent again and is waiting for the accounting system.",
  "booksCutover.part.unchanged":
    "This part was already posted or already waiting. Nothing was sent again.",
  "booksCutover.part.stillFailing":
    "The part was not sent: this opening was replaced. The current status is loaded.",
  "booksCutover.part.unavailable":
    "This part can no longer be sent again. The current status is loaded.",
  "booksCutover.part.rateLimited":
    "Too many requests in a short time. The part was not sent. Try again shortly.",
  "booksCutover.part.rejected": "The server refused to send this part again. Nothing changed.",
  "booksCutover.part.earlierUnknown":
    "An earlier try at sending this part got no clear answer, so it may have been sent. Watch the status.",
  "booksCutover.part.unknown":
    "No clear answer arrived, so whether the part was sent again is unknown. Sending it again is safe.",

  "booksCutover.parts.send": "Send every refused part again",
  "booksCutover.parts.queued":
    "The refused parts were sent again and are waiting for the accounting system.",
  "booksCutover.parts.unchanged": "No part can be sent again. Nothing changed.",
  "booksCutover.parts.stillFailing":
    "The parts were not sent: this opening was replaced. The current status is loaded.",
  "booksCutover.parts.unavailable":
    "Sending the parts again is not available. The current status is loaded.",
  "booksCutover.parts.rateLimited":
    "Too many requests in a short time. The parts were not sent. Try again shortly.",
  "booksCutover.parts.rejected": "The server refused to send the parts again. Nothing changed.",
  "booksCutover.parts.unknown":
    "No clear answer arrived, so whether the parts were sent again is unknown. Sending them again is safe.",

  "booksCutover.reason.accountNotAllowed":
    "An account in the Trial Balance cannot hold an opening balance, or it is frozen.",
  "booksCutover.reason.billNumberRepeated":
    "A supplier invoice number appears twice, and the accounting system does not allow that.",
  "booksCutover.reason.booksNotEmpty":
    "ERPNext holds an entry or document that is not part of this opening. Find it there in the General Ledger, the Stock Ledger or the POS Invoices that are not consolidated, and cancel it, then send the refused parts again.",
  "booksCutover.reason.closedPeriod":
    "The date is in a closed period or outside every fiscal year.",
  "booksCutover.reason.controlAccount":
    "The Trial Balance names a receivable, payable or stock account; those belong in the other files.",
  "booksCutover.reason.costPrecision": "An amount has more decimals than the site keeps.",
  "booksCutover.reason.currencyMismatch": "The currency is not the company's currency.",
  "booksCutover.reason.invalidShape":
    "The accounting system could not accept the data of this part.",
  "booksCutover.reason.notAStockItem": "An item does not keep stock.",
  "booksCutover.reason.notSubmitted": "ERPNext did not finish a document at once.",
  "booksCutover.reason.stockNotFirst":
    "An item already has stock movements in this store's warehouse.",
  "booksCutover.reason.partyConflict":
    "A customer or supplier name is already used by another party.",
  "booksCutover.reason.partyNotAllowed": "A customer or supplier is blocked.",
  "booksCutover.reason.quantityPrecision": "A quantity has more decimals than the site keeps.",
  "booksCutover.reason.reconciliationRequired":
    "Part of it may be in the accounting system, or a document of it was cancelled there. Check first.",
  "booksCutover.reason.retryBudgetExhausted":
    "It could not be posted after several tries. Check ERPNext.",
  "booksCutover.reason.stockPartCancelled":
    "A posted stock document of this opening was cancelled. Send the whole corrected opening, even if the files did not change.",
  "booksCutover.reason.stockValueRounding": "The site rounds stock values differently.",
  "booksCutover.reason.temporaryOpeningNotZero":
    "The Temporary Opening account does not end at zero.",
  "booksCutover.reason.tooManyRows": "The document has more than 100 rows.",
  "booksCutover.reason.trackedItem":
    "An item is tracked by batch or serial number, which an opening does not support.",
  "booksCutover.reason.unmappedAccount": "An account is missing, disabled or a group.",
  "booksCutover.reason.unmappedWarehouse": "The store's warehouse is missing or cannot be used.",
  "booksCutover.reason.unmappedItem": "An item is missing or cannot hold opening stock.",
  "booksCutover.reason.uomMismatch": "A unit does not match the item's stock unit.",
  "booksCutover.reason.other": "Refused by the accounting system.",

  "booksCutover.document.caption": "Documents to deal with in ERPNext",
  "booksCutover.document.document": "Document",
  "booksCutover.document.state": "State",
  "booksCutover.document.todo": "What to do",
  "booksCutover.document.submitted": "Submitted",
  "booksCutover.document.draft": "Draft",
  "booksCutover.document.inProgress": "In progress",
  "booksCutover.document.advice.wait": "Wait until ERPNext finishes with it, then check again.",
  "booksCutover.document.advice.draft":
    "If it is right, submit it in ERPNext, then send its part again here. If it is wrong, delete it there.",
  "booksCutover.document.advice.draftLedger":
    "If every file is right, submit it in ERPNext, then send the invoices and Trial Balance part again here. If anything in the files is wrong, delete it and cancel every other document of that part.",
  "booksCutover.document.advice.draftLeftover": "Delete it in ERPNext.",
  "booksCutover.document.advice.submitted":
    "If it is right, send its part again here. If it is wrong, cancel it in ERPNext.",
  "booksCutover.document.advice.submittedLedger":
    "If every file is right, send the invoices and Trial Balance part again here. If anything in the files is wrong, cancel every document of that part in ERPNext, not only this one.",
  "booksCutover.document.advice.submittedLeftover": "Cancel it in ERPNext.",

  "booksCutover.changed.header": "The posted stock keeps the date and currency it was posted with:",
  "booksCutover.changed.caption": "Lines that no longer match",
  "booksCutover.changed.item": "Item in ERPNext",
  "booksCutover.changed.posted": "Posted (quantity × cost)",
  "booksCutover.changed.sent": "In the sent file",
  "booksCutover.changed.missing": "No line for this item",

  "booksCutover.file.stock": "Opening stock (CSV)",
  "booksCutover.file.receivables": "Receivables: open customer invoices (CSV)",
  "booksCutover.file.payables": "Payables: open supplier invoices (CSV)",
  "booksCutover.file.journal": "Opening Trial Balance (CSV)",
  "booksCutover.file.columns": "Columns: {columns}",
  "booksCutover.file.readFailed": "The file could not be read. Choose it again.",
  "booksCutover.file.read": {
    one: "{count} valid row read.",
    other: "{count} valid rows read.",
  },

  "booksCutover.csv.at": "Line {line}, column {column}:",
  "booksCutover.csv.atLine": "Line {line}:",
  "booksCutover.csv.more": {
    one: "And {count} more problem.",
    other: "And {count} more problems.",
  },
  "booksCutover.csv.empty": "The file has no rows.",
  "booksCutover.csv.duplicateColumn":
    "This column appears more than once in the header row; keep it once.",
  "booksCutover.csv.missingColumn": "This column is missing from the header row.",
  "booksCutover.csv.badId": "Not a valid id.",
  "booksCutover.csv.badQuantity": "The quantity must be above zero.",
  "booksCutover.csv.badUnit": "The unit is required (up to 32 characters).",
  "booksCutover.csv.badAmount":
    "The amount must be a non-negative decimal (up to 4 decimal places).",
  "booksCutover.csv.badPositive": "The amount must be above zero.",
  "booksCutover.csv.badText": "A value is required (up to 140 characters).",
  "booksCutover.csv.badDate": "The date must be written YYYY-MM-DD.",
  "booksCutover.csv.afterCutover": "The invoice is dated after the cutover date.",
  "booksCutover.csv.fromStart":
    "The invoice is dated on or after the books start date. Only older invoices belong here.",
  "booksCutover.csv.dueBeforePosting": "The due date is before the invoice date.",
  "booksCutover.csv.duplicateProduct": "The product appears twice for the same store.",
  "booksCutover.csv.oneSide": "Exactly one side (debit or credit) must be above zero.",
  "booksCutover.csv.tooManyStores": "More than 200 stores.",
  "booksCutover.csv.tooManyLines": "A store has more than 5000 lines.",
  "booksCutover.csv.tooManyRows": "More rows than allowed.",
  "booksCutover.csv.tooManyJournalRows":
    "The Trial Balance needs more than 100 rows in the accounting system (one is added when debits and credits differ). Merge some accounts.",

  "booksCutover.zeroCost.confirm": {
    one: "I confirm {count} line has a zero cost on purpose (a free or written-off item).",
    other: "I confirm {count} lines have a zero cost on purpose (free or written-off items).",
  },

  "booksCutover.totals.label": "Batch balance",
  "booksCutover.totals.stock": "Stock value",
  "booksCutover.totals.receivables": "Receivables",
  "booksCutover.totals.payables": "Payables",
  "booksCutover.totals.journal": "Trial Balance net (debits minus credits)",
  "booksCutover.totals.balanced": "The batch balances.",
  "booksCutover.totals.unbalanced": "The batch does not balance. Difference:",

  "booksCutover.accountant.legend": "Accountant sign-off",
  "booksCutover.accountant.name": "Accountant's name",
  "booksCutover.accountant.signedOn": "Signed on",
  "booksCutover.accountant.file": "Signed file",
  "booksCutover.accountant.fileHint":
    "The file's fingerprint (SHA-256) is computed on this device and sent alone; the file itself is not uploaded.",

  "booksCutover.block.date": "Choose the cutover date: today or earlier.",
  "booksCutover.block.currency": "The company currency is three capital letters (for example EGP).",
  "booksCutover.block.rows": "Fix the rows named in the files.",
  "booksCutover.block.empty": "Add at least one file with rows.",
  "booksCutover.block.zeroCost": "Confirm the zero-cost lines.",
  "booksCutover.block.transfers":
    "Confirm all the goods that were on the way when the books started.",
  "booksCutover.block.unbalanced":
    "The batch does not balance. Review the files with the accountant.",
  "booksCutover.block.accountantName": "Enter the accountant's name.",
  "booksCutover.block.signedOn": "Choose the date the accountant signed.",
  "booksCutover.block.reading":
    "Wait for the chosen files to finish reading, or choose them again.",
  "booksCutover.block.signedFile": "Choose the file the accountant signed.",

  "booksCutover.submit.saved":
    "The opening balances were sent. The accounting system is posting them now, store by store.",
  "booksCutover.submit.changed":
    "The opening balances changed in another session. The current status is loaded; nothing was recorded.",
  "booksCutover.submit.alreadyPosted":
    "This tenant's batch is posted, or part of it is still waiting. Wait for the status below. Only after everything is posted is a correction an adjusting entry in the accounting system. Nothing was recorded.",
  "booksCutover.submit.unbalanced":
    "The server refused the batch because it does not balance. Nothing was recorded.",
  "booksCutover.submit.productUnmapped":
    "A product in the opening stock has no item in the accounting system yet. Map it first. Nothing was recorded.",
  "booksCutover.submit.storeUnmapped":
    "A store in the opening stock has no warehouse in the accounting system yet. Map it first. Nothing was recorded.",
  "booksCutover.submit.connectorNotReady":
    "The accounting system connector does not accept opening balances yet. Update it, then send again. Nothing was recorded.",
  "booksCutover.submit.itemRepeated":
    "Two lines lead to the same item in the same warehouse of the accounting system: two products of one store, or two stores that share a warehouse. Fix the link or merge the lines. Nothing was recorded.",
  "booksCutover.submit.lookNeeded":
    "The last check of the accounting system no longer counts. Check ERPNext again, then send. Nothing was recorded.",
  "booksCutover.submit.documentsUnsettled":
    "The accounting system still holds documents that must be dealt with first. Nothing was recorded.",
  "booksCutover.submit.startMismatch":
    "The cutover date is not the books start date recorded for this tenant. Use the recorded date. Nothing was recorded.",
  "booksCutover.submit.preconditionsUnmet":
    "The opening balances were not accepted because conditions are not met. What is needed is listed below. Complete it, then send again. Nothing was recorded.",
  "booksCutover.submit.postedPartChanged":
    "The sent file does not match stock that is already posted. Either a line changed, or a product or store was linked to something else since. Put the line or the link back. If the posted stock is wrong, cancel its document in ERPNext and check again, but only if nothing has been sold, received or moved in that store there since; otherwise the accountant corrects it. Nothing was recorded.",
  "booksCutover.submit.ownerRequired":
    "Only the tenant owner sends the opening balances. Nothing was recorded.",
  "booksCutover.submit.forbidden": "The request was refused. Nothing was recorded.",
  "booksCutover.submit.inProgress":
    "The previous send is still being processed. Try again in a moment; sending the same batch is safe.",
  "booksCutover.submit.rateLimited":
    "Too many requests in a short time. Try again shortly; sending the same batch is safe.",
  "booksCutover.submit.rejected":
    "The server refused the batch (status {status}). Nothing was recorded.",
  "booksCutover.submit.earlierUnknown":
    "That is about the last try only. An earlier send got no answer, so its files may have been recorded. Check the status below before sending again.",
  "booksCutover.submit.failed":
    "No answer arrived, so whether the batch was recorded is unknown. Sending the same files again is safe.",
  "booksCutover.older.title": "Still open from before the books start",
  "booksCutover.older.body":
    "Retail Tower recorded these purchases and never sent them to ERPNext. They are added to the opening as listed: do not repeat them in the payables file.",
  "booksCutover.older.loading": "Reading the purchases from before the start.",
  "booksCutover.older.loadFailed": "The purchases from before the start could not be loaded.",
  "booksCutover.older.supplier": "Supplier",
  "booksCutover.older.number": "Invoice number",
  "booksCutover.older.date": "Invoice date",
  "booksCutover.older.due": "Due date",
  "booksCutover.older.left": "Left to pay",
  "booksCutover.older.unbilled": "Goods received before the start and not billed yet:",
  "booksCutover.older.repeated":
    "The payables file repeats invoices that are already added. Remove them from the file:",
  "booksCutover.older.confirm": "I confirm the accountant's figures include these amounts.",
  "booksCutover.older.unbilledNow": "Goods received and not billed yet are now:",
  "booksCutover.older.problem.missing": "not in what was sent. Left to pay:",
  "booksCutover.older.problem.different":
    "sent with another supplier, date or amount. Left to pay:",
  "booksCutover.older.problem.notOpen": "no longer open. Reload the page.",
  "booksCutover.unmet.olderPurchasesDiffer":
    "The purchases from before the start changed. Check the list below, confirm it again, and check the balance with the accountant.",
  "booksCutover.unmet.olderReturnWaiting":
    "Goods bought before the start were sent back and the return still waits for approval. Approve or reject it, then send again.",
  "booksCutover.unmet.stockOnHand":
    "A store holds stock, so there is something to open. Send the opening stock.",
  "booksCutover.nothing.confirm":
    "There is nothing to open: no stock, no debts either way and no balances. Nothing is sent to ERPNext, and this cannot be changed later.",
  "booksCutover.totals.unbilled": "Goods received, not billed",
  "booksCutover.block.older": "Confirm the amounts still open from before the start.",
  "booksCutover.block.olderRepeated":
    "Remove from the payables file the invoices that are already added.",
  "booksCutover.block.olderUnread": "The purchases from before the start are not loaded yet.",
  "booksCutover.block.tooManyPayables":
    "More than 1000 supplier invoices, counting the ones added from before the start.",
};
