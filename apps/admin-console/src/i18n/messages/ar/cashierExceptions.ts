/**
 * Arabic copy for the cashier exceptions view (RT-1838, VNext Insights › Cashier exceptions).
 *
 * Glossary: an exception is «استثناء» (a void, a return, a manual discount, a manager approval, a
 * forced close or a close with a cash variance). A rate is «معدل», always with its numerator and
 * denominator. The store median is «وسيط المتجر», a neutral reference, never a target. The copy never
 * ranks, scores or accuses a person: a high rate is a reason to look, not proof of misconduct. The
 * figures are what the server had received (`received_only`), so no line calls them complete.
 * UX-12: Store is «المتجر», Cashier is «الكاشير».
 */
export const cashierExceptions = {
  "cashierExceptions.nav.label": "استثناءات الكاشير",
  "cashierExceptions.title": "استثناءات الكاشير",
  "cashierExceptions.q": "ما معدلات الإلغاء والمرتجع والخصم لكل كاشير مقارنةً بوسيط متجره؟",

  "cashierExceptions.range.note": "الفترة 92 يومًا على الأكثر، تشمل يومَي البداية والنهاية.",
  "cashierExceptions.range.tooWide": "يغطي التقرير 92 يومًا على الأكثر. ضيّق النطاق.",
  "cashierExceptions.range.rejected":
    "رفض الخادم هذه الفترة. استخدم تواريخ صحيحة، 92 يومًا على الأكثر.",

  "cashierExceptions.notice.title": "سبب للمراجعة، وليس دليلًا",
  "cashierExceptions.notice.look":
    "المعدل المرتفع سبب للنظر في الأمر، وليس دليلًا على سوء تصرف. كاشير مكتب المرتجعات أو الوردية المسائية يسجّل مرتجعات وإلغاءات أكثر لأسباب مشروعة.",
  "cashierExceptions.notice.noRank":
    "لا يرتّب هذا التقرير الكاشير ولا يقيّمه. الصفوف مرتبة حسب المتجر ثم المستخدم، والمقارنة الوحيدة هي وسيط المتجر.",
  "cashierExceptions.notice.floor":
    "لا يظهر المعدل إلا لمن سجّل {floor} عملية بيع مستلمة على الأقل في الفترة. الإلغاء والمرتجع والموافقات تُحسب لكل بيع مستلم، لذا قد تتجاوز 100%.",
  "cashierExceptions.notice.received":
    "تشمل الأرقام ما استلمه الخادم فقط حتى وقت القراءة. ما يلي لا تشمله الأرقام:",
  "cashierExceptions.gap.unsynced": "عمليات ما زالت محفوظة على نقطة بيع ولم تُرسل بعد.",
  "cashierExceptions.gap.discounts":
    "الخصومات اليدوية التي لم يسجّل الخادم مصدرها (من نقاط بيع أقدم): قد يكون الصفر غير مسجَّل.",
  "cashierExceptions.gap.approvals":
    "موافقات المدير التي لم تصل إلى سجل التدقيق المركزي (من نقاط بيع أقدم): قد يكون الصفر غير مسجَّل.",
  "cashierExceptions.gap.other": "قيد آخر ذكره الخادم على هذه الأرقام.",
  "cashierExceptions.notice.drill":
    "«عرض المبيعات» يفتح إيصالات الكاشير في آخر يوم من الفترة؛ اختر يومًا آخر من هناك. تُدرج الإيصالات المبيعات التي أنشأها الكاشير، ومنها الملغاة، لذا قد لا تتطابق الأعداد.",

  "cashierExceptions.context.store": "المتجر: {name}",
  "cashierExceptions.context.allStores": "كل متاجر نطاقك",
  "cashierExceptions.context.period": "الفترة: {from} – {to}",

  "cashierExceptions.table.caption": "استثناءات كل كاشير مع وسيط متجره",
  "cashierExceptions.col.cashier": "الكاشير",
  "cashierExceptions.rate.voids": "الإلغاءات",
  "cashierExceptions.rate.returns": "المرتجعات",
  "cashierExceptions.rate.discounts": "مبيعات بخصم يدوي",
  "cashierExceptions.rate.approvals": "موافقات المدير",
  "cashierExceptions.rate.forcedCloses": "إغلاق إجباري للوردية",
  "cashierExceptions.rate.variance": "إغلاق بفرق نقدي",
  "cashierExceptions.base.sales": "لكل بيع مستلم",
  "cashierExceptions.base.shifts": "لكل وردية مغلقة",
  "cashierExceptions.base.closes": "لكل إغلاق بعدّ",

  "cashierExceptions.person.unnamed": "مستخدم {id}",
  "cashierExceptions.person.store": "المتجر: {name}",
  "cashierExceptions.person.storeRef": "متجر {id}",
  "cashierExceptions.person.sales": "المبيعات المستلمة: {count}",
  "cashierExceptions.person.belowFloor": "أقل من {floor} بيعًا: لا تظهر المعدلات",
  "cashierExceptions.person.drill": "عرض المبيعات",
  "cashierExceptions.person.drillFor": "عرض المبيعات: {name}",

  "cashierExceptions.cell.tooFew": "مبيعات قليلة جدًا",
  "cashierExceptions.cell.noBase": "لا شيء يُقاس عليه",
  "cashierExceptions.cell.median": "وسيط المتجر: {value}",
  "cashierExceptions.cell.noMedian": "لا وسيط للمتجر",

  "cashierExceptions.shown": "المعروض: {count}",
  "cashierExceptions.loadMore": "عرض المزيد",
  "cashierExceptions.empty.title": "لا استثناءات في هذه الفترة",
  "cashierExceptions.empty.body":
    "لم يستلم الخادم أي بيع أو استثناء لكاشير في هذه الفترة. قد ترسل نقطة بيع غير متصلة عمليات لاحقًا.",
  "cashierExceptions.error.failed": "تعذّرت قراءة استثناءات الكاشير.",
  "cashierExceptions.error.notFound": "هذا التقرير غير متاح لهذا النطاق.",
} as const;
