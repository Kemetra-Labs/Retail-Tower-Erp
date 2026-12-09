import { type Locale, useLocale } from "@/i18n";
import type { Age, BulkSummary, UnmatchedSort, UnmatchedStatus } from "./unmatchedLogic";

/**
 * RT-1742 (S4) the Unmatched barcodes view's own words. The write refusals reuse the shared
 * unknown-items catalog keys (the classic and VNext screens say the same thing); everything else is
 * here, so the shared catalogs stay untouched. Latin digits in both languages (owner decision
 * 2026-12-05). Native Arabic review by a person is deferred to RT-1727.
 */
export interface UnmatchedCopy {
  tab: string;
  title: string;
  lead: string;
  noAccessTitle: string;
  noAccessBody: string;
  // Filters
  filters: string;
  status: string;
  statusLabel: Record<UnmatchedStatus, string>;
  source: string;
  sourceGo: string;
  sourceClear: string;
  sort: string;
  sortLabel: Record<UnmatchedSort, string>;
  group: string;
  groupStore: string;
  groupSource: string;
  clear: string;
  clearFilters: string;
  // Table
  identifier: string;
  type: string;
  store: string;
  sourceSystem: string;
  age: string;
  noSource: string;
  unknownStore: string;
  age_: (age: Age | null) => string;
  groupHead: (label: string) => string;
  loaded: (n: number) => string;
  endOfList: string;
  moreExist: string;
  loadMore: string;
  loadingMore: string;
  nextFailed: string;
  retry: string;
  emptyTitle: string;
  emptyBody: string;
  filteredEmptyTitle: string;
  filteredEmptyBody: string;
  failedTitle: string;
  // Selection and bulk dismiss
  select: (identifier: string) => string;
  selectAll: string;
  selected: (n: number) => string;
  bulkDismiss: string;
  clearSelection: string;
  overLimit: (max: number) => string;
  bulkTitle: (n: number) => string;
  bulkBody: string;
  bulkConfirm: string;
  bulkResult: (s: BulkSummary) => string;
  // Inspector
  inspectorTitle: string;
  close: string;
  encounteredAt: string;
  resolvedAt: string;
  resolution: string;
  resolvedProduct: string;
  openProduct: string;
  productHidden: string;
  itemLoading: string;
  listLoading: string;
  // Actions
  link: string;
  linkTitle: string;
  linkLead: string;
  pickerSearch: string;
  pickerGo: string;
  pickerEmpty: string;
  pickerMore: string;
  pickerLoading: string;
  pickerChosen: (name: string) => string;
  linkConfirm: string;
  linked: string;
  dismiss: string;
  dismissTitle: string;
  dismissBody: string;
  dismissConfirm: string;
  dismissed: string;
  reopen: string;
  reopenHint: string;
  reopened: string;
  reopenAllStores: string;
  create: string;
  createHint: string;
  cancel: string;
  resolvedMeanwhile: string;
}

const AGE_EN = (age: Age | null): string => {
  if (!age) return "—";
  if (age.unit === "now") return "just now";
  if (age.unit === "min") return `${age.n} min ago`;
  if (age.unit === "h") return `${age.n} h ago`;
  return age.n === 1 ? "1 day ago" : `${age.n} days ago`;
};

const AGE_AR = (age: Age | null): string => {
  if (!age) return "—";
  if (age.unit === "now") return "الآن";
  if (age.unit === "min") return `منذ ${age.n} د`;
  if (age.unit === "h") return `منذ ${age.n} س`;
  if (age.n === 1) return "منذ يوم";
  if (age.n === 2) return "منذ يومين";
  return age.n <= 10 ? `منذ ${age.n} أيام` : `منذ ${age.n} يوماً`;
};

