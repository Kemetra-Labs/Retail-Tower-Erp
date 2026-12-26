import { type Locale, useLocale } from "@/i18n";
import { arForm, arMinutes } from "../arabicCount";
import { fmtInt } from "../today/format";

/**
 * RT-1785 (Books B1) the Books workspace's own copy (RT-1746 plan, sections 3.3 and 3.4). Local to
 * the workspace; the classic catalogs (`erp.*`, `saleSync.*`, `saleQuarantine.*`) are reused through
 * `useT` wherever the meaning is the same. Latin digits in both languages. Honesty rules: a sync state
 * is never called "posted", an unknown state is never "not posted", and there is no combined "ERP OK"
 * (RT-560 A-4, RT-642). Native Arabic review is RT-1727 G1.
 */
export interface BooksCopy {
  title: string;
  askSlotLabel: string;
  views: string;
  tSync: string;
  tRepair: string;
  tRefused: string;
  tLinks: string;
  tSetup: string;
  tReconcile: string;
  classic: string;
  linkRecon: string;
  linkCutover: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  loadingLabel: string;
  noAccessTitle: string;
  noAccessBody: string;
  notAvailable: string;
  storeNotAvailable: string;
  stateNotAvailable: string;
  factsTitle: string;
  store: string;
  allStores: string;
  stateFilter: string;
  stateOpen: string;
  filters: string;
  clearFilters: string;
  filteredEmpty: string;
  shown: (n: number) => string;
  loadMore: string;
  loadingMore: string;
  endOfList: string;
  retry: string;
  close: string;
  unknownStore: string;
  notRecorded: string;
  // Sync
  pipelineTitle: string;
  connectionTitle: string;
  connectionNone: string;
  summaryTitle: string;
  summaryNote: string;
  backlogTitle: string;
  backlogNote: string;
  /** RTV-118: sales held from ERPNext because their batch was expired on the sale date. */
  heldTitle: string;
  heldNote: string;
  heldColSale: string;
  heldColLines: string;
  heldColNext: string;
  heldSoldOn: string;
  heldRetailExpiry: string;
  heldErpnextExpiry: string;
  heldNoDate: string;
  heldNotRead: string;
  heldStep: Readonly<
    Record<
      | "await_erpnext_date"
      | "correct_in_erpnext"
      | "correct_in_retail_tower"
      | "await_batch_link"
      | "release",
      string
    >
  >;
  heldRelease: string;
  heldReleaseRef: (ref: string) => string;
  heldOwnerOnly: string;
  heldTrackingOff: string;
  heldConfirmTitle: string;
  heldConfirmBody: (ref: string) => string;
  heldReleased: string;
  heldRefused: string;
  /** RT-1810: the Sync summary tiles, each saying what it counts and over which window. */
  tilePosting: (n: number) => string;
  tileRecon: (n: number) => string;
  tileCount: (n: number) => string;
  tileConnector: (n: number) => string;
  tileNoConnector: string;
  tileLatestRun: string;
  tileNoRun: string;
  runNoSummary: string;
  runsTitle: string;
  runsNote: string;
  openDifferences: string;
  // Repair
  repairTitle: string;
  repairNote: string;
  repairEmpty: string;
  repairEmptyStore: string;
  repairOpen: (ref: string) => string;
  statusTitle: string;
  timelineTitle: string;
  openSale: string;
  /** The kept classic refused-sale page: source system, terminal, device and captured-sale links. */
  openRefusedClassic: string;
  otherQueueRefused: string;
  otherQueueRepair: string;
  // Refused
  refusedTitle: string;
  refusedNote: string;
  refusedEmpty: string;
  refusedEmptyOther: string;
  refusedOpen: (ref: string) => string;
  itemTitle: string;
  tillTitle: string;
  saleTitle: string;
  historyTitle: string;
  actionsTitle: string;
  confirmAgain: string;
  unconfirmed: string;
  repairBody: (ref: string) => string;
  recordBody: string;
  writeOffBody: string;
  noteCount: (used: number, max: number) => string;
  openPage: string;
  backToQueue: string;
  // Links and Reconcile (B2)
  tenantWide: string;
  itemsEmpty: string;
  transitNone: string;
  allClasses: string;
  needsVersion: string;
  resultsOf: (run: string) => string;
  backToRuns: string;
  // Links writes (W2)
  linkUnconfirmed: string;
  wholeTenant: string;
  retireUndo: string;
  confirmUndo: string;
  linkStore: string;
  linkStoreBody: string;
  pickProduct: string;
  chooseProduct: (name: string) => string;
  productsFound: string;
  chosenProduct: string;
  productRequired: string;
  oneStore: string;
  // Reconcile writes (W3)
  reconUnconfirmed: string;
  repairUnconfirmed: string;
  runReadsOnly: string;
}

