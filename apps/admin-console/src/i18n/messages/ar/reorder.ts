/**
 * Arabic copy for the reorder proposals view (RT-1841, VNext Stock › Reorder).
 *
 * Glossary: a suggestion is «اقتراح» for a person to review, never «طلب شراء»: nothing is ordered,
 * reserved or sent. Days of cover is «أيام التغطية»; velocity is «المبيع اليومي». A turned-away
 * customer is «طلب لم يُلبَّ» (as in the lost-demand report, RT-1835) and is never called a sale.
 * Unknown is «غير معروف», never a zero. The figures are what the tills have sent so far
 * (`received_only`). UX-12: Store is «المتجر». Native Arabic review is RT-1727.
 */
export const reorder = {
  "reorder.title": "اقتراحات إعادة الطلب",
  "reorder.lead":
    "كم يومًا يكفي المخزون المتاح بمعدل البيع الأخير، وما الكمية المقترحة للوصول إلى التغطية المختارة؟",

  "reorder.options": "خيارات الاقتراح",
  "reorder.cover.label": "التغطية المستهدفة",
  "reorder.days": {
    zero: "صفر يوم",
    one: "يوم واحد",
    two: "يومان",
    few: "{count} أيام",
    many: "{count} يومًا",
    other: "{count} يوم",
  },

  "reorder.notice.title": "اقتراح للمراجعة، وليس طلب شراء",
  "reorder.notice.proposal":
    "يحسب الخادم كل رقم هنا. لا يُرسَل أي طلب ولا يُحجز أي مخزون، ولا تُحسب الكمية الدنيا للطلب ولا حجم العبوة ولا مدة التوريد ولا الميزانية.",
  "reorder.notice.received":
    "تشمل الأرقام ما وصل إلى الخادم فقط. قد تحتفظ نقطة بيع غير متصلة بمبيعات لم ترسلها بعد.",

  "reorder.context.asOf": "محسوب في {asOf}",
  "reorder.context.window": "فترة البيع: {from} – {to}",
  "reorder.context.target": "الهدف: {days}",

  "reorder.table.caption": "اقتراحات إعادة الطلب، الأقصر تغطية أولًا",
  "reorder.col.product": "المنتج",
  "reorder.col.store": "المتجر",
  "reorder.col.sold": "المبيع في الفترة",
  "reorder.col.velocity": "المبيع اليومي",
  "reorder.col.onHand": "المتاح للبيع",
  "reorder.col.cover": "أيام التغطية",
  "reorder.col.suggested": "الكمية المقترحة",
  "reorder.storeInactive": "متجر غير نشط",
  "reorder.unknown": "غير معروف",
  "reorder.inbound": "في الطريق: {qty} {unit}",
  "reorder.history.short": "أيام البيع المحسوبة: {count} من 28",
  "reorder.history.none": "لا توجد أيام بيع مكتملة بعد",

  "reorder.cover.noRecentSales": "لا مبيعات حديثة",
  "reorder.cover.noHistory": "غير معروف بعد: لا يوجد يوم مبيعات مكتمل",
  "reorder.cover.unknown": "غير معروف",
  "reorder.cover.unknownNoRecord": "غير معروف: لا يوجد سجل مخزون",
  "reorder.cover.unknownNegative": "غير معروف: المخزون المسجّل أقل من صفر",

  "reorder.flag.understate": "قد يكون الطلب أعلى من المبيعات",
  "reorder.flag.emptyShelf": "كان الرف فارغًا",
  "reorder.flag.asked": "طلبات لم تُلبَّ: {events}، الكمية المطلوبة: {qty}",
  "reorder.flag.askedNote": "لا تُضاف هذه الطلبات إلى المبيع: الطلب ليس بيعًا.",
  "reorder.flag.unitMismatch": "أسطر بوحدة أخرى لم تُحسب: {count}",

  "reorder.shown": "المعروض: {count}",
  "reorder.loadMore": "عرض المزيد",
  "reorder.empty.title": "لا توجد اقتراحات",
  "reorder.empty.body": "لا يوجد في هذا النطاق منتج بيع خلال آخر 28 يومًا أو له مخزون متاح للبيع.",
  "reorder.error.failed": "تعذّر تحميل اقتراحات إعادة الطلب.",
  "reorder.error.notFound": "اقتراحات إعادة الطلب غير متاحة لهذا النطاق.",

  "reorder.next.label": "لا تُنشئ هذه الصفحة أي طلب. للتنفيذ افتح:",
  "reorder.next.purchasing": "المشتريات (استلام بضاعة)",
  "reorder.next.transfers": "التحويلات بين المتاجر",

  "reorder.why.open": "لماذا؟",
  "reorder.why.openFor": "لماذا يوشك على النفاد؟ {product}، {store}",
  "reorder.why.title": "لماذا يوشك على النفاد؟",
  "reorder.why.close": "إغلاق",
  "reorder.why.error.failed": "تعذّر تحميل التفسير.",
  "reorder.why.error.notFound": "لا يتوفر تفسير لهذا المنتج في هذا المتجر.",

  "reorder.why.trusted": "المخزون المسجّل موثوق",
  "reorder.why.trustedBody":
    "تم جرده، وكل بيع له وصل إلى الخادم بعد الجرد محسوب في الرقم. لا يظهر فيه بيع سُجّل دون تحديد المنتج، ولا سرقة أو تلف لم يسجّله أحد.",
  "reorder.why.notTrusted": "لا يمكن الوثوق بالمخزون المسجّل بعد",
  "reorder.why.listNote":
    "ما زالت القائمة تعرض أيام تغطية وكمية مقترحة محسوبة من هذا الرقم. لا تعتمد عليهما لهذا المنتج.",
  "reorder.why.reason.noRecord": "لا يوجد سجل مخزون لهذا المنتج في هذا المتجر.",
  "reorder.why.reason.negative": "المخزون المسجّل أقل من صفر، أي أن شيئًا ما ينقصه.",
  "reorder.why.reason.tracked":
    "المنتج يُتابَع برقم تشغيلة أو رقم تسلسلي، ولا يمكن جرد هذا النوع في النظام بعد.",
  "reorder.why.reason.neverCounted":
    "لم يُجرد المنتج في هذا المتجر من قبل، فلم يُقارَن الرقم بما على الرف.",
  "reorder.why.reason.refusedSale":
    "توجد عملية بيع مرفوضة ما زالت تنتظر المراجعة. قد تشمل هذا المنتج، وهي غير محسوبة في الرقم.",
  "reorder.why.reason.writtenOffSale":
    "شُطبت عملية بيع مرفوضة تمّت بعد آخر جرد أو لا يُعرف وقتها. قد تشمل هذا المنتج، وهي غير محسوبة في الرقم.",
  "reorder.why.reason.countedWithHeld":
    "وقت آخر جرد كان في المتجر أيضًا مخزون تالف أو محجوز من هذا المنتج. هذا الجرد يخلط بين الاثنين، فقد يكون الرقم غير صحيح.",
  "reorder.why.reason.erpnextNotImported":
    "تغيّر المخزون في ERPNext بعد آخر جرد، وهذا التغيير غير محسوب في الرقم.",
  "reorder.why.reason.movedWhileCounting":
    "بيع المنتج أو تحرّك أثناء جرده، فقد يكون الجرد غير دقيق.",
  "reorder.why.reason.salesOff":
    "في هذا النشاط لا تُنقص المبيعات المخزون المسجّل. حدث بيع أو مرتجع أو إلغاء للمنتج بعد آخر جرد، فقد لا يطابق الرقم ما على الرف. وأي جرد جديد يبقى صحيحًا حتى البيع التالي فقط.",
  "reorder.why.reason.soldBefore":
    "حدث بيع أو مرتجع أو إلغاء للمنتج بعد آخر جرد وقبل أن تبدأ المبيعات في إنقاص المخزون المسجّل، وهذه العمليات غير محسوبة في الرقم.",
  "reorder.why.reason.recordedLate":
    "حركة ربما حدثت قبل آخر جرد سُجّلت بعده، أو تداخل جردان. قد تكون محسوبة مرتين في الرقم.",
  "reorder.why.reason.salesMissing":
    "عملية بيع أو مرتجع أو إلغاء واحدة على الأقل بعد آخر جرد لم تغيّر المخزون المسجّل، مثل بيع بوحدة أخرى.",
  "reorder.why.reason.other": "الخادم لا يثق بهذا الرقم.",

  "reorder.why.recorded": "المخزون المسجّل",
  "reorder.why.onTheWay": "في الطريق من متاجر أخرى",
  "reorder.why.lastCount": "آخر جرد",
  "reorder.why.neverCounted": "لم يُجرد من قبل",
  "reorder.why.salesLower": "المبيعات تُنقص المخزون المسجّل",
  "reorder.why.yes": "نعم",
  "reorder.why.no": "لا",
  "reorder.why.coverUnits": "غير معروضة: بعض المبيعات بوحدة أخرى",
  "reorder.why.coverNotJudged": "غير معروضة: المخزون غير موثوق",

  "reorder.why.causes": "ما الذي قد يفسّر ذلك",
  "reorder.why.noCause": "لا تُظهر السجلات سببًا واضحًا.",
  "reorder.why.cause.faster": "زادت سرعة بيعه في آخر 7 أيام عن الأسابيع الثلاثة السابقة.",
  "reorder.why.cause.left":
    "خُمس ما خرج من المتجر على الأقل لم يُبَع: نُقل إلى متجر آخر أو أُعيد إلى المورّد أو خُصم يدويًا.",
  "reorder.why.cause.noDelivery":
    "بيع منه، لكن لا يوجد استلام مسجّل خلال آخر 28 يومًا ولا شيء في الطريق من متجر آخر.",
  "reorder.why.pace":
    "المبيع اليومي: {recent} في آخر 7 أيام، و{earlier} في الأسابيع الثلاثة السابقة.",

  "reorder.why.moved": "ما تحرّك غير ذلك منذ {since}",
  "reorder.why.nothingMoved": "لا شيء غير المبيعات والمرتجعات والإلغاءات.",
  "reorder.why.lastReceived": "آخر استلام: {qty}، {at} ({kind}).",
  "reorder.why.neverReceived": "لا يوجد استلام مسجّل.",
  "reorder.why.kind.supplierReceipt": "استلام من مورّد",
  "reorder.why.kind.supplierReturn": "مرتجع إلى مورّد",
  "reorder.why.kind.transferIn": "وارد من متجر آخر",
  "reorder.why.kind.transferOut": "صادر إلى متجر آخر",
  "reorder.why.kind.added": "إضافة يدوية",
  "reorder.why.kind.removed": "خصم يدوي",
  "reorder.why.kind.takenOffSale": "أُوقف بيعه (تالف أو محجوز)",
  "reorder.why.kind.putBackOnSale": "أُعيد إلى البيع",
  "reorder.why.kind.count": "تصحيح من جرد",
  "reorder.why.kind.erpnext": "تغيير من ERPNext",
  "reorder.why.kind.other": "أخرى",
} as const;
