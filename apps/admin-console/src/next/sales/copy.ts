import { type Locale, useLocale } from "@/i18n";
import { arForm, arMinutes } from "../arabicCount";

/**
 * RT-1729 the Sales workspace's own copy (RT-1723 design record, sections 3 and 7). Local to the
 * workspace so the shared catalogs stay untouched; Latin digits in both languages (owner decision
 * 2026-12-05). No API identifier appears in operator-facing text. Native Arabic review by a person
 * is deferred to the pre-cutover verification gate (RT-1727).
 */

/** "N days" after «آخر», with Arabic number agreement (see arForm). */
function arDays(n: number): string {
  return ["يوم", "يومين", `${n} أيام`, `${n} يومًا`, `${n} يوم`][arForm(n)];
}

export interface SalesCopy {
  title: string;
  views: string;
  tDay: string;
  tProducts: string;
  fromDate: string;
  toDate: string;
  allStores: string;
  asOf: string;
  productsRule: string;
  product: string;
  notInCatalog: string;
  unit: string;
  qtySold: string;
  qtyReturned: string;
  qtyNet: string;
  valueNet: string;
  netSales: string;
  otherAdjustments: string;
  legacyRefunds: string;
  payTitle: string;
  payType: string;
  payReceived: string;
  payGivenBack: string;
  payNet: string;
  payCash: string;
  payCard: string;
  payVoucher: string;
  payOnAccount: string;
  payUnrecorded: string;
  downloadFailed: string;
  loadMoreFailed: string;
  changedWhileLoading: string;
  tStores: string;
  tReceipts: string;
  tVouchers: string;
  tPayers: string;
  tOffers: string;
  notFoundTitle: string;
  classic: string;
  linkShifts: string;
  linkOffers: string;
  linkVouchers: string;
  linkPayers: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  caveat: string;
  partialDay: string;
  period: string;
  salesReceived: string;
  receipts: string;
  average: string;
  posted: string;
  postingFailed: string;
  date: string;
  soFar: string;
  notBegun: string;
  unknownDay: string;
  posting: string;
  postFailed: string;
  postWaiting: string;
  postUnknown: string;
  postPosted: string;
  export: string;
  /** RT-1781 (D1): the link from By day to the full report in Insights. */
  fullReport: string;
  exportNote: string;
  byStoreSub: string;
  oneCurrency: (code: string) => string;
  rank: string;
  store: string;
  sales: string;
  previous: string;
  unranked: string;
  noSalesStore: string;
  openStoreReceipts: string;
  scopeTooLarge: string;
  pickStoreTitle: string;
  pickStoreBody: string;
  searchLabel: string;
  searchGo: string;
  searchClear: string;
  filterVoided: string;
  filterReturns: string;
  filterSync: string;
  filterPosting: string;
  any: string;
  yes: string;
  no: string;
  time: string;
  till: string;
  cashier: string;
  total: string;
  receipt: string;
  state: string;
  shown: (n: number) => string;
  loadMore: string;
  loadingMore: string;
  endOfList: string;
  insight: (n: number) => string;
  openQueue: string;
  voidedTag: string;
  returnNone: string;
  returnPartial: string;
  returnFull: string;
  syncCaptured: string;
  syncSynced: string;
  syncRetry: string;
  syncRepair: string;
  syncUnknown: string;
  erpPosted: string;
  erpPending: string;
  erpFailed: string;
  erpUnknown: string;
  erpBeforeStart: string;
  noSalesTitle: string;
  /** RT-1813: By day's empty state names its window: `days` completed days and today. */
  noSalesBody: (days: number) => string;
  /** RT-1813: By store's empty state names its window: `days` days, today included. */
  noSalesBodyStores: (days: number) => string;
  /** RT-1813: the state cell of a sale with nothing to flag, said to screen readers. */
  stateNormal: string;
  /** RT-1813: the number search reads the chosen day only. */
  searchDayHint: string;
  /** RT-1813: the header may say all stores; this page reads one store at a time. */
  oneStoreNote: (store: string) => string;
  cashierOnly: string;
  cashierUnnamed: string;
  cashierAll: string;
  noReceiptsTitle: string;
  noReceiptsBody: string;
  couldNot: string;
  requestId: string;
  retry: string;
  refusedLine: string;
  rangeProblem: string;
  noAccessTitle: string;
  noAccessBody: string;
  loadingLabel: string;
  askSlotLabel: string;
  askSalesAndShiftsLabel: string;
  recordTitle: string;
  close: string;
  what: string;
  safety: string;
  action: string;
  evidence: string;
  receiptNumber: string;
  totalLabel: string;
  occurred: string;
  tenders: string;
  tenderCash: string;
  tenderCard: string;
  tenderVoucher: string;
  tenderWallet: string;
  tenderInstapay: string;
  tenderUnknown: string;
  tendersNotRecorded: string;
  change: string;
  lines: string;
  noName: string;
  postingFailedWhat: (side: string) => string;
  sideSale: string;
  sideReversal: string;
  safetyBody: string;
  categoryOnly: string;
  sendAgain: string;
  /** RT-1808: a deterministic rejection: what to fix before sending again. */
  fixFirst: Record<"mapping" | "account" | "data" | "period", string>;
  fixMappingLink: string;
  sendAgainAfterFix: string;
  confirmTitle: string;
  confirmBody: string;
  confirmYes: string;
  confirmNo: string;
  sending: string;
  retrySend: string;
  failedAt: string;
  document: string;
  reason: string;
  /** RT-1812: the raw ERP document and reply sit behind this disclosure. */
  techDetail: string;
  /** RT-1812: said to screen readers next to the failure time, with the store's city. */
  storeTimeIn: (place: string) => string;
  shiftCloses: string;
  openFull: string;
  changedState: string;
  stateOnly: string;
}

