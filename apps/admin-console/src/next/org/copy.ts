import { type Locale, useLocale } from "@/i18n";
import { arMinutes } from "../arabicCount";
import type { OrgView } from "./orgLogic";

/**
 * RT-1788 the Organization workspace's own copy (RT-1749 design record, sections 3.2 and 3.3).
 * Local to the workspace so the shared catalogs stay untouched; Latin digits in both languages.
 * UX-12 glossary: Tenant = «المؤسسة», Store = «المتجر»; filters = «الفلاتر» (`next/copy.ts`
 * convention). Audit codes, ids and metadata are machine data and never translated. Native Arabic
 * review by a person is deferred to the pre-cutover verification gate (RT-1727).
 */
export interface OrgCopy {
  title: string;
  views: string;
  tOverview: string;
  tSetup: string;
  tAudit: string;
  tCash: string;
  tWriteOffs: string;
  tOffline: string;
  tTax: string;
  tFeatures: string;
  tBrand: string;
  classic: string;
  linkSettings: string;
  linkAudit: string;
  noAccessTitle: string;
  auditNoAccess: string;
  noTenantTitle: string;
  noTenantBody: string;
  chooseTenant: string;
  overviewLead: string;
  facts: string;
  factOrg: string;
  factRole: string;
  factScope: string;
  open: string;
  cardSetup: string;
  cardAudit: string;
  cardCash: string;
  cardWriteOffs: string;
  cardOffline: string;
  cardTax: string;
  cardFeatures: string;
  cardBrand: string;
  refresh: string;
  refreshing: string;
  searchedAt: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  utcBand: string;
  filters: string;
  action: string;
  actionHint: string;
  changesOnly: string;
  actor: string;
  actorHint: string;
  store: string;
  allStores: string;
  from: string;
  to: string;
  apply: string;
  clearFilters: string;
  badActor: string;
  badTime: string;
  badRange: string;
  prequery: (tenant: string) => string;
  loading: string;
  empty: string;
  forbidden: string;
  failed: string;
  requestId: string;
  retry: string;
  moreFailed: string;
  moreForbidden: string;
  loaded: (n: number) => string;
  loadMore: string;
  loadingMore: string;
  scopeCleared: string;
  time: string;
  actionCol: string;
  actorCol: string;
  storeCol: string;
  targetCol: string;
  record: string;
  close: string;
  copy: string;
  copied: string;
  metadata: string;
  noMetadata: string;
  notLoaded: string;
  unknownActor: string;
}

