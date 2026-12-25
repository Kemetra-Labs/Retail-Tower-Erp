/**
 * Arabic copy for VNext Stock › Not selling (RTV-143): simple Arabic, short sentences.
 *
 * Glossary as `reorder.ts` and `stockWhy.ts`: a count is «جرد», a store is «المتجر», unknown is
 * «غير معروف». The list never says how long ago a product last sold: the server does not send it.
 */
export const notSelling = {
  "notSelling.title": "منتجات لا تُباع",
  "notSelling.lead":
    "لم يُبَع شيء خلال آخر {days} يومًا بعد خصم المرتجعات، أو لا نستطيع الجزم. الأطول انتظارًا أولًا.",
  "notSelling.notes.title": "اقرأ هذا أولًا",
  "notSelling.notes.received":
    "القائمة تشمل المبيعات التي وصلت إلى الخادم فقط. قد تكون لدى نقطة بيع مبيعات لم ترسلها بعد.",
  "notSelling.notes.shelf": "وهي لا تثبت أن البضاعة موجودة على الرف.",

  "notSelling.stores.title": "لم نفحص بعض المتاجر",
  "notSelling.stores.openedRecently": "{store}: افتُتح منذ أقل من {days} يومًا.",
  "notSelling.stores.noSales":
    "{store}: لم تصلنا منه مبيعات خلال {days} يومًا. ربما كان مغلقًا أو لم ترسل نقطة البيع بعد.",

  "notSelling.empty.title": "لا يوجد ما نعرضه",
  "notSelling.empty.body":
    "كل منتج قديم فحصناه بيع منه شيء خلال آخر {days} يومًا. البضاعة التي وصلت حديثًا، أو التي كان رصيدها المسجّل صفرًا قبل {days} يومًا، لا تظهر هنا.",
  "notSelling.empty.partialTitle": "لم نفحص كل المتاجر",
  "notSelling.empty.partialBody": "القائمة الفارغة لا تعني أن كل شيء يُباع.",
  "notSelling.error.failed": "تعذّر تحميل هذه القائمة.",
  "notSelling.error.notFound": "هذه القائمة غير متاحة لهذا النطاق.",

  "notSelling.lastArrival": "آخر وصول",
  "notSelling.arrivalUnknown": "تاريخ الوصول غير معروف",
  "notSelling.source.supplier": "من مورد",
  "notSelling.source.transfer": "تحويل من متجر آخر",
  "notSelling.source.manufactured": "تصنيع داخلي",
  "notSelling.source.manual_entry": "إدخال يدوي",

  "notSelling.status.retired": "منتج مسحوب",
  "notSelling.status.inactive": "منتج غير نشط",
  "notSelling.status.not_at_store": "غير معروض في هذا المتجر",
  "notSelling.cannotTell": "بيع بوحدة باسم آخر، فلا نستطيع الجزم.",
  "notSelling.soldReturned": "بيع ثم أُرجِع.",
  "notSelling.returns": "المرتجع أكثر من المبيع بمقدار {qty} {unit}.",

  "notSelling.suggestion": "الاقتراح",
  "notSelling.do.count": "اجرده",
  "notSelling.do.countAgain": "اجرده من جديد",
  "notSelling.do.countSales": "المبيعات لا تُنقص هذا المخزون. اجرده",
  "notSelling.do.approve": "اعتمد الجرد المنتظر",
  "notSelling.do.waitTill": "انتظر مزامنة نقطة البيع",
  "notSelling.do.held": "أنهِ البيع الموقوف إن كان ما زال مفتوحًا، ثم اجرده",
  "notSelling.do.heldOwner": "اطلب من المالك إنهاء البيع الموقوف",
  "notSelling.do.heldOwnerCount": "اطلب من المالك إنهاء البيع الموقوف، ثم اجرده",
  "notSelling.do.erp": "اجرده من جديد، أو اطلب من المالك تسوية حركة ERPNext",
  "notSelling.do.erpOwner": "اطلب من المالك تسوية حركة ERPNext",
  "notSelling.do.shelf": "راجع الرف",
  "notSelling.do.asked": "اجرده أولًا: طلبه عملاء وقيل لهم إنه غير موجود",
  "notSelling.do.unit": "راجع طريقة بيعه",
  "notSelling.do.offer": "فكّر في عرض",
  "notSelling.do.look": "راجعه",

  "notSelling.openCounts": "افتح الجرد",
  "notSelling.openCountsFor": "فتح الجرد في {store}",
  "notSelling.openHeld": "افتح المبيعات المرفوضة",
  "notSelling.offer.prepare": "جهّز عرضًا",
  "notSelling.offer.prepareFor": "تجهيز عرض على {product} في {store}",

  "notSelling.expiry.title": "منتهي الصلاحية أو قارب على الانتهاء",
  "notSelling.expiry.lead":
    "تشغيلات ما زالت مسجّلة كصالحة للبيع: المنتهية أولًا، ثم التي تنتهي خلال 30 يومًا.",
  "notSelling.expiry.note": "الكمية المسجّلة قد تكون أكثر أو أقل مما على الرف.",
  "notSelling.expiry.empty": "لا توجد تشغيلة مسجّلة منتهية أو تنتهي خلال 30 يومًا.",
  "notSelling.expiry.batch": "التشغيلة",
  "notSelling.expiry.serial": "الرقم التسلسلي",
  "notSelling.expiry.date": "تاريخ الانتهاء",
  "notSelling.expiry.status": "الحالة",
  "notSelling.expiry.expired": "منتهي",
  "notSelling.expiry.soon": "قارب على الانتهاء",
  "notSelling.expiry.expiredDays": {
    zero: "انتهى اليوم",
    one: "انتهى منذ يوم واحد",
    two: "انتهى منذ يومين",
    few: "انتهى منذ {count} أيام",
    many: "انتهى منذ {count} يومًا",
    other: "انتهى منذ {count} يوم",
  },
  "notSelling.expiry.today": "ينتهي اليوم",
  "notSelling.expiry.daysLeft": {
    zero: "ينتهي اليوم",
    one: "باقي يوم واحد",
    two: "باقي يومان",
    few: "باقي {count} أيام",
    many: "باقي {count} يومًا",
    other: "باقي {count} يوم",
  },
  "notSelling.expiry.recorded": "المسجّل {qty} {unit}، راجع الرف",
  "notSelling.expiry.unknownQty": "الكمية غير معروفة، راجع الرف",
  "notSelling.expiry.writeOff": "سجّل هالك",
  "notSelling.expiry.writeOffFor": "تسجيل هالك {product} في {store}",
  "notSelling.expiry.failed": "تعذّر تحميل قائمة الصلاحية.",
  "notSelling.expiry.notFound": "قائمة الصلاحية غير متاحة لهذا النطاق.",
} as const;
