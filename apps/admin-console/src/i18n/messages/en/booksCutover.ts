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
  "booksCutover.stores.held": "Sales waiting on its opening stock",

  "booksCutover.form.label": "Send the opening balances",
  "booksCutover.form.warnTitle": "Sent once",
  "booksCutover.form.warnBody":
    "Once sent, the balances post to the accounting system on the cutover date, and a second batch is possible only if the system refuses this one. Review the files with the accountant before sending.",
  "booksCutover.form.cutoverDate": "Cutover date",
  "booksCutover.form.cutoverDateHint":
    "The first day of the books in the accounting system; today or earlier.",
  "booksCutover.form.currency": "Company currency",
  "booksCutover.form.submit": "Send the opening balances",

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
  "booksCutover.csv.duplicateProduct": "The product appears twice for the same store.",
  "booksCutover.csv.oneSide": "Exactly one side (debit or credit) must be above zero.",
  "booksCutover.csv.tooManyStores": "More than 200 stores.",
  "booksCutover.csv.tooManyLines": "A store has more than 5000 lines.",
  "booksCutover.csv.tooManyRows": "More rows than allowed.",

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
    "This tenant already has a batch sent or posted. A correction is an adjusting entry in the accounting system. Nothing was recorded.",
  "booksCutover.submit.unbalanced":
    "The server refused the batch because it does not balance. Nothing was recorded.",
  "booksCutover.submit.productUnmapped":
    "A product in the opening stock has no item in the accounting system yet. Map it first. Nothing was recorded.",
  "booksCutover.submit.storeUnmapped":
    "A store in the opening stock has no warehouse in the accounting system yet. Map it first. Nothing was recorded.",
  "booksCutover.submit.connectorNotReady":
    "The accounting system connector does not accept opening balances yet. Update it, then send again. Nothing was recorded.",
  "booksCutover.submit.ownerRequired":
    "Only the tenant owner sends the opening balances. Nothing was recorded.",
  "booksCutover.submit.forbidden": "The request was refused. Nothing was recorded.",
  "booksCutover.submit.inProgress":
    "The previous send is still being processed. Try again in a moment; sending the same batch is safe.",
  "booksCutover.submit.rateLimited":
    "Too many requests in a short time. Try again shortly; sending the same batch is safe.",
  "booksCutover.submit.rejected":
    "The server refused the batch (status {status}). Nothing was recorded.",
  "booksCutover.submit.failed":
    "No answer arrived, so whether the batch was recorded is unknown. Sending the same files again is safe.",
};
