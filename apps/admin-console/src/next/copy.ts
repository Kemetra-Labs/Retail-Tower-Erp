import { type Locale, useLocale } from "@/i18n";
import { arForm } from "./arabicCount";

/**
 * RT-1717: the shell's own copy (RT-1716 Concept D v2). Kept beside the VNext code so the shared
 * catalogs (src/i18n/messages) stay untouched; each workspace issue moves its own strings into the
 * catalogs when it lands. Digits are Latin in both languages (owner decision 2026-12-05).
 */
export interface Copy {
  skip: string;
  workspaces: string;
  navigation: string;
  today: string;
  sales: string;
  products: string;
  stock: string;
  books: string;
  stores: string;
  insights: string;
  organization: string;
  groupDaily: string;
  groupOversee: string;
  groupRun: string;
  collapse: string;
  expand: string;
  more: string;
  /** The Ask button, and the name of the button and its sheet (RTV-78). */
  ask: string;
  askQuestion: string;
  close: string;
  search: string;
  searchPlaceholder: string;
  searchEmpty: string;
  searchGo: string;
  cmdQuick: string;
  cmdSpaces: string;
  cmdScreens: string;
  searchHint: string;
  searchOpen: string;
  searchEsc: string;
  allStores: string;
  myStores: string;
  /** "N stores", with the Arabic count form. */
  storesCount: (n: number) => string;
  scopeTitle: string;
  scopeFind: string;
  scopeLoading: string;
  scopeFailed: string;
  scopeNoStores: string;
  scopeRetry: string;
  scopeFoot: string;
  scopeNow: string;
  scopeChangeFailed: string;
  showing: string;
  switchOrg: string;
  account: string;
  language: string;
  theme: string;
  light: string;
  dark: string;
  density: string;
  comfy: string;
  compact: string;
  myAccount: string;
  signOut: string;
  openClassic: string;
  previewTitle: string;
  previewBody: string;
  previewBadge: string;
  classicLink: string;
  notBuilt: string;
  foundation: string;
  foundationSub: string;
  support: string;
  decisions: string;
  loading: string;
  retry: string;
  cancel: string;
  confirm: string;
  undo: string;
  noAccessTitle: string;
  noAccessBody: string;
  orgLabel: string;
  gButtons: string;
  gStatus: string;
  gFields: string;
  gOverlays: string;
  gStates: string;
  sPrimary: string;
  sSecondary: string;
  sQuiet: string;
  sText: string;
  sDanger: string;
  sDisabled: string;
  sPillOk: string;
  sPillWarn: string;
  sPillCrit: string;
  sPillUnknown: string;
  sFieldLabel: string;
  sFieldHelp: string;
  sFieldError: string;
  sOpenDialog: string;
  sDialogTitle: string;
  sDialogBody: string;
  sEmptyTitle: string;
  sEmptyBody: string;
  sErrorTitle: string;
  sErrorBody: string;
  gTables: string;
  gFilters: string;
  filtersLabel: string;
  scopeWord: string;
  tblCaption: string;
  tblLoading: string;
  colReceipt: string;
  colStore: string;
  colPosting: string;
  colPayment: string;
  colTotal: string;
  unitEgp: string;
  sNasr: string;
  sMaadi: string;
  sortBy: string;
  searchReceipts: string;
  fPosting: string;
  fPayment: string;
  optCash: string;
  optCard: string;
  clearFilters: string;
  clearOne: string;
  noMatchTitle: string;
  noMatchBody: string;
  totalLabel: string;
  openRow: string;
}

