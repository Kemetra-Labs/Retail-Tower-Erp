import { type Locale, useLocale } from "@/i18n";

/**
 * RT-1733 the Stock workspace's own copy (RT-1724 design record, sections 3, 6 and 7). Local to the
 * workspace so the shared catalogs stay untouched; Latin digits in both languages (owner decision
 * 2026-12-05). No API identifier appears in operator-facing text: blockers are worded by code,
 * never by the server's English `message`. Native Arabic review by a person is deferred to the
 * pre-cutover verification gate (RT-1727).
 */
export interface StockCopy {
  title: string;
  views: string;
  tLow: string;
  tDiff: string;
  tCounts: string;
  classic: string;
  linkLedger: string;
  linkPurchasing: string;
  linkRebalance: string;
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
  firstOf: (shown: number, total: number) => string;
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
}

const en: StockCopy = {
  title: "Stock",
  views: "Stock views",
  tLow: "Low stock",
  tDiff: "Differences",
  tCounts: "Counts",
  classic: "In the current console",
  linkLedger: "Stock ledger",
  linkPurchasing: "Purchasing",
  linkRebalance: "Rebalance",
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
  belowLevel: "Below level",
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
  firstOf: (shown, total) => `First ${shown} of ${total}`,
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
    "You can see whether Count Sessions are on. The setup and what it depends on are for owners and tenant admins with all stores.",
  stopsTitle: (n) =>
    `${n} ${n === 1 ? "thing stops" : "things stop"} Count Sessions from being switched on`,
  stopsBody: "Each one shows where it is cleared. Refresh after fixing it.",
  readyTitle: "Everything Count Sessions depend on is ready",
  wholeOrg: "Whole organization",
  deviceWord: "Till",
  warehouseWord: "ERPNext warehouse",
  openSetup: "Open Count Sessions setup",
  setupNote: "Switching Count Sessions on or off stays on the current screen.",
  countsByStore: "Counts by store",
  countsByStoreNote: "Open a store's counts on the current screen.",
  openCounts: "Open counts",
  noStoresInScope: "No store is listed in your scope.",
  connectorLine: "Needs action on the Connector",
  blocker: (code, subject) => {
    switch (code) {
      case "store_barrier_unprovable":
        return subject === "warehouse"
          ? "An ERPNext warehouse has no completed stock import"
          : "A till has never reported, or does not report its sale, void or return queue or event sequence";
      case "store_warehouse_unmapped":
        return "The store has no active ERPNext stock warehouse mapping";
      case "connector_not_seen":
        return "The Connector has not reported";
      case "connector_version_unlisted":
        return "The Connector has not reported that it accepts count postings";
      case "erp_back_dated_role_unverified":
        return "The Connector has not freshly verified the back-dated stock role";
      case "no_live_store":
        return "The organization has no live store to count";
      default:
        return "A readiness check has not passed";
    }
  },
  resolveDevice: "Open the till",
  resolveMappings: "Open warehouse mappings",
  resolveConnector: "Open ERP connection status",
};

