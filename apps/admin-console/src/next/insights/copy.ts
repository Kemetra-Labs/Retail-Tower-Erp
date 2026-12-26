import { type Locale, useLocale } from "@/i18n";
import { arMinutes } from "../arabicCount";

/**
 * RT-1781 (RT-1748 plan, section 3.5) the Insights workspace's own copy. Report figures, metric names
 * and the report questions come from the shared catalogs (`salesDaily.*`, `metrics.*`, `reports.*`),
 * so a classic and a VNext report never word the same figure two ways. AR first; Latin digits in
 * both languages. UX-12: Store is «المتجر», filters are «الفلاتر». Native review is RT-1727 G1.
 */
export interface InsightsCopy {
  title: string;
  views: string;
  tHome: string;
  tDaily: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  rateLimited: string;
  noAccessTitle: string;
  noAccessBody: string;
  viewNoAccess: string;
  homeIntro: string;
  gSales: string;
  gBooks: string;
  gReview: string;
  inInsights: string;
  inStock: string;
  inBooks: string;
  inClassic: string;
  filters: string;
  period: string;
  last7: string;
  last10: string;
  thisMonth: string;
  from: string;
  to: string;
  apply: string;
  rangeNote: string;
  zoneNote: string;
  moneyTitle: string;
  statusTitle: string;
  shiftsTitle: string;
  chartTitle: string;
  chartNote: (currency: string) => string;
  chartCurrency: string;
  chartEmpty: string;
  dayTitle: string;
  dayPick: string;
  receiptsLink: string;
  export: string;
  exportNote: string;
  loadingLabel: string;
  failed: string;
  requestId: string;
  retry: string;
  rateLimitedBody: string;
  tStores: string;
  storesScopeNote: string;
  showStore: string;
  rankCol: string;
  shareCol: string;
  askLabel: string;
  countCol: string;
  tPosting: string;
  tLostDemand: string;
  tCashierExceptions: string;
  tCashDifferences: string;
  tDayClose: string;
}

const AR: InsightsCopy = {
  title: "التقارير",
  views: "طرق عرض التقارير",
  tHome: "نظرة عامة",
  tDaily: "المبيعات يومًا بيوم",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (time) => `آخر تحديث ${time}`,
  staleBanner: (m) => `قُرئت هذه الأرقام قبل ${arMinutes(m)}. حدّث لرؤية الأحدث.`,
  rateLimited: "طلبات كثيرة. يمكنك التحديث بعد قليل.",
  noAccessTitle: "ليست ضمن صلاحياتك",
  noAccessBody: "التقارير متاحة للمالك ومدير المؤسسة ومدير المتجر.",
  viewNoAccess: "لا تملك صلاحية فتح هذا التقرير.",
  homeIntro: "كل تقرير يجيب عن سؤال واحد بأرقام الخادم وسياقها.",
  gSales: "المبيعات",
  gBooks: "الدفاتر",
  gReview: "شاشات المراجعة",
  inInsights: "في التقارير",
  inStock: "في المخزون",
  inBooks: "في الدفاتر",
  inClassic: "في الواجهة الكلاسيكية",
  filters: "الفلاتر",
  period: "الفترة",
  last7: "آخر 7 أيام",
  last10: "آخر 10 أيام",
  thisMonth: "هذا الشهر",
  from: "من",
  to: "إلى",
  apply: "تطبيق",
  rangeNote: "الفترة 31 يوم عمل على الأكثر، تشمل يومَي البداية والنهاية.",
  zoneNote: "يُحسب «اليوم» المقترح من توقيت جهازك؛ أيام العمل نفسها بتوقيت كل متجر.",
  moneyTitle: "المبيعات والإلغاءات والمرتجعات لكل يوم عمل",
  statusTitle: "المزامنة والترحيل وإغلاقات الورديات لكل يوم عمل",
  shiftsTitle: "إغلاقات الورديات لكل يوم عمل",
  chartTitle: "المبيعات المستلمة لكل يوم عمل",
  chartNote: (code) => `الرسم ملخّص للجدول أعلاه بعملة ${code}، والجدول هو المرجع.`,
  chartCurrency: "عملة الرسم",
  chartEmpty: "لا توجد مبالغ لرسمها في هذه الفترة.",
  dayTitle: "تفاصيل يوم العمل",
  dayPick: "يوم العمل",
  receiptsLink: "إيصالات هذا اليوم",
  export: "تصدير إلى ملف جداول",
  exportNote: "يُنشأ الملف على جهازك من أرقام الجداول المعروضة.",
  loadingLabel: "جارٍ تحميل التقرير",
  failed: "تعذّر تحميل التقرير. لم يتغيّر شيء.",
  requestId: "رقم الطلب",
  retry: "حاول مرة أخرى",
  rateLimitedBody: "طلبات كثيرة جدًا. أعد المحاولة عند انتهاء الانتظار.",
  tStores: "المبيعات حسب المتجر",
  storesScopeNote: "يرتّب هذا التقرير كل متاجر نطاقك، ولا يتغيّر بالمتجر المختار.",
  showStore: "عرض تفاصيل المتجر",
  rankCol: "الترتيب",
  shareCol: "النصيب",
  askLabel: "اسأل عن المبيعات",
  countCol: "عدد المبيعات",
  tPosting: "الترحيل يومًا بيوم",
  tLostDemand: "الطلبات غير المُلبّاة",
  tCashierExceptions: "استثناءات الكاشير",
  tCashDifferences: "فروق النقدية",
  tDayClose: "إقفال اليوم",
};

