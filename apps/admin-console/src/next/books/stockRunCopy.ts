import { type Locale, useLocale } from "@/i18n";
import type { StockResultClass } from "@/lib/stock-run-queries";

/**
 * RTV-41: the words of one stock reconciliation run's results. Local to the Books workspace, as its other words are.
 * Latin digits in both languages. A difference is never called false: a waiting document still has to be processed.
 * Native Arabic review is RT-1727 G1.
 */
export interface StockRunCopy {
  view: string;
  title: string;
  back: string;
  started: string;
  caption: string;
  colProduct: string;
  colResult: string;
  colRetail: string;
  colErpnext: string;
  colDifference: string;
  colMeaning: string;
  differenceHint: string;
  filter: string;
  allResults: string;
  onlyDiffering: string;
  showAll: string;
  empty: string;
  emptyFilter: string;
  running: string;
  failed: string;
  noProduct: string;
  batch: string;
  asOfRun: string;
  expected: string;
  /** The pill of a row whose only difference a count already took in. */
  waitingAfterCount: string;
  classes: Readonly<Record<StockResultClass, string>>;
  notSettled: string;
  openCounts: string;
  bookDiffers: string;
  /** The same, for a batch or serial line: no count can correct it yet. */
  bookDiffersUncountable: string;
  coveredSame: string;
  coveredPart: string;
  repairLead: string;
  repair: string;
  untracked: string;
  reasons: Readonly<Record<string, string>>;
  otherReason: (code: string) => string;
}

const EN: StockRunCopy = {
  view: "View results",
  title: "Stock reconciliation results",
  back: "Back to sync",
  started: "Started",
  caption: "Reconciliation results by product",
  colProduct: "Product",
  colResult: "Result",
  colRetail: "Retail Tower",
  colErpnext: "ERPNext",
  colDifference: "Difference",
  colMeaning: "What it means",
  differenceHint: "Difference is ERPNext minus Retail Tower, as the run read them.",
  filter: "Result",
  allResults: "All results",
  onlyDiffering:
    "Showing results marked Quantity differs. Products waiting for a posting, and other problems, are under All results.",
  showAll: "Show all results",
  empty: "This run has no results.",
  emptyFilter: "No products with this result.",
  running: "The run is still in progress. Refresh to see the results when it finishes.",
  failed: "The run failed, so it has no complete results. Start a new run.",
  noProduct: "Not linked to a product",
  batch: "Batch",
  asOfRun: "This is what the run found then. Later counts and postings are not in it.",
  expected: "At the time of this run ERPNext should have held:",
  waitingAfterCount: "Waiting after a count",
  classes: {
    match: "Match",
    quantity_divergence: "Quantity differs",
    unmapped_store: "Store not linked",
    unmapped_item: "Item not linked",
    dp2_only: "Only in Retail Tower",
    erpnext_only: "Only in ERPNext",
    negative_balance_flagged: "Negative stock",
    expected_pending_erp: "Waiting for ERPNext",
    expected_pending_retail: "Waiting for Retail Tower",
    erp_snapshot_stale: "ERPNext reading is old",
    uom_mismatch: "Units differ",
    tracking_mismatch: "Batch or serial differs",
  },
  notSettled:
    "The two systems have differed since stock was switched to Retail Tower. Count this product.",
  openCounts: "Open counts",
  bookDiffers:
    "ERPNext's stock is not what Retail Tower's records explain. Look in ERPNext for a document that changed it. Then, if the product has no batch or serial number, count it to correct the stock.",
  bookDiffersUncountable:
    "ERPNext's stock is not what Retail Tower's records explain. Look in ERPNext for a document that changed it.",
  coveredSame:
    "Both hold the same. A movement from before the count is still waiting for ERPNext; do not count again. Its document still needs to be processed.",
  coveredPart:
    "The difference is movements still waiting for ERPNext. A count already took in an earlier one. The waiting documents still need to be processed.",
  repairLead: "If it is a sale that failed, look in",
  repair: "Sales to repair",
  untracked:
    "Differs since stock was switched to Retail Tower. A batch or serial product cannot be counted yet.",
  reasons: {
    tracking_evidence_missing: "ERPNext sent no batch or serial details for this item.",
    erp_flags_disagree: "Batch or serial tracking is set differently in ERPNext.",
    batch_without_identity: "ERPNext has a batch that Retail Tower does not know.",
    batches_differ_from_item: "ERPNext's batch quantities do not add up to the item's stock.",
    untracked_effects: "Some movements were recorded without a batch or serial.",
  },
  otherReason: (code) => `Other reason: ${code}`,
};

