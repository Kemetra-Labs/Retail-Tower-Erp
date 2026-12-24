import { type Locale, useLocale } from "@/i18n";
import { arMinutes } from "../arabicCount";

/**
 * RT-1733 the Stock workspace's own copy (RT-1724 design record, sections 3, 6 and 7). Local to the
 * workspace so the shared catalogs stay untouched; Latin digits in both languages (owner decision
 * 2026-12-05). No API identifier appears in operator-facing text: blockers are worded by code,
 * never by the server's English `message`. Native Arabic review by a person is deferred to the
 * pre-cutover verification gate (RT-1727).
 */
export interface StockCopy {
  title: string;
  askSlotLabel: string;
  views: string;
  tLow: string;
  tDiff: string;
  tCounts: string;
  tTransfers: string;
  backToTransfers: string;
  transferActionsClassic: string;
  openClassicTransfers: string;
  classic: string;
  linkLedger: string;
  linkPurchasing: string;
  tRedistribution: string;
  tPurchasing: string;
  /** RT-1841 the reorder proposals view. */
  tReorder: string;
  /** RTV-143 stock that is not selling, and batches near expiry. */
  tNotSelling: string;
  /** RT-1806 S-B1 the On hand view: a store's stock locations and movement ledger. */
  tOnHand: string;
  onHandStores: string;
  onHandStoresNote: string;
  openStoreStock: string;
  unnamedProduct: string;
  otherStoreNote: string;
  locationsFacts: (all: string, active: string) => string;
  erpBookNote: string;
  moveClassic: string;
  asOfAt: (time: string) => string;
  yourTimeZone: string;
  onHandFacts: string;
  linkTracking: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  noAccessTitle: string;
  noAccessBody: string;
  diffNoAccessTitle: string;
  diffNoAccessBody: string;
  loadingLabel: string;
  couldNot: string;
  requestId: string;
  retry: string;
  refusedLine: string;
  asOf: (time: string) => string;
  // Low stock
  lowSub: string;
  lowCaveat: string;
  belowLevel: string;
  critical: string;
  checked: string;
  noRecord: string;
  negative: string;
  product: string;
  store: string;
  available: string;
  levelWord: string;
  band: string;
  setBy: string;
  bandCritical: string;
  bandLow: string;
  setByStore: string;
  setByTenant: string;
  storeInactive: string;
  lowShown: (shown: number, total: number) => string;
  chooseStore: string;
  lowEmptyTitle: string;
  lowEmptyBody: string;
  lowNoneTitle: string;
  lowNoneChecked: (n: number) => string;
  lowUncheckedTitle: string;
  lowUncheckedBody: string;
  lowUnconfiguredTitle: string;
  lowUnconfiguredBody: string;
  openProducts: string;
  // Differences
  diffSub: string;
  diffNote: string;
  legendFresh: string;
  legendStale: string;
  legendNone: string;
  snapshot: string;
  asOfCol: string;
  itemsBelowZero: string;
  request: string;
  statusFresh: string;
  statusStale: string;
  statusNone: string;
  unknown: string;
  noSnapshotReason: string;
  noMappingReason: string;
  pending: string;
  noPending: string;
  noStoresTitle: string;
  noStoresBody: string;
  loadMore: string;
  loadMoreItems: string;
  loadingMore: string;
  openStore: string;
  back: string;
  noSnapshotNotice: string;
  noMappingNotice: string;
  staleNotice: (age: string) => string;
  warehouse: string;
  recordedAt: string;
  entryCount: string;
  requestedAt: (time: string) => string;
  overdue: string;
  overdueWithPrevious: string;
  requestFresh: string;
  requesting: string;
  blockedNoMapping: string;
  blockedPending: string;
  outcomeNotFound: string;
  outcomeKeyConflict: string;
  outcomeError: string;
  snapshotChanged: string;
  itemsTitle: string;
  noNegativeItems: string;
  erpItem: string;
  quantity: string;
  unit: string;
  notMapped: string;
  storeNotFoundTitle: string;
  storeNotFoundBody: string;
  // Counts
  countsOff: string;
  countsOn: string;
  changedAt: (time: string) => string;
  onOffOnly: string;
  stopsTitle: (n: number) => string;
  stopsBody: string;
  readyTitle: string;
  wholeOrg: string;
  deviceWord: string;
  warehouseWord: string;
  openSetup: string;
  setupNote: string;
  countsByStore: string;
  countsByStoreNote: string;
  openCounts: string;
  noStoresInScope: string;
  connectorLine: string;
  blocker: (code: string, subject: "device" | "warehouse" | "none") => string;
  resolveDevice: string;
  resolveMappings: string;
  resolveConnector: string;
  resolveTimezone: string;
}