const EN: InsightsCopy = {
  title: "Insights",
  views: "Insights views",
  tHome: "Overview",
  tDaily: "Sales by day",
  refresh: "Refresh",
  refreshing: "Refreshing…",
  updated: (time) => `Updated ${time}`,
  staleBanner: (m) => `These figures are ${m} minutes old. Refresh to see newer ones.`,
  rateLimited: "Too many requests. You can refresh in a moment.",
  noAccessTitle: "Not part of your access",
  noAccessBody: "Insights are for owners, tenant admins and store managers.",
  viewNoAccess: "You cannot open this report.",
  homeIntro: "Each report answers one question with the server's figures and their context.",
  gSales: "Sales",
  gBooks: "Books",
  gReview: "Review screens",
  inInsights: "In Insights",
  inStock: "In Stock",
  inBooks: "In Books",
  inClassic: "In the classic console",
  filters: "Filters",
  period: "Period",
  last7: "Last 7 days",
  last10: "Last 10 days",
  thisMonth: "This month",
  from: "From",
  to: "To",
  apply: "Apply",
  rangeNote: "The period is at most 31 business days, both ends included.",
  zoneNote: "The suggested “today” follows this device; business days follow each store's zone.",
  moneyTitle: "Sales, voids and returns per business day",
  statusTitle: "Sync, posting and shift closes per business day",
  shiftsTitle: "Shift closes per business day",
  chartTitle: "Received sales per business day",
  chartNote: (code) =>
    `The chart summarises the table above in ${code}; the table is the reference.`,
  chartCurrency: "Chart currency",
  chartEmpty: "No amounts to chart in this period.",
  dayTitle: "Business day details",
  dayPick: "Business day",
  receiptsLink: "This day's receipts",
  export: "Export to spreadsheet",
  exportNote: "The file is built on your device from the figures in the tables.",
  loadingLabel: "Loading the report",
  failed: "The report could not load. Nothing changed.",
  requestId: "Request id",
  retry: "Try again",
  rateLimitedBody: "Too many requests. Try again when the wait ends.",
  tStores: "Sales by store",
  storesScopeNote:
    "This report ranks every store in your scope; the selected store does not change it.",
  showStore: "Show store details",
  rankCol: "Rank",
  shareCol: "Share",
  askLabel: "Ask about sales",
  countCol: "Sales count",
  tPosting: "Posting by day",
  tLostDemand: "Lost demand",
  tCashierExceptions: "Cashier exceptions",
  tCashDifferences: "Cash differences",
  tDayClose: "Day close",
};

export function insightsCopyFor(locale: Locale): InsightsCopy {
  return locale === "ar" ? AR : EN;
}

export function useInsightsCopy(): InsightsCopy {
  return insightsCopyFor(useLocale());
}
