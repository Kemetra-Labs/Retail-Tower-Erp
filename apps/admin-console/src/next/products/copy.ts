import { type Locale, useLocale } from "@/i18n";

/**
 * RT-1735 the Products workspace's own copy (RT-1734 design, D5: "Enabled / Off", with the note that
 * an enabled product also needs a price). Local to the workspace so the shared catalogs stay
 * untouched; Latin digits in both languages (owner decision 2026-12-05). No API identifier appears
 * in operator-facing text. Native Arabic review by a person is deferred to RT-1727.
 */
export interface ProductsCopy {
  title: string;
  views: string;
  tCatalog: string;
  classic: string;
  linkImport: string;
  tBrands: string;
  tUnmatched: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  noAccessTitle: string;
  noAccessBody: string;
  loadingLabel: string;
  // Filters
  filters: string;
  search: string;
  searchGo: string;
  searchClear: string;
  qTooLong: string;
  status: string;
  statusActive: string;
  statusInactive: string;
  statusRetired: string;
  statusAny: string;
  statusUnknown: string;
  category: string;
  brand: string;
  clear: string;
  clearFilters: string;
  filterIdInvalid: string;
  listsUnavailable: string;
  scope: string;
  // Table
  product: string;
  code: string;
  sku: string;
  barcode: string;
  noCode: string;
  noCategory: string;
  noBrand: string;
  price: string;
  storePrice: string;
  tenantPrice: string;
  noPrice: string;
  notKnown: string;
  availability: string;
  enabled: string;
  off: string;
  enabledNote: string;
  storeValue: string;
  // Paging
  loaded: (n: number) => string;
  moreExist: string;
  endOfList: string;
  uCapped: (n: number) => string;
  loadMore: string;
  loadingMore: string;
  nextFailed: string;
  cursorRejected: string;
  retry: string;
  startAgain: string;
  // States
  emptyTitle: string;
  emptyBody: string;
  filteredEmptyTitle: string;
  filteredEmptyBody: string;
  notAvailableTitle: string;
  notAvailableBody: string;
  sessionTitle: string;
  sessionBody: string;
  rejectedTitle: string;
  rejectedBody: string;
  // Inspector
  inspectorTitle: string;
  close: string;
  openPage: string;
  tax: string;
  tracking: string;
  trackingNone: string;
  trackingBatch: string;
  trackingSerial: string;
  trackingUnknown: string;
  updatedAt: string;
  allStoresNote: string;
  // Product page
  back: string;
  facts: string;
  description: string;
  noDescription: string;
  expiry: string;
  yes: string;
  no: string;
  created: string;
  retiredBanner: string;
  identifiers: string;
  idType: string;
  idValue: string;
  idStore: string;
  tenantWide: string;
  noIdentifiers: string;
  idTypeLabel: (type: string) => string;
  storeValues: string;
  storeValuesNote: string;
  noOverrides: string;
  setsNothing: string;
  field: string;
  storeSets: string;
  tenantHas: string;
  storeLabel: (name: string | null, id: string) => string;
  pageClassic: string;
  editProduct: string;
  retireProduct: string;
  linkStock: (store: string) => string;
  // S2: store values drawer and tracking profile (RT-1740)
  storeValuesOpen: string;
  storeValuesSets: (fields: string[]) => string;
  storeValuesViewOnly: string;
  storeInView: string;
  trackingProfile: string;
  profileState: string;
  profileLocked: string;
  profileOpen: string;
  profileLockedNote: string;
  profileOpenNote: string;
  trackingNotAvailable: string;
  trackingLoading: string;
  pageActions: string;
  editNote: string;
  optional: string;
  cancel: string;
  discardTitle: string;
  discardBody: string;
  discard: string;
  keepEditing: string;
  saved: string;
  retiredToast: string;
  retireStores: string;
  // S3b store values
  orgValue: string;
  taxFollowHint: string;
  followsOrg: string;
  priceNotHere: string;
  changeStore: string;
  setForStore: (store: string) => string;
  chooseStore: string;
  // RT-1742 (S4) Unmatched barcodes
  uNoAccessTitle: string;
  uNoAccessBody: string;
  uFilters: string;
  uSourceGo: string;
  uNoSource: string;
  uEmptyTitle: string;
  uEmptyBody: string;
  uEmptyStatusTitle: string;
  uEmptyStatusBody: string;
  uSelectRow: (value: string) => string;
  uSelectPage: string;
  uSelected: (n: number) => string;
  uClearSelection: string;
  uSelectNote: string;
  uDismissOne: string;
  uDismissTitle: string;
  uBulkTitle: (n: number) => string;
  uConsequence: string;
  uReopenable: string;
  uDismissed: string;
  uLinked: string;
  uReopened: string;
  uReopenScopeHint: string;
  uCreateClassic: string;
  uInspectorTitle: string;
  uSettledElsewhere: string;
  uOutcomes: string;
  uUnanswered: (n: number) => string;
  uGroupStore: (name: string) => string;
  uGroupSource: (name: string) => string;
  // Brands (RT-1743, S5)
  bSearch: string;
  bShown: (shown: number, all: number) => string;
  bNoMatchTitle: string;
  bNoMatchBody: string;
  bEmptyTitle: string;
  bScopeTitle: string;
  bCreated: string;
  bRenamed: string;
  bStale: string;
  bCurrentName: (name: string) => string;
  bNotAvailableBody: string;
  bLoadFailedBody: string;
}

