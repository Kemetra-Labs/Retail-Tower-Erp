/**
 * Arabic copy for the cash differences view (RTV-144, VNext Insights › Cash differences) and the
 * caution line on a shift close.
 *
 * A difference is «فرق», something to review. Short is «عجز» and over is «زيادة», always apart and
 * never netted. The copy names no person, implies no guilt and never calls a zero difference proof.
 * UX-12: Store is «المتجر».
 */
export const cashDifferences = {
  "cashDifferences.nav.label": "فروق النقدية",
  "cashDifferences.title": "فروق النقدية",
  "cashDifferences.q": "كم بلغ العجز وكم بلغت الزيادة في إغلاقات الورديات بكل متجر؟",

  "cashDifferences.caution.lead":
    "الفرق أمر يحتاج إلى مراجعة، وليس دليلًا على أن أحدًا أخذ نقودًا. قد يكون سببه باقيًا خاطئًا أو خطأ في العدّ أو حركة نقدية لم تُسجَّل.",
  "cashDifferences.caution.zero":
    "والفرق الصفري ليس دليلًا أيضًا: قد تطلب نقطة البيع إعادة العدّ عندما يتجاوز الفرق حد الموافقة.",

  "cashDifferences.table.caption": "فروق النقدية في {store} لكل عملة",
  "cashDifferences.col.currency": "العملة",
  "cashDifferences.col.short": "إجمالي العجز",
  "cashDifferences.col.over": "إجمالي الزيادة",
  "cashDifferences.col.withDifference": "إغلاقات بها فرق",
  "cashDifferences.col.limit": "عند حد المراجعة أو أكثر",
  "cashDifferences.cell.ofCounted": "{count} من {counted} إغلاق بعدّ",
  "cashDifferences.cell.forced": "إغلاقات إجبارية بعدّ: {count}",
  "cashDifferences.cell.limit": "{amount} أو أكثر",
  "cashDifferences.cell.noLimit": "لم يُحدَّد حد",

  "cashDifferences.repeated.title": "عجز متكرر",
  "cashDifferences.repeated.figures": "إغلاقات بعجز: {count}، بإجمالي {total}، من {from} إلى {to}.",
  "cashDifferences.repeated.note":
    "يغطي هذا دائمًا آخر {days} أيام مهما كانت الفترة المختارة. وقد تتراكم المبالغ الصغيرة في متجر مزدحم.",

  "cashDifferences.gaps.title": "خارج هذه الأرقام",
  "cashDifferences.gaps.uncounted":
    "ورديات أغلقها مدير بلا عدّ: {count}. الفرق فيها غير معروف، وليس صفرًا.",
  "cashDifferences.gaps.open": "ورديات ما زالت مفتوحة، أو لم يصل إغلاقها إلى الخادم: {count}.",
  "cashDifferences.gaps.silent":
    "نقاط بيع لم تصل منها أخبار: {count}. قد تكون عليها إغلاقات لم تُرسل.",

  "cashDifferences.empty.noCloses": "لا إغلاقات بعدّ في هذه الفترة",
  "cashDifferences.empty.noDifference": "لا فرق في الإغلاقات المستلمة",
  "cashDifferences.note":
    "لا يمكن عرض وردية لم يصل فتحها إلى الخادم. وتحتاج هذه الأرقام إلى تشغيل عدّ النقدية على نقطة البيع.",

  "cashDifferences.drill.all": "عرض الإغلاقات التي بها فرق",
  "cashDifferences.drill.allFor": "عرض الإغلاقات التي بها فرق: {name}",
  "cashDifferences.drill.limit": "عرض إغلاقات بفرق {amount} أو أكثر",
  "cashDifferences.drill.limitFor": "عرض إغلاقات بفرق {amount} أو أكثر: {name}",

  "cashDifferences.error.failed": "تعذّرت قراءة فروق النقدية.",
  "cashDifferences.error.notFound": "هذا التقرير غير متاح لهذا النطاق.",
} as const;
