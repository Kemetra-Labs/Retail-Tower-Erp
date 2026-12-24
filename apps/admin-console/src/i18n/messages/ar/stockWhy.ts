/**
 * Arabic copy for the "why this number" panel (RTV-54, VNext Stock › Reorder and Today).
 *
 * Glossary: as `reorder.ts` («أيام التغطية», «المبيع اليومي», «غير معروف»). A count is «جرد». The
 * panel says what the records show («ما تُظهره السجلات»), never a proven cause, and an untrusted
 * figure is «لا يُعتمد عليه», never "wrong". UX-12: Store is «المتجر», a till is «نقطة بيع».
 */
export const stockWhy = {
  "stockWhy.open": "لماذا؟",
  "stockWhy.openFor": "لماذا؟ {product}، {store}",
  "stockWhy.title": "لماذا هذا الرقم؟",
  "stockWhy.close": "إغلاق",
  "stockWhy.loading": "جارٍ قراءة السجلات",
  "stockWhy.error.failed": "تعذّر تحميل التفسير.",
  "stockWhy.error.notFound": "لا يتوفر تفسير لهذا المنتج في هذا المتجر.",

  "stockWhy.trusted.title": "يمكن الاعتماد على رقم المخزون",
  "stockWhy.trusted.body": "آخر جرد في {at}، ولا يعرف الخادم ما يخالفه منذ ذلك الحين.",
  "stockWhy.untrusted.title": "لا تعتمد على رقم المخزون بعد",
  "stockWhy.reason.tracked":
    "يُتابَع هذا المنتج بالتشغيلة أو الرقم التسلسلي، ولا يمكن جرد هذا النوع حتى الآن.",
  "stockWhy.reason.countRefused": "لم يُطبَّق آخر جرد معتمد على هذا المنتج، فلم يُصحَّح مخزونه.",
  "stockWhy.reason.countWaiting": "يوجد جرد أحدث لهذا المنتج في انتظار الاعتماد.",
  "stockWhy.reason.neverCounted": "لم يُجرَد هذا المنتج في هذا المتجر من قبل.",
  "stockWhy.reason.salesOff":
    "بيع منه أو أُرجع بعد آخر جرد، والمبيعات في هذا النشاط لا تُنقص المخزون المسجّل.",
  "stockWhy.reason.salesMissing": "توجد عملية بيع أو إرجاع بعد آخر جرد لا يشملها رقم المخزون.",
  "stockWhy.reason.saleHeld": "توجد عملية بيع موقوفة أو مرفوضة بعد آخر جرد، وقد تشمل هذا المنتج.",
  "stockWhy.reason.till": "لدى نقطة بيع في هذا المتجر عمليات لم تكتمل مزامنتها مع الخادم.",
  "stockWhy.reason.erp": "تحرّك مخزون هذا المنتج في ERPNext بعد آخر جرد، والحركة غير مسجّلة هنا.",
  "stockWhy.reason.countUnclear":
    "لا يُعرف أكانت إحدى حركات المخزون قبل آخر جرد أم بعده، فقد يحسبها الرقم مرتين أو لا يحسبها.",
  "stockWhy.reason.belowZero": "المخزون المسجّل أقل من صفر.",
  "stockWhy.reason.other": "لا يعتمد الخادم هذا الرقم، لسبب لا تعرفه هذه الصفحة بعد.",
  "stockWhy.salesOff": "المبيعات في هذا النشاط لا تُنقص المخزون المسجّل.",
  "stockWhy.salesOff.list":
    "المنتج الذي بيع منه بعد آخر جرد يظهر مخزونه أكبر من الموجود فعلًا. اجرده لتحصل على رقم يُعتمد عليه.",
  "stockWhy.salesOff.low":
    "المنتج الذي بيع منه بعد آخر جرد يظهر مخزونه أكبر من الموجود فعلًا، فقد يغيب عن هذه القائمة منتج منخفض المخزون. اجرده لتحصل على رقم يُعتمد عليه.",
  "stockWhy.notReliable": "لا يُعتمد عليه بعد",

  "stockWhy.facts": "الأرقام",
  "stockWhy.store": "المتجر",
  "stockWhy.onHand": "المخزون المسجّل",
  "stockWhy.cover": "أيام التغطية",
  "stockWhy.sold": "المبيع في الفترة",
  "stockWhy.velocity": "المبيع اليومي",
  "stockWhy.pace.last7": "المبيع اليومي في آخر 7 أيام",
  "stockWhy.pace.previous21": "المبيع اليومي في 21 يومًا قبلها",
  "stockWhy.inbound": "في الطريق",
  "stockWhy.lastDelivery": "آخر استلام",
  "stockWhy.lastDelivery.none": "لا يوجد استلام مسجّل",
  "stockWhy.lastDelivery.supplier": "{qty} من مورّد في {at}",
  "stockWhy.lastDelivery.transfer": "{qty} بتحويل في {at}",
  "stockWhy.lastCounted": "آخر جرد مُطبَّق",
  "stockWhy.lastCounted.never": "لا يوجد",
  "stockWhy.asked": "طلبات لم تُلبَّ",

  "stockWhy.causes": "ما تُظهره السجلات",
  "stockWhy.causes.note": "من سجلات الفترة {from} – {to}، وليس سببًا مؤكدًا.",
  "stockWhy.causes.none": "لا تُظهر السجلات سببًا مما تفحصه هذه الصفحة.",
  "stockWhy.cause.sellingFaster": "زاد البيع في آخر 7 أيام بمقدار {qty} عن المعدل السابق",
  "stockWhy.cause.transferredOut": "أُرسل إلى متاجر أخرى: {qty}",
  "stockWhy.cause.returnedToSupplier": "أُعيد إلى المورّد: {qty}",
  "stockWhy.cause.correctedDown": "خفّضه الجرد بمقدار {qty}",
  "stockWhy.cause.soldMore": "زاد المبيع على المستلم بمقدار {qty}",
  "stockWhy.cause.noDelivery": "لم يُستلم أي مخزون في هذه الفترة",

  "stockWhy.movements": "حركات المخزون في الفترة",
  "stockWhy.movements.none": "لا توجد حركات مخزون في هذه الفترة.",
  "stockWhy.movements.count": "عدد الحركات: {count}",
  "stockWhy.kind.sold": "مبيعات",
  "stockWhy.kind.customerReturns": "مرتجعات العملاء والإلغاءات",
  "stockWhy.kind.delivered": "استلام من المورّدين",
  "stockWhy.kind.returnedToSupplier": "إرجاع إلى المورّدين",
  "stockWhy.kind.transferredIn": "تحويلات واردة",
  "stockWhy.kind.transferredOut": "تحويلات صادرة",
  "stockWhy.kind.countCorrections": "تصحيحات الجرد",
  "stockWhy.kind.other": "حركات أخرى",

  "stockWhy.asOf": "محسوب في {at}",
} as const;