const en: OrgCopy = {
  title: "Organization",
  views: "Organization views",
  tOverview: "Overview",
  tSetup: "Shop setup",
  tAudit: "Audit log",
  tCash: "Shift variance policy",
  tWriteOffs: "Write-off approval",
  tOffline: "Offline prices",
  tTax: "Tax",
  tFeatures: "Features",
  tBrand: "Brand",
  classic: "In the classic console",
  linkSettings: "Settings",
  linkAudit: "Audit",
  noAccessTitle: "Not part of your access",
  auditNoAccess: "The audit log is for people with access to all stores.",
  noTenantTitle: "No organization chosen",
  noTenantBody: "Choose an organization first, then come back here.",
  chooseTenant: "Choose an organization",
  overviewLead: "Open a section to see or change how this organization works.",
  facts: "This organization",
  factOrg: "Organization",
  factRole: "Your role",
  factScope: "Showing",
  open: "Open",
  cardSetup: "What is done, what is next and what is optional before the shop can sell.",
  cardAudit: "Who did what, and when: sign-ins, changes and support sessions, as recorded.",
  cardCash: "How much a shift's cash may differ from the expected amount, and every change to it.",
  cardWriteOffs: "When a stock write-off needs a second person to approve it.",
  cardOffline: "What tills do with prices they have not checked lately.",
  cardTax:
    "Whether the organization is VAT registered, and whether the accounting system applied it.",
  cardFeatures:
    "Batch selling, stock transfers and count sessions: on or off, and what is still missing.",
  cardBrand: "The logo on the POS screens and on the printed receipt.",
  refresh: "Search again",
  refreshing: "Searching",
  searchedAt: (time) => `Searched at ${time}`,
  staleBanner: (m) => `This search ran ${m} minutes ago. Search again to see newer events.`,
  rateLimited: "Too many requests. You can search again in a moment.",
  utcBand: "Times in UTC, as recorded",
  filters: "Filters",
  action: "Action",
  actionHint: "The start of the action name, for example: auth.",
  changesOnly: "Changes only",
  actor: "Person (user id)",
  actorHint: "A user id",
  store: "Store",
  allStores: "All stores",
  from: "From (UTC)",
  to: "To (UTC)",
  apply: "Apply",
  clearFilters: "Clear filters",
  badActor: "Enter a full user id, or leave it empty.",
  badTime: "Enter a full date and time, or leave it empty.",
  badRange: "The start must be before the end.",
  prequery: (tenant) => `Choose filters, then Apply to search the audit log of ${tenant}.`,
  loading: "Loading audit events…",
  empty: "No events match these filters.",
  forbidden: "You don't have access to the audit log for this scope.",
  failed: "Couldn't load the audit log. Try again.",
  requestId: "Request ID",
  retry: "Try again",
  moreFailed: "Couldn't load more. The events shown are unchanged.",
  moreForbidden: "Couldn't load more: you don't have access. The events shown are unchanged.",
  loaded: (n) => `Events loaded: ${n}`,
  loadMore: "Load more",
  loadingMore: "Loading more…",
  scopeCleared: "The scope changed, so filters and results were cleared.",
  time: "Time (UTC)",
  actionCol: "Action",
  actorCol: "Person",
  storeCol: "Store",
  targetCol: "Target",
  record: "Audit event",
  close: "Close",
  copy: "Copy",
  copied: "Copied",
  metadata: "Details as recorded",
  noMetadata: "No details recorded.",
  notLoaded: "This event is not in the loaded results. Search again or load more.",
  unknownActor: "—",
};