const ar: Copy = {
  skip: "تخطَّ إلى المحتوى",
  workspaces: "المساحات",
  navigation: "التنقل",
  today: "اليوم",
  sales: "المبيعات والنقدية",
  products: "الأصناف",
  stock: "المخزون",
  books: "الحسابات",
  stores: "المتاجر والفريق",
  insights: "التقارير",
  organization: "إعدادات المؤسسة",
  groupDaily: "التشغيل",
  groupOversee: "المتابعة",
  groupRun: "الإدارة",
  collapse: "طيّ القائمة",
  expand: "فتح القائمة",
  more: "المزيد",
  ask: "اسأل",
  askQuestion: "اسأل عن نشاطك",
  close: "إغلاق",
  search: "ابحث عن إيصال أو صنف أو متجر أو شخص",
  searchPlaceholder: "اكتب للبحث أو للانتقال",
  searchEmpty: "لا نتائج مطابقة",
  searchGo: "انتقال",
  cmdQuick: "إجراءات سريعة",
  cmdSpaces: "مساحات العمل",
  cmdScreens: "الشاشات",
  searchHint: "تنقّل",
  searchOpen: "افتح",
  searchEsc: "أغلق",
  allStores: "كل المتاجر",
  myStores: "متاجري",
  storesCount: (n) => {
    const f = arForm(n);
    if (f === 0) return "متجر واحد";
    if (f === 1) return "متجران";
    if (f === 2) return `${n} متاجر`;
    return f === 3 ? `${n} متجرًا` : `${n} متجر`;
  },
  scopeTitle: "اختر نطاق العرض",
  scopeFind: "ابحث عن متجر",
  scopeLoading: "جارٍ تحميل المتاجر…",
  scopeFailed: "تعذّر تحميل المتاجر.",
  scopeNoStores: "لا متاجر متاحة لك في هذه المؤسسة.",
  scopeRetry: "حاول مرة أخرى",
  scopeFoot: "تغيير النطاق يغيّر ما تراه، لا ما تملكه من صلاحيات.",
  scopeNow: "المعروض الآن",
  scopeChangeFailed: "تعذّر تغيير النطاق. لم يتغيّر شيء، حاول مرة أخرى.",
  showing: "المعروض",
  switchOrg: "تبديل المؤسسة",
  account: "الحساب",
  language: "اللغة",
  theme: "المظهر",
  light: "فاتح",
  dark: "داكن",
  density: "الكثافة",
  comfy: "مريحة",
  compact: "مضغوطة",
  myAccount: "حسابي",
  signOut: "تسجيل الخروج",
  openClassic: "افتح الواجهة الكلاسيكية",
  previewTitle: "معاينة الواجهة الجديدة",
  previewBody:
    "تصميم هذه المساحة معتمد، لكنها لم تُبنَ بعد. الهيكل والتنقل والنطاق جاهزون، ويصل المحتوى مع مساحة العمل نفسها.",
  previewBadge: "معاينة للمالك",
  classicLink: "الواجهة الكلاسيكية",
  notBuilt: "لم تُبنَ بعد",
  foundation: "مكتبة المكوّنات",
  foundationSub: "الأزرار والحقول والجداول والنوافذ كما اعتُمدت في Concept D v2.",
  support: "جلسة دعم نشطة",
  decisions: "بانتظار قرارك",
  loading: "جارٍ التحميل…",
  retry: "حاول مرة أخرى",
  cancel: "إلغاء",
  confirm: "تأكيد",
  undo: "تراجع",
  noAccessTitle: "ليست ضمن صلاحياتك",
  noAccessBody: "هذه المساحة غير متاحة لدورك الحالي. اطلبها من المالك إن كنت تحتاجها.",
  orgLabel: "المؤسسة",
  gButtons: "الأزرار",
  gStatus: "شارات الحالة",
  gFields: "الحقول",
  gOverlays: "النوافذ والقوائم",
  gStates: "الحالات الفارغة والخطأ",
  sPrimary: "حفظ التغييرات",
  sSecondary: "تصدير",
  sQuiet: "تجاهل",
  sText: "عرض التفاصيل",
  sDanger: "حذف",
  sDisabled: "غير متاح",
  sPillOk: "مُرحَّل",
  sPillWarn: "قيد الترحيل",
  sPillCrit: "فشل الترحيل",
  sPillUnknown: "غير معروف بعد",
  sFieldLabel: "اسم الصنف",
  sFieldHelp: "كما يظهر على شاشة الكاشير.",
  sFieldError: "هذا الحقل مطلوب.",
  sOpenDialog: "افتح نافذة تأكيد",
  sDialogTitle: "هل تريد المتابعة؟",
  sDialogBody: "هذا مثال لنافذة التأكيد. لا يتغير أي شيء.",
  sEmptyTitle: "لا شيء هنا بعد",
  sEmptyBody: "عندما تتوفر بيانات ستظهر هنا.",
  sErrorTitle: "تعذّر التحميل",
  sErrorBody: "حدث خلل أثناء الاتصال. لم يضِع شيء. حاول مرة أخرى.",
  gTables: "الجداول",
  gFilters: "البحث والفلاتر",
  filtersLabel: "الفلاتر",
  scopeWord: "النطاق",
  tblCaption: "الإيصالات",
  tblLoading: "جارٍ تحميل الإيصالات…",
  colReceipt: "الإيصال",
  colStore: "المتجر",
  colPosting: "الترحيل",
  colPayment: "الدفع",
  colTotal: "الإجمالي",
  unitEgp: "EGP",
  sNasr: "مدينة نصر",
  sMaadi: "المعادي",
  sortBy: "رتّب حسب",
  searchReceipts: "رقم الإيصال أو المبلغ",
  fPosting: "الترحيل",
  fPayment: "الدفع",
  optCash: "نقدًا",
  optCard: "بطاقة",
  clearFilters: "امسح الفلاتر",
  clearOne: "امسح",
  noMatchTitle: "لا إيصالات تطابق هذه الفلاتر",
  noMatchBody: "أزل فلترًا أو غيّر البحث لرؤية الإيصالات.",
  totalLabel: "الإجمالي",
  openRow: "افتح",
};

