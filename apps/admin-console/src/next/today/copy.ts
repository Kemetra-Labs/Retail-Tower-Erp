import { type Locale, useLocale } from "@/i18n";
import { arForm, arMinutes } from "../arabicCount";
import type { QueueRow, SignalReason, SourceId, Tier, Unit } from "./queue";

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

/** What a system failure says in place of its source's own words (RTV-27). */
interface SignalCopy {
  title: string;
  /** `age`: how long the oldest record has waited, in seconds, when known. */
  why: (age?: number) => string;
}

/** The words of one row. `target` is empty when no screen lists the records. */
export type RowCopy = SourceCopy;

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
  /** RT-1810: the hero on a day the read covers with no sale yet. */
  noSalesYet: string;
  /** RT-1810: a store with sales that the store list no longer names (removed, or out of the list). */
  unlistedStore: string;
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
  signal: Record<SignalReason, SignalCopy>;
  /** RTV-27: a system failure names no store; it covers all of them. */
  wholeBusiness: string;
  noScreen: string;
  tillNoName: string;
  lastSeen: (seconds: number) => string;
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

/** Whole minutes up to two hours, whole hours up to two days, then whole days. */
function ageParts(seconds: number): { unit: "m" | "h" | "d"; n: number } {
  const minutes = Math.max(1, Math.floor(seconds / 60));
  if (minutes < 120) return { unit: "m", n: minutes };
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? { unit: "h", n: hours } : { unit: "d", n: Math.floor(hours / 24) };
}

const enAge = (seconds: number): string => {
  const { unit, n } = ageParts(seconds);
  return unit === "m" ? enMinutes(n) : `${n} ${unit === "h" ? "hours" : "days"}`;
};

/** After منذ (genitive). Hours and days start at two, so the singular is never needed. */
const arAge = (seconds: number): string => {
  const { unit, n } = ageParts(seconds);
  if (unit === "m") return arMinutes(n);
  const f = arForm(n);
  if (unit === "h") return f === 1 ? "ساعتين" : f === 2 ? `${n} ساعات` : `${n} ساعة`;
  if (f === 1) return "يومين";
  return f === 2 ? `${n} أيام` : f === 3 ? `${n} يومًا` : `${n} يوم`;
};

const enMinutes = (m: number): string => `${m} ${m === 1 ? "minute" : "minutes"}`;