const ar: OrgCopy = {
  title: "إعدادات المؤسسة",
  views: "أقسام إعدادات المؤسسة",
  tOverview: "نظرة عامة",
  tSetup: "تجهيز المتجر",
  tAudit: "سجل التدقيق",
  tCash: "سياسة فرق الوردية",
  tWriteOffs: "الموافقة على الشطب",
  tOffline: "الأسعار دون اتصال",
  tTax: "الضريبة",
  tFeatures: "الميزات",
  tBrand: "هوية المؤسسة",
  classic: "في الواجهة الكلاسيكية",
  linkSettings: "الإعدادات",
  linkAudit: "التدقيق",
  noAccessTitle: "خارج صلاحياتك",
  auditNoAccess: "سجل التدقيق متاح لمن يصل إلى كل المتاجر.",
  noTenantTitle: "لم تُختر مؤسسة",
  noTenantBody: "اختر مؤسسة أولًا ثم عد إلى هنا.",
  chooseTenant: "اختيار مؤسسة",
  overviewLead: "افتح قسمًا لترى طريقة عمل هذه المؤسسة أو تغيّرها.",
  facts: "هذه المؤسسة",
  factOrg: "المؤسسة",
  factRole: "دورك",
  factScope: "المعروض",
  open: "فتح",
  cardSetup: "ما تم، وما الخطوة التالية، وما هو اختياري قبل أن يبدأ المتجر البيع.",
  cardAudit: "من فعل ماذا ومتى: تسجيلات الدخول والتغييرات وجلسات الدعم، كما سُجّلت.",
  cardCash: "كم يمكن أن يختلف نقد الوردية عن المبلغ المتوقع، وكل تغيير على ذلك.",
  cardWriteOffs: "متى يحتاج شطب المخزون إلى موافقة شخص ثانٍ.",
  cardOffline: "ماذا تفعل نقاط البيع بأسعار لم تتحقق منها مؤخرًا.",
  cardTax: "هل المؤسسة مسجّلة في ضريبة القيمة المضافة، وهل طبّقها النظام المحاسبي.",
  cardFeatures: "البيع بالدفعات وتحويلات المخزون وجلسات الجرد: مفعّلة أم لا، وما الذي ينقصها.",
  cardBrand: "الشعار على شاشات نقطة البيع وعلى الإيصال المطبوع.",
  refresh: "ابحث من جديد",
  refreshing: "جارٍ البحث",
  searchedAt: (time) => `آخر بحث ${time}`,
  staleBanner: (m) => `أُجري هذا البحث قبل ${arMinutes(m)}. ابحث من جديد لترى الأحداث الأحدث.`,
  rateLimited: "طلبات كثيرة. يمكنك البحث من جديد بعد قليل.",
  utcBand: "الأوقات بتوقيت UTC كما سُجّلت",
  filters: "الفلاتر",
  action: "الإجراء",
  actionHint: "بداية اسم الإجراء، مثلًا: \u2066auth.\u2069",
  changesOnly: "التغييرات فقط",
  actor: "الشخص (معرّف المستخدم)",
  actorHint: "معرّف مستخدم",
  store: "المتجر",
  allStores: "كل المتاجر",
  from: "من (UTC)",
  to: "إلى (UTC)",
  apply: "تطبيق",
  clearFilters: "مسح الفلاتر",
  badActor: "أدخل معرّف المستخدم كاملًا، أو اتركه فارغًا.",
  badTime: "أدخل التاريخ والوقت كاملين، أو اتركهما فارغين.",
  badRange: "يجب أن تسبق البداية النهاية.",
  prequery: (tenant) => `اختر الفلاتر ثم «تطبيق» للبحث في سجل تدقيق ${tenant}.`,
  loading: "جارٍ تحميل أحداث التدقيق…",
  empty: "لا توجد أحداث تطابق هذه الفلاتر.",
  forbidden: "ليست لديك صلاحية لعرض سجل التدقيق في هذا النطاق.",
  failed: "تعذّر تحميل سجل التدقيق. حاول مرة أخرى.",
  requestId: "رقم الطلب",
  retry: "إعادة المحاولة",
  moreFailed: "تعذّر تحميل المزيد. الأحداث المعروضة كما هي.",
  moreForbidden: "تعذّر تحميل المزيد لعدم وجود صلاحية. الأحداث المعروضة كما هي.",
  loaded: (n) => `الأحداث المحمّلة: ${n}`,
  loadMore: "تحميل المزيد",
  loadingMore: "جارٍ تحميل المزيد…",
  scopeCleared: "تغيّر النطاق، فمُسحت الفلاتر والنتائج.",
  time: "الوقت (UTC)",
  actionCol: "الإجراء",
  actorCol: "الشخص",
  storeCol: "المتجر",
  targetCol: "العنصر المستهدف",
  record: "حدث التدقيق",
  close: "إغلاق",
  copy: "نسخ",
  copied: "تم النسخ",
  metadata: "التفاصيل كما سُجّلت",
  noMetadata: "لا توجد تفاصيل مسجّلة.",
  notLoaded: "هذا الحدث ليس ضمن النتائج المحمّلة. ابحث من جديد أو حمّل المزيد.",
  unknownActor: "—",
};

/** The tab label of each view, in one place for the tabs, the page title and the Overview cards. */
export function viewLabelsOf(c: OrgCopy): Record<OrgView, string> {
  return {
    overview: c.tOverview,
    setup: c.tSetup,
    "cash-policy": c.tCash,
    "write-offs": c.tWriteOffs,
    "offline-prices": c.tOffline,
    tax: c.tTax,
    features: c.tFeatures,
    brand: c.tBrand,
    audit: c.tAudit,
  };
}

export function orgCopyFor(locale: Locale): OrgCopy {
  return locale === "ar" ? ar : en;
}

export function useOrgCopy(): OrgCopy {
  return orgCopyFor(useLocale());
}