const en: Copy = {
  skip: "Skip to content",
  workspaces: "Workspaces",
  navigation: "Navigation",
  today: "Today",
  sales: "Sales & cash",
  products: "Products",
  stock: "Stock",
  books: "Books",
  stores: "Stores & team",
  insights: "Insights",
  organization: "Organization",
  groupDaily: "Operate",
  groupOversee: "Oversee",
  groupRun: "Manage",
  collapse: "Collapse menu",
  expand: "Expand menu",
  more: "More",
  ask: "Ask",
  askQuestion: "Ask about your business",
  close: "Close",
  search: "Search receipts, items, stores, people",
  searchPlaceholder: "Type to search or jump",
  searchEmpty: "No matches",
  searchGo: "Go to",
  cmdQuick: "Quick actions",
  cmdSpaces: "Workspaces",
  cmdScreens: "Screens",
  searchHint: "navigate",
  searchOpen: "open",
  searchEsc: "close",
  allStores: "All stores",
  myStores: "My stores",
  storesCount: (n) => (n === 1 ? "1 store" : `${n} stores`),
  scopeTitle: "Choose what you are looking at",
  scopeFind: "Find a store",
  scopeLoading: "Loading stores…",
  scopeFailed: "Stores could not be loaded.",
  scopeNoStores: "No stores are available to you in this organization.",
  scopeRetry: "Try again",
  scopeFoot: "Changing scope changes what you see, not what you are allowed to do.",
  scopeNow: "Now showing",
  scopeChangeFailed: "The scope could not be changed. Nothing changed; try again.",
  showing: "Showing",
  switchOrg: "Switch organization",
  account: "Account",
  language: "Language",
  theme: "Theme",
  light: "Light",
  dark: "Dark",
  density: "Density",
  comfy: "Comfortable",
  compact: "Compact",
  myAccount: "My account",
  signOut: "Sign out",
  openClassic: "Open the classic console",
  previewTitle: "New console preview",
  previewBody:
    "This workspace has an approved design and is not built yet. The frame, navigation and scope are ready; the content arrives with the workspace itself.",
  previewBadge: "Owner preview",
  classicLink: "Classic console",
  notBuilt: "Not built yet",
  foundation: "Component library",
  foundationSub: "Buttons, fields, tables and overlays as approved in Concept D v2.",
  support: "Support session active",
  decisions: "Waiting for your decision",
  loading: "Loading…",
  retry: "Try again",
  cancel: "Cancel",
  confirm: "Confirm",
  undo: "Undo",
  noAccessTitle: "Not part of your access",
  noAccessBody:
    "This workspace is not available for your current role. Ask the organization owner if you need it.",
  orgLabel: "Organization",
  gButtons: "Buttons",
  gStatus: "Status",
  gFields: "Fields",
  gOverlays: "Overlays",
  gStates: "Empty and error states",
  sPrimary: "Save changes",
  sSecondary: "Export",
  sQuiet: "Dismiss",
  sText: "View details",
  sDanger: "Delete",
  sDisabled: "Unavailable",
  sPillOk: "Posted",
  sPillWarn: "Posting",
  sPillCrit: "Posting failed",
  sPillUnknown: "Not known yet",
  sFieldLabel: "Item name",
  sFieldHelp: "As it appears on the till.",
  sFieldError: "This field is required.",
  sOpenDialog: "Open a confirm dialog",
  sDialogTitle: "Continue?",
  sDialogBody: "This is a sample confirm dialog. Nothing changes.",
  sEmptyTitle: "Nothing here yet",
  sEmptyBody: "When there is data it will show here.",
  sErrorTitle: "Could not load",
  sErrorBody: "Something went wrong while connecting. Nothing was lost. Try again.",
  gTables: "Tables",
  gFilters: "Search and filters",
  filtersLabel: "Filters",
  scopeWord: "Scope",
  tblCaption: "Receipts",
  tblLoading: "Loading receipts…",
  colReceipt: "Receipt",
  colStore: "Store",
  colPosting: "Posting",
  colPayment: "Payment",
  colTotal: "Total",
  unitEgp: "EGP",
  sNasr: "Nasr City",
  sMaadi: "Maadi",
  sortBy: "Sort by",
  searchReceipts: "Receipt no. or amount",
  fPosting: "Posting",
  fPayment: "Payment",
  optCash: "Cash",
  optCard: "Card",
  clearFilters: "Clear filters",
  clearOne: "Clear",
  noMatchTitle: "No receipts match these filters",
  noMatchBody: "Remove a filter or change the search to see receipts.",
  totalLabel: "Total",
  openRow: "Open",
};

const COPY: Record<Locale, Copy> = { ar, en };

export function copyFor(locale: Locale): Copy {
  return COPY[locale];
}

export function useCopy(): Copy {
  return copyFor(useLocale());
}