const ar: TodayCopy = {
  title: "اليوم",
  refresh: "تحديث",
  refreshing: "جارٍ التحديث…",
  updated: (t) => `آخر تحديث ${t}`,
  staleBanner: (m) => `لا تُحدَّث هذه الصفحة تلقائيًا. آخر قراءة منذ ${arMinutes(m)}.`,
  staleAsOf: (t) => `آخر تحديث ${t}`,
  rateLimited: "عدد الطلبات كبير. حاول التحديث بعد قليل. الأرقام المعروضة من آخر قراءة.",
  caveat:
    "تشمل الأرقام ما وصل إلى النظام فقط. المبيعات التي ما زالت على أجهزة الكاشير لم تُحتسب بعد.",
  pulseLabel: "ملخص اليوم",
  figuresLabel: "أرقام اليوم",
  salesSoFar: "المبيعات المستلمة اليوم حتى الآن",
  mixedDays: "المتاجر على أيام عمل مختلفة، لذلك لا يوجد رقم واحد لليوم.",
  noFigure: "—",
  noSalesYet: "لم تُستلم مبيعات اليوم حتى الآن.",
  unlistedStore: "متجر لم يعد في القائمة",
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
    if (f === 2) return `${n} أجهزة لا ترسل بيانات`;
    return f === 3 ? `${n} جهازًا لا يرسل بيانات` : `${n} جهاز لا يرسل بيانات`;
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
  period: { "7d": "آخر 7 أيام", "30d": "آخر 30 يومًا" },
  unit: (u, n) => {
    // one, two, few (3-10), many (11-99), other (100, 101, 102...)
    const words: Record<Unit, [string, string, string, string, string]> = {
      sales: ["مبيعة", "مبيعتان", "مبيعات", "مبيعة", "مبيعة"],
      shifts: ["وردية", "ورديتان", "ورديات", "وردية", "وردية"],
      barcodes: ["باركود", "باركودان", "باركودات", "باركودًا", "باركود"],
      stores: ["متجر", "متجران", "متاجر", "متجرًا", "متجر"],
      items: ["صنف", "صنفان", "أصناف", "صنفًا", "صنف"],
      connections: ["اتصال", "اتصالان", "اتصالات", "اتصالًا", "اتصال"],
      transfers: ["تحويل", "تحويلان", "تحويلات", "تحويلًا", "تحويل"],
      records: ["سجل", "سجلان", "سجلات", "سجلًا", "سجل"],
      tills: ["جهاز", "جهازان", "أجهزة", "جهازًا", "جهاز"],
      checks: ["فحص", "فحصان", "فحوص", "فحصًا", "فحص"],
    };
    return words[u][arForm(n ?? 0)];
  },
  couldNot: "تعذّر التحقق من هذا",
  requestId: "الرقم المرجعي",
  retry: "حاول مرة أخرى",
  loadingRows: "جارٍ التحميل…",
  allClear: "لا شيء ينتظرك",
  allClearBody: "لا بنود عاجلة، ولا ما يحتاج قرارًا، ولا ما يستدعي المتابعة في هذا النطاق.",
  nothingForRole: "لا شيء لعرضه هنا",
  nothingForRoleBody: "لا توجد بنود متاحة لدورك في هذه الصفحة.",
  staleWhy: (m) =>
    `الوردية مفتوحة منذ أكثر من ${arMinutes(m)}، ولا يوجد أحد مسجّل الدخول على الجهاز الآن.`,
  wholeBusiness: "يشمل كل المتاجر",
  noScreen:
    "لا توجد شاشة تعرض هذه المبيعات. حدّث الصفحة بعد بضع دقائق، وإن لم ينخفض العدد فتواصل مع الدعم.",
  tillNoName: "جهاز بلا اسم",
  lastSeen: (s) => `آخر اتصال منذ ${arAge(s)}`,
  signal: {
    queue_stalled: {
      title: "توقّفت معالجة المبيعات",
      why: (a) =>
        a === undefined
          ? "وصلت هذه المبيعات من الأجهزة، لكنها لا تنتقل إلى الحسابات."
          : `وصلت هذه المبيعات من الأجهزة، لكنها لا تنتقل إلى الحسابات. أقدمها ينتظر منذ ${arAge(a)}.`,
    },
    queue_behind: {
      title: "معالجة المبيعات متأخرة",
      why: (a) =>
        a === undefined
          ? "وصلت هذه المبيعات من الأجهزة، وما زالت تنتظر الانتقال إلى الحسابات."
          : `وصلت هذه المبيعات من الأجهزة، وما زالت تنتظر الانتقال إلى الحسابات. أقدمها ينتظر منذ ${arAge(a)}.`,
    },
    needs_repair: {
      title: "مبيعات تحتاج إلى إصلاح",
      why: () => "وصلت إلى النظام ولم تكتمل معالجتها. افتح كل عملية لإصلاحها.",
    },
    heartbeat_stale: {
      title: "انقطع الاتصال بـ ERPNext",
      why: () => "توقّف الاتصال عن إرسال أي إشارة. لن تُسجَّل المبيعات في الحسابات حتى يعود الاتصال.",
    },
    some_instances_stale: {
      title: "بعض اتصالات ERPNext لا يرد",
      why: () =>
        "اتصال واحد على الأقل يعمل، وغيره لا يرد. قد يتأخر تسجيل بعض المبيعات في الحسابات.",
    },
    erp_unreachable_reported: {
      title: "تعذّر الوصول إلى ERPNext",
      why: () => "الموصّل يعمل، لكنه يبلّغ بأنه لا يستطيع الوصول إلى ERPNext.",
    },
    never_seen: {
      title: "اتصال ERPNext لم يبدأ بعد",
      why: () => "الاتصال معدّ، لكنه لم يعمل حتى الآن.",
    },
    transfers_delayed: {
      title: "تحويلات مخزون متأخرة",
      why: () => "ما زالت في الطريق منذ مدة أطول من الحد الذي حددته مؤسستك.",
    },
    postings_stuck: {
      title: "تحويلات مخزون لم تُسجَّل في الحسابات",
      why: () => "سجلات هذه التحويلات تنتظر الوصول إلى الحسابات منذ أكثر من ساعة.",
    },
    postings_need_attention: {
      title: "تحويلات مخزون تحتاج إلى مراجعة",
      why: () => "رُفض بعض سجلات التحويل أو لم يتأكد تسجيله في الحسابات.",
    },
  },
  source: {
    system: {
      title: "حالة النظام",
      why: "",
      who: "المالك أو مدير المؤسسة",
      target: "",
      screen: "",
    },
    salesync: {
      title: "انتقال المبيعات إلى الحسابات",
      why: "",
      who: "المالك أو مدير المؤسسة",
      target: "الحسابات › إصلاح المبيعات",
      screen: "إصلاح المبيعات",
    },
    erp: {
      title: "الاتصال بـ ERPNext",
      why: "",
      who: "المالك أو مدير المؤسسة",
      target: "الحسابات › الاتصال بـ ERPNext",
      screen: "الاتصال بـ ERPNext",
    },
    transfers: {
      title: "تحويلات المخزون",
      why: "",
      who: "المالك أو مدير المؤسسة",
      target: "المخزون › التحويلات",
      screen: "التحويلات",
    },
    tills: {
      title: "أجهزة كاشير لا ترسل بيانات",
      why: "لم يصل منها شيء منذ أكثر من يوم. قد تكون عليها مبيعات لم تصل بعد.",
      who: "مدير المتجر أو مدير المؤسسة",
      target: "المتاجر والفريق › أجهزة الكاشير",
      screen: "أجهزة الكاشير",
    },
    posting: {
      title: "مبيعات لم تُرحَّل للحسابات بعد",
      why: "محفوظة، لكنها لم تُسجَّل في الحسابات بعد. افتح عملية لمعرفة السبب. العدد هنا لمبيعات آخر 30 يومًا؛ وتعرض الحسابات › المزامنة كل رفض مفتوح من أي تاريخ.",
      who: "المالك أو مدير المؤسسة",
      target: "الحسابات › المزامنة › رفضها ERPNext",
      screen: "المزامنة",
    },
    quarantine: {
      title: "مبيعات تعذّر على الكاشير إرسالها",
      why: "رفضها النظام بعد إرسالها، وتحتاج إلى تصحيح أو شطب.",
      who: "المالك أو مدير المؤسسة",
      target: "الحسابات › الترحيل والإصلاح",
      screen: "الإصلاح",
    },
    stale: {
      title: "وردية ما زالت مفتوحة ولا أحد على الجهاز",
      why: "الوردية مفتوحة منذ مدة طويلة، ولا يوجد أحد مسجّل الدخول على الجهاز الآن.",
      who: "المالك أو مدير المؤسسة (الإغلاق الإجباري)",
      target: "المتاجر والفريق › أجهزة الكاشير",
      screen: "الورديات المفتوحة",
    },
    variance: {
      title: "ورديات أُغلقت بفرق نقدي",
      why: "فرق نقدي لم يُعتمد بعد.",
      who: "مدير المتجر",
      target: "المبيعات والنقدية › الورديات والنقدية",
      screen: "الورديات والنقدية",
    },
    unknown: {
      title: "باركودات بِيعت وهي غير مسجّلة في الأصناف",
      why: "بيعت بسعر أُدخل يدويًا. اربط كل باركود بصنف أو أنشئ صنفًا جديدًا.",
      who: "مدير المتجر أو مدير المؤسسة",
      target: "الأصناف › باركود غير معرّف",
      screen: "الباركودات غير المعرّفة",
    },
    stockdiff: {
      title: "أصناف دون الصفر في ERPNext",
      why: "تُظهر آخر لقطة مخزون من ERPNext أصنافًا رصيدها دون الصفر في بعض المتاجر. هذا غير نتائج المطابقة في الحسابات.",
      who: "المالك أو مدير المؤسسة (المدير يطّلع فقط)",
      target: "المخزون › الفروق",
      screen: "الفروق في المخزون",
    },
    forced: {
      title: "ورديات أُغلقت إجباريًا دون عدّ النقدية",
      why: "أرقام النقدية لهذه الورديات غير مؤكدة.",
      who: "المالك أو مدير المؤسسة",
      target: "المبيعات والنقدية › الورديات والنقدية",
      screen: "الورديات المغلقة إجباريًا",
    },
    low: {
      title: "أصناف بلغت حد إعادة الطلب",
      why: "المتاح للبيع أقل من الحد.",
      who: "مدير المتجر",
      target: "المخزون › المخزون المنخفض",
      screen: "المخزون المنخفض",
    },
    counts: {
      title: "أمور تمنع تشغيل جلسات الجرد",
      why: "جلسات الجرد متوقفة وبعض ما تعتمد عليه غير جاهز.",
      who: "المالك أو مدير المؤسسة بصلاحية كل المتاجر",
      target: "المخزون › الجرد",
      screen: "الجرد في المخزون",
    },
  },
  trend: "آخر 14 يومًا",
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
  notPostedByStore: "غير مُرحَّل حسب المتجر (آخر 30 يومًا)",
  storesNow: "المتاجر الآن",
  selectStore: "اختر متجرًا لعرضه وحده",
  storeCol: "المتجر",
  shiftCol: "الوردية",
  lastWeekdayFull: (w) => (w ? `${w} الماضي (يوم كامل)` : "نفس اليوم الأسبوع الماضي (يوم كامل)"),
  issueTypes: "أنواع التنبيه",
  issueTypesNote: "عدد أنواع التنبيه المختلفة في المتجر، وليس عدد السجلات المتأثرة.",
  none: "لا شيء",
  open: (n) => `${n} مفتوحة`,
  noneOpen: "لا شيء مفتوح",
  typesN: (n, plus) => {
    if (plus) return `${n}+ أنواع`;
    const f = arForm(n);
    if (f === 0) return "نوع واحد";
    if (f === 1) return "نوعان";
    if (f === 2) return `${n} أنواع`;
    return f === 3 ? `${n} نوعًا` : `${n} نوع`;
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
  thisStoreTills: "أجهزة المتجر",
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
  affected: "المتاجر المتأثرة",
  firstRecords: "أول السجلات",
  handledIn: "يُعالَج في",
  viewOnlyFixedBy: "للاطلاع فقط. يتولّى الحل: ",
  recordsLoading: "جارٍ تحميل السجلات…",
  variance: "الفرق",
  // RT-1803 (owner-delegated 2026-12-11): DESIGN.md UX-12 writes money as "1,250.00 EGP" in both locales.
  currency: (c) => c,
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
  noSalesYet: "No sales received yet today.",
  unlistedStore: "A store no longer listed",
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
      connections: ["connection", "connections"],
      transfers: ["transfer", "transfers"],
      records: ["record", "records"],
      tills: ["till", "tills"],
      checks: ["check", "checks"],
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
  staleWhy: (m) => `Open for more than ${enMinutes(m)}, and nobody is signed in on the till now.`,
  wholeBusiness: "Covers every store",
  noScreen:
    "No screen lists these sales. Refresh in a few minutes. If the number does not fall, contact support.",
  tillNoName: "Till with no name",
  lastSeen: (s) => `Last seen ${enAge(s)} ago`,
  signal: {
    queue_stalled: {
      title: "Sales have stopped moving to the books",
      why: (a) =>
        `The tills sent these sales, but they are not being processed.${a === undefined ? "" : ` The oldest has waited ${enAge(a)}.`}`,
    },
    queue_behind: {
      title: "Sales are slow to reach the books",
      why: (a) =>
        `The tills sent these sales, and they are still waiting to be processed.${a === undefined ? "" : ` The oldest has waited ${enAge(a)}.`}`,
    },
    needs_repair: {
      title: "Sales that need a repair",
      why: () => "They reached the system but could not be processed. Open each one to repair it.",
    },
    heartbeat_stale: {
      title: "ERPNext is disconnected",
      why: () =>
        "The connection has stopped reporting. Sales will not reach the books until it is back.",
    },
    some_instances_stale: {
      title: "Some ERPNext connections are not answering",
      why: () =>
        "At least one connection works and others do not. Some sales may reach the books late.",
    },
    erp_unreachable_reported: {
      title: "ERPNext cannot be reached",
      why: () => "The connector is running, but it reports that it cannot reach ERPNext.",
    },
    never_seen: {
      title: "The ERPNext connection has not started",
      why: () => "It is set up, but it has never connected.",
    },
    transfers_delayed: {
      title: "Stock transfers are late",
      why: () => "They have been on the way for longer than the limit your organization set.",
    },
    postings_stuck: {
      title: "Stock transfers not in the books yet",
      why: () => "Their records have waited more than an hour to reach the books.",
    },
    postings_need_attention: {
      title: "Stock transfers need a review",
      why: () => "Some transfer records were refused or are not confirmed in the books.",
    },
  },
  source: {
    system: {
      title: "System status",
      why: "",
      who: "Owner or tenant admin",
      target: "",
      screen: "",
    },
    salesync: {
      title: "Sales moving to the books",
      why: "",
      who: "Owner or tenant admin",
      target: "Books › Sales to repair",
      screen: "Sales to repair",
    },
    erp: {
      title: "ERPNext connection",
      why: "",
      who: "Owner or tenant admin",
      target: "Books › Connection to ERPNext",
      screen: "Connection to ERPNext",
    },
    transfers: {
      title: "Stock transfers",
      why: "",
      who: "Owner or tenant admin",
      target: "Stock › Transfers",
      screen: "Transfers",
    },
    tills: {
      title: "Tills not sending data",
      why: "Nothing has arrived from them for more than a day. They may hold sales that are not counted yet.",
      who: "Store manager or tenant admin",
      target: "Stores & team › Tills",
      screen: "Tills",
    },
    posting: {
      title: "Sales not posted to the books yet",
      why: "Saved, but not in your books yet. Open one to see why. This count covers sales of the last 30 days; Books › Sync lists every open rejection, of any date.",
      who: "Owner or tenant admin",
      target: "Books › Sync › Rejected by ERPNext",
      screen: "Sync",
    },
    quarantine: {
      title: "Sales a till could not send",
      why: "The system refused them. They need a repair or a write-off.",
      who: "Owner or tenant admin",
      target: "Books › Posting & repairs",
      screen: "Repairs",
    },
    stale: {
      title: "Shift still open with nobody signed in",
      why: "The shift has been open for a long time, and nobody is signed in on the till now.",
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
      title: "Items below zero in ERPNext",
      why: "ERPNext's latest stock snapshot shows items below zero in some stores. These are not the Books reconciliation results.",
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

/**
 * The words of one row: its source's, unless the server gave a reason (RTV-27) or its threshold.
 * Sales waiting in the server's queue have no screen of their own, so their target is empty.
 */
export function rowCopyOf(
  c: TodayCopy,
  row: Pick<QueueRow, "def" | "signal">,
  staleMinutes: number | null,
): RowCopy {
  const base = c.source[row.def.id];
  if (row.signal) {
    const { reason, ageSeconds } = row.signal;
    const words = c.signal[reason];
    const waiting = reason === "queue_stalled" || reason === "queue_behind";
    return {
      ...base,
      title: words.title,
      why: words.why(ageSeconds),
      target: waiting ? "" : base.target,
    };
  }
  return row.def.id === "stale" && staleMinutes !== null
    ? { ...base, why: c.staleWhy(staleMinutes) }
    : base;
}
