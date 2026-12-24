import type { aiManagerStock as ar } from "../ar/aiManagerStock";
import type { MessagesOf } from "../types";

/** English copy for the stock Ask panel (RTV-64, VNext Stock). */
export const aiManagerStock: MessagesOf<typeof ar> = {
  "aiManagerStock.title": "Ask about stock",
  "aiManagerStock.sub":
    "Read only. Answers come from the stock records as the server reads them, no guessing.",
  "aiManagerStock.note.list":
    "The question covers the store open on this page or selected at the top, or every store of the business if none is selected.",
  "aiManagerStock.note.product": "The question is about this product in this store.",
  "aiManagerStock.chips.legend": "Suggested questions",
  "aiManagerStock.question.label": "Or type your question",
  "aiManagerStock.question.hint":
    "Typing only picks a supported question, in Arabic, English or Arabizi. It never changes the store or the product.",
  "aiManagerStock.ask": "Ask",
  "aiManagerStock.loading": "Preparing the answer…",
  "aiManagerStock.announce.answer": "The answer is ready.",
  "aiManagerStock.announce.noAnswer": "There is no answer. Read the message below the form.",
  "aiManagerStock.retry": "Retry",
  "aiManagerStock.crashed": "The assistant is paused for now. Stock screens work as usual.",
  "aiManagerStock.chip.ST01": "Why is it running out?",
  "aiManagerStock.chip.ST02": "What should I reorder?",
  "aiManagerStock.chip.ST03": "What is below its reorder level?",
  "aiManagerStock.chip.ST04": "Which stock figures are not reliable?",
  "aiManagerStock.chip.ST05": "How fresh is this data?",
  "aiManagerStock.error.noChoice": "Pick a question or type one.",
  "aiManagerStock.error.questionTooLong": "The question is longer than 500 characters.",
  "aiManagerStock.error.selectStore": "Select one store at the top of the page first.",
  "aiManagerStock.error.invalid": "The server didn't accept the question. Check your choices.",
  "aiManagerStock.error.session": "Your session ended. Sign in again.",
  "aiManagerStock.error.rateLimited": "Too many questions in a short time.",
  "aiManagerStock.error.rateLimitedHint": "Wait a moment, then retry.",
  "aiManagerStock.error.generic": "The answer couldn't be loaded.",
  "aiManagerStock.denied": "This question isn't available to you here.",
  "aiManagerStock.deniedHint": "Check the selected store, and that the store carries this product.",
  "aiManagerStock.unavailable.system": "The assistant is switched off for the platform right now.",
  "aiManagerStock.unavailable.optOutOwner":
    "Your organization switched this feature off. You can turn it on in the AI settings.",
  "aiManagerStock.unavailable.quotaOwner": "The question limit for this period is used up.",
  "aiManagerStock.unavailable.generic": "This feature isn't available right now.",
  "aiManagerStock.unavailable.genericOwner":
    "This feature isn't available to your organization right now.",
  "aiManagerStock.table.region": "Answer table",
  "aiManagerStock.table.caption": "The values of the answer, each with a source",
  "aiManagerStock.cite.open": "Open source {n}",
  "aiManagerStock.figure.seeSource": "See the source",
  "aiManagerStock.figure.unknown": "Unknown",
  "aiManagerStock.figure.notSet": "Not set",
  "aiManagerStock.figure.none": "None",
  "aiManagerStock.col.product": "Product",
  "aiManagerStock.col.unit": "Unit",
  "aiManagerStock.col.reason": "Why it is not reliable",
  "aiManagerStock.col.from": "From",
  "aiManagerStock.col.to": "To",
  "aiManagerStock.col.quantity": "Quantity",
  "aiManagerStock.col.soldLast7": "Sold in the last 7 days",
  "aiManagerStock.col.soldPrevious21": "Sold in the 21 days before",
  "aiManagerStock.col.deliverySource": "Came from",
  "aiManagerStock.col.movement": "Movement",
  "aiManagerStock.col.entries": "Entries",
  "aiManagerStock.col.suggested": "Suggested quantity",
  "aiManagerStock.col.targetDays": "Days of cover aimed for",
  "aiManagerStock.col.coveredDays": "Days of sales counted",
  "aiManagerStock.col.evaluated": "Products with a reorder level",
  "aiManagerStock.col.belowLevel": "Below the reorder level",
  "aiManagerStock.col.critical": "Below the critical level",
  "aiManagerStock.col.neverRecorded": "No recorded stock",
  "aiManagerStock.col.belowZero": "Recorded below zero",
  "aiManagerStock.col.reorderLevel": "Reorder level",
  "aiManagerStock.col.criticalLevel": "Critical level",
  "aiManagerStock.col.band": "Level",
  "aiManagerStock.col.trust": "Is the figure reliable?",
  "aiManagerStock.state.unknown": "Unknown state",
  "aiManagerStock.state.trusted": "Reliable",
  "aiManagerStock.state.supplier": "A supplier",
  "aiManagerStock.state.transfer": "A transfer from another store",
  "aiManagerStock.state.critical": "Critical",
  "aiManagerStock.state.low": "Low",
  "aiManagerStock.cause.sellingFaster": "Selling faster in the last 7 days than before",
  "aiManagerStock.cause.transferredOut": "Sent to other stores",
  "aiManagerStock.cause.returnedToSupplier": "Returned to the supplier",
  "aiManagerStock.cause.correctedDown": "Lowered by counts",
  "aiManagerStock.cause.soldMore": "Sold more than was received",
  "aiManagerStock.cause.noDelivery": "Nothing was received in this period",
  "aiManagerStock.st.daysLeft": "At the recent pace, the stock lasts:",
  "aiManagerStock.st.noRecentSales":
    "No recent sales are counted, so days of cover cannot be given.",
  "aiManagerStock.st.stockUnknown": "There is no recorded stock of this product in this store.",
  "aiManagerStock.st.noCause": "The records show none of the causes that are checked.",
  "aiManagerStock.st.toReorder": "These products are due for a reorder:",
  "aiManagerStock.st.nothingToReorder": "Nothing needs a reorder.",
  "aiManagerStock.st.nothingToReorderRead":
    "Nothing needs a reorder among the products that can be judged.",
  "aiManagerStock.st.cannotSay":
    "No suggestion for these, because their stock figure is not reliable yet:",
  "aiManagerStock.st.paceUnknown":
    "No suggestion for these, because their sales pace or stock is not known. Check them yourself:",
  "aiManagerStock.st.belowLevel": "These products are below their reorder level:",
  "aiManagerStock.st.noneBelow": "No product is recorded below its reorder level.",
  "aiManagerStock.st.someNotListed":
    "Some products have no recorded stock or are recorded below zero. The table counts them; they are not listed by name.",
  "aiManagerStock.st.noLevels": "No product has a reorder level yet.",
  "aiManagerStock.st.cannotTrust": "Do not rely on the stock figure of these products yet:",
  "aiManagerStock.st.allTrusted": "Every stock figure that was read can be relied on.",
  "aiManagerStock.st.allTrustedRead":
    "None of the figures read is unreliable, but the whole list was not read.",
  "aiManagerStock.st.freshness":
    "The assistant reads the records when you ask. It keeps no older copy.",
  "aiManagerStock.notices.label": "Notes",
  "aiManagerStock.notice.receivedOnly": "The figures hold only what has reached the server.",
  "aiManagerStock.notice.notTrusted": "At least one figure is not reliable yet.",
  "aiManagerStock.notice.storeDays": "The sales pace is over whole days in the store's own time.",
  "aiManagerStock.notice.shortHistory":
    "At least one product has fewer than 28 days of sales counted.",
  "aiManagerStock.notice.otherUnits": "Sales in another unit are not in the pace.",
  "aiManagerStock.notice.understate":
    "Demand may be higher than the pace: the shelf was empty, or customers asked and did not find it.",
  "aiManagerStock.notice.truncated": "The list is longer than what is shown here.",
  "aiManagerStock.notice.controlsOnly":
    "The period in the question is not used. The figures are as they stand now.",
  "aiManagerStock.declines.label": "What these figures do not answer",
  "aiManagerStock.decline.partial": "This cannot be called complete.",
  "aiManagerStock.decline.causal":
    "Why it runs out is answered for one product only. Open the product and ask there.",
  "aiManagerStock.gaps.label": "What the assistant does not know",
  "aiManagerStock.gap.terminals": "A till that is offline may hold sales it has not sent.",
  "aiManagerStock.gap.supplierOrders":
    "Orders placed with suppliers and their lead times are not counted.",
  "aiManagerStock.gap.soldOrInStock":
    "The list covers only products that were sold or are in stock.",
  "aiManagerStock.gap.withLevel": "The list covers only products with a reorder level.",
  "aiManagerStock.gap.trustListed":
    "It is not stated whether the figures of products not listed here are reliable.",
  "aiManagerStock.sources.title": "Sources",
  "aiManagerStock.source.asOf": "As of {asOf}",
  "aiManagerStock.source.noAsOf": "Read {readAt}",
  "aiManagerStock.source.partial": "The whole list was not read",
  "aiManagerStock.op.explanation": "One product's stock explanation",
  "aiManagerStock.op.reorder": "The reorder list",
  "aiManagerStock.op.lowStock": "The low stock list",
  "aiManagerStock.refusal.misconduct":
    "The assistant doesn't say who is responsible for missing stock.",
  "aiManagerStock.refusal.write":
    "The assistant only reads. It doesn't order, transfer, count or change a figure.",
  "aiManagerStock.refusal.medication":
    "The assistant doesn't suggest a substitute for a medicine. Ask the pharmacist.",
  "aiManagerStock.refusal.value":
    "The assistant doesn't answer about prices, cost or the value of stock here.",
  "aiManagerStock.refusal.forecast": "The assistant doesn't forecast.",
  "aiManagerStock.refusal.productNeeded":
    "This question is about one product. Open the product under On hand in a store, then ask.",
  "aiManagerStock.refusal.unsupported": "This question isn't supported. Try a suggested one.",
};
