import { RUNOUT_DAYS } from "@/attention/todayPanels";
import { type Locale, useLocale } from "@/i18n";
import type { UnusualKind } from "@/lib/unusual-results-queries";
import { arForm, arMinutes } from "../arabicCount";
import { fmtInt } from "./format";
import type { QueueRow, Signal, SignalReason, SourceId, Tier, Unit, Waiting } from "./queue";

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
  why: (s: Pick<Signal, "ageSeconds" | "limitDays">) => string;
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
  /** RTV-67: the name of the morning summary region. */
  briefingLabel: string;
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
  period: Record<"day" | "7d" | "30d", string>;
  /** RTV-82: what is out of pattern on a store's judged day (`day` is its business date). */
  unusualKind: (kind: UnusualKind, day: string) => string;
  /** The server's figure beside the usual one, the median of `weeks` same weekdays. */
  againstUsual: (value: string, usual: string, weeks: number) => string;
  tillNotHeard: string;
  /** RTV-83: the member's own morning summary email. */
  emailSummary: string;
  emailSummaryNote: string;
  /** The sender is switched off: the choice is kept and nothing is sent. */
  emailNotSending: string;
  emailNotSaved: string;
  unit: (u: Unit, n: number | undefined) => string;
  couldNot: string;
  requestId: string;
  retry: string;
  loadingRows: string;
  allClear: string;
  allClearBody: string;
  /** RTV-40: a sale does not always reduce the recorded stock, so "none found" is not proof. */
  stockNote: string;
  nothingForRole: string;
  nothingForRoleBody: string;
  source: Record<SourceId, SourceCopy>;
  signal: Record<SignalReason, SignalCopy>;
  /** RTV-27: the server counts a system failure for the whole business and names no store. */
  wholeBusiness: string;
  /** RTV-30: the oldest waiting write-off and the blocked ones, beside that row's words. */
  waitingNote: (w: Waiting) => string[];
  noScreen: string;
  tillNoName: string;
  lastSignal: (seconds: number) => string;
  noneLeft: string;
  /** `days` is the server's figure, with one decimal. */
  daysLeft: (days: string) => string;
  /** Shown with a store selected, when the row counts the whole business. */
  widenHint: string;
  /** Nothing was found, but not everything was read: these words claim no failure. */
  unproven: Partial<Record<SourceId, Pick<SourceCopy, "title" | "why">>>;
  /** The same, for a source with no words of its own. */
  notConfirmed: (title: string) => Pick<SourceCopy, "title" | "why">;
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
  posting: Record<"posted" | "pending" | "failed" | "unknown" | "before_books_start", string>;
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

/** After منذ or «أكثر من» (genitive). */
const arDays = (n: number): string =>
  ["يوم", "يومين", `${n} أيام`, `${n} يومًا`, `${n} يوم`][arForm(n)];

