/**
 * Arabic copy for the lost-demand report (RT-1835, VNext Insights › Lost demand).
 *
 * Glossary: a lost-demand event is «طلب لم يُلبَّ» (a customer asked for an item the store could not
 * sell). It is never called a sale or a loss: the copy says it is a request, not a confirmed sale and
 * not an amount. `out_of_stock` is «نفد من المخزون»; `not_carried` is «لا يبيعه المتجر». The figures
 * are what the tills have sent so far (`received_only`), so no line calls them complete. UX-12: Store
 * is «المتجر».
 */
export const lostDemand = {
  "lostDemand.nav.label": "الطلبات غير المُلبّاة",
  "lostDemand.title": "الطلبات غير المُلبّاة",
  "lostDemand.q": "ما الأصناف التي طلبها العملاء ولم يتمكن المتجر من بيعها؟",

  "lostDemand.options": "خيارات التقرير",
  "lostDemand.groupBy.label": "التجميع حسب",
  "lostDemand.groupBy.item": "الصنف",
  "lostDemand.groupBy.reason": "السبب",
  "lostDemand.groupBy.store": "المتجر",
  "lostDemand.groupBy.day": "يوم العمل",
  "lostDemand.reason.label": "السبب",
  "lostDemand.reason.all": "كل الأسباب",
  "lostDemand.reason.outOfStock": "نفد من المخزون",
  "lostDemand.reason.notCarried": "لا يبيعه المتجر",

  "lostDemand.range.note": "الفترة 92 يوم عمل على الأكثر، تشمل يومَي البداية والنهاية.",
  "lostDemand.range.tooWide": "يغطي التقرير 92 يوم عمل على الأكثر. ضيّق النطاق.",
  "lostDemand.range.rejected":
    "رفض الخادم هذه الخيارات. استخدم تواريخ صحيحة، 92 يوم عمل على الأكثر.",

  "lostDemand.notice.title": "ما وصل من نقاط البيع حتى الآن",
  "lostDemand.notice.received":
    "تشمل هذه الأرقام الطلبات التي أرسلتها نقاط البيع فقط. قد تحتفظ نقطة بيع غير متصلة بطلبات لم ترسلها بعد.",
  "lostDemand.notice.notSales":
    "الطلب يعني أن عميلًا سأل عن صنف لم يتمكن المتجر من بيعه، وليس بيعًا مؤكدًا ولا مبلغًا خسره المتجر.",

  "lostDemand.context.store": "المتجر: {name}",
  "lostDemand.context.allStores": "كل متاجر نطاقك",
  "lostDemand.context.storeCount": "متاجر وصلت منها طلبات: {count}",
  "lostDemand.truncated":
    "يعرض الجدول أعلى {shown} مجموعة فقط وتوجد مجموعات أخرى. ضيّق الفترة أو اختر سببًا لرؤية الباقي. الإجمالي يشمل كل الطلبات.",

  "lostDemand.table.caption": "الطلبات التي لم يتمكن المتجر من تلبيتها",
  "lostDemand.col.events": "عدد الطلبات",
  "lostDemand.col.quantity": "الكمية المطلوبة",
  "lostDemand.col.first": "أول طلب",
  "lostDemand.col.last": "آخر طلب",
  "lostDemand.col.next": "الخطوة التالية",
  "lostDemand.row.total": "الإجمالي",

  "lostDemand.subject.product": "صنف {id}",
  "lostDemand.subject.barcode": "باركود",
  "lostDemand.subject.text": "كتبه الكاشير، غير متحقَّق منه",
  "lostDemand.subject.store": "متجر {id}",

  "lostDemand.lowStock": "عرض المخزون المنخفض",

  "lostDemand.empty.title": "لا توجد طلبات في هذه الفترة",
  "lostDemand.empty.body":
    "لم تُرسل أي نقطة بيع طلبًا لم يُلبَّ لهذه الفترة وهذه الخيارات. قد ترسل نقطة بيع غير متصلة طلبات لاحقًا.",
} as const;