const AR: StockRunCopy = {
  view: "عرض النتائج",
  title: "نتائج مطابقة المخزون",
  back: "العودة إلى المزامنة",
  started: "بدأت",
  caption: "نتائج المطابقة حسب المنتج",
  colProduct: "المنتج",
  colResult: "النتيجة",
  colRetail: "Retail Tower",
  colErpnext: "ERPNext",
  colDifference: "الفرق",
  colMeaning: "المعنى",
  differenceHint: "الفرق هو رصيد ERPNext ناقص رصيد Retail Tower كما قرأتهما المطابقة.",
  filter: "النتيجة",
  allResults: "كل النتائج",
  onlyDiffering:
    "تظهر النتائج المصنّفة «الكمية مختلفة». المنتجات التي تنتظر الترحيل والمشكلات الأخرى ضمن «كل النتائج».",
  showAll: "عرض كل النتائج",
  empty: "لا توجد نتائج في هذه المطابقة.",
  emptyFilter: "لا توجد منتجات بهذه النتيجة.",
  running: "المطابقة ما زالت جارية. حدّث الصفحة لرؤية النتائج بعد انتهائها.",
  failed: "فشلت المطابقة، لذلك لا توجد نتائج كاملة. ابدأ مطابقة جديدة.",
  noProduct: "غير مرتبط بمنتج",
  batch: "التشغيلة",
  asOfRun: "هذا ما وجدته المطابقة وقتها. لا يشمل أي جرد أو ترحيل لاحق.",
  expected: "المفترض وقت المطابقة أن يكون رصيد ERPNext:",
  waitingAfterCount: "في الانتظار بعد الجرد",
  classes: {
    match: "متطابق",
    quantity_divergence: "الكمية مختلفة",
    unmapped_store: "المتجر غير مرتبط",
    unmapped_item: "الصنف غير مرتبط",
    dp2_only: "في Retail Tower فقط",
    erpnext_only: "في ERPNext فقط",
    negative_balance_flagged: "رصيد سالب",
    expected_pending_erp: "في انتظار ERPNext",
    expected_pending_retail: "في انتظار Retail Tower",
    erp_snapshot_stale: "قراءة ERPNext قديمة",
    uom_mismatch: "وحدة القياس مختلفة",
    tracking_mismatch: "اختلاف في التشغيلة أو الرقم التسلسلي",
  },
  notSettled: "الرصيدان مختلفان منذ نقل إدارة المخزون إلى Retail Tower. اجرد هذا المنتج.",
  openCounts: "افتح الجرد",
  bookDiffers:
    "رصيد ERPNext لا تفسّره سجلات Retail Tower. ابحث في ERPNext عن المستند الذي غيّره، ثم اجرد المنتج لتصحيح الرصيد إذا لم تكن له تشغيلة أو رقم تسلسلي.",
  bookDiffersUncountable:
    "رصيد ERPNext لا تفسّره سجلات Retail Tower. ابحث في ERPNext عن المستند الذي غيّره.",
  coveredSame:
    "الرصيدان متساويان. توجد حركة من قبل الجرد لم يسجّلها ERPNext بعد؛ لا تُعد الجرد. ما زال يجب معالجة مستندها.",
  coveredPart:
    "الفرق حركات لم يسجّلها ERPNext بعد. الجرد أخذ في حسابه حركة أقدم. ما زال يجب معالجة المستندات المنتظرة.",
  repairLead: "إذا كانت بيعًا فشل ترحيله، فابحث عنه في",
  repair: "إصلاح المبيعات",
  untracked:
    "الرصيدان مختلفان منذ نقل إدارة المخزون إلى Retail Tower. لا يمكن بعد جرد منتج له تشغيلة أو رقم تسلسلي.",
  reasons: {
    tracking_evidence_missing: "لم يرسل ERPNext بيانات التشغيلة أو الرقم التسلسلي لهذا الصنف.",
    erp_flags_disagree: "إعداد تتبّع التشغيلة أو الرقم التسلسلي مختلف في ERPNext.",
    batch_without_identity: "في ERPNext تشغيلة غير معروفة في Retail Tower.",
    batches_differ_from_item: "مجموع كميات التشغيلات في ERPNext لا يساوي رصيد الصنف.",
    untracked_effects: "بعض الحركات سُجّلت بدون تشغيلة أو رقم تسلسلي.",
  },
  otherReason: (code) => `سبب آخر: ${code}`,
};

const COPY: Readonly<Record<Locale, StockRunCopy>> = { en: EN, ar: AR };

export function useStockRunCopy(): StockRunCopy {
  return COPY[useLocale()];
}
