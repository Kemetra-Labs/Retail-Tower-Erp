import { type Locale, useLocale } from "@/i18n";
import type { SourceId, Tier, Unit } from "./queue";

/**
 * RT-1721 the Today workspace's own copy (RT-1719 sections 6, 13.4 and 14.4: the Arabic glossary).
 * Local to the workspace so the shared catalogs stay untouched; Latin digits in both languages
 * (owner decision 2026-12-05). No API identifier appears in operator-facing text. Native Arabic
 * review by a person is still open (carried gap): the wording is the independently reviewed one.
 */
interface SourceCopy {
  title: string;
  why: string;
  who: string;
  /** Where the work is handled (the owning screen), in words. */
  target: string;
  /** The panel's primary action: "Open in <screen>". */
  screen: string;
}

export interface TodayCopy {
  title: string;
  refresh: string;
  refreshing: string;
  updated: (time: string) => string;
  staleBanner: (minutes: number) => string;
  staleAsOf: (time: string) => string;
  rateLimited: string;
  caveat: string;
  pulseLabel: string;
  figuresLabel: string;
  salesSoFar: string;
  mixedDays: string;
  noFigure: string;
  ofLast: (weekday: string, pct: number, amount: string) => string;
  ofLastNoRef: (weekday: string) => string;
  receipts: string;
  average: string;
  openShifts: string;
  tillsOnline: string;
  posted: string;
  moreFigures: string;
  fewerFigures: string;
  notSending: (n: number) => string;
  erp: string;
  erpState: Record<"ok" | "degraded" | "down" | "unknown", string>;
  needs: string;
  tier: Record<Tier, string>;
  tierSum: Record<Tier, string>;
  others: string;
  viewOnly: string;
  whoLabel: string;
  periodLabel: string;
  period: Record<"7d" | "30d", string>;
  unit: (u: Unit, n: number | undefined) => string;
  couldNot: string;
  requestId: string;
  retry: string;
  loadingRows: string;
  allClear: string;
  allClearBody: string;
  nothingForRole: string;
  nothingForRoleBody: string;
  source: Record<SourceId, SourceCopy>;
  staleWhy: (minutes: number) => string;
  trend: string;
  trendNow: string;
  trendSame: (weekday: string) => string;
  trendOther: string;
  trendIn: (code: string) => string;
  asTable: string;
  day: string;
  salesCol: (code: string) => string;
  postingToday: string;
  seeFailed: string;
  postedWord: string;
  waiting: string;
  failed: string;
  unconfirmed: string;
  notPostedByStore: string;
  storesNow: string;
  selectStore: string;
  storeCol: string;
  shiftCol: string;
  lastWeekdayFull: (weekday: string) => string;
  issueTypes: string;
  issueTypesNote: string;
  none: string;
  open: (n: number) => string;
  noneOpen: string;
  typesN: (n: number, plus: boolean) => string;
  tillsCol: string;
  tillsWord: string;
  receiptsWord: string;
  latestReceipts: string;
  allReceipts: string;
  receiptCol: string;
  timeCol: string;
  totalCol: (code: string) => string;
  postingCol: string;
  thisStoreTills: string;
  till: (n: number) => string;
  seen: (seconds: number) => string;
  liveness: Record<"online" | "stale" | "offline" | "unknown", string>;
  posting: Record<"posted" | "pending" | "failed" | "unknown", string>;
  panelClose: string;
  what: string;
  count: string;
  affected: string;
  firstRecords: string;
  handledIn: string;
  viewOnlyFixedBy: string;
  recordsLoading: string;
  variance: string;
  currency: (code: string) => string;
  staffTitle: string;
  staffBody: string;
  scopeNote: string;
  needsStoreRead: string;
}

/**
 * Arabic number agreement: 1 and 2 take the noun alone (singular, dual), 3 to 10 take the plural,
 * 11 and up take the singular again. Index 0..3 = one, two, few (3-10), many (11+).
 */
function arForm(n: number): 0 | 1 | 2 | 3 {
  if (n === 1) return 0;
  if (n === 2) return 1;
  return n >= 3 && n <= 10 ? 2 : 3;
}

/** "after منذ" (genitive): دقيقة واحدة, دقيقتين, 3 دقائق, 11 دقيقة. */
function arMinutes(m: number): string {
  const f = arForm(m);
  return f === 0 ? "دقيقة واحدة" : f === 1 ? "دقيقتين" : f === 2 ? `${m} دقائق` : `${m} دقيقة`;
}