const ar: StockCopy = {
  title: "المخزون",
  views: "عروض المخزون",
  tLow: "المخزون المنخفض",
  tDiff: "الفروق",
  tCounts: "الجرد",
  classic: "في اللوحة الحالية",
  linkLedger: "دفتر المخزون",
  linkPurchasing: "المشتريات",
  linkRebalance: "إعادة التوزيع",
  linkTracking: "الاستدعاءات والحجوزات",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه الأرقام قبل ${m} دقيقة. حدّث الصفحة لقراءتها من جديد.`,
  rateLimited: "طلبات كثيرة. التحديث متوقف لحظات.",
  noAccessTitle: "خارج صلاحياتك",
  noAccessBody: "المخزون لأصحاب الحسابات ومديري المؤسسة ومديري الفروع.",
  diffNoAccessTitle: "خارج صلاحياتك",
  diffNoAccessBody: "الفروق مع الحسابات للمالك ومدير المؤسسة.",
  loadingLabel: "جارٍ التحميل",
  couldNot: "تعذّر تحميل هذا الجزء",
  requestId: "رقم الطلب",
  retry: "حاول مرة أخرى",
  refusedLine: "هذا الجزء غير متاح لدورك.",
  asOf: (time) => `حتى ${time}`,
  lowSub: "أصناف دون حد إعادة الطلب، الأكثر إلحاحاً أولاً",
  lowCaveat:
    "الكميات تشمل المبيعات المستلمة فقط: المبيعات التي ما زالت في طابور الجهاز لم تُحتسب بعد. لا يُحكم إلا على الأصناف التي لها حد ورصيد مسجّل.",
  belowLevel: "دون الحد",
  critical: "حرج",
  checked: "أصناف لها حد",
  noRecord: "بلا رصيد مسجّل",
  negative: "رصيد سالب",
  product: "الصنف",
  store: "الفرع",
  available: "المتاح",
  levelWord: "الحد",
  band: "الحالة",
  setBy: "تحديد الحد",
  bandCritical: "حرج",
  bandLow: "منخفض",
  setByStore: "الفرع",
  setByTenant: "المؤسسة",
  storeInactive: "غير نشط",
  firstOf: (shown, total) => `أول ${shown} من ${total}`,
  chooseStore: "اختر فرعاً من الشريط العلوي لرؤية الباقي.",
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
  diffSub: "أصناف دون الصفر في ERPNext، من آخر لقطة لكل فرع",
  diffNote:
    "اللقطة قراءة من ERPNext في لحظة محددة وليست مخزوناً حياً. «غير معروف» تعني أنه لا توجد لقطة: وهذا لا يعني عدم وجود فروق.",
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
  noStoresTitle: "لا يوجد فرع في القائمة",
  noStoresBody: "لم يُبلغ أي فرع في نطاقك عن مخزون للمقارنة بعد.",
  loadMore: "عرض مزيد من الفروع",
  loadMoreItems: "عرض مزيد من الأصناف",
  loadingMore: "جارٍ التحميل…",
  openStore: "افتح الفرع",
  back: "العودة إلى الفروق",
  noSnapshotNotice:
    "لا توجد لقطة من ERPNext لهذا الفرع بعد. المخزون غير معروف: وهذا لا يعني عدم وجود فروق.",
  noMappingNotice:
    "لا يوجد ربط بين هذا الفرع ومستودع في ERPNext، فلا توجد لقطة. المخزون غير معروف: وهذا لا يعني عدم وجود فروق.",
  staleNotice: (age) => `هذه اللقطة أقدم من ${age}. قد لا تكون الأصناف أدناه دون الصفر الآن.`,
  warehouse: "مستودع ERPNext",
  recordedAt: "وقت التسجيل",
  entryCount: "عدد السجلات المُبلَّغ عنها",
  requestedAt: (time) => `طُلبت لقطة عند ${time} وننتظر الموصّل.`,
  overdue: "لم يصل رد على الطلب منذ مدة. قد يكون الموصّل متوقفاً أو ربط المستودع خاطئاً.",
  overdueWithPrevious: "لم يصل رد على الطلب منذ مدة. اللقطة أعلاه ما زالت السابقة.",
  requestFresh: "اطلب لقطة جديدة",
  requesting: "جارٍ الطلب…",
  blockedNoMapping: "لا يوجد ربط بمستودع لهذا الفرع، فلا يمكن طلب لقطة.",
  blockedPending: "هناك طلب لقطة قائم لهذا الفرع.",
  outcomeNotFound: "هذا الفرع خارج صلاحياتك، فلم يُطلب شيء.",
  outcomeKeyConflict: "تعذّر إكمال الطلب. حاول مرة أخرى.",
  outcomeError: "فشل الطلب. حاول بعد لحظات.",
  snapshotChanged: "وصلت لقطة أحدث أثناء القراءة، فأُعيد تحميل القائمة.",
  itemsTitle: "أصناف دون الصفر في ERPNext",
  noNegativeItems: "لا صنف دون الصفر في هذه اللقطة.",
  erpItem: "صنف ERPNext",
  quantity: "الكمية",
  unit: "الوحدة",
  notMapped: "غير مرتبط بصنف",
  storeNotFoundTitle: "الفرع غير موجود",
  storeNotFoundBody: "هذا الفرع خارج نطاقك أو غير موجود.",
  countsOff: "جلسات الجرد متوقفة",
  countsOn: "جلسات الجرد تعمل",
  changedAt: (time) => `آخر تغيير ${time}`,
  onOffOnly:
    "يمكنك أن ترى هل جلسات الجرد تعمل. الإعداد وما يعتمد عليه للمالك ومدير المؤسسة بصلاحية كل الفروع.",
  stopsTitle: (n) => `${n} من الأمور تمنع تشغيل جلسات الجرد`,
  stopsBody: "يوضّح كل أمر أين يُعالَج. حدّث الصفحة بعد المعالجة.",
  readyTitle: "كل ما تعتمد عليه جلسات الجرد جاهز",
  wholeOrg: "المؤسسة كلها",
  deviceWord: "الجهاز",
  warehouseWord: "مستودع ERPNext",
  openSetup: "افتح إعداد جلسات الجرد",
  setupNote: "تشغيل جلسات الجرد أو إيقافها يبقى في الشاشة الحالية.",
  countsByStore: "الجرد حسب الفرع",
  countsByStoreNote: "افتح جرد الفرع في الشاشة الحالية.",
  openCounts: "افتح الجرد",
  noStoresInScope: "لا يوجد فرع في نطاقك.",
  connectorLine: "يحتاج إجراءً على الموصّل",
  blocker: (code, subject) => {
    switch (code) {
      case "store_barrier_unprovable":
        return subject === "warehouse"
          ? "مستودع في ERPNext بلا استيراد مخزون مكتمل"
          : "جهاز لم يُبلغ قط، أو لا يُبلغ عن طابور البيع أو الإلغاء أو المرتجع أو تسلسل الأحداث";
      case "store_warehouse_unmapped":
        return "الفرع بلا ربط نشط بمستودع مخزون في ERPNext";
      case "connector_not_seen":
        return "الموصّل لم يُبلغ";
      case "connector_version_unlisted":
        return "الموصّل لم يُبلغ أنه يقبل ترحيل الجرد";
      case "erp_back_dated_role_unverified":
        return "الموصّل لم يتحقق حديثاً من دور المخزون بتاريخ سابق";
      case "no_live_store":
        return "لا يوجد فرع فعّال للجرد في المؤسسة";
      default:
        return "فحص من فحوص الجاهزية لم ينجح";
    }
  },
  resolveDevice: "افتح الجهاز",
  resolveMappings: "افتح ربط المستودعات",
  resolveConnector: "افتح حالة الاتصال بـERP",
};

const COPY: Record<Locale, StockCopy> = { ar, en };

export function stockCopyFor(locale: Locale): StockCopy {
  return COPY[locale];
}

export function useStockCopy(): StockCopy {
  return stockCopyFor(useLocale());
}