const ar: SalesCopy = {
  title: "المبيعات والنقدية",
  views: "طرق عرض المبيعات",
  tDay: "يومًا بيوم",
  tProducts: "حسب الصنف",
  fromDate: "من",
  toDate: "إلى",
  allStores: "كل المتاجر",
  asOf: "حتى",
  productsRule:
    "المبيعات الملغاة لا تُحسب، والمرتجع يُخصم في يوم عمله. «يومًا بيوم» يعرض المبيعات المستلمة قبل خصم الإلغاءات والمرتجعات والمبالغ المردودة، لذلك قد يختلف رقمه.",
  product: "الصنف",
  notInCatalog: "غير موجود بالكتالوج",
  unit: "الوحدة",
  qtySold: "المباع",
  qtyReturned: "المرتجع",
  qtyNet: "الصافي",
  valueNet: "صافي القيمة",
  netSales: "صافي المبيعات",
  otherAdjustments: "فرق بين إجمالي العمليات وبنود الأصناف",
  legacyRefunds: "مبالغ مردودة بلا أصناف",
  payTitle: "حسب طريقة الدفع",
  payType: "طريقة الدفع",
  payReceived: "المحصّل",
  payGivenBack: "المردود",
  payNet: "الصافي",
  payCash: "نقدي",
  payCard: "بطاقة",
  payVoucher: "قسيمة",
  payOnAccount: "على الحساب",
  payUnrecorded: "غير مسجّل",
  downloadFailed: "تعذّر تنزيل الملف. حاول مرة أخرى.",
  loadMoreFailed: "تعذّر تحميل المزيد. حاول مرة أخرى.",
  changedWhileLoading: "وصلت مبيعات جديدة أثناء التحميل. حدّث الصفحة للحصول على قائمة كاملة.",
  tStores: "حسب المتجر",
  tReceipts: "الإيصالات",
  tVouchers: "القسائم",
  tPayers: "جهات الدفع",
  tOffers: "العروض",
  notFoundTitle: "غير موجود",
  classic: "في الواجهة الكلاسيكية",
  linkShifts: "الورديات والنقدية",
  linkOffers: "العروض",
  linkVouchers: "القسائم",
  linkPayers: "عملاء الآجل",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه الأرقام قبل ${arMinutes(m)}. حدّث لرؤية الأحدث.`,
  rateLimited: "طلبات كثيرة. يمكنك التحديث بعد قليل.",
  caveat:
    "تشمل الأرقام ما وصل إلى النظام فقط. المبيعات التي ما زالت على أجهزة الكاشير لم تُحتسب بعد.",
  partialDay: "تشمل الأرقام يومًا لم ينتهِ بعد.",
  period: "الفترة",
  salesReceived: "المبيعات المستلمة",
  receipts: "الإيصالات",
  average: "متوسط الإيصال",
  posted: "مُرحَّل للحسابات",
  postingFailed: "فشل الترحيل",
  date: "التاريخ",
  soFar: "حتى الآن",
  notBegun: "لم يبدأ",
  unknownDay: "غير معروف",
  posting: "الترحيل",
  postFailed: "فشل",
  postWaiting: "بالانتظار",
  postUnknown: "غير مؤكد",
  postPosted: "مُرحَّل",
  export: "تصدير CSV",
  fullReport: "التقرير الكامل",
  exportNote: "يُنشأ الملف على جهازك من الأرقام المعروضة.",
  byStoreSub: "مقارنة بالفترة السابقة المساوية لها في الطول",
  oneCurrency: (code) => `عملة واحدة في كل مرة: ${code}`,
  rank: "الترتيب",
  store: "المتجر",
  sales: "المبيعات",
  previous: "الفترة السابقة",
  unranked: "بلا مبيعات في هذه الفترة",
  noSalesStore: "لا مبيعات",
  openStoreReceipts: "إيصالات هذا المتجر",
  scopeTooLarge: "عدد المتاجر أكبر مما يرتّبه الخادم. اختر متاجر أقل من شريط النطاق.",
  pickStoreTitle: "اختر متجرًا لعرض إيصالاته",
  pickStoreBody: "تُعرض الإيصالات متجرًا متجرًا. اختر متجرًا هنا أو من شريط النطاق في الأعلى.",
  searchLabel: "رقم الإيصال",
  searchGo: "بحث",
  searchClear: "مسح",
  filterVoided: "ملغى",
  filterReturns: "المرتجعات",
  filterSync: "المزامنة",
  filterPosting: "الترحيل",
  any: "الكل",
  yes: "نعم",
  no: "لا",
  time: "الوقت",
  till: "الجهاز",
  cashier: "الكاشير",
  total: "الإجمالي",
  receipt: "الإيصال",
  state: "الحالة",
  shown: (n) => `المعروض: ${n}`,
  loadMore: "حمّل المزيد",
  loadingMore: "جارٍ التحميل…",
  endOfList: "نهاية القائمة",
  insight: (n) => `فشل ترحيل ${n} من الإيصالات المعروضة إلى الحسابات.`,
  openQueue: "اعرض المتعثرة فقط",
  voidedTag: "ملغى",
  returnNone: "بلا مرتجع",
  returnPartial: "مرتجع جزئي",
  returnFull: "مرتجع كامل",
  syncCaptured: "على الجهاز",
  syncSynced: "تمت المزامنة",
  syncRetry: "سيُعاد الإرسال",
  syncRepair: "يحتاج إصلاحًا",
  syncUnknown: "غير معروف",
  erpPosted: "مُرحَّل",
  erpPending: "بالانتظار",
  erpFailed: "فشل",
  erpUnknown: "غير مؤكد",
  erpBeforeStart: "قبل بدء الدفاتر",
  noSalesTitle: "لم تصل أي مبيعات في هذه الفترة",
  noSalesBody: (days) =>
    `إن كانت الأجهزة تعمل، فقد تكون المبيعات ما زالت عليها. يغطي هذا العرض آخر ${arDays(days)} واليوم؛ ولأي يوم آخر استخدم الإيصالات.`,
  noSalesBodyStores: (days) =>
    `إن كانت الأجهزة تعمل، فقد تكون المبيعات ما زالت عليها. يغطي هذا العرض آخر ${arDays(days)}، منها اليوم؛ ولأي يوم آخر استخدم الإيصالات.`,
  stateNormal: "لا ملاحظات",
  searchDayHint: "يبحث في اليوم المختار فقط",
  oneStoreNote: (store) => `تُعرض الإيصالات لمتجر واحد في كل مرة. المعروض الآن: ${store}.`,
  cashierOnly: "إيصالات كاشير واحد فقط:",
  cashierUnnamed: "مستخدم",
  cashierAll: "عرض كل الكاشير",
  noReceiptsTitle: "لا إيصالات تطابق هذا البحث",
  noReceiptsBody: "غيّر رقم الإيصال أو الفلاتر، أو جرّب يومًا آخر.",
  couldNot: "تعذّر تحميل هذه الأرقام",
  requestId: "الرقم المرجعي",
  retry: "أعد المحاولة",
  refusedLine: "هذا الجزء غير متاح لدورك.",
  rangeProblem: "الفترة المطلوبة غير مقبولة.",
  noAccessTitle: "ليست ضمن صلاحياتك",
  noAccessBody: "المبيعات متاحة للمالك ومدير المؤسسة ومدير المتجر.",
  loadingLabel: "جارٍ التحميل",
  askSlotLabel: "اسأل عن المبيعات",
  askSalesAndShiftsLabel: "اسأل عن المبيعات والورديات",
  recordTitle: "تفاصيل الإيصال",
  close: "إغلاق",
  what: "ماذا حدث",
  safety: "هل البيانات آمنة",
  action: "ما العمل",
  evidence: "الدليل",
  receiptNumber: "رقم الإيصال",
  totalLabel: "الإجمالي",
  occurred: "وقت البيع",
  tenders: "طرق الدفع",
  tenderCash: "نقدًا",
  tenderCard: "بطاقة (خارجية)",
  tenderVoucher: "قسيمة",
  tenderWallet: "محفظة إلكترونية",
  tenderInstapay: "إنستاباي",
  tenderUnknown: "طريقة أخرى",
  tendersNotRecorded: "لم تُسجَّل طرق الدفع لهذا الإيصال.",
  change: "الباقي للعميل",
  lines: "البنود",
  noName: "بلا اسم",
  postingFailedWhat: (side) => `فشل ترحيل ${side} إلى الحسابات.`,
  sideSale: "البيع",
  sideReversal: "القيد العكسي",
  safetyBody: "الإيصال محفوظ ولم يُفقد. الأمر متعلق بالحسابات فقط.",
  categoryOnly: "يستطيع المالك أو مدير المؤسسة إصلاح الترحيل.",
  sendAgain: "أرسل إلى ERPNext مرة أخرى",
  fixFirst: {
    mapping:
      "لن ينجح الإرسال مرة أخرى قبل إصلاح السبب: ربط المتجر أو الصنف بـ ERPNext ناقص. أكمل الربط أولًا.",
    account:
      "لن ينجح الإرسال مرة أخرى قبل إصلاح السبب: حساب يحتاجه القيد غير موجود أو غير مفعّل في دليل حسابات الشركة في ERPNext. يضيفه المحاسب هناك أولًا.",
    data: "لن ينجح الإرسال مرة أخرى قبل إصلاح السبب: رفض ERPNext بيانات البيع. صحّح في ERPNext ما يذكره رد ERPNext أدناه أولًا.",
    period:
      "لن ينجح الإرسال مرة أخرى قبل إصلاح السبب: الفترة المحاسبية مغلقة في ERPNext. يفتحها المحاسب هناك أولًا.",
  },
  fixMappingLink: "افتح الروابط",
  sendAgainAfterFix: "بعد إصلاح السبب: أرسل مرة أخرى",
  confirmTitle: "إرسال هذا الإيصال مرة أخرى؟",
  confirmBody: "سيحاول النظام ترحيله إلى الحسابات من جديد. لن يتكرر القيد إن كان قد رُحِّل.",
  confirmYes: "أرسل",
  confirmNo: "إلغاء",
  sending: "جارٍ الإرسال…",
  retrySend: "أعد الإرسال",
  failedAt: "وقت الفشل",
  document: "المستند",
  reason: "رد ERPNext",
  techDetail: "تفاصيل تقنية",
  storeTimeIn: (place) => `بتوقيت المتجر: ${place}`,
  shiftCloses: "إغلاقات الورديات لهذا اليوم",
  openFull: "افتح الإيصال كاملًا",
  changedState: "تغيّرت حالة الترحيل. حدّث الصفحة.",
  stateOnly: "فشل الترحيل. التفاصيل غير متاحة من هذا الخادم.",
};

const en: SalesCopy = {
  title: "Sales & cash",
  views: "Sales views",
  tDay: "By day",
  tProducts: "By product",
  fromDate: "From",
  toDate: "To",
  allStores: "All stores",
  asOf: "As of",
  productsRule:
    "Voided sales are not counted. A return comes off on the day it was made. By day shows sales received before voids, returns and refunds are taken off, so its figure can differ.",
  product: "Product",
  notInCatalog: "Not in catalog",
  unit: "Unit",
  qtySold: "Sold",
  qtyReturned: "Returned",
  qtyNet: "Net quantity",
  valueNet: "Net value",
  netSales: "Net sales",
  otherAdjustments: "Difference between sale totals and product lines",
  legacyRefunds: "Refunds with no products",
  payTitle: "By payment type",
  payType: "Payment type",
  payReceived: "Received",
  payGivenBack: "Given back",
  payNet: "Net",
  payCash: "Cash",
  payCard: "Card",
  payVoucher: "Voucher",
  payOnAccount: "On account",
  payUnrecorded: "Not recorded",
  downloadFailed: "The file could not be downloaded. Try again.",
  loadMoreFailed: "Could not load more. Try again.",
  changedWhileLoading: "New sales arrived while loading. Refresh for a complete list.",
  tStores: "By store",
  tReceipts: "Receipts",
  tVouchers: "Vouchers",
  tPayers: "Payers",
  tOffers: "Offers",
  notFoundTitle: "Not found",
  classic: "In the classic console",
  linkShifts: "Shifts & cash",
  linkOffers: "Offers",
  linkVouchers: "Vouchers",
  linkPayers: "Credit customers",
  refresh: "Refresh",
  refreshing: "Refreshing…",
  updated: (time) => `Updated ${time}`,
  staleBanner: (m) => `These figures are ${m} minutes old. Refresh to see newer ones.`,
  rateLimited: "Too many requests. You can refresh in a moment.",
  caveat:
    "Figures cover receipts the server has received. Sales still queued on a till are not included.",
  partialDay: "The figures include a day that is not over yet.",
  period: "Period",
  salesReceived: "Sales received",
  receipts: "Receipts",
  average: "Average receipt",
  posted: "Posted to the books",
  postingFailed: "Posting failed",
  date: "Date",
  soFar: "so far",
  notBegun: "not started",
  unknownDay: "unknown",
  posting: "Posting",
  postFailed: "Failed",
  postWaiting: "Waiting",
  postUnknown: "Not confirmed",
  postPosted: "Posted",
  export: "Export CSV",
  fullReport: "Full report",
  exportNote: "The file is built on your device from the figures shown.",
  byStoreSub: "Compared with the previous period of the same length",
  oneCurrency: (code) => `One currency at a time: ${code}`,
  rank: "Rank",
  store: "Store",
  sales: "Sales",
  previous: "Previous period",
  unranked: "No sales in this period",
  noSalesStore: "No sales",
  openStoreReceipts: "This store's receipts",
  scopeTooLarge:
    "More stores are in scope than the server ranks. Pick fewer stores from the scope bar.",
  pickStoreTitle: "Choose a store to see its receipts",
  pickStoreBody:
    "Receipts are listed one store at a time. Pick a store here or from the scope bar at the top.",
  searchLabel: "Receipt number",
  searchGo: "Search",
  searchClear: "Clear",
  filterVoided: "Voided",
  filterReturns: "Returns",
  filterSync: "Sync",
  filterPosting: "Posting",
  any: "Any",
  yes: "Yes",
  no: "No",
  time: "Time",
  till: "Till",
  cashier: "Cashier",
  total: "Total",
  receipt: "Receipt",
  state: "Status",
  shown: (n) => `${n} shown`,
  loadMore: "Load more",
  loadingMore: "Loading…",
  endOfList: "End of the list",
  insight: (n) => `${n} of the receipts shown did not post to the books.`,
  openQueue: "Show failed only",
  voidedTag: "Voided",
  returnNone: "No return",
  returnPartial: "Part returned",
  returnFull: "Fully returned",
  syncCaptured: "Captured",
  syncSynced: "Synced",
  syncRetry: "Will resend",
  syncRepair: "Needs repair",
  syncUnknown: "Unknown",
  erpPosted: "Posted",
  erpPending: "Waiting",
  erpFailed: "Failed",
  erpUnknown: "Not confirmed",
  erpBeforeStart: "Before the books start",
  noSalesTitle: "No sales were received in this period",
  noSalesBody: (days) =>
    `If tills were trading, their sales may still be queued on them. This view covers the last ${days} days and today; for any other day, use Receipts.`,
  noSalesBodyStores: (days) =>
    `If tills were trading, their sales may still be queued on them. This view covers the last ${days} days, including today; for any other day, use Receipts.`,
  stateNormal: "Nothing to flag",
  searchDayHint: "Searches the chosen day only",
  oneStoreNote: (store) => `Receipts are listed one store at a time. Showing ${store}.`,
  cashierOnly: "Only one cashier's receipts:",
  cashierUnnamed: "User",
  cashierAll: "Show every cashier",
  noReceiptsTitle: "No receipts match this search",
  noReceiptsBody: "Change the receipt number or the filters, or try another day.",
  couldNot: "Could not load these figures",
  requestId: "Request",
  retry: "Try again",
  refusedLine: "This part is not available to your role.",
  rangeProblem: "The requested period is not accepted.",
  noAccessTitle: "Not part of your access",
  noAccessBody: "Sales are for owners, tenant admins and store managers.",
  loadingLabel: "Loading",
  askSlotLabel: "Ask about sales",
  askSalesAndShiftsLabel: "Ask about sales and shifts",
  recordTitle: "Receipt details",
  close: "Close",
  what: "What happened",
  safety: "Is it safe",
  action: "What to do",
  evidence: "Evidence",
  receiptNumber: "Receipt number",
  totalLabel: "Total",
  occurred: "Sold at",
  tenders: "Payment",
  tenderCash: "Cash",
  tenderCard: "Card (external)",
  tenderVoucher: "Voucher",
  tenderWallet: "Mobile wallet",
  tenderInstapay: "InstaPay",
  tenderUnknown: "Other method",
  tendersNotRecorded: "Payment was not recorded for this receipt.",
  change: "Change given",
  lines: "Items",
  noName: "No name",
  postingFailedWhat: (side) => `Posting the ${side} to the books failed.`,
  sideSale: "sale",
  sideReversal: "reversal",
  safetyBody: "The receipt is saved and nothing is lost. Only the books are affected.",
  categoryOnly: "The owner or a tenant admin can fix the posting.",
  sendAgain: "Send to ERPNext again",
  fixFirst: {
    mapping:
      "Sending again will not work until the cause is fixed: a store or item link to ERPNext is missing. Complete the link first.",
    account:
      "Sending again will not work until the cause is fixed: an account the entry needs is missing or disabled in the company's chart of accounts in ERPNext. Your accountant adds it there first.",
    data: "Sending again will not work until the cause is fixed: ERPNext refused the sale's data. Correct in ERPNext what ERPNext said below first.",
    period:
      "Sending again will not work until the cause is fixed: the accounting period is closed in ERPNext. Your accountant reopens it there first.",
  },
  fixMappingLink: "Open Links",
  sendAgainAfterFix: "After fixing the cause: send again",
  confirmTitle: "Send this receipt again?",
  confirmBody:
    "The system will try to post it to the books again. It will not be posted twice if it already went through.",
  confirmYes: "Send",
  confirmNo: "Cancel",
  sending: "Sending…",
  retrySend: "Send again",
  failedAt: "Failed at",
  document: "Document",
  reason: "ERPNext said",
  techDetail: "Technical detail",
  storeTimeIn: (place) => `Store time: ${place}`,
  shiftCloses: "Shift closes for this day",
  openFull: "Open the full receipt",
  changedState: "The posting state changed. Refresh the page.",
  stateOnly: "Posting failed. This server does not give more detail.",
};

const COPY: Record<Locale, SalesCopy> = { ar, en };

export function salesCopyFor(locale: Locale): SalesCopy {
  return COPY[locale];
}

export function useSalesCopy(): SalesCopy {
  return salesCopyFor(useLocale());
}