const enMinutes = (m: number): string => `${m} ${m === 1 ? "minute" : "minutes"}`;

const ar: TodayCopy = {
  title: "اليوم",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (t) => `آخر تحديث ${t}`,
  staleBanner: (m) => `لا تتحدّث هذه الصفحة تلقائياً. آخر قراءة منذ ${arMinutes(m)}.`,
  staleAsOf: (t) => `آخر تحديث ${t}`,
  rateLimited: "عدد الطلبات كبير. حاول التحديث بعد قليل. الأرقام المعروضة من آخر قراءة.",
  caveat:
    "تشمل الأرقام ما وصل إلى النظام فقط. المبيعات التي ما زالت على أجهزة الكاشير لم تُحتسب بعد.",
  pulseLabel: "ملخص اليوم",
  figuresLabel: "أرقام اليوم",
  salesSoFar: "المبيعات المستلمة اليوم حتى الآن",
  mixedDays: "الفروع على أيام عمل مختلفة، لذلك لا يوجد رقم واحد لليوم.",
  noFigure: "—",
  ofLast: (w, p, a) => `${p}% من إجمالي ${w} الماضي (يوم كامل: ${a})`,
  ofLastNoRef: (w) => `لا توجد قراءة لـ${w} الماضي.`,
  receipts: "الإيصالات",
  average: "متوسط الإيصال",
  openShifts: "ورديات مفتوحة",
  tillsOnline: "أجهزة الكاشير المتصلة",
  posted: "مُرحَّل للحسابات",
  moreFigures: "المزيد من الأرقام",
  fewerFigures: "أرقام أقل",
  notSending: (n) => {
    const f = arForm(n);
    if (f === 0) return "جهاز لا يرسل بيانات";
    if (f === 1) return "جهازان لا يرسلان بيانات";
    return f === 2 ? `${n} أجهزة لا ترسل بيانات` : `${n} جهازاً لا يرسل بيانات`;
  },
  erp: "ERPNext",
  erpState: { ok: "متصل", degraded: "متأخر", down: "منقطع", unknown: "غير معروف" },
  needs: "بانتظارك",
  tier: { crit: "عاجل", warn: "يُحسم اليوم", info: "للمتابعة" },
  tierSum: { crit: "عاجلة", warn: "للحسم", info: "للمتابعة" },
  others: "لدى غيرك",
  viewOnly: "للاطلاع فقط",
  whoLabel: "الجهة المسؤولة",
  periodLabel: "الفترة",
  period: { "7d": "آخر 7 أيام", "30d": "آخر 30 يوماً" },
  unit: (u, n) => {
    // one, two, few (3-10), many (11+)
    const words: Record<Unit, [string, string, string, string]> = {
      sales: ["مبيعة", "مبيعتان", "مبيعات", "مبيعة"],
      shifts: ["وردية", "ورديتان", "ورديات", "وردية"],
      barcodes: ["باركود", "باركودان", "باركودات", "باركوداً"],
      stores: ["فرع", "فرعان", "فروع", "فرعاً"],
      items: ["صنف", "صنفان", "أصناف", "صنفاً"],
    };
    return words[u][arForm(n ?? 0)];
  },
  couldNot: "تعذّر التحقق من هذا",
  requestId: "رقم الطلب",
  retry: "حاول مرة أخرى",
  loadingRows: "جارٍ التحميل…",
  allClear: "لا شيء ينتظرك",
  allClearBody: "لا بنود عاجلة، ولا ما يحتاج قراراً، ولا ما يستدعي المتابعة في هذا النطاق.",
  nothingForRole: "لا شيء لعرضه هنا",
  nothingForRoleBody: "لا توجد بنود متاحة لدورك في هذه الصفحة.",
  staleWhy: (m) => `لم يرسل الجهاز شيئاً منذ ${arMinutes(m)} أو أكثر والوردية ما زالت مفتوحة.`,
  source: {
    posting: {
      title: "مبيعات لم تُرحَّل للحسابات بعد",
      why: "محفوظة، لكنها لم تُسجَّل في الحسابات بعد. افتح عملية لمعرفة السبب.",
      who: "المالك أو مدير المؤسسة",
      target: "الحسابات › الترحيل",
      screen: "الترحيل",
    },
    quarantine: {
      title: "مبيعات تعذّر على الكاشير إرسالها",
      why: "رفضها النظام بعد إرسالها، وتحتاج إلى تصحيح أو شطب.",
      who: "المالك أو مدير المؤسسة",
      target: "الحسابات › الترحيل والإصلاح",
      screen: "الإصلاح",
    },
    stale: {
      title: "وردية مفتوحة على جهاز توقّف عن الإرسال",
      why: "لم يرسل الجهاز شيئاً لفترة طويلة والوردية ما زالت مفتوحة.",
      who: "المالك أو مدير المؤسسة (الإغلاق الإجباري)",
      target: "الفروع والفريق › أجهزة الكاشير",
      screen: "الورديات المفتوحة",
    },
    variance: {
      title: "ورديات أُغلقت بفرق نقدي",
      why: "فرق نقدي لم يُعتمد بعد.",
      who: "مدير الفرع",
      target: "المبيعات والنقدية › الورديات والنقدية",
      screen: "الورديات والنقدية",
    },
    unknown: {
      title: "باركودات بِيعت وهي غير مسجّلة في الأصناف",
      why: "بيعت بسعر أُدخل يدوياً. اربط كل باركود بصنف أو أنشئ صنفاً جديداً.",
      who: "مدير الفرع أو مدير المؤسسة",
      target: "الأصناف › باركود غير معرّف",
      screen: "الباركودات غير المعرّفة",
    },
    stockdiff: {
      title: "فروق مخزون مع الحسابات",
      why: "يختلف المخزون عن النظام المحاسبي في بعض الفروع.",
      who: "المالك أو مدير المؤسسة (المدير يطّلع فقط)",
      target: "المخزون › الفروق",
      screen: "الفروق في المخزون",
    },
    forced: {
      title: "ورديات أُغلقت إجبارياً دون عدّ النقدية",
      why: "أرقام النقدية لهذه الورديات غير مؤكدة.",
      who: "المالك أو مدير المؤسسة",
      target: "المبيعات والنقدية › الورديات والنقدية",
      screen: "الورديات المغلقة إجبارياً",
    },
    low: {
      title: "أصناف بلغت حد إعادة الطلب",
      why: "المتاح للبيع أقل من الحد.",
      who: "مدير الفرع",
      target: "المخزون › المخزون المنخفض",
      screen: "المخزون المنخفض",
    },
    counts: {
      title: "أمور تمنع تشغيل جلسات الجرد",
      why: "جلسات الجرد متوقفة وبعض ما تعتمد عليه غير جاهز.",
      who: "المالك أو مدير المؤسسة بصلاحية كل الفروع",
      target: "المخزون › الجرد",
      screen: "الجرد في المخزون",
    },
  },
  trend: "آخر 14 يوماً",
  trendNow: "اليوم حتى الآن",
  trendSame: (w) => `أيام ${w}`,
  trendOther: "أيام أخرى",
  trendIn: (c) => `بعملة ${c}`,
  asTable: "اعرض كجدول",
  day: "اليوم",
  salesCol: (c) => (c ? `المبيعات (${c})` : "المبيعات"),
  postingToday: "الترحيل اليوم",
  seeFailed: "عرض المتعثرة",
  postedWord: "مُرحَّل",
  waiting: "قيد الترحيل",
  failed: "متعثر",
  unconfirmed: "لم يتأكد بعد",
  notPostedByStore: "غير مُرحَّل حسب الفرع (آخر 30 يوماً)",
  storesNow: "الفروع الآن",
  selectStore: "اختر فرعاً لعرضه وحده",
  storeCol: "الفرع",
  shiftCol: "الوردية",
  lastWeekdayFull: (w) => (w ? `${w} الماضي (يوم كامل)` : "نفس اليوم الأسبوع الماضي (يوم كامل)"),
  issueTypes: "أنواع التنبيه",
  issueTypesNote: "عدد أنواع التنبيه المختلفة في الفرع، وليس عدد السجلات المتأثرة.",
  none: "لا شيء",
  open: (n) => `${n} مفتوحة`,
  noneOpen: "لا شيء مفتوح",
  typesN: (n, plus) => {
    if (plus) return `${n}+ أنواع`;
    const f = arForm(n);
    if (f === 0) return "نوع واحد";
    if (f === 1) return "نوعان";
    return f === 2 ? `${n} أنواع` : `${n} نوعاً`;
  },
  tillsCol: "أجهزة الكاشير المتصلة",
  tillsWord: "أجهزة",
  receiptsWord: "إيصال",
  latestReceipts: "آخر الإيصالات",
  allReceipts: "كل الإيصالات",
  receiptCol: "الإيصال",
  timeCol: "الوقت",
  totalCol: (c) => (c ? `الإجمالي (${c})` : "الإجمالي"),
  postingCol: "الترحيل",
  thisStoreTills: "أجهزة الفرع",
  till: (n) => `جهاز ${n}`,
  seen: (s) => (s < 90 ? "آخر اتصال منذ لحظات" : `آخر اتصال منذ ${arMinutes(Math.round(s / 60))}`),
  liveness: {
    online: "متصل",
    stale: "يتأخر في الإرسال",
    offline: "لا يرسل بيانات",
    unknown: "لم يبدأ الإرسال بعد",
  },
  posting: { posted: "مُرحَّل", pending: "قيد الترحيل", failed: "متعثر", unknown: "لم يتأكد بعد" },
  panelClose: "إغلاق",
  what: "ماذا حدث",
  count: "العدد",
  affected: "الفروع المتأثرة",
  firstRecords: "أول السجلات",
  handledIn: "يُعالَج في",
  viewOnlyFixedBy: "للاطلاع فقط. يتولّى الحل: ",
  recordsLoading: "جارٍ تحميل السجلات…",
  variance: "الفرق",
  currency: (c) => (c === "EGP" ? "ج.م" : c),
  staffTitle: "لا شيء لعرضه هنا",
  staffBody:
    "عملك يتم من جهاز الكاشير. إن احتجت إلى التقارير، اطلب صلاحية من المالك أو مدير المؤسسة.",
  scopeNote: "الأرقام تخص النطاق المعروض.",
  needsStoreRead: "تعذّرت قراءة هذا الجزء.",
};