const en: StockCopy = {
  title: "Stock",
  askSlotLabel: "Ask about stock",
  views: "Stock views",
  tLow: "Low stock",
  tDiff: "Differences",
  tCounts: "Counts",
  tTransfers: "Transfers",
  backToTransfers: "Transfers",
  transferActionsClassic:
    "Receipt history and ERP posting of transfers stay on the classic console.",
  openClassicTransfers: "Open transfers on the classic console",
  classic: "In the classic console",
  linkLedger: "Stock ledger",
  linkPurchasing: "Supplier invoices and payments",
  tRedistribution: "Redistribution",
  tPurchasing: "Purchasing",
  tReorder: "Reorder",
  tNotSelling: "Not selling",
  tOnHand: "On hand",
  onHandStores: "Stores",
  onHandStoresNote: "Choose a store to see its stock locations and movement ledger.",
  openStoreStock: "open its stock",
  unnamedProduct: "Unnamed product",
  otherStoreNote:
    "This is not your active store. You see it only if your access includes it; switching scope is up to you.",
  locationsFacts: (all, active) => `${all} locations, ${active} active`,
  erpBookNote:
    "Balances here come from Retail Tower movements. ERPNext book stock is under Differences:",
  moveClassic: "Move stock between statuses (classic console)",
  asOfAt: (time) => `As of ${time}`,
  yourTimeZone: "your time zone",
  onHandFacts: "On-hand summary",
  linkTracking: "Recalls & holds",
  refresh: "Refresh",
  refreshing: "Refreshing…",
  updated: (time) => `Updated ${time}`,
  staleBanner: (m) => `These figures were read ${m} minutes ago. Refresh to read them again.`,
  rateLimited: "Too many requests. Refresh is paused for a moment.",
  noAccessTitle: "Not part of your access",
  noAccessBody: "Stock is for owners, tenant admins and store managers.",
  diffNoAccessTitle: "Not part of your access",
  diffNoAccessBody: "Differences with the books are for owners and tenant admins.",
  loadingLabel: "Loading",
  couldNot: "Could not load this",
  requestId: "Request",
  retry: "Try again",
  refusedLine: "This part is not available to your role.",
  asOf: (time) => `As of ${time}`,
  lowSub: "Items under their reorder level, most urgent first",
  lowCaveat:
    "Quantities cover received sales only: sales still queued on a till are not counted yet. Only items that have a level and a recorded stock are judged.",
  belowLevel: "Below reorder level",
  critical: "Critical",
  checked: "Items with a level",
  noRecord: "No stock record",
  negative: "Negative stock",
  product: "Product",
  store: "Store",
  available: "Available",
  levelWord: "Level",
  band: "Status",
  setBy: "Set by",
  bandCritical: "Critical",
  bandLow: "Low",
  setByStore: "Store",
  setByTenant: "Organization",
  storeInactive: "Inactive",
  lowShown: (shown, total) =>
    total < shown
      ? `${shown} shown, most urgent first`
      : shown === total
        ? `All ${total} shown, most urgent first`
        : `The ${shown} most urgent of ${total}`,
  chooseStore: "Choose a store in the top bar to see the rest.",
  lowEmptyTitle: "No item is below its reorder level",
  lowEmptyBody: "This covers items that have a level and a recorded stock.",
  lowNoneTitle: "No item is below its reorder level",
  lowNoneChecked: (n) =>
    `${n} items could not be checked (no recorded stock, or a negative stock), so this covers only the others.`,
  lowUncheckedTitle: "None of the items can be judged yet",
  lowUncheckedBody:
    "They have no recorded stock or a negative stock, so nothing can be said about low stock.",
  lowUnconfiguredTitle: "No reorder level is set for any item",
  lowUnconfiguredBody: "Set a reorder level on a product to see what runs low.",
  openProducts: "Open Products",
  diffSub: "Items below zero in ERPNext, from the last snapshot of each store",
  diffNote:
    "A snapshot is a point-in-time read of ERPNext, never live stock. “Unknown” means there is no snapshot: it is not the same as having no differences.",
  legendFresh: "Fresh",
  legendStale: "Out of date",
  legendNone: "No snapshot",
  snapshot: "Snapshot",
  asOfCol: "As of",
  itemsBelowZero: "Items below zero",
  request: "Request",
  statusFresh: "Fresh",
  statusStale: "Out of date",
  statusNone: "No snapshot",
  unknown: "Unknown",
  noSnapshotReason: "Not recorded yet",
  noMappingReason: "No warehouse mapping",
  pending: "Requested",
  noPending: "None",
  noStoresTitle: "No store is listed",
  noStoresBody: "No store in your scope has reported stock to compare yet.",
  loadMore: "Load more stores",
  loadMoreItems: "Load more items",
  loadingMore: "Loading…",
  openStore: "Open the store",
  back: "Back to Differences",
  noSnapshotNotice:
    "There is no ERPNext snapshot for this store yet. The stock is unknown: that is not the same as having no differences.",
  noMappingNotice:
    "This store has no ERPNext warehouse mapping, so there is no snapshot. The stock is unknown: that is not the same as having no differences.",
  staleNotice: (age) =>
    `This snapshot is older than ${age}. The items below may no longer be below zero.`,
  warehouse: "ERPNext warehouse",
  recordedAt: "Recorded",
  entryCount: "Entries reported",
  requestedAt: (time) => `Snapshot requested at ${time}, waiting for the Connector.`,
  overdue:
    "The request has not been answered for a while. The Connector may be offline or the warehouse mapping may be wrong.",
  overdueWithPrevious:
    "The request has not been answered for a while. The snapshot above is still the previous one.",
  requestFresh: "Request fresh snapshot",
  requesting: "Requesting…",
  blockedNoMapping: "This store has no warehouse mapping, so a snapshot cannot be requested.",
  blockedPending: "A snapshot is already requested for this store.",
  outcomeNotFound: "This store is not part of your access, so nothing was requested.",
  outcomeKeyConflict: "The request could not be completed. Try again.",
  outcomeError: "The request failed. Try again in a moment.",
  snapshotChanged: "A newer snapshot arrived while you were reading, so the list was reloaded.",
  itemsTitle: "Items below zero in ERPNext",
  noNegativeItems: "No item is below zero in this snapshot.",
  erpItem: "ERPNext item",
  quantity: "Quantity",
  unit: "Unit",
  notMapped: "Not linked to a product",
  storeNotFoundTitle: "Store not found",
  storeNotFoundBody: "This store is not in your scope or does not exist.",
  countsOff: "Count Sessions are off",
  countsOn: "Count Sessions are on",
  changedAt: (time) => `Last changed ${time}`,
  onOffOnly:
    "Only owners and tenant admins with access to every store see the checks and the setup. You can see here whether Count Sessions are on.",
  stopsTitle: (n) =>
    `${n} ${n === 1 ? "check" : "checks"} to fix before Count Sessions can be switched on`,
  stopsBody: "Fix each one where its link points, then press Refresh.",
  readyTitle: "All checks pass: Count Sessions can be switched on",
  wholeOrg: "Whole organization",
  deviceWord: "Till",
  warehouseWord: "ERPNext warehouse",
  openSetup: "Open Count Sessions setup",
  setupNote: "You switch them on or off there, on the current screen.",
  countsByStore: "Counts by store",
  countsByStoreNote: "Open a store's count sessions.",
  openCounts: "Open counts",
  noStoresInScope: "No store is listed in your scope.",
  connectorLine: "Fixed on the Connector, not in this console",
  blocker: (code, subject) => {
    switch (code) {
      case "store_barrier_unprovable":
        return subject === "warehouse"
          ? "An ERPNext warehouse has not finished importing its stock"
          : "A till has not reported in full: no heartbeat, or a missing sale, void or return queue, event sequence or clock";
      case "store_warehouse_unmapped":
        return "This store has no active ERPNext warehouse mapping";
      case "connector_not_seen":
        return "The ERP Connector has not reported in";
      case "connector_version_unlisted":
        return "The Connector has not confirmed that it accepts counts";
      case "erp_back_dated_role_unverified":
        return "The Connector has not recently confirmed it can post back-dated stock";
      case "erp_timezone_unreported":
        return "The Connector has not recently reported ERPNext's time zone";
      case "erp_timezone_unrecognised":
        return "ERPNext's time zone is not recognised: choose an Area/City name in its System Settings";
      case "store_timezone_mismatch":
        return "This store and ERPNext are on different time zones. Counting is possible 26 hours after this is corrected";
      case "no_live_store":
        return "There is no live store to count yet";
      default:
        return "A readiness check has not passed";
    }
  },
  resolveDevice: "Open the till",
  resolveMappings: "Open warehouse mappings",
  resolveConnector: "Open ERP connection status",
  resolveTimezone: "Open the store's time zone",
};