const ar: BooksCopy = {
  title: "الحسابات",
  askSlotLabel: "اسأل عن المزامنة والترحيل",
  views: "عروض الحسابات",
  tSync: "المزامنة",
  tRepair: "إصلاح المبيعات",
  tRefused: "مبيعات لم تُرسَل",
  tLinks: "الروابط",
  tSetup: "تجهيز الأصناف",
  tReconcile: "المطابقة",
  classic: "في الواجهة الكلاسيكية",
  linkRecon: "مطابقة الأصناف",
  linkCutover: "الأرصدة الافتتاحية",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه البيانات قبل ${arMinutes(m)}. حدّث لرؤية الأحدث.`,
  rateLimited: "طلبات كثيرة. يمكنك التحديث بعد قليل.",
  loadingLabel: "جارٍ التحميل",
  noAccessTitle: "ليست ضمن صلاحياتك",
  noAccessBody: "الحسابات متاحة للمالك ومدير المؤسسة.",
  notAvailable: "غير متاح.",
  storeNotAvailable: "هذا المتجر غير متاح لك.",
  stateNotAvailable: "هذه الحالة غير متاحة.",
  factsTitle: "التفاصيل",
  store: "المتجر",
  allStores: "كل المتاجر",
  stateFilter: "الحالة",
  stateOpen: "مفتوحة",
  filters: "الفلاتر",
  clearFilters: "مسح الفلاتر",
  filteredEmpty: "لا نتائج بهذه الفلاتر.",
  shown: (n) =>
    ["معروض صف واحد", "معروض صفّان", `معروض ${n} صفوف`, `معروض ${n} صفًا`, `معروض ${n} صف`][
      arForm(n)
    ],
  loadMore: "تحميل المزيد",
  loadingMore: "جارٍ تحميل المزيد",
  endOfList: "نهاية القائمة",
  retry: "إعادة المحاولة",
  close: "إغلاق",
  unknownStore: "متجر غير معروف",
  notRecorded: "غير مسجّل",
  pipelineTitle: "مسار البيع",
  connectionTitle: "الاتصال بـ ERPNext",
  connectionNone: "لا يوجد موصل مسجّل لهذه المؤسسة.",
  summaryTitle: "ملخص المزامنة",
  summaryNote: "لكل مجال حالته وعدده. لا توجد حالة مجمّعة «كل شيء سليم».",
  backlogTitle: "رفضها ERPNext",
  backlogNote:
    "كل ترحيل مفتوح رفضه ERPNext نهائيًا، من أي تاريخ (عدد «اليوم» يغطي آخر 30 يومًا فقط).",
  heldTitle: "موقوفة: التشغيلة منتهية يوم البيع",
  heldNote:
    "مبيعات محفوظة لم تصل إلى ERPNext. إذا كان تاريخ انتهاء التشغيلة مكتوبًا خطأ، صحّحه في ERPNext أولًا ثم في Retail Tower، ثم يُفرج المالك عن البيع. وإذا كانت التشغيلة منتهية فعلًا، سجّل البيع في ERPNext يدويًا.",
  heldColSale: "البيع",
  heldColLines: "التشغيلة المنتهية",
  heldColNext: "الخطوة التالية",
  heldSoldOn: "بيعت يوم",
  heldRetailExpiry: "الانتهاء في Retail Tower:",
  heldErpnextExpiry: "الانتهاء في ERPNext:",
  heldNoDate: "لا يوجد",
  heldNotRead: "لم يُقرأ بعد",
  heldStep: {
    await_erpnext_date: "انتظر مراجعة المخزون القادمة لقراءة تاريخ التشغيلة من ERPNext.",
    correct_in_erpnext:
      "صحّح تاريخ انتهاء التشغيلة في ERPNext. يصل إلى هنا مع مراجعة المخزون القادمة.",
    correct_in_retail_tower: "صحّح تاريخ انتهاء التشغيلة في Retail Tower.",
    await_batch_link: "تشغيلة سطر آخر في البيع لم تُربط بعد بتشغيلة في ERPNext.",
    release: "التاريخان يغطيان يوم البيع الآن.",
  },
  heldRelease: "إرسال إلى ERPNext",
  heldReleaseRef: (ref) => `إرسال البيع \u2068${ref}\u2069 إلى ERPNext`,
  heldOwnerOnly: "المالك وحده يمكنه الإفراج عن هذا البيع.",
  heldTrackingOff: "البيع بالتتبع متوقف، لذلك لا يمكن إرسال هذا البيع الآن.",
  heldConfirmTitle: "إرسال هذا البيع إلى ERPNext؟",
  heldConfirmBody: (ref) =>
    `سيُسجَّل البيع \u2068${ref}\u2069 في ERPNext بتاريخ بيعه وتشغيلته. إذا سبق أن سجّلته يدويًا في ERPNext فلا ترسله، حتى لا يُسجَّل مرتين.`,
  heldReleased: "تم الإفراج. يستلم ERPNext البيع في المزامنة القادمة.",
  heldRefused: "لا يمكن الإفراج عن هذا البيع الآن. القائمة تعرض حالته الحالية.",
  tilePosting: (n) => `ترحيلات ما زال ERPNext يرفضها (كل التواريخ في هذا النطاق): ${fmtInt(n)}`,
  tileRecon: (n) => `نتائج مطابقة غير محسومة (كل المطابقات في هذا النطاق): ${fmtInt(n)}`,
  tileCount: (n) => `العدد: ${fmtInt(n)}`,
  tileConnector: (n) => `نسخ الموصل التي تحتاج انتباهًا: ${fmtInt(n)}`,
  tileNoConnector: "لا نسخة موصل نشطة: لا شيء مسجّل، أو كلها معطّلة.",
  tileLatestRun: "آخر مطابقة:",
  tileNoRun: "لا مطابقات بعد.",
  runNoSummary: "العدد حسب الفئة غير مسجّل",
  runsTitle: "مطابقات المخزون",
  runsNote:
    "كل مطابقة تقارن مخزون Retail Tower بـ ERPNext. الأصناف دون الصفر في ERPNext فحص آخر، في المخزون › الفروق.",
  openDifferences: "فتح الفروق",
  repairTitle: "مبيعات تحتاج إلى إصلاح",
  repairNote: "مبيعات وصلت إلى الخادم ولم تكتمل مزامنتها. الأحدث أولًا.",
  repairEmpty: "لا توجد مبيعات تحتاج إلى إصلاح.",
  repairEmptyStore: "لا توجد مبيعات تحتاج إلى إصلاح في هذا المتجر.",
  repairOpen: (ref) => `فتح البيع ${ref}`,
  statusTitle: "حالة المزامنة",
  timelineTitle: "سجل المزامنة",
  openSale: "فتح البيع في الواجهة الكلاسيكية",
  openRefusedClassic: "صفحة البيع المرفوض في الواجهة الكلاسيكية",
  otherQueueRefused: "مبيعات لم يستطع الجهاز إرسالها",
  otherQueueRepair: "مبيعات تحتاج إلى إصلاح",
  refusedTitle: "مبيعات لم يستطع الجهاز إرسالها",
  refusedNote:
    "مبيعات رفضها الخادم عند الإرسال من الجهاز، فحفظها جانبًا. ما زال المفتوح منها غير مسجَّل.",
  refusedEmpty: "لا توجد مبيعات مفتوحة تعذّر إرسالها من الجهاز.",
  refusedEmptyOther: "لا توجد مبيعات بهذه الحالة.",
  refusedOpen: (ref) => `فتح العملية ${ref}`,
  itemTitle: "العملية",
  tillTitle: "ما سجّله الجهاز",
  saleTitle: "ملخص البيع",
  historyTitle: "السجل",
  actionsTitle: "الإجراءات",
  confirmAgain: "أكّد مرة أخرى",
  unconfirmed: "النتيجة غير مؤكدة: ربما نفّذ الخادم الطلب. أكّد مرة أخرى؛ لن يُنفَّذ مرتين.",
  repairBody: (ref) =>
    `سيحاول الخادم معالجة البيع \u2068${ref}\u2069 مرة أخرى. لا يُكرَّر البيع إن كان قد سُجّل.`,
  recordBody: "يُسجَّل البيع فقط إن قبلته قواعد التسجيل.",
  writeOffBody: "لن يُسجَّل هذا البيع، ولن يصل إلى الحسابات أو المخزون. لا يمكن التراجع.",
  noteCount: (used, max) => `${used} من ${max}`,
  openPage: "فتح الصفحة كاملة",
  backToQueue: "العودة إلى القائمة",
  tenantWide: "تخص هذه البيانات المؤسسة كلها، لا متجرًا واحدًا.",
  itemsEmpty: "لا توجد روابط أصناف بعد. اربط الصنف بمرجع صنف في ERPNext لتبدأ.",
  transitNone: "لا يوجد مستودع «بضاعة في الطريق» مربوط. تبقى تحويلات الشحن متوقفة حتى يُربط.",
  allClasses: "كل التصنيفات",
  needsVersion: "راجع الاقتراح في الروابط",
  resultsOf: (run) => `نتائج العملية \u2068${run}\u2069`,
  backToRuns: "العودة إلى المطابقة",
  linkUnconfirmed:
    "النتيجة غير مؤكدة: ربما حفظ الخادم التغيير. أعد قراءة الصف قبل المحاولة مرة أخرى.",
  wholeTenant: "ينطبق هذا التغيير على المؤسسة كلها، لا على متجر واحد.",
  retireUndo: "لا يمكن التراجع عن الإيقاف. لإعادة الربط أضف ربطًا جديدًا.",
  confirmUndo: "يمكنك إيقاف هذا الربط لاحقًا.",
  linkStore: "ربط مستودع",
  linkStoreBody: "اختر متجرًا ليس له مستودع ERPNext بعد، ثم اكتب مرجع المستودع.",
  pickProduct: "ابحث عن المنتج بالاسم أو الرمز أو الباركود",
  chooseProduct: (name) => `اختيار ⁨${name}⁩`,
  productsFound: "المنتجات المطابقة",
  chosenProduct: "المنتج",
  productRequired: "اختر المنتج أولًا.",
  oneStore: "ينطبق هذا التغيير على هذا المتجر فقط.",
  reconUnconfirmed:
    "النتيجة غير مؤكدة: ربما نفّذ الخادم الطلب. راجع سجل المطابقات قبل أن تبدأ من جديد.",
  repairUnconfirmed:
    "النتيجة غير مؤكدة: ربما سجّل الخادم الإصلاح. تُعاد قراءة القائمة؛ بعد تحديثها راجع صف المنتج قبل أن تحاول مرة أخرى.",
  runReadsOnly: "تقرأ المطابقة أصناف ERPNext عبر الموصل ولا تغيّر شيئًا.",
};

const en: BooksCopy = {
  title: "Books",
  askSlotLabel: "Ask about sync and posting",
  views: "Books views",
  tSync: "Sync",
  tRepair: "Sales to repair",
  tRefused: "Sales a till could not send",
  tLinks: "Links",
  tSetup: "Item setup",
  tReconcile: "Reconcile",
  classic: "In the classic console",
  linkRecon: "Product reconciliation",
  linkCutover: "Opening balances",
  refresh: "Refresh",
  refreshing: "Refreshing",
  updated: (time) => `Updated ${time}`,
  staleBanner: (m) =>
    m === 1
      ? "This data was read 1 minute ago. Refresh to see newer data."
      : `This data was read ${m} minutes ago. Refresh to see newer data.`,
  rateLimited: "Too many requests. You can refresh in a moment.",
  loadingLabel: "Loading",
  noAccessTitle: "Not part of your access",
  noAccessBody: "Books is for owners and tenant admins.",
  notAvailable: "Not available.",
  storeNotAvailable: "This store is not available to you.",
  stateNotAvailable: "This state is not available.",
  factsTitle: "Details",
  store: "Store",
  allStores: "All stores",
  stateFilter: "State",
  stateOpen: "Open",
  filters: "Filters",
  clearFilters: "Clear filters",
  filteredEmpty: "Nothing matches these filters.",
  shown: (n) => (n === 1 ? "1 shown" : `${n} shown`),
  loadMore: "Load more",
  loadingMore: "Loading more",
  endOfList: "End of list",
  retry: "Try again",
  close: "Close",
  unknownStore: "Unknown store",
  notRecorded: "Not recorded",
  pipelineTitle: "Sale pipeline",
  connectionTitle: "Connection to ERPNext",
  connectionNone: "No connector is registered for this tenant.",
  summaryTitle: "Sync summary",
  summaryNote: "Each area has its own state and count. There is no combined “all fine”.",
  backlogTitle: "Rejected by ERPNext",
  backlogNote:
    "Every open posting ERPNext rejected for good, of any date (Today's count covers the last 30 days only).",
  heldTitle: "Held: batch expired on the sale date",
  heldNote:
    "Saved sales ERPNext has not received. If the batch's expiry date was typed wrong, correct it in ERPNext first, then in Retail Tower, and the owner releases the sale. If the batch really was expired, record the sale in ERPNext by hand.",
  heldColSale: "Sale",
  heldColLines: "Expired batch",
  heldColNext: "Next step",
  heldSoldOn: "Sold on",
  heldRetailExpiry: "Expiry in Retail Tower:",
  heldErpnextExpiry: "Expiry in ERPNext:",
  heldNoDate: "none",
  heldNotRead: "not read yet",
  heldStep: {
    await_erpnext_date: "Wait for the next stock check to read the batch's date from ERPNext.",
    correct_in_erpnext:
      "Correct the expiry date on the batch in ERPNext. It arrives here with the next stock check.",
    correct_in_retail_tower: "Correct the batch's expiry date in Retail Tower.",
    await_batch_link: "Another line's batch isn't linked to an ERPNext batch yet.",
    release: "Both dates now cover the sale.",
  },
  heldRelease: "Send to ERPNext",
  heldReleaseRef: (ref) => `Send sale \u2068${ref}\u2069 to ERPNext`,
  heldOwnerOnly: "Only the owner can release this sale.",
  heldTrackingOff: "Tracked selling is off, so this sale can't be sent yet.",
  heldConfirmTitle: "Send this sale to ERPNext?",
  heldConfirmBody: (ref) =>
    `Sale \u2068${ref}\u2069 will be recorded in ERPNext with its sale date and batch. If you already recorded it in ERPNext by hand, don't send it: it would be recorded twice.`,
  heldReleased: "Released. ERPNext receives the sale at its next collection.",
  heldRefused: "This sale can't be released now. The list shows its current state.",
  tilePosting: (n) => `Postings ERPNext still rejects (any date, in this scope): ${fmtInt(n)}`,
  tileRecon: (n) => `Open reconciliation results (all runs in this scope): ${fmtInt(n)}`,
  tileCount: (n) => `Count: ${fmtInt(n)}`,
  tileConnector: (n) => `Connector instances needing attention: ${fmtInt(n)}`,
  tileNoConnector: "No active connector instance: none registered, or all disabled.",
  tileLatestRun: "Latest run:",
  tileNoRun: "No reconciliation runs yet.",
  runNoSummary: "Counts by class not recorded",
  runsTitle: "Stock reconciliation runs",
  runsNote:
    "Each run compares Retail Tower stock with ERPNext. Items below zero in ERPNext are a separate check, in Stock › Differences.",
  openDifferences: "Open differences",
  repairTitle: "Sales that need repair",
  repairNote: "Sales the server received whose sync did not finish. Newest first.",
  repairEmpty: "No sales need repair.",
  repairEmptyStore: "No sales need repair in this store.",
  repairOpen: (ref) => `Open sale ${ref}`,
  statusTitle: "Sync status",
  timelineTitle: "Sync timeline",
  openSale: "Open the sale in the classic console",
  openRefusedClassic: "Open the refused sale in the classic console",
  otherQueueRefused: "Sales a till could not send",
  otherQueueRepair: "Sales that need repair",
  refusedTitle: "Sales a till could not send",
  refusedNote:
    "Sales the server refused when a till sent them, so it set them aside. An open one is not recorded yet.",
  refusedEmpty: "No open sales that a till could not send.",
  refusedEmptyOther: "No sales in this state.",
  refusedOpen: (ref) => `Open item ${ref}`,
  itemTitle: "Item",
  tillTitle: "What the till recorded",
  saleTitle: "Sale summary",
  historyTitle: "History",
  actionsTitle: "Actions",
  confirmAgain: "Confirm again",
  unconfirmed: "Not confirmed: the server may have acted. Confirm again; it will not run twice.",
  repairBody: (ref) =>
    `The server will try to process sale \u2068${ref}\u2069 again. The sale is not duplicated if it was already recorded.`,
  recordBody: "The sale is recorded only if the capture rules accept it.",
  writeOffBody:
    "This sale will not be recorded, and it will not reach the accounts or stock. This cannot be undone.",
  noteCount: (used, max) => `${used} of ${max}`,
  openPage: "Open the full page",
  backToQueue: "Back to the list",
  tenantWide: "This data is for the whole tenant, not one store.",
  itemsEmpty: "No item links yet. Link a product to an ERPNext Item to start.",
  transitNone: "No transit warehouse is linked. Shipment transfers stay off until one is linked.",
  allClasses: "All classes",
  needsVersion: "Review the suggestion in Links",
  resultsOf: (run) => `Results of run \u2068${run}\u2069`,
  backToRuns: "Back to Reconcile",
  linkUnconfirmed:
    "Not confirmed: the server may have saved the change. Read the row again before you try again.",
  wholeTenant: "This change applies to the whole tenant, not one store.",
  retireUndo: "Retiring cannot be undone. To link again, add a new link.",
  confirmUndo: "You can retire this link later.",
  linkStore: "Link a warehouse",
  linkStoreBody: "Choose a store with no ERPNext warehouse yet, then type the warehouse reference.",
  pickProduct: "Find the product by name, SKU or barcode",
  chooseProduct: (name) => `Choose ⁨${name}⁩`,
  productsFound: "Matching products",
  chosenProduct: "Product",
  productRequired: "Choose the product first.",
  oneStore: "This change applies to this store only.",
  reconUnconfirmed:
    "Not confirmed: the server may have acted. Check the run history before starting again.",
  repairUnconfirmed:
    "Not confirmed: the server may have recorded the repair. The list is being read again; once it has updated, check the product's row before you try again.",
  runReadsOnly: "The run reads ERPNext Items through the connector and changes nothing.",
};

export function booksCopyFor(locale: Locale): BooksCopy {
  return locale === "ar" ? ar : en;
}

export function useBooksCopy(): BooksCopy {
  return booksCopyFor(useLocale());
}