const en: TodayCopy = {
  title: "Today",
  refresh: "Refresh",
  refreshing: "Refreshing…",
  updated: (t) => `Updated ${t}`,
  staleBanner: (m) => `Today does not refresh by itself. The last read was ${enMinutes(m)} ago.`,
  staleAsOf: (t) => `Updated ${t}`,
  rateLimited:
    "Too many requests. Try refreshing in a moment. The figures shown are from the last read.",
  caveat:
    "Figures cover receipts the server has received. Sales still queued on a till are not included.",
  pulseLabel: "Today's summary",
  figuresLabel: "Today's figures",
  salesSoFar: "Sales received so far today",
  mixedDays: "Stores are on different business days, so there is no single figure for today.",
  noFigure: "—",
  ofLast: (w, p, a) => `${p}% of last ${w}'s full-day total (${a})`,
  ofLastNoRef: (w) => `No reading for last ${w}.`,
  receipts: "Receipts",
  average: "Average receipt",
  openShifts: "Open shifts",
  tillsOnline: "Tills online",
  posted: "Posted to the books",
  moreFigures: "More figures",
  fewerFigures: "Fewer figures",
  notSending: (n) => `${n} not sending data`,
  erp: "ERPNext",
  erpState: { ok: "Connected", degraded: "Delayed", down: "Disconnected", unknown: "Unknown" },
  needs: "Needs you",
  tier: { crit: "Act now", warn: "Decide today", info: "Worth a look" },
  tierSum: { crit: "urgent", warn: "to decide", info: "to watch" },
  others: "With someone else",
  viewOnly: "view only",
  whoLabel: "Who can fix",
  periodLabel: "Period",
  period: { "7d": "Last 7 days", "30d": "Last 30 days" },
  unit: (u, n) => {
    const words: Record<Unit, [string, string]> = {
      sales: ["sale", "sales"],
      shifts: ["shift", "shifts"],
      barcodes: ["barcode", "barcodes"],
      stores: ["store", "stores"],
      items: ["item", "items"],
    };
    return words[u][n === 1 ? 0 : 1];
  },
  couldNot: "Could not check this",
  requestId: "Request ID",
  retry: "Try again",
  loadingRows: "Loading…",
  allClear: "Nothing is waiting for you",
  allClearBody: "Nothing urgent, nothing to decide and nothing to watch in this scope.",
  nothingForRole: "Nothing to show here",
  nothingForRoleBody: "No items are available to your role on this page.",
  staleWhy: (m) => `Nothing sent for ${enMinutes(m)} or more; the shift is still open.`,
  source: {
    posting: {
      title: "Sales not posted to the books yet",
      why: "Saved, but not in your books yet. Open one to see why.",
      who: "Owner or tenant admin",
      target: "Books › Posting",
      screen: "Posting",
    },
    quarantine: {
      title: "Sales a till could not send",
      why: "The system refused them. They need a repair or a write-off.",
      who: "Owner or tenant admin",
      target: "Books › Posting & repairs",
      screen: "Repairs",
    },
    stale: {
      title: "Shift open on a till that stopped sending",
      why: "The till has sent nothing for a long time and the shift is still open.",
      who: "Owner or tenant admin (force close)",
      target: "Stores & team › Tills",
      screen: "Open shifts",
    },
    variance: {
      title: "Shifts closed with a cash variance",
      why: "A cash variance that is not approved yet.",
      who: "Store manager",
      target: "Sales & cash › Shifts & cash",
      screen: "Shifts & cash",
    },
    unknown: {
      title: "Barcodes sold but not in the catalog",
      why: "Sold at a keyed price. Link each to an item or create one.",
      who: "Store manager or tenant admin",
      target: "Products › Unmatched barcodes",
      screen: "Unmatched barcodes",
    },
    stockdiff: {
      title: "Stock differences with the books",
      why: "Stock differs from the accounting system in some stores.",
      who: "Owner or tenant admin (managers view only)",
      target: "Stock › Differences",
      screen: "Differences in Stock",
    },
    forced: {
      title: "Shifts force-closed without a cash count",
      why: "The cash figures for these shifts are unconfirmed.",
      who: "Owner or tenant admin",
      target: "Sales & cash › Shifts & cash",
      screen: "Force-closed shifts",
    },
    low: {
      title: "Items at or below reorder level",
      why: "Sellable stock is under the threshold.",
      who: "Store manager",
      target: "Stock › Low stock",
      screen: "Low stock",
    },
    counts: {
      title: "Things stop Count Sessions from being switched on",
      why: "Count Sessions are off and some of what they depend on is not ready.",
      who: "Owner or tenant admin with all stores",
      target: "Stock › Counts",
      screen: "Counts in Stock",
    },
  },
  trend: "Last 14 days",
  trendNow: "Today so far",
  trendSame: (w) => `${w}s`,
  trendOther: "Other days",
  trendIn: (c) => `In ${c}`,
  asTable: "Show as a table",
  day: "Day",
  salesCol: (c) => (c ? `Sales (${c})` : "Sales"),
  postingToday: "Posting today",
  seeFailed: "See failed",
  postedWord: "Posted",
  waiting: "Waiting",
  failed: "Failed",
  unconfirmed: "Not confirmed yet",
  notPostedByStore: "Not posted, by store (last 30 days)",
  storesNow: "Stores now",
  selectStore: "Select a store to show only it",
  storeCol: "Store",
  shiftCol: "Shift",
  lastWeekdayFull: (w) => (w ? `Last ${w} (full day)` : "Same day last week (full day)"),
  issueTypes: "Issue types",
  issueTypesNote:
    "How many different issue types need attention in the store, not how many records are affected.",
  none: "None",
  open: (n) => `${n} open`,
  noneOpen: "None open",
  typesN: (n, plus) => `${n}${plus ? "+" : ""} ${n === 1 && !plus ? "type" : "types"}`,
  tillsCol: "Tills online",
  tillsWord: "tills",
  receiptsWord: "receipts",
  latestReceipts: "Latest receipts",
  allReceipts: "All receipts",
  receiptCol: "Receipt",
  timeCol: "Time",
  totalCol: (c) => (c ? `Total (${c})` : "Total"),
  postingCol: "Posting",
  thisStoreTills: "This store's tills",
  till: (n) => `Till ${n}`,
  seen: (s) => (s < 90 ? "Last seen moments ago" : `Last seen ${Math.round(s / 60)} min ago`),
  liveness: {
    online: "Online",
    stale: "Delayed",
    offline: "Not sending data",
    unknown: "Not started yet",
  },
  posting: { posted: "Posted", pending: "Waiting", failed: "Failed", unknown: "Not confirmed" },
  panelClose: "Close",
  what: "What happened",
  count: "Count",
  affected: "Affected stores",
  firstRecords: "First records",
  handledIn: "Handled in",
  viewOnlyFixedBy: "View only. Fixed by: ",
  recordsLoading: "Loading records…",
  variance: "Variance",
  currency: (c) => c,
  staffTitle: "Nothing to show here",
  staffBody:
    "Your work happens on the till. If you need reports, ask the owner or a tenant admin for access.",
  scopeNote: "Figures belong to the scope shown.",
  needsStoreRead: "This part could not be read.",
};

const COPY: Record<Locale, TodayCopy> = { ar, en };

export function todayCopyFor(locale: Locale): TodayCopy {
  return COPY[locale];
}

export function useTodayCopy(): TodayCopy {
  return todayCopyFor(useLocale());
}
