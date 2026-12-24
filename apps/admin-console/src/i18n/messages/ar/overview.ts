import type { Messages } from "../types";

/**
 * Arabic copy for the Overview landing (RT-559, spec 009). The page links to
 * the screens that own the work; it never acts. Counts are noun-first
 * («الأصناف: 11») and a count read from one page of a longer list says
 * «أو أكثر», never a total. Snapshot words reuse the stock screen's copy
 * (`stock.*`), so «غير معروف» stays the shipped RT-178 wording.
 */
export const overview = {
  "overview.refresh": "تحديث",
  "overview.refreshing": "جارٍ التحديث…",

  // --- Attention ledger (P-1…P-4) --------------------------------------------
  "overview.attention.title": "ما يحتاج إلى متابعتك",
  "overview.attention.viewAll": "اعرض كل التنبيهات",
  "overview.attention.nothingForRole": "لا توجد عناصر متابعة متاحة لدورك في هذا النطاق.",
  "overview.count.exact": "{noun}: {count}",
  "overview.count.atLeast": "{noun}: {count} أو أكثر",
  "overview.count.none": "لا يوجد",
  "overview.count.unproven": "في القائمة المزيد للمراجعة",
  "overview.row.loading": "جارٍ التحميل…",
  "overview.row.failed": "تعذّر التحميل.",
  "overview.audit.title": "من غيّر ماذا",
  "overview.row.retry": "إعادة المحاولة",

  "overview.stock.label": "فروقات المخزون · {store}",
  "overview.stock.noun": "الأصناف السالبة",
  "overview.stock.asOf": "بتاريخ {asOf}",
  "overview.stock.open": "عرض فروقات المتجر",
  "overview.stock.none": "لا توجد متاجر لعرض فروقاتها.",
  "overview.stock.labelAll": "فروقات المخزون",
  "overview.stock.more": "بعض المتاجر لم تُعرض هنا. افتح فروقات المخزون لعرضها كلها.",
  "overview.stock.openAll": "عرض الفروقات كاملة",

  "overview.shift.label":
    "إقفالات ورديات فيها فرق بلا معتمِد مسجَّل، أو نقد إلغاءات للمراجعة (آخر 7 أيام)",
  "overview.shift.noun": "الإقفالات",
  "overview.shift.open": "مراجعة الإقفالات",

  "overview.unknown.label": "أصناف غير معروفة بانتظار المراجعة",
  "overview.unknown.noun": "الأصناف",
  "overview.unknown.open": "مراجعة الأصناف",
  "overview.forceClosed.label": "ورديات أُغلقت دون عدّ (آخر 30 يومًا)",
  "overview.forceClosed.noun": "الإغلاقات دون عدّ",
  "overview.forceClosed.open": "مراجعة الإغلاقات دون عدّ",
  "overview.readiness.label": "تفعيل الجرد",
  "overview.readiness.noun": "العوائق",
  "overview.readiness.open": "مراجعة العوائق",

  // --- Overview v2 (RT-970) ---------------------------------------------------
  "overview.unavailable": "غير متاح",
  "overview.panel.failed": "تعذّر تحميل هذا الجزء.",
  "overview.panel.retry": "إعادة المحاولة",

  "overview.greeting": "مرحبًا، {name}",

  "overview.kpi.label": "مؤشرات اليوم حتى الآن",
  "overview.kpi.transactions": "العمليات",
  "overview.kpi.context": "{scope} · اليوم حتى الآن · {date} · حتى {asOf}",
  "overview.kpi.scopeAll": "كل المتاجر",
  "overview.kpi.compareNote": "يُقارَن اليوم حتى الآن بيوم العمل السابق كاملًا.",
  "overview.kpi.up": "أعلى من يوم العمل السابق كاملًا ({value})",
  "overview.kpi.down": "أقل من يوم العمل السابق كاملًا ({value})",
  "overview.kpi.same": "مثل يوم العمل السابق كاملًا ({value})",
  "overview.kpi.previousUnknown": "يوم العمل السابق: غير متاح",
  "overview.kpi.mixed":
    "المتاجر في أيام عمل مختلفة، فلا يوجد «اليوم» واحد للنطاق. اختر متجرًا، أو افتح المبيعات اليومية.",
  "overview.kpi.none": "لا توجد متاجر في هذا النطاق.",
  "overview.kpi.sparkPeriod": "آخر 14 يوم عمل",
  "overview.kpi.sparkLabel": "اتجاه آخر 14 يوم عمل",
  "overview.kpi.sparkSummary":
    "المبيعات المستلمة بعملة {currency} خلال آخر 14 يوم عمل؛ الفجوات أيام لا تتضمنها القراءة.",

  "overview.pipeline.links": "شاشات مسار البيع",
  "overview.pipeline.devices": "الأجهزة الموثوقة: {count}",
  "overview.pipeline.devicesAtLeast": "الأجهزة الموثوقة: {count} أو أكثر",
  "overview.pipeline.posNote": "لا يُسجَّل آخر نشاط للجهاز، فلا يُعرض اتصاله.",
  "overview.pipeline.received": "عمليات اليوم: {count}",
  "overview.pipeline.posted": "مُرحَّلة: {posted} من {received}",
  "overview.pipeline.openDevices": "عرض الأجهزة",
  "overview.pipeline.openSales": "عرض المبيعات",
  "overview.pipeline.openRepair": "إصلاح المبيعات",
  "overview.pipeline.openConnection": "حالة الربط",

  "overview.trend.title": "المبيعات المستلمة: هذه الفترة مقابل السابقة",
  "overview.trend.question":
    "هل مبيعات أيام هذه الفترة أعلى أم أقل من الأيام نفسها في الفترة السابقة؟",
  "overview.trend.period": "الفترة",
  "overview.trend.days7": "7 أيام",
  "overview.trend.days14": "14 يومًا",
  "overview.trend.view": "طريقة العرض",
  "overview.trend.chart": "رسم",
  "overview.trend.table": "جدول",
  "overview.trend.summary":
    "خطّان للمبيعات المستلمة بعملة {currency}: آخر {days} يوم عمل بخط متصل، و{days} يوم عمل قبلها بخط متقطع. الفجوات أيام لا تتضمنها القراءة، والجدول يعرض الأرقام نفسها.",
  "overview.trend.current": "هذه الفترة",
  "overview.trend.previous": "الفترة السابقة",
  "overview.trend.difference": "الفرق: {value}",
  "overview.trend.colDay": "يوم العمل",
  "overview.trend.colSales": "المبيعات المستلمة ({currency})",
  "overview.trend.colPreviousDay": "اليوم نفسه في الفترة السابقة",
  "overview.trend.colPrevious": "الفترة السابقة ({currency})",
  "overview.trend.colDifference": "الفرق",
  "overview.trend.colState": "الحالة",
  "overview.trend.empty": "لا مبيعات مستلمة في هذه الأيام.",

  "overview.posting.title": "مبيعات اليوم في ERPNext",
  "overview.posting.question": "من مبيعات اليوم المستلمة، كم رحّلها ERPNext؟",
  "overview.posting.summary":
    "حلقة لمبيعات اليوم المستلمة وعددها {received} حسب حالة الترحيل إلى ERPNext. الجدول بجانبها يعرض عدد كل حالة ونسبتها.",
  "overview.posting.caption": "النسبة من {received} مبيعة مستلمة اليوم",
  "overview.posting.colState": "الحالة",
  "overview.posting.colCount": "العدد",
  "overview.posting.colShare": "النسبة",
  "overview.posting.center": "مستلمة اليوم",
  "overview.posting.none": "لم تُستلم مبيعات اليوم بعد.",

  "overview.recent.title": "آخر العمليات",
  "overview.recent.all": "كل المبيعات",
  "overview.recent.needsStore": "اختر متجرًا من مُبدِّل النطاق لعرض آخر عملياته.",
  "overview.recent.none": "لا مبيعات مستلمة لهذا المتجر في آخر 31 يوم عمل.",

  // --- Modern concept 1/6: the smart insight (rule 4) -------------------------
  "overview.insight.title": "ما يهم اليوم",
  "overview.insight.failedPosting": {
    zero: "لا توجد مبيعات فشل ترحيلها إلى ERPNext اليوم.",
    one: "مبيعة واحدة فشل ترحيلها إلى ERPNext اليوم.",
    two: "مبيعتان فشل ترحيلهما إلى ERPNext اليوم.",
    few: "{count} مبيعات فشل ترحيلها إلى ERPNext اليوم.",
    many: "{count} مبيعة فشل ترحيلها إلى ERPNext اليوم.",
    other: "{count} مبيعة فشل ترحيلها إلى ERPNext اليوم.",
  },
  "overview.insight.needsRepair": {
    zero: "لا توجد مبيعات تحتاج إلى إصلاح.",
    one: "مبيعة واحدة تحتاج إلى إصلاح.",
    two: "مبيعتان تحتاجان إلى إصلاح.",
    few: "{count} مبيعات تحتاج إلى إصلاح.",
    many: "{count} مبيعة تحتاج إلى إصلاح.",
    other: "{count} مبيعة تحتاج إلى إصلاح.",
  },
  "overview.insight.criticalStock": {
    zero: "لا توجد أصناف بمخزون حرج.",
    one: "صنف واحد بمخزون حرج.",
    two: "صنفان بمخزون حرج.",
    few: "{count} أصناف بمخزون حرج.",
    many: "{count} صنفًا بمخزون حرج.",
    other: "{count} صنف بمخزون حرج.",
  },
  "overview.insight.clear": "لا توجد مبيعات فاشلة الترحيل ولا مبيعات تحتاج إلى إصلاح اليوم.",

  // --- Overview v4 side column (RT-993) ----------------------------------------
  "overview.side.label": "العمود الجانبي للنظرة العامة",
  "overview.quick.title": "إجراءات سريعة",
  "overview.quick.salesDaily": "المبيعات اليومية المستلمة",
  "overview.quick.salesDailyNote": "مبيعات كل يوم عمل حسب المتجر والعملة.",
  "overview.quick.repair": "مبيعات تحتاج إلى إصلاح",
  "overview.quick.repairNote": "مبيعات لم يعالجها الخادم، لإعادة المحاولة أو الإصلاح.",
  "overview.quick.catalog": "كتالوج المؤسسة",
  "overview.quick.catalogNote": "أصناف الكتالوج وأسعارها وباركوداتها.",
  "overview.quick.operators": "المستخدمون",
  "overview.quick.operatorsNote": "أعضاء المؤسسة وأدوارهم.",
  "overview.soon": "قريبًا",
  "overview.stores.title": "المتاجر اليوم",
  "overview.stores.soon": "ستظهر هنا حصة كل متجر من مبيعات اليوم عندما يوفّرها الخادم.",
  "overview.lowStock.title": "مخزون منخفض",
  "overview.lowStock.summary": "{below} تحت حد إعادة الطلب، منها {critical} حرجة.",
  "overview.lowStock.levelText": "المتوفر {onHand}، حد إعادة الطلب {level} ({band})",
  "overview.lowStock.band.critical": "حرج",
  "overview.lowStock.band.low": "منخفض",
  "overview.lowStock.storeInactive": "متجر غير نشط",
  "overview.lowStock.truncated": "يُعرض {shown} من {total}.",
  "overview.lowStock.none": "لا يوجد صنف تحت حد إعادة الطلب.",
  "overview.lowStock.noneChecked": "لا يوجد صنف له مخزون مسجَّل تحت حد إعادة الطلب.",
  "overview.lowStock.unknown": {
    zero: "{count} صنف بلا مخزون مسجَّل بعد، فلا يمكن فحصه.",
    one: "صنف واحد بلا مخزون مسجَّل بعد، فلا يمكن فحصه.",
    two: "صنفان بلا مخزون مسجَّل بعد، فلا يمكن فحصهما.",
    few: "{count} أصناف بلا مخزون مسجَّل بعد، فلا يمكن فحصها.",
    many: "{count} صنفًا بلا مخزون مسجَّل بعد، فلا يمكن فحصها.",
    other: "{count} صنف بلا مخزون مسجَّل بعد، فلا يمكن فحصها.",
  },
  "overview.lowStock.negative": {
    zero: "{count} صنف بمخزون سالب وغير مرتَّب.",
    one: "صنف واحد بمخزون سالب وغير مرتَّب.",
    two: "صنفان بمخزون سالب وغير مرتَّبين.",
    few: "{count} أصناف بمخزون سالب وغير مرتَّبة.",
    many: "{count} صنفًا بمخزون سالب وغير مرتَّب.",
    other: "{count} صنف بمخزون سالب وغير مرتَّب.",
  },
  "overview.lowStock.unconfigured": "لم تُحدَّد حدود إعادة الطلب بعد، فلا يمكن تقييم المخزون المنخفض.",
} satisfies Messages;
