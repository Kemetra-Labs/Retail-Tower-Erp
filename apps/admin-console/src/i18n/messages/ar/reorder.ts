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
    "يحسب الخادم كل رقم هنا. لا يُرسَل أي طلب ولا يُحجز أي مخزون. يحسب الاقتراح أوامر الشراء المفتوحة، ولا يقل عن حد إعادة الطلب، ولا يطبق الكمية الدنيا للطلب ولا حجم العبوة ولا الميزانية.",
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

  "reorder.draft.open": "مسودة تحويل",
  "reorder.draft.openFor": "مسودة تحويل {product} إلى {store}",
  "reorder.draft.allStores":
    "لإعداد مسودة تحويل إلى هذا المتجر، اختر «كل المتاجر» (أو «متاجري») من الأعلى. عند اختيار متجر واحد لا يخرج التحويل إلا منه.",

  "reorder.lead.label": "مدة التوريد",
  "reorder.change.label": "المبيعات المتوقعة",
  "reorder.change.same": "مثل الفترة الأخيرة",
  "reorder.change.more": "أكثر بنسبة {percent}%",
  "reorder.change.less": "أقل بنسبة {percent}%",
  "reorder.onOrder": "مطلوب من المورد: {qty} {unit}",
  "reorder.level": "حد إعادة الطلب: {qty}",
  "reorder.ramadan.title": "راجع الكميات مع رمضان",
  "reorder.ramadan.ahead":
    "يقع رمضان ضمن الأيام التي تغطيها هذه الكميات، ولم تتضمنه فترة المبيعات. إذا توقعت بيعًا أكثر أو أقل، غيّر المبيعات المتوقعة.",
  "reorder.ramadan.after":
    "فترة المبيعات تتضمن رمضان، والأيام التي تغطيها هذه الكميات خارجه. إذا توقعت بيعًا أكثر أو أقل، غيّر المبيعات المتوقعة.",
  "reorder.draft.order": "جهّز أمر شراء",
  "reorder.draft.orderFor": "تجهيز أمر شراء {product} لفرع {store}",
  "reorder.draft.count": "اجرده",
  "reorder.draft.countFor": "فتح جرد {product} في {store}",

  "reorder.next.label": "لا تُنشئ هذه الصفحة أي طلب. للتنفيذ افتح:",
  "reorder.next.purchasing": "المشتريات (استلام بضاعة)",
  "reorder.next.transfers": "التحويلات بين المتاجر",
} as const;
