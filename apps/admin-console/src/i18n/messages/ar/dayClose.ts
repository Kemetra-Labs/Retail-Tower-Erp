/**
 * Arabic copy for the day-close view (RTV-156, VNext Insights › Day close). Three states only:
 * «تم», «لم يتم», «غير معروف». Nothing is called clean while anything is unknown.
 * UX-12: Store is «المتجر», Till is «نقطة البيع».
 */
export const dayClose = {
  "dayClose.title": "إقفال اليوم",
  "dayClose.q": "هل أُقفل يوم المتجر بشكل سليم؟",
  "dayClose.day": "يوم العمل",
  "dayClose.chooseStore": "اختر متجرًا من أعلى الصفحة لعرض إقفال يومه.",
  "dayClose.context": "بتوقيت المتجر {zone} · حتى {asOf}",
  "dayClose.failed": "تعذّر تحميل اليوم. لم يتغيّر شيء.",
  "dayClose.checks": "بنود الإقفال",

  "dayClose.verdict.loading": "جارٍ الفحص…",
  "dayClose.verdict.clean": "أُقفل اليوم بشكل سليم: البنود الخمسة تمت.",
  "dayClose.verdict.open": "لم يُقفل اليوم بعد: توجد بنود لم تتم.",
  "dayClose.verdict.unknown": "لا يمكن الحكم بأن اليوم أُقفل بشكل سليم: توجد بنود غير معروفة.",

  "dayClose.status.done": "تم",
  "dayClose.status.open": "لم يتم",
  "dayClose.status.unknown": "غير معروف",
  "dayClose.status.loading": "جارٍ الفحص",

  "dayClose.check.tills": "أرسلت كل نقاط البيع مبيعاتها",
  "dayClose.check.posting": "رُحّلت المبيعات المستلمة إلى ERPNext",
  "dayClose.check.refused": "لا توجد بيعة مرفوضة أو تحتاج إلى إصلاح",
  "dayClose.check.shifts": "أُغلقت كل وردية مع عدّ النقدية",
  "dayClose.check.cash": "لا يوجد فرق نقدية يبلغ حد المراجعة",

  "dayClose.proves.tills":
    "أرسلت كل نقطة بيع فعّالة حالتها بعد انتهاء اليوم ولا تحمل مبيعات غير مرسلة. لا تُفحص نقطة بيع أُزيلت قبل ذلك اليوم.",
  "dayClose.proves.posting":
    "كل البيعات المستلمة لهذا اليوم رُحّلت، عدا ما يسبق بداية الدفاتر. لا يشمل ذلك ترحيل المرتجعات والإلغاءات.",
  "dayClose.proves.refused":
    "لا توجد بيعة محجوزة في المتجر، ولا بيعة من هذا اليوم تحتاج إلى إصلاح.",
  "dayClose.proves.shifts":
    "لا توجد وردية يعرفها الخادم ما زالت مفتوحة، ولا إغلاق في هذا اليوم تم دون عدّ، ولكل نقطة بيع مستخدمة إغلاق مُعدود.",
  "dayClose.proves.cash":
    "لا يوجد إغلاق مُعدود في هذا اليوم بعجز أو زيادة تبلغ {amount}، ولا إغلاق به نقدية إلغاءات تحتاج إلى فحص.",

  "dayClose.reason.noRead": "تعذّرت قراءة البيانات.",
  "dayClose.reason.noRole": "دورك لا يعرض هذه المعلومة. اطلبها من المالك أو مسؤول الحساب.",
  "dayClose.reason.dayRunning": "لم ينتهِ اليوم بعد، وقد تتغيّر النتيجة.",
  "dayClose.reason.noTill": "لا توجد نقطة بيع فعّالة في هذا المتجر.",
  "dayClose.reason.moreTills": "عدد نقاط البيع أكبر مما فُحص.",
  "dayClose.reason.unnamedTill": "بلا اسم",
  "dayClose.reason.neverReported": "نقطة البيع «{till}» لم ترسل حالة مبيعاتها.",
  "dayClose.reason.silent": "نقطة البيع «{till}» لم ترسل شيئًا منذ انتهاء اليوم.",
  "dayClose.reason.pendingNewer":
    "نقطة البيع «{till}» بها بيعات لم تُرسل بعد ({count})، وقد يكون بعضها من هذا اليوم.",
  "dayClose.reason.revokedSilent": "نقطة البيع «{till}» أُزيلت ولم ترسل شيئًا منذ انتهاء اليوم.",
  "dayClose.reason.tillsUnheard": "قد تكون نقطة بيع لم ترسل شيئًا ما زالت تحمل إغلاق وردية.",
  "dayClose.reason.tillNotCounted":
    "نقطة البيع «{till}» ليس لها إغلاق مُعدود في هذا اليوم. ربما لم تُستخدم، أو أن عدّ الوردية متوقف عليها.",
  "dayClose.reason.tillsNotConfirmed":
    "غير مؤكد لكل نقطة بيع: عدد نقاط البيع في المتجر {count}، وإغلاق الوردية لا يحدد النقطة التي جاء منها.",
  "dayClose.reason.laterClose": "إغلاقات دون عدّ في اليوم التالي قد تخص هذا اليوم: {count}.",
  "dayClose.reason.laterShort":
    "إغلاقات في اليوم التالي بعجز أو زيادة تبلغ الحد وقد تخص هذا اليوم: {count}.",
  "dayClose.reason.laterVoid":
    "إغلاقات في اليوم التالي بها نقدية إلغاءات تحتاج إلى فحص أو لم يُبلغ عنها، وقد تخص هذا اليوم: {count}.",
  "dayClose.reason.voidCash": "إغلاقات بها نقدية إلغاءات تحتاج إلى فحص المدير: {count}.",
  "dayClose.reason.voidCashUnknown":
    "إغلاقات من نقطة بيع أقدم من أن تُبلغ عن نقدية الإلغاءات: {count}.",
  "dayClose.reason.moreCloses": "عدد إغلاقات الورديات أكبر مما فُحص.",
  "dayClose.reason.pending": {
    zero: "نقطة البيع «{till}»: لا بيعات في انتظار الإرسال.",
    one: "نقطة البيع «{till}»: بيعة واحدة لم تُرسل بعد.",
    two: "نقطة البيع «{till}»: بيعتان لم تُرسلا بعد.",
    few: "نقطة البيع «{till}»: {count} بيعات لم تُرسل بعد.",
    many: "نقطة البيع «{till}»: {count} بيعة لم تُرسل بعد.",
    other: "نقطة البيع «{till}»: {count} بيعة لم تُرسل بعد.",
  },
  "dayClose.reason.refusedOnTill": "نقطة البيع «{till}» بها مبيعات رفضها الخادم: {count}.",
  "dayClose.reason.heldOnTill": "نقطة البيع «{till}» بها مبيعات محجوزة من ربط سابق: {count}.",
  "dayClose.reason.notPosted": "بيعات في انتظار الترحيل: {count}.",
  "dayClose.reason.postingFailed": "بيعات رفض ERPNext ترحيلها: {count}.",
  "dayClose.reason.postingUnknown": "بيعات لا تُعرف حالة ترحيلها: {count}.",
  "dayClose.reason.needsRepair": "بيعات من هذا اليوم تحتاج إلى إصلاح: {count}.",
  "dayClose.reason.quarantined":
    "توجد بيعات لم تستطع نقطة البيع إرسالها وتنتظر قرارًا، وقد تكون من يوم آخر.",
  "dayClose.reason.openShifts": "ورديات مفتوحة أو لم يصل إغلاقها: {count}.",
  "dayClose.reason.uncounted": "ورديات أغلقها مدير دون عدّ: {count}.",
  "dayClose.reason.silentTills": "نقاط بيع لم تتصل بعد انتهاء اليوم وقد تحمل إغلاقات: {count}.",
  "dayClose.reason.noCount":
    "لم يصل أي إغلاق وردية بعدّ نقدية لهذا اليوم. قد يكون عدّ الوردية متوقفًا على نقطة البيع.",
  "dayClose.reason.atLimit": "إغلاقات بعجز أو زيادة تبلغ حد المراجعة: {count}.",
  "dayClose.reason.noLimit": "توجد فروق بعملة لم يُحدَّد لها حد مراجعة.",

  "dayClose.link.devices": "نقاط البيع",
  "dayClose.link.posting": "الترحيل يومًا بيوم",
  "dayClose.link.repair": "بيعات تحتاج إلى إصلاح",
  "dayClose.link.refused": "البيعات المحجوزة",
  "dayClose.link.shifts": "إغلاقات ورديات اليوم",
  "dayClose.link.openShifts": "الورديات المفتوحة",
  "dayClose.link.differences": "الإغلاقات بفرق عند الحد",

  "dayClose.note":
    "تعتمد هذه الصفحة على ما استلمه الخادم. حالة نقاط البيع تصف وضعها الآن لا وضعها في ذلك اليوم. ولا ترى الإلغاءات أو المرتجعات أو إغلاقات الورديات التي لم ترسلها نقطة البيع بعد.",
};