const ar: StockCopy = {
  title: "المخزون",
  askSlotLabel: "اسأل عن المخزون",
  views: "طرق عرض المخزون",
  tLow: "المخزون المنخفض",
  tDiff: "الفروق",
  tCounts: "الجرد",
  tTransfers: "التحويلات",
  backToTransfers: "التحويلات",
  transferActionsClassic: "سجل الاستلامات وترحيل التحويلات إلى ERP يبقيان في الواجهة الكلاسيكية.",
  openClassicTransfers: "افتح التحويلات في الواجهة الكلاسيكية",
  classic: "في الواجهة الكلاسيكية",
  linkLedger: "دفتر المخزون",
  linkPurchasing: "فواتير الموردين ودفعاتهم",
  tRedistribution: "إعادة التوزيع",
  tPurchasing: "المشتريات",
  tReorder: "إعادة الطلب",
  tNotSelling: "لا يُباع",
  tOnHand: "المخزون الحالي",
  onHandStores: "المتاجر",
  onHandStoresNote: "اختر متجرًا لعرض مواقع مخزونه وسجل حركاته.",
  openStoreStock: "عرض مخزونه",
  unnamedProduct: "منتج بلا اسم",
  otherStoreNote:
    "هذا ليس متجرك النشط. يظهر لك فقط إذا كانت صلاحياتك تشمله، وتغيير النطاق متروك لك.",
  locationsFacts: (all, active) => `المواقع: ${all}، النشطة: ${active}`,
  erpBookNote: "الأرصدة هنا محسوبة من حركات Retail Tower. رصيد دفاتر ERPNext موجود في الفروق:",
  moveClassic: "نقل المخزون بين الحالات (الواجهة الكلاسيكية)",
  asOfAt: (time) => `حتى ${time}`,
  yourTimeZone: "بتوقيتك",
  onHandFacts: "ملخص المخزون الحالي",
  linkTracking: "الاستدعاءات والحجوزات",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه الأرقام قبل ${arMinutes(m)}. حدّث الصفحة لقراءتها من جديد.`,
  rateLimited: "طلبات كثيرة. التحديث متوقف لحظات.",
  noAccessTitle: "خارج صلاحياتك",
  noAccessBody: "المخزون متاح للمالك ومدير المؤسسة ومدير المتجر.",
  diffNoAccessTitle: "خارج صلاحياتك",
  diffNoAccessBody: "الفروق مع الحسابات متاحة للمالك ومدير المؤسسة.",
  loadingLabel: "جارٍ التحميل",
  couldNot: "تعذّر تحميل هذا الجزء",
  requestId: "الرقم المرجعي",
  retry: "حاول مرة أخرى",
  refusedLine: "هذا الجزء غير متاح لدورك.",
  asOf: (time) => `حتى ${time}`,
  lowSub: "أصناف دون حد إعادة الطلب، الأكثر إلحاحًا أولًا",
  lowCaveat:
    "الكميات تشمل المبيعات المستلمة فقط: المبيعات التي ما زالت في طابور الجهاز لم تُحتسب بعد. لا يُحكم إلا على الأصناف التي لها حد ورصيد مسجّل.",
  belowLevel: "دون حد إعادة الطلب",
  critical: "حرج",
  checked: "أصناف لها حد",
  noRecord: "بلا رصيد مسجّل",
  negative: "رصيد سالب",
  product: "الصنف",
  store: "المتجر",
  available: "المتاح",
  levelWord: "الحد",
  band: "الحالة",
  setBy: "مصدر الحد",
  bandCritical: "حرج",
  bandLow: "منخفض",
  setByStore: "المتجر",
  setByTenant: "المؤسسة",
  storeInactive: "غير نشط",
  lowShown: (shown, total) =>
    total < shown
      ? `المعروض: ${shown}، الأكثر إلحاحًا أولًا`
      : shown === total
        ? `عُرضت كل الأصناف (${total})، الأكثر إلحاحًا أولًا`
        : `الأكثر إلحاحًا: ${shown} من ${total}`,
  chooseStore: "اختر متجرًا من الشريط العلوي لرؤية الباقي.",
  lowEmptyTitle: "لا صنف دون حد إعادة الطلب",
  lowEmptyBody: "هذا يشمل الأصناف التي لها حد ورصيد مسجّل.",
  lowNoneTitle: "لا صنف دون حد إعادة الطلب",
  lowNoneChecked: (n) =>
    `تعذّر فحص ${n} من الأصناف (بلا رصيد مسجّل أو برصيد سالب)، فالحكم يشمل الباقي فقط.`,
  lowUncheckedTitle: "لا يمكن الحكم على أي صنف بعد",
  lowUncheckedBody: "أصنافها بلا رصيد مسجّل أو برصيد سالب، فلا يمكن قول شيء عن المخزون المنخفض.",
  lowUnconfiguredTitle: "لم يُحدَّد حد إعادة طلب لأي صنف",
  lowUnconfiguredBody: "حدّد حد إعادة الطلب في صفحة الصنف لتعرف ما يوشك أن ينفد.",
  openProducts: "افتح الأصناف",
  diffSub: "أصناف دون الصفر في ERPNext، من آخر لقطة لكل متجر",
  diffNote:
    "اللقطة قراءة من ERPNext في لحظة محددة وليست مخزونًا حيًا. «غير معروف» تعني أنه لا توجد لقطة: وهذا لا يعني عدم وجود فروق.",
  legendFresh: "حديثة",
  legendStale: "قديمة",
  legendNone: "بلا لقطة",
  snapshot: "اللقطة",
  asOfCol: "حتى",
  itemsBelowZero: "أصناف دون الصفر",
  request: "الطلب",
  statusFresh: "حديثة",
  statusStale: "قديمة",
  statusNone: "بلا لقطة",
  unknown: "غير معروف",
  noSnapshotReason: "لم تُسجَّل بعد",
  noMappingReason: "لا ربط بمستودع",
  pending: "مطلوبة",
  noPending: "لا يوجد",
  noStoresTitle: "لا يوجد متجر في القائمة",
  noStoresBody: "لم يُبلغ أي متجر في نطاقك عن مخزون للمقارنة بعد.",
  loadMore: "عرض مزيد من المتاجر",
  loadMoreItems: "عرض مزيد من الأصناف",
  loadingMore: "جارٍ التحميل…",
  openStore: "افتح المتجر",
  back: "العودة إلى الفروق",
  noSnapshotNotice:
    "لا توجد لقطة من ERPNext لهذا المتجر بعد. المخزون غير معروف: وهذا لا يعني عدم وجود فروق.",
  noMappingNotice:
    "لا يوجد ربط بين هذا المتجر ومستودع في ERPNext، فلا توجد لقطة. المخزون غير معروف: وهذا لا يعني عدم وجود فروق.",
  staleNotice: (age) => `هذه اللقطة أقدم من ${age}. قد لا تكون الأصناف أدناه دون الصفر الآن.`,
  warehouse: "مستودع ERPNext",
  recordedAt: "وقت التسجيل",
  entryCount: "عدد السجلات المُبلَّغ عنها",
  requestedAt: (time) => `طُلبت لقطة في ${time}، بانتظار الموصّل.`,
  overdue: "لم يصل رد على الطلب منذ مدة. قد يكون الموصّل متوقفًا أو ربط المستودع خاطئًا.",
  overdueWithPrevious: "لم يصل رد على الطلب منذ مدة. اللقطة أعلاه ما زالت السابقة.",
  requestFresh: "اطلب لقطة جديدة",
  requesting: "جارٍ الطلب…",
  blockedNoMapping: "لا يوجد ربط بمستودع لهذا المتجر، فلا يمكن طلب لقطة.",
  blockedPending: "هناك طلب لقطة قائم لهذا المتجر.",
  outcomeNotFound: "هذا المتجر خارج صلاحياتك، فلم يُطلب شيء.",
  outcomeKeyConflict: "تعذّر إكمال الطلب. حاول مرة أخرى.",
  outcomeError: "فشل الطلب. حاول بعد لحظات.",
  snapshotChanged: "وصلت لقطة أحدث أثناء القراءة، فأُعيد تحميل القائمة.",
  itemsTitle: "أصناف دون الصفر في ERPNext",
  noNegativeItems: "لا صنف دون الصفر في هذه اللقطة.",
  erpItem: "صنف ERPNext",
  quantity: "الكمية",
  unit: "الوحدة",
  notMapped: "غير مرتبط بصنف",
  storeNotFoundTitle: "المتجر غير موجود",
  storeNotFoundBody: "هذا المتجر خارج نطاقك أو غير موجود.",
  countsOff: "جلسات الجرد متوقفة",
  countsOn: "جلسات الجرد تعمل",
  changedAt: (time) => `آخر تغيير ${time}`,
  onOffOnly:
    "الفحوص والإعداد لا يراها إلا المالك ومدير المؤسسة بصلاحية كل المتاجر. يمكنك هنا أن ترى هل جلسات الجرد تعمل.",
  stopsTitle: (n) => `${n} من الفحوص تحتاج معالجة قبل تشغيل جلسات الجرد`,
  stopsBody: "عالج كل فحص من الرابط المجاور له، ثم اضغط تحديث.",
  readyTitle: "نجحت كل الفحوص: يمكن تشغيل جلسات الجرد",
  wholeOrg: "المؤسسة كلها",
  deviceWord: "الجهاز",
  warehouseWord: "مستودع ERPNext",
  openSetup: "افتح إعداد جلسات الجرد",
  setupNote: "تشغّلها أو توقفها من هناك، في الشاشة الحالية.",
  countsByStore: "الجرد حسب المتجر",
  countsByStoreNote: "افتح جلسات جرد المتجر.",
  openCounts: "افتح الجرد",
  noStoresInScope: "لا يوجد متجر في نطاقك.",
  connectorLine: "يُعالَج على الموصّل، لا في هذه اللوحة",
  blocker: (code, subject) => {
    switch (code) {
      case "store_barrier_unprovable":
        return subject === "warehouse"
          ? "مستودع في ERPNext لم يكمل استيراد مخزونه"
          : "جهاز لم يُبلغ بالكامل: لا نبض، أو ينقصه طابور البيع أو الإلغاء أو المرتجع أو تسلسل الأحداث أو الساعة";
      case "store_warehouse_unmapped":
        return "هذا المتجر بلا ربط نشط بمستودع في ERPNext";
      case "connector_not_seen":
        return "لم يصل أي اتصال من موصّل ERP";
      case "connector_version_unlisted":
        return "الموصّل لم يؤكد أنه يقبل الجرد";
      case "erp_back_dated_role_unverified":
        return "الموصّل لم يؤكد حديثًا قدرته على ترحيل مخزون بتاريخ سابق";
      case "erp_timezone_unreported":
        return "الموصّل لم يُبلّغ حديثًا بالمنطقة الزمنية في ERPNext";
      case "erp_timezone_unrecognised":
        return "المنطقة الزمنية في ERPNext غير معروفة الاسم: اختر اسمًا بصيغة «منطقة/مدينة» من إعدادات النظام فيه";
      case "store_timezone_mismatch":
        return "هذا المتجر وERPNext على منطقتين زمنيتين مختلفتين. يمكن الجرد بعد 26 ساعة من تصحيح ذلك";
      case "no_live_store":
        return "لا يوجد متجر فعّال للجرد بعد";
      default:
        return "فحص من فحوص الجاهزية لم ينجح";
    }
  },
  resolveDevice: "افتح الجهاز",
  resolveMappings: "افتح ربط المستودعات",
  resolveConnector: "افتح حالة الاتصال بـERP",
  resolveTimezone: "افتح المنطقة الزمنية للمتجر",
};

const COPY: Record<Locale, StockCopy> = { ar, en };

export function stockCopyFor(locale: Locale): StockCopy {
  return COPY[locale];
}

export function useStockCopy(): StockCopy {
  return stockCopyFor(useLocale());
}