const en: ProductsCopy = {
  title: "Products",
  views: "Products views",
  tCatalog: "Catalog",
  classic: "In the current console",
  linkImport: "Import",
  tBrands: "Brands",
  tUnmatched: "Unmatched barcodes",
  refresh: "Refresh",
  refreshing: "Refreshing",
  updated: (time) => `Updated ${time}`,
  staleBanner: (m) => `These values were read ${m} minutes ago. Refresh to see the latest.`,
  rateLimited: "Too many requests for now. Wait a moment, then try again.",
  noAccessTitle: "You don't have access to Products",
  noAccessBody:
    "Your role can't view the catalog. Ask an owner or an organization admin if you need it.",
  loadingLabel: "Loading products",
  filters: "Filter products",
  search: "Search by name or code",
  searchGo: "Search",
  searchClear: "Clear search",
  qTooLong: "Search text can be at most 100 characters. Shorten it to search.",
  status: "Status",
  statusActive: "Active",
  statusInactive: "Inactive",
  statusRetired: "Retired",
  statusAny: "Any status",
  statusUnknown: "Unrecognised status",
  category: "Category",
  brand: "Brand",
  clear: "Clear",
  clearFilters: "Clear filters",
  filterIdInvalid: "This link has a filter that is not valid. Clear the filters to continue.",
  listsUnavailable:
    "The category or brand list could not be read, so its filter has no choices right now.",
  scope: "Store",
  product: "Product",
  code: "Code",
  sku: "SKU",
  barcode: "Barcode",
  noCode: "No code",
  noCategory: "No category",
  noBrand: "No brand",
  price: "Price",
  storePrice: "Store price",
  tenantPrice: "Organization price",
  noPrice: "No price",
  notKnown: "Not known",
  availability: "Availability",
  enabled: "Enabled",
  off: "Off",
  enabledNote: "Enabled does not by itself mean the till sells it: it also needs a price.",
  storeValue: "Store value",
  loaded: (n) => `${n} loaded`,
  moreExist: "more exist, total not known",
  endOfList: "end of list",
  uCapped: (n) => `showing the first ${n}; more may exist, narrow with the filters`,
  loadMore: "Load more",
  loadingMore: "Loading more",
  nextFailed: "The next products could not be read. The ones above are still shown.",
  cursorRejected: "The list changed while it was being read. Start again from the top.",
  retry: "Try again",
  startAgain: "Start again",
  emptyTitle: "No products yet",
  emptyBody: "Products added in the current console appear here.",
  filteredEmptyTitle: "No products match these filters",
  filteredEmptyBody: "Change or clear the filters to see more.",
  notAvailableTitle: "Not available",
  notAvailableBody: "This can't be shown to you here. It may be outside your access.",
  sessionTitle: "Your session has ended",
  sessionBody: "Sign in again to continue.",
  rejectedTitle: "These filters could not be used",
  rejectedBody: "Clear the filters and try again.",
  inspectorTitle: "Product",
  close: "Close",
  openPage: "Open product page",
  tax: "Tax category",
  tracking: "Tracking",
  trackingNone: "None",
  trackingBatch: "By batch",
  trackingSerial: "By serial number",
  trackingUnknown: "Unrecognised tracking",
  updatedAt: "Last changed",
  allStoresNote: "Choose a store at the top to see that store's price and whether it is enabled.",
  back: "Back to Catalog",
  facts: "Details",
  description: "Description",
  noDescription: "No description",
  expiry: "Expiry date needed",
  yes: "Yes",
  no: "No",
  created: "Created",
  retiredBanner: "This product is retired. It is kept for history and can't be changed or sold.",
  identifiers: "Codes",
  idType: "Type",
  idValue: "Code",
  idStore: "Applies to",
  tenantWide: "All stores",
  noIdentifiers: "This product has no codes.",
  idTypeLabel: (type) => {
    switch (type) {
      case "barcode":
        return "Barcode";
      case "sku":
        return "SKU";
      case "plu":
        return "Quick-sale code (PLU)";
      case "supplier_code":
        return "Supplier code";
      case "external_pos_id":
        return "External till id";
      default:
        return "Unrecognised type";
    }
  },
  storeValues: "Store values",
  storeValuesNote:
    "Each store's own value is shown beside the organization value it replaces, as the store set it. What a till uses is worked out by the server.",
  noOverrides: "No store sets its own values for this product.",
  setsNothing: "This store sets nothing of its own.",
  field: "Value",
  storeSets: "Store sets",
  tenantHas: "Organization",
  storeLabel: (name, id) => name ?? `A store not in your list (…${id.slice(-6)})`,
  pageClassic: "Change it in the current console",
  editProduct: "Edit product",
  retireProduct: "Retire product",
  linkStock: (store) => `Stock in ${store}`,
  storeValuesOpen: "See store values",
  storeValuesSets: (fields) =>
    `Sets its own: ${new Intl.ListFormat("en", { type: "conjunction" }).format(fields)}`,
  storeValuesViewOnly: "View only.",
  storeInView: "Store in view",
  trackingProfile: "Tracking profile",
  profileState: "Profile",
  profileLocked: "Locked",
  profileOpen: "Can still change",
  profileLockedNote:
    "Locked because the product has stock movements or sales. Its tracking and expiry rule can no longer change.",
  profileOpenNote:
    "Its tracking and expiry rule can change until the product's first stock movement or sale.",
  trackingNotAvailable: "The tracking profile is not available.",
  trackingLoading: "Loading the tracking profile",
  pageActions: "Product actions",
  editNote: "Only what you change is saved. Prices and store values are not changed here.",
  optional: "optional",
  cancel: "Cancel",
  discardTitle: "Discard your changes?",
  discardBody: "What you typed in this form will be lost.",
  discard: "Discard",
  keepEditing: "Keep editing",
  saved: "Changes saved",
  retiredToast: "Product retired",
  retireStores: "Its store values stay as they are.",
  orgValue: "Organization value",
  taxFollowHint: "Leave empty to follow the organization.",
  followsOrg: "Follows the organization",
  priceNotHere: "The store price is not changed here.",
  changeStore: "Change",
  setForStore: (store) => `Set values for ${store}`,
  chooseStore: "Choose a store at the top of the page to set its values.",
  uNoAccessTitle: "Unmatched barcodes are not available",
  uNoAccessBody:
    "Owners, organization admins and store managers review barcodes that were sold but are not in the catalog.",
  uFilters: "Unmatched barcode filters",
  uSourceGo: "Apply",
  uNoSource: "No source system",
  uEmptyTitle: "No unmatched barcodes",
  uEmptyBody: "No barcodes are waiting for review in this scope.",
  uEmptyStatusTitle: "Nothing with this status",
  uEmptyStatusBody: "Choose another status, or clear the filters.",
  uSelectRow: (value) => `Select \u2068${value}\u2069`,
  uSelectPage: "Select every loaded row",
  uSelected: (n) => `${n} selected`,
  uClearSelection: "Clear selection",
  uSelectNote: "Only loaded rows can be selected. Loading more clears the selection.",
  uDismissOne: "Dismiss",
  uDismissTitle: "Dismiss this barcode?",
  uBulkTitle: (n) => (n === 1 ? "Dismiss 1 barcode?" : `Dismiss ${n} barcodes?`),
  uConsequence:
    "It leaves the review queue. If the same barcode is sold again, a new pending entry opens.",
  uReopenable: "A dismissed entry can be reopened later.",
  uDismissed: "Barcode dismissed",
  uLinked: "Barcode linked to the product",
  uReopened: "A new pending entry was opened",
  uReopenScopeHint: "To reopen, switch the scope at the top of the page to All stores.",
  uCreateClassic: "Create a product from it in the current console",
  uInspectorTitle: "Unmatched barcode",
  uSettledElsewhere:
    "This entry was settled elsewhere, so nothing changed. Its current state is shown.",
  uOutcomes: "Result",
  uUnanswered: (n) =>
    n === 1
      ? "1 item got no answer from the server; refresh to see its state."
      : `${n} items got no answer from the server; refresh to see their state.`,
  uGroupStore: (name) => `Store: \u2068${name}\u2069`,
  uGroupSource: (name) => `Source system: \u2068${name}\u2069`,
  bSearch: "Find a brand",
  bShown: (shown, all) => `Showing ${shown} of ${all} brands`,
  bNoMatchTitle: "No brand matches",
  bNoMatchBody: "Check the spelling, or clear the search.",
  bEmptyTitle: "No brands yet",
  bScopeTitle: "Choose an organization",
  bCreated: "Brand added",
  bRenamed: "Brand renamed",
  bStale:
    "Someone changed this brand while you were editing. The current name is shown below and your text is kept. Save again to apply it.",
  bCurrentName: (name) => `Current name: \u2068${name}\u2069`,
  bNotAvailableBody: "This brand is not in the list. It may have been renamed or never existed.",
  bLoadFailedBody: "The brand list could not be read, so this brand cannot be shown. Try again.",
};