const en: UnmatchedCopy = {
  tab: "Unmatched barcodes",
  title: "Unmatched barcodes",
  lead: "Codes sold or scanned at a till that the catalog does not know. Link each one to a product, or dismiss it.",
  noAccessTitle: "You can't open unmatched barcodes",
  noAccessBody:
    "Owners, tenant admins and store managers review unmatched barcodes. Ask one of them if you need this.",
  filters: "Unmatched barcode filters",
  status: "Status",
  statusLabel: { pending: "To review", dismissed: "Dismissed", resolved: "Resolved" },
  source: "Source system",
  sourceGo: "Apply",
  sourceClear: "Clear source",
  sort: "Sort",
  sortLabel: { age_desc: "Newest first", age_asc: "Oldest first", store: "By store" },
  group: "Group by",
  groupStore: "Store",
  groupSource: "Source system",
  clear: "Clear",
  clearFilters: "Clear filters",
  identifier: "Code",
  type: "Type",
  store: "Store",
  sourceSystem: "Source",
  age: "First seen",
  noSource: "Not given",
  unknownStore: "Store not in your list",
  age_: AGE_EN,
  groupHead: (label) => `Group: ${label}`,
  loaded: (n) => (n === 1 ? "1 shown" : `${n} shown`),
  endOfList: "end of the list",
  moreExist: "more exist",
  loadMore: "Load more",
  loadingMore: "Loading more…",
  nextFailed: "The next page did not load.",
  retry: "Try again",
  emptyTitle: "Nothing to review",
  emptyBody: "Every code sold in this scope is in the catalog.",
  filteredEmptyTitle: "No codes match these filters",
  filteredEmptyBody: "Change or clear the filters.",
  failedTitle: "The list did not load",
  select: (identifier) => `Select ${identifier}`,
  selectAll: "Select every shown code",
  selected: (n) => (n === 1 ? "1 selected" : `${n} selected`),
  bulkDismiss: "Dismiss selected",
  clearSelection: "Clear selection",
  overLimit: (max) => `You can dismiss at most ${max} codes at a time. Select fewer.`,
  bulkTitle: (n) => (n === 1 ? "Dismiss 1 code?" : `Dismiss ${n} codes?`),
  bulkBody:
    "They leave the review list. A new sale of the same code opens a fresh entry to review.",
  bulkConfirm: "Dismiss",
  bulkResult: (s) =>
    [
      s.dismissed === 1 ? "1 dismissed" : `${s.dismissed} dismissed`,
      s.alreadyHandled > 0 ? `${s.alreadyHandled} already handled` : null,
      s.notFound > 0 ? `${s.notFound} no longer available` : null,
      s.noAnswer > 0 ? `${s.noAnswer} without an answer: refresh to see them` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  inspectorTitle: "Unmatched code",
  close: "Close",
  encounteredAt: "First seen",
  resolvedAt: "Resolved at",
  resolution: "Outcome",
  resolvedProduct: "Product",
  openProduct: "Open the product",
  productHidden: "Not shown at store scope",
  itemLoading: "Loading the code…",
  listLoading: "Loading unmatched barcodes…",
  link: "Link to a product",
  linkTitle: "Link to a product",
  linkLead: "Choose the product this code belongs to. Nothing changes until you confirm.",
  pickerSearch: "Search active products",
  pickerGo: "Search",
  pickerEmpty: "No active product matches.",
  pickerMore: "More products match. Search to narrow the list.",
  pickerLoading: "Loading products…",
  pickerChosen: (name) => `Chosen: ${name}`,
  linkConfirm: "Link",
  linked: "Code linked to the product.",
  dismiss: "Dismiss",
  dismissTitle: "Dismiss this code?",
  dismissBody:
    "It leaves the review list. A new sale of the same code opens a fresh entry to review.",
  dismissConfirm: "Dismiss",
  dismissed: "Code dismissed.",
  reopen: "Reopen",
  reopenHint: "Opens a new entry to review. This dismissed entry stays as it is.",
  reopened: "A new entry to review was opened.",
  reopenAllStores: "A store is selected: switch to All stores, then try again.",
  create: "Create a product in the current console",
  createHint:
    "Creating a product from a code stays in the current console for now. Find this code in its list there.",
  cancel: "Cancel",
  resolvedMeanwhile: "This code was handled meanwhile. Its current state is shown.",
};

const ar: UnmatchedCopy = {
  tab: "باركودات غير مطابقة",
  title: "باركودات غير مطابقة",
  lead: "رموز بيعت أو مُسحت في نقطة البيع ولا يعرفها الكتالوج. اربط كل رمز بمنتج أو تجاهله.",
  noAccessTitle: "لا يمكنك فتح الباركودات غير المطابقة",
  noAccessBody: "يراجعها المالك ومدير المؤسسة ومدير الفرع. اطلب من أحدهم إن احتجت ذلك.",
  filters: "فلاتر الباركودات غير المطابقة",
  status: "الحالة",
  statusLabel: { pending: "للمراجعة", dismissed: "متجاهَلة", resolved: "محلولة" },
  source: "نظام المصدر",
  sourceGo: "تطبيق",
  sourceClear: "مسح المصدر",
  sort: "الترتيب",
  sortLabel: { age_desc: "الأحدث أولاً", age_asc: "الأقدم أولاً", store: "حسب الفرع" },
  group: "التجميع",
  groupStore: "الفرع",
  groupSource: "نظام المصدر",
  clear: "مسح",
  clearFilters: "مسح الفلاتر",
  identifier: "الرمز",
  type: "النوع",
  store: "الفرع",
  sourceSystem: "المصدر",
  age: "أول ظهور",
  noSource: "غير محدد",
  unknownStore: "فرع ليس في قائمتك",
  age_: AGE_AR,
  groupHead: (label) => `مجموعة: ${label}`,
  loaded: (n) => `المعروض ${n}`,
  endOfList: "نهاية القائمة",
  moreExist: "يوجد المزيد",
  loadMore: "عرض المزيد",
  loadingMore: "جارٍ التحميل…",
  nextFailed: "لم تُحمَّل الصفحة التالية.",
  retry: "إعادة المحاولة",
  emptyTitle: "لا شيء للمراجعة",
  emptyBody: "كل رمز بيع في هذا النطاق موجود في الكتالوج.",
  filteredEmptyTitle: "لا رموز تطابق هذه الفلاتر",
  filteredEmptyBody: "غيّر الفلاتر أو امسحها.",
  failedTitle: "لم تُحمَّل القائمة",
  select: (identifier) => `تحديد ${identifier}`,
  selectAll: "تحديد كل الرموز المعروضة",
  selected: (n) => `المحدد ${n}`,
  bulkDismiss: "تجاهل المحدد",
  clearSelection: "مسح التحديد",
  overLimit: (max) => `يمكنك تجاهل ${max} رمزاً على الأكثر في المرة. حدّد عدداً أقل.`,
  bulkTitle: (n) => `تجاهل ${n} من الرموز؟`,
  bulkBody: "تخرج من قائمة المراجعة. بيع جديد للرمز نفسه يفتح إدخالاً جديداً للمراجعة.",
  bulkConfirm: "تجاهل",
  bulkResult: (s) =>
    [
      `تم تجاهل ${s.dismissed}`,
      s.alreadyHandled > 0 ? `${s.alreadyHandled} عولجت من قبل` : null,
      s.notFound > 0 ? `${s.notFound} لم تعد متاحة` : null,
      s.noAnswer > 0 ? `${s.noAnswer} بلا رد: حدّث الصفحة لرؤيتها` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  inspectorTitle: "رمز غير مطابق",
  close: "إغلاق",
  encounteredAt: "أول ظهور",
  resolvedAt: "وقت الحل",
  resolution: "النتيجة",
  resolvedProduct: "المنتج",
  openProduct: "فتح المنتج",
  productHidden: "لا يظهر على مستوى الفرع",
  itemLoading: "جارٍ تحميل الرمز…",
  listLoading: "جارٍ تحميل الباركودات غير المطابقة…",
  link: "ربط بمنتج",
  linkTitle: "ربط بمنتج",
  linkLead: "اختر المنتج الذي يخصه هذا الرمز. لا يتغير شيء حتى تؤكد.",
  pickerSearch: "ابحث في المنتجات النشطة",
  pickerGo: "بحث",
  pickerEmpty: "لا يوجد منتج نشط مطابق.",
  pickerMore: "توجد منتجات أخرى مطابقة. ابحث لتضييق القائمة.",
  pickerLoading: "جارٍ تحميل المنتجات…",
  pickerChosen: (name) => `المختار: ${name}`,
  linkConfirm: "ربط",
  linked: "رُبط الرمز بالمنتج.",
  dismiss: "تجاهل",
  dismissTitle: "تجاهل هذا الرمز؟",
  dismissBody: "يخرج من قائمة المراجعة. بيع جديد للرمز نفسه يفتح إدخالاً جديداً للمراجعة.",
  dismissConfirm: "تجاهل",
  dismissed: "تم تجاهل الرمز.",
  reopen: "إعادة فتح",
  reopenHint: "يفتح إدخالاً جديداً للمراجعة. يبقى هذا الإدخال المتجاهَل كما هو.",
  reopened: "فُتح إدخال جديد للمراجعة.",
  reopenAllStores: "يوجد فرع محدد: انتقل إلى كل الفروع ثم أعد المحاولة.",
  create: "إنشاء منتج في الواجهة الحالية",
  createHint: "إنشاء منتج من رمز يبقى في الواجهة الحالية حالياً. ابحث عن هذا الرمز في قائمتها.",
  cancel: "إلغاء",
  resolvedMeanwhile: "عولج هذا الرمز في الأثناء. تظهر حالته الحالية.",
};

const COPY: Record<Locale, UnmatchedCopy> = { ar, en };

export function unmatchedCopyFor(locale: Locale): UnmatchedCopy {
  return COPY[locale];
}

export function useUnmatchedCopy(): UnmatchedCopy {
  return unmatchedCopyFor(useLocale());
}