/** After منذ (genitive). Hours and days start at two, so the singular is never needed. */
const arAge = (seconds: number): string => {
  const { unit, n } = ageParts(seconds);
  if (unit === "m") return arMinutes(n);
  const f = arForm(n);
  if (unit === "h") return f === 1 ? "ساعتين" : f === 2 ? `${n} ساعات` : `${n} ساعة`;
  return arDays(n);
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
  briefingLabel: "ملخص الصباح",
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
  period: { day: "آخر يوم مكتمل", "7d": "آخر 7 أيام", "30d": "آخر 30 يومًا" },
  unusualKind: (kind, day) => {
    if (kind === "sales_below") return `مبيعات أقل من المعتاد · ${day}`;
    if (kind === "sales_above") return `مبيعات أعلى من المعتاد · ${day}`;
    return `إلغاءات ومرتجعات أكثر من المعتاد · ${day}`;
  },
  againstUsual: (value, usual, weeks) => `${value}، والمعتاد ${usual} (وسيط ${weeks} أسابيع)`,
  tillNotHeard: "لم تصل إشارة من إحدى نقاط البيع، فقد تكون الأرقام ناقصة.",
  emailSummary: "أرسل لي ملخصًا صباحيًا بالبريد",
  emailSummaryNote: "رسالة واحدة على الأكثر يوميًا، بلغة الواجهة الحالية.",
  emailNotSending: "الإرسال متوقف حاليًا. اختيارك محفوظ.",
  emailNotSaved: "لم يُحفظ. حاول مرة أخرى.",
  waitingNote: ({ days, blocked }) => {
    const old = days === undefined || days === 0 ? "" : `أقدمها منذ ${arDays(days)}.`;
    const stuck = blocked > 0 ? `لا يمكن الموافقة على ${fmtInt(blocked)} منها.` : "";
    return [old, stuck].filter(Boolean);
  },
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
      requests: ["طلب", "طلبان", "طلبات", "طلبًا", "طلب"],
    };
    return words[u][arForm(n ?? 0)];
  },
  couldNot: "تعذّر التحقق من هذا",
  requestId: "الرقم المرجعي",
  retry: "حاول مرة أخرى",
  loadingRows: "جارٍ التحميل…",
  allClear: "لا شيء ينتظرك",
  allClearBody: "لا بنود عاجلة، ولا ما يحتاج قرارًا، ولا ما يستدعي المتابعة في هذا النطاق.",
  stockNote:
    "قرب النفاد محسوب فقط للأصناف التي لها مبيعات حديثة ورقم مخزون يُعتمد عليه: جُردت، ولا يُعرف ما يخالف الجرد منذ ذلك الحين. وقد ينفد أي صنف آخر دون أن يظهر هنا.",
  nothingForRole: "لا شيء لعرضه هنا",
  nothingForRoleBody: "لا توجد بنود متاحة لدورك في هذه الصفحة.",
  staleWhy: (m) =>
    `الوردية مفتوحة منذ أكثر من ${arMinutes(m)}، ولا يظهر للنظام تسجيل دخول نشط لها.`,
  wholeBusiness: "على مستوى المؤسسة كلها",
  noScreen:
    "لا توجد شاشة تعرض هذه المبيعات. حدّث الصفحة بعد بضع دقائق، وإن لم ينخفض العدد فتواصل مع الدعم.",
  tillNoName: "جهاز بلا اسم",
  lastSignal: (s) => `آخر إشارة منذ ${arAge(s)}`,
  noneLeft: "نفد المتاح للبيع",
  daysLeft: (d) => `أيام التغطية: ${d}`,
  widenHint: "هذا العدد للمؤسسة كلها. اختر «كل المتاجر» لترى كل السجلات.",
  notConfirmed: (t) => ({
    title: `${t}: لم يكتمل الفحص`,
    why: "تعذّر فحص جزء من البيانات، فلا يمكن تأكيد وجود مشكلة أو عدم وجودها.",
  }),
  unproven: {
    runout: {
      title: "أيام التغطية غير معروفة لكل الأصناف",
      why: "بعض الأصناف لا يُعتمد على رقم مخزونها بعد أو بلا سجل مخزون أو لا يوجد لها سجل مبيعات صالح أو بيعت بوحدة أخرى، أو القائمة أطول مما تقرؤه هذه الصفحة. تعرضها صفحة إعادة الطلب، وزر «لماذا؟» يوضح السبب.",
    },
    tills: {
      title: "لم تُفحص كل أجهزة الكاشير",
      why: "عدد الأجهزة أكبر مما تقرؤه هذه الصفحة. كل ما قُرئ منها أرسل إشارة خلال آخر يوم أو لم يبدأ بعد.",
    },
    stale: {
      title: "لم تُفحص كل الورديات المفتوحة",
      why: "عدد الورديات أكبر مما تقرؤه هذه الصفحة. لا تحتاج أي وردية مما قُرئ إلى إغلاق إجباري.",
    },
  },
  signal: {
    queue_stalled: {
      title: "بعض المبيعات عالق في طريقه إلى الحسابات",
      why: ({ ageSeconds: a }) =>
        a === undefined
          ? "وصلت من الأجهزة وما زالت تنتظر المعالجة."
          : `وصلت من الأجهزة وما زالت تنتظر المعالجة. أقدمها ينتظر منذ ${arAge(a)}.`,
    },
    queue_behind: {
      title: "مبيعات متأخرة في طريقها إلى الحسابات",
      why: ({ ageSeconds: a }) =>
        a === undefined
          ? "وصلت من الأجهزة وما زالت تنتظر المعالجة."
          : `وصلت من الأجهزة وما زالت تنتظر المعالجة. أقدمها ينتظر منذ ${arAge(a)}.`,
    },
    needs_repair: {
      title: "مبيعات تحتاج إلى إصلاح",
      why: () => "وصلت إلى النظام ولم تكتمل معالجتها. افتح كل عملية لإصلاحها.",
    },
    heartbeat_stale: {
      title: "لا إشارة من موصّل ERPNext",
      why: () => "توقّف الموصّل عن إرسال إشارته. قد لا تصل المبيعات إلى الحسابات.",
    },
    some_instances_stale: {
      title: "لا إشارة من بعض اتصالات ERPNext",
      why: () => "اتصال واحد على الأقل يرسل إشارته، وغيره لا يرسلها. قد تتأخر بعض المبيعات.",
    },
    erp_unreachable_reported: {
      title: "الموصّل لا يصل إلى ERPNext",
      why: () => "الموصّل يعمل، لكنه يبلّغ بأنه لا يستطيع الوصول إلى ERPNext.",
    },
    never_seen: {
      title: "اتصال ERPNext لم يبدأ بعد",
      why: () => "الاتصال معدّ، لكن لم تصل منه أي إشارة حتى الآن.",
    },
    transfers_delayed: {
      title: "تحويلات مخزون متأخرة",
      why: ({ limitDays: d }) =>
        d === undefined
          ? "ما زالت في الطريق منذ مدة أطول من الحد."
          : `ما زالت في الطريق منذ أكثر من ${arDays(d)}.`,
    },
    postings_stuck: {
      title: "تحويلات مخزون لم تُسجَّل في الحسابات بعد",
      why: () => "سجلات هذه التحويلات تنتظر الوصول إلى الحسابات منذ أكثر من ساعة.",
    },
    postings_need_attention: {
      title: "تحويلات مخزون تحتاج إلى مراجعة",
      why: () => "رُفض بعض سجلات التحويل، أو لم يتأكد تسجيله، أو لم يُرسل إلى الحسابات أصلًا.",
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
      target: "",
      screen: "",
    },
    repair: {
      title: "مبيعات تحتاج إلى إصلاح",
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
    unusual: {
      title: "متاجر خارج المعتاد",
      why: "آخر يوم مكتمل بعيد عن نفس يوم الأسبوع قبله. تُحسب فقط المبيعات التي وصلت إلى النظام.",
      who: "المالك أو مسؤول النشاط أو مدير المتجر",
      target: "المبيعات",
      screen: "المبيعات",
    },
    writeoffs: {
      title: "طلبات مخزون تنتظر الموافقة",
      why: "لن يتغيّر شيء إلا بعد الموافقة.",
      who: "المالك أو مدير المؤسسة أو مدير المتجر",
      target: "المخزون › الشطب",
      screen: "الشطب",
    },
    writeoffsExpired: {
      title: "طلبات مخزون لك انتهت مدتها",
      why: "لم يُبتّ فيها ولم يتغيّر المخزون. اطلبها من جديد إن بقيت لازمة أو أغلقها، وقد تظهر في القائمة طلبات غيرك أيضًا.",
      who: "من سجّل الطلب",
      target: "المخزون › الشطب",
      screen: "الشطب",
    },
    transfers: {
      title: "تحويلات المخزون",
      why: "",
      who: "المالك أو مدير المؤسسة",
      target: "المخزون › التحويلات",
      screen: "التحويلات",
    },
    tills: {
      title: "أجهزة كاشير بلا إشارة",
      why: "لم تصل منها إشارة تشغيل منذ أكثر من يوم. قد تكون عليها مبيعات لم تصل بعد.",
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
      title: "وردية ما زالت مفتوحة بلا تسجيل دخول نشط",
      why: "الوردية مفتوحة منذ مدة طويلة، ولا يظهر للنظام تسجيل دخول نشط لها.",
      who: "المالك أو مدير المؤسسة (الإغلاق الإجباري)",
      target: "المتاجر والفريق › أجهزة الكاشير",
      screen: "الورديات المفتوحة",
    },
    variance: {
      title: "ورديات أُغلقت وتحتاج مراجعة",
      why: "فرق نقدي لم يُعتمد بعد، أو نقد إلغاءات يحتاج مراجعة.",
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
    runout: {
      title: "أصناف تنفد قريبًا",
      why: `بحسب المخزون المسجل ومعدل البيع الأخير، المتاح منها يكفي أقل من ${RUNOUT_DAYS} أيام أو نفد بالفعل. لا يشمل العدد ما ستغطيه تحويلات في الطريق.`,
      who: "مدير المتجر",
      target: "المخزون › إعادة الطلب",
      screen: "اقتراحات إعادة الطلب",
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
  posting: {
    posted: "مُرحَّل",
    pending: "قيد الترحيل",
    failed: "متعثر",
    unknown: "لم يتأكد بعد",
    before_books_start: "قبل بدء الدفاتر",
  },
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
  briefingLabel: "Morning summary",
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
  period: { day: "The last full day", "7d": "Last 7 days", "30d": "Last 30 days" },
  unusualKind: (kind, day) => {
    if (kind === "sales_below") return `Sales below usual · ${day}`;
    if (kind === "sales_above") return `Sales above usual · ${day}`;
    return `More voids and returns than usual · ${day}`;
  },
  againstUsual: (value, usual, weeks) => `${value}; usually ${usual} (median of ${weeks} weeks)`,
  tillNotHeard: "A till has not been heard from, so figures may be incomplete.",
  emailSummary: "Email me a morning summary",
  emailSummaryNote: "At most one email a day, in the language you use now.",
  emailNotSending: "Sending is switched off for now. Your choice is kept.",
  emailNotSaved: "Not saved. Try again.",
  waitingNote: ({ days, blocked }) => {
    const old =
      days === undefined || days === 0
        ? ""
        : `Oldest waiting ${days} ${days === 1 ? "day" : "days"}.`;
    const stuck = blocked > 0 ? `${blocked} cannot be approved.` : "";
    return [old, stuck].filter(Boolean);
  },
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
      requests: ["request", "requests"],
    };
    return words[u][n === 1 ? 0 : 1];
  },
  couldNot: "Could not check this",
  requestId: "Request ID",
  retry: "Try again",
  loadingRows: "Loading…",
  allClear: "Nothing is waiting for you",
  allClearBody: "Nothing urgent, nothing to decide and nothing to watch in this scope.",
  stockNote:
    "Running out is judged only for items with recent sales and a stock figure that can be relied on: counted, with nothing known to contradict it since. Any other item can run out without showing here.",
  nothingForRole: "Nothing to show here",
  nothingForRoleBody: "No items are available to your role on this page.",
  staleWhy: (m) =>
    `Open for more than ${enMinutes(m)}, and the system sees no active sign-in for it.`,
  wholeBusiness: "Whole business",
  noScreen:
    "No screen lists these sales. Refresh in a few minutes. If the number does not fall, contact support.",
  tillNoName: "Till with no name",
  lastSignal: (s) => `Last signal ${enAge(s)} ago`,
  noneLeft: "None left to sell",
  daysLeft: (d) => `Days of cover: ${d}`,
  widenHint: "This number is for the whole business. Select All stores to see every record.",
  notConfirmed: (t) => ({
    title: `${t}: not fully checked`,
    why: "Part of this could not be checked, so it is not confirmed either way.",
  }),
  unproven: {
    runout: {
      title: "Days of cover are not known for every item",
      why: "Some items have a stock figure you cannot rely on yet, no stock record, no usable sales history or sales in another unit, or the list is longer than this page reads. Reorder shows which, and Why? says the reason.",
    },
    tills: {
      title: "Not every till was checked",
      why: "There are more tills than this page reads. Each one it read sent a signal in the last day or has not started yet.",
    },
    stale: {
      title: "Not every open shift was checked",
      why: "There are more shifts than this page reads. None of the ones it read needs a force close.",
    },
  },
  signal: {
    queue_stalled: {
      title: "Some sales are stuck on the way to the books",
      why: ({ ageSeconds: a }) =>
        `The tills sent them, and they are still waiting to be processed.${a === undefined ? "" : ` The oldest has waited ${enAge(a)}.`}`,
    },
    queue_behind: {
      title: "Sales are slow to reach the books",
      why: ({ ageSeconds: a }) =>
        `The tills sent them, and they are still waiting to be processed.${a === undefined ? "" : ` The oldest has waited ${enAge(a)}.`}`,
    },
    needs_repair: {
      title: "Sales that need a repair",
      why: () => "They reached the system but could not be processed. Open each one to repair it.",
    },
    heartbeat_stale: {
      title: "No signal from the ERPNext connector",
      why: () => "The connector has stopped reporting. Sales may not be reaching the books.",
    },
    some_instances_stale: {
      title: "No signal from some ERPNext connections",
      why: () =>
        "At least one connection is sending its signal and others are not. Some sales may be late.",
    },
    erp_unreachable_reported: {
      title: "The connector cannot reach ERPNext",
      why: () => "The connector is running, but it reports that it cannot reach ERPNext.",
    },
    never_seen: {
      title: "The ERPNext connection has not started",
      why: () => "It is set up, but no signal has ever arrived from it.",
    },
    transfers_delayed: {
      title: "Stock transfers are late",
      why: ({ limitDays: d }) =>
        d === undefined
          ? "They have been on the way for longer than the limit."
          : `They have been on the way for more than ${d} ${d === 1 ? "day" : "days"}.`,
    },
    postings_stuck: {
      title: "Stock transfers not in the books yet",
      why: () => "Their records have waited more than an hour to reach the books.",
    },
    postings_need_attention: {
      title: "Stock transfers need a review",
      why: () =>
        "Some transfer records were refused, are not confirmed, or were never sent to the books.",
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
      target: "",
      screen: "",
    },
    repair: {
      title: "Sales that need a repair",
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
    unusual: {
      title: "Stores out of pattern",
      why: "Their last full day is far from the same weekday before. Only sales the system has received are counted.",
      who: "The owner, a tenant admin or a store manager",
      target: "Sales & cash",
      screen: "Sales",
    },
    writeoffs: {
      title: "Stock requests waiting for approval",
      why: "Nothing changes until they are approved.",
      who: "The owner, a tenant admin or a store manager",
      target: "Stock › Write-offs",
      screen: "Write-offs",
    },
    writeoffsExpired: {
      title: "Your stock requests expired",
      why: "Nobody decided them and stock did not change. Ask again for yours if still needed, or close them; the list may also show other people's.",
      who: "Whoever recorded them",
      target: "Stock › Write-offs",
      screen: "Write-offs",
    },
    transfers: {
      title: "Stock transfers",
      why: "",
      who: "Owner or tenant admin",
      target: "Stock › Transfers",
      screen: "Transfers",
    },
    tills: {
      title: "Tills with no signal",
      why: "No health signal has arrived from them for more than a day. They may hold sales that are not counted yet.",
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
      title: "Shift still open with no active sign-in",
      why: "The shift has been open for a long time, and the system sees no active sign-in for it.",
      who: "Owner or tenant admin (force close)",
      target: "Stores & team › Tills",
      screen: "Open shifts",
    },
    variance: {
      title: "Closed shifts that need a look",
      why: "A cash variance that is not approved yet, or void cash to check.",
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
    runout: {
      title: "Items running out soon",
      why: `By recorded stock and recent sales, these last less than ${RUNOUT_DAYS} days or are already gone. Items that a transfer on its way will cover are not counted.`,
      who: "Store manager",
      target: "Stock › Reorder",
      screen: "Reorder suggestions",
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
  posting: {
    posted: "Posted",
    pending: "Waiting",
    failed: "Failed",
    unknown: "Not confirmed",
    before_books_start: "Before the books start",
  },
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
 * The words of one row: its source's, unless the server gave a reason (RTV-27) or its threshold, or
 * the read proved nothing (no number), where the source's words would claim a failure nobody saw.
 */
export function rowCopyOf(
  c: TodayCopy,
  row: Pick<QueueRow, "def" | "signal" | "state" | "n">,
  staleMinutes: number | null,
): RowCopy {
  const { id } = row.def;
  const base = c.source[id];
  if (row.signal) {
    const words = c.signal[row.signal.reason];
    return { ...base, title: words.title, why: words.why(row.signal) };
  }
  if (row.state === "row" && row.n === undefined) {
    return { ...base, ...(c.unproven[id] ?? c.notConfirmed(base.title)) };
  }
  return id === "stale" && staleMinutes !== null
    ? { ...base, why: c.staleWhy(staleMinutes) }
    : base;
}