const ar: ProductsCopy = {
  title: "الأصناف",
  views: "عروض الأصناف",
  tCatalog: "الكتالوج",
  classic: "في الواجهة الحالية",
  linkImport: "الاستيراد",
  tBrands: "العلامات التجارية",
  tUnmatched: "باركودات غير معروفة",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه القيم منذ ${m} دقيقة. حدّث الصفحة لترى الأحدث.`,
  rateLimited: "طلبات كثيرة الآن. انتظر قليلاً ثم حاول مرة أخرى.",
  noAccessTitle: "لا تملك صلاحية الأصناف",
  noAccessBody: "دورك لا يسمح بعرض الكتالوج. اطلبها من المالك أو مسؤول المؤسسة إن احتجت إليها.",
  loadingLabel: "جارٍ تحميل الأصناف",
  filters: "تصفية الأصناف",
  search: "ابحث بالاسم أو الرمز",
  searchGo: "بحث",
  searchClear: "مسح البحث",
  qTooLong: "نص البحث 100 حرف كحد أقصى. اختصره لتبحث.",
  status: "الحالة",
  statusActive: "نشط",
  statusInactive: "غير نشط",
  statusRetired: "أُخرج من الكتالوج",
  statusAny: "أي حالة",
  statusUnknown: "حالة غير مدعومة",
  category: "الفئة",
  brand: "العلامة التجارية",
  clear: "مسح",
  clearFilters: "مسح عوامل التصفية",
  filterIdInvalid: "في هذا الرابط عامل تصفية غير صالح. امسح عوامل التصفية للمتابعة.",
  listsUnavailable: "تعذّرت قراءة قائمة الفئات أو العلامات، فلا خيارات لتصفيتها الآن.",
  scope: "الفرع",
  product: "الصنف",
  code: "الرمز",
  sku: "SKU",
  barcode: "الباركود",
  noCode: "بلا رمز",
  noCategory: "بلا فئة",
  noBrand: "بلا علامة",
  price: "السعر",
  storePrice: "سعر الفرع",
  tenantPrice: "سعر المؤسسة",
  noPrice: "بلا سعر",
  notKnown: "غير معروف",
  availability: "التوفر في الفرع",
  enabled: "مفعّل",
  off: "متوقف",
  enabledNote: "التفعيل وحده لا يعني أن الكاشير يبيعه: يحتاج أيضاً إلى سعر.",
  storeValue: "قيمة الفرع",
  loaded: (n) => `تم تحميل ${n}`,
  moreExist: "يوجد المزيد، والعدد الكلي غير معروف",
  endOfList: "نهاية القائمة",
  uCapped: (n) => `يُعرض أول ${n}؛ قد يوجد المزيد، ضيّق النتائج بالمرشحات`,
  loadMore: "تحميل المزيد",
  loadingMore: "جارٍ تحميل المزيد",
  nextFailed: "تعذّرت قراءة الأصناف التالية. ما زالت الأصناف أعلاه معروضة.",
  cursorRejected: "تغيّرت القائمة أثناء قراءتها. ابدأ من جديد من الأعلى.",
  retry: "حاول مرة أخرى",
  startAgain: "ابدأ من جديد",
  emptyTitle: "لا توجد أصناف بعد",
  emptyBody: "الأصناف التي تُضاف في الواجهة الحالية تظهر هنا.",
  filteredEmptyTitle: "لا أصناف تطابق عوامل التصفية",
  filteredEmptyBody: "غيّر عوامل التصفية أو امسحها لترى المزيد.",
  notAvailableTitle: "غير متاح",
  notAvailableBody: "لا يمكن عرض هذا لك هنا. قد يكون خارج صلاحياتك.",
  sessionTitle: "انتهت جلستك",
  sessionBody: "سجّل الدخول مرة أخرى للمتابعة.",
  rejectedTitle: "تعذّر استخدام عوامل التصفية هذه",
  rejectedBody: "امسح عوامل التصفية وحاول مرة أخرى.",
  inspectorTitle: "الصنف",
  close: "إغلاق",
  openPage: "افتح صفحة الصنف",
  tax: "فئة الضريبة",
  tracking: "التتبع",
  trackingNone: "بلا تتبع",
  trackingBatch: "بالتشغيلة",
  trackingSerial: "بالرقم المسلسل",
  trackingUnknown: "تتبع غير مدعوم",
  updatedAt: "آخر تغيير",
  allStoresNote: "اختر فرعاً من الأعلى لترى سعره وهل الصنف مفعّل فيه.",
  back: "العودة إلى الكتالوج",
  facts: "التفاصيل",
  description: "الوصف",
  noDescription: "بلا وصف",
  expiry: "يحتاج تاريخ صلاحية",
  yes: "نعم",
  no: "لا",
  created: "أُنشئ",
  retiredBanner: "أُخرج هذا الصنف من الكتالوج. يبقى للسجل، ولا يمكن تغييره أو بيعه.",
  identifiers: "الرموز",
  idType: "النوع",
  idValue: "الرمز",
  idStore: "ينطبق على",
  tenantWide: "كل الفروع",
  noIdentifiers: "لا رموز لهذا الصنف.",
  idTypeLabel: (type) => {
    switch (type) {
      case "barcode":
        return "الباركود";
      case "sku":
        return "SKU";
      case "plu":
        return "رمز البيع السريع";
      case "supplier_code":
        return "رمز المورّد";
      case "external_pos_id":
        return "معرّف كاشير خارجي";
      default:
        return "نوع غير مدعوم";
    }
  },
  storeValues: "قيم الفروع",
  storeValuesNote:
    "قيمة كل فرع معروضة كما ضبطها الفرع بجانب قيمة المؤسسة التي تحلّ محلها. ما يستخدمه الكاشير يحدده الخادم.",
  noOverrides: "لا يضبط أي فرع قيماً خاصة به لهذا الصنف.",
  setsNothing: "هذا الفرع لا يضبط شيئاً خاصاً به.",
  field: "القيمة",
  storeSets: "يضبط الفرع",
  tenantHas: "المؤسسة",
  storeLabel: (name, id) => name ?? `فرع ليس في قائمتك (…${id.slice(-6)})`,
  pageClassic: "غيّره في الواجهة الحالية",
  editProduct: "تعديل الصنف",
  retireProduct: "إخراج الصنف من الكتالوج",
  linkStock: (store) => `المخزون في ${store}`,
  storeValuesOpen: "عرض قيم الفروع",
  storeValuesSets: (fields) =>
    `يضبط قيمه الخاصة: ${new Intl.ListFormat("ar", { type: "conjunction" }).format(fields)}`,
  storeValuesViewOnly: "للعرض فقط.",
  storeInView: "الفرع المعروض",
  trackingProfile: "ملف التتبع",
  profileState: "الملف",
  profileLocked: "مقفل",
  profileOpen: "يمكن تغييره",
  profileLockedNote:
    "مقفل لأن للصنف حركات مخزون أو مبيعات. لم يعد ممكناً تغيير التتبع أو اشتراط تاريخ الصلاحية.",
  profileOpenNote: "يمكن تغيير التتبع واشتراط تاريخ الصلاحية حتى أول حركة مخزون أو بيع للصنف.",
  trackingNotAvailable: "ملف التتبع غير متاح.",
  trackingLoading: "جارٍ تحميل ملف التتبع",
  pageActions: "إجراءات الصنف",
  editNote: "يُحفظ ما تغيّره فقط. لا تتغير الأسعار ولا قيم الفروع هنا.",
  optional: "اختياري",
  cancel: "إلغاء",
  discardTitle: "تجاهل التغييرات؟",
  discardBody: "سيُفقد ما كتبته في هذا النموذج.",
  discard: "تجاهل",
  keepEditing: "متابعة التعديل",
  saved: "تم حفظ التغييرات",
  retiredToast: "أُخرج الصنف من الكتالوج",
  retireStores: "تبقى قيم الفروع كما هي.",
  orgValue: "قيمة المؤسسة",
  taxFollowHint: "اتركه فارغاً ليتبع المؤسسة.",
  followsOrg: "يتبع المؤسسة",
  priceNotHere: "لا يُغيَّر سعر الفرع هنا.",
  changeStore: "تغيير",
  setForStore: (store) => `تعيين قيم ${store}`,
  chooseStore: "اختر فرعاً من أعلى الصفحة لتعيين قيمه.",
  uNoAccessTitle: "الباركودات غير المعروفة غير متاحة",
  uNoAccessBody:
    "يراجع المالكون ومديرو المؤسسة ومديرو الفروع الباركودات التي بيعت وليست في الكتالوج.",
  uFilters: "عوامل تصفية الباركودات غير المعروفة",
  uSourceGo: "تطبيق",
  uNoSource: "بلا نظام مصدر",
  uEmptyTitle: "لا توجد باركودات غير معروفة",
  uEmptyBody: "لا توجد باركودات بانتظار المراجعة في هذا النطاق.",
  uEmptyStatusTitle: "لا شيء بهذه الحالة",
  uEmptyStatusBody: "اختر حالة أخرى أو امسح عوامل التصفية.",
  uSelectRow: (value) => `تحديد \u2068${value}\u2069`,
  uSelectPage: "تحديد كل الصفوف المحمّلة",
  uSelected: (n) => `${n} محدد`,
  uClearSelection: "مسح التحديد",
  uSelectNote: "تُحدَّد الصفوف المحمّلة فقط. تحميل المزيد يمسح التحديد.",
  uDismissOne: "تجاهل",
  uDismissTitle: "تجاهل هذا الباركود؟",
  uBulkTitle: (n) => (n === 1 ? "تجاهل باركود واحد؟" : `تجاهل ${n} باركود؟`),
  uConsequence:
    "يخرج من قائمة المراجعة. إذا بيع الباركود نفسه مرة أخرى يُفتح إدخال جديد قيد المراجعة.",
  uReopenable: "يمكن إعادة فتح الإدخال المتجاهَل لاحقاً.",
  uDismissed: "تم تجاهل الباركود",
  uLinked: "رُبط الباركود بالصنف",
  uReopened: "فُتح إدخال جديد قيد المراجعة",
  uReopenScopeHint: "لإعادة الفتح، غيّر النطاق في أعلى الصفحة إلى كل الفروع.",
  uCreateClassic: "أنشئ صنفاً منه في الواجهة الحالية",
  uInspectorTitle: "باركود غير معروف",
  uSettledElsewhere: "سُوّي هذا الإدخال من مكان آخر، فلم يتغير شيء. تظهر حالته الحالية.",
  uOutcomes: "النتيجة",
  uUnanswered: (n) => `لم يرد الخادم بحالة ${n} من العناصر؛ حدّث القائمة لمعرفة حالتها.`,
  uGroupStore: (name) => `الفرع: \u2068${name}\u2069`,
  uGroupSource: (name) => `نظام المصدر: \u2068${name}\u2069`,
  bSearch: "ابحث عن علامة تجارية",
  bShown: (shown, all) => `تظهر ${shown} من ${all} علامة تجارية`,
  bNoMatchTitle: "لا توجد علامة مطابقة",
  bNoMatchBody: "راجع الكتابة أو امسح البحث.",
  bEmptyTitle: "لا توجد علامات تجارية بعد",
  bScopeTitle: "اختر مؤسسة",
  bCreated: "أُضيفت العلامة التجارية",
  bRenamed: "تغيّر اسم العلامة التجارية",
  bStale:
    "غيّر شخص آخر هذه العلامة أثناء التعديل. يظهر الاسم الحالي أدناه وما كتبته محفوظ. احفظ مرة أخرى لتطبيقه.",
  bCurrentName: (name) => `الاسم الحالي: \u2068${name}\u2069`,
  bNotAvailableBody: "هذه العلامة ليست في القائمة. ربما تغيّر اسمها أو لم تكن موجودة.",
  bLoadFailedBody: "تعذّرت قراءة قائمة العلامات التجارية، فلا يمكن عرض هذه العلامة. حاول مرة أخرى.",
};

const COPY: Record<Locale, ProductsCopy> = { ar, en };

export function productsCopyFor(locale: Locale): ProductsCopy {
  return COPY[locale];
}

export function useProductsCopy(): ProductsCopy {
  return productsCopyFor(useLocale());
}

/** A product status by its code; an unrecognised one is said so, never shown as Active. */
export function statusLabel(c: ProductsCopy, status: string): string {
  switch (status) {
    case "active":
      return c.statusActive;
    case "inactive":
      return c.statusInactive;
    case "retired":
      return c.statusRetired;
    default:
      return c.statusUnknown;
  }
}

export function trackingLabel(c: ProductsCopy, mode: string): string {
  switch (mode) {
    case "none":
      return c.trackingNone;
    case "batch":
      return c.trackingBatch;
    case "serial":
      return c.trackingSerial;
    default:
      return c.trackingUnknown;
  }
}
